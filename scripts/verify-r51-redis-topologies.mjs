#!/usr/bin/env node
/**
 * R51 / W14-1 —— 个人自动化冷却窗 Redis 拓扑验收 worker 进程。
 *
 * 用法（由 verify-r51-redis-topologies.sh 在每个独立 docker 容器内启动）：
 *   node /r51-worker.mjs worker \
 *     --out /r51/rounds/<round>/w<i>.json \
 *     --ready /r51/rounds/<round>/w<i>.ready \
 *     --start-file /r51/rounds/<round>/start.json \
 *     --owner <owner> --rule <rule> --cooldown-ms <ms> \
 *     --expect-mode <sentinel|cluster|standalone> --id w<i>
 *
 * 约束实现：
 *   · 直接 require 编译产物 dist/modules/personal-automations/personal-automation-cooldown.store.js；
 *   · 通过编译后的 dist/config/configuration.js 工厂真实解析 env，再以普通对象 `{ get(key, def) }` 注入 ConfigService；
 *   · 每个 worker 是独立 Node 进程、独立 TCP 连接池，同一 startAt 时间屏障并发 tryAcquire；
 *   · 输出 JSON 后调用 onModuleDestroy 退出。
 */
import fs from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import path from "node:path";

const DIST_ROOT =
  process.env.ACF_ADMIN_API_DIST || "/workspace/apps/admin-api/dist";

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        out[key] = next;
        i += 1;
      } else {
        out[key] = true;
      }
    } else {
      out._.push(arg);
    }
  }
  return out;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForFile(filePath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (fs.existsSync(filePath)) return;
    if (Date.now() > deadline) {
      throw new Error(`等待屏障文件超时: ${filePath}`);
    }
    await sleep(10);
  }
}

function buildConfigReader(fullConfig) {
  return {
    get(key, defaultValue) {
      let cur = fullConfig;
      for (const part of String(key).split(".")) {
        if (cur === null || typeof cur !== "object" || !(part in cur)) {
          return defaultValue;
        }
        cur = cur[part];
      }
      return cur === undefined ? defaultValue : cur;
    },
  };
}

async function runWorker(args) {
  const outPath = args.out;
  const readyPath = args.ready;
  const startFile = args["start-file"];
  const owner = args.owner;
  const rule = args.rule;
  const cooldownMs = Number(args["cooldown-ms"]);
  const label = args.id || `${process.pid}`;
  if (!outPath || !readyPath || !startFile || !owner || !rule || !cooldownMs) {
    throw new Error(
      "worker 缺少必需参数 --out/--ready/--start-file/--owner/--rule/--cooldown-ms",
    );
  }

  process.env.NODE_ENV = process.env.NODE_ENV || "development";

  const cfgModulePath = path.join(DIST_ROOT, "config/configuration.js");
  const storeModulePath = path.join(
    DIST_ROOT,
    "modules/personal-automations/personal-automation-cooldown.store.js",
  );
  const requireLocal = createRequire(cfgModulePath);
  const cfgFactoryModule = requireLocal(cfgModulePath);
  const cfgFactory = cfgFactoryModule.default || cfgFactoryModule;
  const fullConfig = cfgFactory();
  const configService = buildConfigReader(fullConfig);

  const storeModule = requireLocal(storeModulePath);
  const {
    PersonalAutomationCooldownStore,
    personalAutomationCooldownKey,
    resolveCooldownRedisConnection,
  } = storeModule;

  const plan = resolveCooldownRedisConnection(configService);
  if (args["expect-mode"] && plan.mode !== args["expect-mode"]) {
    throw new Error(
      `期望连接模式 ${args["expect-mode"]}，实际解析为 ${plan.mode}（redis=${JSON.stringify(fullConfig.redis)}）`,
    );
  }

  const store = new PersonalAutomationCooldownStore(configService);
  const warnMessages = [];
  if (store.logger && typeof store.logger.warn === "function") {
    const originalWarn = store.logger.warn.bind(store.logger);
    store.logger.warn = (msg, ...rest) => {
      warnMessages.push(String(msg));
      return originalWarn(msg, ...rest);
    };
  }

  const result = {
    id: label,
    pid: process.pid,
    containerId: os.hostname(),
    mode: plan.mode,
    owner,
    rule,
    cooldownKey: personalAutomationCooldownKey(owner, rule),
    cooldownMs,
    nodeVersion: process.version,
    redisConfig: {
      host: fullConfig.redis.host,
      port: fullConfig.redis.port,
      db: fullConfig.redis.db,
      sentinelHosts: fullConfig.redis.sentinelHosts,
      sentinelName: fullConfig.redis.sentinelName,
      clusterNodes: fullConfig.redis.clusterNodes,
    },
    effectiveDb:
      plan.mode === "cluster" ? plan.clusterOptions.redisOptions.db : undefined,
    warmupOk: false,
    hadFailOpen: false,
    warnMessages,
    acquired: null,
    secondAcquire: null,
    startedAtEpochMs: null,
    elapsedMs: null,
    error: null,
  };

  let exitCode = 0;
  try {
    // 预热：随机一次性 key，验证惰性连接与真实 EVAL 可用（fail-open 会触发 warn）。
    warnMessages.length = 0;
    const warm = await store.tryAcquire(
      "__r51_warmup__",
      `${label}:${Date.now()}:${Math.random()}`,
      50,
    );
    result.warmupOk =
      warm === true && warnMessages.length === 0;
    if (!result.warmupOk) {
      throw new Error(
        `预热未通过（warm=${warm}, warns=${JSON.stringify(warnMessages)}）`,
      );
    }

    fs.writeFileSync(
      readyPath,
      JSON.stringify({ id: label, readyAt: Date.now(), warmupOk: true }) + "\n",
    );

    await waitForFile(startFile, 60_000);
    const barrier = JSON.parse(fs.readFileSync(startFile, "utf8"));
    const waitMs = Number(barrier.startAt) - Date.now();
    if (waitMs > 0) await sleep(waitMs);

    warnMessages.length = 0;
    result.startedAtEpochMs = Date.now();
    const t0 = process.hrtime.bigint();
    const acquired = await store.tryAcquire(owner, rule, cooldownMs);
    const t1 = process.hrtime.bigint();
    result.acquired = acquired === true;
    result.elapsedMs = Number(t1 - t0) / 1e6;
    result.hadFailOpen = warnMessages.length > 0;

    // 赢家复核：同一冷却窗内第二次 tryAcquire 必须为 false。
    if (result.acquired) {
      result.secondAcquire = (await store.tryAcquire(owner, rule, cooldownMs)) === true;
    }
  } catch (err) {
    result.error = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    exitCode = 1;
  } finally {
    try {
      await store.onModuleDestroy();
    } catch (err) {
      result.error = `${result.error || ""} destroyError=${String(err)}`.trim();
      exitCode = 1;
    }
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + "\n");
  }
  process.exit(exitCode);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args._[0] === "worker") {
    await runWorker(args);
    return;
  }
  throw new Error(`未知子命令: ${args._[0] || "(空)"}（支持 worker）`);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
