/**
 * 工作区顶栏上下文自检：渲染 WorkbenchHeader 真组件并校验源码锚点。
 *
 * 覆盖：wb-header-workspace / wb-header-branch 的 testid / aria-label / title /
 * 文本 / token class，以及 LocalWorkbench 的取数接线（state + useEffect + headerSession 字段）。
 * 验收边界：单测/内存替身（AGENTS.md §4.4 级别 2）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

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
    throw new Error(`header-context selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// ── ① WorkbenchHeader 源码锚点 ────────────────────────────────────────────
const headerSrc = readFileSync(resolve(here, 'components', 'WorkbenchHeader.tsx'), 'utf8');
check('WorkbenchHeader 源码含上下文锚点与分支图标', () => {
  assert.ok(headerSrc.includes('wb-header-workspace'), '缺 wb-header-workspace');
  assert.ok(headerSrc.includes('wb-header-branch'), '缺 wb-header-branch');
  assert.ok(headerSrc.includes('GitBranch'), '缺 GitBranch 图标 import');
  assert.ok(headerSrc.includes("localWb4.header.workspaceContext.aria"), '缺 workspace aria key');
  assert.ok(headerSrc.includes("localWb4.header.branch.aria"), '缺 branch aria key');
  assert.match(headerSrc, /wb-session-title[^"\n]*min-w-0[^"\n]*truncate/);
});

// ── ③ WorkbenchHeader 真组件渲染（最小 React 替身）────────────────────────
function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false && child !== true),
  };
}
const react = { __esModule: true, createElement, Fragment: Symbol.for('header-context.Fragment') };
react.default = react;

const lt = (key, ...args) => (args.length ? `${key}(${args.join('|')})` : key);
const Header = loadTsModule(resolve(here, 'components', 'WorkbenchHeader.tsx'), {
  react,
  '../../ui': createUiStub(createElement),
  '../../components/shell/ShellChromeContext': { useShellChrome: () => null, ShellWindowButtons: () => null },
  'lucide-react': createLucideStub(createElement),
  '../texts': { lt },
  './header-help-menu': { __esModule: true, WorkbenchHeaderHelpMenuButton: () => null },
}).default;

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
  if (typeof node === 'object') return textOf(node.children);
  return '';
}
const byTestId = (tree, id) => walk(tree).filter((node) => node.props?.['data-testid'] === id);
const classOf = (node) => String(node?.props?.className || '');

const baseProps = {
  connectionText: '在线', connectionTone: 'ok', connectionOpen: false, hasSession: true, busy: false,
  drawer: 'none', railId: 'rail', connectionId: 'conn', pendingApprovals: 0,
  onOpenPendingApprovals() {}, onToggleConnection() {}, onNewSession() {}, onOpenConfig() {}, onToggleRail() {},
};
const session = {
  title: '一个非常非常长的任务标题用来确认标题可以收缩而不把右侧上下文挤掉',
  status: 'running', statusText: '运行中', stateText: null, relaunchable: false,
  workspaceName: 'AutoCodeFlow', branch: 'feature/workspace-header-context',
};

check('有 workspaceName/branch：渲染上下文条（testid/aria/title/文本/token）', () => {
  const tree = Header({ ...baseProps, session });
  const ws = byTestId(tree, 'wb-header-workspace');
  const br = byTestId(tree, 'wb-header-branch');
  assert.equal(ws.length, 1, '缺 wb-header-workspace');
  assert.equal(br.length, 1, '缺 wb-header-branch');
  assert.equal(ws[0].props['aria-label'], 'localWb4.header.workspaceContext.aria');
  assert.equal(ws[0].props.title, 'AutoCodeFlow');
  assert.ok(textOf(ws[0]).includes('AutoCodeFlow'), 'workspace 名要可见');
  assert.ok(classOf(ws[0]).includes('text-ui-xs') && classOf(ws[0]).includes('text-fg-subtle'));
  assert.ok(walk(ws[0]).some((n) => classOf(n).includes('truncate')), 'workspace 名要 truncate');
  assert.equal(br[0].props['aria-label'], 'localWb4.header.branch.aria');
  assert.equal(br[0].props.title, 'feature/workspace-header-context');
  assert.ok(textOf(br[0]).includes('feature/workspace-header-context'), 'branch 名要可见');
  assert.ok(classOf(br[0]).includes('text-ui-xs'));
  assert.ok(classOf(br[0]).includes('border-border-subtle'));
  assert.ok(classOf(br[0]).includes('bg-subtle/60'));
  assert.ok(walk(br[0]).some((n) => n.type === 'GitBranch'), '缺 GitBranch 图标');
  // 同一 wb-session-head 内：标题 → workspace → branch 顺序。
  const head = byTestId(tree, 'wb-session-head')[0];
  const kids = walk(head).map((n) => n.props?.['data-testid']).filter(Boolean);
  assert.ok(kids.includes('wb-header-workspace') && kids.includes('wb-header-branch'));
  assert.ok(classOf(head).includes('min-w-0'));
  assert.ok(walk(head).some((n) => classOf(n).includes('wb-session-title') && classOf(n).includes('min-w-0') && classOf(n).includes('truncate')), 'title 需 min-w-0 truncate 可缩');
});

check('无 workspaceName / branch：不渲染（旧调用方零影响）', () => {
  const oldSession = { title: '旧会话', status: 'running', statusText: '运行中', stateText: null, relaunchable: false };
  const tree = Header({ ...baseProps, session: oldSession });
  assert.equal(byTestId(tree, 'wb-header-workspace').length, 0, 'workspaceName 缺省不渲染');
  assert.equal(byTestId(tree, 'wb-header-branch').length, 0, 'branch 缺省不渲染');
  for (const empty of ['', '   ', null, undefined]) {
    const t = Header({ ...baseProps, session: { ...oldSession, workspaceName: empty, branch: empty } });
    assert.equal(byTestId(t, 'wb-header-workspace').length, 0, `workspaceName=${JSON.stringify(empty)} 不渲染`);
    assert.equal(byTestId(t, 'wb-header-branch').length, 0, `branch=${JSON.stringify(empty)} 不渲染`);
  }
});

// ── ④ LocalWorkbench 取数接线（源码断言）────────────────────────────────
const pageSrc = readFileSync(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), 'utf8');
check('LocalWorkbench：state + useEffect(仅 id/workspaceRoot) + headerSession 字段', () => {
  assert.ok(pageSrc.includes('const [headerBranch, setHeaderBranch] = useState<string | null>(null);'));
  assert.ok(pageSrc.includes('api.getWorkspaceGitStatus(activeSession.workspaceRoot, activeSession.id)'));
  assert.ok(pageSrc.includes('[c.activeSession?.id, c.activeSession?.workspaceRoot]'));
  assert.ok(pageSrc.includes('workspaceName: workspaceNameOf(c.activeSession.workspaceRoot)'));
  assert.ok(pageSrc.includes('branch: headerBranch'));
  assert.ok(pageSrc.includes('function workspaceNameOf('));
  assert.ok(pageSrc.includes('status?.isGitRepo ? (status.branch || null) : null'));
});

// ── ⑤ 分支刷新：Git 写操作成功（onWritten）冒泡到 LocalWorkbench → 顶栏 branch 更新 ──
// 真执行 LocalWorkbench + LocalWorkbenchRender（带能跑 effects 的最小 React 替身），
// 通过 SessionInspector 收到的 onGitWritten 模拟 onWritten 冒泡。
{
  const slots = [];
  let cursor = 0;
  let pendingEffects = [];
  const effectDeps = [];
  const effectCleanups = [];
  let stateChanges = 0;
  const reactRuntime = {
    __esModule: true,
    createElement,
    Fragment: Symbol.for('header-context.Fragment'),
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], (next) => {
        const prev = slots[i];
        const value = typeof next === 'function' ? next(prev) : next;
        if (!Object.is(prev, value)) { slots[i] = value; stateChanges += 1; }
      }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useMemo(fn) { cursor += 1; return fn(); },
    useCallback(fn) { cursor += 1; return fn; },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = effectDeps[i];
      const changed = !prev || !Array.isArray(deps)
        || deps.length !== prev.length || deps.some((value, j) => !Object.is(value, prev[j]));
      if (changed) { effectDeps[i] = deps; pendingEffects.push({ i, fn }); }
    },
  };
  reactRuntime.default = reactRuntime;
  function flushEffects() {
    const list = pendingEffects.splice(0);
    for (const { i, fn } of list) {
      if (typeof effectCleanups[i] === 'function') effectCleanups[i]();
      const cleanup = fn();
      effectCleanups[i] = typeof cleanup === 'function' ? cleanup : null;
    }
  }
  function resetRuntime() {
    for (const cleanup of effectCleanups) if (typeof cleanup === 'function') cleanup();
    effectCleanups.length = 0; effectDeps.length = 0; slots.length = 0;
    pendingEffects = []; cursor = 0; stateChanges = 0;
  }

  function SessionRail() { return null; }
  function WorkbenchHeader() { return null; }
  function SessionInspector() { return null; }
  function WorkbenchConversation() { return null; }
  function WorkbenchLanding() { return null; }
  function FullViewSurface() { return null; }
  function ConfigInvalidBanner() { return null; }
  function ConnectionPopover() { return null; }
  function BottomTerminalPane() { return null; }
  function TerminalSessionPane() { return null; }
  function ResizableHandle() { return null; }
  function SessionStub() { return null; }

  const uiStub = createUiStub(createElement);
  const sharedStub = {
    setWorkbenchPortal() {}, t: (key) => key, useDialogFocus: () => ({ onKeyDown() {} }),
  };
  const workbenchEmpty = loadTsModule(resolve(here, 'workbench-empty.ts'));
  const widthModule = loadTsModule(resolve(here, 'conversation', 'width-auto-collapse.ts'));
  const shellStub = {
    lastTab: 'files', onInspectorTabChange() {}, onDecide() {}, onRelaunch() {},
    loading: false, firstRun: false, mainLoadErrorKey: null,
    railCollapsed: false, connectionOpen: false,
    centerRef: { current: null }, connectionPopoverRef: { current: null },
    selectSessionAndMark() {}, statusFilter: 'all', setStatusFilter() {},
    clearSearchAndFilter() {}, toggleTerminal() {}, closeTerminal() {},
    panes: {
      inspectorWidth: 320, terminalHeight: 200,
      onResizeInspector() {}, onResetInspector() {}, onResizeRail() {}, onResetRail() {},
      onResizeTerminal() {}, onResetTerminal() {},
    },
    sidebarWidth: 260, fullViewEnabled: true,
    fullView: { active: false, toggle() {}, enter() {}, exit() {} },
    fullViewSurface: 'conversation', setFullViewSurface() {},
    effectiveDrawer: 'inspector', dock: { overlay: false, docked: true },
    inspectorDrawer: 'inspector', drawerOpen: false,
    railPanel: { offscreen: false, inert: false, ariaHidden: false },
    railInline: true, inspectorInline: true, gridStyle: {},
    closeDrawer() {}, focusApprovals() {}, startNewSession() {},
    toggleConnection() {}, closeConnection() {}, connectionFocus: { onKeyDown() {} },
    connectionText: '本地执行', connectionTone: 'local',
    filteredOutMain: false, showNewSession: true, railDrawer: false, narrow900: false,
    terminalOpen: false, toggleInspectorManually() {}, openInspectorManually() {},
    pendingApprovalEntry: {}, inspectorRequest: { initialTab: 'files', requestId: 1 }, usageTotal: null,
  };
  const shellModule = {
    INSPECTOR_WIDTH_MAX: 1200, INSPECTOR_WIDTH_MIN: 280,
    WORKBENCH_DOCK_QUERY: '(min-width: 1100px)', WORKBENCH_NARROW_QUERY: '(max-width: 900px)',
    WORKBENCH_SHEET_QUERY: '(max-width: 560px)', pendingApprovalSummary: () => null,
    useWorkbenchShell: () => shellStub,
  };

  const activeSession = {
    id: 'sess-branch', workspaceRoot: '/workspace/demo', title: '分支刷新', goal: '分支刷新',
    status: 'running', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    steps: [], approvals: [],
  };
  const baseController = {
    bootstrapLoading: false, firstRun: false, drawer: 'none', busy: false,
    sessions: [activeSession], visibleSessions: [activeSession], selectedId: 'sess-branch',
    activeSession, query: '', statusFilter: 'all', steps: [], approvals: [],
    selectedProvider: null, relayReady: false, workspaceFiles: [], selectedPaths: [],
    filesError: null, filesLoading: false, filePreview: null, previewError: null,
    showHidden: false, bridgeOk: true, models: [], model: '',
  };
  const controller = new Proxy(baseController, {
    get: (target, prop) => (typeof prop === 'symbol' ? undefined : (prop in target ? target[prop] : () => {})),
  });

  let currentStatus = { isGitRepo: true, branch: 'main', dirtyCount: 0, entries: [] };
  const statusCalls = [];
  const apiStub = {
    getWorkspaceGitStatus: (workspaceRoot, sessionId) => {
      statusCalls.push([workspaceRoot, sessionId]);
      return Promise.resolve(currentStatus);
    },
  };

  const renderModule = loadTsModule(resolve(here, '..', 'pages', 'LocalWorkbenchRender.tsx'), {
    react: reactRuntime,
    '../ui': uiStub,
    '@autocodeflow/workbench-ui': { __esModule: true, ResizableHandle },
    '../local-agent/components/SessionRail': { __esModule: true, default: SessionRail },
    '../local-agent/components/WorkbenchHeader': { __esModule: true, default: WorkbenchHeader },
    '../local-agent/components/SessionInspector': { __esModule: true, default: SessionInspector },
    '../local-agent/components/BottomTerminalPane': { BottomTerminalPane },
    '../local-agent/components/TerminalSessionPane': { __esModule: true, default: TerminalSessionPane },
    '../components/WorkspaceLayoutPresetBar': { __esModule: true, default: () => null, WorkspaceLayoutPresetBar: () => null },
    '../local-agent/view-model': { canRelaunch: () => false, failureCardOf: () => null },
    '../local-agent/conversation/selection-quote': { appendQuoteToDraft: (d, q) => (d ? `${d}\n\n${q}` : String(q ?? '')) },
    '../local-agent/conversation/background-works': { projectBackgroundWorks: () => ({ items: [], count: 0 }) },
    '../local-agent/conversation/subagents': { projectSubagentSessions: () => [] },
    '../local-agent/workbench-empty': workbenchEmpty,
    '../local-agent/components/ConversationStep': {
      __esModule: true, conversationTurns: () => [], employeeStateText: () => null,
    },
    '../components/needsYou': { NeedsYouPanel: () => null, decideNeedsYouViaBridge: async () => ({ ok: true }), needsYouStatusOf: () => 'waiting' },
    '../local-agent/components/shared': sharedStub,
    '../local-agent/components/useLocalWorkbenchController': { useLocalWorkbenchController: () => controller },
    '../local-agent/texts': { lt },
    './LocalWorkbenchShell': { TERMINAL_HEIGHT_MAX: 400, TERMINAL_HEIGHT_MIN: 120 },
  });
  const workbench = loadTsModule(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), {
    react: reactRuntime,
    '../local-agent/composer/use-command-catalog': { useCommandCatalog: () => [] },
    '../ui': uiStub,
    'lucide-react': createLucideStub(createElement),
    '@autocodeflow/workbench-ui': { __esModule: true, ResizableHandle },
    'react-dom': { createPortal: (node) => node },
    '../local-agent/api': apiStub,
    '../local-agent/components/shared': sharedStub,
    '../local-agent/components/WorkbenchConversation': { __esModule: true, default: WorkbenchConversation },
    '../local-agent/components/WorkbenchDock': { focusApprovalDock: () => false },
    '../local-agent/components/WorkbenchLanding': { __esModule: true, default: WorkbenchLanding },
    '../local-agent/components/SessionInspector': { __esModule: true, default: SessionInspector },
    '../local-agent/components/useLocalWorkbenchController': { useLocalWorkbenchController: () => controller },
    '../local-agent/side-pane-full-view/FullViewSurface': { __esModule: true, default: FullViewSurface },
    '../local-agent/conversation/width-auto-collapse': widthModule,
    '../local-agent/state/dock-layout': loadTsModule(resolve(here, 'state', 'dock-layout.ts')),
    '../local-agent/texts': { lt },
    './LocalWorkbenchParts': { ConfigInvalidBanner, ConnectionPopover },
    './LocalWorkbenchShell': shellModule,
    './LocalWorkbenchRender': renderModule,
  });

  const settle = () => new Promise((done) => setImmediate(done));
  function renderPage() {
    cursor = 0;
    pendingEffects = [];
    const tree = workbench.default({ active: true });
    flushEffects();
    return tree;
  }
  const headerOf = (tree) => walk(tree).find((node) => node.type === 'WorkbenchHeader')?.props;
  const inspectorOf = (tree) => walk(tree).find((node) => node.type === 'SessionInspector')?.props;

  const prevWindow = globalThis.window;
  globalThis.window = { ...(prevWindow && typeof prevWindow === 'object' ? prevWindow : {}) };
  try {
    await (async () => {
      let tree = renderPage();
      await settle();
      tree = renderPage();
      assert.equal(headerOf(tree).session.branch, 'main', '初始 Git 状态的 branch 进入顶栏胶囊');
      assert.equal(headerOf(tree).session.workspaceName, 'demo', 'workspaceName 投影不变');
      assert.equal(statusCalls.length, 1, '初始只读一次 Git 状态');
      const inspectorProps = inspectorOf(tree);
      assert.equal(typeof inspectorProps.onGitWritten, 'function', 'LocalWorkbench 把分支刷新回调传给 SessionInspector');

      // 切换分支（switchBranch）成功 → onWritten 冒泡 → 顶栏 branch 立即更新。
      currentStatus = { ...currentStatus, branch: 'feature/header-refresh' };
      const changesBefore = stateChanges;
      inspectorProps.onGitWritten();
      await settle();
      tree = renderPage();
      assert.equal(headerOf(tree).session.branch, 'feature/header-refresh', 'onWritten 后顶栏 branch 立即取到新值');
      assert.equal(statusCalls.length, 2, 'onWritten 只触发一次 getWorkspaceGitStatus');
      assert.deepEqual(statusCalls[1], ['/workspace/demo', 'sess-branch'], '刷新用当前会话的 workspaceRoot/sessionId');
      assert.equal(stateChanges, changesBefore + 1, '仅 branch 状态变化一次');
      assert.equal(headerOf(tree).session.id, 'sess-branch', '不切会话：顶栏会话 id 不变');
      assert.equal(controller.activeSession.id, 'sess-branch', '不切会话：activeSession 未被替换');
      assert.equal(controller.selectedId, 'sess-branch', '不切会话：selectedId 未被替换');

      // stage/commit 等不改 branch 的写操作：重读后 branch 同值 → 不误改、不写状态。
      const sameBefore = stateChanges;
      inspectorProps.onGitWritten();
      await settle();
      tree = renderPage();
      assert.equal(headerOf(tree).session.branch, 'feature/header-refresh', 'branch 未变的写操作不误改顶栏分支');
      assert.equal(stateChanges, sameBefore, 'branch 同值时 setHeaderBranch 返回原值（去重，不触发重渲染）');
      assert.equal(statusCalls.length, 3, '未变分支仍只发一次状态读取');

      // 写后刷新失败：保留上一次已知分支，不把胶囊误置空。
      const healthyStatus = apiStub.getWorkspaceGitStatus;
      apiStub.getWorkspaceGitStatus = () => Promise.reject(new Error('git status failed'));
      inspectorProps.onGitWritten();
      await settle();
      tree = renderPage();
      assert.equal(headerOf(tree).session.branch, 'feature/header-refresh', '写后刷新失败保留上一次已知分支');

      // 并发刷新：seq 只接受最新一次响应，过期响应被丢弃。
      let resolveFirst = null;
      let resolveSecond = null;
      let pendingCalls = 0;
      apiStub.getWorkspaceGitStatus = () => new Promise((resolvePromise) => {
        pendingCalls += 1;
        if (pendingCalls === 1) resolveFirst = resolvePromise;
        else resolveSecond = resolvePromise;
      });
      inspectorProps.onGitWritten();
      inspectorProps.onGitWritten();
      resolveSecond({ isGitRepo: true, branch: 'branch-newest', dirtyCount: 0, entries: [] });
      await settle();
      tree = renderPage();
      assert.equal(headerOf(tree).session.branch, 'branch-newest', '最新请求的 branch 生效');
      resolveFirst({ isGitRepo: true, branch: 'branch-stale', dirtyCount: 0, entries: [] });
      await settle();
      tree = renderPage();
      assert.equal(headerOf(tree).session.branch, 'branch-newest', '过期响应被 seq 丢弃');
      apiStub.getWorkspaceGitStatus = healthyStatus;
    })();
  } finally {
    resetRuntime();
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
  passed += 1;
  console.log('ok - 分支刷新：onWritten 冒泡 → 顶栏 branch 更新 / 同值去重 / 过期响应丢弃');
}

// ── ⑥ 分支刷新源码接线（防静态接线回退）────────────────────────────────────
check('LocalWorkbench 分支刷新接线：onGitWritten → refreshHeaderBranch → getWorkspaceGitStatus', () => {
  assert.ok(pageSrc.includes('const refreshHeaderBranch = useCallback'));
  assert.ok(pageSrc.includes('onGitWritten: refreshHeaderBranch'));
  assert.ok(pageSrc.includes('const loadHeaderBranch = useCallback'));
  assert.ok(pageSrc.includes('headerBranchSeqRef.current !== seq'));
  assert.ok(pageSrc.includes('setHeaderBranch((prev) => (prev === nextBranch ? prev : nextBranch))'));
  const renderSrc = readFileSync(resolve(here, '..', 'pages', 'LocalWorkbenchRender.tsx'), 'utf8');
  assert.ok(renderSrc.includes('onGitWritten?: () => void'));
  assert.ok(renderSrc.includes('onGitWritten,'));
  const inspectorSrc = readFileSync(resolve(here, 'components', 'SessionInspector.tsx'), 'utf8');
  assert.ok(inspectorSrc.includes('onGitWritten?: () => void'));
  assert.ok(inspectorSrc.includes('onGitWritten,'));
  const shellSrc = readFileSync(resolve(here, 'components', 'InspectorShell.tsx'), 'utf8');
  assert.ok(shellSrc.includes("onGitWritten?: FilesContentProps['onGitWritten']"));
  const filesSrc = readFileSync(resolve(here, 'components', 'InspectorFilesContent.tsx'), 'utf8');
  assert.ok(filesSrc.includes('onGitWritten?: () => void'));
  assert.ok(filesSrc.includes('onGitWritten?.()'));
  assert.ok(filesSrc.includes('onRefreshGit={reloadGitStatus}'));
  assert.ok(filesSrc.includes('onWritten={onRefreshGit}'));
});

console.log(`header-context selftest: ${passed} checks passed`);
