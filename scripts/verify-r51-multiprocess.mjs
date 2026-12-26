#!/usr/bin/env node
/**
 * R51 / Wave 14 (W14-2) —— 双 Nest admin-api 进程副本并发去抖真机断言（第 4 级）
 *
 * 由 scripts/verify-r51-multiprocess.sh 在拉起两个独立 API 副本后调用。
 * 副本启动与环境隔离由 shell 负责；本脚本只观察现有进程，不启动 API。
 * 所有业务写入均走真实 HTTP API（不直接调 service、不直接 insert 业务表）；
 * DB 仅做只读 SELECT 取证，Redis 仅做只读 KEYS / PTTL 取证。
 *
 * 场景：
 *   1. A(:3186) / B(:3187) 分别 GET /api/health、POST /api/auth/login（admin/admin123）
 *      并 GET /api/auth/profile 确认同一 admin 用户 id；跨实例互换 token 验证同一 JWT secret。
 *   2. 副本 A POST /api/kb-docs 建真 KB 文档，记录 docId。
 *   3. 副本 A POST /api/personal-automations 建 mention 规则（actionType=record）。
 *      - 先试 triggerConfig.cooldownMs=2000（服务端 DTO/服务层明确支持则确认持久化值）；
 *      - 若产品不支持该字段，退回 triggerConfig={} 并用默认 mention 冷却窗 1000ms。
 *   4. 并发轮 1：Promise.all 同时向 A、B POST /api/kb-comments（相同 body，mention 本人）
 *      → 断言两边 HTTP 201；轮询 DB 行数稳定 → 断言恰 1 行 run、runCount=1、Redis PTTL>0；
 *      再等 1.5s 二次确认仍为 1（排除双执行后延迟落库）。
 *   5. 冷却窗过期后再并发一轮（仍同时打 A 和 B）→ run 行数 2、runCount=2。
 *   6. kill 副本 A（确认端口不再 200 且进程退出）→ 向 B 单发一轮 → run 行数 3、runCount=3，
 *      B 的 /api/health 仍为 200。
 *
 * 输出：artifacts/verification/r51-multiprocess/evidence.json
 * 失败：process.exitCode=1，并打印两侧 API 日志尾部。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import net from 'node:net';

const ROOT = resolve(import.meta.dirname, '..');
const ARTIFACTS = resolve(ROOT, 'artifacts/verification/r51-multiprocess');
const EVIDENCE_PATH = resolve(ARTIFACTS, 'evidence.json');

const API_A = process.env.R51_API_A || 'http://127.0.0.1:3186';
const API_B = process.env.R51_API_B || 'http://127.0.0.1:3187';
const DB_NAME = process.env.R51_DB_NAME || 'autoflow_r51_replica';
const PG_CONTAINER = process.env.R51_PG_CONTAINER || 'infra-postgres-1';
const PG_USER = process.env.R51_PG_USER || 'autoflow';
const REDIS_CONTAINER = process.env.R51_REDIS_CONTAINER || 'infra-redis-1';
const REDIS_PASSWORD = process.env.R51_REDIS_PASSWORD || '';
const PID_A = Number(process.env.R51_PID_A || 0);
const PID_B = Number(process.env.R51_PID_B || 0);
const LOG_A = process.env.R51_LOG_A || '';
const LOG_B = process.env.R51_LOG_B || '';

const STAMP = new Date().toISOString().replace(/[:.]/g, '-');
const T_START = Date.now();

const evidence = {
  wave: 'R51 / Wave 14',
  slice: 'W14-2',
  verificationLevel: 4,
  verificationLevelMeaning:
    '真实进程内集成 + 多独立 Nest 进程副本（OS 进程级）+ 真 PG + 真 Redis + 真 HTTP（非同进程多实例）',
  startedAt: new Date().toISOString(),
  stamp: STAMP,
  dbName: DB_NAME,
  replicas: {
    A: { baseUrl: API_A, pid: PID_A },
    B: { baseUrl: API_B, pid: PID_B },
  },
  cronEnabled: true,
  cronNote:
    '两个副本均保留默认 @Cron 与 LeaderGate（Redis 选主）；mention 由 DomainEventBus 进程内同步触发，不经 cron 分发，不关闭 cron。',
  healthBefore: null,
  healthDetailed: null,
  processModel: {
    description: '两个独立的 Nest API 进程，各自独立内存空间与 PID，仅共享同一 PostgreSQL 库与同一 Redis 实例',
    A: null,
    B: null,
  },
  redisCooldownCommandsObserved: [],
  logins: null,
  doc: null,
  rule: null,
  cooldown: null,
  rounds: [],
  dbTimeline: [],
  afterKillA: null,
  logTails: {},
  pass: false,
};

let monitorSocket = null;
let monitorReady = false;
let monitorRaw = '';

function startRedisMonitor() {
  return new Promise((resolvePromise, rejectPromise) => {
    const host = process.env.R51_REDIS_HOST || '127.0.0.1';
    const port = Number(process.env.R51_REDIS_PORT || 6379);
    const sock = net.createConnection({ host, port });
    monitorSocket = sock;
    let stage = REDIS_PASSWORD ? 'auth' : 'monitor';
    let buf = '';
    const timer = setTimeout(() => rejectPromise(new Error('Redis MONITOR 握手超时')), 5000);
    sock.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (!monitorReady) {
        buf += text;
        if (stage === 'auth') {
          const noPasswordSet =
            buf.includes('without any password configured') || buf.includes('no password is set');
          if (buf.includes('+OK\r\n') || noPasswordSet) {
            // 与 ioredis handleAuthError 一致：服务端未配置 requirepass 时忽略多余密码继续握手
            stage = 'monitor';
            buf = '';
            sock.write('MONITOR\r\n');
          } else if (buf.includes('-ERR')) {
            clearTimeout(timer);
            rejectPromise(new Error(`Redis AUTH 失败: ${buf}`));
          }
          return;
        }
        if (buf.includes('+OK\r\n')) {
          monitorReady = true;
          clearTimeout(timer);
          resolvePromise();
          monitorRaw += buf.slice(buf.indexOf('+OK\r\n') + 5);
        }
        return;
      }
      monitorRaw += text;
      if (monitorRaw.length > 2_000_000) monitorRaw = monitorRaw.slice(-1_000_000);
    });
    sock.on('error', (err) => {
      if (!monitorReady) {
        clearTimeout(timer);
        rejectPromise(err);
      }
    });
    sock.on('connect', () => {
      if (stage === 'auth') {
        sock.write(`*2\r\n$4\r\nAUTH\r\n$${Buffer.byteLength(REDIS_PASSWORD, 'utf8')}\r\n${REDIS_PASSWORD}\r\n`);
      } else {
        sock.write('MONITOR\r\n');
      }
    });
  });
}

function stopRedisMonitor() {
  if (!monitorSocket) return;
  try {
    monitorSocket.destroy();
  } catch {}
  monitorSocket = null;
}

function extractCooldownLuaSetNxAll() {
  // MONITOR 中 Lua 内部每条 SET 形如：
  // 1798... [0 lua] "SET" "acf:pa:cooldown:<sha256>" "<untilMs>" "PX" "<cooldownMs>" "NX"
  // 每一个 NX 竞争（无论成败）都会有一条；只有原子 SET 成功的那个进程会返回 1 并继续写 run。
  return monitorRaw
    .split(/\r?\n/)
    .filter((line) => line.includes('"SET" "acf:pa:cooldown:') && line.includes('"NX"'))
    .map((line) => {
      const m = line.match(
        /^\+?(\d+\.\d+)\s+\[0 lua\] "SET" "(acf:pa:cooldown:[0-9a-f]{64})" "(\d+)" "PX" "(\d+)" "NX"/i,
      );
      if (!m) return null;
      return {
        tsMs: Math.round(Number(m[1]) * 1000),
        key: m[2],
        untilMs: Number(m[3]),
        pxMs: Number(m[4]),
      };
    })
    .filter(Boolean);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function relMs() {
  return Date.now() - T_START;
}

function unwrap(body) {
  return body && typeof body === 'object' && 'data' in body ? body.data : body;
}

async function api(baseUrl, method, path, { token, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const started = Date.now();
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 500) };
  }
  return {
    status: res.status,
    durationMs: Date.now() - started,
    data: unwrap(json),
    body: json,
  };
}

function psql(sql) {
  const r = spawnSync(
    'docker',
    [
      'exec',
      PG_CONTAINER,
      'psql',
      '-U',
      PG_USER,
      '-d',
      DB_NAME,
      '-v',
      'ON_ERROR_STOP=1',
      '-t',
      '-A',
      '-F',
      '\t',
      '-c',
      sql,
    ],
    { encoding: 'utf8', timeout: 10_000 },
  );
  if (r.status !== 0) {
    throw new Error(`psql failed (${r.status}): ${r.stderr}`);
  }
  return r.stdout.trim();
}

function dbState(ruleId) {
  const safeRuleId = String(ruleId).replace(/'/g, "''");
  const out = psql(
    `SELECT (SELECT count(*) FROM personal_automation_runs WHERE "automationId" = '${safeRuleId}'), ` +
      `(SELECT "runCount" FROM personal_automations WHERE id = '${safeRuleId}'), ` +
      `(SELECT count(*) FROM kb_comments);`,
  );
  const [runs, runCount, comments] = out.split('\n').pop().split('\t').map(Number);
  return { runs, runCount, comments };
}

function redisCli(args) {
  const full = ['exec', REDIS_CONTAINER, 'redis-cli'];
  if (REDIS_PASSWORD) full.push('-a', REDIS_PASSWORD, '--no-auth-warning');
  full.push(...args);
  const r = spawnSync('docker', full, { encoding: 'utf8', timeout: 10_000 });
  if (r.status !== 0) {
    throw new Error(`redis-cli failed (${r.status}): ${r.stderr}`);
  }
  return r.stdout.trim();
}

function cooldownKeyFor(ownerUserId, ruleId) {
  const digest = createHash('sha256')
    .update(`${ownerUserId}\u0000${ruleId}`)
    .digest('hex');
  return `acf:pa:cooldown:${digest}`;
}

function probeCooldown(ownerUserId, ruleId, prefix) {
  const expectedKey = cooldownKeyFor(ownerUserId, ruleId);
  const rawKeys = redisCli(['KEYS', 'acf:pa:cooldown:*']);
  const allKeys = rawKeys ? rawKeys.split('\n').filter(Boolean).sort() : [];
  const found = allKeys.includes(expectedKey);
  const pttl = found ? Number(redisCli(['PTTL', expectedKey])) : -2;
  const info = {
    prefix,
    expectedKey,
    sha256Formula: 'sha256(ownerUserId + "\\0" + ruleId)',
    allCooldownKeysInRedis: allKeys,
    foundExactKey: found,
    matchedByFormula: found && allKeys.length === 1,
    pttlMs: pttl,
    atRelMs: relMs(),
  };
  evidence.dbTimeline.push({ kind: 'redis', ...info });
  return info;
}

function recordDbSnapshot(label) {
  const ruleId = evidence.rule.ruleId;
  const s = dbState(ruleId);
  const snap = { label, at: new Date().toISOString(), atRelMs: relMs(), ...s };
  evidence.dbTimeline.push(snap);
  return snap;
}

async function waitStableAndAssert({ label, expectedRuns, expectedRunCount, timeoutMs = 5000 }) {
  const deadline = Date.now() + timeoutMs;
  const observations = [];
  let last = null;
  let stableSince = null;
  while (Date.now() < deadline) {
    const s = dbState(evidence.rule.ruleId);
    const atRel = relMs();
    observations.push({ atRelMs: atRel, runs: s.runs, runCount: s.runCount });
    if (s.runs === expectedRuns && s.runCount === expectedRunCount) {
      if (!last || last.runs !== s.runs || last.runCount !== s.runCount) {
        stableSince = Date.now();
      } else if (Date.now() - stableSince >= 250) {
        last = s;
        break;
      }
      last = s;
    } else {
      stableSince = null;
      last = s;
    }
    await sleep(80);
  }
  evidence.dbTimeline.push({
    label,
    kind: 'poll-window',
    expectedRuns,
    expectedRunCount,
    observations,
    atRelMs: relMs(),
  });
  const finalNow = dbState(evidence.rule.ruleId);
  assert.equal(
    finalNow.runs,
    expectedRuns,
    `${label}: personal_automation_runs 行数预期 ${expectedRuns}，实测 ${finalNow.runs}（轮询窗口内序列 ${JSON.stringify(observations)}）`,
  );
  assert.equal(
    finalNow.runCount,
    expectedRunCount,
    `${label}: personal_automations.runCount 预期 ${expectedRunCount}，实测 ${finalNow.runCount}`,
  );
  return { stableSnapshot: { ...finalNow, atRelMs: relMs() }, observations };
}

function tailFile(file, lines = 40) {
  if (!file) return '';
  try {
    const content = readFileSync(file, 'utf8');
    return content.split(/\r?\n/).slice(-lines).join('\n');
  } catch (err) {
    return `<unavailable: ${err.message}>`;
  }
}

async function main() {
  mkdirSync(ARTIFACTS, { recursive: true });

  // 0. 两副本 health
  const healthA = await api(API_A, 'GET', '/api/health');
  const healthB = await api(API_B, 'GET', '/api/health');
  evidence.healthBefore = {
    A: { httpStatus: healthA.status, body: healthA.data, atRelMs: relMs() },
    B: { httpStatus: healthB.status, body: healthB.data, atRelMs: relMs() },
  };
  assert.equal(healthA.status, 200, `副本 A /api/health 非 200: ${JSON.stringify(healthA.body)}`);
  assert.equal(healthB.status, 200, `副本 B /api/health 非 200: ${JSON.stringify(healthB.body)}`);
  console.log(`[0] health OK: A=${healthA.status} (${healthA.data?.status}), B=${healthB.status} (${healthB.data?.status})`);

  // 记录进程身份（证明是不同 PID 的独立 OS 进程）+ 只读 /api/health/ready 探针
  const psOut = spawnSync('ps', ['-o', 'pid=,ppid=,command=', '-p', `${PID_A},${PID_B}`], {
    encoding: 'utf8',
  }).stdout;
  for (const line of psOut.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const m = line.match(/^(\d+)\s+(\d+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const entry = {
      pid,
      ppid: Number(m[2]),
      command: m[3],
      cwd: process.env.R51_RUNTIME_DIR || `${ROOT}/apps/admin-api`,
      runtimeSnapshotNote: '由共享工作区 apps/admin-api/dist 快照到独立临时目录，避免其它并发 build 清空 dist 影响本验收',
    };
    if (pid === PID_A) evidence.processModel.A = entry;
    if (pid === PID_B) evidence.processModel.B = entry;
  }
  assert.ok(evidence.processModel.A && evidence.processModel.B, '未能从 ps 确认 A/B 两个进程');
  assert.notEqual(PID_A, PID_B, 'A/B PID 必须不同');

  await startRedisMonitor();

  // 1. 两边分别登录 + profile + 跨实例 token 互换验证
  const loginA = await api(API_A, 'POST', '/api/auth/login', {
    body: { username: 'admin', password: 'admin123' },
  });
  const loginB = await api(API_B, 'POST', '/api/auth/login', {
    body: { username: 'admin', password: 'admin123' },
  });
  assert.ok(
    loginA.status === 200 || loginA.status === 201,
    `A 登录失败: status=${loginA.status} error=${loginA.data?.message ?? JSON.stringify(loginA.body?.error ?? loginA.body?.message ?? '')}`,
  );
  assert.ok(
    loginB.status === 200 || loginB.status === 201,
    `B 登录失败: status=${loginB.status} error=${loginB.data?.message ?? ''}`,
  );
  assert.ok(loginA.data?.accessToken, 'A login 未返回 accessToken');
  assert.ok(loginB.data?.accessToken, 'B login 未返回 accessToken');

  const tokenA = loginA.data.accessToken;
  const tokenB = loginB.data.accessToken;
  const [profAA, profAB, profBA, profBB] = await Promise.all([
    api(API_A, 'GET', '/api/auth/profile', { token: tokenA }),
    api(API_B, 'GET', '/api/auth/profile', { token: tokenA }),
    api(API_A, 'GET', '/api/auth/profile', { token: tokenB }),
    api(API_B, 'GET', '/api/auth/profile', { token: tokenB }),
  ]);
  assert.equal(profAA.status, 200, `profileA(A token) failed: ${JSON.stringify(profAA.body)}`);
  assert.equal(profBB.status, 200, `profileB(B token) failed: ${JSON.stringify(profBB.body)}`);
  assert.equal(profAB.status, 200, `B 不接受 A 签发的 token（JWT secret 不一致？）: ${JSON.stringify(profAB.body)}`);
  assert.equal(profBA.status, 200, `A 不接受 B 签发的 token（JWT secret 不一致？）: ${JSON.stringify(profBA.body)}`);

  const adminUserId = String(profAA.data.id);
  assert.equal(String(profBB.data.id), adminUserId, '两边登录用户 id 不一致');
  assert.equal(String(profAB.data.id), adminUserId, '跨实例 token 解析用户不一致');
  assert.equal(String(profBA.data.id), adminUserId, '跨实例 token 解析用户不一致');
  const [readyA, readyB] = await Promise.all([
    api(API_A, 'GET', '/api/health/ready'),
    api(API_B, 'GET', '/api/health/ready'),
  ]);
  evidence.healthDetailed = {
    readyProbe: { A: { httpStatus: readyA.status, body: readyA.data }, B: { httpStatus: readyB.status, body: readyB.data } },
    publicHealthDegradedNote:
      healthA.data?.status === 'degraded'
        ? '空专属库无在线 executor，computeFullHealth 聚合 executors 组件返回 degraded（DB/Redis 就绪探针 /api/health/ready 见上）'
        : null,
  };
  evidence.logins = {
    A: { httpStatus: loginA.status },
    B: { httpStatus: loginB.status },
    adminUserId,
    adminUsername: profAA.data.username,
    roles: profAA.data.role ?? profAA.data.roles ?? null,
    crossInstanceTokensAccepted: true,
    sameJwtSecretVerified: true,
  };
  console.log(`[1] 双副本登录 OK: adminUserId=${adminUserId}，跨实例 token 互认`);

  // 2. 副本 A 真 API 建 KB 文档
  const docRes = await api(API_A, 'POST', '/api/kb-docs', {
    token: tokenA,
    body: {
      title: `R51 replica debounce doc ${STAMP}`,
      content: 'W14-2 双进程副本规则级去抖验收知识库文档。',
      visibility: 'private',
    },
  });
  assert.equal(docRes.status, 201, `POST /api/kb-docs 失败: ${JSON.stringify(docRes.body)}`);
  const docId = docRes.data?.id;
  assert.ok(docId, 'kb-docs 响应缺 id');
  evidence.doc = {
    httpStatus: docRes.status,
    docId,
    createdVia: 'HTTP POST /api/kb-docs on replica A',
    title: docRes.data.title,
  };
  console.log(`[2] 创建 KB 文档 OK: docId=${docId} (HTTP ${docRes.status})`);

  // 3. 副本 A 建 mention 规则：优先显式 cooldownMs=2000（产品支持时延长冷却窗便于二次确认），不支持则默认
  const desiredCooldownMs = 2000;
  let ruleRes = await api(API_A, 'POST', '/api/personal-automations', {
    token: tokenA,
    body: {
      name: `R51 replica debounce ${STAMP}`,
      triggerType: 'mention',
      actionType: 'record',
      triggerConfig: { cooldownMs: desiredCooldownMs },
    },
  });
  let usedCooldownMs = desiredCooldownMs;
  let cooldownSource = 'explicit triggerConfig.cooldownMs';
  if (ruleRes.status >= 400) {
    console.log(
      `[3] triggerConfig.cooldownMs 未被接受（HTTP ${ruleRes.status}），退回默认 mention 冷却窗: ${JSON.stringify(ruleRes.body).slice(0, 300)}`,
    );
    ruleRes = await api(API_A, 'POST', '/api/personal-automations', {
      token: tokenA,
      body: {
        name: `R51 replica debounce ${STAMP}`,
        triggerType: 'mention',
        actionType: 'record',
        triggerConfig: {},
      },
    });
    usedCooldownMs = 1000;
    cooldownSource = 'default PERSONAL_AUTOMATION_DEFAULT_COOLDOWN_MS.mention';
  }
  assert.equal(ruleRes.status, 201, `POST /api/personal-automations 失败: ${JSON.stringify(ruleRes.body)}`);
  const ruleId = ruleRes.data?.id;
  const ownerUserId = String(ruleRes.data?.ownerUserId);
  assert.ok(ruleId, 'personal-automations 响应缺 id');
  assert.equal(ownerUserId, adminUserId, '规则 ownerUserId 与 adminUserId 不一致');
  const persistedCooldownMs = ruleRes.data?.triggerConfig?.cooldownMs;
  if (typeof persistedCooldownMs === 'number') {
    usedCooldownMs = persistedCooldownMs;
  } else {
    usedCooldownMs = 1000;
    cooldownSource = 'triggerConfig.cooldownMs not persisted -> default 1000ms';
  }
  evidence.rule = {
    httpStatus: ruleRes.status,
    ruleId,
    ownerUserId,
    name: ruleRes.data.name,
    triggerType: ruleRes.data.triggerType,
    actionType: ruleRes.data.actionType,
    triggerConfig: ruleRes.data.triggerConfig,
    enabled: ruleRes.data.enabled,
    initialRunCount: ruleRes.data.runCount,
    effectiveCooldownMs: usedCooldownMs,
    cooldownSource,
  };
  evidence.cooldown = {
    effectiveCooldownMs: usedCooldownMs,
    cooldownSource,
    keyPrefix: 'acf:pa:cooldown:',
    expectedRedisKey: cooldownKeyFor(ownerUserId, ruleId),
  };
  assert.equal(evidence.rule.initialRunCount, 0, '新建规则初始 runCount 应为 0');
  console.log(
    `[3] 创建 mention 规则 OK: ruleId=${ruleId}, cooldownMs=${usedCooldownMs} (${cooldownSource})`,
  );

  recordDbSnapshot('before-round-1');

  // 4. 并发轮 1：同时打 A 与 B
  const body1 = {
    docId,
    content: `R51 replica concurrency probe ${STAMP} round1`,
    mentionUserIds: [adminUserId],
  };
  const tR1StartEpoch = Date.now();
  const tR1Start = relMs();
  const [r1A, r1B] = await Promise.all([
    api(API_A, 'POST', '/api/kb-comments', { token: tokenA, body: body1 }),
    api(API_B, 'POST', '/api/kb-comments', { token: tokenB, body: body1 }),
  ]);
  const r1ReturnedRelMs = relMs();
  recordDbSnapshot('immediately-after-http-round-1');
  const w1 = await waitStableAndAssert({
    label: 'round-1-after-5s-stability',
    expectedRuns: 1,
    expectedRunCount: 1,
    timeoutMs: 5000,
  });
  const r1WindowEndEpoch = Date.now();
  const redis1 = probeCooldown(ownerUserId, ruleId, 'round-1-right-after-stable');
  assert.ok(
    redis1.pttlMs > 0,
    `round 1 Redis PTTL 预期 > 0，实测 ${redis1.pttlMs}（key=${redis1.expectedKey}，foundExactKey=${redis1.foundExactKey}）`,
  );

  // 收集本轮窗口内 Redis 侧真实的 SET NX 竞争次数（MONITOR 观测 Lua SET NX）
  await sleep(100);
  const allSetNxR1 = extractCooldownLuaSetNxAll().filter(
    (x) => x.key === evidence.cooldown.expectedRedisKey && x.tsMs >= tR1StartEpoch - 100 && x.tsMs <= r1WindowEndEpoch + 300,
  );
  const spreadR1 = allSetNxR1.length >= 2 ? allSetNxR1[allSetNxR1.length - 1].tsMs - allSetNxR1[0].tsMs : null;

  // 1.5s 后二次确认仍为 1（且该时点第二轮并发未发出）
  await sleep(1500);
  const after15Db = recordDbSnapshot('round-1-plus-1.5s-still-1');
  assert.equal(
    after15Db.runs,
    1,
    `round 1 等 1.5s 后 run 行数变成 ${after15Db.runs}（非并发去抖成功而是延迟双执行？）`,
  );
  assert.equal(after15Db.runCount, 1, `round 1 等 1.5s 后 runCount 变成 ${after15Db.runCount}`);
  const redis1Later = probeCooldown(ownerUserId, ruleId, 'round-1-after-1.5s');
  evidence.rounds.push({
    round: 1,
    kind: 'concurrent-A-and-B',
    content: body1.content,
    startedAtRelMs: tR1Start,
    bothHttpReturnedAtRelMs: r1ReturnedRelMs,
    httpStatus: { A: r1A.status, B: r1B.status },
    commentIds: { A: r1A.data?.id ?? null, B: r1B.data?.id ?? null },
    both201: r1A.status === 201 && r1B.status === 201,
    non201Note:
      r1A.status === 201 && r1B.status === 201
        ? null
        : '至少一侧非 201（未放宽为通过）：如实记录实际 run 行数与 runCount',
    dbAfterStable: w1.stableSnapshot,
    dbAfterExtra1500ms: after15Db,
    runCount: after15Db.runCount,
    redis: { atStable: redis1, after1500ms: redis1Later },
    redisSetNxContention: {
      attemptsInWindow: allSetNxR1.length,
      pxValues: allSetNxR1.map((x) => x.pxMs),
      spreadMsBetweenFirstAndLastSetNx: spreadR1,
      timestampsMs: allSetNxR1.map((x) => x.tsMs),
      meaning:
        'MONITOR 捕获 Lua 内 SET ... NX 共 N 次 ⇒ N 个执行流确实并发竞争同一 Redis 冷却键；DB 只落 1 行说明其余 NX 返回 0 被冷却拦截（非只有一个请求到达）',
    },
  });
  console.log(
    `[4] 并发轮 1 实测: HTTP A=${r1A.status}, B=${r1B.status}; runs=${after15Db.runs}, runCount=${after15Db.runCount}; Redis PTTL=${redis1.pttlMs}ms (1.5s 后 ${redis1Later.pttlMs}ms); 窗口内 SET NX 竞争次数=${allSetNxR1.length}`,
  );

  // 严格断言并发轮必须为 201、DB 恰 1 行、PTTL>0、且确有 >=2 个执行流竞争同一 Redis 键
  assert.equal(r1A.status, 201, `round 1 A POST /api/kb-comments 非 201: ${JSON.stringify(r1A.body)}`);
  assert.equal(r1B.status, 201, `round 1 B POST /api/kb-comments 非 201: ${JSON.stringify(r1B.body)}`);
  assert.equal(after15Db.runs, 1, '并发轮 1 后 run 行数不为 1');
  assert.equal(after15Db.runCount, 1, '并发轮 1 后 runCount 不为 1');
  assert.ok(
    allSetNxR1.length >= 2,
    `并发轮 1 窗口内只观测到 ${allSetNxR1.length} 次 SET NX（预期两副本都发出 NX 竞争）`,
  );

  // 5. 等冷却窗过期（以 Redis PTTL 耗尽为准，避免只睡固定时间）后再并发一轮 → 2
  const cooldownStartRel = relMs();
  const ptllDeadline = Date.now() + usedCooldownMs + 3000;
  let ptllRemaining = probeCooldown(ownerUserId, ruleId, 'round-2-before-wait').pttlMs;
  while (ptllRemaining > 0 && Date.now() < ptllDeadline) {
    await sleep(Math.min(Math.max(ptllRemaining + 50, 100), 600));
    const s = dbState(ruleId);
    assert.equal(s.runs, 1, `等待冷却过期期间 DB 行数意外变为 ${s.runs}（cron 或其它触发干扰？）`);
    ptllRemaining = Number(redisCli(['PTTL', evidence.cooldown.expectedRedisKey]));
  }
  assert.ok(ptllRemaining <= 0, `冷却键在预期窗口后仍存在（PTTL=${ptllRemaining}）`);

  const body2 = {
    docId,
    content: `R51 replica concurrency probe ${STAMP} round2-after-cooldown`,
    mentionUserIds: [adminUserId],
  };
  const tR2StartEpoch = Date.now();
  const tR2Start = relMs();
  const [r2A, r2B] = await Promise.all([
    api(API_A, 'POST', '/api/kb-comments', { token: tokenA, body: body2 }),
    api(API_B, 'POST', '/api/kb-comments', { token: tokenB, body: body2 }),
  ]);
  const r2ReturnedRelMs = relMs();
  recordDbSnapshot('immediately-after-http-round-2');
  await waitStableAndAssert({
    label: 'round-2-stability',
    expectedRuns: 2,
    expectedRunCount: 2,
    timeoutMs: 5000,
  });
  const r2WindowEndEpoch = Date.now();
  const redis2 = probeCooldown(ownerUserId, ruleId, 'round-2-right-after-stable');
  await sleep(1500);
  const allSetNxR2 = extractCooldownLuaSetNxAll().filter(
    (x) => x.key === evidence.cooldown.expectedRedisKey && x.tsMs >= tR2StartEpoch - 100 && x.tsMs <= r2WindowEndEpoch + 300,
  );
  const r2ConfirmDb = recordDbSnapshot('round-2-plus-1.5s-still-2');
  evidence.rounds.push({
    round: 2,
    kind: 'concurrent-A-and-B-after-cooldown-expired',
    waitForCooldownStartRelMs: cooldownStartRel,
    content: body2.content,
    startedAtRelMs: tR2Start,
    bothHttpReturnedAtRelMs: r2ReturnedRelMs,
    httpStatus: { A: r2A.status, B: r2B.status },
    commentIds: { A: r2A.data?.id ?? null, B: r2B.data?.id ?? null },
    both201: r2A.status === 201 && r2B.status === 201,
    dbAfterPlus1500ms: r2ConfirmDb,
    runCount: r2ConfirmDb.runCount,
    redis: redis2,
    redisSetNxContention: {
      attemptsInWindow: allSetNxR2.length,
      pxValues: allSetNxR2.map((x) => x.pxMs),
      spreadMsBetweenFirstAndLastSetNx: allSetNxR2.length >= 2 ? allSetNxR2[allSetNxR2.length - 1].tsMs - allSetNxR2[0].tsMs : null,
      timestampsMs: allSetNxR2.map((x) => x.tsMs),
    },
  });
  console.log(
    `[5] 冷却过期后并发轮 2 实测: HTTP A=${r2A.status}, B=${r2B.status}; runs=${r2ConfirmDb.runs}, runCount=${r2ConfirmDb.runCount}; Redis PTTL=${redis2.pttlMs}ms; 窗口内 SET NX 竞争次数=${allSetNxR2.length}`,
  );
  assert.equal(r2A.status, 201, `round 2 A HTTP 状态非 201: ${JSON.stringify(r2A.body)}`);
  assert.equal(r2B.status, 201, `round 2 B HTTP 状态非 201: ${JSON.stringify(r2B.body)}`);
  assert.equal(r2ConfirmDb.runs, 2, `冷却过期后并发轮 2 run 行数预期 2，实测 ${r2ConfirmDb.runs}`);
  assert.equal(r2ConfirmDb.runCount, 2, `冷却过期后并发轮 2 runCount 预期 2，实测 ${r2ConfirmDb.runCount}`);
  assert.ok(
    allSetNxR2.length >= 2,
    `并发轮 2 窗口内只观测到 ${allSetNxR2.length} 次 SET NX（预期两副本都发出 NX 竞争）`,
  );

  // 6. kill 副本 A，再向 B 发一轮 → 3
  assert.ok(PID_A > 0, '缺少副本 A 的 PID 环境变量 R51_PID_A');
  try {
    process.kill(PID_A, 'SIGKILL');
  } catch (err) {
    assert.equal(err.code, 'ESRCH', `kill A(${PID_A}) 失败: ${err.message}`);
  }
  const killAtRelMs = relMs();
  // 确认 A 进程已死（或已成僵尸被回收）且 /api/health 不可达
  const isPidDeadOrZombie = (pid) => {
    const r = spawnSync('ps', ['-o', 'state=', '-p', String(pid)], { encoding: 'utf8' });
    if (r.status !== 0 || !r.stdout.trim()) return true;
    return r.stdout.trim().startsWith('Z');
  };
  let pidAGone = isPidDeadOrZombie(PID_A);
  let aHttpProbe = 0;
  for (let i = 0; i < 40; i++) {
    pidAGone = isPidDeadOrZombie(PID_A);
    aHttpProbe = await fetch(`${API_A}/api/health`, {
      signal: AbortSignal.timeout(1000),
    })
      .then((res) => res.status)
      .catch(() => 0);
    if (aHttpProbe === 0 && pidAGone) break;
    await sleep(100);
  }
  pidAGone = isPidDeadOrZombie(PID_A);
  let healthAAfterKill = 0;
  try {
    const r = await fetch(`${API_A}/api/health`, { signal: AbortSignal.timeout(1000) });
    healthAAfterKill = r.status;
  } catch {
    healthAAfterKill = 0;
  }

  // 副本 A 被杀时，Redis 冷却键可能仍在第 2 轮的冷却窗内：等冷却过期再打 B，
  // 确保第 3 轮验证的是「单副本继续工作」，而非冷却拦截。
  let ptllBeforeR3 = Number(redisCli(['PTTL', evidence.cooldown.expectedRedisKey]));
  const r3CooldownDeadline = Date.now() + usedCooldownMs + 3000;
  while (ptllBeforeR3 > 0 && Date.now() < r3CooldownDeadline) {
    await sleep(Math.min(Math.max(ptllBeforeR3 + 50, 100), 500));
    ptllBeforeR3 = Number(redisCli(['PTTL', evidence.cooldown.expectedRedisKey]));
  }

  const body3 = {
    docId,
    content: `R51 replica concurrency probe ${STAMP} round3-B-only-after-killing-A`,
    mentionUserIds: [adminUserId],
  };
  const r3B = await api(API_B, 'POST', '/api/kb-comments', { token: tokenB, body: body3 });
  await waitStableAndAssert({
    label: 'round-3-after-A-killed',
    expectedRuns: 3,
    expectedRunCount: 3,
    timeoutMs: 5000,
  });
  await sleep(1500);
  const r3ConfirmDb = recordDbSnapshot('round-3-after-A-killed-plus-1.5s');
  const healthBAfter = await api(API_B, 'GET', '/api/health');
  const redis3 = probeCooldown(ownerUserId, ruleId, 'round-3-after-A-killed');

  evidence.afterKillA = {
    killSignal: 'SIGKILL',
    pidA: PID_A,
    pidB: PID_B,
    killedAtRelMs: killAtRelMs,
    pidAProcessGone: pidAGone,
    healthAAfterKillHttpStatus: healthAAfterKill,
    healthBHttpStatus: healthBAfter.status,
    healthBBody: healthBAfter.data,
    round3: {
      target: 'B only',
      content: body3.content,
      httpStatusB: r3B.status,
      body: r3B.status === 201 ? undefined : r3B.body,
      commentId: r3B.data?.id ?? null,
      dbRuns: r3ConfirmDb.runs,
      runCount: r3ConfirmDb.runCount,
      redis: redis3,
    },
  };
  console.log(
    `[6] kill A 后单副本 B 实测: A health=${healthAAfterKill} (进程消失=${pidAGone}), B health=${healthBAfter.status}, B POST comments=${r3B.status}; runs=${r3ConfirmDb.runs}, runCount=${r3ConfirmDb.runCount}`,
  );

  assert.equal(pidAGone, true, `kill A 后进程 PID=${PID_A} 仍存在`);
  assert.equal(healthAAfterKill, 0, `kill A 后 A 仍可访问（HTTP ${healthAAfterKill}）`);
  assert.equal(healthBAfter.status, 200, 'kill A 后 B 不健康');
  assert.equal(r3B.status, 201, `kill A 后 B POST /api/kb-comments 非 201: ${JSON.stringify(r3B.body)}`);
  assert.equal(r3ConfirmDb.runs, 3, `kill A 后 run 行数预期 3，实测 ${r3ConfirmDb.runs}`);
  assert.equal(r3ConfirmDb.runCount, 3, `kill A 后 runCount 预期 3，实测 ${r3ConfirmDb.runCount}`);

  // 额外取证：拉取 3 条 run 的 payload 溯源（commentId 来自哪些进程创建的评论）
  const runRowsRaw = psql(
    `SELECT id, status, payload->>'commentId' FROM personal_automation_runs WHERE "automationId" = '${ruleId}' ORDER BY "createdAt" ASC;`,
  );
  evidence.runRowsDetail = runRowsRaw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id, status, commentId] = line.split('\t');
      const byComment = [
        ...evidence.rounds.map((r) => ({ label: `round-${r.round}-A`, id: r.commentIds?.A })),
        ...evidence.rounds.map((r) => ({ label: `round-${r.round}-B`, id: r.commentIds?.B })),
        { label: 'round-3-B', id: evidence.afterKillA.round3.commentId },
      ].find((x) => x.id === commentId);
      return { id, status, commentId, executedForComment: byComment?.label ?? null };
    });

  evidence.pass = true;
}

main()
  .catch((err) => {
    evidence.pass = false;
    evidence.error = err && err.stack ? err.stack : String(err);
    console.error(`✗ W14-2 验收断言失败：${err && err.message ? err.message : err}`);
    for (const [label, file] of [['A', LOG_A], ['B', LOG_B]]) {
      const tail = tailFile(file, 45);
      evidence.logTails[label] = tail;
      console.error(`── admin-api ${label} 日志尾部 ──\n${tail}`);
    }
    process.exitCode = 1;
  })
  .finally(() => {
    stopRedisMonitor();
    const allLuaSetNx = extractCooldownLuaSetNxAll();
    evidence.redisCooldownCommandsObserved = evidence.rule
      ? allLuaSetNx.filter((x) => x.key === evidence.cooldown.expectedRedisKey)
      : allLuaSetNx;
    evidence.redisCooldownCommandSummary = {
      totalLuaSetNxOnThisRuleKey: evidence.redisCooldownCommandsObserved.length,
      note: 'MONITOR 观测到 Lua 内 SET ... PX ... NX 的每条命令（含返回 0 的失败 NX 竞争）。单轮并发出现 >=2 条 NX 而 DB 只新增 1 行 run，直接证明两进程并发竞争同一键且由 Redis 原子裁决出唯一胜者。',
    };
    evidence.finishedAt = new Date().toISOString();
    evidence.totalDurationMs = relMs();
    evidence.logTails.A = evidence.logTails.A || tailFile(LOG_A, 25);
    evidence.logTails.B = evidence.logTails.B || tailFile(LOG_B, 25);
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 2) + '\n');
    console.log(`证据已写入：${EVIDENCE_PATH}（pass=${evidence.pass}, 耗时=${evidence.totalDurationMs}ms）`);
  });
