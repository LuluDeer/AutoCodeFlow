/**
 * 顶栏「更多（⋯）」菜单自检（C5 / Top4）：
 * - 真转译 WorkbenchHeader：菜单只在有 session 时渲染，四项 testid / role / 文案齐备；
 * - 真驱动按钮与菜单项：剪贴板优先 electronAPI、打开工作区传 { workspaceRoot }、选中关闭、
 *   Escape / 外部 pointerdown 关闭、复制后 aria-live 反馈；
 * - 真转译 LocalWorkbench 抓 WorkbenchHeader props，确认 headerSession.id / workspaceRoot 接线。
 * 只做源码/内存替身断言，不装 DOM，不触碰其它 selftest。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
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
  const lucideStub = createLucideStub(
    deps.react?.createElement ?? ((type, props, ...children) => ({ type, props, children })),
  );
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    if (spec === 'lucide-react') return lucideStub;
    throw new Error(`header-more-menu selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((value) => value !== null && value !== undefined && value !== false && value !== true),
  };
}
function walk(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children || []) walk(child, out);
  return out;
}
function byTestId(tree, id) {
  return walk(tree).filter((node) => node.props?.['data-testid'] === id);
}
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.children);
  return '';
}
const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');

const MORE_KEYS = [
  'localWb4.header.more.aria',
  'localWb4.header.more.copySession',
  'localWb4.header.more.copyWorkspace',
  'localWb4.header.more.reveal',
  'localWb4.header.more.settings',
  'localWb4.header.more.copied',
];

// ── ① zh/en 成对新键真解析（ltForLocale 真查 ZH/EN 两张表）───────────────
{
  const texts = loadTsModule(resolve(here, 'texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  for (const key of MORE_KEYS) {
    const zh = texts.ltForLocale('zh', key);
    const en = texts.ltForLocale('en', key);
    assert.notEqual(zh, key, `${key} 中文可解析（不得回退键名）`);
    assert.notEqual(en, key, `${key} 英文可解析（不得回退键名）`);
    assert.notEqual(zh, en, `${key} 中英文案不同（不是单侧兜底）`);
  }
  assert.equal(texts.ltForLocale('zh', 'localWb4.header.more.copySession'), '复制会话 ID');
  assert.equal(texts.ltForLocale('en', 'localWb4.header.more.reveal'), 'Show in folder');
}

// ── ② WorkbenchHeader 菜单渲染与交互 ──────────────────────────────────────
{
  let slots = [];
  let cursor = 0;
  let pendingEffects = [];
  let cleanups = [];
  const listeners = {};
  const focused = [];

  const react = {
    __esModule: true,
    createElement,
    Fragment: Symbol.for('wb-header-more.Fragment'),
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
    useEffect(effect) {
      pendingEffects.push(effect);
      return undefined;
    },
    useCallback(fn) { return fn; },
    useMemo(fn) { return fn(); },
  };
  react.default = react;

  const Header = loadTsModule(resolve(here, 'components', 'WorkbenchHeader.tsx'), {
    react,
    '../../ui': createUiStub(createElement),
    '../../components/shell/ShellChromeContext': { useShellChrome: () => null, ShellWindowButtons: () => null },
    '../texts': { lt: T },
    './header-help-menu': { __esModule: true, WorkbenchHeaderHelpMenuButton: () => null },
  }).default;

  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedNavigator = globalThis.navigator;
  const savedNode = globalThis.Node;
  class FakeNode {}
  globalThis.Node = FakeNode;
  globalThis.document = {
    addEventListener(type, fn) { listeners[type] = fn; },
    removeEventListener(type, fn) { if (listeners[type] === fn) delete listeners[type]; },
    querySelector: () => null,
  };
  const copied = [];
  const fallbacks = [];
  const opened = [];
  let settingsCalls = 0;
  globalThis.window = {
    electronAPI: {
      writeClipboardText: async (text) => { copied.push(text); return { ok: true }; },
      openWorkspaceFolder: async (input) => { opened.push(input); return { ok: true }; },
    },
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: async (text) => { fallbacks.push(text); } } },
    configurable: true,
  });

  function renderHeader(props) {
    for (const cleanup of cleanups) cleanup?.();
    cleanups = [];
    pendingEffects = [];
    cursor = 0;
    const tree = Header(props);
    for (const node of walk(tree)) {
      const ref = node.props?.ref;
      if (ref && typeof ref === 'object') {
        ref.current = node;
        node.contains = (child) => walk(node).includes(child);
        node.focus = () => { focused.push(node); };
      }
    }
    const effects = pendingEffects;
    pendingEffects = [];
    for (const effect of effects) {
      const cleanup = effect();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    }
    return tree;
  }

  const baseProps = {
    connectionText: '离线可用', connectionTone: 'local', connectionOpen: false,
    hasSession: true, busy: false, drawer: 'none', railId: 'rail', connectionId: 'conn',
    pendingApprovals: 0,
    session: {
      id: 'session-42', title: '整理工作区', status: 'idle', statusText: '空闲',
      stateText: null, relaunchable: false, workspaceName: 'demo', branch: 'main',
      workspaceRoot: '/tmp/demo',
    },
    onOpenPendingApprovals() {}, onToggleConnection() {}, onNewSession() {},
    onOpenConfig() { settingsCalls += 1; }, onToggleRail() {}, onToggleInspector() {},
  };
  const openMore = (props = baseProps) => {
    const closed = renderHeader(props);
    byTestId(closed, 'wb-header-more')[0].props.onClick();
    return renderHeader(props);
  };

  // ②-1 无 session（落地页）不渲染按钮；有 session 时保留前序 header-context 锚点。
  const landing = renderHeader({ ...baseProps, hasSession: false, session: null });
  assert.equal(byTestId(landing, 'wb-header-more').length, 0, '落地页无 session：不渲染更多按钮');
  assert.equal(byTestId(landing, 'wb-header-more-menu').length, 0, '落地页无 session：不渲染菜单');

  let tree = renderHeader(baseProps);
  const moreButton = byTestId(tree, 'wb-header-more');
  assert.equal(moreButton.length, 1, '有会话：渲染 wb-header-more');
  assert.equal(moreButton[0].props['aria-expanded'], false, '默认 aria-expanded=false');
  assert.equal(moreButton[0].props.label, T('localWb4.header.more.aria'), 'aria 用新增文案键');
  assert.ok(walk(moreButton[0]).some((node) => node.type === 'MoreHorizontal'), '使用 MoreHorizontal 图标');
  assert.equal(byTestId(tree, 'wb-header-more-menu').length, 0, '默认不渲染菜单');
  assert.equal(byTestId(tree, 'wb-header-workspace').length, 1, '不覆盖 header-context 的工作区锚点');
  assert.equal(byTestId(tree, 'wb-header-branch').length, 1, '不覆盖 header-context 的分支锚点');

  // ②-2 打开菜单：完整上下文 + 各项 role=menuitem/testid/文案。
  tree = openMore();
  const menu = byTestId(tree, 'wb-header-more-menu');
  assert.equal(menu.length, 1, '点击后渲染 wb-header-more-menu');
  assert.equal(menu[0].props.role, 'menu', '浮层 role=menu');
  assert.ok(textOf(menu[0]).includes('/tmp/demo'), '菜单显示完整工作区路径');
  assert.ok(textOf(menu[0]).includes('整理工作区'), '菜单显示完整会话标题');
  assert.equal(byTestId(tree, 'wb-header-more')[0].props['aria-expanded'], true, '打开时 aria-expanded=true');
  const expectedItems = [
    ['wb-header-more-copy-session', 'localWb4.header.more.copySession'],
    ['wb-header-more-copy-workspace', 'localWb4.header.more.copyWorkspace'],
    ['wb-header-more-copy-path', 'localWb4.header.more.copyPath'],
    ['wb-header-more-reveal', 'localWb4.header.more.reveal'],
    ['wb-header-more-settings', 'localWb4.header.more.settings'],
  ];
  for (const [testId, textKey] of expectedItems) {
    const nodes = byTestId(tree, testId);
    assert.equal(nodes.length, 1, `${testId} 菜单项存在`);
    assert.equal(nodes[0].props.role, 'menuitem', `${testId} role=menuitem（可 Tab 焦点）`);
    assert.equal(textOf(nodes[0]), T(textKey), `${testId} 文案键正确`);
  }

  // ②-3 复制会话 ID：优先 electronAPI.writeClipboardText；反馈 + 选中关闭。
  byTestId(tree, 'wb-header-more-copy-session')[0].props.onClick();
  assert.deepEqual(copied, ['session-42'], '复制的是 session.id，优先 electron bridge');
  assert.deepEqual(fallbacks, [], 'electron bridge 存在时不降级 navigator.clipboard');
  tree = renderHeader(baseProps);
  assert.equal(byTestId(tree, 'wb-header-more-menu').length, 0, '选中后菜单关闭');
  assert.ok(textOf(tree).includes(T('localWb4.header.more.copied')), '复制后有 aria-live 反馈');
  assert.equal(focused.at(-1)?.props['data-testid'], 'wb-header-more', '复制后还焦到触发按钮');
  tree = openMore();
  byTestId(tree, 'wb-header-more-copy-path')[0].props.onClick();
  assert.deepEqual(copied, ['session-42', '/tmp/demo'], '完整路径与工作区名称分开复制');

  // ②-4 无 electron 剪贴板桥时降级 navigator.clipboard（复制工作区名称）。
  delete globalThis.window.electronAPI.writeClipboardText;
  tree = openMore();
  byTestId(tree, 'wb-header-more-copy-workspace')[0].props.onClick();
  assert.deepEqual(fallbacks, ['demo'], '降级复制 workspaceName');
  tree = renderHeader(baseProps);

  // ②-5 在文件夹中显示：调用 openWorkspaceFolder({ workspaceRoot })。
  tree = openMore();
  byTestId(tree, 'wb-header-more-reveal')[0].props.onClick();
  assert.deepEqual(opened, [{ workspaceRoot: '/tmp/demo' }], 'reveal 传 { workspaceRoot }，不编造路径');
  tree = renderHeader(baseProps);

  // ②-6 打开设置：复用 onOpenConfig；随后验证 Escape / 外部 pointerdown 关闭。
  tree = openMore();
  byTestId(tree, 'wb-header-more-settings')[0].props.onClick();
  assert.equal(settingsCalls, 1, '设置项调用 onOpenConfig');
  tree = renderHeader(baseProps);

  tree = openMore();
  assert.equal(typeof listeners.keydown, 'function', '打开后注册 keydown');
  listeners.keydown({ key: 'Escape', stopPropagation() {} });
  tree = renderHeader(baseProps);
  assert.equal(byTestId(tree, 'wb-header-more-menu').length, 0, 'Escape 关闭菜单');
  assert.ok(focused.length > 0, 'Escape 后焦点回到更多按钮');

  tree = openMore();
  assert.equal(typeof listeners.pointerdown, 'function', '打开后注册 pointerdown');
  listeners.pointerdown({ target: new FakeNode() });
  tree = renderHeader(baseProps);
  assert.equal(byTestId(tree, 'wb-header-more-menu').length, 0, '外部 pointerdown 关闭菜单');

  // ②-7 缺字段时不编造：无 id / workspaceRoot 的会话不显示对应项。
  const sparse = { ...baseProps, session: { ...baseProps.session, id: '', workspaceRoot: '' } };
  const sparseTree = openMore(sparse);
  assert.equal(byTestId(sparseTree, 'wb-header-more-copy-session').length, 0, '无 session.id 不显示复制会话 ID');
  assert.equal(byTestId(sparseTree, 'wb-header-more-reveal').length, 0, '无 workspaceRoot 不显示在文件夹中显示');
  assert.equal(byTestId(sparseTree, 'wb-header-more-copy-path').length, 0, '无路径时不提供假路径复制入口');
  assert.equal(byTestId(sparseTree, 'wb-header-more-copy-workspace').length, 1, '有 workspaceName 仍可复制工作区名称');
  assert.equal(byTestId(sparseTree, 'wb-header-more-settings').length, 1, '设置项始终可见');
  globalThis.window = savedWindow;
  globalThis.document = savedDocument;
  globalThis.Node = savedNode;
  Object.defineProperty(globalThis, 'navigator', { value: savedNavigator, configurable: true });
}

// ── ③ LocalWorkbench → WorkbenchHeader：headerSession.id / workspaceRoot 接线 ─
{
  let pageSlots = [];
  let pageCursor = 0;
  const pageReact = {
    __esModule: true,
    createElement,
    Fragment: Symbol.for('wb-header-more.page.Fragment'),
    useState(init) {
      const index = pageCursor++;
      if (!(index in pageSlots)) pageSlots[index] = typeof init === 'function' ? init() : init;
      return [pageSlots[index], (value) => {
        pageSlots[index] = typeof value === 'function' ? value(pageSlots[index]) : value;
      }];
    },
    useRef(value) {
      const index = pageCursor++;
      if (!(index in pageSlots)) pageSlots[index] = { current: value };
      return pageSlots[index];
    },
    useEffect() {},
    useCallback(fn) { return fn; },
    useMemo(fn) { return fn(); },
  };
  pageReact.default = pageReact;

  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  globalThis.window = {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    localStorage: { getItem: () => null, setItem() {} },
    addEventListener() {}, removeEventListener() {},
    requestAnimationFrame: (cb) => cb(),
  };
  globalThis.document = { querySelector: () => null, addEventListener() {}, removeEventListener() {} };

  let capturedHeaderProps = null;
  function HeaderStub() { return null; }
  function Stub() { return null; }
  let controller = null;
  const shellDeps = {
    react: pageReact,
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
      setWorkbenchPortal() {}, t: (key) => key, useDialogFocus: () => ({ onKeyDown() {} }),
    },
    '../local-agent/components/useLocalWorkbenchController': { useLocalWorkbenchController: () => controller },
    '../local-agent/useWorkbenchAttention': { WORKBENCH_FOCUS_SESSION_EVENT: 'wb-focus-session' },
    '../local-agent/conversation/conversation-find-request': loadTsModule(resolve(here, 'conversation', 'conversation-find-request.ts')),
    '../local-agent/state/workbenchSidePane': loadTsModule(resolve(here, 'state', 'workbenchSidePane.ts')),
    '../local-agent/state/dock-layout': loadTsModule(resolve(here, 'state', 'dock-layout.ts')),
    '../local-agent/side-pane-full-view/useFullView': {
      useFullViewState: () => ({ active: false, toggle() {}, enter() {}, exit() {} }),
    },
    '../local-agent/conversation/width-auto-collapse': loadTsModule(resolve(here, 'conversation', 'width-auto-collapse.ts')),
    '../local-agent/texts': { lt: (key) => key },
    '../local-agent/error-copy': loadTsModule(resolve(here, 'error-copy.ts')),
    '../components/WorkspaceLayoutPresetBar': {
      __esModule: true,
      default: Stub,
      WorkspaceLayoutPresetBar: Stub,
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
  const shellModule = loadTsModule(resolve(here, '..', 'pages', 'LocalWorkbenchShell.tsx'), shellDeps);
  const renderModule = loadTsModule(resolve(here, '..', 'pages', 'LocalWorkbenchRender.tsx'), {
    react: pageReact, '../ui': createUiStub(createElement),
    '@autocodeflow/workbench-ui': { __esModule: true, ResizableHandle: Stub },
    '../local-agent/components/SessionRail': { __esModule: true, default: Stub },
    '../local-agent/components/WorkbenchHeader': { __esModule: true, default: HeaderStub },
    '../local-agent/components/SessionInspector': { __esModule: true, default: Stub },
    '../local-agent/components/BottomTerminalPane': { BottomTerminalPane: Stub },
    '../local-agent/components/TerminalSessionPane': { __esModule: true, default: Stub },
    '../components/WorkspaceLayoutPresetBar': shellDeps['../components/WorkspaceLayoutPresetBar'],
    '../local-agent/view-model': shellDeps['../local-agent/view-model'],
    '../local-agent/conversation/selection-quote': { appendQuoteToDraft: (d, q) => (d ? `${d}\n\n${q}` : String(q ?? '')) },
    '../local-agent/conversation/background-works': { projectBackgroundWorks: () => ({ items: [], count: 0 }) },
    '../local-agent/conversation/subagents': { projectSubagentSessions: () => [] },
    '../local-agent/workbench-empty': loadTsModule(resolve(here, 'workbench-empty.ts')),
    '../local-agent/components/ConversationStep': {
      __esModule: true, conversationTurns: () => [], employeeStateText: () => null,
    },
    '../components/needsYou': { NeedsYouPanel: () => null, decideNeedsYouViaBridge: async () => ({ ok: true }), needsYouStatusOf: () => 'waiting' },
    '../local-agent/components/shared': shellDeps['../local-agent/components/shared'],
    '../local-agent/components/useLocalWorkbenchController': { getComposerDraftStore: () => ({ get: () => '' }) },
    '../local-agent/texts': { lt: (key) => key },
    './LocalWorkbenchShell': shellModule,
  });
  const workbench = loadTsModule(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), {
    react: pageReact,
    '../local-agent/composer/use-command-catalog': { useCommandCatalog: () => [] },
    'react-dom': { createPortal: (node) => node },
    '../ui': createUiStub(createElement),
    '@autocodeflow/workbench-ui': { __esModule: true, ResizableHandle: Stub },
    '../local-agent/api': {
      sendMessage: async () => ({}),
      filterSessionsByStatus: (list, status) => (status === 'all' ? list : list.filter((item) => item.status === status)),
    },
    '../local-agent/view-model': {
      relaunchRequest: () => null, usageTotalTokensOf: () => null,
      canRelaunch: () => false, failureCardOf: () => null,
    },
    '../local-agent/error-copy': loadTsModule(resolve(here, 'error-copy.ts')),
    '../local-agent/components/WorkbenchDock': { focusApprovalDock: () => false },
    '../local-agent/components/shared': {
      setWorkbenchPortal() {}, t: (key) => key, useDialogFocus: () => ({ onKeyDown() {} }),
    },
    '../local-agent/components/SessionRail': { __esModule: true, default: Stub },
    '../local-agent/components/ConversationPane': { __esModule: true, default: Stub },
    '../local-agent/components/WorkbenchConversation': { __esModule: true, default: Stub },
    '../local-agent/components/ConversationStep': {
      __esModule: true, conversationTurns: () => [], employeeStateText: () => null,
    },
    '../components/needsYou': { NeedsYouPanel: () => null, decideNeedsYouViaBridge: async () => ({ ok: true }), needsYouStatusOf: () => 'waiting' },
    '../local-agent/components/WorkbenchLanding': { __esModule: true, default: Stub },
    '../local-agent/components/WorkbenchHeader': { __esModule: true, default: HeaderStub },
    '../local-agent/components/SessionInspector': { __esModule: true, default: Stub },
    '../local-agent/components/ConnectionPanel': { __esModule: true, default: Stub },
    '../local-agent/components/RuntimeDock': { __esModule: true, default: Stub },
    '../local-agent/components/BottomTerminalPane': { BottomTerminalPane: Stub },
    '../local-agent/components/TerminalSessionPane': { __esModule: true, default: Stub },
    '../components/WorkspaceLayoutPresetBar': shellDeps['../components/WorkspaceLayoutPresetBar'],
    '../local-agent/components/useLocalWorkbenchController': {
      useLocalWorkbenchController: () => controller,
    },
    './LocalWorkbenchParts': {
      __esModule: true, ConfigInvalidBanner: Stub, ConnectionPopover: Stub,
    },
    '../local-agent/useWorkbenchAttention': { WORKBENCH_FOCUS_SESSION_EVENT: 'wb-focus-session' },
    '../local-agent/events': {
      requestWorkbenchRuntimePane() {}, subscribeWorkbenchRuntimePane: () => () => {},
    },
    '../local-agent/texts': { lt: (key) => key },
    '../components/Icon': { __esModule: true, default: Stub },
    '../local-agent/state/workbenchSidePane': loadTsModule(resolve(here, 'state', 'workbenchSidePane.ts')),
    '../local-agent/state/dock-layout': loadTsModule(resolve(here, 'state', 'dock-layout.ts')),
    '../local-agent/side-pane-full-view/useFullView': {
      useFullViewState: () => ({ active: false, toggle() {}, enter() {}, exit() {} }),
    },
    '../local-agent/side-pane-full-view/FullViewSurface': { __esModule: true, default: function FullViewSurface() { return null; } },
    '../local-agent/conversation/width-auto-collapse': loadTsModule(resolve(here, 'conversation', 'width-auto-collapse.ts')),
    './LocalWorkbenchShell': shellModule,
    './LocalWorkbenchRender': renderModule,
  });

  const session = {
    id: 'session-42', title: '整理工作区', goal: '整理',
    status: 'running', createdAt: 'x', updatedAt: 'x',
    workspaceRoot: '/tmp/demo', steps: [], approvals: [],
  };
  const base = {
    bootstrapLoading: false, firstRun: false, drawer: 'none', busy: false,
    sessions: [session], visibleSessions: [session], selectedId: session.id,
    activeSession: session, query: '', steps: [], approvals: [],
    relayReady: false, bridgeOk: true, workspace: '/tmp/demo',
    recentWorkspaces: ['/tmp/demo'], actionMissing: [], draftPermissionMode: 'guarded',
  };
  controller = new Proxy(base, { get: (target, prop) => (prop in target ? target[prop] : () => {}) });
  pageSlots = [];
  pageCursor = 0;
  const pageTree = workbench.default({ active: true });
  capturedHeaderProps = walk(pageTree).find((node) => node.type === 'HeaderStub')?.props ?? null;

  assert.ok(capturedHeaderProps, 'LocalWorkbench 渲染了 WorkbenchHeader');
  assert.equal(capturedHeaderProps.hasSession, true, '有 activeSession 时 hasSession=true');
  assert.equal(capturedHeaderProps.session?.id, 'session-42', 'headerSession.id 取自 activeSession.id');
  assert.equal(capturedHeaderProps.session?.workspaceRoot, '/tmp/demo', 'headerSession.workspaceRoot 取自 activeSession');
  assert.equal(capturedHeaderProps.session?.workspaceName, 'demo', 'headerSession.workspaceName 保持前序派生');

  globalThis.window = savedWindow;
  globalThis.document = savedDocument;
}

console.log('顶栏更多菜单自检：文案 / 菜单渲染 / 交互 / headerSession 接线 passed');
