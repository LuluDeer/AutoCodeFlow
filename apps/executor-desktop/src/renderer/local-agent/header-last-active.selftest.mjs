/**
 * R26：顶栏「当前工作区会话最后活动」切片 selftest。
 *
 * 覆盖四层：纯投影边界（软删/脏时间/跨工作区/max）→ buildHeaderSession 字段 →
 * renderWorkbenchHeader 接线（切换工作区/新事件重算）→ WorkbenchHeader 显示/隐藏
 * + texts zh/en 成对 + 源码接线。全部走内存替身，不发 IPC、不启定时器。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
let checks = 0;
const ts = (await import('typescript')).default;

function eq(actual, expected, message) {
  assert.equal(actual, expected, message);
  checks += 1;
}
function ok(value, message) {
  assert.ok(value, message);
  checks += 1;
}

function loadTsModule(file, deps = {}) {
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
    throw new Error(`header-last-active selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false),
  };
}
function walk(node, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return out;
  }
  if (node && typeof node === 'object') {
    out.push(node);
    for (const child of node.children || []) walk(child, out);
  }
  return out;
}
function byTestId(tree, id) {
  return walk(tree).filter((node) => node.props && node.props['data-testid'] === id);
}
function headerPropsOf(tree) {
  const node = walk(tree).find((item) => item.type === 'HeaderStub');
  assert.ok(node, 'renderWorkbenchHeader 应渲染 WorkbenchHeader');
  return node.props;
}
function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (!node || typeof node !== 'object') return '';
  return textOf(node.children || []);
}

const T = (key, ...args) => (args.length ? `${key}(${args.join('|')})` : key);
const Stub = function Stub() { return null; };
let headerProps = null;
function HeaderStub(props) {
  headerProps = props;
  return createElement('HeaderStub', props);
}

const slots = [];
let cursor = 0;
const react = {
  __esModule: true,
  createElement,
  Fragment: Symbol.for('header-last-active.Fragment'),
  useState(init) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof init === 'function' ? init() : init;
    return [slots[index], (value) => {
      slots[index] = typeof value === 'function' ? value(slots[index]) : value;
    }];
  },
  useRef(value) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = { current: value };
    return slots[index];
  },
  useEffect() {},
  useMemo(fn) { return fn(); },
  useCallback(fn) { return fn(); },
};
react.default = react;

// 真模块：相对时间投影与 texts 表（只把 i18n  locale 解析替掉）。
const empty = loadTsModule(resolve(here, 'workbench-empty.ts'));
const texts = loadTsModule(resolve(here, 'texts.ts'), {
  '../i18n': { resolveRendererLocale: (get) => get() },
});

const renderModule = loadTsModule(resolve(here, '..', 'pages', 'LocalWorkbenchRender.tsx'), {
  react,
  '../ui': createUiStub(createElement),
  '@autocodeflow/workbench-ui': { __esModule: true, ResizableHandle: Stub },
  '../local-agent/components/SessionRail': { __esModule: true, default: Stub },
  '../local-agent/components/WorkbenchHeader': { __esModule: true, default: HeaderStub },
  '../local-agent/components/SessionInspector': { __esModule: true, default: Stub },
  '../local-agent/components/BottomTerminalPane': { BottomTerminalPane: Stub },
  '../local-agent/components/TerminalSessionPane': { __esModule: true, default: Stub },
  '../components/WorkspaceLayoutPresetBar': { __esModule: true, default: Stub, WorkspaceLayoutPresetBar: Stub },
  '../local-agent/view-model': { canRelaunch: () => false, failureCardOf: () => null },
  '../local-agent/conversation/selection-quote': { appendQuoteToDraft: (d, q) => (d ? `${d}\n\n${q}` : String(q ?? '')) },
  '../local-agent/conversation/background-works': { projectBackgroundWorks: () => ({ items: [], count: 0 }) },
  '../local-agent/conversation/subagents': { projectSubagentSessions: () => [] },
  '../local-agent/workbench-empty': empty,
  '../local-agent/components/ConversationStep': {
    __esModule: true, conversationTurns: () => [], employeeStateText: () => null,
  },
  '../components/needsYou': { NeedsYouPanel: () => null, decideNeedsYouViaBridge: async () => ({ ok: true }), needsYouStatusOf: () => 'waiting' },
  '../local-agent/components/shared': {
    setWorkbenchPortal() {}, t: T, useDialogFocus: () => ({ onKeyDown() {} }),
  },
  '../local-agent/components/useLocalWorkbenchController': { useLocalWorkbenchController: () => ({ sessions: [] }) },
  '../local-agent/texts': { lt: T },
  './LocalWorkbenchShell': { TERMINAL_HEIGHT_MAX: 400, TERMINAL_HEIGHT_MIN: 120 },
});

const Header = loadTsModule(resolve(here, 'components', 'WorkbenchHeader.tsx'), {
  react,
  'lucide-react': createLucideStub(createElement),
  '../../ui': createUiStub(createElement),
  '../../components/shell/ShellChromeContext': { useShellChrome: () => null, ShellWindowButtons: Stub },
  '../texts': { lt: T },
  './header-help-menu': { __esModule: true, WorkbenchHeaderHelpMenuButton: Stub },
}).default;

const base = Date.now();
const iso = (minutesAgo) => new Date(base - minutesAgo * 60_000).toISOString();
const sessions = [
  { workspaceRoot: '/w', updatedAt: iso(120) },
  { workspaceRoot: '/w', updatedAt: iso(30) },
  { workspaceRoot: '/other', updatedAt: iso(1) },
  { workspaceRoot: '/w', updatedAt: 'not-a-date' },
  { workspaceRoot: '/w', updatedAt: iso(5), deletedAt: iso(2) },
  { workspaceRoot: '/w', updatedAt: null },
  { workspaceRoot: '/w ', updatedAt: iso(60) },
];

// ① 纯投影边界：只取当前工作区、未软删、合法时间的 max(updatedAt)。
eq(renderModule.deriveWorkspaceLastActive(sessions, '/w'), iso(30), 'max(updatedAt)：跳过更旧/脏时间/软删/跨工作区');
eq(renderModule.deriveWorkspaceLastActive(sessions, '/w '), iso(30), 'workspaceRoot 先 trim 后比较');
eq(renderModule.deriveWorkspaceLastActive(sessions, '/missing'), null, '无匹配工作区返回 null');
eq(renderModule.deriveWorkspaceLastActive(sessions, null), null, '无 workspaceRoot 返回 null');
eq(renderModule.deriveWorkspaceLastActive(null, '/w'), null, 'sessions 为 null 返回 null');
eq(renderModule.deriveWorkspaceLastActive([], '/w'), null, '空 sessions 返回 null');
eq(renderModule.deriveWorkspaceLastActive([{ workspaceRoot: '/w', updatedAt: 'bad' }], '/w'), null, '全脏时间返回 null');
eq(renderModule.deriveWorkspaceLastActive([
  { workspaceRoot: '/w', updatedAt: iso(10) },
  { workspaceRoot: '/w', updatedAt: iso(10) },
], '/w'), iso(10), '同时间不抖动');

// ② buildHeaderSession 增字段，并复用 relativeSessionTime 文案。
const active = {
  id: 's1', workspaceRoot: '/w', title: '任务标题', goal: '任务目标', status: 'idle',
  createdAt: iso(120), updatedAt: iso(30), steps: [], approvals: [],
};
const built = renderModule.buildHeaderSession(active, false, sessions);
eq(built.lastActiveAt, iso(30), 'buildHeaderSession 写入 lastActiveAt');
const relative = empty.relativeSessionTime(built.lastActiveAt);
const expectedText = relative.value === undefined ? T(relative.key) : T(relative.key, relative.value);
eq(built.lastActiveText, expectedText, 'buildHeaderSession 复用 relativeSessionTime 生成相对文案');
const withoutSessions = renderModule.buildHeaderSession(active, false);
eq(withoutSessions.lastActiveAt, null, '无 sessions 时 lastActiveAt 为 null');
eq(withoutSessions.lastActiveText, null, '无 sessions 时相对文案为 null');

// ③ renderWorkbenchHeader 接线：c.sessions + headerSession.workspaceRoot 每次渲染重算。
const shell = {
  showNewSession: false, effectiveDrawer: 'none', narrow900: false, railCollapsed: false,
  fullView: { active: false, exit() {} }, toggleInspectorManually() {}, terminalOpen: false,
  inspectorDrawer: 'inspector', inspectorInline: true, pendingApprovalEntry: {}, onRelaunch() {},
};
const headerSession = { ...built, workspaceName: 'demo', branch: 'main' };
const args = {
  c: { activeSession: active, sessions, busy: false, openConfig() {}, setDrawer() {} },
  shell, connectionText: '本地执行', connectionTone: 'local', connectionOpen: false,
  headerSession, sidebarCollapsed: false, restoreAutoCollapseLatch() {},
  toggleConnection() {}, toggleTerminal() {}, startNewSession() {},
};
headerProps = headerPropsOf(renderModule.renderWorkbenchHeader(args));
eq(headerProps.session.lastActiveAt, iso(30), 'renderWorkbenchHeader 从 c.sessions 投影');
eq(headerProps.session.lastActiveText, expectedText, 'renderWorkbenchHeader 透传相对文案');
headerProps = headerPropsOf(renderModule.renderWorkbenchHeader({ ...args, headerSession: { ...headerSession, workspaceRoot: '/other' } }));
eq(headerProps.session.lastActiveAt, iso(1), '切换工作区后按新 workspaceRoot 重算');
const newer = iso(0.1);
headerProps = headerPropsOf(renderModule.renderWorkbenchHeader({
  ...args,
  c: { ...args.c, sessions: [...sessions, { workspaceRoot: '/w', updatedAt: newer }] },
}));
eq(headerProps.session.lastActiveAt, newer, '新事件进入 sessions 后重算');

// ④ 组件显示/隐藏：有相对文案与精确时间才显示胶囊；workspace/branch DOM 不变。
function renderHeader(props) {
  cursor = 0;
  return Header({
    connectionText: '本地执行', connectionTone: 'local', connectionOpen: false,
    hasSession: true, busy: false, drawer: 'none', railId: 'rail', connectionId: 'conn',
    pendingApprovals: 0,
    session: {
      id: 's1', title: '任务标题', status: 'idle', statusText: '空闲', stateText: null,
      relaunchable: false, workspaceName: 'demo', branch: 'main', workspaceRoot: '/w',
    },
    onOpenPendingApprovals() {}, onToggleConnection() {}, onNewSession() {},
    onOpenConfig() {}, onToggleRail() {}, onToggleInspector() {},
    ...props,
  });
}
const exact = new Date(Date.parse(iso(30))).toLocaleString();
const shown = renderHeader({
  session: {
    id: 's1', title: '任务标题', status: 'idle', statusText: '空闲', stateText: null,
    relaunchable: false, workspaceName: 'demo', branch: 'main', workspaceRoot: '/w',
    lastActiveAt: iso(30), lastActiveText: expectedText,
  },
});
const pill = byTestId(shown, 'wb-header-last-active');
eq(pill.length, 1, '有最后活动时渲染 wb-header-last-active');
eq(pill[0].props.title, exact, 'title 为精确本地时间');
eq(pill[0].props['aria-label'], T('localWb4.header.lastActive.aria', exact), 'aria-label 含精确本地时间');
eq(textOf(pill[0]), expectedText, '胶囊显示相对时间文案');
eq(byTestId(shown, 'wb-header-workspace').length, 1, 'workspaceName DOM 保留');
eq(byTestId(shown, 'wb-header-branch').length, 1, 'branch DOM 保留');
eq(byTestId(renderHeader({ session: { id: 's1', title: 't', status: 'idle', statusText: 's', stateText: null, relaunchable: false, lastActiveAt: null, lastActiveText: null } }), 'wb-header-last-active').length, 0, '无会话最后活动不渲染胶囊');
eq(byTestId(renderHeader({ session: { id: 's1', title: 't', status: 'idle', statusText: 's', stateText: null, relaunchable: false, lastActiveAt: 'bad', lastActiveText: expectedText } }), 'wb-header-last-active').length, 0, '脏时间不渲染胶囊');
eq(byTestId(renderHeader({ hasSession: false, session: null }), 'wb-header-last-active').length, 0, '落地页不渲染胶囊');

// ⑤ texts zh/en 成对。
const key = 'localWb4.header.lastActive.aria';
eq(typeof texts.ZH[key], 'function', 'ZH 含 lastActive aria 文案');
eq(typeof texts.EN[key], 'function', 'EN 含 lastActive aria 文案');
eq(texts.ltForLocale('zh', key, exact), `会话最后活动：${exact}`, 'zh 文案带精确时间');
eq(texts.ltForLocale('en', key, exact), `Session last active: ${exact}`, 'en 文案带精确时间');

// ⑥ 源码接线断言（防静态接线回退）。
const renderSrc = readFileSync(resolve(here, '..', 'pages', 'LocalWorkbenchRender.tsx'), 'utf8');
const headerSrc = readFileSync(resolve(here, 'components', 'WorkbenchHeader.tsx'), 'utf8');
ok(renderSrc.includes("from '../local-agent/workbench-empty'"), '页面组合层静态复用 workbench-empty');
ok(renderSrc.includes('relativeSessionTime(iso)'), '相对时间复用 relativeSessionTime');
ok(/deriveWorkspaceLastActive\(c\.sessions, headerSession\.workspaceRoot\)/.test(renderSrc), '每次渲染按 c.sessions 与 workspaceRoot 重算');
ok(headerSrc.includes('data-testid="wb-header-last-active"'), '组件含稳定 testid');
ok(headerSrc.includes("lt('localWb4.header.lastActive.aria', lastActiveExactText)"), 'aria 文案走 lt 键');

console.log(`ok - header last active: ${checks} assertions`);
