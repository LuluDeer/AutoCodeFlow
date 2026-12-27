/**
 * 日志中心页自检：真执行局部文案表、纯数据函数与页面 hook 编排。
 * 不碰 DOM：React/子组件用显式替身，缺依赖直接抛错（不静默放过）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));
let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };

function loadTs(rel, deps = {}) {
  const file = resolve(here, rel);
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
    throw new Error(`logs selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function findByType(node, type, out = null) {
  if (node === null || typeof node !== 'object') return out;
  if (node.type === type) return node;
  const children = node.props?.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const hit = findByType(child, type);
      if (hit) return hit;
    }
  } else if (children) {
    return findByType(children, type);
  }
  return out;
}

// ① 局部双语表：键集一致、插值可解析
{
  const table = loadTs('logs-texts.ts');
  const zh = table.createLogsTexts('zh');
  const en = table.createLogsTexts('en');
  eq(Object.keys(table.LOGS_TEXTS_ZH).sort(), Object.keys(table.LOGS_TEXTS_EN).sort(), 'zh/en 键集必须一致');
  ok(zh('logs.title').includes('日志'), '中文标题解析');
  ok(en('logs.title').includes('Log'), '英文标题解析');
  eq(zh('logs.files.lines', 3), '3 行', '中文插值');
  eq(en('logs.viewer.match', 7), '7 matches', '英文插值');
  eq(zh('logs.unknown.key'), 'logs.unknown.key', '缺键回退键名');
}

// ② 数据纯函数：过滤、日期倒序、尾窗、文件名
{
  const data = loadTs('logs-data.ts');
  const rows = [
    { id: 1, level: '', text: 'info alpha' },
    { id: 2, level: 'warn', text: 'WARN bravo' },
    { id: 3, level: 'error', text: 'error charlie' },
  ];
  eq(data.filterLogLines(rows, 'all', '').length, 3, '全部档不过滤');
  eq(data.filterLogLines(rows, 'issues', '').map((r) => r.line.id), [2, 3], '异常档只留 warn/error');
  eq(data.filterLogLines(rows, 'warn', '').map((r) => r.line.id), [2], '警告档');
  eq(data.filterLogLines(rows, 'error', '').map((r) => r.line.id), [3], '错误档');
  eq(data.filterLogLines(rows, 'all', 'BRAVO').map((r) => r.i), [1], '搜索忽略大小写且保留原下标');
  eq(data.sortFiles([
    { label: 'old', path: '/x/2026-01-01.log', date: '2026-01-01' },
    { label: 'new', path: '/x/2026-01-02.log', date: '2026-01-02' },
  ]).map((f) => f.label), ['new', 'old'], '文件按日期倒序');
  const many = Array.from({ length: 700 }, (_, i) => `line ${i}`);
  const tail = data.linesOf({ lines: many });
  eq(tail.length, 500, '历史行截最近 500 行');
  eq(tail[0], 'line 200', '保留尾部窗口');
  eq(data.linesOf({ lines: ['', '  ', 'ok'] }), ['ok'], '空行过滤');
  eq(data.safeFilename({ label: 'x', path: '/tmp/a b.log' }), 'a-b.log', '导出文件名清洗');
  delete globalThis.window;
  eq(data.bridge(), {}, '无 window 时桥返回空对象而不是抛错');
}

// ③ 页面编排：active=false 断开订阅、桥缺失降级、实时行追加
{
  const runner = makeRunner();
  globalThis.__logsRunner = runner;
  const reactStub = {
    ...React,
    __esModule: true,
    default: React,
    useState: (...args) => globalThis.__logsRunner.hooks.useState(...args),
    useEffect: (...args) => globalThis.__logsRunner.hooks.useEffect(...args),
    useMemo: (...args) => globalThis.__logsRunner.hooks.useMemo(...args),
    useCallback: (...args) => globalThis.__logsRunner.hooks.useCallback(...args),
    useRef: (...args) => globalThis.__logsRunner.hooks.useRef(...args),
  };
  let viewerProps = null;
  let paneProps = null;
  const ViewerStub = (props) => { viewerProps = props; return React.createElement('div'); };
  const PaneStub = (props) => { paneProps = props; return React.createElement('section'); };
  const logLines = loadTs('../status/log-lines.ts');
  const page = loadTs('LogsPage.tsx', {
    react: reactStub,
    'lucide-react': { FileText: (props) => React.createElement('span', props) },
    '../../components/PageHeader': { __esModule: true, default: (props) => React.createElement('header', null, props.title) },
    '../../components/LogViewer': {
      __esModule: true,
      default: ViewerStub,
    },
    '../status/log-lines': logLines,
    '../../i18n': { resolveRendererLocale: () => 'zh' },
    './logs-file-rail': { __esModule: true, default: () => React.createElement('aside') },
    './logs-viewer-pane': {
      __esModule: true,
      default: PaneStub,
    },
    './logs-data': loadTs('logs-data.ts'),
    './logs-texts': loadTs('logs-texts.ts'),
  });
  eq(typeof page.default, 'function', '默认导出必须是 LogsPage 函数');

  const calls = { today: 0, files: 0, subscribe: 0, unsubscribe: 0 };
  let emit;
  const api = {
    getTodayLogs: async () => { calls.today += 1; return { lines: ['[12:00:00] [INFO] history'], date: 'executor-2026-01-01.log' }; },
    listLogFiles: async () => { calls.files += 1; return [{ label: 'old', path: '/tmp/old.log', date: '2026-01-01' }]; },
    onLogLine: (cb) => { calls.subscribe += 1; emit = cb; return () => { calls.unsubscribe += 1; }; },
  };
  globalThis.window = { electronAPI: api };
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true });
  globalThis.document = { addEventListener() {}, removeEventListener() {} };

  const render = () => {
    const tree = runner.render(page.default, { active: true });
    const paneEl = findByType(tree, PaneStub);
    ok(paneEl !== null, '右侧查看区已渲染');
    PaneStub(paneEl.props);
    return { tree, cleanup: runner.flush() };
  };
  const { cleanup } = render();
  await new Promise((resolve) => setImmediate(resolve));
  eq(calls.today, 1, 'active=true 拉当天历史');
  eq(calls.files, 1, 'active=true 列日志文件');
  eq(calls.subscribe, 1, 'active=true 订阅实时行');
  emit('[12:00:01] [ERROR] live');
  await new Promise((resolve) => setImmediate(resolve));
  // 触发一次重渲染让 useMemo 依新 state 重算（runner 的 useMemo 每次渲染都执行）
  const tree2 = runner.render(page.default, { active: true });
  PaneStub(findByType(tree2, PaneStub).props);
  ok(paneProps.lines.some((line) => line.text.includes('live')), '实时行追加进查看缓冲');
  eq(findByType(tree2, ViewerStub), null, '未点按钮时不渲染全屏 LogViewer');

  cleanup();
  eq(calls.unsubscribe >= 1, true, 'active 切换时断开 onLogLine 订阅');
  const before = calls.subscribe;
  runner.render(page.default, { active: false });
  runner.flush();
  eq(calls.subscribe, before, 'active=false 不重新订阅');

  // 桥缺失：不崩，仍渲染空页
  globalThis.window = { electronAPI: {} };
  const runner2 = makeRunner();
  globalThis.__logsRunner = runner2;
  runner2.render(page.default, { active: true });
  const cleanup2 = runner2.flush();
  cleanup2();
  eq(calls.subscribe, before, '桥缺失不订阅实时行');
  ok(true, '桥缺失仍能完成渲染与清理');
}

// ④ 换文件韧性：切换当帧不显示旧文件行、加载/错误覆盖可重试、迟到响应不串文件。
{
  const strict = makeStrictRunner();
  globalThis.__logsStrict = strict;
  const reactStub = {
    ...React,
    __esModule: true,
    default: React,
    useState: (...args) => globalThis.__logsStrict.hooks.useState(...args),
    useEffect: (...args) => globalThis.__logsStrict.hooks.useEffect(...args),
    useMemo: (...args) => globalThis.__logsStrict.hooks.useMemo(...args),
    useCallback: (...args) => globalThis.__logsStrict.hooks.useCallback(...args),
    useRef: (...args) => globalThis.__logsStrict.hooks.useRef(...args),
  };
  let railProps = null;
  let paneProps = null;
  const RailStub = (props) => { railProps = props; return React.createElement('aside'); };
  const PaneStub = (props) => { paneProps = props; return React.createElement('section'); };
  const page = loadTs('LogsPage.tsx', {
    react: reactStub,
    'lucide-react': { FileText: (props) => React.createElement('span', props) },
    '../../components/PageHeader': { __esModule: true, default: (props) => React.createElement('header', null, props.title) },
    '../../components/LogViewer': { __esModule: true, default: () => React.createElement('div') },
    '../status/log-lines': loadTs('../status/log-lines.ts'),
    '../../i18n': { resolveRendererLocale: () => 'zh' },
    './logs-file-rail': { __esModule: true, default: RailStub },
    './logs-viewer-pane': { __esModule: true, default: PaneStub },
    './logs-data': loadTs('logs-data.ts'),
    './logs-texts': loadTs('logs-texts.ts'),
  });
  const texts = loadTs('logs-texts.ts');
  const t = texts.createLogsTexts('zh');
  const fileA = { label: 'A', path: '/tmp/a.log', date: '2026-01-01' };
  const fileB = { label: 'B', path: '/tmp/b.log', date: '2026-01-02' };
  const pending = new Map();
  const deferred = () => {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
  };
  let failReads = false;
  const api = {
    getTodayLogs: async () => ({ lines: ['today history line'] }),
    listLogFiles: async () => [fileA, fileB],
    readLog: (path) => {
      if (pending.has(path)) return pending.get(path).promise;
      if (failReads) return Promise.reject(new Error('read boom'));
      if (path === fileA.path) return Promise.resolve({ lines: ['A history line'] });
      return Promise.resolve({ lines: ['B history line'] });
    },
    onLogLine: () => () => {},
  };
  globalThis.window = { electronAPI: api };
  globalThis.document = { addEventListener() {}, removeEventListener() {} };

  const render = () => {
    const tree = strict.render(page.default, { active: true });
    const railEl = findByType(tree, RailStub);
    const paneEl = findByType(tree, PaneStub);
    railProps = null;
    paneProps = null;
    RailStub(railEl.props);
    PaneStub(paneEl.props);
    return tree;
  };
  const settle = async () => { await new Promise((done) => setImmediate(done)); await new Promise((done) => setImmediate(done)); };

  render(); strict.flush(); await settle(); render();
  ok(paneProps.lines.some((line) => line.text.includes('today history')), '首载展示当天历史');
  eq(railProps.liveCount, paneProps.lines.length, '实时计数包括启动时读取的日志');
  eq(paneProps.loading, false, '首载完成后 loading=false');

  // 切到 A：effect 尚未执行（绘制先发生）也不能看到上一份日志。
  railProps.onSelect(fileA);
  render();
  eq(paneProps.lines.length, 0, '切换文件当帧不显示旧日志');
  strict.flush();
  render();
  eq(paneProps.loading, true, '切换文件后进入加载态');
  eq(paneProps.lines.length, 0, '加载中不显示旧文件行');
  await settle(); render();
  ok(paneProps.lines.some((line) => line.text.includes('A history line')), 'A 的日志加载完成');
  eq(railProps.liveCount, null, '查看历史文件时不以实时增量冒充当天总行数');
  paneProps.onRefresh();
  render(); strict.flush(); await settle(); render();
  eq(railProps.selected.path, fileA.path, '刷新历史文件保持当前选择');
  eq(paneProps.error, null, 'A 加载成功无错误');

  // 切到 B：立即清掉 A，不能出现「B 文件名 + A 日志」。
  railProps.onSelect(fileB);
  render();
  eq(paneProps.lines.length, 0, 'B 选中当帧不显示 A 的日志');
  strict.flush(); await settle(); render();
  ok(paneProps.lines.some((line) => line.text.includes('B history line')), 'B 的日志加载完成');

  // 竞态：A 在途时切到 B，A 的迟到响应不得覆盖 B。
  const entry = deferred();
  pending.set(fileA.path, entry);
  railProps.onSelect(fileA);
  render();
  strict.flush();
  railProps.onSelect(fileB);
  render();
  strict.flush(); await settle(); render();
  ok(paneProps.lines.some((line) => line.text.includes('B history line')), 'B 先落地');
  entry.resolve({ lines: ['A late line'] });
  await settle(); render();
  ok(!paneProps.lines.some((line) => line.text.includes('A late')), 'A 的迟到响应不覆盖 B');
  ok(paneProps.lines.some((line) => line.text.includes('B history line')), 'B 的日志仍在');
  pending.delete(fileA.path);

  // 错误态：覆盖视口内容 + 可重试；重试成功后恢复。
  failReads = true;
  railProps.onSelect(fileA);
  render();
  strict.flush(); await settle(); render();
  eq(paneProps.error, t('logs.files.failed'), '读取失败进入错误态');
  eq(paneProps.lines.length, 0, '错误态不显示旧日志');
  ok(typeof paneProps.onRetry === 'function', '错误态提供重试回调');
  failReads = false;
  paneProps.onRetry();
  render();
  strict.flush(); await settle(); render();
  eq(paneProps.error, null, '重试成功后错误清空');
  ok(paneProps.lines.some((line) => line.text.includes('A history line')), '重试成功后恢复日志');
}

// ⑤ 静态守卫：亮色日志对比度走 --log-* 令牌，新布局的 logs-* testid 唯一
{
  const pageSrc = readFileSync(resolve(here, 'LogsPage.tsx'), 'utf8');
  const paneSrc = readFileSync(resolve(here, 'logs-viewer-pane.tsx'), 'utf8');
  const railSrc = readFileSync(resolve(here, 'logs-file-rail.tsx'), 'utf8');
  const viewerSrc = readFileSync(resolve(here, '../../components/LogViewer.tsx'), 'utf8');
  ok(paneSrc.includes('bg-[var(--log-bg)]'), '日志视口使用 --log-bg 而不是 bg-panel');
  ok(paneSrc.includes('text-[var(--log-fg)]'), '日志视口文字使用 --log-fg');
  ok(!paneSrc.includes('bg-panel'), '日志视口不再使用 bg-panel');
  ok(viewerSrc.includes('text-[var(--log-fg)]'), 'LOG_LINE_LIST_CLASS 文字走 --log-fg');
  ok(!viewerSrc.includes('text-slate-200'), 'text-slate-200 字面量已删');
  ok(!viewerSrc.includes('bg-[#0d0e12]'), 'bg-[#0d0e12] 字面量已删');
  ok(viewerSrc.includes('var(--log-warn)') && viewerSrc.includes('var(--log-error)'), 'warn/error 用 --log-* 令牌');
  const all = [pageSrc, paneSrc, railSrc].join('\n');
  for (const id of ['logs-page', 'logs-file-rail', 'logs-search', 'logs-follow', 'logs-viewport', 'logs-wrap', 'logs-copy', 'logs-export', 'logs-fullviewer']) {
    eq(all.split(`data-testid="${id}"`).length - 1, 1, `testid ${id} 唯一且存在`);
  }
  ok(paneSrc.includes('logs-level-'), '级别筛选 testid 前缀存在');
  ok(pageSrc.includes('max-w-[1200px]') && pageSrc.includes('px-6 py-5'), '页框为 1200 + px-6 py-5');
  ok(pageSrc.includes('text-ui-xl'), 'h1 走 text-ui-xl');
}

function makeRunner() {
  const state = new Map();
  const effects = new Map();
  const pending = [];
  let cursor = 0;
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [state.get(i), (v) => { state.set(i, typeof v === 'function' ? v(state.get(i)) : v); }];
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = effects.get(i);
      const changed = !prev || !deps || !prev.deps
        || deps.length !== prev.deps.length
        || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) { effects.set(i, { deps }); pending.push(fn); }
    },
    useMemo(fn) { cursor += 1; return fn(); },
    useCallback(fn) { cursor += 1; return fn; },
    useRef(init) { const i = cursor++; if (!state.has(i)) state.set(i, { current: init }); return state.get(i); },
  };
  return {
    hooks,
    render(fn, props) { cursor = 0; return fn(props); },
    flush() {
      const fns = pending.splice(0);
      const offs = [];
      for (const fn of fns) { const off = fn(); if (typeof off === 'function') offs.push(off); }
      return () => offs.forEach((off) => off());
    },
  };
}

/** 带 useMemo/useCallback 依赖缓存与 effect cleanup 的严格 runner（换文件竞态用）。 */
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
    render(fn, props) { cursor = 0; return fn(props); },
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

console.log(`LOGS SELFTEST: ${checks} checks passed`);
