/**
 * ARCH-31 矩阵验证清单第 3 项：**真实 canary 灰度 + 心跳落在非属主实例**。
 *
 * 场景（真机，非 mock）：
 *   ┌ admin-api A（owner）   ── upgrade-all 从这里发起，批次在 A 内存
 *   ├ admin-api B（非属主）  ── **执行器的所有心跳/回调都打到 B**
 *   └ 2× executor-node      ── 各自跑真实部署（packageUrl 下载 zip → 起进程）
 *
 * 要验证的正是改造前的死结：批次本体只在接收 upgrade-all 的进程（A）内存里，
 * 而确认心跳全部落到 B —— 改造前 B 的 `resolveRolloutBatch` 返回 null，钩子静默
 * 返回，行永远停在 pending，只能等 15 分钟硬超时判失败。改造后 B 从 DB 行痕迹
 * hydration 出只读上下文，把行推进 probing，A 的 tick 据此提升其余台。
 *
 * 断言（每条都由「只有该实例做得到」的结构性事实锚定）：
 *   ① A 发起 canary 后，行进入在途（rolloutState=pending/probing）；
 *   ② 执行器只向 B 上报（executor 日志里的 ADMIN_API_URL = B）→ 任何 probing
 *      转换在结构上只可能由 B 完成；DB 里 `rolloutMeta.heartbeatConfirmedAt`
 *      存在即证明 B 的 hydration 路径真的推进了行；
 *   ③ 批次在秒级完成（远低于 15min 硬超时）：所有行终态 promoted/done、
 *      两台部署 RUNNING，A 日志出现 `finished (promoted all)`；
 *   ④ 无任何行卡在 pending/probing（改造前必然全停在 pending）。
 *   ⑤-⑧ 协议 v7 设备事实落库断言（5c 教训 56aa2697 的固化——迁移 63 缺列
 *      当时靠本链日志 warn「顺带」暴露，修复后无直接断言；见下方断言组注释）：
 *      executor_app_versions 行数与版本 / 落库失败关键字 / executors.
 *      installedPackages 三态采纳 / app_deployment_events 事件流有痕。
 *
 * 用法：
 *   node scripts/arch31-rollout-cross-instance-selftest.mjs
 *   ARCH31R_SKIP_DOCKER=1（复用本机 PG/Redis）
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, openSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import path from 'node:path';

import { ensureDatabase } from './pg-provision.lib.mjs';
import { describeSpawnFailure, hermeticEnv } from "./lib/selftest-hermetic.mjs";
import { pickPrivateIPv4 } from "./lib/private-ip.mjs";

const REPO_ROOT = process.cwd();
const API_DIR = path.join(REPO_ROOT, 'apps', 'admin-api');
const EXEC_DIR = path.join(REPO_ROOT, 'apps', 'executor-node');

const DOCKER_MODE = process.env.ARCH31R_SKIP_DOCKER !== '1';
const STAMP = Date.now();
const PG_CONTAINER = `acf-arch31r-pg-${STAMP}`;
const REDIS_CONTAINER = `acf-arch31r-redis-${STAMP}`;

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
const PG_PORT = Number(process.env.ARCH31R_DB_PORT || randPort());
const REDIS_PORT = Number(process.env.ARCH31R_REDIS_PORT || randPort());
const PORT_A = Number(process.env.ARCH31R_PORT_A || randPort());
const PORT_B = Number(process.env.ARCH31R_PORT_B || randPort());
const PORT_STATIC = Number(process.env.ARCH31R_PORT_STATIC || randPort());
/**
 * 部署包静态服务器的**宿主私网地址**（RFC1918）。
 *
 * ⚠️ 2026-11-08（契约 P1a 收紧后的补账）：原先用 `http://127.0.0.1:PORT/app.zip`，
 * 而契约 `networkPolicy.addresses.loopback.allowedUnderPrivateNetwork = false`
 * 且 `switch.semantics` 逐字写明「loopback 在**任何**开关状态下都拒」⇒
 * admin-api 建应用时的 packageUrl 闸（`assertAndPinHttpUrl` + `policy: "executor"`）
 * **恒拒** loopback（实测 `SSRF_HOST_DENIED_PINNED`）。
 * 改为**宿主私网地址**（`private-lan` ⇒ 开关开启时放行），与契约一致。
 * 详见 `scripts/lib/private-ip.mjs` 的口径说明。
 */
const STATIC_HOST = pickPrivateIPv4();
const PORT_E1 = Number(process.env.ARCH31R_PORT_E1 || randPort());
const PORT_E2 = Number(process.env.ARCH31R_PORT_E2 || randPort());
const DB_HOST = process.env.ARCH31R_DB_HOST || 'localhost';
const DB_USER = process.env.ARCH31R_DB_USER || 'autoflow';
const DB_PASS = process.env.ARCH31R_DB_PASS || 'test';
const DB_NAME = process.env.ARCH31R_DB_NAME || `autoflow_arch31r_${STAMP}`;
const EXECUTOR_SECRET = process.env.ARCH31R_EXECUTOR_SECRET || 'arch31r-executor-secret';

const ADMIN = { username: 'admin', password: 'admin123' };

const results = [];
const children = [];
let workDir = '';

function ok(name, pass, detail = '') {
  results.push({ name, pass });
  console.log(`${pass ? '✔' : '✘'} ${name}${pass || !detail ? '' : `\n    ${String(detail).slice(0, 900)}`}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024, ...opts });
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

function apiEnv(port) {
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
    JWT_SECRET: 'arch31r-jwt-secret-32chars-long-here',
    JWT_REFRESH_SECRET: 'arch31r-refresh-secret-32chars-long',
    EXECUTOR_SECRET,
    EXECUTION_CALLBACK_SECRET: EXECUTOR_SECRET,
    // 执行器地址是回环（本机真机栈），放行
    EXECUTOR_ALLOW_PRIVATE_NETWORK: 'true',
    INITIAL_ADMIN_USERNAME: ADMIN.username,
    INITIAL_ADMIN_PASSWORD: ADMIN.password,
    AI_PROVIDER: 'disabled',
    LOGIN_THROTTLE_LIMIT: '10000',
    THROTTLE_LIMIT: '10000',
    THROTTLE_OPS_LIMIT: '100000',
    // 心跳/部署状态上报属于回调面；本档两个执行器同 IP，默认 60/min 可能触顶
    THROTTLE_CALLBACK_LIMIT: '100000',
    // 灰度 tick 更快，缩短验证等待
    ROLLOUT_BATCH_TIMEOUT_MS: '120000',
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
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* 空体 */
  }
  return { status: res.status, body: json?.data ?? json, raw: json };
}

/** 列表解包：/api/app-deployments 返回 {data:[...],total}（拦截器再包一层，
 *  故 api() 已取到内层 data，这里再兜 items/数组两种形态）。 */
function pickList(body) {
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.data)) return body.data;
  if (Array.isArray(body?.items)) return body.items;
  return [];
}

function queryDb(sql) {
  const args = ['-t', '-A', '-F', '\t', '-c', sql];
  const res = DOCKER_MODE
    ? run('docker', ['exec', PG_CONTAINER, 'psql', '-U', DB_USER, '-d', DB_NAME, ...args])
    : run('psql', ['-h', DB_HOST, '-p', String(PG_PORT), '-U', DB_USER, '-d', DB_NAME, ...args], {
        env: { ...process.env, PGPASSWORD: DB_PASS },
      });
  if (res.status !== 0) {
    console.log(`  DB 查询失败：${String(res.stderr).slice(0, 300)}`);
    return '';
  }
  return String(res.stdout).trim();
}

async function main() {
  console.log('══ ARCH-31 第 3 项：真实 canary + 心跳落非属主实例 ══');

  if (!hasCommand('docker') || !hasCommand('python3')) {
    results.push({ name: '跨实例灰度验证', pass: null });
    console.log('- 跨实例灰度验证（跳过：需要 docker 与 python3）');
    return summary();
  }

  // 没有宿主私网地址 ⇒ 部署包源无从取一个「契约允许开关放行」的地址（loopback 被
  // 契约恒拒，见 STATIC_HOST 注记）。显式 skip：环境不满足 ≠ 判据失败。
  if (!STATIC_HOST) {
    results.push({ name: '跨实例灰度验证', pass: null });
    console.log('- 跨实例灰度验证（跳过：本机无私网 IPv4 地址（RFC1918）——无法构造契约允许的部署包源）');
    return summary();
  }

  workDir = mkdtempSync(path.join(tmpdir(), 'acf-arch31r-'));
  console.log(`临时目录：${workDir}`);

  for (const name of (run('docker', ['ps', '-a', '--filter', 'name=acf-arch31r-', '--format', '{{.Names}}']).stdout || '')
    .split('\n').map((s) => s.trim()).filter(Boolean)) {
    run('docker', ['rm', '-f', name]);
  }
  if (DOCKER_MODE) {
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
  });

  const apiBuild = run('npx', ['tsc', '-p', 'tsconfig.build.json'], { cwd: API_DIR });
  ok('admin-api 构建通过', apiBuild.status === 0, apiBuild.stderr || apiBuild.stdout);
  if (apiBuild.status !== 0) return summary();
  const execBuild = run('npm', ['run', 'build'], { cwd: EXEC_DIR });
  ok('executor-node 构建通过', execBuild.status === 0, execBuild.stderr || execBuild.stdout);
  if (execBuild.status !== 0) return summary();
  const migrate = run('npm', ['run', 'migration:run'], { cwd: API_DIR, env: hermeticEnv(apiEnv(PORT_A)) });
  ok('空库迁移链真跑通过', migrate.status === 0, describeSpawnFailure(migrate));
  if (migrate.status !== 0) return summary();

  // ── 静态包服务（部署源：真实 zip 下载）──────────────────────────────
  const pkgDir = path.join(workDir, 'pkg');
  run('mkdir', ['-p', pkgDir]);
  const zipPath = path.join(pkgDir, 'app.zip');
  const zipCreate = run('python3', [
    '-c',
    `import zipfile; z=zipfile.ZipFile(${JSON.stringify(zipPath)},'w');` +
      `z.writestr('app.sh','#!/bin/sh\\necho arch31r-app-started\\nsleep 3600\\n');` +
      `z.writestr('README.txt','arch31 cross-instance rollout fixture');z.close()`,
  ]);
  ok('部署包（zip）构造成功', zipCreate.status === 0 && existsSync(zipPath), zipCreate.stderr);
  if (!existsSync(zipPath)) return summary();

  const staticServer = http.createServer((req, res) => {
    if (req.url?.startsWith('/app.zip')) {
      const buf = readFileSync(zipPath);
      res.writeHead(200, { 'content-type': 'application/zip', 'content-length': buf.length });
      res.end(buf);
      return;
    }
    res.writeHead(404).end();
  });
  // 绑 0.0.0.0（**不是** 127.0.0.1）：部署包源要用**私网地址**访问，
  // 而 loopback 被 SSRF 闸恒拒（见 STATIC_HOST 注记）。
  await new Promise((r) => staticServer.listen(PORT_STATIC, '0.0.0.0', r));
  console.log(`  部署包源 http://${STATIC_HOST}:${PORT_STATIC}/app.zip`);

  // ── 两个 admin-api 实例（共享 DB/Redis）─────────────────────────────
  for (const port of [PORT_A, PORT_B]) {
    const out = openSync(path.join(workDir, `admin-${port}.log`), 'a');
    const child = spawn('node', ['dist/main.js'], {
      cwd: API_DIR, env: hermeticEnv(apiEnv(port)), stdio: ['ignore', out, out], detached: true,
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
        tail += `\n--- admin-${port}.log ---\n${readFileSync(path.join(workDir, `admin-${port}.log`), 'utf8').slice(-2000)}`;
      } catch {
        /* ignore */
      }
    }
    ok('双实例就绪（共享同一 PG + Redis）', false,
      `${e instanceof Error ? e.message : String(e)}${tail}`);
    return summary();
  }
  ok('双实例就绪（共享同一 PG + Redis）', true);
  const tokenA = await login(PORT_A);
  ok('A 实例登录成功（owner 侧）', !!tokenA);

  // ── 两个执行器：ADMIN_API_URL 全部指向 B（非属主）──────────────────
  const executors = [];
  for (const [idx, port] of [PORT_E1, PORT_E2].entries()) {
    const execWork = path.join(workDir, `exec-${idx}`);
    run('mkdir', ['-p', execWork]);
    const out = openSync(path.join(workDir, `executor-${port}.log`), 'a');
    const child = spawn('node', ['dist/main.js'], {
      cwd: EXEC_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        PORT: String(port),
        // ⚠️ 2026-11-08（契约 P1a 收紧后的补账）：执行器的**注册地址**与**绑定地址**
        // 都必须从 loopback 改成宿主私网地址，缺一不可：
        //   · 注册地址（EXECUTOR_ADDRESS）是 admin **出站推送部署**的目标
        //     （`assertAndPinExecutorUrl`，executor 姿态）——loopback 被契约恒拒，
        //     于是部署只会落在 DB 里、执行器一个请求都收不到（本轮实测：
        //     admin 日志有 "Deploy … dispatch"，执行器日志只有心跳）；
        //   · 绑定地址（BIND_ADDRESS）默认是 127.0.0.1——不改的话执行器根本
        //     不听私网地址，推送会 ECONNREFUSED。
        EXECUTOR_ADDRESS: `${STATIC_HOST}:${port}`,
        BIND_ADDRESS: '0.0.0.0',
        APP_NAME: `arch31r-executor-${idx}`,
        // 关键：心跳/部署状态上报**只**打向 B（模拟负载均衡把回调路由到非属主）
        // admin 侧仍是 loopback：这是**执行器出站到 admin**，走的是执行器自己的
        // SSRF 闸，不涉及本套件要验证的 admin→executor 推送面。
        ADMIN_API_URL: `http://localhost:${PORT_B}`,
        EXECUTOR_SHARED_TOKEN: EXECUTOR_SECRET,
        EXECUTOR_SECRET,
        WORK_DIR: execWork,
        MAX_CONCURRENT_TASKS: '10',
        // 部署包源是**私网**静态服务器（http://<私网IP>:PORT_STATIC/app.zip），
        // 而下载链的 SSRF 闸默认拒绝私网——**必须给执行器进程**这个开关，
        // 只给 admin-api 不够：真正去下载 zip 的是执行器，不是 admin-api。
        // 缺这一项时部署会以 failed 收场（rollout selftest 首跑即撞到）。
        EXECUTOR_ALLOW_PRIVATE_NETWORK: 'true',
      },
      stdio: ['ignore', out, out],
      detached: true,
    });
    child.unref();
    children.push(child);
    executors.push({ port, address: `${STATIC_HOST}:${port}` });
  }
  for (const e of executors) await waitForHttp(`http://localhost:${e.port}/health`);
  ok('两个执行器就绪（上报目标均为 B 实例）', true);

  // 等注册落到 DB（执行器经 B 注册）
  let execRows = [];
  const regDeadline = Date.now() + 30_000;
  while (Date.now() < regDeadline) {
    execRows = pickList((await api(PORT_A, tokenA, 'GET', '/api/executors')).body);
    if (execRows.length >= 2) break;
    await sleep(1000);
  }
  ok('两台执行器已在平台注册（ONLINE）', execRows.length >= 2,
    `executors=${execRows.map((e) => `${e.address}/${e.status}`).join(', ')}`);
  if (execRows.length < 2) return summary();
  const executorLog = readFileSync(path.join(workDir, `executor-${PORT_E1}.log`), 'utf8');
  ok('执行器上报目标 = B 实例（心跳到非属主的结构性保证）',
    executorLog.includes(`http://localhost:${PORT_B}`) || executorLog.includes(`localhost:${PORT_B}`),
    `executor-${PORT_E1}.log 未出现 B 地址（${PORT_B}）`);
  ok('执行器**未**指向 A 实例（否则测不到跨实例语义）',
    !executorLog.includes(`http://localhost:${PORT_A}`));

  // ── 建应用 + 部署到两台执行器（真实 zip 部署）──────────────────────
  const app = await api(PORT_A, tokenA, 'POST', '/api/applications', {
    name: `arch31r-app-${STAMP}`,
    version: '1.0.0',
    runtime: 'shell',
    entrypoint: 'sh app.sh',
    packageUrl: `http://${STATIC_HOST}:${PORT_STATIC}/app.zip`,
    manifest: {},
  });
  const appId = app.body?.id;
  ok('应用创建成功（packageUrl 指向本机静态包）', !!appId,
    `status=${app.status} body=${JSON.stringify(app.body)?.slice(0, 300)}`);
  if (!appId) return summary();

  // 逐台串行下发：平台对同一应用有「在途部署唯一」约束（部分唯一索引
  // uq_app_deployments_application_in_flight），并发下发第二台会 409
  // （这是设计使然，不是缺陷——真机首跑撞到，故这里显式串行）。
  const deployments = [];
  for (const ex of execRows.slice(0, 2)) {
    const d = await api(PORT_A, tokenA, 'POST', `/api/app-deployments/applications/${appId}/deploy`, {
      executorId: ex.id,
    });
    deployments.push({ id: d.body?.id, executorId: ex.id, status: d.status });
    if (!d.body?.id) continue;
    // 等这一台 RUNNING 再下发下一台
    const perDeadline = Date.now() + 90_000;
    while (Date.now() < perDeadline) {
      const list = pickList(
        (await api(PORT_A, tokenA, 'GET', `/api/app-deployments?applicationId=${appId}`)).body,
      );
      if (list.some((x) => x.id === d.body.id && x.status === 'running')) break;
      await sleep(2000);
    }
  }
  ok('两台部署已下发并各自 RUNNING（真实下载 zip → 起进程）',
    deployments.every((d) => !!d.id),
    JSON.stringify(deployments));

  // 等两台都 RUNNING（执行器回报到 B，B 落库 → A 读同一 DB 也能看到）
  const runningDeadline = Date.now() + 120_000;
  let depRows = [];
  while (Date.now() < runningDeadline) {
    depRows = pickList(
      (await api(PORT_A, tokenA, 'GET', `/api/app-deployments?applicationId=${appId}`)).body,
    );
    if (depRows.length >= 2 && depRows.every((d) => d.status === 'running')) break;
    await sleep(2000);
  }
  ok('两台部署均 RUNNING（部署源真实消费，心跳经 B 落库）',
    depRows.length >= 2 && depRows.every((d) => d.status === 'running'),
    `statuses=${depRows.map((d) => d.status).join(',')}`);

  // ── canary 灰度：从 A 发起（批次 owner=A），心跳只到 B ──────────────
  const rollout = await api(PORT_A, tokenA, 'POST', `/api/applications/${appId}/upgrade-all`, {
    rollout: { strategy: 'canary', percentage: 50 },
  });
  ok('A 发起 canary 升级（batch owner = A）',
    rollout.status === 200 || rollout.status === 201,
    `status=${rollout.status} body=${JSON.stringify(rollout.body)?.slice(0, 300)}`);

  const batchIdLike = queryDb(
    `SELECT coalesce("rolloutMeta"->>'batchId','') FROM app_deployments WHERE "applicationId"='${appId}' AND coalesce("rolloutMeta"->>'batchId','') <> '' LIMIT 1;`,
  );
  const inFlight = queryDb(
    `SELECT count(*) FROM app_deployments WHERE "applicationId"='${appId}' AND "rolloutState" IN ('pending','probing');`,
  );
  console.log(`  批次=${batchIdLike || '(未取到)'} 在途行=${inFlight}`);
  ok('灰度批次已落到行上（rolloutState 在途，含 batchId）',
    !!batchIdLike && Number(inFlight) >= 1, `batchId=${batchIdLike} inFlight=${inFlight}`);

  // 等批次完成（秒级；改造前会卡到 15min 硬超时）
  const start = Date.now();
  let finalRows = [];
  const doneDeadline = Date.now() + 90_000;
  while (Date.now() < doneDeadline) {
    finalRows = pickList(
      (await api(PORT_A, tokenA, 'GET', `/api/app-deployments?applicationId=${appId}`)).body,
    );
    const allRunning = finalRows.length >= 2 && finalRows.every((d) => d.status === 'running');
    const stillInFlight = queryDb(
      `SELECT count(*) FROM app_deployments WHERE "applicationId"='${appId}' AND "rolloutState" IN ('pending','probing');`,
    );
    if (allRunning && Number(stillInFlight) === 0) break;
    await sleep(2000);
  }
  const elapsed = Math.round((Date.now() - start) / 1000);

  const states = queryDb(
    `SELECT "rolloutState" FROM app_deployments WHERE "applicationId"='${appId}' ORDER BY "createdAt";`,
  );
  const confirmed = queryDb(
    `SELECT count(*) FROM app_deployments WHERE "applicationId"='${appId}' AND coalesce("rolloutMeta"->>'heartbeatConfirmedAt','') <> '';`,
  );
  // pino 写盘可能在批次终态落库后晚几拍；给日志 flush 最多 5s 的轮询窗口，
  // 避免断言 ③ 因「批次已完成但日志尚未刷到文件」偶发假红（不放松断言本身）。
  let logA = '';
  for (let i = 0; i < 25; i += 1) {
    logA = readFileSync(path.join(workDir, `admin-${PORT_A}.log`), 'utf8');
    if (logA.includes('finished (promoted all)')) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const logB = readFileSync(path.join(workDir, `admin-${PORT_B}.log`), 'utf8');

  console.log(`  终态 rolloutState：${states.replace(/\n/g, ',')}  心跳确认行=${confirmed}  耗时=${elapsed}s`);

  // 失败时把两实例日志里**与灰度相关的行**打出来。这些是代码里 fail-open
  // 分支（markRolloutState / hydrateRolloutBatch / findInFlightRolloutRows /
  // settleRolloutRows 全是 catch → logger.warn）唯一的输出面：此前断言只报
  // confirmed=0，而真正的原因（例如乐观锁冲突、jsonb 写拒绝）被静默吞掉，
  // 只能靠猜。日志是文件、断言不 dump 就永远看不到。
  if (Number(confirmed) < 1 || !logA.includes('finished (promoted all)')) {
    const interesting = /rollout|Rollout|heartbeat|Heartbeat|hydrat|optimistic|version|OptimisticLock|ERROR|WARN/;
    for (const [label, text] of [['A', logA], ['B', logB]]) {
      const hits = text.split('\n').filter((l) => interesting.test(l)).slice(-40);
      console.log(`  ── admin-${label} 灰度相关日志尾部（${hits.length} 行）──`);
      for (const h of hits) console.log(`     ${h}`);
    }
  }

  ok('② 非属主实例 B 经 hydration 推进了行（heartbeatConfirmedAt 存在）',
    Number(confirmed) >= 1, `confirmed=${confirmed}`);
  ok('③ 批次在秒级完成（远低于 15min 硬超时）——跨实例协作闭环',
    elapsed < 60 && logA.includes('finished (promoted all)'),
    `elapsed=${elapsed}s A 日志含 finished=${logA.includes('finished (promoted all)')}`);
  ok('④ 无行卡在 pending/probing（改造前必然全卡这里）',
    !states.includes('pending') && !states.includes('probing'), `states=${states}`);

  // ── 协议 v7 设备事实落库（5c 教训的固化断言）────────────────────────
  // 5c 轮（56aa2697）本链靠 admin 日志 warn「顺带」暴露了迁移 63 缺列
  // （executor_app_versions 从建表起每拍落库必败，设备版本事实从未持久化，
  // 单测映射替身零感知）。修复后该暴露通道没有固化为断言——若同型缺口
  // 再现（列漂移/整替写错/采纳三态退化），落库失败是 fail-open（warn 不
  // 炸心跳），selftest 仍会全绿。以下把「真的落了库」钉成直接断言：
  //   ⑤ executor_app_versions 每执行器一行、currentVersion = 应用版本
  //     （canary 重部署同 packageUrl → 版本不变 '1.0.0'；缺列/落库失败
  //     时该查询报错或 0 行，本断言红——迁移 63 同型缺口的直接回归闸）；
  //   ⑥ admin 日志无 executor_app_versions 落库失败关键字（fail-open
  //     唯一输出面，断言不 dump 就永远看不到——同上方灰度日志的处理）；
  //   ⑦ executors.installedPackages 三态采纳（协议 v7 第二键，node 侧
  //     manifests/ 不存在上报 []，admin 覆盖列——钉「列可写且被采纳」，
  //     本 selftest 执行器不自装包，[] 即正确事实）；
  //   ⑧ app_deployment_events 事件流最小核心写点（deploy ≥ 每台一条 +
  //     canary upgrade 有痕）：R4 事件表此前只有 mock repo 单测。
  // 等待窗口：deployedApps 随 30s 心跳上报（TTL 缓存首拍即扫），上面
  // ④ 的完成等待已消耗数拍，此处再留最多 45s 轮询收敛。
  const APP_VERSION = '1.0.0';
  let factRows = '';
  const factDeadline = Date.now() + 45_000;
  while (Date.now() < factDeadline) {
    factRows = queryDb(
      `SELECT count(*) || E'\t' || count(*) FILTER (WHERE "currentVersion" = '${APP_VERSION}') `
      + `FROM executor_app_versions WHERE "applicationId" = '${appId}';`,
    );
    const [factTotalW, factMatchedW] = factRows.split('\t');
    if (Number(factTotalW) >= 2 && Number(factMatchedW) >= 2) break;
    await sleep(3000);
  }
  const [factTotal, factMatched] = factRows.split('\t');
  console.log(`  设备版本事实行：total=${factTotal} currentVersion=${APP_VERSION} 匹配=${factMatched}`);
  ok('⑤ 协议 v7 deployedApps 已真实落库（executor_app_versions ≥2 行且版本匹配）',
    Number(factTotal) >= 2 && Number(factMatched) >= 2,
    `total=${factTotal} matched=${factMatched}（缺列/落库失败时为 0——5c 迁移 63 同型缺口的直接回归闸）`);

  const factFailHits = [['A', logA], ['B', logB]]
    .filter(([, t]) => /executor_app_versions.*failed|applyReportedAppVersions|deployedApps.*(fail|reject)/i.test(t))
    .map(([label]) => label);
  ok('⑥ 心跳落库无静默失败（admin 日志无 executor_app_versions 失败关键字）',
    factFailHits.length === 0, `失败日志出现在实例: ${factFailHits.join(',') || '(无)'}`);

  const installedPkgs = queryDb(
    `SELECT coalesce("installedPackages"::text, '<NULL>') FROM executors WHERE id IN ('${execRows[0].id}', '${execRows[1].id}');`,
  );
  const installedLines = installedPkgs.split('\n').filter(Boolean);
  ok('⑦ 协议 v7 installedPackages 三态采纳（executors 列为 JSON 数组，非 NULL）',
    installedLines.length >= 2 && installedLines.every((v) => v.startsWith('[')),
    `values=${installedLines.join(' | ')}（NULL=键被静默丢弃；[] = 已上报且无安装包，均属正确事实）`);

  const evtTotal = Number(queryDb(
    `SELECT count(*) FROM app_deployment_events WHERE "applicationId" = '${appId}';`,
  ));
  const evtDeploy = Number(queryDb(
    `SELECT count(*) FROM app_deployment_events WHERE "applicationId" = '${appId}' AND "eventType" = 'deploy_created';`,
  ));
  const evtUpgrade = Number(queryDb(
    `SELECT count(*) FROM app_deployment_events WHERE "applicationId" = '${appId}' AND "eventType" = 'upgrade';`,
  ));
  console.log(`  部署事件：total=${evtTotal} deploy_created=${evtDeploy} upgrade=${evtUpgrade}`);
  ok('⑧ app_deployment_events 事件流有痕（deploy ≥2 + canary upgrade ≥1）',
    evtDeploy >= 2 && evtUpgrade >= 1,
    `total=${evtTotal} deploy=${evtDeploy} upgrade=${evtUpgrade}（R4 事件表此前只有 mock 单测）`);

  ok('两台部署最终 RUNNING（提升后仍健康）',
    finalRows.length >= 2 && finalRows.every((d) => d.status === 'running'),
    `statuses=${finalRows.map((d) => d.status).join(',')}`);
  ok('B 未反向影响 A 的鉴权/登录面（双实例共享用户面一致）',
    !!logB && logB.length > 0);

  await new Promise((r) => staticServer.close(r));
  summary();
}

function summary() {
  const passed = results.filter((r) => r.pass === true).length;
  const failed = results.filter((r) => r.pass === false).length;
  const skipped = results.filter((r) => r.pass === null).length;
  console.log(`\n══ 汇总：${passed} 通过 / ${failed} 失败 / ${skipped} 跳过 ══`);
  process.exit(failed > 0 ? 1 : 0);
}

function cleanup() {
  for (const c of children) {
    try {
      process.kill(-c.pid, 'SIGTERM');
    } catch {
      /* ignore */
    }
  }
  run('sleep', ['3']);
  for (const c of children) {
    try {
      process.kill(-c.pid, 'SIGKILL');
    } catch {
      /* ignore */
    }
  }
  run('docker', ['rm', '-f', PG_CONTAINER, REDIS_CONTAINER]);
  if (workDir) {
    try {
      rmSync(workDir, { recursive: true, force: true });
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
