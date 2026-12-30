/**
 * 工作台 UX 自检：旧最小 React stub 树断言已删除（无法证明 DOM/焦点/可见性）。
 * 抽屉焦点、审批跳转、窄屏断点、深浅色与键盘路径统一由 e2e/workbench-ux.spec.js
 * 在真实 Electron DOM 上断言；这里保留新 IA 文案可解析的真执行检查。
 *
 * CR-03 追加：搜索/状态筛选把可见会话清空时，主区必须换成占位而不是继续渲染旧
 * 会话。这里用**真执行**覆盖两层——`shouldShowFilteredOutMain` 纯函数判定，以及
 * LocalWorkbench 组合层在真 props 下的分支选择（占位 vs ConversationPane vs 落地
 * 页）；占位自身的 DOM 可见性、Tab/Enter 与三档视口由
 * artifacts/verification/client-ui-r10/cr03-probe.cjs 在真机 Electron 上断言。
 */
import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs'; import { resolve } from 'node:path';
import { checkSessionRailDrawer } from './session-rail-drawer.check.mjs'; import { createAntdXStub, createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname); const ts = (await import('typescript')).default;

/** 把 TS/TSX 转成 CJS 后在内存里求值；依赖必须显式注入，缺一个就红（不静默）。 */
function loadTsModule(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const lucideStub = createLucideStub(
    deps.react?.createElement ?? ((type, props, ...children) => ({ type: String(type), props: props || {}, children })),
  );
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    if (spec === 'lucide-react') return lucideStub;
    throw new Error(`workbench-ux selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}
// ── ① 既有：新 IA 文案可解析（真执行 texts.ts 的真 lt，zh/en 双侧）──────────
{
  // 真 lt() 走 resolveRendererLocale；用可变 locale 驱动，两侧都验（不是只验中文）。
  let locale = 'zh';
  const text = (key, ...args) => key.replace(/\{(\d+)\}/g, (_m, i) => String(args[Number(i)] ?? ''));
  const mod = loadTsModule(resolve(here, 'texts.ts'), {
    '../i18n': { resolveRendererLocale: () => locale, createCfgTexts: () => text },
  });
  const keys = [
    'localWb4.landing.title', 'localWb4.landing.placeholder', 'localWb4.landing.start',
    'localWb4.action.details', 'localWb4.execution.view', 'localWb4.execution.hide',
    'localWb4.conversation.you', 'localWb4.conversation.agent', 'localWb4.approval.title',
    'localWb4.connection.online', 'localWb4.connection.offline',
    // CR-03：主区占位两对文案必须真在 texts.ts 的 ZH/EN 块里（lt 缺键会回退键名）。
    'localWb4.main.filteredOutTitle', 'localWb4.main.filteredOutBody',
    // EN-03：错误态去码后的可读文案（会话/模型/两者同时失败）。
    'localWb4.rail.loadFailed', 'localWb4.rail.providerLoadFailed', 'localWb4.rail.loadFailedBoth',
    // WB-14/WB-16：无会话空态与工具输出复制文案（zh/en 成对）。
    'localWb4.rail.emptySessionTitle', 'localWb4.rail.emptySessionBody',
    'localWb2.tool.copyOutput', 'localWb2.tool.copyOk', 'localWb2.tool.copyFail', 'localWb2.tool.outputTruncated',
    // WB-03/13/15：主区错误块、导出成功提示与已删除徽标文案。
    'localWb4.main.loadErrorTitle', 'localWb4.main.loadErrorBody',
    'localWb4.export.done', 'localWb4.rail.deleted',
    // R385/R17：Inspector 6 Tab IA / 执行汇总 / 产物清单文案（zh/en 成对）。
    'localWb4.inspector.tab.execution', 'localWb4.inspector.tab.artifacts',
    'localWb4.inspector.tab.subagents',
    'localWb4.inspector.execution.title', 'localWb4.inspector.execution.total',
    'localWb4.inspector.execution.tools', 'localWb4.inspector.execution.failed',
    'localWb4.inspector.execution.running', 'localWb4.inspector.execution.empty',
    'localWb4.inspector.artifacts.title', 'localWb4.inspector.artifacts.count',
    'localWb4.inspector.artifacts.empty', 'localWb4.inspector.artifacts.locate',
    // R386 WB-07/09：二进制预览、文件大小与预览截断提示（zh/en 成对）。
    'localWb2.files.binary', 'localWb2.files.binarySize', 'localWb2.files.previewTruncated',
    'localWb2.diff.binary',
  ];
  // Node 22+ 自带 navigator；更早的 Node 需要补一个，否则真 lt 恒走 zh 分支。
  const prevNavigator = globalThis.navigator;
  if (!prevNavigator) globalThis.navigator = { language: 'zh-CN' };
  try {
    for (const key of keys) {
      locale = 'zh';
      const zh = mod.lt(key);
      assert.notEqual(zh, key, `${key} 中文文案可解析（不得回退键名）`);
      assert.ok(zh.trim().length > 0, `${key} 中文文案非空`);
      locale = 'en';
      const en = mod.lt(key);
      assert.notEqual(en, key, `${key} 英文文案可解析（不得回退键名）`);
      assert.ok(en.trim().length > 0, `${key} 英文文案非空`);
      assert.notEqual(en, zh, `${key} 中英文案不同（不是单侧兜底）`);
    }
    locale = 'zh';
  } finally {
    if (!prevNavigator) delete globalThis.navigator;
  }
  console.log(`工作台 UX 文案自检: ${keys.length} keys passed（真 lt + zh/en 双侧；DOM 行为见 e2e/workbench-ux.spec.js）`);
}

/** 方案 A：② 组合层抓到的 WorkbenchHeader / SessionRail 真 props，交给 ③ 用真组件计数新任务入口。 */
const newSessionChain = {};

// ── ② CR-03：零命中 → 主区占位 ────────────────────────────────────────────
{
  // 最小 React 替身：够驱动组合层（状态/引用/回调 + createElement），不做 DOM。
  let slots = [];
  let cursor = 0;
  function createElement(type, props, ...children) {
    return {
      type: typeof type === 'function' ? (type.name || 'component') : String(type),
      props: props || {},
      children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
    };
  }
  const react = {
    __esModule: true,
    createElement,
    Fragment: Symbol.for('wb-ux.Fragment'),
    useState(init) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
      return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }];
    },
    useRef(value) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: value };
      return slots[i];
    },
    useEffect() {}, useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
  };
  react.default = react;

  // 子组件替身只保留函数名——组合层分支靠 type 名断言，不进子树。
  function SessionRail() { return null; }
  function ConversationPane() { return null; }
  function WorkbenchLanding() { return null; }
  function WorkbenchHeader() { return null; }
  function SessionInspector() { return null; }
  function ConnectionPanel() { return null; }
  function Icon() { return null; }

  let controller = null;
  const shellDeps = {
    react,
    '../local-agent/api': {
      sendMessage: async () => ({}),
      filterSessionsByStatus: (list, status) => (status === 'all' ? list : list.filter((s) => s.status === status)),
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
  const shellModule = loadTsModule(resolve(here, '..', 'pages', 'LocalWorkbenchShell.tsx'), shellDeps);
  const renderModule = loadTsModule(resolve(here, '..', 'pages', 'LocalWorkbenchRender.tsx'), {
    react, '../ui': createUiStub(createElement),
    '@autocodeflow/workbench-ui': { __esModule: true, ResizableHandle: function ResizableHandle() { return null; } },
    '../local-agent/components/SessionRail': { __esModule: true, default: SessionRail },
    '../local-agent/components/WorkbenchHeader': { __esModule: true, default: WorkbenchHeader },
    '../local-agent/components/SessionInspector': { __esModule: true, default: SessionInspector },
    '../local-agent/components/BottomTerminalPane': { BottomTerminalPane: () => null },
    '../local-agent/components/TerminalSessionPane': { __esModule: true, default: () => null },
    '../components/WorkspaceLayoutPresetBar': shellDeps['../components/WorkspaceLayoutPresetBar'],
    '../local-agent/view-model': shellDeps['../local-agent/view-model'],
    '../local-agent/conversation/selection-quote': { appendQuoteToDraft: (d, q) => (d ? `${d}\n\n${q}` : String(q ?? '')) },
    '../local-agent/conversation/background-works': { projectBackgroundWorks: () => ({ items: [], count: 0 }) },
    '../local-agent/conversation/subagents': { projectSubagentSessions: () => [] },
    '../local-agent/workbench-empty': loadTsModule(resolve(here, 'workbench-empty.ts')),
    '../local-agent/components/ConversationStep': {
      __esModule: true, conversationTurns: () => [], employeeStateText: () => null,
    },
    '../components/needsYou': { NeedsYouPanel: () => null, decideNeedsYouViaBridge: async () => ({ ok: true }), needsYouStatusOf: () => 'waiting', useAggregatedNeedsYouItems: () => [], readNeedsYouSeen: () => [], writeNeedsYouSeen: () => {} },
    '../local-agent/components/shared': shellDeps['../local-agent/components/shared'],
    '../local-agent/components/useLocalWorkbenchController': { getComposerDraftStore: () => ({ get: () => '' }) },
    '../local-agent/texts': { lt: (key) => key },
    './LocalWorkbenchShell': shellModule,
  });
  const workbench = loadTsModule(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), {
    react, '../ui': createUiStub(createElement),
    '../local-agent/composer/use-command-catalog': { useCommandCatalog: () => [] },
    '@autocodeflow/workbench-ui': { __esModule: true, ResizableHandle: function ResizableHandle() { return null; } },
    '../local-agent/components/BottomTerminalPane': { BottomTerminalPane: () => null },
    '../local-agent/components/TerminalSessionPane': { __esModule: true, default: () => null },
    '../components/WorkspaceLayoutPresetBar': shellDeps['../components/WorkspaceLayoutPresetBar'],
    'react-dom': { createPortal: (node) => node },
    '../local-agent/api': {
      sendMessage: async () => ({}),
      filterSessionsByStatus: (list, status) => (status === 'all' ? list : list.filter((s) => s.status === status)),
    },
    '../local-agent/error-copy': loadTsModule(resolve(here, 'error-copy.ts')),
    '../local-agent/view-model': {
      relaunchRequest: () => null, usageTotalTokensOf: () => null,
      canRelaunch: () => false, failureCardOf: () => null,
    },
    '../local-agent/components/WorkbenchDock': { focusApprovalDock: () => false },
    '../local-agent/components/shared': {
      setWorkbenchPortal() {},
      t: (key) => key,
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
    '../components/needsYou': { NeedsYouPanel: () => null, decideNeedsYouViaBridge: async () => ({ ok: true }), needsYouStatusOf: () => 'waiting', useAggregatedNeedsYouItems: () => [], readNeedsYouSeen: () => [], writeNeedsYouSeen: () => {} },
    '../local-agent/components/WorkbenchLanding': { __esModule: true, default: WorkbenchLanding },
    '../local-agent/components/WorkbenchHeader': { __esModule: true, default: WorkbenchHeader },
    '../local-agent/components/SessionInspector': { __esModule: true, default: SessionInspector },
    '../local-agent/components/ConnectionPanel': { __esModule: true, default: ConnectionPanel },
    '../local-agent/components/RuntimeDock': { __esModule: true, default: function RuntimeDock() { return null; } },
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
    '../local-agent/texts': { lt: (key) => key },
    '../components/Icon': { __esModule: true, default: Icon },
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
    id: 's1', title: '补充单元测试', goal: '补测试', status: 'running',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    steps: [], approvals: [],
  };
  /** 只给组合层真正读到的字段；其余一律返回 no-op 函数（controller 形状由 hook 保证）。 */
  function fakeController(overrides) {
    const base = {
      bootstrapLoading: false, firstRun: false, drawer: 'none', busy: false,
      sessions: [], visibleSessions: [], selectedId: null, activeSession: null,
      query: '', steps: [], approvals: [],
      ...overrides,
    };
    return new Proxy(base, { get: (target, prop) => (prop in target ? target[prop] : () => {}) });
  }
  function walk(node, out = []) {
    if (!node || typeof node !== 'object') return out;
    out.push(node);
    for (const child of node.children || []) walk(child, out);
    return out;
  }
  function renderPage(props) {
    slots = [];
    cursor = 0;
    return workbench.default(props);
  }
  const typesOf = (tree) => walk(tree).map((node) => node.type);

  // ②-1 纯函数判定：触发条件与反例（loading / 空工作台 / 有可见结果 / 无筛选）。
  const P = workbench.shouldShowFilteredOutMain;
  const base = { loading: false, totalSessions: 2, visibleCount: 0, selectedId: 's1', hasActiveSession: true, hasActiveFilter: true };
  assert.equal(P(base), true, '零命中 + 已选中会话 → 主区占位');
  assert.equal(P({ ...base, visibleCount: 1 }), false, '有可见结果 → 不占位（REG-02 行为不变）');
  assert.equal(P({ ...base, selectedId: null, hasActiveSession: false }), true, 'selectedId=null（落地页）→ 主区仍是唯一反馈面');
  assert.equal(P({ ...base, totalSessions: 0, hasActiveSession: false }), false, '空工作台 → 不占位');
  assert.equal(P({ ...base, loading: true }), false, '加载中 → 不占位');
  assert.equal(P({ ...base, hasActiveSession: false }), true, '会话详情不在手 → 不占位条件不再成立（唯一反馈面不分裂）');
  assert.equal(P({ ...base, hasActiveFilter: false }), false, '没有搜索/筛选在生效 → 不占位（不做空动作）');

  // ②-2 组合层分支：query 零命中 → 占位替代 ConversationPane，左栏仍在。
  controller = fakeController({ sessions: [session], visibleSessions: [], selectedId: 's1', activeSession: session, query: 'zzz-no-match' });
  const emptyTree = renderPage({ active: true });
  const emptyTypes = typesOf(emptyTree);
  assert.ok(emptyTypes.includes('FilteredOutMain'), '零命中：主区渲染占位');
  assert.ok(!emptyTypes.includes('ConversationPane'), '零命中：主区不再渲染被过滤掉的旧会话');
  assert.ok(emptyTypes.includes('SessionRail'), '零命中：左栏保持原状（不收起、不换空态组件）');

  // ②-3 有可见结果：行为完全不变（仍渲染会话，不出现占位）。
  controller = fakeController({ sessions: [session], visibleSessions: [session], selectedId: 's1', activeSession: session });
  const hitTypes = typesOf(renderPage({ active: true }));
  assert.ok(hitTypes.includes('ConversationPane'), '有可见结果：主区照旧渲染会话');
  assert.ok(!hitTypes.includes('FilteredOutMain'), '有可见结果：不出现占位');

  // ②-4 selectedId=null：搜索零命中时主区是唯一反馈面，不再同时保留落地页与左栏 no-match。
  controller = fakeController({ sessions: [session], visibleSessions: [], selectedId: null, activeSession: null, query: 'zzz' });
  const landingTypes = typesOf(renderPage({ active: true }));
  assert.ok(landingTypes.includes('FilteredOutMain'), 'selectedId=null：主区回答「没有匹配」');
  assert.ok(!landingTypes.includes('WorkbenchLanding'), 'selectedId=null：不再同时显示落地页（一页只回答一个问题）');

  // ②-5 状态筛选上提后仍驱动占位：可见列表非空、但 chip 切到无命中档位 → 占位。
  controller = fakeController({ sessions: [session], visibleSessions: [session], selectedId: 's1', activeSession: session });
  slots = [];
  cursor = 0;
  const beforeFilter = workbench.default({ active: true });
  assert.ok(typesOf(beforeFilter).includes('ConversationPane'), '筛选前：主区显示会话');
  const railProps = walk(beforeFilter).find((node) => node.type === 'SessionRail').props;
  railProps.onStatusFilterChange('failed');
  cursor = 0;
  const afterFilter = workbench.default({ active: true });
  assert.ok(typesOf(afterFilter).includes('FilteredOutMain'), '状态筛选零命中：主区切占位');
  assert.ok(!typesOf(afterFilter).includes('ConversationPane'), '状态筛选零命中：不再渲染旧会话');

  // ②-6 占位组件本身：语义、原生按钮（Tab 可达 / Enter 触发）、清空回调与文案键。
  let cleared = 0;
  const notice = workbench.FilteredOutMain({ query: 'zzz', onClear: () => { cleared += 1; } });
  assert.equal(notice.props.role, 'status', '占位带 role=status（不抢焦点）');
  assert.equal(notice.props['data-testid'], 'wb-main-filtered-out', '占位 testid 可定位');
  const noticeNodes = walk(notice);
  assert.equal(noticeNodes.find((node) => node.type === 'strong').children[0], 'localWb4.main.filteredOutTitle', '标题走双语表键');
  assert.equal(noticeNodes.find((node) => node.type === 'p').children[0], 'localWb4.main.filteredOutBody', '说明走双语表键');
  const clearButton = noticeNodes.find((node) => node.type === 'Button');
  assert.ok(clearButton, '占位必须有清空按钮');
  assert.equal(clearButton.props.type, 'button', '清空是原生 button（Tab 可达、Enter/Space 触发）');
  assert.equal(clearButton.props['data-testid'], 'wb-empty-clear-filter', '清空按钮 testid 全页唯一');
  assert.equal(clearButton.children[0], 'localWb4.rail.clearSearch', '有搜索词时按钮文案=清空搜索');
  clearButton.props.onClick();
  assert.equal(cleared, 1, '点击清空触发回调');
  const filterNotice = workbench.FilteredOutMain({ query: '', onClear() {} });
  assert.equal(walk(filterNotice).find((node) => node.type === 'Button').children[0], 'localWb4.rail.clearFilter', '只有筛选时按钮文案=重置筛选');

  // ②-9 WB-03：760 rail 离屏且列表加载失败 → 主区错误块替代首启落地页，重试可用。
  let retried = 0;
  const loadError = workbench.MainLoadError({ onRetry: () => { retried += 1; } });
  assert.equal(loadError.props.role, 'alert', 'WB-03：主区加载失败用 role=alert');
  assert.equal(loadError.props['data-testid'], 'wb-main-load-error', 'WB-03：主区错误块 testid 可定位');
  const loadErrorNodes = walk(loadError);
  assert.equal(loadErrorNodes.find((node) => node.type === 'strong').children[0], 'localWb4.main.loadErrorTitle', 'WB-03：错误标题走双语键');
  const loadErrorParas = loadErrorNodes.filter((node) => node.type === 'p').map((node) => node.children[0]);
  assert.deepEqual(loadErrorParas, ['localWb4.rail.loadFailed', 'localWb4.main.loadErrorBody'], 'WB-03：错误正文与提示走双语键');
  const retryBtn = loadErrorNodes.find((node) => node.type === 'Button');
  assert.equal(retryBtn.props['data-testid'], 'wb-main-load-error-retry', 'WB-03：重试按钮可定位');
  retryBtn.props.onClick();
  assert.equal(retried, 1, 'WB-03：点击重试触发 bootstrap');
  controller = fakeController({ listError: 'local_agent_failed', firstRun: true, sessions: [], visibleSessions: [] });
  const mainErrorTypes = typesOf(renderPage({ active: true }));
  assert.ok(mainErrorTypes.includes('MainLoadError'), 'WB-03：rail 离屏 + 列表失败 → 主区错误块');
  assert.ok(!mainErrorTypes.includes('WorkbenchLanding'), 'WB-03：错误态不再回落首启落地页');
  controller = fakeController({ providerError: 'provider_unavailable', firstRun: true, sessions: [], visibleSessions: [] });
  assert.ok(typesOf(renderPage({ active: true })).includes('MainLoadError'), 'EN-03：仅模型失败 + rail 离屏 → 主区错误块');

  // ②-7 占位文案的键在 local-agent/texts.ts（lt 的表，不是 i18n.ts 的 CFG_TEXTS）；
  // 真 lt + zh/en 双侧解析由上面 ① 断言，这里不再重复读表。

  // ②-8 CR10-01：rail 关闭态 inert/aria-hidden 判定（纯函数四象限）。
  const rail = workbench.railPanelState;
  assert.deepEqual(rail(true, false, 'none', false), { offscreen: true, inert: true, ariaHidden: true }, '760 关闭态：rail 离屏 → inert + aria-hidden');
  assert.deepEqual(rail(true, false, 'inspector', false), { offscreen: true, inert: true, ariaHidden: true }, '760 Inspector 抽屉：rail 仍离屏 → inert + aria-hidden');
  assert.deepEqual(rail(true, false, 'rail', false), { offscreen: false, inert: false, ariaHidden: false }, '760 打开 rail 抽屉：撤销 inert/aria-hidden（焦点可进入）');
  assert.deepEqual(rail(false, true, 'none', false), { offscreen: true, inert: true, ariaHidden: true }, '桌面首启折叠：rail 同样离屏 → inert + aria-hidden');
  assert.deepEqual(rail(false, false, 'inspector', true), { offscreen: false, inert: true, ariaHidden: false }, '桌面 Inspector 抽屉：保持原 inert 语义，不误加 aria-hidden');
  assert.deepEqual(rail(false, false, 'none', false), { offscreen: false, inert: false, ariaHidden: false }, '桌面常驻 rail：完全可交互');

  // ②-10：顶栏和左栏共用同一归属规则，不取决于是否有活动会话。
  const chainOf = (tree) => {
    const nodes = walk(tree);
    return {
      header: nodes.find((node) => node.type === 'WorkbenchHeader')?.props,
      rail: nodes.find((node) => node.type === 'SessionRail')?.props,
    };
  };
  controller = fakeController({ sessions: [session], visibleSessions: [session], selectedId: 's1', activeSession: session });
  newSessionChain.withSession = chainOf(renderPage({ active: true }));
  controller = fakeController({ sessions: [session], visibleSessions: [session], selectedId: null, activeSession: null });
  newSessionChain.noSession = chainOf(renderPage({ active: true }));
  controller = fakeController({ bootstrapLoading: true });
  newSessionChain.loading = chainOf(renderPage({ active: true }));
  const oldWindow = globalThis.window;
  try {
    globalThis.window = { matchMedia: () => ({ matches: true }) };
    controller = fakeController({ sessions: [session], visibleSessions: [session], selectedId: 's1', activeSession: session });
    newSessionChain.narrowClosed = chainOf(renderPage({ active: true }));
    controller = fakeController({ sessions: [session], visibleSessions: [session], selectedId: 's1', activeSession: session, drawer: 'rail' });
    newSessionChain.narrowOpen = chainOf(renderPage({ active: true }));
  } finally {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  }
  for (const [label, chain] of Object.entries(newSessionChain)) {
    assert.ok(chain.header && chain.rail, `方案 A（${label}）：组合层同时渲染 WorkbenchHeader 与 SessionRail`);
    assert.equal(chain.header.newSessionInRail, chain.rail.showNewSession, `方案 A（${label}）：Header.newSessionInRail 与 SessionRail.showNewSession 同源`);
  }
  assert.equal(newSessionChain.withSession.rail.showNewSession, true, '有活动会话时，展开侧栏承载入口');
  assert.equal(newSessionChain.noSession.rail.showNewSession, true, '无活动会话时，展开侧栏仍承载入口');
  assert.equal(newSessionChain.loading.rail.showNewSession, false, '加载期由主区保留入口');
  assert.equal(newSessionChain.narrowClosed.rail.showNewSession, false, '窄窗关闭抽屉时由主区承载入口');
  assert.equal(newSessionChain.narrowOpen.rail.showNewSession, true, '窄窗打开抽屉后由左栏承载入口');

  console.log('CR-03 主区占位自检: 判定/分支/组件/文案 通过（真机 DOM 见 artifacts/verification/client-ui-r10/cr03-probe.cjs）');
}

// ── ③ CR10-03：会话列表 roving tabindex（纯函数 + 真执行组件树）────────────
{
  let slots = [];
  let cursor = 0;
  function createElement(type, props, ...children) {
    const kids = children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true);
    // 这里要断言子组件真实产出的 props，因此函数组件直接展开求值（无 hooks 的子组件）。
    if (typeof type === 'function') return type({ ...(props || {}), children: kids });
    return {
      type: String(type),
      props: props || {},
      children: kids,
    };
  }
  const react = {
    __esModule: true,
    createElement,
    Fragment: Symbol.for('wb-ux.Fragment'),
    memo: (fn) => fn, useMemo: (fn) => fn(), useRef: (value) => ({ current: value }),
    useState(init) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
      return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }];
    },
    useEffect(effect) { effect(); },
  };
  react.default = react;

  function Icon() { return null; }
  const sessions = [
    { id: 's1', title: '运行中', goal: '运行中', status: 'running', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', steps: [], approvals: [] },
    { id: 's2', title: '失败中', goal: '失败中', status: 'failed', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', steps: [], approvals: [] },
    { id: 's3', title: '已完成', goal: '已完成', status: 'succeeded', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', steps: [], approvals: [] },
  ];
  const railParts = loadTsModule(resolve(here, 'components', 'session-rail-parts.tsx'), {
    react, '../../ui': createUiStub(createElement), '../../components/Icon': { __esModule: true, default: Icon },
    './shared': { t: (key) => key }, '../texts': { lt: (key) => key },
  });
  const railOrdering = loadTsModule(resolve(here, 'components', 'session-rail-ordering.ts'), {});
  const railShell = loadTsModule(resolve(here, 'components', 'session-rail-shell.tsx'), {
    react, '../../ui': createUiStub(createElement), 'lucide-react': createLucideStub(createElement),
    '../texts': { lt: (key) => key },
    '../../i18n': { createCfgTexts: () => (key) => key, getRendererLocale: () => 'zh' },
  });
  const railList = loadTsModule(resolve(here, 'components', 'session-rail-list.tsx'), {
    react, '../../ui': createUiStub(createElement), 'lucide-react': createLucideStub(createElement),
    '../texts': { lt: (key) => key }, './session-rail-parts': railParts,
    '../workspace-order': loadTsModule(resolve(here, 'workspace-order.ts'), {}),
  });
  const railRow = loadTsModule(resolve(here, 'components', 'session-row.tsx'), {
    react, '../../ui': createUiStub(createElement), '../../components/Icon': { __esModule: true, default: Icon },
    '../texts': { lt: (key) => key }, '../texts-session': { tSession: (key) => key },
    './shared': { t: (key) => key }, './session-rail-parts': railParts,
  });
  const rail = loadTsModule(resolve(here, 'components', 'SessionRail.tsx'), {
    react, '../../ui': createUiStub(createElement),
    '../../components/shell/ShellChromeContext': { useShellChrome: () => null, ShellWindowButtons: () => null },
    '../../components/shell/ModeSwitch': { __esModule: true, default: function ModeSwitch() { return null; } },
    '../../components/shell/employee-attention': { useEmployeeAttentionBadge: () => null },
    '../../components/needsYou': { NeedsYouPanel: () => null, decideNeedsYouViaBridge: async () => ({ ok: true }), needsYouStatusOf: () => 'waiting', useAggregatedNeedsYouItems: () => [], readNeedsYouSeen: () => [], writeNeedsYouSeen: () => {} },
    './ExecutorMetrics': { __esModule: true, default: function ExecutorMetrics() { return null; } },
    '../../assets/acf-fox.png': { __esModule: true, default: '' },
    '../../components/Icon': { __esModule: true, default: Icon },
    '../api': {
      filterSessionsByStatus: (list, status) => (status === 'all' ? list : list.filter((item) => item.status === status)),
      sessionStatusCounts: () => ({ all: 3, waiting_approval: 0, failed: 1, succeeded: 1 }),
    },
    '../view-model': { isActiveStatus: (status) => status === 'running' || status === 'queued' },
    '../error-copy': loadTsModule(resolve(here, 'error-copy.ts')),
    './shared': { t: (key) => key },
    '../texts': { lt: (key) => key },
    '../texts-session': { tSession: (key) => key },
    '../events': { requestWorkbenchRuntimePane() {} },
    './session-row': railRow,
    './session-rail-parts': railParts,
    './session-rail-ordering': railOrdering,
    './session-rail-shell': railShell,
    './session-rail-list': railList,
    '../workspace-order': loadTsModule(resolve(here, 'workspace-order.ts'), {}),
  });

  function walk(node, out = []) {
    if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
    if (!node || typeof node !== 'object') return out;
    out.push(node);
    for (const child of node.children || []) walk(child, out);
    return out;
  }

  const baseProps = {
    sessions, selectedId: 's2', query: '', onQueryChange() {}, onSelect() {},
    onNewSession() {}, onRename() {}, onExport() {}, onAskDelete() {}, onCancelDelete() {},
    onRemove() {}, onRestore() {}, confirmDeleteId: null, showDeleted: false,
    onToggleShowDeleted() {}, onExportAll() {}, busy: false, loading: false, listError: null,
    statusFilter: 'all', onStatusFilterChange() {}, showNewSession: false,
  };
  function renderRail(overrides = {}) {
    slots = [];
    cursor = 0;
    return rail.default({ ...baseProps, ...overrides });
  }

  // ③-1 纯函数：方向键边界、Home/End 与 roving 归属。
  const railCopy = loadTsModule(resolve(here, 'error-copy.ts'));
  assert.equal(railCopy.railLoadErrorKeyOf(null, null), null, 'EN-03：两路都无错误 → 不渲染错误卡');
  assert.equal(railCopy.railLoadErrorKeyOf('x', null), 'localWb4.rail.loadFailed', 'EN-03：仅会话失败');
  assert.equal(railCopy.railLoadErrorKeyOf(null, 'y'), 'localWb4.rail.providerLoadFailed', 'EN-03：仅模型失败');
  assert.equal(railCopy.railLoadErrorKeyOf('x', 'y'), 'localWb4.rail.loadFailedBoth', 'EN-03：两路同时失败合并');

  assert.equal(rail.nextSessionIndex(0, 6, 'ArrowDown'), 1, 'ArrowDown 前移一格');
  assert.equal(rail.nextSessionIndex(5, 6, 'ArrowDown'), 5, 'ArrowDown 末行不越界');
  assert.equal(rail.nextSessionIndex(0, 6, 'ArrowUp'), 0, 'ArrowUp 首行不越界');
  assert.equal(rail.nextSessionIndex(2, 6, 'Home'), 0, 'Home 到首行');
  assert.equal(rail.nextSessionIndex(2, 6, 'End'), 5, 'End 到末行');
  assert.equal(rail.nextSessionIndex(2, 0, 'ArrowDown'), null, '空列表无 roving 目标');
  assert.equal(rail.nextSessionIndex(2, 6, 'Enter'), null, '非导航键不接管');
  assert.equal(rail.resolveRovingSessionId(sessions, 's3'), 's3', '选中项在列表 → 选中行是唯一 Tab 站');
  assert.equal(rail.resolveRovingSessionId(sessions, 'missing'), 's1', '选中项被筛掉 → 第一条可见行兜底');
  assert.equal(rail.resolveRovingSessionId(sessions, null), 's1', 'selectedId=null（新建态）→ 第一条可见行兜底');
  assert.equal(rail.resolveRovingSessionId([], 's2'), null, '空列表没有 Tab 站');
  // WB-14：空态原因四档纯函数真值表。
  assert.equal(rail.emptyRailReasonOf({ firstRun: true, query: '', statusFilter: 'all', hasLoadError: false }), 'first-run', 'WB-14：首启');
  assert.equal(rail.emptyRailReasonOf({ firstRun: false, query: 'zzz', statusFilter: 'all', hasLoadError: false }), 'filtered', 'WB-14：搜索零命中');
  assert.equal(rail.emptyRailReasonOf({ firstRun: false, query: '', statusFilter: 'failed', hasLoadError: false }), 'filtered', 'WB-14：状态筛选零命中');
  assert.equal(rail.emptyRailReasonOf({ firstRun: false, query: '', statusFilter: 'all', hasLoadError: true }), 'error', 'WB-14：加载失败优先');
  assert.equal(rail.emptyRailReasonOf({ firstRun: false, query: '', statusFilter: 'all', hasLoadError: false }), 'deleted-last', 'WB-14：无搜索/筛选且无会话 = 删除最后一个');

  // ③-2 组件树：3 行只留 1 个 tabIndex=0，选中行带 aria-current，菜单 summary 退出 Tab 序。
  const tree = renderRail();
  const nodes = walk(tree);
  const rowLis = nodes.filter((node) => node.type === 'li' && node.props && node.props['data-session-id']);
  assert.equal(rowLis.length, 3, '三行会话都渲染');
  const sessionTimes = nodes.filter((node) => node.props?.['data-testid'] === 'wb-session-time');
  assert.equal(sessionTimes.length, 3, '每个会话行右侧都有最后对话时间');
  assert.ok(sessionTimes.every((node) => String(node.children?.[0] ?? '').length > 0), '最后对话时间有可见文案');
  assert.equal(nodes.filter((node) => node.props?.['data-testid'] === 'wb-session-title').length, 3, '会话标题节点保留可定位锚点');
  const mainTabs = {};
  for (const li of rowLis) {
    const main = walk(li).find((node) => typeof node.props?.className === 'string' && node.props.className.includes('wb-session-main'));
    assert.ok(main, `行 ${li.props['data-session-id']} 有行主体按钮`);
    mainTabs[li.props['data-session-id']] = main.props.tabIndex;
  }
  assert.deepEqual(mainTabs, { s1: -1, s2: 0, s3: -1 }, '列表恰有 1 个 Tab 站（selectedId=s2）');
  const selectedMain = walk(rowLis.find((li) => li.props['data-session-id'] === 's2'))
    .find((node) => typeof node.props?.className === 'string' && node.props.className.includes('wb-session-main'));
  assert.equal(selectedMain.props['aria-current'], 'true', '选中行用 aria-current 表达当前项');
  for (const details of nodes.filter((node) => node.props?.className === 'wb-row-menu')) {
    const summary = walk(details).find((node) => node.type === 'summary');
    assert.equal(summary.props.tabIndex, -1, '行菜单 summary 默认退出 Tab 序（鼠标点击不变）');
  }

  // ③-3 状态筛选工具栏：4 个 chip 也只有 1 个 Tab 站（方向键在组内移动）。
  const filterButtons = nodes.filter((node) => typeof node.props?.['data-testid'] === 'string' && node.props['data-testid'].startsWith('wb-status-filter-'));
  assert.equal(filterButtons.filter((node) => node.props.tabIndex === 0).length, 1, '筛选 chip 恰有 1 个 Tab 站');
  assert.equal(filterButtons.filter((node) => node.props.tabIndex === -1).length, 3, '其余 chip 用 tabIndex=-1');
  const toolbar = nodes.find((node) => node.props?.['data-testid'] === 'wb-status-filter' || node.props?.className === 'wb-status-filter');
  assert.equal(toolbar.props.role, 'toolbar', '筛选组是 toolbar（不是 tablist，避免嵌套）');
  checkSessionRailDrawer({ renderRail, walk, sessions });

  // 方案 A：左栏「新会话」入口只在 showNewSession=true 时渲染（false 时不渲染，不是隐藏）。
  const isRailNew = (node) =>
    node.props?.['data-testid'] === 'wb-new-session' ||
    (typeof node.props?.className === 'string' && node.props.className.includes('wb-rail-new'));
  assert.equal(walk(renderRail()).filter(isRailNew).length, 0, '方案 A：showNewSession=false 时左栏不渲染新会话按钮');
  let railNewClicks = 0;
  const railNew = walk(renderRail({ showNewSession: true, onNewSession: () => { railNewClicks += 1; } })).filter(isRailNew);
  assert.equal(railNew.length, 1, '方案 A：showNewSession=true 时左栏渲染唯一新会话按钮');
  railNew[0].props.onClick();
  assert.equal(railNewClicks, 1, '方案 A：左栏新会话按钮触发 onNewSession');

  // 方案 A 互斥：用 ② 组合层抓到的真 props 驱动真 WorkbenchHeader + 真 SessionRail，计数新任务入口。
  // 375 宽的 icon-only 形态是同一个 wb-new-btn（文字由 CSS 视觉隐藏），因此同受 newSessionInRail 控制。
  const RealHeader = loadTsModule(resolve(here, 'components', 'WorkbenchHeader.tsx'), {
    react, '../../ui': createUiStub(createElement),
    '../../components/shell/ShellChromeContext': { useShellChrome: () => null, ShellWindowButtons: () => null },
    '../../components/Icon': { __esModule: true, default: Icon },
    '../texts': { lt: (key) => key },
    './shared': { StatusChip: () => null },
    './ConversationStep': { EmployeeStateLine: () => null },
    './header-help-menu': { __esModule: true, WorkbenchHeaderHelpMenuButton: () => null },
  }).default;
  const newEntryCounts = (chain) => ({
    header: walk(RealHeader({ ...chain.header })).filter((node) => node.props?.['data-testid'] === 'wb-new-session').length,
    rail: walk(renderRail({ ...chain.rail })).filter(isRailNew).length,
  });
  for (const key of ['withSession', 'noSession', 'narrowOpen']) {
    assert.deepEqual(newEntryCounts(newSessionChain[key]), { header: 0, rail: 1 }, `${key}：唯一入口在侧栏`);
  }
  for (const key of ['loading', 'narrowClosed']) {
    assert.deepEqual(newEntryCounts(newSessionChain[key]), { header: 1, rail: 0 }, `${key}：唯一入口在主区`);
  }

  // ③-4 EmptyRail / 搜索零命中：不被 roving 逻辑破坏（仍然渲染各自空态）。
  const firstRun = walk(renderRail({ sessions: [], selectedId: null, emptyRail: true }));
  assert.ok(firstRun.some((node) => node.props?.['data-testid'] === 'wb-rail-empty-first'), '首启空态 EmptyRail 保留');
  assert.equal(firstRun.filter((node) => typeof node.props?.className === 'string' && node.props.className.includes('wb-session-main')).length, 0, '首启空态没有会话 Tab 站');
  const noMatch = walk(renderRail({ sessions: [], selectedId: null, query: 'zzz' }));
  assert.ok(!noMatch.some((node) => node.props?.['data-testid'] === 'wb-rail-no-match'), '搜索零命中：左栏不再重复空态（唯一反馈面在主区）');
  // WB-14：删除最后一个会话仍显示「暂无会话」，只保留同一个全宽新任务入口。
  const deletedLast = walk(renderRail({ sessions: [], selectedId: null, showNewSession: true }));
  assert.ok(deletedLast.some((node) => node.props?.['data-testid'] === 'wb-rail-empty-session'), 'WB-14：无会话显示「暂无会话」空态');
  assert.ok(!deletedLast.some((node) => node.props?.['data-testid'] === 'wb-rail-no-match'), 'WB-14：无筛选时不得显示「没有匹配的会话」');
  assert.ok(deletedLast.some((node) => node.props?.['data-testid'] === 'wb-rail-empty-session' && node.props?.role === 'status'), 'WB-14：空态容器在位');
  assert.equal(deletedLast.filter(isRailNew).length, 1, 'WB-14：删除后保留唯一新建入口');
  assert.ok(!deletedLast.some((node) => node.props?.['data-testid'] === 'wb-rail-empty-new'), 'WB-14：空态不重复渲染入口');
  // WB-03：列表加载失败时错误优先，不得叠加「没有匹配的会话」。
  const listErrorEmpty = walk(renderRail({ sessions: [], selectedId: null, listError: 'local_agent_failed' }));
  assert.ok(listErrorEmpty.some((node) => node.props?.['data-testid'] === 'wb-rail-load-error'), 'WB-03：rail 失败提示仍在');
  assert.ok(!listErrorEmpty.some((node) => node.props?.['data-testid'] === 'wb-rail-no-match'), 'WB-03：错误态不叠加 no-match 空态');
  assert.ok(!listErrorEmpty.some((node) => node.props?.['data-testid'] === 'wb-rail-empty-session'), 'WB-14：错误态也不叠加「暂无会话」');
  const providerErrorEmpty = walk(renderRail({ sessions: [], selectedId: null, providerError: 'local_agent_failed', onRetry() {} }));
  assert.ok(!providerErrorEmpty.some((node) => node.props?.['data-testid'] === 'wb-rail-no-match'), 'WB-14：模型加载失败同样不得显示 no-match');
  assert.ok(!providerErrorEmpty.some((node) => node.props?.['data-testid'] === 'wb-rail-empty-session'), 'WB-14：模型加载失败同样不得显示「暂无会话」');

  // WB-15：已删除行有显式「已删除」徽标（不只是 opacity）。
  const deletedSession = { ...sessions[1], deletedAt: '2026-01-02T00:00:00.000Z' };
  const deletedTree = walk(renderRail({ sessions: [deletedSession], selectedId: 's2' }));
  assert.ok(deletedTree.some((node) => node.props?.['data-slot'] === 'badge' && node.children?.includes('localWb4.rail.deleted')), 'WB-15：已删除行显示徽标');

  // WB-19：Shift+F10（event.key=F10）+ 普通 F10 / ContextMenu 都打开菜单并聚焦首项。
  const f10Tree = renderRail();
  const f10Main = walk(f10Tree).find((node) => typeof node.props?.className === 'string'
    && node.props.className.includes('wb-session-main') && node.props.tabIndex === 0);
  for (const [key, shiftKey] of [['F10', true], ['F10', false], ['ContextMenu', false]]) {
    let focused = 0;
    let prevented = 0;
    const details = {
      open: false,
      querySelector: (selector) => (selector.includes('button') ? { focus: () => { focused += 1; } } : null),
    };
    const li = { querySelector: (selector) => (selector.includes('details') ? details : null) };
    f10Main.props.onKeyDown({
      key, shiftKey,
      preventDefault: () => { prevented += 1; },
      currentTarget: { closest: () => li },
    });
    assert.equal(details.open, true, `WB-19：${key}${shiftKey ? '+Shift' : ''} 打开行菜单`);
    assert.equal(focused, 1, `WB-19：${key}${shiftKey ? '+Shift' : ''} 聚焦菜单首项`);
    assert.equal(prevented, 1, `WB-19：${key}${shiftKey ? '+Shift' : ''} 阻止默认行为`);
  }

  // WB-04：菜单项点击后 details 关闭（删除确认/恢复不再被菜单压住）。
  const actionTree = renderRail({ sessions: [deletedSession], selectedId: 's2' });
  const restoreButton = walk(actionTree).find((node) => node.type === 'button' && node.children?.includes('localWb3.session.restore'));
  const actionDetails = { open: true };
  restoreButton.props.onClick({ currentTarget: { closest: () => actionDetails } });
  assert.equal(actionDetails.open, false, 'WB-04：菜单项点击后关闭菜单');

  // ③-5 EN-03：会话与模型同时失败 → rail 只渲染一张可读错误卡，内部码不得出现。
  const flattenText = (node) => {
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map(flattenText).join(' ');
    if (!node || typeof node !== 'object') return '';
    return (node.children || []).map(flattenText).join(' ');
  };
  const loadErrorTree = renderRail({ listError: 'local_agent_failed', providerError: 'local_agent_failed', onRetry() {} });
  const alerts = walk(loadErrorTree).filter((node) => node.props?.role === 'alert');
  assert.equal(alerts.length, 1, 'EN-03：rail 两张错误卡必须去重为一张');
  const loadErrorText = flattenText(alerts[0]);
  assert.ok(loadErrorText.includes('localWb4.rail.loadFailedBoth'), 'EN-03：失败卡必须走双语键渲染');
  assert.ok(!loadErrorText.includes('local_agent_failed'), 'EN-03：不得暴露 local_agent_failed 内部码');
  assert.ok(walk(loadErrorTree).some((node) => node.props?.['data-testid'] === 'wb-provider-retry'), 'EN-03：重试按钮必须可用');

  // ③-6 WB-02 布局回归的静态判据（真实几何由 wb-fixes-probe.cjs 断言）。
  const paneSrc = readFileSync(resolve(here, 'components', 'ConversationPane.tsx'), 'utf8');
  assert.match(paneSrc, /APPROVAL_TOP_SAFE_GAP\s*=\s*24/, 'WB-02：审批卡顶部安全距离常量必须为 24px');

  console.log('CR10-01/03 会话列表 roving 自检: 纯函数/唯一 Tab 站/aria-current/菜单退出 Tab 序/空态 通过');
}

// ── R30 i18n：会话栏主题 / 顶栏 Terminal / 终端拖拽 aria 跟随真实 locale ──────
{
  const railShellSrc = readFileSync(resolve(here, 'components', 'session-rail-shell.tsx'), 'utf8');
  assert.ok(railShellSrc.includes('getRendererLocale()') && railShellSrc.includes("t('cfg.gen.themeLight')"),
    'R30：会话栏主题标签走 getRendererLocale + i18n，不再靠英文标签猜语言');
  assert.ok(!/settingsLabel\s*===\s*'Settings'/.test(railShellSrc), 'R30：会话栏不再用 settingsLabel 猜测语言');
  const headerSrc = readFileSync(resolve(here, 'components', 'WorkbenchHeader.tsx'), 'utf8');
  assert.ok(headerSrc.includes("lt('runtimeDock.tab.terminal')") && !headerSrc.includes('label="Terminal"'),
    'R30：顶栏 Terminal 标签/标题走 i18n');
  const renderSrc = readFileSync(resolve(here, '..', 'pages', 'LocalWorkbenchRender.tsx'), 'utf8');
  assert.ok(renderSrc.includes("t('cfg.localWb.terminalResizeAria')")
    && !renderSrc.includes('ariaLabel="调整终端面板高度"'), 'R30：终端面板拖拽 aria 走 i18n');
  console.log('R30 i18n 接线自检: 会话栏主题 / 顶栏 Terminal / 终端拖拽 aria 通过');
}
