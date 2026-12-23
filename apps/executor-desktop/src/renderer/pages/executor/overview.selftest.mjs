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

  // 健康块重试成功：错误清空、行数据回来，其它块不受影响。
  healthOk = true;
  health.props.onRetry();
  render(); strict.flush(); await settle();
  tree = render();
  assert.equal(byType(tree, partsStub.HealthMatrix).props.error, null, '重试成功后健康错误清空');
  assert.ok(byType(tree, partsStub.HealthMatrix).props.rows.length > 0, '重试成功后健康行渲染');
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

console.log('overview selftest: 6 groups passed (zh/en keys, status belt without duplicate today, KPI/health, failures/log tail, history deep link, read-failure resilience)');
