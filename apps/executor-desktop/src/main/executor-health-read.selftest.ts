/**
 * W31-C1/C2/C3：执行器健康面（`/health` 投影 + `/health/admin-status` 三态 + 只读 IPC
 * + 渲染层静态护栏）的纯函数/接线闸。
 *
 * 断言分级（照抄仓库既有 selftest 纪律）：
 *   · ①②③ 是**第 2 级**（纯函数矩阵：投影、九格冲突、IPC 信封）；真执行器进程与
 *     真 Electron 未覆盖，见文件末边界说明；
 *   · ④ 是**静态护栏**：它证明的是「源码里没有第二套真值源/没有渲染层 HTTP」，
 *     不能替代真机看界面。
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

import {
  EXECUTOR_HEALTH_HOST,
  EXECUTOR_HEALTH_PATH,
  EXECUTOR_HEALTH_TIMEOUT_MS,
  decideAdminStatus,
  emptyExecutorHealthProjection,
  normalizeLoopbackPort,
  parseRegistrationConflict,
  projectExecutorHealthPayload,
  readExecutorHealth,
  type ExecutorHealthFetcher,
  type ExecutorHealthHttpResponse,
  type ExecutorHealthProjection,
} from './executor-health-read';
import {
  createExecutorHealthHandler,
  EXECUTOR_HEALTH_CHANNEL,
  registerExecutorHealthIpcHandlers,
  type ExecutorHealthHandlerDeps,
  type ExecutorHealthIpcRegistrar,
} from './executor-health-ipc';

/** 渲染层/主进程源码（静态护栏用）。 */
function readSource(rel: string): string {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf-8');
}

/**
 * 去掉注释后的代码（静态护栏只判代码：注释里引用主机侧的
 * `const ipcMain = createGuardedIpcMain(...)` 是解释，不是违规）。
 */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** 一个「全部正常」的 `/health` 载荷（node 形状）。 */
function healthyPayload(): Record<string, unknown> {
  return {
    status: 'healthy',
    appName: 'acf-executor',
    address: '127.0.0.1:8002',
    cpuUsage: 12.5,
    memUsage: 41.25,
    diskUsage: 55,
    runningTasks: 2,
    maxConcurrentTasks: 4,
    workerStats: { 'task-a': { running: 1, queueSize: 0 }, 'task-b': { running: 1, queueSize: 2 } },
    registrationConflict: false,
    tokenValid: true,
    timestamp: '2026-12-26T02:00:00.000Z',
  };
}

/** 一个立即返回给定响应的假 fetcher。 */
function fakeFetch(response: ExecutorHealthHttpResponse): ExecutorHealthFetcher {
  return async () => response;
}

function assertProjection(): void {
  // ── 正常载荷：逐字段投影 + 白名单（未列入的键不得透出） ─────────────
  {
    const projected = projectExecutorHealthPayload(healthyPayload());
    assert.deepStrictEqual(
      projected,
      {
        cpuUsage: 12.5,
        memUsage: 41.25,
        diskUsage: 55,
        status: 'healthy',
        runningTasks: 2,
        maxConcurrentTasks: 4,
        workerStats: { entries: 2, running: 2, queueSize: 2 },
        registrationConflict: false,
      },
      'C2: /health 白名单投影必须逐字段对齐（多一个键都是额外的暴露面）',
    );
    const serialized = JSON.stringify(projected);
    for (const leaked of ['address', 'tokenValid', 'timestamp', 'appName']) {
      assert.ok(!serialized.includes(leaked), `C2: 投影不得携带白名单外的键（${leaked}）`);
    }
  }

  // ── null / 越界 / 缺字段 / 坏类型：一律 null，绝不降级成 0 ─────────────
  {
    const nulls = projectExecutorHealthPayload({
      cpuUsage: null,
      memUsage: undefined,
      diskUsage: -1,
      runningTasks: '3',
      maxConcurrentTasks: 0,
      workerStats: null,
      status: 'ok',
      registrationConflict: 'true',
    });
    assert.strictEqual(nulls.cpuUsage, null, 'C2: 显式 null 必须保留为 null');
    assert.strictEqual(nulls.memUsage, null, 'C2: 缺字段 → null（不是 0）');
    assert.strictEqual(nulls.diskUsage, null, 'C2: 负值越界 → null（不钳到 0）');
    assert.strictEqual(nulls.runningTasks, null, 'C2: 字符串计数 → null（不 parseInt 猜）');
    assert.strictEqual(nulls.maxConcurrentTasks, 0, 'C2: 0 是合法上报值（"上限 0"与"未上报"不同）');
    assert.strictEqual(nulls.workerStats, null, 'C2: workerStats 非对象 → null');
    assert.strictEqual(nulls.status, null, 'C2: python 的 status:"ok" 是存活语义，不得映射成 healthy');
    assert.strictEqual(nulls.registrationConflict, null, 'C1: 字符串 "true" 视为未上报');

    const overflow = projectExecutorHealthPayload({ cpuUsage: 100.4, memUsage: 101, diskUsage: Infinity });
    assert.strictEqual(overflow.cpuUsage, null, 'C2: >100 越界 → null（不把坏数据画成满载）');
    assert.strictEqual(overflow.memUsage, null);
    assert.strictEqual(overflow.diskUsage, null);

    // 100 本身就是合法值；小数只对百分比保留、计数一律向下取整
    const edges = projectExecutorHealthPayload({ cpuUsage: 100, runningTasks: 2.9, maxConcurrentTasks: 4 });
    assert.strictEqual(edges.cpuUsage, 100, 'C2: 100% 是合法值');
    assert.strictEqual(edges.runningTasks, 2, 'C2: 小数计数向下取整（不放大）');
  }

  // ── 畸形载荷：非对象/数组/空串一律空投影，且**不抛** ─────────────────
  {
    for (const bad of [null, undefined, 42, 'oops', [], true]) {
      const projected = projectExecutorHealthPayload(bad);
      assert.deepStrictEqual(projected, emptyExecutorHealthProjection(), `C2: 畸形载荷 ${String(bad)} 必须降级为全 null`);
    }
    // python 形状：cpu / mem 同义键 + 缺 diskUsage/workerStats/runningTasks
    const pyShape = projectExecutorHealthPayload({ status: 'ok', cpu: 30, mem: 55 });
    assert.strictEqual(pyShape.cpuUsage, 30, 'C2: python 的 cpu 同义键必须被读到');
    assert.strictEqual(pyShape.memUsage, 55, 'C2: python 的 mem 同义键必须被读到');
    assert.strictEqual(pyShape.diskUsage, null, 'C2: python 无 diskUsage → null（面板显示指标不可用）');
    assert.strictEqual(pyShape.workerStats, null);
    assert.strictEqual(pyShape.runningTasks, null);
    assert.strictEqual(pyShape.registrationConflict, null, 'C1: python /health 无冲突键 → 未上报');
    // 空池是合法态（entries=0 不等于不可用）
    const emptyPool = projectExecutorHealthPayload({ workerStats: {} });
    assert.deepStrictEqual(emptyPool.workerStats, { entries: 0, running: 0, queueSize: 0 }, 'C2: 空池 = 0 项，不是 null');
  }

  // ── 三态布尔：只有真正的 boolean 才算上报 ─────────────────────────────
  {
    assert.strictEqual(parseRegistrationConflict(true), true);
    assert.strictEqual(parseRegistrationConflict(false), false);
    for (const missing of [undefined, null, '', 'false', 0, 1]) {
      assert.strictEqual(parseRegistrationConflict(missing), null, `C1: ${String(missing)} 必须是"未上报"而不是 false`);
    }
  }

  // ── 端口归一 ─────────────────────────────────────────────────────────
  {
    assert.strictEqual(normalizeLoopbackPort(8002), 8002);
    assert.strictEqual(normalizeLoopbackPort(8002.4), 8002);
    for (const bad of [0, -1, 65536, NaN, Infinity, '8002']) {
      assert.strictEqual(normalizeLoopbackPort(bad), null, `C2: 非法端口 ${String(bad)} → null`);
    }
  }
}

async function assertReader(): Promise<void> {
  // 成功：默认回环地址/路径/超时都是常量（渲染层不参与拼 URL）
  const ok = await readExecutorHealth({ port: 8002, fetch: fakeFetch({ status: 200, body: JSON.stringify(healthyPayload()) }) });
  assert.strictEqual(ok.ok, true, 'C2: 200 + 合法 JSON 必须成功');
  if (ok.ok) assert.strictEqual(ok.data.runningTasks, 2);
  assert.strictEqual(EXECUTOR_HEALTH_HOST, '127.0.0.1', 'C2: 只读回环，不发往中台');
  assert.strictEqual(EXECUTOR_HEALTH_PATH, '/health');
  assert.ok(EXECUTOR_HEALTH_TIMEOUT_MS <= 3000, 'C2: 面板取数的超时必须短（这是取数，不是运维探针）');

  // 坏 JSON → bad-payload（不抛）
  const badJson = await readExecutorHealth({ port: 8002, fetch: fakeFetch({ status: 200, body: '{not json' }) });
  assert.strictEqual(badJson.ok, false);
  if (!badJson.ok) assert.strictEqual(badJson.code, 'bad-payload', 'C2: 坏 JSON 必须回结构化错误');

  // JSON 是数组/标量 → 也算坏载荷
  const badShape = await readExecutorHealth({ port: 8002, fetch: fakeFetch({ status: 200, body: '[1,2]' }) });
  assert.strictEqual(badShape.ok, false);
  if (!badShape.ok) assert.strictEqual(badShape.code, 'bad-payload');

  // 非 2xx → http-error
  const http500 = await readExecutorHealth({ port: 8002, fetch: fakeFetch({ status: 500, body: 'boom' }) });
  assert.strictEqual(http500.ok, false);
  if (!http500.ok) assert.strictEqual(http500.code, 'http-error');

  // 超时 / 连不上 → 结构化错误（不抛）
  const timeout: ExecutorHealthFetcher = async () => {
    throw new Error('timeout after 2500ms');
  };
  const timedOut = await readExecutorHealth({ port: 8002, fetch: timeout });
  assert.strictEqual(timedOut.ok, false);
  if (!timedOut.ok) assert.strictEqual(timedOut.code, 'timeout', 'C2: 超时必须区分于"连不上"');

  const refused: ExecutorHealthFetcher = async () => {
    throw new Error('connect ECONNREFUSED 127.0.0.1:8002');
  };
  const unreachable = await readExecutorHealth({ port: 8002, fetch: refused });
  assert.strictEqual(unreachable.ok, false);
  if (!unreachable.ok) assert.strictEqual(unreachable.code, 'unreachable');

  // 端口非法：连 fetcher 都不调
  let called = 0;
  const counting: ExecutorHealthFetcher = async () => {
    called += 1;
    return { status: 200, body: '{}' };
  };
  const noPort = await readExecutorHealth({ port: 0, fetch: counting });
  assert.strictEqual(noPort.ok, false);
  if (!noPort.ok) assert.strictEqual(noPort.code, 'port-invalid');
  assert.strictEqual(called, 0, 'C2: 端口非法时不得发起任何连接');
}

/**
 * C1 九格矩阵：registrationConflict（true / false / 缺席）× heartbeatStatus
 * （ok / failed / unknown）。三条断言口径（r67 C1 原文）：
 *   ① 缺席（undefined）**不降级**——verdict 与「无该键的旧载荷」完全一致；
 *   ② true **显形但不改在线**——heartbeatStatus=ok 时 verdict 仍是 'online'；
 *   ③ 冲突三态与 verdict 正交：三个 heartbeatStatus × 三个冲突态共九格。
 */
function assertConflictMatrix(): void {
  const conflicts: Array<[string, boolean | undefined]> = [
    ['true', true],
    ['false', false],
    ['absent', undefined],
  ];
  const heartbeats: Array<[string, string | undefined]> = [
    ['ok', 'ok'],
    ['failed', 'failed'],
    ['unknown', 'unknown'],
  ];
  const expectedVerdict: Record<string, 'online' | 'failed' | null> = {
    ok: 'online',
    failed: 'failed',
    unknown: null,
  };
  for (const [conflictName, conflict] of conflicts) {
    for (const [heartbeatName, heartbeat] of heartbeats) {
      const payload: Record<string, unknown> = { heartbeatStatus: heartbeat };
      if (conflict !== undefined) payload.registrationConflict = conflict;
      const decision = decideAdminStatus(payload);
      assert.ok(decision, `C1: ${conflictName}×${heartbeatName} 必须是可判定输入`);
      assert.strictEqual(
        decision!.verdict,
        expectedVerdict[heartbeatName],
        `C1: ${conflictName}×${heartbeatName} 的在线判定不得被冲突态改动`,
      );
      assert.strictEqual(
        decision!.conflict,
        conflict ?? null,
        `C1: ${conflictName}×${heartbeatName} 的冲突三态必须如实回落（缺席=null 未上报）`,
      );
    }
  }

  // ① 缺席不降级：有无该键，verdict 逐格相同（这正是"旧 bundle 零影响"的机械证明）
  for (const [heartbeatName, heartbeat] of heartbeats) {
    const withKey = decideAdminStatus({ heartbeatStatus: heartbeat, registrationConflict: undefined });
    const withoutKey = decideAdminStatus({ heartbeatStatus: heartbeat });
    assert.deepStrictEqual(withKey, withoutKey, `C1: 冲突键缺席（${heartbeatName}）必须与无该键逐字段等价`);
  }

  // ② true 显形但不改在线：409 的真实形态是心跳成功、令牌取不到
  const conflictOnline = decideAdminStatus({ heartbeatStatus: 'ok', registrationConflict: true });
  assert.strictEqual(conflictOnline!.verdict, 'online', 'C1: 冲突中不得被判为离线（心跳是真的成功了）');
  assert.strictEqual(conflictOnline!.conflict, true, 'C1: 冲突必须显形');

  // ③ registration:'failed' 仍走离线判定（既有判据逐字保留）
  assert.strictEqual(decideAdminStatus({ heartbeatStatus: 'unknown', registration: 'failed' })!.verdict, 'failed');

  // 非对象输入：返回 null（适配层据此早退，与既有 `if (!data) return` 同义）
  for (const bad of [null, undefined, 'x', 0, []]) {
    assert.strictEqual(decideAdminStatus(bad), null, `C1: 非对象载荷 ${String(bad)} 必须不可判定`);
  }
}

async function assertIpcEnvelope(): Promise<void> {
  const projection: ExecutorHealthProjection = emptyExecutorHealthProjection();
  const deps = (overrides: Partial<ExecutorHealthHandlerDeps> = {}): ExecutorHealthHandlerDeps => ({
    isRunning: () => true,
    resolvePort: () => 8002,
    read: async () => ({ ok: true, data: projection }),
    ...overrides,
  });

  // channel 是字面量（渲染层/主进程靠它对齐，不许运行时拼）
  assert.strictEqual(EXECUTOR_HEALTH_CHANNEL, 'diagnostics:executor-health', 'C2: channel 必须是字面量常量');

  // 成功信封
  const okRes = await createExecutorHealthHandler(deps())();
  assert.deepStrictEqual(okRes, { ok: true, data: projection }, 'C2: 成功必须是 {ok:true,data}');

  // 执行器未运行：不发连接，直接结构化错误
  let readCalls = 0;
  const notRunning = await createExecutorHealthHandler(
    deps({
      isRunning: () => false,
      read: async () => {
        readCalls += 1;
        return { ok: true, data: projection };
      },
    }),
  )();
  assert.strictEqual(notRunning.ok, false);
  if (!notRunning.ok) assert.strictEqual(notRunning.code, 'executor-not-running');
  assert.strictEqual(readCalls, 0, 'C2: 执行器没起时不得发起回环连接');

  // 读取失败透传码
  const failed = await createExecutorHealthHandler(
    deps({ read: async () => ({ ok: false, code: 'timeout', error: 'timeout after 2500ms' }) }),
  )();
  assert.strictEqual(failed.ok, false);
  if (!failed.ok) assert.strictEqual(failed.code, 'timeout');

  // 读取实现抛异常 → 折成 internal（**不**把 reject 抛给渲染层）
  const thrown = await createExecutorHealthHandler(
    deps({
      read: async () => {
        throw new Error('读取失败：/Users/alice/x');
      },
    }),
  )();
  assert.strictEqual(thrown.ok, false);
  if (!thrown.ok) {
    assert.strictEqual(thrown.code, 'internal');
    assert.ok(!thrown.error.includes('/Users/alice'), 'C2: 错误文案必须过既有 IPC 脱敏（绝对路径不外带）');
  }

  // 注册面：只拿到一个 handle(channel, listener)，回调即上面的 handler
  const registered: string[] = [];
  const registrar: ExecutorHealthIpcRegistrar = {
    handle(channel) {
      registered.push(channel);
    },
  };
  registerExecutorHealthIpcHandlers(registrar, deps());
  assert.deepStrictEqual(registered, [EXECUTOR_HEALTH_CHANNEL], 'C2: 必须且只注册一个 channel');
}

function assertRendererGuards(): void {
  const card = readSource('src/renderer/components/HealthPanelCard.tsx');
  const overview = readSource('src/renderer/pages/executor/OverviewPage.tsx');
  const gauge = readSource('src/renderer/concurrency-gauge.ts');
  const panel = readSource('src/main/health-panel.ts');
  const ipc = readSource('src/main/executor-health-ipc.ts');
  const i18n = readSource('src/renderer/i18n.ts');

  // ① 渲染层不发 HTTP（C2 的硬边界：唯一出口是主进程的只读 IPC）
  for (const [name, source] of [
    ['HealthPanelCard', card],
    ['OverviewPage', overview],
    ['concurrency-gauge', gauge],
  ] as const) {
    assert.ok(!/\bfetch\s*\(/.test(source), `C2: ${name} 不得自己发 HTTP（fetch）`);
    assert.ok(!/XMLHttpRequest/.test(source), `C2: ${name} 不得自己发 HTTP（XHR）`);
    assert.ok(!/['"`]http:\/\/127\.0\.0\.1/.test(source), `C2: ${name} 不得自拼回环 URL`);
  }
  // 主进程的 health 面板模块同样不联网（联网只在 executor-health-read.ts）
  assert.ok(!/\bfetch\s*\(/.test(panel), 'C2: health-panel 不得发 HTTP');
  assert.ok(!/require\('http'\)|from 'http'|node:http/.test(panel), 'C2: health-panel 不得自己开连接');
  assert.ok(/node:http/.test(readSource('src/main/executor-health-read.ts')), 'C2: 回环读取必须在 executor-health-read.ts');

  // ② 面板仍是**单一真值源**：行判定在 main，渲染层只摊行 + 透传投影
  assert.ok(/from '..\/..\/main\/health-panel'/.test(card), 'C1/C2: 面板行必须来自 main/health-panel');
  assert.ok(/buildHealthPanel\(/.test(card), 'C2: 渲染层必须调 buildHealthPanel（不得自己算行）');
  assert.ok(/getExecutorHealth/.test(card), 'C2: 面板必须走主进程只读 IPC 取 /health 投影');
  assert.ok(!/resourcePercentState/.test(card), 'C2: 渲染层不得复制资源阈值判定（第二套真值源）');
  assert.ok(!/HEALTH_RESOURCE_WARN_PERCENT/.test(card), 'C2: 渲染层不得复制阈值常量');
  assert.ok(/registrationConflict/.test(panel), 'C1: 冲突行必须由 main 侧产出');
  assert.ok(!/registrationConflict/.test(card), 'C1: 冲突判定不得在渲染层重算（只读投影的行）');

  // ③ C3 口径：权威值来自同一个投影，回落才有"近似"
  assert.ok(/pickConcurrencyInputs/.test(gauge), 'C3: 回落判定必须是纯函数（可被 selftest 驱动）');
  assert.ok(/pickConcurrencyInputs/.test(overview), 'C3: 状态页必须用同一判定（不得各页各写一套）');
  assert.ok(/getExecutorHealth/.test(overview), 'C3: 状态页的 running/max 必须优先读 /health 投影');
  assert.ok(!/fetch\s*\(/.test(overview), 'C3: 渲染层照旧不得自己发 HTTP');
  // C2 资源行的阈值必须来自 main 的纯函数，不得在页面里再写一遍数字
  assert.ok(/resourcePercentState/.test(overview), 'C2: 状态页资源行必须复用 main 的阈值判定');
  assert.ok(/workerPoolState/.test(overview), 'C2: worker 池判定同样复用 main 的纯函数');
  assert.ok(
    !/value\s*>=?\s*(?:80|85|90)\b/.test(overview),
    'C2: 状态页不得硬编码资源阈值（阈值只允许出现在 main/health-panel）',
  );

  // ④ IPC 模块自身：零 Electron 依赖 + 不新开裸注册面
  const ipcCode = codeOnly(ipc);
  assert.ok(!/from 'electron'/.test(ipcCode), 'C2: 只读 IPC 模块必须零 Electron 依赖（selftest 才能驱动）');
  assert.ok(!/require\('electron'\)/.test(ipcCode), 'C2: 不得在运行时 require electron');
  assert.ok(
    !/\bipcMain\b/.test(ipcCode),
    'C2: 不得自己构造第二套 ipcMain/注册面（注册函数只收 handle(channel, listener)）',
  );

  // ⑥ C1 的"显形"两处落点：健康面板（行）+ 托盘 tooltip（追加句）。
  // 托盘那句只差 index.ts 的一行接线，所以这里把"可接线面"钉住——否则将来
  // 谁把 setRegistrationConflict/conflictSuffix 删了，界面会静默少一句。
  const tray = readSource('src/main/tray.ts');
  assert.ok(/conflictSuffix/.test(tray), 'C1: 托盘 tooltip 必须在冲突态追加一句');
  assert.ok(/setRegistrationConflict/.test(tray), 'C1: 托盘必须能接收冲突三态');
  assert.ok(
    /setRegistrationConflictCallback/.test(readSource('src/main/executor-process.ts')),
    'C1: 冲突变化必须经回调送出（index.ts 一行接线即可驱动托盘）',
  );
  assert.ok(
    /conflictSuffix/.test(readSource('src/main/tray-texts.ts')),
    'C1: 托盘追加句必须在双语表里（不许硬编码在 tray.ts）',
  );

  // ⑤ i18n 键双语成对（每个新键在 zh/en 两块里各出现一次）
  const newKeys = [
    'health.row.registrationConflict',
    'health.row.cpu',
    'health.row.mem',
    'health.row.diskUsage',
    'health.row.workerPool',
    'health.value.conflict',
    'health.value.noConflict',
    'health.value.unreported',
    'health.value.unavailable',
    'health.value.percent',
    'health.value.workerPool',
    'health.detail.conflictHint',
    'health.detail.degraded',
    'health.detail.workerRunning',
  ];
  for (const key of newKeys) {
    const occurrences = i18n.split(`'${key}'`).length - 1;
    assert.strictEqual(occurrences, 2, `C1/C2: i18n 键 ${key} 必须在 zh/en 两块各出现一次（实际 ${occurrences}）`);
  }
}

async function main(): Promise<void> {
  assertProjection();
  await assertReader();
  assertConflictMatrix();
  await assertIpcEnvelope();
  assertRendererGuards();
  console.log(
    '[selftest] executor-health-read: OK (C1 九格冲突矩阵 / C2 投影 null·越界·缺字段·坏 JSON·超时 / C3 权威口径接线 / 渲染层静态护栏)',
  );
}

main().catch((err) => {
  console.error('executor-health-read.selftest FAILED:', err instanceof Error ? err.stack : String(err));
  process.exit(1);
});
