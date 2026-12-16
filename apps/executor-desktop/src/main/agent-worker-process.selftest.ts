/**
 * N-06①：agent-worker 主进程侧 handle 守卫——真 spawn、真协议、真自愈。
 *
 * 三层：
 *   A. 假 worker（本用例现场写入 tmpdir 的 .cjs）钉协议往返/统计推送/优雅
 *      退出/意外退出收敛与畸形事件容错；
 *   B. 假 worker 崩溃 → tick 自愈重启（in-place 换脚本文件）；
 *   C. **真 bundle 冒烟**（test:main 链先跑 build:agent-worker）：ELECTRON_
 *      RUN_AS_NODE 形态下 worker 可启动、packageRoot 契约（browsers.json
 *      可读）成立、对不可达中台如实收敛 poll 失败——打包布局契约每一次
 *      test:main 都被真实复验，bundle 布局漂移即红。
 * Run via: npm run test:main
 */

import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AgentWorkerHandle } from './agent-worker-process';

const WATCHDOG_MS = 60_000;
const watchdog = setTimeout(() => {
  console.error('agent-worker-process.selftest: WATCHDOG TIMEOUT — a worker never settled');
  process.exit(1);
}, WATCHDOG_MS);
watchdog.unref?.();

const quietLog = { info: () => undefined, warn: () => undefined, error: () => undefined };

/** 协议脚本模板：STAGE 控制行为分叉（init 后是否崩溃、tick 返回什么）。 */
function fakeWorkerSource(stage: string): string {
  // 事先算成纯字面量，避免在模板里嵌判断表达式（转义一层就容易写错）。
  const statsWorking = stage === 'report-working' ? 'true' : 'false';
  return `
'use strict';
const readline = require('readline');
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
send({ t: 'ready', playwrightContract: { browsersJson: false } });
let statsWorking = false;
setInterval(() => {
  // T3：'report-working' 形态每一轮都报 working:true（否则 50ms 后的下一轮会把
  // init 里那次 working:true 覆盖回 false，restartWhenIdle 的让路分支测不到）。
  if (statsWorking) send({ t: 'stats', stats: { working: ${statsWorking}, lastAssignmentId: 'fake', lastOutcome: null, processed: 1, lastEffectiveProfile: null } });
}, 50).unref();
const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', (line) => {
  let req; try { req = JSON.parse(line); } catch { return; }
  switch (req.t) {
    case 'init':
      if (${JSON.stringify(stage)} === 'crash-on-init') process.exit(9);
      // T3：把本次 spawn 的 env 探针落盘（仅当调用方设置 ACF_FAKE_ENV_PROBE 时生效）。
      // 用来断言「spawn env 的函数形态每次 spawn 现算」——重启后必须拿到新值。
      if (process.env.ACF_FAKE_ENV_PROBE) {
        try {
          require('fs').writeFileSync(process.env.ACF_FAKE_ENV_PROBE, String(process.env.ACF_TEST_ENV_MARK || ''));
        } catch (e) { /* 探针失败不影响协议 */ }
      }
      statsWorking = true;
      // B：'report-working' = 「正在处理指派」的形态（restartWhenIdle 必须让路）；
      // 该形态的 working:true 由上面的 50ms 心跳持续上报。
      send({ t: 'stats', stats: { working: false, lastAssignmentId: null, lastOutcome: null, processed: 0, lastEffectiveProfile: null } });
      return;
    case 'tick':
      // B：'no-tick-result' = 「收到了 tick 却永不回结果」的卡死形态。
      if (${JSON.stringify(stage)} === 'no-tick-result') return;
      send({ t: 'tick-result', worked: true, detail: 'fake-tick' });
      send({ t: 'not-a-known-event', junk: true }); // 畸形事件不得影响后续协议
      return;
    case 'withdraw':
      // P2：'no-withdraw-ack' = 「收到 withdraw 却永不回 ack」的卡死形态
      //（主循环被堵死 / 撤权的 HTTP 悬挂）。
      if (${JSON.stringify(stage)} === 'no-withdraw-ack') return;
      send({ t: 'withdraw-done' });
      return;
    case 'shutdown':
      setTimeout(() => process.exit(0), 30);
      return;
  }
});
process.stdin.on('close', () => process.exit(0));
`;
}

const WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-agent-worker-selftest-'));
const FAKE_ENTRY = path.join(WORKDIR, 'fake-worker.cjs');
fs.writeFileSync(FAKE_ENTRY, fakeWorkerSource('ok'));

const CONFIG = {
  agentEnabled: true,
  adminApiUrl: 'http://127.0.0.1:9',
  executorToken: 'selftest-token',
  agent: { preset: 'standard' },
} as const;

function makeHandle(entry: string, onUnexpectedExit?: () => void): AgentWorkerHandle {
  return new AgentWorkerHandle({
    address: 'selftest:1',
    workDir: WORKDIR,
    config: { ...CONFIG },
    entryPath: entry,
    spawnEnv: { ...process.env },
    log: quietLog,
    onUnexpectedExit,
  });
}

async function testFakeWorkerRoundTrip(): Promise<void> {
  const statsSeen: number[] = [];
  const h = new AgentWorkerHandle({
    address: 'selftest:1',
    workDir: WORKDIR,
    config: { ...CONFIG },
    entryPath: FAKE_ENTRY,
    spawnEnv: { ...process.env },
    log: quietLog,
    onStats: (s) => statsSeen.push(s.processed),
  });
  const ready = await h.start();
  assert.strictEqual(ready.t, 'ready');

  const tick = await h.tick();
  assert.deepStrictEqual(tick, { worked: true, detail: 'fake-tick' });

  // 畸形事件不毒化协议流：第二发 tick 照常往返
  const tick2 = await h.tick();
  assert.strictEqual(tick2.worked, true);

  assert.ok(statsSeen.length >= 1, 'stats 消息必须到达 onStats 回调');

  assert.deepStrictEqual(
    await h.withdraw(),
    { ok: true },
    '正常 worker 的 withdraw 必须如实回 ok:true（形状对调用方可判）',
  );

  const exitPromise = h.shutdownWhenIdle();
  await exitPromise;
  assert.strictEqual(h.alive, false);
}

async function testCrashAndSelfHeal(): Promise<void> {
  fs.writeFileSync(FAKE_ENTRY, fakeWorkerSource('crash-on-init'));
  const unexpected: number[] = [];
  const h = makeHandle(FAKE_ENTRY, () => unexpected.push(1));
  await h.start();
  // worker 在 init 即退出(9)：tick 的在飞请求必须被 exit 收敛，不得悬挂
  const first = await h.tick();
  assert.strictEqual(first.worked, false);
  assert.ok(
    (first.detail ?? '').includes('worker exited during tick') ||
      (first.detail ?? '').includes('respawn failed'),
    `crash 必须如实收敛，实际 detail=${first.detail}`,
  );
  assert.strictEqual(h.alive, false);
  assert.ok(unexpected.length >= 1, '意外退出必须触发 onUnexpectedExit');

  // 原地换回健康脚本：下一次 tick 自愈重启并恢复正常往返
  fs.writeFileSync(FAKE_ENTRY, fakeWorkerSource('ok'));
  const healed = await h.tick();
  assert.strictEqual(healed.worked, true, `自愈重启后 tick 必须恢复，实际 detail=${healed.detail}`);
  h.kill();
}

/**
 * B：tick 看门狗——worker 收到 tick 却永不回 tick-result。
 *
 * 现实形态：stdin 半死 / worker 主循环被浏览器子进程堵死。旧实现里 tickPending
 * 永不落定 ⇒ single-flight 永久成立 ⇒ index.ts 跳过后续所有 tick（托管永久空转），
 * 身份状态机看到 tickInFlight 恒真而永久 defer（旧 token / 旧 workDir 继续收单）。
 *
 * 断言三件事：① tick 必须**落定**为超时形态（不 reject、不悬挂）；
 * ② 同一轮触发 kill（日志 + alive 归 false）；③ 下一次 tick 自愈重启。
 * 用 tickTimeoutMs=150 注入缩短超时（生产值 2h15m，见 TICK_WATCHDOG_MS），
 * 另用 5s 的 Promise.race 兜住"根本没落定"的坏形态，避免用例挂死。
 * 反证：删掉 tick() 里的 armTickWatchdog() 调用 → 本例在 5s 上限处转红。
 */
async function testTickWatchdog(): Promise<void> {
  const entry = path.join(WORKDIR, 'stalled-worker.cjs');
  fs.writeFileSync(entry, fakeWorkerSource('no-tick-result'));
  const errors: string[] = [];
  const h = new AgentWorkerHandle({
    address: 'selftest:1',
    workDir: WORKDIR,
    config: { ...CONFIG, executorToken: 'sk-secret-token-abcdef' },
    entryPath: entry,
    spawnEnv: { ...process.env },
    log: { ...quietLog, error: (m) => errors.push(m) },
    tickTimeoutMs: 150,
  });
  await h.start();
  assert.strictEqual(h.alive, true, '假 worker 必须起来');

  const settled = await Promise.race([
    h.tick(),
    new Promise<{ worked: boolean; detail?: string }>((_, reject) =>
      setTimeout(() => reject(new Error('tick 在看门狗到点后仍未落定')), 5_000)),
  ]);
  assert.strictEqual(settled.worked, false, '超时 tick 必须如实回 worked:false');
  assert.ok(
    (settled.detail ?? '').includes('tick timeout'),
    `超时形态的 detail 必须写明 tick timeout，实际 detail=${settled.detail}`,
  );
  // 同轮 kill 的判据：日志（同步写入）+ alive 最终归 false（exit 事件异步到达）
  assert.ok(
    errors.some((m) => m.includes('tick watchdog fired')),
    '看门狗到点必须记一条 error 日志（同轮触发 kill 的证据）',
  );
  assert.ok(
    !errors.some((m) => m.includes('sk-secret-token')),
    '看门狗日志只记超时与毫秒数，不得把载荷（token）写进日志',
  );
  const deadBy = Date.now() + 2_000;
  while (h.alive && Date.now() < deadBy) await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(h.alive, false, '看门狗到点必须 kill worker（否则后续 tick 继续被 single-flight 挡掉）');

  // 自愈：换回健康脚本后下一次 tick 走 !alive 分支 respawn 并恢复往返
  fs.writeFileSync(entry, fakeWorkerSource('ok'));
  const healed = await h.tick();
  assert.strictEqual(healed.worked, true, `看门狗 kill 后 tick 必须自愈重启，实际 detail=${healed.detail}`);
  h.kill();
}

/**
 * P2（第 6 轮审计）：withdraw 无 ack 必须有超时，且超时后**如实失败 + 强杀**。
 *
 * 现实形态：worker 活着、也收到了 withdraw，但主循环被浏览器子进程堵死 / 撤权
 * 的 HTTP 悬挂 —— 永不回 withdraw-done。旧实现只挂一个 pending 就等下去：
 * index.ts 的 queueAgentWithdrawal 把它串进 agentHostReady，而每个 tick 都是
 * `agentHostReady.then(...)` ⇒ 托管链永久钉死、身份状态机永久 defer、**静默
 * 变砖**（界面无异常，只是不再收单）。
 *
 * 断言四件事：① 到点必须落定，且形状是 `{ ok:false, forcedKill:true }`
 *（不静默 resolve 成成功）；② 同轮记 error 日志（含超时毫秒数、不含载荷）；
 * ③ 同轮真的发过 kill（alive 归 false）；④ 之后在死 handle 上再 withdraw
 * 立即成功（幂等，不二次等待）。
 * 用 withdrawTimeoutMs=150 注入缩短超时（生产 10s，见 WITHDRAW_ACK_TIMEOUT_MS）。
 * 反证：把 withdraw 里的 setTimeout 换成「只挂 pending」→ 本例在 5s 上限处转红。
 */
async function testWithdrawTimeout(): Promise<void> {
  const entry = path.join(WORKDIR, 'silent-withdraw-worker.cjs');
  fs.writeFileSync(entry, fakeWorkerSource('no-withdraw-ack'));
  const errors: string[] = [];
  const h = new AgentWorkerHandle({
    address: 'selftest:1',
    workDir: WORKDIR,
    config: { ...CONFIG, executorToken: 'sk-secret-token-abcdef' },
    entryPath: entry,
    spawnEnv: { ...process.env },
    log: { ...quietLog, error: (m) => errors.push(m) },
    withdrawTimeoutMs: 150,
  });
  await h.start();
  assert.strictEqual(h.alive, true, '假 worker 必须起来');

  const startedAt = Date.now();
  const result = await Promise.race([
    h.withdraw(),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('withdraw 在超时后仍未落定（调用方被永久钉住）')), 5_000)),
  ]);
  assert.strictEqual(result.ok, false, '超时必须如实回 ok:false（绝不静默 resolve 成成功）');
  assert.strictEqual(result.forcedKill, true, '超时结果必须标记 forcedKill（调用方据此记日志/推进状态机）');
  assert.ok(
    (result.error ?? '').includes('withdraw ack timeout'),
    `超时形态的 error 必须写明 withdraw ack timeout，实际=${result.error}`,
  );
  assert.ok(
    Date.now() - startedAt >= 100,
    '不得在 ack 之前提前返回（超时值 150ms，实际落定必须晚于它）',
  );
  assert.ok(
    errors.some((m) => m.includes('withdraw ack timeout')),
    '超时必须记一条 error 日志（同轮触发 kill 的同步证据）',
  );
  assert.ok(
    !errors.some((m) => m.includes('sk-secret-token')),
    '超时日志只记毫秒数，不得把载荷（token）写进日志',
  );

  const deadBy = Date.now() + 2_000;
  while (h.alive && Date.now() < deadBy) await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(h.alive, false, '超时后必须真的 kill worker（否则托管链仍被占着）');

  const again = await h.withdraw();
  assert.deepStrictEqual(again, { ok: true }, 'worker 已死后再次 withdraw 必须立即成功（幂等，不二次等待）');
}

async function testRealBundleSmoke(): Promise<void> {
  const entry = path.join(__dirname, '..', 'resources', 'agent-worker', 'dist', 'index.js');
  if (!fs.existsSync(entry)) {
    throw new Error(
      'real bundle missing: resources/agent-worker/dist/index.js — ' +
        'test:main 链先跑 build:agent-worker；missing 即红，绝不静默跳过',
    );
  }
  const h = new AgentWorkerHandle({
    address: 'selftest:1',
    workDir: WORKDIR,
    config: { ...CONFIG },
    entryPath: entry,
    spawnEnv: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    log: quietLog,
  });
  const ready = await h.start();
  // packageRoot 契约（bundle 在 <X>/dist/、两个 JSON 在 <X>/）——打包布局的
  // 每次真实复验点：漂移即红。
  assert.strictEqual(
    ready.playwrightContract.browsersJson, true,
    'worker bundle 必须能在运行时读到 packageRoot/browsers.json（bundle 布局契约）',
  );
  // 对不可达中台（127.0.0.1:9）：host 的失败收敛面如实落到 tick-result，
  // 绝不悬挂、绝不伪装成功。
  const tick = await Promise.race([
    h.tick(),
    new Promise<{ worked: boolean; detail?: string }>((_, reject) =>
      setTimeout(() => reject(new Error('real-bundle tick hung — worker/host convergence broken')), 30_000)),
  ]);
  assert.strictEqual(tick.worked, false);
  assert.ok(
    (tick.detail ?? '').includes('poll failed') || (tick.detail ?? '').includes('capability failed'),
    `不可达中台必须收敛为如实失败，实际 detail=${tick.detail}`,
  );
  h.kill();
}

async function testDeadPipeLogRedaction(): Promise<void> {
  // P3-1：死管道日志只记消息类型不记载荷——config 消息携带 executorToken，
  // 旧实现 `line.slice(0, 80)` 会把 token 前缀写进 electron-log。
  // （公开调用方都先判 alive，死分支是防御性的——经类型化缝隙直击 writeLine，
  //  锚定「一旦命中，载荷绝不入日志」的红线。）
  const warns: string[] = [];
  const h = new AgentWorkerHandle({
    address: 'selftest:1',
    workDir: WORKDIR,
    config: { ...CONFIG, executorToken: 'sk-secret-token-abcdef' },
    entryPath: FAKE_ENTRY,
    spawnEnv: { ...process.env },
    log: { info: () => undefined, warn: (m) => warns.push(m), error: () => undefined },
  });
  assert.strictEqual(h.alive, false, '从未 start 的 handle 必须是 dead 态');
  const writeLine = (h as unknown as { writeLine: (line: string) => void }).writeLine.bind(h);
  writeLine(JSON.stringify({ t: 'config', config: { ...CONFIG, executorToken: 'sk-secret-token-abcdef' } }));
  assert.strictEqual(warns.length, 1, `死管道写入必须记一条 warn，实际 ${warns.length}`);
  assert.ok(warns[0].includes('t=config'), `日志必须含消息类型 t=config，实际：${warns[0]}`);
  assert.ok(!warns[0].includes('sk-secret-token'), `载荷（token）绝不能进日志：${warns[0]}`);
  assert.ok(!warns[0].includes('adminApiUrl'), `载荷（配置体）不能进日志：${warns[0]}`);
  // 非协议行（烂行）→ 如实记 unparseable，也不回显内容
  writeLine('not-json-at-all');
  assert.ok(warns[1].includes('t=unparseable') && !warns[1].includes('not-json-at-all'), `烂行形态：${warns[1]}`);
}

/**
 * PIPE-EPIPE（2026-10-27 审计轮 #7）：管道断开不得升级为 uncaughtException。
 *
 * 现实形态：worker 退出（自愈重启 / SIGKILL 兜底）与 30s tick 的 write 之间
 * 没有同步，写一个已断开的管道会 emit 'error'；无监听者时 Node 视为
 * uncaughtException → crash-guard 退出整个桌面端（用户视角："RPA 客户端自己关了"）。
 *
 * 为什么要临时接管 uncaughtException：该失败**不是**能被 try/catch 捕获的同步
 * 抛出，而是 EventEmitter 的 'error' 事件在下一 tick 无人接收才升级——只有
 * "先抢下 uncaughtException，再看它有没有被触发"才能把失败变成断言。
 * 反证（实测）：注释掉 start() 里的 child.stdin?.on('error') → captured 非 null，本例转红。
 */
async function testStdinErrorIsContained(): Promise<void> {
  const h = new AgentWorkerHandle({
    address: '127.0.0.1:9999',
    workDir: WORKDIR,
    config: { ...CONFIG, executorToken: 'sk-secret-token-abcdef' },
    entryPath: FAKE_ENTRY,
    spawnEnv: { ...process.env },
    log: quietLog,
  });
  await h.start();
  assert.strictEqual(h.alive, true, '假 worker 必须起来');

  const child = (h as unknown as { child: import('node:child_process').ChildProcess })
    .child;
  assert.ok(child?.stdin, 'worker stdin 必须存在');

  let captured: unknown = null;
  const onUncaught = (err: unknown) => {
    captured = err;
  };
  process.on('uncaughtException', onUncaught);
  try {
    // 真实故障形态：管道已断开，而 handle 仍然认为活着。
    child.stdin.destroy(new Error('EPIPE (simulated)'));
    const writeLine = (h as unknown as { writeLine: (line: string) => void })
      .writeLine.bind(h);
    writeLine(JSON.stringify({ t: 'tick' }));
    await new Promise((resolve) => setTimeout(resolve, 60));
  } finally {
    process.removeListener('uncaughtException', onUncaught);
  }
  assert.strictEqual(
    captured,
    null,
    '管道 error 必须被 start() 的 stdin 监听吞掉，不得升级为 uncaughtException（否则 crash-guard 会退出整个桌面端）',
  );
  h.kill();
}

/**
 * T3：spawn env 的**函数形态**与「按需下载后重启」。
 *
 * 现实形态：`PLAYWRIGHT_BROWSERS_PATH` 只在 spawn 那一刻进 env，worker 内的探活
 * 又是进程级缓存——两者都「一次定型」。若 spawn env 仍按构造时的对象固定，
 * 下载完成后重启也拿不到新路径，症状是「托盘说下载完成、能力仍无 browser」。
 *
 * 断言三件事：
 *   ① 首次 spawn 拿到**当时**的 env（对象形态语义不变）；
 *   ② env 现算值变化后 restartWhenIdle() 真的让新值生效（不是只换了个进程）；
 *   ③ 有在跑指派（stats.working）时 restartWhenIdle() 让路：返回 false 且不杀进程。
 * 反证：把 spawnEnv 改回对象形态 → ② 读到旧值转红。
 */
async function testSpawnEnvFunctionAndRestart(): Promise<void> {
  const entry = path.join(WORKDIR, 'env-probe-worker.cjs');
  fs.writeFileSync(entry, fakeWorkerSource('ok'));
  const probe = path.join(WORKDIR, 'env-probe.txt');
  let mark = 'before-download';
  const h = new AgentWorkerHandle({
    address: 'selftest:1',
    workDir: WORKDIR,
    config: { ...CONFIG },
    entryPath: entry,
    // 函数形态：每次 spawn 现算（生产里现算的值取自 RuntimeProvisioner.readyDir）。
    spawnEnv: () => ({ ...process.env, ACF_FAKE_ENV_PROBE: probe, ACF_TEST_ENV_MARK: mark }),
    log: quietLog,
  });
  await h.start();
  // ready 在 init **之前**发出，探针写在 init 处理里——等它落盘（最多 3s）。
  const probeDeadline = Date.now() + 3_000;
  while (!fs.existsSync(probe) && Date.now() < probeDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.strictEqual(fs.existsSync(probe), true, '假 worker 必须落下 env 探针');
  assert.strictEqual(fs.readFileSync(probe, 'utf8'), 'before-download', '首次 spawn 必须拿到当时的 env');

  // 模拟「下载完成 → provisioner.readyDir 有值」：现算值变化。
  mark = '/tmp/userData/runtime/playwright';
  const restarted = await h.restartWhenIdle();
  assert.strictEqual(restarted, true, '空闲时 restartWhenIdle 必须真的重启');
  // 同一条 ready/init 次序：等新进程把探针写成新值（最多 3s）。
  const markDeadline = Date.now() + 3_000;
  while (fs.readFileSync(probe, 'utf8') !== mark && Date.now() < markDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.strictEqual(
    fs.readFileSync(probe, 'utf8'),
    mark,
    '重启必须以新的 spawn env 起（否则下载完成仍报无浏览器能力）',
  );
  assert.strictEqual(h.alive, true, '重启后 worker 必须活着');
  const tick = await h.tick();
  assert.strictEqual(tick.worked, true, '重启后协议往返必须恢复');
  h.kill();

  // ③ 有在跑指派：不得重启（宁可晚生效，也不能掐掉用户的单）
  const busyEntry = path.join(WORKDIR, 'busy-worker.cjs');
  fs.writeFileSync(busyEntry, fakeWorkerSource('report-working'));
  const busy = new AgentWorkerHandle({
    address: 'selftest:1',
    workDir: WORKDIR,
    config: { ...CONFIG },
    entryPath: busyEntry,
    spawnEnv: () => ({ ...process.env, ACF_FAKE_ENV_PROBE: probe, ACF_TEST_ENV_MARK: mark }),
    log: quietLog,
  });
  await busy.start();
  const deadline = Date.now() + 3_000;
  while (!busy.stats.working && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.strictEqual(busy.stats.working, true, '假 worker 必须先上报 working');
  assert.strictEqual(await busy.restartWhenIdle(), false, '在跑指派时 restartWhenIdle 必须返回 false');
  assert.strictEqual(busy.alive, true, '不得强杀正在处理指派的 worker');
  busy.kill();
}

(async () => {
  await testFakeWorkerRoundTrip();
  await testCrashAndSelfHeal();
  await testDeadPipeLogRedaction();
  await testStdinErrorIsContained();
  await testTickWatchdog();
  await testWithdrawTimeout();
  await testSpawnEnvFunctionAndRestart();
  await testRealBundleSmoke();
  fs.rmSync(WORKDIR, { recursive: true, force: true });
  console.log('agent-worker-process.selftest: all assertions passed');
  process.exit(0);
})().catch((err) => {
  console.error('agent-worker-process.selftest FAILED:', err instanceof Error ? err.stack : err);
  process.exit(1);
});
