/**
 * PLAN-EXECUTOR-DESKTOP-UX 5.1：健康检查面板的纯函数行为闸。
 *
 * 断言风格照抄 export-flows.selftest.ts 的 5.2 段：**打在序列化结果上**
 * （`JSON.stringify(panel)`），而不是逐字段挑着断言——逐字段会漏掉未来新增
 * 的字段，只有整串检查才能兜住"新加了一个 values 把路径/凭据带出去"。
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import {
  HEALTH_DISK_CRITICAL_BYTES,
  HEALTH_DISK_USAGE_WARN_PERCENT,
  HEALTH_RESOURCE_BAD_PERCENT,
  HEALTH_RESOURCE_WARN_PERCENT,
  HEALTH_DISK_WARN_BYTES,
  adminRegistrationState,
  buildHealthPanel,
  degradedDetailIds,
  diagnosticWorkDirDisplay,
  diskStateFromFreeBytes,
  diskUsedPercent,
  executorState,
  heartbeatState,
  percentRowArgs,
  projectHealthInputs,
  pythonState,
  registrationConflictState,
  resourcePercentState,
  workerPoolState,
  workDirState,
  type HealthPanelReport,
} from './health-panel';
import type { ExecutorHealthProjection } from './executor-health-read';
// P2-5：诊断报告 knownSecrets 的端到端反证（诊断导出不在面板里，但同属
// diagnostics 纯函数族；放这里避免把已在 size 基线的 export-flows.selftest 撑大）。
import {
  DIAGNOSTIC_REDACTED,
  EXPORT_TOKEN_MASK,
  buildDiagnosticReport,
  collectDiagnosticKnownSecrets,
} from './export-flows';

type Sections = HealthPanelReport['sections'];

/**
 * 面板的**固定行表**（W31：13 行）。
 *
 * C1 的冲突行紧跟「平台注册」，C2 的四行资源面（CPU / 内存 / 系统盘 / worker 池）
 * 接在磁盘之后——位置固定是为了让用户在两次刷新间不用重新找行。
 */
const PANEL_ROW_IDS = [
  'adminApi',
  'executor',
  'adminReg',
  'registrationConflict',
  'heartbeat',
  'python',
  'node',
  'workDir',
  'disk',
  'cpu',
  'mem',
  'diskUsage',
  'workerPool',
] as const;

/** 一份「执行器 /health 全部正常」的投影（C1/C2 断言基线）。 */
function execHealth(overrides: Partial<ExecutorHealthProjection> = {}): ExecutorHealthProjection {
  return {
    cpuUsage: 21,
    memUsage: 40,
    diskUsage: 55,
    status: 'healthy',
    runningTasks: 2,
    maxConcurrentTasks: 4,
    workerStats: { entries: 2, running: 2, queueSize: 1 },
    registrationConflict: false,
    ...overrides,
  };
}

function report(
  overrides: {
    runtime?: Partial<Sections['runtime']>;
    health?: Partial<Sections['health']>;
    workDir?: Partial<Sections['workDir']>;
  } = {},
): HealthPanelReport {
  return {
    sections: {
      runtime: {
        appVersion: '1.9.0',
        electronVersion: '44.4.5',
        nodeVersion: '24.21.0',
        platform: 'win32',
        arch: 'x64',
        ...overrides.runtime,
      },
      health: {
        executorStatus: 'online',
        executorRunning: true,
        localHealthLive: true,
        adminRegistration: 'registered',
        heartbeatStatus: 'ok',
        executorPort: 8002,
        ...overrides.health,
      },
      workDir: {
        path: 'C:\\Users\\real-name\\AppData\\Roaming\\acf\\tasks',
        exists: true,
        writable: true,
        probeError: null,
        freeBytes: 50 * 1024 * 1024 * 1024,
        totalBytes: 500 * 1024 * 1024 * 1024,
        freeHuman: '50.00 GB',
        ...overrides.workDir,
      },
    },
  };
}

/**
 * CF-01 回归：诊断三段全缺失时，整体不得被唯一一条「中台连接 ok」带成
 * 「全部正常」；执行器行也不得把缺失端口渲染成「端口 undefined」。
 * 独立成函数是为了守住 size-caps 的「单函数 ≤300 行」（main 已接近上限）。
 */
function assertCf01EmptyData(): void {
  const empty = buildHealthPanel(
    { sections: { runtime: null, health: null, workDir: null } },
    null,
    { ok: true, message: '连接成功（HTTP 200）' },
  );
  assert.strictEqual(empty.summary.ok, 1, 'CF-01: 独立通道的中台连接仍计 1 条正常');
  assert.strictEqual(empty.summary.unknown, 12, 'CF-01: 诊断段缺失的其余 12 行必须计未知（W31: 13 行表）');
  assert.strictEqual(empty.summary.overall, 'unknown', 'CF-01: 正常 1 / 未知 12 必须判「无法判定」，不得报「全部正常」');

  const execEmpty = empty.rows.find((r) => r.id === 'executor')!;
  assert.strictEqual(execEmpty.detailKey, null, 'CF-01: 端口缺失时不得产出 port 详情（旧实现渲染「端口 undefined」）');
  assert.deepStrictEqual(execEmpty.detailArgs, [], 'CF-01: 端口缺失时 detailArgs 必须为空');
  assert.ok(
    !JSON.stringify(empty).includes('undefined'),
    'CF-01: 面板序列化结果不得出现字符串 undefined（否则界面会显示「端口 undefined」）',
  );

  // 部分未知但正常行占多数：维持既有 ok 语义（只有未知占多数才降级）。
  const partial = buildHealthPanel(
    { sections: { runtime: null, health: null, workDir: null } },
    { uvPath: 'C:\\uv\\uv.exe', uvSource: 'config', uvFromSystemEnv: false, poolEntries: [], poolReadable: true },
    { ok: true, message: '' },
  );
  assert.strictEqual(partial.summary.ok, 2);
  assert.strictEqual(partial.summary.unknown, 11);
  assert.strictEqual(partial.summary.overall, 'unknown', 'CF-01: 未知 11 / 正常 2 仍是数据不足');

  // 有正常数据（完整 report）时 overall 维持 ok——现有第 6 节已断言，这里再钉
  // 一个「仅端口未知、其余健康」的边界：不得因单项缺失把整体降级。
  const healthyWithoutPort = buildHealthPanel(
    report({ health: { executorPort: undefined as unknown as number } }),
    { uvPath: 'C:\\uv\\uv.exe', uvSource: 'config', uvFromSystemEnv: false, poolEntries: [], poolReadable: true },
    { ok: true, message: '' },
  );
  assert.strictEqual(healthyWithoutPort.summary.overall, 'ok', 'CF-01: 有正常健康数据时维持原 ok 逻辑');
  assert.strictEqual(
    healthyWithoutPort.rows.find((r) => r.id === 'executor')!.detailKey,
    null,
    'CF-01: executorPort=undefined（旧 preload 缺字段）同样不得产生 port 详情',
  );
}

/**
 * C1（W31）：冲突三态行 —— true/false/未上报/投影缺失四格，且**不得动活性判定**。
 */
function assertConflictRow(): void {
  const base = { ok: true, message: '' };
  const build = (projection: ExecutorHealthProjection | null | undefined) =>
    buildHealthPanel(report(), null, base, projection);

  // 三态 → 行状态（C1 的唯一判定入口；缺键不是 false）
  assert.strictEqual(registrationConflictState(true), 'bad');
  assert.strictEqual(registrationConflictState(false), 'ok');
  for (const missing of [null, undefined] as const) {
    assert.strictEqual(registrationConflictState(missing), 'unknown', 'C1: 未上报必须 unknown');
  }

  const withConflict = build(execHealth({ registrationConflict: true }));
  const conflictRow = withConflict.rows.find((r) => r.id === 'registrationConflict')!;
  assert.strictEqual(conflictRow.state, 'bad', 'C1: 冲突必须显形（bad）');
  assert.strictEqual(conflictRow.valueKey, 'conflict', 'C1: 冲突中文案是「冲突中」');
  assert.strictEqual(conflictRow.detailKey, 'conflictHint', 'C1: 冲突必须带一句原因说明');

  const noConflict = build(execHealth({ registrationConflict: false }));
  assert.strictEqual(noConflict.rows.find((r) => r.id === 'registrationConflict')!.state, 'ok');
  assert.strictEqual(noConflict.rows.find((r) => r.id === 'registrationConflict')!.valueKey, 'noConflict');
  assert.strictEqual(noConflict.rows.find((r) => r.id === 'registrationConflict')!.detailKey, null);

  // 缺席（投影在、键是 null）**不得**当 false：状态 unknown、文案「未上报」
  const unreported = build(execHealth({ registrationConflict: null }));
  const unreportedRow = unreported.rows.find((r) => r.id === 'registrationConflict')!;
  assert.strictEqual(unreportedRow.state, 'unknown', 'C1: 未上报必须 unknown（不得降级成 ok）');
  assert.strictEqual(unreportedRow.valueKey, 'unreported', 'C1: 未上报必须显示「未上报」');
  assert.notStrictEqual(unreportedRow.valueKey, 'noConflict', 'C1: 未上报绝不能被说成「无冲突」');

  // 投影整个缺失（执行器没起/旧 bundle 无 /health）：文案是「指标不可用」而不是「未上报」
  const noProjection = build(null);
  const noProjectionRow = noProjection.rows.find((r) => r.id === 'registrationConflict')!;
  assert.strictEqual(noProjectionRow.state, 'unknown');
  assert.strictEqual(noProjectionRow.valueKey, 'unavailable', 'C1: 投影缺失与「键缺席」是两种"不知道"，文案分开');

  // 活性判定不得被冲突态改动：executor / adminReg / heartbeat 三行逐字相同
  for (const id of ['executor', 'adminReg', 'heartbeat'] as const) {
    assert.deepStrictEqual(
      withConflict.rows.find((r) => r.id === id),
      noConflict.rows.find((r) => r.id === id),
      `C1: 冲突态不得改动 ${id} 行的判定（活性判定属于中台/心跳通道，不是这一行）`,
    );
  }

  // 整体判定：冲突是 bad，面板必须整体显形（不能因为"在线"就被带成 ok）
  assert.strictEqual(withConflict.summary.overall, 'bad', 'C1: 冲突中必须让面板整体显形');
  assert.strictEqual(noConflict.summary.overall, 'ok');
}

/**
 * C2（W31）：资源面四行 —— `null` 显示「指标不可用」，**绝不**渲染成 0%。
 */
function assertResourceRows(): void {
  // 阈值矩阵：null/越界 → unknown；≥80 warn；≥90 bad
  assert.strictEqual(resourcePercentState(0), 'ok');
  assert.strictEqual(resourcePercentState(HEALTH_RESOURCE_WARN_PERCENT - 1), 'ok');
  assert.strictEqual(resourcePercentState(HEALTH_RESOURCE_WARN_PERCENT), 'warn');
  assert.strictEqual(resourcePercentState(HEALTH_RESOURCE_BAD_PERCENT), 'bad');
  assert.strictEqual(resourcePercentState(100), 'bad');
  for (const bad of [null, undefined, NaN, -1, 100.5, Infinity] as const) {
    assert.strictEqual(
      resourcePercentState(bad as number | null),
      'unknown',
      `C2: ${String(bad)} 必须归 unknown（"不可用"≠"0%"、越界也不钳成满载）`,
    );
  }
  // 系统盘的 warn 阈值刻意更低（85）：执行器一侧的硬阈值仍是 90
  assert.strictEqual(
    resourcePercentState(HEALTH_DISK_USAGE_WARN_PERCENT, HEALTH_DISK_USAGE_WARN_PERCENT, HEALTH_RESOURCE_BAD_PERCENT),
    'warn',
  );
  assert.strictEqual(percentRowArgs(37.4).join(), '37', 'C2: 展示值取整');
  assert.deepStrictEqual(percentRowArgs(null), [], 'C2: 无值时不产出任何插值参数');

  const panel = buildHealthPanel(report(), null, { ok: true, message: '' }, execHealth());
  const cpu = panel.rows.find((r) => r.id === 'cpu')!;
  const mem = panel.rows.find((r) => r.id === 'mem')!;
  const diskUsage = panel.rows.find((r) => r.id === 'diskUsage')!;
  const pool = panel.rows.find((r) => r.id === 'workerPool')!;
  assert.deepStrictEqual([cpu.state, mem.state, diskUsage.state], ['ok', 'ok', 'ok']);
  assert.deepStrictEqual(cpu.args, [21], 'C2: CPU 行必须带真实百分比');
  assert.deepStrictEqual(mem.args, [40]);
  assert.deepStrictEqual(diskUsage.args, [55]);
  assert.strictEqual(cpu.valueKey, 'percent');
  // worker 池：值 = 池内条目数 + 排队；说明 = 权威运行中/上限
  assert.strictEqual(pool.valueKey, 'workerPool');
  assert.deepStrictEqual(pool.args, [2, 1], 'C2: worker 池值必须是「池内 N 项 / 排队 Q」');
  assert.strictEqual(pool.detailKey, 'workerRunning', 'C2: worker 池必须同时给出运行中/上限');
  assert.deepStrictEqual(pool.detailArgs, [2, 4]);
  assert.strictEqual(panel.summary.overall, 'ok', 'C2: 全部正常时整体 ok');
  // pythonEnv 没注入（旧的 config:python-env-status 通道）⇒ python 行如实 unknown，其余 12 行 ok
  assert.strictEqual(
    panel.summary.ok,
    PANEL_ROW_IDS.length - 1,
    'C2: 完整投影下除 python（未注入环境）外全 ok',
  );

  // 无投影：四行全部「指标不可用」，且参数为空（渲染层显示固定文案而不是 0%）
  const bare = buildHealthPanel(report(), null, { ok: true, message: '' });
  for (const id of ['cpu', 'mem', 'diskUsage', 'workerPool'] as const) {
    const row = bare.rows.find((r) => r.id === id)!;
    assert.strictEqual(row.state, 'unknown', `C2: 无投影时 ${id} 必须 unknown`);
    assert.strictEqual(row.valueKey, 'unavailable', `C2: 无投影时 ${id} 必须显示「指标不可用」`);
    assert.deepStrictEqual(row.args, [], `C2: 无投影时 ${id} 不得带任何数字（0 会被读成"确实是零"）`);
  }

  // python 形状：cpu/mem 有值，diskUsage/池 不可用——两件事必须同时成立
  const py = buildHealthPanel(
    report(),
    null,
    { ok: true, message: '' },
    execHealth({ diskUsage: null, runningTasks: null, maxConcurrentTasks: null, workerStats: null }),
  );
  assert.strictEqual(py.rows.find((r) => r.id === 'cpu')!.state, 'ok', 'C2: python 的 cpu 仍可见');
  assert.strictEqual(py.rows.find((r) => r.id === 'diskUsage')!.valueKey, 'unavailable');
  assert.strictEqual(py.rows.find((r) => r.id === 'workerPool')!.valueKey, 'unavailable');
  assert.strictEqual(
    py.rows.find((r) => r.id === 'workerPool')!.detailKey,
    null,
    'C2: 没有权威并发值时不得编造运行中/上限',
  );

  // worker 池状态：空池正常、不可用 unknown、超额 warn（over 判定保留）
  assert.strictEqual(workerPoolState(null), 'unknown');
  assert.strictEqual(workerPoolState(execHealth()), 'ok');
  assert.strictEqual(
    workerPoolState(execHealth({ workerStats: { entries: 0, running: 0, queueSize: 0 } })),
    'ok',
    'C2: 空池不是不可用',
  );
  assert.strictEqual(
    workerPoolState(execHealth({ runningTasks: 6, maxConcurrentTasks: 4 })),
    'warn',
    'C3: running > max 的超额信号必须保留',
  );
  assert.strictEqual(workerPoolState(execHealth({ maxConcurrentTasks: 0 })), 'ok', 'C3: 上限 0 = 未知，不判超额');
}

/**
 * C2：执行器自评 `degraded` 的显形口径（挂到越阈的行上；都没越阈时退回 CPU 行）。
 */
function assertDegradedAttribution(): void {
  const states = (
    cpu: Parameters<typeof degradedDetailIds>[1]['cpu'],
    mem = cpu,
    diskUsage = cpu,
  ) => ({ cpu, mem, diskUsage });
  assert.deepStrictEqual(degradedDetailIds('healthy', states('ok')), [], 'C2: healthy 不加降级说明');
  assert.deepStrictEqual(degradedDetailIds(null, states('ok')), []);
  assert.deepStrictEqual(degradedDetailIds('degraded', states('ok', 'warn')), ['mem']);
  assert.deepStrictEqual(degradedDetailIds('degraded', states('warn', 'bad', 'bad')), ['cpu', 'mem', 'diskUsage']);
  // 执行器说 degraded 但三个值都没越我们自己的阈值：仍必须显形（执行器自评是权威）
  assert.deepStrictEqual(degradedDetailIds('degraded', states('ok')), ['cpu']);

  const panel = buildHealthPanel(
    report(),
    null,
    { ok: true, message: '' },
    execHealth({ status: 'degraded', cpuUsage: 85 }),
  );
  const cpu = panel.rows.find((r) => r.id === 'cpu')!;
  assert.strictEqual(cpu.state, 'warn');
  assert.strictEqual(cpu.detailKey, 'degraded', 'C2: 执行器自评降级必须在行上留下文案');
  assert.strictEqual(panel.rows.find((r) => r.id === 'mem')!.detailKey, null, 'C2: 没越阈的行不得蹭上降级说明');
  assert.strictEqual(panel.summary.overall, 'warn');
}

function main(): void {
  // ── 1. 三个纯映射函数的状态判定 ──────────────────────────────────────
  {
    assert.strictEqual(adminRegistrationState('registered'), 'ok');
    assert.strictEqual(adminRegistrationState('failed'), 'bad');
    // 'unknown' 是旧 bundle 无该端点的正常态 → warn（不谎报失败）
    assert.strictEqual(adminRegistrationState('unknown'), 'warn');
    assert.strictEqual(adminRegistrationState(null), 'unknown');
    assert.strictEqual(adminRegistrationState('  REGISTERED  '), 'ok', '大小写/空白不敏感');

    assert.strictEqual(heartbeatState('ok'), 'ok');
    assert.strictEqual(heartbeatState('online'), 'ok');
    assert.strictEqual(heartbeatState('failed'), 'bad');
    assert.strictEqual(heartbeatState(undefined), 'unknown');

    // 本地 /health/live 是最硬的证据，压过 status 字段
    assert.strictEqual(executorState(true, 'offline', true), 'ok', '/health/live=true 压过 status');
    assert.strictEqual(executorState(true, 'online', false), 'bad', '/health/live=false 压过 status');
    assert.strictEqual(executorState(false, 'stopped', null), 'unknown', '未运行不是"失败"');
    assert.strictEqual(executorState(true, 'pending', null), 'warn');
  }

  // ── 2. 工作目录可写性：不存在 = bad（不是 unknown）─────────────────────
  {
    assert.strictEqual(workDirState(true, true), 'ok');
    assert.strictEqual(workDirState(false, true), 'bad');
    assert.strictEqual(workDirState(false, false), 'bad');
    // writable 未探测但目录明确不存在，仍旧是 bad
    assert.strictEqual(workDirState(null, false), 'bad');
    assert.strictEqual(workDirState(null, null), 'unknown');
  }

  // ── 3. Python：与设置页诊断块同一套判据 ──────────────────────────────
  {
    const base = { uvPath: null, uvSource: 'path' as const, uvFromSystemEnv: false, poolEntries: [], poolReadable: true };
    assert.strictEqual(pythonState(null), 'unknown', '旧 preload 无通道 → unknown，不谎报缺失');
    assert.strictEqual(pythonState({ ...base, uvPath: 'C:\\uv\\uv.exe', uvSource: 'config' }), 'ok');
    // 配了路径但文件用不了 → bad（"配了却没生效"必须可见）
    assert.strictEqual(
      pythonState({ ...base, uvPath: 'C:\\nope\\uv.exe', uvSource: 'config', uvConfiguredButMissing: true }),
      'bad',
    );
    assert.strictEqual(pythonState({ ...base, uvFromSystemEnv: true }), 'ok');
    // 只能运行时从 PATH 兜底 → warn（**不是** bad，见 UX-DSK-UV 注释）
    assert.strictEqual(pythonState({ ...base, uvStaticallyConfirmed: false }), 'warn');
    assert.strictEqual(pythonState({ ...base }), 'bad');
  }

  // ── 4. 磁盘：不可用值必须归 unknown，绝不假报 0 字节 ──────────────────
  {
    assert.strictEqual(diskStateFromFreeBytes(50 * 1024 ** 3), 'ok');
    assert.strictEqual(diskStateFromFreeBytes(HEALTH_DISK_WARN_BYTES - 1), 'warn');
    assert.strictEqual(diskStateFromFreeBytes(HEALTH_DISK_CRITICAL_BYTES - 1), 'bad');
    for (const bad of [null, undefined, NaN, -1, Infinity] as const) {
      assert.strictEqual(
        diskStateFromFreeBytes(bad as number | null),
        'unknown',
        `5.1: ${String(bad)} 必须归 unknown（"读不到"≠"空间是 0"）`,
      );
    }
    assert.strictEqual(diskUsedPercent(50, 100), 50);
    assert.strictEqual(diskUsedPercent(0, 100), 100);
    for (const [f, t] of [[null, 100], [50, null], [NaN, 100], [50, 0], [200, 100]] as const) {
      assert.strictEqual(diskUsedPercent(f, t), null, `5.1: 脏数据 ${String(f)}/${String(t)} → null`);
    }
  }

  // ── 5. 路径脱敏：只保留末两段（这是本面板唯一可能带出绝对路径的地方）──
  {
    assert.strictEqual(
      diagnosticWorkDirDisplay('C:\\Users\\real-name\\AppData\\Roaming\\acf\\tasks'),
      '…/acf/tasks',
      '5.1: 工作目录展示值必须去掉用户名等上层路径',
    );
    assert.strictEqual(diagnosticWorkDirDisplay('/home/alice/work/dir'), '…/work/dir');
    assert.strictEqual(diagnosticWorkDirDisplay('E:\\tasks'), 'E:\\tasks', '单段目录带盘符一起显示（盘符是卷根不是路径段）');
    assert.strictEqual(diagnosticWorkDirDisplay('E:\\tasks\\'), 'E:\\tasks', '尾部分隔符不得影响切分');
    assert.strictEqual(diagnosticWorkDirDisplay('E:\\apps\\tasks'), '…/apps/tasks');
    assert.strictEqual(diagnosticWorkDirDisplay('C:\\'), null, '裸卷根没有可辨识目录 → null');
    assert.strictEqual(diagnosticWorkDirDisplay('tasks'), 'tasks');
    assert.strictEqual(diagnosticWorkDirDisplay(''), null);
    assert.strictEqual(diagnosticWorkDirDisplay(null), null);
  }

  // ── 6. buildHealthPanel：行齐全 + 汇总正确 ────────────────────────────
  {
    const panel = buildHealthPanel(
      report(),
      { uvPath: 'C:\\uv\\uv.exe', uvSource: 'config', uvFromSystemEnv: false, poolEntries: ['cpython-3.11'], poolReadable: true },
      { ok: true, message: '连接成功（HTTP 200）' },
    );
    assert.strictEqual(panel.rows.length, PANEL_ROW_IDS.length, '5.1: 面板必须是固定行表（W31 起 13 行）');
    assert.deepStrictEqual(
      panel.rows.map((r) => r.id),
      [...PANEL_ROW_IDS],
      '5.1/C1/C2: 行顺序必须稳定（渲染层按序出；新增行位置固定）',
    );
    assert.strictEqual(panel.summary.overall, 'ok');
    // 只传三段诊断（没有 /health 投影）：新增 5 行如实 unknown，既有 8 行语义不变。
    assert.strictEqual(panel.summary.ok, 8);
    assert.strictEqual(panel.summary.unknown, 5, 'C1/C2: 没有投影时新增 5 行必须是 unknown');
    assert.strictEqual(panel.summary.bad, 0);
    // Node 版本来自诊断报告（主进程注入），不是渲染层自报
    const node = panel.rows.find((r) => r.id === 'node')!;
    assert.strictEqual(node.state, 'ok');
    assert.deepStrictEqual(node.args, ['24.21.0'], '5.1: Node 行必须带报告里的真实版本');
    // 执行器行带端口
    const exec = panel.rows.find((r) => r.id === 'executor')!;
    assert.deepStrictEqual(exec.detailArgs, [8002], '5.1: 执行器行必须带端口');
  }

  // ── 7. 整体判定优先级：bad > warn > 未知占多数 > ok ───────────────────
  {
    const panel = buildHealthPanel(
      report({
        workDir: { freeBytes: HEALTH_DISK_CRITICAL_BYTES - 1 },
        health: { adminRegistration: 'failed' },
      }),
      null,
      { ok: false, message: 'connect ECONNREFUSED' },
    );
    assert.strictEqual(panel.summary.overall, 'bad');
    assert.ok(panel.summary.bad >= 3, '5.1: 三处失败必须各计一行（不得合并掩盖）');

    const warnOnly = buildHealthPanel(
      report({ health: { adminRegistration: 'unknown', localHealthLive: null, executorStatus: 'pending' } }),
      { uvPath: null, uvSource: 'path', uvFromSystemEnv: false, poolEntries: [], poolReadable: true, uvStaticallyConfirmed: false },
      { ok: true, message: '' },
    );
    assert.strictEqual(warnOnly.summary.overall, 'warn', '5.1: 只有 warn 时整体为 warn');
    assert.strictEqual(warnOnly.summary.bad, 0);

    // 全 unknown → overall unknown（而不是谎报 ok）
    const allUnknown = buildHealthPanel(null, null, null);
    assert.strictEqual(allUnknown.summary.overall, 'unknown');
    assert.strictEqual(allUnknown.summary.ok, 0);
    assert.strictEqual(allUnknown.rows.length, PANEL_ROW_IDS.length, '5.1: 无数据时仍出全部行（unknown 行，不是空面板）');
  }

  // ── 7b. CF-01：诊断段全缺失时不得因「中台连接 ok」把整体报成全部正常 ──
  assertCf01EmptyData();

  // ── 7c. W31-C1：冲突三态行（true / false / 未上报 / 投影缺失） ─────────
  assertConflictRow();

  // ── 7d. W31-C2：资源面四行（null 显式不可用 / 阈值 / worker 池） ───────
  assertResourceRows();

  // ── 7e. W31-C2：执行器自评 degraded 的显形口径 ───────────────────────
  assertDegradedAttribution();

  // ── 8. 绝不抛错：畸形载荷一律降级 ────────────────────────────────────
  {
    for (const bad of [null, undefined, {} as any, { sections: null } as any]) {
      const panel = buildHealthPanel(bad, null, null);
      assert.strictEqual(panel.rows.length, PANEL_ROW_IDS.length, '5.1: 畸形报告不得让面板崩');
    }
    // projectHealthInputs 同样不得抛
    for (const bad of [null, undefined, {} as any, { sections: null } as any]) {
      const projected = projectHealthInputs(bad);
      assert.strictEqual(projected.runtime, null);
      assert.strictEqual(projected.health, null);
      assert.strictEqual(projected.workDir, null);
    }
  }

  // ── 9. 脱敏：序列化结果里不得出现绝对路径 / 用户名字段 ────────────────
  // 断言打在整份序列化结果上（照抄 5.2 的断言风格）：逐字段会漏掉未来新增字段。
  {
    const panel = buildHealthPanel(
      report(),
      { uvPath: 'C:\\uv\\uv.exe', uvSource: 'config', uvFromSystemEnv: false, poolEntries: [], poolReadable: true },
      { ok: true, message: 'ok' },
    );
    const serialized = JSON.stringify(panel);
    for (const leak of ['C:\\Users\\real-name', 'C:\\\\Users', 'real-name', 'C:\\uv']) {
      assert.ok(
        !serialized.includes(leak),
        `5.1 路径泄漏：「${leak}」出现在了面板数据里 —— 面板是常驻界面，绝对路径会进截图/工单`,
      );
    }
    // 末两段仍在（脱敏不得把可辨识性也一起砍掉）
    assert.ok(serialized.includes('acf/tasks'), '5.1: 末两段路径必须保留（否则用户认不出是哪个目录）');
    // uvPath 同理：只留末两段（uv.exe 是文件名，保留它才认得出是哪个可执行文件）
    const python = panel.rows.find((r) => r.id === 'python')!;
    assert.strictEqual(python.state, 'ok', '5.1: uvPath 可用时 Python 行仍是 ok（脱敏不改判定）');
    assert.deepStrictEqual(python.args, ['…/uv/uv.exe'], '5.1: uvPath 必须只显示末两段');
  }

  // ── 10. 运行期报告的形状投影：只放行三段，config/recentLogs 不过桥 ────
  {
    const projected = projectHealthInputs(report());
    const serialized = JSON.stringify(projected);
    assert.ok(serialized.includes('24.21.0'), 'projectHealthInputs 必须保留 runtime 段');
    assert.ok(serialized.includes('8002'), 'projectHealthInputs 必须保留 health 段');
    assert.ok(
      !serialized.includes('recentLogs') && !serialized.includes('sections.config'),
      '5.1: 面板投影不得携带 config / recentLogs 段（额外暴露面）',
    );
  }

  // ── 11. P2-5：诊断报告 knownSecrets 必须是解密后的 token / provider key ──
  // 反证：只传 enc:ss: 信封时，日志里的明文 token / provider key 完全匹配不到；
  // 这里既断言 helper 返回明文（证明 scrub 能命中），又断言报告对象不含明文。
  {
    const PLAINTEXT_TOKEN = 'real-plaintext-secret-value-1234567890';
    const EXECUTOR_ENVELOPE = 'enc:ss:QUJDREVGR0g=';
    const PROVIDER_KEY = 'provider-api-key-plaintext-9f3c1d7e';
    const PROVIDER_ENVELOPE = 'enc:ss:UFJPVklERVJfS0VZ';
    const fakeDecrypt = (value: string): string => {
      if (value === EXECUTOR_ENVELOPE) return PLAINTEXT_TOKEN;
      if (value === PROVIDER_ENVELOPE) return PROVIDER_KEY;
      throw new Error('keyring key lost'); // 解密失败必须跳过、不抛
    };
    const known = collectDiagnosticKnownSecrets(
      {
        executorToken: EXECUTOR_ENVELOPE,
        localAgentProviders: [
          { apiKeyEnc: PROVIDER_ENVELOPE },
          { apiKeyEnc: 'enc:ss:BROKEN' },
          { apiKeyEnc: '' },
          { apiKeyEnc: EXPORT_TOKEN_MASK },
        ],
      },
      fakeDecrypt,
    );
    assert.ok(known.includes(PLAINTEXT_TOKEN), 'P2-5: knownSecrets 必须含解密后的 executor token');
    assert.ok(known.includes(PROVIDER_KEY), 'P2-5: knownSecrets 必须含解密后的 provider apiKey');
    assert.strictEqual(known.length, 2, 'P2-5: 解密失败/空值/掩码不得进入 knownSecrets');

    const report = buildDiagnosticReport({
      now: new Date(0),
      runtime: {
        appVersion: '1.9.0',
        electronVersion: '44.4.5',
        nodeVersion: '24.21.0',
        chromeVersion: '140.0.7339.41',
        platform: 'win32',
        arch: 'x64',
        osRelease: '10.0.22631',
      },
      config: {
        adminApiUrl: 'https://admin.example.com',
        executorToken: EXECUTOR_ENVELOPE,
        localAgentProviders: [{ id: 'p1', apiKeyEnc: PROVIDER_ENVELOPE }],
      },
      recentLogs: [
        `2026-10-05 08:00:01 [INFO] token=${PLAINTEXT_TOKEN}`,
        `2026-10-05 08:00:02 [INFO] provider=${PROVIDER_KEY}`,
      ],
      knownSecrets: known,
    });
    const serialized = JSON.stringify(report);
    for (const secret of [PLAINTEXT_TOKEN, PROVIDER_KEY]) {
      assert.ok(!serialized.includes(secret), `P2-5: 诊断报告泄漏明文: ${secret}`);
    }
    assert.ok(
      report.sections.recentLogs.lines.some((line) => line.includes(DIAGNOSTIC_REDACTED)),
      'P2-5: 日志行里的明文必须被统一哨兵抹除',
    );

    // SYNC：现场收集必须用 collectDiagnosticKnownSecrets(cfg, decryptToken)，
    // 不得回退为未解密的 `[cfg.executorToken]`。
    const ipc = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'ipc-handlers.ts'),
      'utf-8',
    );
    assert.ok(
      /collectDiagnosticInputs[\s\S]*?collectDiagnosticKnownSecrets\(\s*cfg\s*,\s*decryptToken\s*\)/.test(ipc),
      'SYNC: 诊断现场必须用 collectDiagnosticKnownSecrets(cfg, decryptToken) 收集 knownSecrets',
    );
    assert.ok(
      !/knownSecrets:\s*\[\s*cfg\.executorToken\s*\]/.test(ipc),
      'SYNC: knownSecrets 不得回退为未解密的 cfg.executorToken',
    );
  }

  console.log(
    '[selftest] health-panel: OK (13 行固定表 / 状态判定优先级 / C1 冲突三态行 / C2 资源面 null·阈值·worker 池 / 路径脱敏 / 畸形载荷降级 / P2-5 knownSecrets 解密)',
  );
}

main();
