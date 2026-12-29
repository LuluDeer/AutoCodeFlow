/**
 * 应用管理页 V2 自检：局部双语表、纯数据判定与页面 hook 编排。
 * 不碰 DOM：React / UI 原语用显式替身，缺依赖直接抛错（不静默放过）。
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
const tick = () => new Promise((done) => setImmediate(done));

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
    throw new Error(`apps selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function findByType(node, type) {
  if (!node || typeof node !== 'object' || node.type === type) return node?.type === type ? node : null;
  const children = node.props?.children;
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    const hit = findByType(child, type);
    if (hit) return hit;
  }
  return null;
}

function findByTestId(node, id) {
  if (!node || typeof node !== 'object') return null;
  if (node.props?.['data-testid'] === id) return node;
  const children = node.props?.children;
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    const hit = findByTestId(child, id);
    if (hit) return hit;
  }
  return null;
}

function makeRunner() {
  const state = new Map();
  const effects = new Map();
  const caches = new Map();
  const pending = [];
  let cursor = 0;
  const cached = (key, fn, deps) => {
    const prev = caches.get(key);
    const changed = !prev || !deps || deps.length !== prev.deps.length
      || deps.some((d, j) => !Object.is(d, prev.deps[j]));
    if (changed) caches.set(key, { deps, value: fn() });
    return caches.get(key).value;
  };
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
    useMemo(fn, deps) { const i = cursor++; return cached(`m${i}`, fn, deps); },
    useCallback(fn, deps) { const i = cursor++; return cached(`c${i}`, () => fn, deps); },
    useRef(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, { current: init });
      return state.get(i);
    },
  };
  return {
    hooks,
    render(fn, props) { cursor = 0; return fn(props); },
    flush() {
      const fns = pending.splice(0);
      const offs = [];
      for (const fn of fns) {
        const off = fn();
        if (typeof off === 'function') offs.push(off);
      }
      return () => offs.forEach((off) => off());
    },
  };
}

// ① 局部双语表：键集一致、插值可解析、缺键回退
{
  const texts = loadTs('apps-texts.ts');
  const zh = texts.createAppsTexts('zh');
  const en = texts.createAppsTexts('en');
  eq(Object.keys(texts.APPS_TEXTS_ZH).sort(), Object.keys(texts.APPS_TEXTS_EN).sort(), 'zh/en 键集必须一致');
  ok(zh('apps2.title').includes('应用'), '中文标题解析');
  ok(en('apps2.title').includes('Applications'), '英文标题解析');
  eq(zh('apps2.list.releases', 3), '3 个发布', '中文插值');
  eq(en('apps2.list.count', 2), '2 applications', '英文插值');
  eq(zh('apps2.unknown.key'), 'apps2.unknown.key', '缺键回退键名');
}

// ② 纯判定：桥返回归一、分组/搜索、删除闸门、日志分类
const texts = loadTs('apps-texts.ts');
const t = texts.createAppsTexts('zh');
const classify = loadTs('../../log-read-classify.ts');
const iconStub = new Proxy({}, { get: (_, key) => (typeof key === 'string' ? () => null : undefined) });
const uiStub = {
  Button: (props) => React.createElement('button', props, props.children),
  IconButton: (props) => React.createElement('button', props, props.children),
  Card: (props) => React.createElement('div', props, props.children),
  Badge: (props) => React.createElement('span', props, props.children),
  Input: (props) => React.createElement('input', props),
  StatusDot: () => React.createElement('span'),
  DropdownMenu: (props) => React.createElement('div', props, props.children),
  DropdownMenuTrigger: (props) => React.createElement('div', props, props.children),
  DropdownMenuContent: (props) => React.createElement('div', props, props.children),
  DropdownMenuItem: (props) => React.createElement('div', props, props.children),
  cn: (...parts) => parts.filter(Boolean).join(' '),
};
const EmptyStateStub = (props) => React.createElement('div', props, props.children);
const PageHeaderStub = (props) => React.createElement('div', props, props.children);
const componentStubs = {
  '../../components/EmptyState': { __esModule: true, default: EmptyStateStub },
  '../../components/PageHeader': { __esModule: true, default: PageHeaderStub },
};
const i18nStub = {
  resolveRendererLocale: () => 'zh',
  formatLocaleDateTime: (value) => String(value),
};
const parts = loadTs('apps-parts.tsx', {
  react: { __esModule: true, default: React, ...React },
  'lucide-react': iconStub,
  '../../ui': uiStub,
  '../../i18n': i18nStub,
  '../../log-read-classify': classify,
  './apps-texts': texts,
  './admin-apps-link': { AdminAppsEntry: () => null },
  ...componentStubs,
});
{
  const raw = [
    { appId: 'alpha', appName: 'Alpha', deploymentId: 'd1', version: '1.0.0', releaseKey: '1.0.0/d1', isCurrent: true, deployedAt: 100, hasLog: true, logPath: '/tmp/a.log', deployDir: '/tmp/a', appRoot: '/tmp/apps/alpha', runMode: 'daemon' },
    { appId: 'alpha', appName: 'Alpha', deploymentId: 'd2', version: '0.9.0', releaseKey: '0.9.0/d2', isCurrent: false, deployedAt: 90, hasLog: false, logPath: '', deployDir: '/tmp/b', appRoot: '/tmp/apps/alpha', runMode: 'daemon' },
    { appId: 'beta', appName: null, deploymentId: 'd3', version: null, releaseKey: 'odd', isCurrent: false, deployedAt: null, hasLog: false, logPath: '', deployDir: '', appRoot: '/tmp/apps/beta', runMode: 'scheduled' },
    { appId: '', releaseKey: 'bad' },
  ];
  const entries = parts.normalizeEntries(raw);
  eq(entries.length, 3, '非法条目被丢弃');
  eq(entries[0].version, '1.0.0', '版本字段保留');
  eq(entries[2].appName, null, '无名应用保持 null，不用 ID 冒充名字');
  eq(parts.normalizeRunning({ d2: { running: 'true', pid: 5 }, d1: { running: true, pid: -1 } }),
    { d2: { running: false, pid: 5 }, d1: { running: true } }, '运行态严格解析');
  const rows = parts.groupEntries(entries, { d2: { running: true } }, false, '');
  eq(rows.map((row) => row.appId), ['alpha', 'beta'], '分组按运行/最近排序');
  eq(rows[0].status, 'running', '存在运行发布即运行中');
  eq(rows[1].status, 'scheduled', '定时模式显示 scheduled');
  eq(parts.groupEntries(entries, {}, false, '0.9').map((row) => row.appId), ['alpha'], '版本搜索命中');
  eq(parts.groupEntries(entries, {}, false, 'missing').length, 0, '无匹配返回空');
  eq(parts.groupEntries(entries, {}, true, 'alpha')[0].status, 'unknown', '运行态未知不冒充已停止');
  const alpha = rows[0];
  eq(parts.controlRelease(alpha, {}, true)?.releaseKey, '1.0.0/d1', '停止目标回落当前发布');
  eq(parts.deleteBlockKey(alpha.entries[0], alpha, {}, false), 'apps2.release.blockedCurrent', '当前版本不可删');
  eq(parts.deleteBlockKey(alpha.entries[1], alpha, {}, false), null, '可删发布放行');
  eq(parts.deleteBlockKey(alpha.entries[1], alpha, {}, true), 'apps2.release.blockedUnknown', '未知态保守拦截');
  eq(parts.resultError({ ok: false, error: 'boom' }, 'fallback'), 'boom', '结构化失败取后端原因');
  eq(parts.resultError({ ok: true }, 'fallback'), null, '成功信封不报错');
  eq(parts.levelOf('[INFO] hello'), 'info', 'info 着色');
  eq(parts.levelOf('[ERROR] failed'), 'error', 'error 着色');
  const log = parts.readLogView({ lines: ['[INFO] hello', '[ERROR] failed'], totalLines: 5 }, 3, t, 'k');
  eq(log.lines.map((line) => line.level), ['info', 'error'], '日志行分类');
  eq(log.lines[0].id, 3, '增量行号连续');
  const stable = parts.readLogView({ lines: [], totalLines: 5 }, 5, t, 'k', log);
  eq(stable.lines, log.lines, '无新增时日志不闪空');
  const appended = parts.readLogView({ lines: ['next'], totalLines: 6 }, 5, t, 'k', stable);
  eq(appended.lines.map(line => line.id), [3, 4, 5], '轮询保留上一段日志');
  eq(parts.readLogView({ lines: [], totalLines: 5 }, 5, t, 'k', appended).lines, appended.lines, '迟到轮询不吞掉新订阅行');
  eq(parts.readLogView({ lines: ['new'], totalLines: 1 }, 6, t, 'k', appended).lines.length, 1, '轮转重建日志');
  eq(parts.readLogView({ reason: 'permission' }, 0, t, 'k').error, t('apps2.log.permission'), '权限失败有本地文案');
  eq(parts.readLogView({ missing: true }, 0, t, 'k').error, null, '首读缺文件是合法空态');
}

// ③ 页面编排：active 控制轮询/订阅、桥缺失降级、破坏性操作二次确认
{
  const runner = makeRunner();
  globalThis.__appsRunner = runner;
  const reactStub = {
    ...React,
    __esModule: true,
    default: React,
    useState: (...args) => globalThis.__appsRunner.hooks.useState(...args),
    useEffect: (...args) => globalThis.__appsRunner.hooks.useEffect(...args),
    useMemo: (...args) => globalThis.__appsRunner.hooks.useMemo(...args),
    useCallback: (...args) => globalThis.__appsRunner.hooks.useCallback(...args),
    useRef: (...args) => globalThis.__appsRunner.hooks.useRef(...args),
  };
  const page = loadTs('AppsPageV2.tsx', {
    react: reactStub,
    'lucide-react': iconStub,
    '../../ui': uiStub,
    '../../i18n': i18nStub,
    '../../ipc-error': { ipcErrorMessage: (err) => String(err?.message ?? err) },
    './apps-texts': texts,
    './apps-parts': parts,
    './admin-apps-link': { AdminAppsEntry: () => null },
    ...componentStubs,
  });
  eq(typeof page.default, 'function', '默认导出必须是 AppsPageV2 函数');

  const calls = { list: 0, running: 0, log: 0, sub: 0, unsub: 0, uninstall: 0 };
  let emit;
  const entry = {
    appId: 'alpha', appName: 'Alpha', deploymentId: 'd1', version: '1.0.0',
    releaseKey: '1.0.0/d1', isCurrent: true, deployedAt: 100, hasLog: true,
    logPath: '/tmp/a.log', deployDir: '/tmp/a', appRoot: '/tmp/apps/alpha', runMode: 'daemon',
  };
  const api = {
    listApps: async () => { calls.list += 1; return [entry]; },
    getRunningApps: async () => { calls.running += 1; return { d1: { running: true } }; },
    readAppLog: async () => { calls.log += 1; return { lines: ['[INFO] hello'], totalLines: 1 }; },
    onAppLogLine: (cb) => { calls.sub += 1; emit = cb; return () => { calls.unsub += 1; }; },
    uninstallApp: async () => { calls.uninstall += 1; return { ok: true }; },
  };
  globalThis.window = { electronAPI: api };
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true });

  const cleanups = [];
  const render = (active) => {
    const tree = runner.render(page.default, { active });
    cleanups.push(runner.flush());
    return tree;
  };
  render(true);
  await tick();
  let tree = render(true);
  await tick();
  tree = render(true);
  const listEl = findByType(tree, parts.AppListPane);
  const overviewEl = findByType(tree, parts.AppOverview);
  const releaseEl = findByType(tree, parts.ReleasePane);
  const logEl = findByType(tree, parts.AppLogPane);
  ok(listEl !== null && overviewEl !== null && releaseEl !== null && logEl !== null, '主从四区都已渲染');
  eq(listEl.props.rows.length, 1, '列表收到归一化应用');
  eq(overviewEl.props.app.displayName, 'Alpha', '详情收到选中应用');
  eq(calls.list, 1, 'active=true 拉取应用列表');
  eq(calls.running, 1, 'active=true 拉取运行态');
  eq(calls.log, 1, 'active=true 读取发布日志');
  eq(calls.sub, 1, 'active=true 挂接可选日志订阅');
  eq(logEl.props.log.lines.length, 1, '日志行进入右侧面板');

  overviewEl.props.onUninstall();
  tree = render(true);
  ok(findByTestId(tree, 'apps2-confirm-yes') !== null, '破坏性操作要求二次确认');
  findByTestId(tree, 'apps2-confirm-yes').props.onClick();
  await tick();
  eq(calls.uninstall, 1, '确认后才真正调用卸载桥');

  emit('[ERROR] boom');
  tree = render(true);
  ok(findByType(tree, parts.AppLogPane).props.log.lines.some((line) => line.text.includes('boom')), '订阅行追加进日志');

  render(false);
  cleanups.forEach((off) => off());
  eq(calls.unsub >= 1, true, 'active 切换/卸载时断开日志订阅');
  const before = calls.sub;
  render(false);
  eq(calls.sub, before, 'active=false 不重新订阅');

  globalThis.window = { electronAPI: {} };
  const runner2 = makeRunner();
  globalThis.__appsRunner = runner2;
  const runner2Render = () => {
    const tree2 = runner2.render(page.default, { active: true });
    const off = runner2.flush();
    return { tree2, off };
  };
  const missing = runner2Render();
  missing.off();
  ok(findByType(missing.tree2, parts.AppListPane).props.bridgeMissing, '缺桥时列表明确降级');
  ok(true, '缺桥页面仍完成渲染与清理');

  // 列表读失败：不得显示「未发现已部署应用」空态，改为错误态 + 重试。
  let listAttempts = 0;
  globalThis.window = {
    electronAPI: {
      listApps: async () => { listAttempts += 1; throw new Error('list down'); },
      getRunningApps: async () => ({}),
    },
  };
  const runner3 = makeRunner();
  globalThis.__appsRunner = runner3;
  runner3.render(page.default, { active: true });
  const off3 = runner3.flush();
  await tick();
  const failedTree = runner3.render(page.default, { active: true });
  const failedList = findByType(failedTree, parts.AppListPane);
  eq(failedList.props.error, 'list down', '列表失败保留后端原因');
  eq(failedList.props.rows.length, 0, '失败时不伪造行数据');
  const failedListTree = parts.AppListPane(failedList.props);
  ok(findByTestId(failedListTree, 'apps2-list-error') !== null, '列表区渲染错误条');
  ok(findByTestId(failedListTree, 'apps2-list-retry') !== null, '列表错误条提供重试');
  ok(findByType(failedListTree, EmptyStateStub) === null, '列表错误态不再渲染空态');
  ok(findByTestId(failedTree, 'apps2-detail-error') !== null, '详情区渲染错误态而不是空态');
  eq(findByTestId(failedTree, 'apps2-detail-error').props.role, 'alert', '详情错误态 role=alert');
  findByTestId(failedListTree, 'apps2-list-retry').props.onClick();
  await tick();
  eq(listAttempts, 2, '点击重试真的再拉一次列表');
  off3();
  ok(true, '列表失败页面仍完成渲染与清理');
}

console.log(`APPS V2 SELFTEST: ${checks} checks passed`);
