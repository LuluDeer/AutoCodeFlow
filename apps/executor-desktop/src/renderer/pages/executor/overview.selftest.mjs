/** 执行器总览页局部自检：只覆盖本页文案表与纯视图子组件，不触碰其它切片。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));
const { renderToStaticMarkup } = await import('react-dom/server');
const { createUiStub, createLucideStub } = await import('../../local-agent/selftest-ui-stub.mjs');
const here = resolve(import.meta.dirname);
let locale = 'zh';

function loadTs(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`overview selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}
const texts = loadTs(resolve(here, 'overview-texts.ts'), {
  '../../i18n': { getRendererLocale: () => locale },
});
const gauge = loadTs(resolve(here, '..', '..', 'concurrency-gauge.ts'));
const healthPanel = loadTs(resolve(here, '..', '..', '..', 'main', 'health-panel.ts'));
const parts = loadTs(resolve(here, 'overview-parts.tsx'), {
  react: { __esModule: true, default: React },
  '../../ui': createUiStub(React.createElement),
  'lucide-react': createLucideStub(React.createElement),
  './overview-texts': texts,
});
const markup = (Component, props) => renderToStaticMarkup(React.createElement(Component, { ...props, t: texts.lt }));

// ① zh/en 键位严格对齐，且局部 lt 真的跟随 locale。
{
  const source = readFileSync(resolve(here, 'overview-texts.ts'), 'utf8');
  const keys = (block) => new Set([...block.matchAll(/^\s*'([^']+)':/gm)].map((m) => m[1]));
  const zh = source.slice(source.indexOf('const ZH'), source.indexOf('const EN'));
  const en = source.slice(source.indexOf('const EN'), source.indexOf('export type'));
  assert.deepEqual([...keys(zh)].sort(), [...keys(en)].sort(), 'zh/en 键位必须一一对应');
  assert.equal(texts.lt('overview.title'), '执行器总览');
  assert.equal(texts.lt('overview.health.detail.port', 8231), '端口 8231');
  locale = 'en';
  assert.equal(texts.lt('overview.title'), 'Executor overview');
  assert.equal(texts.lt('overview.health.detail.port', 8231), 'Port 8231');
  locale = 'zh';
}

// ② 状态带：紧凑排布、降级为 —、起停按钮按运行态互斥、不再重复「今日执行」。
{
  const html = markup(parts.StatusBelt, {
    state: 'online', center: 'ok', agent: 'on', port: 8231, running: 2, limit: 4,
    centerHost: 'platform.local:8443', updated: '10:42', canStart: false, canStop: true,
    acting: null, bridgeMissing: false, onStart() {}, onStop() {}, onRefresh() {},
  });
  assert.ok(html.includes('data-testid="overview-status-belt"'));
  assert.ok(html.includes('>在线<') && html.includes('8231') && html.includes('2/4'));
  assert.ok(html.includes('platform.local:8443') && html.includes('运行中'));
  assert.ok(!html.includes('今日执行'), '今日执行只由 KpiRow 说一次');
  assert.ok(html.includes('data-testid="overview-stop"'));
  const missing = markup(parts.StatusBelt, {
    state: 'unknown', center: 'unknown', agent: 'unknown', port: null, running: null, limit: null,
    centerHost: '', updated: '—', canStart: false, canStop: false, acting: null, bridgeMissing: true,
    onStart() {}, onStop() {}, onRefresh() {},
  });
  assert.ok(missing.includes('—'));
  assert.ok(missing.includes('disabled=""'), '缺桥时按钮必须禁用');
}

// ③ KPI / 健康矩阵：数字克制、四列、异常行只提高对比而不滥用红色。
{
  const kpi = markup(parts.KpiRow, { total: null, success: 3, failed: 1, running: 0 });
  for (const id of ['total', 'success', 'failed', 'running']) {
    assert.ok(kpi.includes(`data-testid="overview-kpi-${id}"`), `KPI ${id} 必须在场`);
  }
  assert.ok(kpi.includes('—') && kpi.includes('tabular-nums'));
  const health = markup(parts.HealthMatrix, {
    rows: [
      { id: 'executor', label: '执行器进程', state: 'ok', value: '在线', detail: '端口 8231', updated: '10:42' },
      { id: 'registration', label: '中台注册', state: 'bad', value: '失败', detail: '', updated: '10:42' },
    ],
  });
  assert.ok(health.includes('data-testid="overview-health-executor"'));
  assert.ok(health.includes('data-testid="overview-health-registration"'));
  assert.ok(health.indexOf('overview-health-registration') < health.indexOf('overview-health-executor'), '异常优先展示');
  assert.ok(health.includes('bg-danger-soft'), '异常项用语义 soft 面突出');
  assert.ok(!health.includes('bg-danger"'), '异常项不得整块高饱和红');
}

// ④ 失败列表 / 日志尾翼：事件按钮到位，日志等宽且带行号。
{
  const failures = markup(parts.FailureList, {
    rows: [{ id: 'exec-1', name: '同步订单', time: '09:18', reason: 'connection reset' }],
    onOpenLog() {}, onOpenHistory() {},
  });
  assert.ok(failures.includes('data-testid="overview-failures-all"'));
  assert.ok(failures.includes('data-testid="overview-failure-exec-1"'));
  assert.ok(failures.includes('同步订单') && failures.includes('connection reset'));
  const logs = markup(parts.LogTail, {
    lines: ['[09:18] started', '[09:19] done'], waiting: false, onOpen() {},
  });
  assert.ok(logs.includes('data-testid="overview-logs-open"'));
  assert.ok(logs.includes('font-mono') && logs.includes('[09:18] started') && logs.includes('01'));

  // ⑤ 深链接线：失败行 → 白名单 requestTabSwitch（不再只发旧事件丢 executionId）。
  const pageSource = readFileSync(resolve(here, 'OverviewPage.tsx'), 'utf8');
  assert.ok(pageSource.includes('openHistoryDeepLink'), '失败行深链复用 requestTabSwitch 白名单 helper');
  assert.ok(pageSource.includes('openHistoryDeepLink(executionId)'), '点击行时把 executionId 传给深链');
  assert.ok(
    !pageSource.includes("new CustomEvent('acf:open-executor-history'"),
    '总览不再只发旧事件（App 仍兼容旧调用）',
  );
}

// ⑥ 读失败韧性：单块失败必须显示自己的错误条 + 重试，不能伪装成空态；其它成功块保留。
{
  const strict = makeStrictRunner();
  globalThis.__overviewStrict = strict;
  const reactStub = {
    ...React,
    __esModule: true,
    default: React,
    useState: (...args) => globalThis.__overviewStrict.hooks.useState(...args),
    useEffect: (...args) => globalThis.__overviewStrict.hooks.useEffect(...args),
    useMemo: (...args) => globalThis.__overviewStrict.hooks.useMemo(...args),
    useCallback: (...args) => globalThis.__overviewStrict.hooks.useCallback(...args),
    useRef: (...args) => globalThis.__overviewStrict.hooks.useRef(...args),
  };
  const marker = (name) => {
    const Component = function () { return null; };
    Object.defineProperty(Component, 'name', { value: name });
    return Component;
  };
  const partsStub = {
    StatusBelt: marker('StatusBelt'), KpiRow: marker('KpiRow'), HealthMatrix: marker('HealthMatrix'),
    FailureList: marker('FailureList'), LogTail: marker('LogTail'),
  };
  const statusHelpers = loadTs(resolve(here, '..', 'status', 'status-helpers.ts'), {
    react: { __esModule: true, default: React, useEffect() {}, useRef: (init) => ({ current: init }) },
  });
  const page = loadTs(resolve(here, 'OverviewPage.tsx'), {
    react: reactStub,
    'lucide-react': { RefreshCw: () => null },
    '../../i18n': { getRendererLocale: () => 'zh' },
    '../../ui': { IconButton: (props) => React.createElement('button', props) },
    '../status/status-helpers': statusHelpers,
    '../../components/command-center/history-deep-link': { openHistoryDeepLink() {} },
    './overview-texts': texts,
    './overview-parts': partsStub,
    '../../concurrency-gauge': gauge,
    '../../../main/health-panel': healthPanel,
  });
  const walk = (node, out = []) => {
    if (node === null || node === undefined || typeof node === 'boolean') return out;
    if (Array.isArray(node)) { node.forEach((child) => walk(child, out)); return out; }
    if (typeof node !== 'object') return out;
    out.push(node);
    if (node.props?.children !== undefined) walk(node.props.children, out);
    return out;
  };
  const byType = (tree, type) => walk(tree).find((el) => el.type === type) ?? null;
  const settle = async () => {
    await new Promise((done) => setImmediate(done));
    await new Promise((done) => setImmediate(done));
  };
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  globalThis.setInterval = () => 0;
  globalThis.clearInterval = () => {};
  let healthOk = false;
  let historyOk = true;
  let logsOk = false;
  const calls = { health: 0, history: 0, logs: 0 };
  const bridge = {
    getStatus: async () => ({ status: 'online', running: 1, config: { maxConcurrentTasks: 4 } }),
    getHealthPanel: async () => {
      calls.health += 1;
      if (!healthOk) throw new Error('health down');
      return { ok: true, report: { sections: { health: { executorStatus: 'online', executorPort: 8231, adminRegistration: 'registered', heartbeatStatus: 'live' } } } };
    },
    getHistory: async () => {
      calls.history += 1;
      if (!historyOk) throw new Error('history down');
      return [{ executionId: 'exec-1', status: 'failed', taskName: '同步订单', startTime: Date.now(), errorMessage: 'connection reset' }];
    },
    getAgentStatus: async () => ({ enabled: true }),
    getTodayLogs: async () => {
      calls.logs += 1;
      if (!logsOk) throw new Error('logs down');
      return { lines: ['[09:18] started'] };
    },
    onStatusChange: () => () => {},
    onHistoryChanged: () => () => {},
    onLogLine: () => () => {},
    // W31-C3：权威并发口径来自执行器 /health 投影（主进程只读 IPC）。
    getExecutorHealth: async () => ({
      ok: true,
      data: {
        cpuUsage: 12, memUsage: 34, diskUsage: 56, status: 'healthy',
        runningTasks: 2, maxConcurrentTasks: 8,
        workerStats: { entries: 1, running: 2, queueSize: 0 },
        registrationConflict: true,
      },
    }),
  };
  globalThis.window = { electronAPI: bridge };
  const render = () => strict.render(() => page.default({ active: true }));
  render(); strict.flush(); await settle();
  let tree = render();

  const health = byType(tree, partsStub.HealthMatrix);
  const failures = byType(tree, partsStub.FailureList);
  const logTail = byType(tree, partsStub.LogTail);
  const status = byType(tree, partsStub.StatusBelt);
  const kpi = byType(tree, partsStub.KpiRow);
  assert.ok(health && failures && logTail && status && kpi, '五块都渲染');
  assert.ok(health.props.error && health.props.error.includes('健康数据读取失败'), '健康读失败显示错误条而不是空态');
  assert.equal(typeof health.props.onRetry, 'function', '健康块提供重试');
  assert.equal(health.props.rows, null, '健康失败不伪装成「暂无数据」空态');
  assert.equal(failures.props.error, null, '历史读取成功时失败列表无错误');
  assert.equal(failures.props.rows.length, 1, '历史成功块保留数据');
  assert.ok(logTail.props.error && logTail.props.error.includes('日志读取失败'), '日志读失败显示错误条');
  assert.equal(logTail.props.lines.length, 0, '日志失败不展示旧行');
  assert.equal(status.props.state, 'online', '状态块不受其它块失败影响');
  assert.equal(kpi.props.total, 1, '历史成功时 KPI 保留真实数字');
  assert.equal(kpi.props.failed, 1, '失败计数来自历史成功块');
  assert.equal(calls.health, 1, '健康块只发起一次读取');
  // W31-C3：并发表的分子分母来自执行器 /health 投影（不是 history:get + 本地配置）
  assert.equal(status.props.running, 2, 'C3: running 必须读权威投影');
  assert.equal(status.props.limit, 8, 'C3: 上限必须读权威投影（中台热更 4→8 后本地配置仍是 4）');
  assert.equal(status.props.approx, false, 'C3: 权威值可用时不得标「近似」');

  // 健康块重试成功：错误清空、行数据回来，其它块不受影响。
  healthOk = true;
  health.props.onRetry();
  render(); strict.flush(); await settle();
  tree = render();
  assert.equal(byType(tree, partsStub.HealthMatrix).props.error, null, '重试成功后健康错误清空');
  assert.ok(byType(tree, partsStub.HealthMatrix).props.rows.length > 0, '重试成功后健康行渲染');
  // W31-C2：资源面四行必须出现在状态页的健康矩阵里（与设置页面板同一条 IPC / 同一套阈值）
  const matrixIds = byType(tree, partsStub.HealthMatrix).props.rows.map((row) => row.id);
  for (const id of ['cpu', 'mem', 'diskUsage', 'workerPool']) {
    assert.ok(matrixIds.includes(id), `C2: 状态页健康矩阵必须包含 ${id} 行`);
  }
  const cpuRow = byType(tree, partsStub.HealthMatrix).props.rows.find((row) => row.id === 'cpu');
  const heartbeatRow = byType(tree, partsStub.HealthMatrix).props.rows.find((row) => row.id === 'heartbeat');
  assert.equal(heartbeatRow.state, 'ok', '在线心跳不应标黄');
  assert.equal(heartbeatRow.state, byType(tree, partsStub.StatusBelt).props.center, '心跳与中台连接的状态一致');
  assert.equal(cpuRow.state, 'ok', 'C2: 12% CPU 行状态应为 ok');
  assert.ok(cpuRow.value.includes('12%'), 'C2: CPU 行必须显示真实百分比');
  assert.equal(calls.health, 2, '重试真的再读一次');

  // 日志块重试成功。
  logsOk = true;
  byType(tree, partsStub.LogTail).props.onRetry();
  render(); strict.flush(); await settle();
  tree = render();
  assert.equal(byType(tree, partsStub.LogTail).props.error, null, '日志重试成功后错误清空');
  assert.equal(byType(tree, partsStub.LogTail).props.lines.length, 1, '日志重试成功后恢复行');

  // 历史块随后失败：只影响自己的错误条，已成功的健康/日志块仍在。
  historyOk = false;
  byType(tree, partsStub.FailureList).props.onRetry();
  render(); strict.flush(); await settle();
  tree = render();
  assert.ok(byType(tree, partsStub.FailureList).props.error.includes('今日失败记录读取失败'), '历史失败显示自己的错误条');
  assert.equal(byType(tree, partsStub.FailureList).props.rows.length, 0, '历史失败不渲染空态文案');
  assert.equal(byType(tree, partsStub.HealthMatrix).props.error, null, '健康成功块保留');
  assert.equal(byType(tree, partsStub.LogTail).props.error, null, '日志成功块保留');
  assert.equal(byType(tree, partsStub.StatusBelt).props.state, 'online', '状态块仍在线');
  globalThis.setInterval = realSetInterval;
  globalThis.clearInterval = realClearInterval;
}

// ⓻ W31-C3：并发表的**权威口径与回落矩阵** + 渲染层静态护栏（不发 HTTP / 不建第二真值源）。
{
  const pick = gauge.pickConcurrencyInputs;

  // ① 权威可用：原样采用（注意上限 8 > 本地配置的 4 —— 这正是热更后的真实场景）
  assert.deepEqual(
    pick({ runningTasks: 2, maxConcurrentTasks: 8 }, { running: 0, max: 4 }),
    { running: 2, max: 8, source: 'authoritative', approx: false },
    'C3: 权威面可用时必须采用 /health（不得退回本地配置的旧上限）',
  );
  // 权威里的 0 是合法分子（空闲），不是"没取到"
  assert.equal(pick({ runningTasks: 0, maxConcurrentTasks: 8 }, { running: 3, max: 4 }).running, 0, 'C3: 0 个运行中是合法权威值');

  // ② 权威不可用（未接线 / 未取到 / ok:false 折算成 null）：回落既有算法并标近似
  for (const missing of [null, undefined, {}]) {
    assert.deepEqual(
      pick(missing, { running: 3, max: 4 }),
      { running: 3, max: 4, source: 'approx', approx: true },
      `C3: 权威面不可用（${JSON.stringify(missing)}）必须回落既有算法并标"近似"`,
    );
  }

  // ③ 权威值非法：max=0 / 负数 / 字符串 / 小数 —— 一律回落（不把 running/0 画成 0%）
  for (const bad of [
    { runningTasks: 3, maxConcurrentTasks: 0 },
    { runningTasks: -1, maxConcurrentTasks: 4 },
    { runningTasks: '3', maxConcurrentTasks: 4 },
    { runningTasks: 3, maxConcurrentTasks: null },
    { runningTasks: NaN, maxConcurrentTasks: 4 },
  ]) {
    const picked = pick(bad, { running: 1, max: 4 });
    assert.equal(picked.approx, true, `C3: 非法权威值 ${JSON.stringify(bad)} 必须回落`);
    assert.equal(picked.running, 1, `C3: 回落必须用既有算法的值 ${JSON.stringify(bad)}`);
  }

  // ④ 回落值也归一：脏值 → null（不把脏值当 0 报）
  assert.deepEqual(
    pick(null, { running: 'x', max: -1 }),
    { running: null, max: null, source: 'approx', approx: true },
    'C3: 回落口径的脏值必须归 null（「—」而不是 0）',
  );
  assert.deepEqual(pick({ runningTasks: 2, maxConcurrentTasks: 8 }, { running: null, max: null }).max, 8);

  // ⑤ over 判定保留（running > max 仍是真实信号），且口径标记随之透传
  const over = gauge.concurrencyGauge(6, 4, 'authoritative');
  assert.equal(over.state, 'over', 'C3: running > max 的 over 判定不得被抹平');
  assert.equal(over.approx, false);
  assert.equal(gauge.concurrencyGauge(6, 4, 'approx').approx, true, 'C3: 口径标记必须透传到并发表');
  assert.equal(gauge.concurrencyGauge(3, undefined).known, false, 'T3 既有语义不变：上限缺失 → unknown');

  // ⑥ StatusBelt：权威/近似两种口径的可见差异
  const exact = markup(parts.StatusBelt, {
    state: 'online', center: 'ok', agent: 'on', port: 8231, running: 2, limit: 8, approx: false,
    centerHost: 'platform.local:8443', updated: '10:42', canStart: false, canStop: true,
    acting: null, bridgeMissing: false, onStart() {}, onStop() {}, onRefresh() {},
  });
  assert.ok(exact.includes('2/8'), 'C3: 状态带必须显示权威的 2/8');
  assert.ok(!exact.includes('overview-concurrency-approx'), 'C3: 权威值可用时不得出现"近似"标记');
  const approxBelt = markup(parts.StatusBelt, {
    state: 'online', center: 'ok', agent: 'on', port: 8231, running: 0, limit: 4, approx: true,
    centerHost: 'platform.local:8443', updated: '10:42', canStart: false, canStop: true,
    acting: null, bridgeMissing: false, onStart() {}, onStop() {}, onRefresh() {},
  });
  assert.ok(approxBelt.includes('data-testid="overview-concurrency-approx"'), 'C3: 回落口径必须在状态带显式标出');
  assert.ok(approxBelt.includes(texts.lt('overview.status.approx')), 'C3: 近似标记必须是双语表里的词');

  // ⑦ 静态护栏：渲染层不发 HTTP、面板不复制阈值（唯一真值源仍在 main）
  const cardSrc = readFileSync(resolve(here, '..', '..', 'components', 'HealthPanelCard.tsx'), 'utf8');
  const pageSrc = readFileSync(resolve(here, 'OverviewPage.tsx'), 'utf8');
  for (const [name, source] of [['HealthPanelCard', cardSrc], ['OverviewPage', pageSrc]]) {
    assert.ok(!/fetch\s*\(/.test(source), `C2: ${name} 不得自己发 HTTP`);
    assert.ok(!/XMLHttpRequest/.test(source), `C2: ${name} 不得自己发 HTTP`);
  }
  assert.ok(/getExecutorHealth/.test(cardSrc), 'C2: 面板的资源面必须走主进程只读 IPC');
  assert.ok(/buildHealthPanel\(/.test(cardSrc), 'C2: 面板行必须来自 main/health-panel 的纯函数');
  assert.ok(!/resourcePercentState/.test(cardSrc), 'C2: 渲染层不得复制资源阈值判定');
  assert.ok(/getExecutorHealth/.test(pageSrc), 'C3: 状态页必须优先读 /health 投影');
  assert.ok(/pickConcurrencyInputs/.test(pageSrc), 'C3: 状态页必须复用同一个回落判定');
}

function makeStrictRunner() {
  const state = new Map();
  const memo = new Map();
  const effects = new Map();
  const cleanups = new Map();
  let cursor = 0;
  let pending = [];
  const changed = (prev, next) => !prev || !Array.isArray(next)
    || next.length !== prev.length
    || next.some((value, i) => !Object.is(value, prev[i]));
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [state.get(i), (v) => { state.set(i, typeof v === 'function' ? v(state.get(i)) : v); }];
    },
    useRef(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, { current: init });
      return state.get(i);
    },
    useMemo(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn() });
      return memo.get(i).value;
    },
    useCallback(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn });
      return memo.get(i).value;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = effects.get(i);
      if (!changed(prev?.deps, deps)) return;
      effects.set(i, { deps });
      pending.push({ i, fn });
    },
  };
  return {
    hooks,
    render(fn) { cursor = 0; return fn(); },
    flush() {
      const list = pending.splice(0);
      for (const { i, fn } of list) {
        const off = cleanups.get(i);
        if (typeof off === 'function') off();
        const next = fn();
        cleanups.set(i, typeof next === 'function' ? next : null);
      }
    },
  };
}

console.log('overview selftest: 7 groups passed (zh/en keys, status belt without duplicate today, KPI/health, failures/log tail, history deep link, read-failure resilience, C3 authoritative concurrency + fallback matrix)');
