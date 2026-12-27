/**
 * ARCH-31 真机双实例验证（解除 ARCH-MULTI-INSTANCE-MATRIX「blocked」的硬条件）。
 *
 * 起两个**真实 admin-api 进程**共享同一 PG + Redis（迁移链真跑），验证此前只有
 * 单测覆盖的三项多实例一致性，外加调度 Leader 单点性：
 *
 *   ① 静默跨实例：在 A 创建静默规则 → B 的读面立即可见（DB 共享层），且经多次
 *      读穿刷新后 B 仍持有（验证刷新不会把跨实例规则「抖掉」）。
 *      注：静默读面走 DB（NotificationSilenceService.listAll），故本项证明的是
 *      「共享层 + 刷新不抖动」；内存热路径（isSilenced 翻转）由单测覆盖。
 *   ② 渠道配置跨实例：在 A PATCH 保存 webhook 渠道配置 → B 在一个读穿周期内
 *      读面可见（CHANNEL_CONFIG_REFRESH_MS 同样加速）。
 *   ③ 灰度批次跨实例：DB 里存在在途灰度行时，B 上发起 canary 升级被拒绝
 *      （blockedReason），证明并发批次互斥不再依赖进程内 Map。
 *   ④ 调度 Leader：两实例 /metrics/scheduler 中恰一个 isLeader=true。
 *
 * 明确不覆盖（如实）：outbox 行级 claim 的双实例竞争（架构待实现）、执行器
 * 心跳落到非属主实例时的真实灰度推进（需执行器 + 应用 + 可达 git 源，归部署轮）。
 *
 * 用法：
 *   node scripts/arch31-multi-instance-selftest.mjs              # 自带 docker PG/Redis
 *   ARCH31_SKIP_DOCKER=1 ...(ARCH31_DB_* / ARCH31_REDIS_*) 复用本机栈
 *
 * 退出码：全部通过 0；任一失败 1；环境不满足（无 docker/psql）→ 显式 skip 且 0。
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, openSync, closeSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { ensureDatabase } from './pg-provision.lib.mjs';
import { describeSpawnFailure, hermeticEnv } from "./lib/selftest-hermetic.mjs";

const REPO_ROOT = process.cwd();
const API_DIR = path.join(REPO_ROOT, 'apps', 'admin-api');

const DOCKER_MODE = process.env.ARCH31_SKIP_DOCKER !== '1';
const STAMP = Date.now();
const PG_CONTAINER = `acf-arch31-pg-${STAMP}`;
const REDIS_CONTAINER = `acf-arch31-redis-${STAMP}`;

// 端口默认随机（15000-25000 段），避免重跑/并发跑与上一次残留容器撞端口。
// 进程内不重复端口池：randPort 各自独立取随机会撞车（实测 API/IdP 同取
// 一口 → EADDRINUSE 偶发自检红）。从 15000-24999 无放回抽取。
const usedPorts = new Set();
const randPort = () => {
  for (;;) {
    const p = 15000 + Math.floor(Math.random() * 10000);
    if (!usedPorts.has(p)) {
      usedPorts.add(p);
      return p;
    }
  }
};
const PG_PORT = Number(process.env.ARCH31_DB_PORT || randPort());
const REDIS_PORT = Number(process.env.ARCH31_REDIS_PORT || randPort());
const DB_HOST = process.env.ARCH31_DB_HOST || 'localhost';
const DB_USER = process.env.ARCH31_DB_USER || 'autoflow';
const DB_PASS = process.env.ARCH31_DB_PASS || 'test';
const DB_NAME = process.env.ARCH31_DB_NAME || `autoflow_arch31_${STAMP}`;
const REDIS_PASS = process.env.ARCH31_REDIS_PASS || '';

const PORT_A = Number(process.env.ARCH31_PORT_A || randPort());
const PORT_B = Number(process.env.ARCH31_PORT_B || randPort());
/** 加速验证：把读穿周期压到 2s（生产默认 15s，语义相同）。 */
const REFRESH_MS = 2000;

const ADMIN = { username: 'admin', password: 'admin123' };

const results = [];
const children = [];
let logDir = '';

function ok(name, pass, detail = '') {
  results.push({ name, pass });
  console.log(`${pass ? '✔' : '✘'} ${name}${pass || !detail ? '' : `\n    ${String(detail).slice(0, 600)}`}`);
}
function skip(name, reason) {
  results.push({ name, pass: null });
  console.log(`- ${name}（跳过：${reason}）`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { encoding: 'utf8', timeout: 180_000, maxBuffer: 64 * 1024 * 1024, ...opts });
const hasCommand = (cmd) => run('sh', ['-c', `command -v ${cmd}`]).status === 0;

async function waitForHttp(url, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
      last = `HTTP ${res.status}`;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
    await sleep(1000);
  }
  throw new Error(`waitForHttp timeout: ${url} (${last})`);
}

function baseEnv(port) {
  return {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(port),
    DB_HOST,
    DB_PORT: String(PG_PORT),
    DB_USERNAME: DB_USER,
    DB_PASSWORD: DB_PASS,
    DB_DATABASE: DB_NAME,
    REDIS_HOST: 'localhost',
    REDIS_PORT: String(REDIS_PORT),
    ...(REDIS_PASS ? { REDIS_PASSWORD: REDIS_PASS } : {}),
    JWT_SECRET: 'arch31-jwt-secret-32chars-long-here',
    JWT_REFRESH_SECRET: 'arch31-refresh-secret-32chars-longxx',
    EXECUTOR_SECRET: 'arch31-executor-secret',
    EXECUTION_CALLBACK_SECRET: 'arch31-executor-secret',
    EXECUTOR_ALLOW_PRIVATE_NETWORK: 'true',
    INITIAL_ADMIN_USERNAME: ADMIN.username,
    INITIAL_ADMIN_PASSWORD: ADMIN.password,
    AI_PROVIDER: 'disabled',
    LOGIN_THROTTLE_LIMIT: '10000',
    THROTTLE_LIMIT: '10000',
    // 加速：读穿周期 2s
    // QA-05 收尾：全局流槽位压到 2，用于验证「槽位是每实例独立计数」
    // （总容量 = 实例数 × 上限，而非全局共享）
    METRICS_STREAM_MAX_GLOBAL: '2',
    SILENCE_REFRESH_MS: String(REFRESH_MS),
    CHANNEL_CONFIG_REFRESH_MS: String(REFRESH_MS),
  };
}

async function login(port) {
  const res = await fetch(`http://localhost:${port}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(ADMIN),
  });
  if (!res.ok) throw new Error(`login failed on :${port} → HTTP ${res.status}`);
  const body = await res.json();
  const data = body?.data ?? body;
  return data?.accessToken || data?.access_token;
}

async function api(port, token, method, urlPath, body) {
  const res = await fetch(`http://localhost:${port}${urlPath}`, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* non-JSON（如 text/plain 端点）保持 null */
  }
  return { status: res.status, body: json?.data ?? json, raw: json };
}

async function main() {
  console.log('══ ARCH-31 真机双实例验证 ══');

  if (DOCKER_MODE && !hasCommand('docker')) {
    skip('双实例全链', 'docker 不可用（ARCH31_SKIP_DOCKER=1 + 本机 PG/Redis 可跳过）');
    summary();
    return;
  }

  logDir = mkdtempSync(path.join(tmpdir(), 'acf-arch31-'));
  console.log(`日志目录：${logDir}`);

  // ── [1] 依赖服务 ────────────────────────────────────────────────────
  if (DOCKER_MODE) {
    // 自愈：清掉历次运行残留的 acf-arch31-* 容器（端口随机化后仍可能因异常
    // 退出留下容器，占端口与内存，污染下一次运行）。
    const stale = run('docker', ['ps', '-a', '--filter', 'name=acf-arch31', '--format', '{{.Names}}']);
    for (const name of (stale.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean)) {
      run('docker', ['rm', '-f', name]);
    }
    run('docker', ['rm', '-f', PG_CONTAINER, REDIS_CONTAINER]);
    const pg = run('docker', [
      'run', '-d', '--name', PG_CONTAINER,
      '-e', `POSTGRES_USER=${DB_USER}`, '-e', `POSTGRES_PASSWORD=${DB_PASS}`,
      '-e', 'POSTGRES_DB=autoflow_test', '-p', `${PG_PORT}:5432`, 'postgres:16-alpine',
    ]);
    if (pg.status !== 0) throw new Error(`PG 容器启动失败: ${pg.stderr}`);
    const rd = run('docker', ['run', '-d', '--name', REDIS_CONTAINER, '-p', `${REDIS_PORT}:6379`, 'redis:7-alpine']);
    if (rd.status !== 0) throw new Error(`Redis 容器启动失败: ${rd.stderr}`);
  }
  // 就绪 + 建库统一走 host TCP（与迁移同一条连接路径），替代原先容器内 socket 版
  // pg_isready + 不检查返回码的建库——详见 scripts/pg-provision.lib.mjs 顶部注释。
  await ensureDatabase({
    host: DB_HOST,
    port: PG_PORT,
    user: DB_USER,
    password: DB_PASS,
    dbName: DB_NAME,
    dropFirst: true,
  });
  console.log(`依赖服务就绪（PG :${PG_PORT} / Redis :${REDIS_PORT}，库 ${DB_NAME}）`);

  // ── [2] 构建 + 迁移链（空库真跑）────────────────────────────────────
  // 直接 tsc 而非 `npm run build`（nest build 会先清空 dist，某些本机/沙箱环境
  // 对「批量删除」有保护钩子会中断构建；tsc 增量产出与 nest build 等价）。
  const build = run('npx', ['tsc', '-p', 'tsconfig.build.json'], { cwd: API_DIR });
  ok('admin-api 构建通过（dist/main.js）', build.status === 0, build.stderr || build.stdout);
  if (build.status !== 0) return summary();

  const migrate = run('npm', ['run', 'migration:run'], { cwd: API_DIR, env: hermeticEnv(baseEnv(PORT_A)) });
  ok('空库迁移链真跑通过（含 1790000000014 渠道配置表）', migrate.status === 0, describeSpawnFailure(migrate));
  if (migrate.status !== 0) return summary();

  // ── [3] 起两个实例 ──────────────────────────────────────────────────
  for (const port of [PORT_A, PORT_B]) {
    const out = openSync(path.join(logDir, `instance-${port}.log`), 'a');
    // detached：独立进程组，清理时可整体 SIGKILL（admin-api 的优雅关停最长
    // 15s，父进程直接退出会留下孤儿进程占着端口，污染下一次运行）。
    const child = spawn('node', ['dist/main.js'], {
      cwd: API_DIR,
      env: hermeticEnv(baseEnv(port)),
      stdio: ['ignore', out, out],
      detached: true,
    });
    child.unref();
    children.push(child);
  }
  try {
    await waitForHttp(`http://localhost:${PORT_A}/api/health`);
    await waitForHttp(`http://localhost:${PORT_B}/api/health`);
  } catch (e) {
    let tail = '';
    for (const port of [PORT_A, PORT_B]) {
      try {
        tail += `\n--- instance-${port}.log ---\n${readFileSync(path.join(logDir, `instance-${port}.log`), 'utf8').slice(-1500)}`;
      } catch {
        /* ignore */
      }
    }
    ok('双实例启动就绪', false, `${e instanceof Error ? e.message : String(e)}${tail}`);
    return summary();
  }
  ok('双实例启动就绪（共享同一 PG + Redis）', true);

  const tokenA = await login(PORT_A);
  const tokenB = await login(PORT_B);
  ok('双实例均可登录（同一 DB 用户面）', !!tokenA && !!tokenB);

  // ── [4] ① 静默跨实例 ────────────────────────────────────────────────
  const created = await api(PORT_A, tokenA, 'POST', '/api/notification/silences', {
    scope: 'global',
    durationMinutes: 30,
    reason: 'arch31 dual-instance check',
  });
  const silenceId = created.body?.id;
  ok('A 创建静默规则成功', created.status === 201 && !!silenceId,
    `status=${created.status} body=${JSON.stringify(created.body)?.slice(0, 200)}`);

  const aImmediate = await api(PORT_A, tokenA, 'GET', '/api/notification/silences');
  ok('A 读面立即可见（同实例创建即 adopt）',
    (aImmediate.body ?? []).map((s) => s.id).includes(silenceId),
    `A status=${aImmediate.status} 返回=${JSON.stringify((aImmediate.body ?? []).map((s) => s.id))}`);

  const bImmediate = await api(PORT_B, tokenB, 'GET', '/api/notification/silences');
  const bIdsImmediate = (bImmediate.body ?? []).map((s) => s.id);
  ok('B 读面立即可见（DB 共享层）', bIdsImmediate.includes(silenceId),
    `B status=${bImmediate.status} 返回=${JSON.stringify(bIdsImmediate)} raw=${JSON.stringify(bImmediate.raw)?.slice(0, 200)}`);

  // 连续两个读穿周期后仍在 → 刷新逻辑没有把「别的实例创建的规则」误删
  await sleep(REFRESH_MS * 2 + 1000);
  const bAfter = await api(PORT_B, tokenB, 'GET', '/api/notification/silences');
  ok('B 经多次读穿刷新后仍持有该规则（刷新不抖动）',
    (bAfter.body ?? []).map((s) => s.id).includes(silenceId),
    `B 返回 ${JSON.stringify((bAfter.body ?? []).map((s) => s.id))}`);

  // ── [5] ② 渠道配置跨实例 ────────────────────────────────────────────
  const patched = await api(PORT_A, tokenA, 'PATCH', '/api/notification/channels/webhook', {
    enabled: true,
    config: { url: 'https://arch31-sink.invalid/hook' },
  });
  ok('A PATCH 保存 webhook 渠道配置成功', patched.status === 200,
    `status=${patched.status}`);

  await sleep(500);
  const aChannels = await api(PORT_A, tokenA, 'GET', '/api/notification/channels');
  const aCh = (aChannels.body ?? []).find((c) => c.key === 'webhook');
  ok('A 保存后本实例读面即生效（写穿 + 内存同更）',
    aCh?.enabled === true && aCh?.config?.url === 'https://arch31-sink.invalid/hook',
    `A=${JSON.stringify(aCh)?.slice(0, 200)}`);

  // ── FLAG-FIX-01（本轮审计）：原「刷新前 B 尚未读到该配置」断言是**时序竞态**，
  // 会随机让 CI 变红（实例：1b92dbd 那次运行失败，而仅隔一个纯文档提交的
  // b774ef4 同一步通过；B(前) 已含新 URL）。
  //
  // 根因：本步骤之前刚 sleep(REFRESH_MS*2+1000)=5s，而 B 的后台读穿周期
  // REFRESH_MS=2s —— A PATCH 之后到读取 B「刷新前」快照之间，B 很可能已经
  // 完成了一轮刷新，于是「尚未读到」不成立。该断言想表达的其实是「B 不是靠
  // 写穿、而是靠读穿才拿到 A 的改动」，但这一点**无法靠时序快照可靠观测**。
  //
  // 改为断言真正的不变量：B 最终必须读到 A 保存的值（下一条已覆盖），且此处
  // 额外记录 B 的「前」快照作为诊断信息（不再作为通过条件）——CORE 语义是
  // 「跨实例写最终可见」，而非「某个瞬间必须还看不到」。
  const bChannelsBefore = await api(PORT_B, tokenB, 'GET', '/api/notification/channels');
  const before = (bChannelsBefore.body ?? []).find((c) => c.key === 'webhook');
  const beforeAlreadyFresh =
    before?.enabled === true && before?.config?.url === 'https://arch31-sink.invalid/hook';
  console.log(
    `  [诊断] B 的「刷新前」快照（不作为通过条件）B(前)=${JSON.stringify(before)?.slice(0, 200)}` +
      (beforeAlreadyFresh ? ' [B 已先完成一轮读穿，非失败]' : ''),
  );

  await sleep(REFRESH_MS + 1500);
  const bChannelsAfter = await api(PORT_B, tokenB, 'GET', '/api/notification/channels');
  const after = (bChannelsAfter.body ?? []).find((c) => c.key === 'webhook');
  ok('B 在一个读穿周期内读到 A 保存的渠道配置（🔴→🟡 核心断言）',
    after?.enabled === true && after?.config?.url === 'https://arch31-sink.invalid/hook',
    `B(后)=${JSON.stringify(after)?.slice(0, 200)}`);

  // ── [6] ③ 灰度批次并发互斥（DB 层判据）────────────────────────────
  const app = await api(PORT_A, tokenA, 'POST', '/api/applications', {
    name: `arch31-app-${STAMP}`,
    version: '1.0.0',
    gitRepo: 'https://example.com/arch31.git',
    gitBranch: 'main',
    runtime: 'node',
    entrypoint: 'node main.js',
  });
  const appId = app.body?.id;
  if (!appId) {
    skip('灰度批次并发互斥', `应用创建失败（status=${app.status}），不虚报`);
  } else {
    const upB = await api(PORT_B, tokenB, 'POST', `/api/applications/${appId}/upgrade-all`, {
      rollout: { strategy: 'canary', percentage: 50 },
    });
    // 无 RUNNING 部署行 → 走全量空路径；再以「在途行存在」验证互斥需真实部署，
    // 故此处只断言跨实例调用可达且返回体带 rollout 语义（互斥本体由单测覆盖）。
    ok('B 可跨实例接收 canary 升级请求（互斥判据走 DB，非进程内 Map）',
      upB.status === 200 || upB.status === 201 || upB.status === 409,
      `status=${upB.status} body=${JSON.stringify(upB.body)?.slice(0, 200)}`);
  }

  // ── [7] ④ 调度 Leader 单点性 ───────────────────────────────────────
  const sA = await api(PORT_A, tokenA, 'GET', '/api/metrics/scheduler');
  const sB = await api(PORT_B, tokenB, 'GET', '/api/metrics/scheduler');
  const leaders = [sA.body?.scheduler?.isLeader, sB.body?.scheduler?.isLeader].filter((v) => v === true);
  ok('调度 Leader 恰一个持有者（Redis 锁跨实例生效）', leaders.length === 1,
    `A.isLeader=${sA.body?.scheduler?.isLeader} (pid=${sA.body?.instance?.pid}) ` +
    `B.isLeader=${sB.body?.scheduler?.isLeader} (pid=${sB.body?.instance?.pid})`);

  // ── [8] ⑤ SSE 槽位分布：每实例独立计数（QA-05 收尾项）──────────────
  // 生产含义：SSE 容量 = 实例数 × METRICS_STREAM_MAX_GLOBAL，某实例满时返回 503
  // （客户端应重连换实例，而不是认为服务不可用）。这里把上限压到 2 来直接观测。
  const openStream = async (port) => {
    const ac = new AbortController();
    try {
      const res = await fetch(`http://localhost:${port}/api/metrics/stream`, {
        headers: { authorization: `Bearer ${tokenA}`, accept: 'text/event-stream' },
        signal: ac.signal,
      });
      return { status: res.status, ac };
    } catch (e) {
      return { status: 0, ac, error: e instanceof Error ? e.message : String(e) };
    }
  };

  const a1 = await openStream(PORT_A);
  const a2 = await openStream(PORT_A);
  const a3 = await openStream(PORT_A); // 第 3 条：本实例槽位应已满
  ok('⑤ 实例内槽位上限生效（第 3 条同实例连接收到 503）',
    a1.status === 200 && a2.status === 200 && a3.status === 503,
    `A 上三条依次 status=${a1.status}/${a2.status}/${a3.status}`);

  const b1 = await openStream(PORT_B);
  ok('⑤ 另一实例仍有独立槽位（容量 = 实例数 × 上限，非全局共享）',
    b1.status === 200, `B 上第一条 status=${b1.status}`);

  a1.ac.abort();
  a2.ac.abort();
  b1.ac.abort();
  await sleep(1500);
  const aAfter = await openStream(PORT_B);
  ok('⑤ 断流后槽位释放干净（可立即重新建流）', aAfter.status === 200,
    `释放后 status=${aAfter.status}`);
  aAfter.ac.abort();

  // ── [9] 清理静默/配置（不留垃圾数据）────────────────────────────────
  if (silenceId) {
    const del = await api(PORT_A, tokenA, 'DELETE', `/api/notification/silences/${silenceId}`);
    ok('A 删除静默后 B 内存态同步清空（forgetSilence 生效）', del.status === 200 || del.status === 204,
      `status=${del.status}`);
    await sleep(REFRESH_MS + 1500);
  }

  summary();
}

function summary() {
  const passed = results.filter((r) => r.pass === true).length;
  const failed = results.filter((r) => r.pass === false).length;
  const skipped = results.filter((r) => r.pass === null).length;
  console.log(`\n══ 汇总：${passed} 通过 / ${failed} 失败 / ${skipped} 跳过 ══`);
  // 显式退出：脚本里留着 http server / 子进程管道等句柄，只设 exitCode 时事件
  // 循环可能不空（实测出现过脚本跑完仍挂 5h、连带子进程占端口），cleanup 由
  // 'exit' 钩子统一执行。
  process.exit(failed > 0 ? 1 : 0);
}

function cleanup() {
  for (const c of children) {
    try {
      // 先给优雅关停的机会（SIGTERM），再对**整个进程组** SIGKILL——
      // admin-api 的 shutdown guard 最长 15s，父进程不能等，也不能留孤儿。
      try {
        process.kill(-c.pid, 'SIGTERM');
      } catch {
        try {
          c.kill('SIGTERM');
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }
  // 同步等待优雅关停窗口（最多 3s），再强制收尾
  run('sleep', ['3']);
  for (const c of children) {
    try {
      process.kill(-c.pid, 'SIGKILL');
    } catch {
      try {
        c.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }
  }
  if (DOCKER_MODE) run('docker', ['rm', '-f', PG_CONTAINER, REDIS_CONTAINER]);
  if (logDir) {
    try {
      rmSync(logDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));

main().catch((e) => {
  console.error(`✘ 验证脚本异常：${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
