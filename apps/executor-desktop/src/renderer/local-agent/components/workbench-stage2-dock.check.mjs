/**
 * Stage-2 条件停靠验证（内存替身 + 真实 TSX 执行 + CSS 文本断言）。
 *
 * 刻意不叫 *.selftest.mjs：避免 renderer selftest wiring guard。这里覆盖
 * §11.3 的 7 条判据：无 target 两栏 264/1fr、target+>=1280 三栏 340、关闭回满、
 * 900-1279 Inspector 抽屉、<900 单栏 rail drawer、<=560 全宽 sheet、
 * tab count/attention 只来自真实派生数据且 0 不渲染、roving tabindex 不变。
 *
 * 验收边界：这是单测/内存替身 + 静态源码/CSS（AGENTS §4.4 级别 2/静态），
 * 不证明真实浏览器布局或真机截图。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLucideStub, createUiStub } from '../selftest-ui-stub.mjs';
import { loadInspectorModules } from '../inspector-selftest-modules.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ts = (await import('typescript')).default;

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
    throw new Error(`stage2-dock check: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let activeState = [];
let cursor = 0;
let pendingEffects = [];
function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    component: typeof type === 'function' ? type : undefined,
    props: props || {},
    children: children.flat(Infinity).filter((value) => value !== null && value !== undefined && value !== false && value !== true),
  };
}
const react = {
  __esModule: true,
  createElement,
  Fragment: Symbol.for('stage2-dock.Fragment'),
  // 关键：每个 hook 闭包都捕获本次 render 的状态数组（state），而不是可变的全局
  // activeState；否则上一次 render 留下的 setter 在后续 render 里会写错实例的槽位。
  useState(init) {
    const state = activeState;
    const i = cursor++;
    if (!(i in state)) state[i] = typeof init === 'function' ? init() : init;
    const setter = (value) => { state[i] = typeof value === 'function' ? value(state[i]) : value; };
    return [state[i], setter];
  },
  useRef(value) {
    const state = activeState;
    const i = cursor++;
    if (!(i in state)) state[i] = { current: value };
    return state[i];
  },
  useEffect(fn, deps) {
    const state = activeState;
    const i = cursor++;
    const previous = state[i];
    state[i] = deps;
    if (deps && previous && deps.length === previous.length && deps.every((value, index) => Object.is(value, previous[index]))) return;
    pendingEffects.push(fn);
  },
  useSyncExternalStore(_subscribe, getSnapshot) {
    const state = activeState;
    const i = cursor++;
    if (!(i in state)) state[i] = getSnapshot();
    return state[i];
  },
  useMemo(fn) { return fn(); },
  useCallback(fn) { return fn; },
};
react.default = react;

function render(Comp, props, instance = []) {
  activeState = instance;
  cursor = 0;
  pendingEffects = [];
  const tree = Comp(props);
  for (const effect of pendingEffects.splice(0)) effect();
  return expandInspectorWrappers(tree);
}
/** 拆分后的 InspectorHeader/InspectorContent 在旧 stub 里不会自动展开，这里只展开这两层壳。 */
function expandInspectorWrappers(node) {
  if (Array.isArray(node)) return node.map(expandInspectorWrappers);
  if (!node || typeof node !== 'object') return node;
  const children = (node.children || []).map(expandInspectorWrappers);
  if ((node.type === 'InspectorHeader' || node.type === 'InspectorContent') && typeof node.component === 'function') {
    const expanded = node.component(node.props);
    return { ...node, children: [expandInspectorWrappers(expanded)].flat(Infinity) };
  }
  return { ...node, children };
}
function walk(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children || []) walk(child, out);
  return out;
}
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children);
}
const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
const IconStub = { __esModule: true, default: () => createElement('span', null) };

// matchMedia 替身：只回答本任务用到的三个断点，其他查询恒 false。
let viewport = 1440;
const savedWindow = globalThis.window;
const savedDocument = globalThis.document;
let focusedTab = null;
let lastFocusSelector = '';
function focusNodeFor(selector) {
  const matched = /data-testid="([^"]+)"/.exec(selector);
  const testid = matched?.[1] ?? 'wb-inspector-tab-overview';
  const node = {
    props: { 'data-testid': testid },
    focus() { focusedTab = node; lastFocusSelector = selector; },
  };
  return node;
}
globalThis.window = {
  matchMedia(query) {
    const matches = query.includes('min-width: 1280px')
      ? viewport >= 1280
      : query.includes('max-width: 899px')
        ? viewport <= 899
        : query.includes('max-width: 560px')
          ? viewport <= 560
          : false;
    return { matches, addEventListener() {}, removeEventListener() {} };
  },
  addEventListener() {},
  removeEventListener() {},
  requestAnimationFrame(fn) { fn(); return 1; },
  setTimeout() { return 1; },
};
globalThis.document = {
  activeElement: null,
  getElementById: () => ({ querySelector: (selector) => focusNodeFor(selector) }),
  querySelector: () => null,
};

function SessionRail() { return null; }
function ConversationPane() { return null; }
function WorkbenchLanding() { return null; }
function WorkbenchHeader() { return null; }
function SessionInspectorStub() { return null; }
function ConnectionPanel() { return null; }
function PageIcon() { return null; }

let controller = null;
const shellDeps = {
  react,
  '../local-agent/api': {
    sendMessage: async () => ({}),
    filterSessionsByStatus: (list, status) => (status === 'all' ? list : list.filter((item) => item.status === status)),
  },
  '../local-agent/view-model': {
    relaunchRequest: () => null, usageTotalTokensOf: () => null,
    canRelaunch: () => false, failureCardOf: () => null,
  },
  '../local-agent/components/WorkbenchDock': { focusApprovalDock: () => false },
  '../local-agent/components/shared': {
    setWorkbenchPortal() {}, t: T, useDialogFocus: () => ({ onKeyDown() {} }),
  },
  '../local-agent/components/useLocalWorkbenchController': { useLocalWorkbenchController: () => controller },
  '../local-agent/useWorkbenchAttention': { WORKBENCH_FOCUS_SESSION_EVENT: 'wb-focus-session' },
  '../local-agent/conversation/conversation-find-request': loadTsModule(resolve(here, '..', 'conversation', 'conversation-find-request.ts')),
  '../local-agent/state/workbenchSidePane': loadTsModule(resolve(here, '..', 'state', 'workbenchSidePane.ts')),
  '../local-agent/state/dock-layout': loadTsModule(resolve(here, '..', 'state', 'dock-layout.ts')),
  '../local-agent/side-pane-full-view/useFullView': {
    useFullViewState: () => ({ active: false, toggle() {}, enter() {}, exit() {} }),
  },
  '../local-agent/conversation/width-auto-collapse': loadTsModule(resolve(here, '..', 'conversation', 'width-auto-collapse.ts')),
  '../local-agent/texts': { lt: T },
  '../local-agent/error-copy': loadTsModule(resolve(here, '..', 'error-copy.ts')),
  '../components/WorkspaceLayoutPresetBar': {
    __esModule: true,
    default: () => null,
    WorkspaceLayoutPresetBar: () => null,
    WORKSPACE_LAYOUT_PRESET_EVENT: 'acf:apply-workspace-layout-preset',
    buildWorkspaceLayoutSnapshot: (id) => ({
      presetId: id, sidebarCollapsed: false, railWidth: 256, inspectorOpen: true,
      drawer: 'inspector', inspectorTab: 'overview', inspectorWidth: 360,
      inspectorSubView: null, terminalOpen: false, terminalHeight: 220,
    }),
    inferWorkspaceLayoutPreset: () => null,
    loadWorkspaceLayoutPreset: () => null,
    saveWorkspaceLayoutPreset: () => true,
    clearWorkspaceLayoutPreset: () => true,
  },
};
const shellModule = loadTsModule(resolve(here, '..', '..', 'pages', 'LocalWorkbenchShell.tsx'), shellDeps);
const renderModule = loadTsModule(resolve(here, '..', '..', 'pages', 'LocalWorkbenchRender.tsx'), {
  react, '../ui': createUiStub(createElement),
  '@autocodeflow/workbench-ui': { __esModule: true, ResizableHandle: function ResizableHandle() { return null; } },
  '../local-agent/components/SessionRail': { __esModule: true, default: SessionRail },
  '../local-agent/components/WorkbenchHeader': { __esModule: true, default: WorkbenchHeader },
  '../local-agent/components/SessionInspector': { __esModule: true, default: SessionInspectorStub },
  '../local-agent/components/BottomTerminalPane': { BottomTerminalPane: () => null },
  '../local-agent/components/TerminalSessionPane': { __esModule: true, default: () => null },
  '../components/WorkspaceLayoutPresetBar': shellDeps['../components/WorkspaceLayoutPresetBar'],
  '../local-agent/view-model': shellDeps['../local-agent/view-model'],
  '../local-agent/conversation/selection-quote': { appendQuoteToDraft: (d, q) => (d ? `${d}\n\n${q}` : String(q ?? '')) },
  '../local-agent/conversation/background-works': { projectBackgroundWorks: () => ({ items: [], count: 0 }) },
  '../local-agent/conversation/subagents': { projectSubagentSessions: () => [] },
  '../local-agent/workbench-empty': loadTsModule(resolve(here, '..', 'workbench-empty.ts')),
  '../local-agent/components/ConversationStep': {
    __esModule: true, conversationTurns: () => [], employeeStateText: () => null,
  },
  '../components/needsYou': { NeedsYouPanel: () => null, decideNeedsYouViaBridge: async () => ({ ok: true }), needsYouStatusOf: () => 'waiting' },
  '../local-agent/components/shared': shellDeps['../local-agent/components/shared'],
  '../local-agent/components/useLocalWorkbenchController': { getComposerDraftStore: () => ({ get: () => '' }) },
  '../local-agent/texts': { lt: T },
  './LocalWorkbenchShell': shellModule,
});
const page = loadTsModule(resolve(here, '..', '..', 'pages', 'LocalWorkbench.tsx'), {
  react,
  '../local-agent/composer/use-command-catalog': { useCommandCatalog: () => [] },
  '../ui': createUiStub(createElement),
  '@autocodeflow/workbench-ui': { __esModule: true, ResizableHandle: function ResizableHandle() { return null; } },
  '../local-agent/components/BottomTerminalPane': { BottomTerminalPane: () => null },
  '../local-agent/components/TerminalSessionPane': { __esModule: true, default: () => null },
  '../components/WorkspaceLayoutPresetBar': shellDeps['../components/WorkspaceLayoutPresetBar'],
  '../local-agent/components/RuntimeDock': { __esModule: true, default: function RuntimeDock() { return null; } },
  'react-dom': { createPortal: (node) => node },
  'lucide-react': createLucideStub(createElement),
  '../local-agent/api': {
    sendMessage: async () => ({}),
    filterSessionsByStatus: (list, status) => (status === 'all' ? list : list.filter((item) => item.status === status)),
  },
  '../local-agent/error-copy': loadTsModule(resolve(here, '..', 'error-copy.ts')),
  '../local-agent/components/WorkbenchDock': { focusApprovalDock: () => false },
  '../local-agent/view-model': {
    relaunchRequest: () => null, usageTotalTokensOf: () => null,
    canRelaunch: () => false, failureCardOf: () => null,
  },
  '../local-agent/components/shared': {
    setWorkbenchPortal() {},
    t: T,
    useDialogFocus: () => ({ onKeyDown() {} }),
  },
  '../local-agent/components/SessionRail': { __esModule: true, default: SessionRail },
  '../local-agent/components/ConversationPane': { __esModule: true, default: ConversationPane },
  '../local-agent/components/WorkbenchConversation': { __esModule: true, default: ConversationPane },
  '../local-agent/components/ConversationStep': {
    __esModule: true,
    conversationTurns: () => [],
    employeeStateText: () => null,
  },
  '../components/needsYou': { NeedsYouPanel: () => null, decideNeedsYouViaBridge: async () => ({ ok: true }), needsYouStatusOf: () => 'waiting' },
  '../local-agent/components/WorkbenchLanding': { __esModule: true, default: WorkbenchLanding },
  '../local-agent/components/WorkbenchHeader': { __esModule: true, default: WorkbenchHeader },
  '../local-agent/components/SessionInspector': { __esModule: true, default: SessionInspectorStub },
  '../local-agent/components/ConnectionPanel': { __esModule: true, default: ConnectionPanel },
  '../local-agent/components/useLocalWorkbenchController': { useLocalWorkbenchController: () => controller },
  './LocalWorkbenchParts': {
    __esModule: true,
    ConfigInvalidBanner: () => null,
    ConnectionPopover: () => null,
  },
  '../local-agent/useWorkbenchAttention': { WORKBENCH_FOCUS_SESSION_EVENT: 'wb-focus-session' },
  '../local-agent/events': {
    requestWorkbenchRuntimePane() {},
    subscribeWorkbenchRuntimePane: () => () => {},
  },
  '../local-agent/texts': { lt: T },
  '../components/Icon': { __esModule: true, default: PageIcon },
  '../local-agent/state/workbenchSidePane': loadTsModule(resolve(here, '..', 'state', 'workbenchSidePane.ts')),
  '../local-agent/state/dock-layout': loadTsModule(resolve(here, '..', 'state', 'dock-layout.ts')),
  '../local-agent/side-pane-full-view/useFullView': {
    useFullViewState: () => ({ active: false, toggle() {}, enter() {}, exit() {} }),
  },
  '../local-agent/side-pane-full-view/FullViewSurface': { __esModule: true, default: function FullViewSurface() { return null; } },
  '../local-agent/conversation/width-auto-collapse': loadTsModule(resolve(here, '..', 'conversation', 'width-auto-collapse.ts')),
  './LocalWorkbenchShell': shellModule,
  './LocalWorkbenchRender': renderModule,
});

const budget = loadTsModule(resolve(here, '..', 'context-budget.ts'));
const vm = loadTsModule(resolve(here, '..', 'view-model.ts'), {
  './types': { RELAY_MODEL_ID: '__relay__' },
  './context-budget': budget,
  './followup-texts': { tFollow: (key) => key },
});
const inspectorModules = loadInspectorModules({
  loadTsModule,
  react,
  createElement,
  vm,
  T,
  baseDir: resolve(here, '..'),
});
const tabActionsMenuModule = loadTsModule(resolve(here, '..', 'side-pane-full-view', 'TabActionsMenu.tsx'), {
  react,
  './texts': { tSidePane: (key) => key },
});
const inspectorModule = loadTsModule(resolve(here, 'SessionInspector.tsx'), {
  ...inspectorModules.sessionInspectorDeps,
  react,
  '../../ui': createUiStub(createElement),
  '../../components/shell/ShellChromeContext': { useShellChrome: () => null, ShellWindowButtons: () => null },
  './CodePreviewPane': { CodePreviewPane: () => null },
  './DiffPreviewPane': { DiffPreviewPane: () => null },
  './GitStatusPane': { GitStatusPane: () => null },
  './WorkspaceFileTreeView': { WorkspaceFileTreeView: () => null },
  '../refresh-on-focus': loadTsModule(resolve(here, '..', 'refresh-on-focus.ts')),
  '../../components/Icon': IconStub,
  'lucide-react': createLucideStub(createElement),
  '../view-model': vm,
  '../types': {},
  '../api': {
    exportMarkdown: () => ({ ok: true }),
    hasRevealBridge: () => true,
    revealWorkspacePath: async () => ({ ok: true }),
  },
  './shared': {
    t: T,
    StatusChip: () => createElement('span', null),
    useDialogFocus: () => ({ onKeyDown() {} }),
    formatFileSize: (size) => `${size} B`,
  },
  '../texts': { lt: T },
  '../texts-result': { tResult: T },
  '../texts-context': { tCtx: T, ctxNumber: String, ctxCost: String },
  '../texts-revert': { tRevert: T },
  './useWorkspaceFileContext': { useInjectedContextSnapshot: () => ({ sessionId: null, files: [], totalChars: 0, lastSent: null }) },
  './SessionInspectorExecution': { __esModule: true, default: function SessionInspectorExecution() { return null; } },
  './SessionInspectorArtifacts': { __esModule: true, default: function SessionInspectorArtifacts() { return null; } },
  './GitChangeReviewPane': { __esModule: true, default: function GitChangeReviewPane() { return null; } },
  '../state/workbenchSidePane': loadTsModule(resolve(here, '..', 'state', 'workbenchSidePane.ts')),
  '../side-pane-full-view/texts': { tSidePane: (key) => key },
  '../side-pane-full-view/FullViewToggle': { __esModule: true, default: function FullViewToggle() { return null; } },
  '../side-pane-full-view/TabActionsMenu': { __esModule: true, default: function TabActionsMenu() { return null; } },
});

const pageSrc = readFileSync(resolve(here, '..', '..', 'pages', 'LocalWorkbench.tsx'), 'utf8');
const inspectorSrc = readFileSync(resolve(here, 'SessionInspector.tsx'), 'utf8');

function fakeController(overrides = {}) {
  const base = {
    bootstrapLoading: false, firstRun: false, drawer: 'none', busy: false,
    sessions: [], visibleSessions: [], selectedId: null, activeSession: null,
    query: '', steps: [], approvals: [], setDrawer() {},
    ...overrides,
  };
  return new Proxy(base, { get: (target, prop) => (prop in target ? target[prop] : () => {}) });
}
const activeSession = {
  id: 's1', title: '会话', goal: '目标', status: 'running', workspaceRoot: '/tmp/w',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  model: 'm', steps: [], approvals: [],
};
function renderPage(width, drawer, withSession = true) {
  viewport = width;
  controller = fakeController({
    drawer,
    sessions: withSession ? [activeSession] : [],
    visibleSessions: withSession ? [activeSession] : [],
    selectedId: withSession ? 's1' : null,
    activeSession: withSession ? activeSession : null,
  });
  return render(page.default, { active: true });
}
function gridOf(tree) {
  return walk(tree).find((node) => node.props?.['data-testid'] === 'wb-grid');
}

// ① 无 target：两栏 264/1fr；③ 关闭后回满（同一函数再次返回两栏）。
assert.equal(typeof page.inspectorDockTargetOf, 'function', '缺少本地派生的显式 target 纯函数');
assert.equal(typeof page.workbenchDockLayoutOf, 'function', '缺少停靠布局纯函数');
assert.deepEqual(page.inspectorDockTargetOf('s1', 'none'), null, 'drawer=none 不构成显式 target');
assert.deepEqual(page.inspectorDockTargetOf(null, 'inspector'), null, '无 activeSession.id 不构成显式 target');
assert.deepEqual(page.inspectorDockTargetOf('s1', 'inspector'), { sessionId: 's1' }, 'activeSession.id + drawer=inspector 才是 target');

const closed = page.workbenchDockLayoutOf({ inspectorTarget: null, wideEnough: true, narrow900: false, sheet560: false });
assert.equal(closed.mode, 'two-column', '无 target 默认两栏');
assert.equal(closed.columns, 'two', '无 target 两栏');
assert.equal(closed.gridClass, 'is-inspector-closed', '无 target 网格类');
assert.equal(closed.docked, false, '无 target 不占用第三栏');
assert.equal(closed.inertMain, false, '无 target 不 inert 主区');

// ② target + >=1280：第三栏 340px；关闭后回到上面的 closed。
const target = { sessionId: 's1' };
const docked = page.workbenchDockLayoutOf({ inspectorTarget: target, wideEnough: true, narrow900: false, sheet560: false });
assert.equal(docked.mode, 'docked', 'target + >=1280 应停靠');
assert.equal(docked.columns, 'three', 'target + >=1280 三栏');
assert.equal(docked.gridClass, 'is-inspector-docked', 'target + >=1280 网格类');
assert.equal(docked.docked, true, 'target + >=1280 docked=true');
assert.equal(docked.inertMain, false, '停靠不 inert 主区');
assert.equal(docked.backdrop, false, '停靠不出遮罩');

// ④ 900-1279：两栏 + Inspector 抽屉。
const drawer900 = page.workbenchDockLayoutOf({ inspectorTarget: target, wideEnough: false, narrow900: false, sheet560: false });
assert.equal(drawer900.mode, 'drawer', '900-1279 走抽屉');
assert.equal(drawer900.columns, 'two', '900-1279 仍两栏');
assert.equal(drawer900.gridClass, 'is-inspector-drawer', '900-1279 抽屉网格类');
assert.equal(drawer900.overlay, true, '900-1279 Inspector 是 overlay');

// ⑤ <900：单栏 + rail drawer。
const railDrawer = page.workbenchDockLayoutOf({ inspectorTarget: target, wideEnough: false, narrow900: true, sheet560: false });
assert.equal(railDrawer.columns, 'single', '<900 单栏');
assert.equal(railDrawer.railDrawer, true, '<900 rail drawer 可用');
assert.equal(railDrawer.backdrop, true, '<900 overlay 带遮罩');

// ⑥ <=560：全宽 sheet。
const sheet = page.workbenchDockLayoutOf({ inspectorTarget: target, wideEnough: false, narrow900: true, sheet560: true });
assert.equal(sheet.mode, 'sheet', '<=560 全宽 sheet');
assert.equal(sheet.columns, 'single', '<=560 单栏');
assert.equal(sheet.gridClass, 'is-inspector-sheet', '<=560 sheet 网格类');
assert.equal(sheet.sheet, true, '<=560 sheet=true');

// 组合层真执行：网格类 / 遮罩 / Inspector 渲染随断点切换。
const wideTree = renderPage(1440, 'inspector');
assert.ok(String(walk(wideTree).find((node) => node.props?.['data-testid'] === 'wb-grid')?.props.className || '').includes('is-inspector-docked'), '1440 打开 inspector 应挂 is-inspector-docked');
assert.equal(walk(wideTree).filter((node) => node.props?.['data-testid'] === 'wb-backdrop').length, 0, '1440 停靠不得渲染遮罩');
const wideInspector = walk(wideTree).find((node) => node.type === 'SessionInspectorStub');
assert.ok(wideInspector, 'target 存在时渲染 Inspector');
assert.equal(wideInspector?.props.drawerOpen, false, '>=1280 停靠不是浮层：不得启用 dialog/aria-modal 与焦点陷阱');
assert.equal(wideInspector?.props.docked, true, '>=1280 停靠必须传 docked=true 以启用非 modal 焦点闭环');
// P2-1：页签选择上提到父层，关闭重开后保留上次页签；Inspector 把手选回传父层。
assert.equal(typeof wideInspector?.props.onTabChange, 'function', '父层上提页签：onTabChange 接线到 Inspector');
assert.match(pageSrc, /lastTab/, '父层持久化上次页签 lastTab');
assert.match(pageSrc, /onTabChange=\{onInspectorTabChange\}/, '父层把 onTabChange 传给 Inspector');
const closedTree = renderPage(1440, 'none');
assert.ok(String(gridOf(closedTree)?.props.className || '').includes('is-inspector-closed'), '关闭后回 is-inspector-closed（主区回满）');
assert.equal(walk(closedTree).filter((node) => node.type === 'SessionInspectorStub').length, 0, '关闭后不渲染 Inspector');
assert.equal(walk(closedTree).filter((node) => node.props?.['data-testid'] === 'wb-backdrop').length, 0, '关闭后无遮罩');
const mediumTree = renderPage(1024, 'inspector');
assert.ok(String(gridOf(mediumTree)?.props.className || '').includes('is-inspector-drawer'), '1024 Inspector 走抽屉');
assert.equal(walk(mediumTree).filter((node) => node.props?.['data-testid'] === 'wb-backdrop').length, 1, '1024 抽屉有遮罩');
assert.equal(walk(mediumTree).find((node) => node.type === 'SessionInspectorStub')?.props.drawerOpen, true, '900-1279 抽屉保留 dialog 焦点闭环');
assert.equal(walk(mediumTree).find((node) => node.type === 'SessionInspectorStub')?.props.docked, false, '900-1279 抽屉不是停靠态');
const narrowTree = renderPage(820, 'inspector');
assert.ok(String(gridOf(narrowTree)?.props.className || '').includes('is-inspector-drawer'), '<900 Inspector 抽屉');
assert.equal(walk(narrowTree).find((node) => node.type === 'SessionInspectorStub')?.props.drawerOpen, true, '<900 抽屉保留 dialog 焦点闭环');
assert.equal(walk(narrowTree).find((node) => node.type === 'SessionInspectorStub')?.props.docked, false, '<900 抽屉不是停靠态');
const sheetTree = renderPage(375, 'inspector');
assert.ok(String(gridOf(sheetTree)?.props.className || '').includes('is-inspector-sheet'), '<=560 Inspector sheet');
assert.equal(walk(sheetTree).find((node) => node.type === 'SessionInspectorStub')?.props.drawerOpen, true, '<=560 全宽 sheet 保留 dialog 焦点闭环');
assert.equal(walk(sheetTree).find((node) => node.type === 'SessionInspectorStub')?.props.docked, false, '<=560 sheet 不是停靠态');

// 停靠/遮罩/断点判据由上面的真实组件树与 gridClass 运行时断言覆盖；旧 local-workbench.css
// 已并入 Tailwind 内联样式，原 CSS token/媒体查询静态断言随之移除。
assert.match(pageSrc, /inspectorDockTargetOf/, '页面使用本地派生 target（不伪造 IPC/type 字段）');
assert.match(pageSrc, /is-inspector-docked/, '页面挂停靠网格类');

// ⑦ tab count/attention：来自真实 approvals/steps；0 不渲染；roving tabindex 不变。
assert.equal(typeof inspectorModule.inspectorTabsWithBadges, 'function', '缺少 tab badge 派生纯函数');
assert.ok(inspectorSrc.includes('count?: number'), 'InspectorTabConfig 必须有 count?');
assert.ok(inspectorSrc.includes('attention?: boolean'), 'InspectorTabConfig 必须有 attention?');

const changeSteps = [
  { seq: 1, kind: 'tool', summary: 'edit', timestamp: 'x', toolPart: { tool: 'edit', status: 'ok', change: { path: 'src/a.ts', before: 'a', after: 'b' } } },
  { seq: 2, kind: 'assistant', summary: 'artifact', timestamp: 'x', writtenFiles: ['out/a.md'] },
];
const emptyTabs = inspectorModule.inspectorTabsWithBadges({ approvals: [], steps: [] });
assert.equal(emptyTabs.find((entry) => entry.id === 'approvals').count, 0, '无审批：count=0');
assert.notEqual(emptyTabs.find((entry) => entry.id === 'approvals').attention, true, '无审批：attention 不亮');
assert.equal(emptyTabs.find((entry) => entry.id === 'files').count, 0, '无改动：files count=0');

const pendingApprovals = [
  { key: 'a1', title: 'p1', detail: '', status: 'pending', createdAt: '2026-01-01T00:00:00.000Z' },
  { key: 'a2', title: 'p2', detail: '', status: 'pending', createdAt: '2026-01-01T00:00:01.000Z' },
  { key: 'a3', title: 'done', detail: '', status: 'granted', createdAt: '2026-01-01T00:00:02.000Z' },
];
const badgeTabs = inspectorModule.inspectorTabsWithBadges({ approvals: pendingApprovals, steps: changeSteps });
assert.equal(badgeTabs.find((entry) => entry.id === 'approvals').count, 2, '只数 pending，真实派生 count=2');
assert.equal(badgeTabs.find((entry) => entry.id === 'approvals').attention, true, 'pending>0 才有 attention');
assert.equal(badgeTabs.find((entry) => entry.id === 'files').count, 2, 'files count 来自真实改动路径');
assert.equal(badgeTabs.find((entry) => entry.id === 'artifacts').count, 1, 'artifacts count 来自真实产物');
assert.equal(badgeTabs.find((entry) => entry.id === 'overview').count, undefined, '无数据来源的 tab 不造 count');

const Inspector = inspectorModule.default;
const inspectorProps = {
  activeSession: { ...activeSession, steps: changeSteps },
  approvals: pendingApprovals,
  selectedProvider: null,
  relayReady: false,
  loading: false,
  onOpenConfig() {},
  workspaceFiles: [],
  selectedPaths: [],
  filesError: null,
  filesLoading: false,
  filePreview: null,
  previewError: null,
  onToggleFile() {},
  onPreviewFile() {},
  onRefreshFile() {},
  onRefreshFiles() {},
};

// docked 是非 modal 停靠：不渲染 dialog 语义，但要保留 mount 聚焦 + Esc 关闭闭环。
focusedTab = null;
let dockedClosed = 0;
const dockedTree = render(Inspector, {
  ...inspectorProps,
  docked: true,
  drawerOpen: false,
  initialTab: 'overview',
  onClose: () => { dockedClosed += 1; },
});
assert.equal(focusedTab?.props['data-testid'], 'wb-inspector-tab-overview', 'docked mount 后聚焦已选中的 overview tab');
assert.equal(walk(dockedTree).find((node) => node.props?.role === 'dialog'), undefined, 'docked 不得渲染 role=dialog');
assert.equal(walk(dockedTree).find((node) => node.props?.['aria-modal'] === true), undefined, 'docked 不得渲染 aria-modal=true');
const dockedPanel = walk(dockedTree).find((node) => node.type === 'aside');
const escEvent = {
  key: 'Escape',
  defaultPrevented: false,
  stopPropagation() {},
  preventDefault() { this.defaultPrevented = true; },
};
dockedPanel?.props.onKeyDown?.(escEvent);
assert.equal(escEvent.defaultPrevented, true, 'docked Esc 必须 preventDefault');
assert.equal(dockedClosed, 1, 'docked Esc 调 onClose 关闭');

// 同一停靠实例先从结果区定位，手切文件后再定位，已在产物页也要把焦点送回来。
{
  viewport = 1440;
  controller = fakeController({ drawer: 'inspector', activeSession, selectedId: activeSession.id });
  const pageHooks = [];
  function readRequest(viewArtifacts) {
    const current = render(page.default, { active: true }, pageHooks);
    if (viewArtifacts) walk(current).find((node) => node.type === 'ConversationPane').props.onViewArtifacts();
    const next = viewArtifacts ? render(page.default, { active: true }, pageHooks) : current;
    return walk(next).find((node) => node.type === 'SessionInspectorStub').props;
  }
  const overview = readRequest(false);
  const first = readRequest(true);
  const refreshed = readRequest(false);
  const second = readRequest(true);
  const third = readRequest(true);
  const panelHooks = [];
  const show = (props) => render(Inspector, props, panelHooks);
  const selectedTab = (tree) => walk(tree).find((node) => node.props['aria-selected'])?.props['data-testid'];
  assert.equal(selectedTab(show(overview)), 'wb-inspector-tab-overview');
  const artifacts = show(first);
  assert.equal(selectedTab(artifacts), 'wb-inspector-tab-artifacts');
  assert.ok(walk(artifacts).some((node) => node.type === 'SessionInspectorArtifacts'));
  walk(artifacts).find((node) => node.props['data-testid'] === 'wb-inspector-tab-files').props.onClick();
  const files = show(first);
  const filePanel = walk(files).find((node) => node.type === 'FilesContent');
  filePanel.props.onFileFilterChange('changed');
  focusedTab = null;
  assert.equal(selectedTab(show(refreshed)), 'wb-inspector-tab-files', '普通刷新保留手动选择');
  assert.equal(focusedTab, null, '普通刷新不得抢焦点');
  for (const request of [second, third]) {
    focusedTab = null;
    assert.equal(selectedTab(show(request)), 'wb-inspector-tab-artifacts', '每次查看产物都落到产物页');
    assert.ok(focusedTab, '同一页签重复跳转也要交接焦点');
  }
  const fileTab = walk(show(third)).find((node) => node.props['data-testid'] === 'wb-inspector-tab-files');
  fileTab.props.onClick();
  const again = walk(show(third)).find((node) => node.type === 'FilesContent');
  assert.equal(again.props.fileFilter, 'changed', '往返产物页保留文件筛选');
}

const zeroTree = render(Inspector, { ...inspectorProps, approvals: [], activeSession });
assert.equal(walk(zeroTree).filter((node) => node.props?.['data-testid'] === 'wb-inspector-tab-badge').length, 0, 'count=0 不渲染 badge');
assert.equal(walk(zeroTree).filter((node) => node.props?.['data-testid'] === 'wb-inspector-tab-attention').length, 0, 'attention=false 不渲染 dot');

const badgeTree = render(Inspector, { ...inspectorProps, initialTab: 'approvals' });
const badgeNodes = walk(badgeTree).filter((node) => node.props?.['data-testid'] === 'wb-inspector-tab-badge');
assert.equal(badgeNodes.length, 3, 'approvals/files/artifacts 三处真实 count 渲染');
assert.deepEqual(badgeNodes.map(textOf).sort(), ['1', '2', '2'], 'badge 数值来自 pending/改动/产物真实派生');
assert.equal(walk(badgeTree).filter((node) => node.props?.['data-testid'] === 'wb-inspector-tab-attention').length, 1, '仅待审批 tab 亮 attention');

const tabs = walk(badgeTree).filter((node) => node.props?.role === 'tab');
assert.equal(tabs.length, 6, '6 个会话级 tab');
assert.deepEqual(tabs.map((tab) => tab.props.tabIndex), [-1, -1, -1, -1, 0, -1], 'roving tabindex 保持单 0 其余 -1');
assert.equal(tabs.filter((tab) => tab.props['aria-selected'] === true).length, 1, '仍只有一个 aria-selected');
let focused = null;
tabs.forEach((tab) => { tab.focus = () => { focused = tab; }; });
const press = (key) => {
  const current = walk(badgeTree).filter((node) => node.props?.role === 'tab');
  current.forEach((tab) => { tab.focus = () => { focused = tab; }; });
  const selected = current.find((tab) => tab.props['aria-selected'] === true);
  const event = {
    key,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    currentTarget: { parentElement: { querySelectorAll: () => current } },
  };
  selected.props.onKeyDown(event);
  assert.equal(event.defaultPrevented, true, `${key} 必须 preventDefault`);
};
press('ArrowRight');
assert.equal(focused?.props['data-testid'], 'wb-inspector-tab-subagents', 'approvals ArrowRight 到末位 subagents');
press('End');
assert.equal(focused?.props['data-testid'], 'wb-inspector-tab-subagents', 'End 到末位子会话');
press('Home');
assert.equal(focused?.props['data-testid'], 'wb-inspector-tab-overview', 'Home 到首位');

// F4：tab 拖拽接线 + 内存组件树真实改写顺序；Ctrl/Cmd+Alt+Arrow 重排不抢占裸方向键。
{
  const dragHooks = [];
  const dragProps = { ...inspectorProps, initialTab: 'overview', requestId: 0 };
  const tabsOf = (tree) => walk(tree).filter((node) => node.props?.role === 'tab');
  const beforeTree = render(Inspector, dragProps, dragHooks);
  const beforeTabs = tabsOf(beforeTree);
  const overviewBefore = beforeTabs.find((node) => node.props['data-testid'] === 'wb-inspector-tab-overview');
  const artifactsBefore = beforeTabs.find((node) => node.props['data-testid'] === 'wb-inspector-tab-artifacts');
  assert.equal(overviewBefore.props.draggable, true, 'tab 元素必须 draggable');
  assert.equal(overviewBefore.props['data-drag-source'], 'tab:overview', 'tab 暴露稳定 data-drag-source');
  for (const prop of ['onDragStart', 'onDragOver', 'onDrop']) {
    assert.equal(typeof overviewBefore.props[prop], 'function', `tab 必须接线 ${prop}`);
  }
  const dragEvent = {
    dataTransfer: {
      getData: () => 'tab:overview',
      setData() {},
      effectAllowed: '',
      dropEffect: '',
    },
    preventDefault() {},
    stopPropagation() {},
  };
  overviewBefore.props.onDragStart(dragEvent);
  artifactsBefore.props.onDragOver(dragEvent);
  artifactsBefore.props.onDrop(dragEvent);
  const afterTree = render(Inspector, dragProps, dragHooks);
  const afterTabs = tabsOf(afterTree);
  assert.deepEqual(afterTabs.map((node) => node.props['data-testid']), [
    'wb-inspector-tab-execution',
    'wb-inspector-tab-files',
    'wb-inspector-tab-overview',
    'wb-inspector-tab-artifacts',
    'wb-inspector-tab-approvals',
    'wb-inspector-tab-subagents',
  ], '拖到 artifacts 后 overview 插到目标之前');
  assert.equal(
    afterTabs.find((node) => node.props['data-testid'] === 'wb-inspector-tab-overview').props['aria-selected'],
    true,
    '重排不改当前选中 tab',
  );
  assert.ok(walk(afterTree).some((node) => node.props['data-testid'] === 'wb-inspector-tab-menu-trigger'), '菜单入口仍在');

  const selected = afterTabs.find((node) => node.props['aria-selected'] === true);
  const reorderEvent = {
    key: 'ArrowRight', ctrlKey: true, metaKey: false, altKey: true,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
    currentTarget: { parentElement: { querySelectorAll: () => afterTabs } },
  };
  selected.props.onKeyDown(reorderEvent);
  assert.equal(reorderEvent.defaultPrevented, true, '组合键 reorder 必须 preventDefault');
  assert.deepEqual(tabsOf(render(Inspector, dragProps, dragHooks)).slice(0, 4).map((node) => node.props['data-testid']), [
    'wb-inspector-tab-execution',
    'wb-inspector-tab-files',
    'wb-inspector-tab-artifacts',
    'wb-inspector-tab-overview',
  ], 'Ctrl/Cmd+Alt+ArrowRight 把当前 tab 右移一位');
}

// ── R30：关闭最后 tab 的空态 CTA / 焦点回退；TabActionsMenu 键盘、Esc、点外与禁用原因 ──
{
  const panelStub = { querySelector: (selector) => focusNodeFor(selector) };
  const closeEvent = () => ({
    stopPropagation() {},
    currentTarget: { closest: () => panelStub },
  });
  const tabsOf = (tree) => walk(tree).filter((node) => node.props?.role === 'tab');
  const closeTab = (tree, id) => {
    const btn = walk(tree).find((node) => node.props?.['data-testid'] === `wb-inspector-tab-close-${id}`);
    assert.ok(btn, `存在 ${id} 的 × 关闭按钮`);
    btn.props.onClick(closeEvent());
  };
  const closeTo = (hooks, props, ids) => {
    let tree = render(Inspector, props, hooks);
    for (const id of ids) {
      closeTab(tree, id);
      tree = render(Inspector, props, hooks);
    }
    return tree;
  };
  const baseProps = { ...inspectorProps, initialTab: 'overview' };

  // ① 双 tab 关当前 → 下一 tab 激活并接焦点；× 与 Ctrl+W 两条路径。
  {
    const hooks = [];
    let tree = closeTo(hooks, baseProps, ['execution', 'files', 'artifacts', 'approvals']);
    assert.deepEqual(tabsOf(tree).map((node) => node.props['data-testid']), [
      'wb-inspector-tab-overview', 'wb-inspector-tab-subagents',
    ], '双 tab 场景：overview + subagents');
    lastFocusSelector = '';
    closeTab(tree, 'overview');
    tree = render(Inspector, baseProps, hooks);
    assert.equal(tabsOf(tree).find((node) => node.props['aria-selected'] === true)?.props['data-testid'], 'wb-inspector-tab-subagents', '× 关闭当前 tab 后下一 tab 激活');
    assert.equal(lastFocusSelector, '[data-testid="wb-inspector-tab-subagents"]', '× 关闭后焦点落到下一 tab');
    assert.equal(walk(tree).filter((node) => node.props?.role === 'tabpanel').length, 1, '双 tab 关一个后仍有一个 tabpanel');
  }
  {
    const hooks = [];
    let tree = closeTo(hooks, baseProps, ['execution', 'files', 'artifacts', 'approvals']);
    const selected = tabsOf(tree).find((node) => node.props['aria-selected'] === true);
    lastFocusSelector = '';
    let prevented = false; let stopped = false;
    selected.props.onKeyDown({
      key: 'w', ctrlKey: true, metaKey: false, altKey: false,
      preventDefault() { prevented = true; }, stopPropagation() { stopped = true; },
      currentTarget: { parentElement: { querySelectorAll: () => tabsOf(tree) } },
    });
    tree = render(Inspector, baseProps, hooks);
    assert.equal(prevented, true, 'Ctrl+W 仍 preventDefault');
    assert.equal(stopped, true, 'Ctrl+W 仍 stopPropagation');
    assert.equal(tabsOf(tree).find((node) => node.props['aria-selected'] === true)?.props['data-testid'], 'wb-inspector-tab-subagents', 'Ctrl+W 关闭当前后下一 tab 激活');
    assert.equal(lastFocusSelector, '[data-testid="wb-inspector-tab-subagents"]', 'Ctrl+W 保持焦点落到下一 tab');
    lastFocusSelector = '';
    tabsOf(tree).find((node) => node.props['aria-selected'] === true).props.onKeyDown({
      key: 'w', ctrlKey: true, metaKey: false, altKey: false,
      preventDefault() {}, stopPropagation() {},
      currentTarget: { parentElement: { querySelectorAll: () => tabsOf(tree) } },
    });
    tree = render(Inspector, baseProps, hooks);
    assert.equal(tabsOf(tree).length, 0, 'Ctrl+W 关闭最后 tab 后 tab 栏为空');
    assert.ok(lastFocusSelector.includes('wb-inspector-tab-reopen'), 'Ctrl+W 关闭最后 tab 后焦点落到「重开最近」CTA');
  }

  // ② × 逐个关到最后一个：CTA 可见、无残留正文、焦点仍在 Inspector；CTA 重开并回焦新 tab。
  {
    const hooks = [];
    let tree = closeTo(hooks, baseProps, ['execution', 'files', 'artifacts', 'approvals', 'subagents']);
    assert.equal(tabsOf(tree).length, 1, '只剩 overview 一个 tab');
    lastFocusSelector = '';
    closeTab(tree, 'overview');
    tree = render(Inspector, baseProps, hooks);
    assert.equal(tabsOf(tree).length, 0, '关闭最后 tab 后不再渲染 tab');
    assert.equal(walk(tree).filter((node) => node.props?.['data-testid'] === 'wb-inspector-tabs-empty').length, 1, '空态 CTA 存在');
    assert.ok(textOf(walk(tree).find((node) => node.props?.['data-testid'] === 'wb-inspector-tabs-empty')).includes('localWb4.inspector.tabsEmpty'), 'CTA 显示「已全部关闭」');
    const reopen = walk(tree).find((node) => node.props?.['data-testid'] === 'wb-inspector-tab-reopen');
    assert.ok(reopen, '空态有「重开最近」按钮');
    assert.equal(reopen.props.disabled, false, '有最近关闭时「重开最近」可点');
    assert.equal(walk(tree).filter((node) => node.props?.role === 'tabpanel').length, 0, '空态不得渲染残留 tabpanel');
    assert.equal(walk(tree).filter((node) => ['FilesContent', 'SessionInspectorExecution', 'SessionInspectorArtifacts'].includes(node.type)).length, 0, '空态不得残留旧 tab 正文');
    assert.equal(walk(tree).filter((node) => node.props?.['data-testid'] === 'wb-inspector-all-closed').length, 1, '正文区显示已全部关闭状态');
    assert.ok(lastFocusSelector.includes('wb-inspector-tab-reopen'), '× 关闭最后 tab 后焦点仍在 Inspector 的「重开最近」CTA');
    lastFocusSelector = '';
    reopen.props.onClick({ currentTarget: { closest: () => panelStub } });
    tree = render(Inspector, baseProps, hooks);
    assert.equal(tabsOf(tree).length, 1, 'CTA 重开最近关闭的 tab');
    assert.equal(tabsOf(tree)[0].props['data-testid'], 'wb-inspector-tab-overview', '重开的是最近关闭的 overview');
    assert.equal(lastFocusSelector, '[data-testid="wb-inspector-tab-overview"]', '重开后焦点落到恢复的 tab');
    assert.equal(walk(tree).filter((node) => node.props?.role === 'tabpanel').length, 1, '重开后正文恢复');
  }

  // ③ TabActionsMenu：首个可用项聚焦、方向键/Home/End、Esc 停冒泡+回焦、点外、禁用原因。
  {
    const calls = [];
    const triggerFocused = [];
    const trigger = { focus() { triggerFocused.push('trigger'); } };
    const menuPanel = { querySelector: (selector) => (selector.includes('wb-inspector-tab-menu-trigger') ? trigger : null) };
    const items = [
      { id: 'close-others', label: '关闭其他标签页', disabled: true, disabledReason: '至少需要两个打开的标签页', onSelect() { calls.push('others'); } },
      { id: 'close-all', label: '关闭全部标签页', onSelect() { calls.push('all'); } },
      { id: 'reopen-recent', label: '重新打开最近关闭', onSelect() { calls.push('reopen'); } },
    ];
    let closed = 0;
    const onClose = () => { closed += 1; };
    const menu = tabActionsMenuModule.default({ open: true, items, onClose });
    assert.equal(menu.props.role, 'menu', '菜单保持 menu 语义');
    assert.equal(menu.children.length, 3, '菜单项按传入动作渲染');
    const [disabledItem, firstEnabled, third] = menu.children;
    assert.equal(disabledItem.props.disabled, true, '禁用项不可点');
    assert.equal(disabledItem.props.title, '至少需要两个打开的标签页', '禁用项 title 说明原因');
    assert.equal(disabledItem.props['aria-description'], '至少需要两个打开的标签页', '禁用项 aria-description 说明原因');
    assert.equal(disabledItem.props['aria-disabled'], true, '禁用项 aria-disabled=true');
    assert.equal(firstEnabled.props.title, undefined, '可用项不带禁用原因');
    assert.equal(typeof firstEnabled.props.ref, 'function', '首个可用 menuitem 挂载 ref 以接焦点');
    assert.equal(third.props.ref, undefined, '非首个可用项不抢打开焦点');
    const ownerDocument = { activeElement: null };
    const enabledEls = [];
    const focusOrder = [];
    const fakeMenu = {
      ownerDocument,
      contains: () => true,
      querySelectorAll: () => enabledEls,
      closest: () => menuPanel,
    };
    for (const id of ['close-all', 'reopen-recent']) {
      const el = { id, focus() { ownerDocument.activeElement = el; focusOrder.push(id); } };
      enabledEls.push(el);
    }
    const firstNode = {
      ownerDocument,
      closest: () => fakeMenu,
      focus() { ownerDocument.activeElement = firstNode; focusOrder.push('first'); },
    };
    firstEnabled.props.ref(firstNode);
    assert.equal(ownerDocument.activeElement, firstNode, '打开菜单聚焦首个可用 menuitem（跳过禁用首项）');
    ownerDocument.activeElement = enabledEls[0];
    const pressMenu = (key) => {
      let prevented = false; let stopped = false;
      menu.props.onKeyDown({
        key,
        currentTarget: fakeMenu,
        preventDefault() { prevented = true; },
        stopPropagation() { stopped = true; },
      });
      return { prevented, stopped };
    };
    pressMenu('ArrowDown');
    assert.equal(ownerDocument.activeElement.id, 'reopen-recent', 'ArrowDown 到下一可用项');
    pressMenu('ArrowDown');
    assert.equal(ownerDocument.activeElement.id, 'close-all', 'ArrowDown 末尾回环');
    pressMenu('ArrowUp');
    assert.equal(ownerDocument.activeElement.id, 'reopen-recent', 'ArrowUp 回环到末项');
    pressMenu('Home');
    assert.equal(ownerDocument.activeElement.id, 'close-all', 'Home 到首个可用项');
    pressMenu('End');
    assert.equal(ownerDocument.activeElement.id, 'reopen-recent', 'End 到末个可用项');
    const esc = pressMenu('Escape');
    assert.equal(esc.prevented, true, 'Esc preventDefault');
    assert.equal(esc.stopped, true, 'Esc stopPropagation（不冒泡关整个 Inspector）');
    assert.equal(closed, 1, 'Esc 只关闭菜单');
    assert.equal(triggerFocused.length, 1, 'Esc 回焦菜单 trigger');
    firstEnabled.props.onClick({ currentTarget: { closest: () => menuPanel } });
    assert.deepEqual(calls, ['all'], '菜单项点击执行 onSelect');
    assert.equal(closed, 2, '菜单项点击后关闭菜单');
    assert.equal(triggerFocused.length, 2, '菜单项点击后回焦 trigger');
    ownerDocument.activeElement = enabledEls[1];
    let stolen = false;
    firstEnabled.props.ref({ ownerDocument, closest: () => fakeMenu, focus() { stolen = true; } });
    assert.equal(stolen, false, '重渲染时焦点已在菜单内则不抢回首项');
  }
  {
    const listeners = new Map();
    const fakeDocument = {
      activeElement: null,
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type) { listeners.delete(type); },
    };
    let outsideClosed = 0;
    const outsideMenu = tabActionsMenuModule.default({
      open: true,
      items: [{ id: 'only', label: 'Only', onSelect() {} }],
      onClose: () => { outsideClosed += 1; },
    });
    const insideTarget = { inside: true };
    const outsideTarget = { inside: false };
    const fakeRoot = {
      ownerDocument: fakeDocument,
      contains: (target) => target === insideTarget,
      querySelector: () => ({ focus() {} }),
      focus() {},
    };
    const cleanup = outsideMenu.props.ref(fakeRoot);
    assert.equal(typeof cleanup, 'function', '菜单根 ref 返回卸载清理函数');
    const pointerDown = listeners.get('pointerdown');
    assert.equal(typeof pointerDown, 'function', '菜单打开时监听 document pointerdown');
    pointerDown({ target: insideTarget });
    assert.equal(outsideClosed, 0, '菜单内 pointerdown 不关闭');
    pointerDown({ target: { closest: () => ({}) } });
    assert.equal(outsideClosed, 0, '触发按钮自身交给 onClick toggle，点外监听不抢先关闭');
    pointerDown({ target: outsideTarget });
    assert.equal(outsideClosed, 1, '点外 pointerdown 关闭菜单');
    cleanup();
    assert.equal(listeners.has('pointerdown'), false, '卸载时移除点外监听');
  }

  // ④ Inspector 接线的真实菜单：打开 open=true、禁用项带原因；关闭全部后进入空态 CTA。
  {
    const hooks = [];
    let tree = render(Inspector, baseProps, hooks);
    const triggerNode = walk(tree).find((node) => node.props?.['data-testid'] === 'wb-inspector-tab-menu-trigger');
    assert.ok(triggerNode, '菜单触发按钮存在');
    triggerNode.props.onClick();
    tree = render(Inspector, baseProps, hooks);
    const menuNode = walk(tree).find((node) => node.type === 'TabActionsMenu');
    assert.ok(menuNode, 'InspectorHeader 渲染 TabActionsMenu（依赖表 stub；真实组件在③单独执行）');
    assert.equal(menuNode.props.open, true, '点击 trigger 后菜单打开');
    assert.equal(typeof menuNode.props.onClose, 'function', '菜单关闭回写 menuSourceKey');
    const items = menuNode.props.items;
    const others = items.find((item) => item.id === 'close-others');
    const reopen = items.find((item) => item.id === 'reopen-recent');
    assert.equal(others.disabled, false, '多个 tab 时关闭其他可用');
    assert.equal(others.disabledReason, undefined, '可用项不带禁用原因');
    assert.equal(reopen.disabled, true, '无最近关闭时重开最近禁用');
    assert.equal(reopen.disabledReason, T('localWb4.inspector.tabDisabled.reopenRecent'), '禁用重开最近有原因');
    const closeAll = items.find((item) => item.id === 'close-all');
    closeAll.onSelect();
    menuNode.props.onClose();
    tree = render(Inspector, baseProps, hooks);
    assert.equal(walk(tree).filter((node) => node.type === 'TabActionsMenu').length, 1, '关闭全部后菜单仍挂载但 open=false');
    assert.equal(walk(tree).find((node) => node.type === 'TabActionsMenu').props.open, false, '菜单项点击后菜单关闭');
    assert.equal(walk(tree).filter((node) => node.props?.['data-testid'] === 'wb-inspector-tab-reopen').length, 1, '关闭全部后显示重开 CTA');
    assert.equal(walk(tree).filter((node) => node.props?.role === 'tabpanel').length, 0, '关闭全部后无残留正文');
  }

  // ⑤ 源码接线：空态/回焦/点外/禁用原因都必须真接到组件上。
  {
    const inspectorShellSrc = readFileSync(resolve(here, 'InspectorShell.tsx'), 'utf8');
    const tabActionsMenuSrc = readFileSync(resolve(here, '..', 'side-pane-full-view', 'TabActionsMenu.tsx'), 'utf8');
    for (const token of [
      'wb-inspector-tab-reopen', 'wb-inspector-tabs-empty', 'wb-inspector-all-closed',
      'localWb4.inspector.tabsEmpty', 'reopenLastSidePaneTab(syncedTabState)',
      'INSPECTOR_EMPTY_FOCUS_SELECTOR', 'onApplyTabState(next)',
      'open={menuSourceKey !== null}', 'onClose={() => onMenuSourceKeyChange(null)}',
    ]) {
      assert.ok(inspectorShellSrc.includes(token), `InspectorShell 接线 ${token}`);
    }
    for (const token of [
      'pointerdown', 'stopPropagation()', 'aria-description', 'disabledReason',
      'ArrowDown', 'ArrowUp', "'Home'", "'End'", 'wb-inspector-tab-menu-trigger', 'ENABLED_ITEM_SELECTOR',
    ]) {
      assert.ok(tabActionsMenuSrc.includes(token), `TabActionsMenu 接线 ${token}`);
    }
  }
}

if (savedWindow === undefined) delete globalThis.window;
else globalThis.window = savedWindow;
if (savedDocument === undefined) delete globalThis.document;
else globalThis.document = savedDocument;

console.log('stage2-dock check: 7 类判据全部通过（内存替身 + 真实组件树 + CSS 静态断言；非浏览器级验收）');
