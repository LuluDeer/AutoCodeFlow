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
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

/** 把 TS/TSX 转成 CJS 后在内存里求值；依赖必须显式注入，缺一个就红（不静默）。 */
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
    // R385 WB-01：Inspector 5 Tab IA / 执行汇总 / 产物清单文案（zh/en 成对）。
    'localWb4.inspector.tab.execution', 'localWb4.inspector.tab.artifacts',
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
  const workbench = loadTsModule(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), {
    react,
    'react-dom': { createPortal: (node) => node },
    '../local-agent/api': {
      sendMessage: async () => ({}),
      filterSessionsByStatus: (list, status) => (status === 'all' ? list : list.filter((s) => s.status === status)),
    },
    '../local-agent/error-copy': loadTsModule(resolve(here, 'error-copy.ts')),
    '../local-agent/view-model': { relaunchRequest: () => null, usageTotalTokensOf: () => null },
    '../local-agent/components/shared': {
      setWorkbenchPortal() {},
      t: (key) => key,
      useDialogFocus: () => ({ onKeyDown() {} }),
    },
    '../local-agent/components/SessionRail': { __esModule: true, default: SessionRail },
    '../local-agent/components/ConversationPane': { __esModule: true, default: ConversationPane },
    '../local-agent/components/WorkbenchLanding': { __esModule: true, default: WorkbenchLanding },
    '../local-agent/components/WorkbenchHeader': { __esModule: true, default: WorkbenchHeader },
    '../local-agent/components/SessionInspector': { __esModule: true, default: SessionInspector },
    '../local-agent/components/ConnectionPanel': { __esModule: true, default: ConnectionPanel },
    '../local-agent/components/useLocalWorkbenchController': { useLocalWorkbenchController: () => controller },
    '../local-agent/useWorkbenchAttention': { WORKBENCH_FOCUS_SESSION_EVENT: 'wb-focus-session' },
    '../local-agent/texts': { lt: (key) => key },
    '../components/Icon': { __esModule: true, default: Icon },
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

  // ②-1 纯函数判定：触发条件与四条反例（loading / 空工作台 / 新建态 / 无筛选）。
  const P = workbench.shouldShowFilteredOutMain;
  const base = { loading: false, totalSessions: 2, visibleCount: 0, selectedId: 's1', hasActiveSession: true, hasActiveFilter: true };
  assert.equal(P(base), true, '零命中 + 已选中会话 → 主区占位');
  assert.equal(P({ ...base, visibleCount: 1 }), false, '有可见结果 → 不占位（REG-02 行为不变）');
  assert.equal(P({ ...base, selectedId: null, hasActiveSession: false }), false, 'selectedId=null（新建态）→ 不占位');
  assert.equal(P({ ...base, totalSessions: 0, hasActiveSession: false }), false, '空工作台 → 不占位');
  assert.equal(P({ ...base, loading: true }), false, '加载中 → 不占位');
  assert.equal(P({ ...base, hasActiveSession: false }), false, '会话详情不在手 → 不占位');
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

  // ②-4 selectedId=null：落地页优先，占位不抢。
  controller = fakeController({ sessions: [session], visibleSessions: [], selectedId: null, activeSession: null, query: 'zzz' });
  const landingTypes = typesOf(renderPage({ active: true }));
  assert.ok(landingTypes.includes('WorkbenchLanding'), 'selectedId=null：保持新建/落地页');
  assert.ok(!landingTypes.includes('FilteredOutMain'), 'selectedId=null：占位不抢');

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
  const clearButton = noticeNodes.find((node) => node.type === 'button');
  assert.ok(clearButton, '占位必须有清空按钮');
  assert.equal(clearButton.props.type, 'button', '清空是原生 button（Tab 可达、Enter/Space 触发）');
  assert.equal(clearButton.props['data-testid'], 'wb-main-clear-filter', '清空按钮 testid 可定位');
  assert.equal(clearButton.children[0], 'localWb4.rail.clearSearch', '有搜索词时按钮文案=清空搜索');
  clearButton.props.onClick();
  assert.equal(cleared, 1, '点击清空触发回调');
  const filterNotice = workbench.FilteredOutMain({ query: '', onClear() {} });
  assert.equal(walk(filterNotice).find((node) => node.type === 'button').children[0], 'localWb4.rail.clearFilter', '只有筛选时按钮文案=重置筛选');

  // ②-9 WB-03：760 rail 离屏且列表加载失败 → 主区错误块替代首启落地页，重试可用。
  let retried = 0;
  const loadError = workbench.MainLoadError({ onRetry: () => { retried += 1; } });
  assert.equal(loadError.props.role, 'alert', 'WB-03：主区加载失败用 role=alert');
  assert.equal(loadError.props['data-testid'], 'wb-main-load-error', 'WB-03：主区错误块 testid 可定位');
  const loadErrorNodes = walk(loadError);
  assert.equal(loadErrorNodes.find((node) => node.type === 'strong').children[0], 'localWb4.main.loadErrorTitle', 'WB-03：错误标题走双语键');
  const loadErrorParas = loadErrorNodes.filter((node) => node.type === 'p').map((node) => node.children[0]);
  assert.deepEqual(loadErrorParas, ['localWb4.rail.loadFailed', 'localWb4.main.loadErrorBody'], 'WB-03：错误正文与提示走双语键');
  const retryBtn = loadErrorNodes.find((node) => node.type === 'button');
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
    useEffect() {},
  };
  react.default = react;

  function Icon() { return null; }
  const sessions = [
    { id: 's1', title: '运行中', goal: '运行中', status: 'running', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', steps: [], approvals: [] },
    { id: 's2', title: '失败中', goal: '失败中', status: 'failed', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', steps: [], approvals: [] },
    { id: 's3', title: '已完成', goal: '已完成', status: 'succeeded', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', steps: [], approvals: [] },
  ];
  const rail = loadTsModule(resolve(here, 'components', 'SessionRail.tsx'), {
    react,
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
    statusFilter: 'all', onStatusFilterChange() {},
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
  const toolbar = nodes.find((node) => node.props?.className === 'wb-status-filter');
  assert.equal(toolbar.props.role, 'toolbar', '筛选组是 toolbar（不是 tablist，避免嵌套）');

  // ③-4 EmptyRail / 搜索零命中：不被 roving 逻辑破坏（仍然渲染各自空态）。
  const firstRun = walk(renderRail({ sessions: [], selectedId: null, emptyRail: true }));
  assert.ok(firstRun.some((node) => node.props?.['data-testid'] === 'wb-rail-empty-first'), '首启空态 EmptyRail 保留');
  assert.equal(firstRun.filter((node) => typeof node.props?.className === 'string' && node.props.className.includes('wb-session-main')).length, 0, '首启空态没有会话 Tab 站');
  const noMatch = walk(renderRail({ sessions: [], selectedId: null, query: 'zzz' }));
  assert.ok(noMatch.some((node) => node.props?.['data-testid'] === 'wb-rail-no-match'), '搜索零命中 RailEmptyState 保留');
  // WB-14：无搜索/无筛选且无会话（含删除最后一个）→「暂无会话」+ 新建入口，不显示 no-match。
  let emptyNewClicks = 0;
  const deletedLast = walk(renderRail({ sessions: [], selectedId: null, onNewSession: () => { emptyNewClicks += 1; } }));
  assert.ok(deletedLast.some((node) => node.props?.['data-testid'] === 'wb-rail-empty-session'), 'WB-14：无会话显示「暂无会话」空态');
  assert.ok(!deletedLast.some((node) => node.props?.['data-testid'] === 'wb-rail-no-match'), 'WB-14：无筛选时不得显示「没有匹配的会话」');
  assert.ok(deletedLast.some((node) => typeof node.props?.className === 'string' && node.props.className.includes('wb-rail-empty')), 'WB-14：空态容器在位');
  const emptyNew = deletedLast.find((node) => node.props?.['data-testid'] === 'wb-rail-empty-new');
  assert.ok(emptyNew, 'WB-14：空态提供新建入口');
  emptyNew.props.onClick();
  assert.equal(emptyNewClicks, 1, 'WB-14：新建入口可点击');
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
  assert.ok(deletedTree.some((node) => typeof node.props?.className === 'string' && node.props.className.includes('wb-deleted-badge')), 'WB-15：已删除行显示徽标');

  // WB-19：Shift+F10（event.key=F10）+ 普通 F10 / ContextMenu 都打开菜单并聚焦首项。
  const f10Tree = renderRail();
  const f10Main = walk(f10Tree).find((node) => typeof node.props?.className === 'string'
    && node.props.className.includes('wb-session-main') && node.props.tabIndex === 0);
  for (const [key, shiftKey] of [['F10', true], ['F10', false], ['ContextMenu', false]]) {
    let opened = false;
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
    opened = details.open;
    assert.equal(opened, true, `WB-19：${key}${shiftKey ? '+Shift' : ''} 打开行菜单`);
    assert.equal(focused, 1, `WB-19：${key}${shiftKey ? '+Shift' : ''} 聚焦菜单首项`);
    assert.equal(prevented, 1, `WB-19：${key}${shiftKey ? '+Shift' : ''} 阻止默认行为`);
  }

  // WB-04：菜单项点击后 details 关闭（删除确认/恢复不再被菜单压住）。
  const actionTree = renderRail({ sessions: [deletedSession], selectedId: 's2' });
  const restoreButton = walk(actionTree).find((node) => node.type === 'button' && node.children?.[0] === 'localWb3.session.restore');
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
  const alerts = walk(loadErrorTree).filter((node) => typeof node.props?.className === 'string' && node.props.className.includes('wb-alert'));
  assert.equal(alerts.length, 1, 'EN-03：rail 两张错误卡必须去重为一张');
  const loadErrorText = flattenText(alerts[0]);
  assert.ok(loadErrorText.includes('localWb4.rail.loadFailedBoth'), 'EN-03：失败卡必须走双语键渲染');
  assert.ok(!loadErrorText.includes('local_agent_failed'), 'EN-03：不得暴露 local_agent_failed 内部码');
  assert.ok(walk(loadErrorTree).some((node) => node.props?.['data-testid'] === 'wb-provider-retry'), 'EN-03：重试按钮必须可用');

  // ③-6 WB-02/WB-05 布局回归的静态判据（真实几何由 wb-fixes-probe.cjs 断言）。
  const css = readFileSync(resolve(here, '..', 'styles', 'local-workbench.css'), 'utf8');
  assert.match(css, /\.wb-session-row\.is-menu-open\s*\{[^}]*z-index/, 'WB-05：菜单打开行必须提升 z-index');
  assert.doesNotMatch(css, /\.wb-session-row\.is-deleted\s*\{\s*opacity/, 'WB-05：已删除行不得整行 opacity 形成 stacking context');
  const paneSrc = readFileSync(resolve(here, 'components', 'ConversationPane.tsx'), 'utf8');
  assert.match(paneSrc, /APPROVAL_TOP_SAFE_GAP\s*=\s*24/, 'WB-02：审批卡顶部安全距离常量必须为 24px');

  console.log('CR10-01/03 会话列表 roving 自检: 纯函数/唯一 Tab 站/aria-current/菜单退出 Tab 序/空态 通过');
}

// ── ④ R13 对话区滚动锚点：CV-01/03/04/05/08 纯函数真执行 ───────────────────
{
  const S = loadTsModule(resolve(here, 'conversation', 'scroll-anchors.ts'));

  assert.equal(S.jumpLatestText(0, '回到最新', (n) => `${n} 条新消息`), '回到最新', 'CV-03：无新消息只显示「回到最新」');
  assert.equal(S.jumpLatestText(3, '回到最新', (n) => `${n} 条新消息`), '回到最新 · 3 条新消息', 'CV-03：有 newCount 追加条数');

  const approvals = [
    { key: 'a1', status: 'pending', title: 'p', detail: '', createdAt: '2026-01-01T00:00:00.000Z' },
    { key: 'a2', status: 'granted', title: 'g', detail: '', createdAt: '2026-01-01T00:01:00.000Z' },
    { key: 'a3', status: 'denied', title: 'd', detail: '', createdAt: '2026-01-01T00:02:00.000Z' },
  ];
  assert.deepEqual(S.decidedApprovalsOf(approvals).map((item) => item.key), ['a2', 'a3'], 'CV-05：只取 granted/denied 且保持顺序');
  assert.deepEqual(S.decidedApprovalsOf(null), [], 'CV-05：缺省审批数组安全为空');

  assert.equal(S.decidedSummaryText('已处理', '审批', 2), '已处理审批（2）', 'CV-05：中文折叠标题');
  assert.equal(S.decidedSummaryText('Decided', 'Approvals', 3), 'Decided Approvals(3)', 'CV-05：英文折叠标题');

  const viewport = { top: 100, bottom: 471, height: 371 };
  assert.equal(S.keepCardVisibleDelta({ top: 120, bottom: 375, height: 255 }, viewport), 0, 'CV-08：卡片完整可见不位移');
  assert.equal(S.keepCardVisibleDelta({ top: 444, bottom: 699, height: 255 }, viewport), 240, 'CV-08：卡片底部被裁时向下补 240px');
  assert.equal(S.keepCardVisibleDelta({ top: 90, bottom: 345, height: 255 }, viewport), -18, 'CV-08：卡片顶部越界时向上补 18px');
  assert.equal(S.keepCardVisibleDelta({ top: 120, bottom: 620, height: 500 }, viewport), 12, 'CV-08：卡片高于视口时顶部对齐');
  assert.equal(S.keepCardVisibleDelta({ top: 100, bottom: 100, height: 0 }, viewport), 0, 'CV-08：无卡片不产生位移');

  assert.equal(S.executionRevealDelta({ top: 200, bottom: 250, height: 50 }, viewport), 0, 'CV-04：首条工具行完整可见不滚动');
  assert.equal(S.executionRevealDelta({ top: 430, bottom: 480, height: 50 }, viewport), 17, 'CV-04：行底被裁时最小上移 17px');
  assert.equal(S.executionRevealDelta({ top: 600, bottom: 650, height: 50 }, viewport), 187, 'CV-04：行在视口下方时滚到行底露出');
  assert.equal(S.executionRevealDelta(null, viewport), 0, 'CV-04：没有工具行不滚动');

  assert.equal(S.shouldAnchorFailureFirstScreen('failed', '', 's1'), true, 'CV-01：failed 首次进入锚定顶部');
  assert.equal(S.shouldAnchorFailureFirstScreen('failed', 's1', 's1'), false, 'CV-01：同会话回填不重复锚定');
  assert.equal(S.shouldAnchorFailureFirstScreen('succeeded', '', 's1'), false, 'CV-01：成功态保持滚到底');
  assert.equal(S.shouldAnchorFailureFirstScreen('running', '', 's1'), false, 'CV-01：运行态保持滚到底');

  console.log('R13 对话区滚动锚点自检: CV-01/03/04/05/08 纯函数 19 断言通过');
}

// ── ⑤ R14 对话区消息分段：CV-11 纯函数真执行 ───────────────────────────────
{
  // 组件模块需要的最小 React 替身：本段只直调纯函数 / 无 hooks 的 MessageText。
  const react = {
    __esModule: true,
    createElement(type, props, ...children) {
      return {
        type: typeof type === 'function' ? (type.name || 'component') : String(type),
        props: props || {},
        children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
      };
    },
    Fragment: Symbol.for('wb-ux.Fragment'),
    useState(init) { return [typeof init === 'function' ? init() : init, () => {}]; },
    useRef(value) { return { current: value }; },
  };
  react.default = react;
  const step = loadTsModule(resolve(here, 'components', 'ConversationStep.tsx'), {
    react,
    '../../components/Icon': { __esModule: true, default: () => null },
    '../view-model': { formatClock: () => '' },
    './shared': { t: (key) => key },
    '../texts': { lt: (key) => key },
  });
  const segment = step.segmentMessageText;
  const types = (segments) => segments.map((s) => s.type);
  const textOf = (segments) => segments.filter((s) => s.type === 'text').map((s) => s.text).join('');

  // ① fenced code：语言放 data-lang，代码保留换行，围栏标记不泄漏到文本。
  const fenced = segment('执行：\n```bash\nset -euo pipefail\necho ok\n```\n完成');
  assert.deepEqual(types(fenced), ['text', 'code', 'text'], 'CV-11：fenced code 切出独立块');
  assert.equal(fenced[1].lang, 'bash', 'CV-11：lang 记录为 bash');
  assert.equal(fenced[1].text, 'set -euo pipefail\necho ok', 'CV-11：代码块保留换行且不含围栏');
  assert.ok(!textOf(fenced).includes('```'), 'CV-11：正文文本不再出现字面反引号围栏');

  // ② 未闭合围栏按代码块处理（不整段吞成 HTML，纯文本仍是 React 转义）。
  const unclosed = segment('```js\nconst a = 1;');
  assert.deepEqual(types(unclosed), ['code'], 'CV-11：未闭合围栏也走代码块');
  assert.equal(unclosed[0].lang, 'js', 'CV-11：未闭合围栏保留 lang');

  // ③ 行内 code：仅配对反引号才成为 inlineCode，未配对按普通文本保留。
  const inline = segment('运行 `npm run typecheck:renderer` 后检查');
  assert.deepEqual(types(inline), ['text', 'inlineCode', 'text'], 'CV-11：行内 code 单独成段');
  assert.equal(inline[1].text, 'npm run typecheck:renderer', 'CV-11：行内 code 内容完整');
  const unmatched = segment('半个 ` 反引号');
  assert.equal(textOf(unmatched), '半个 ` 反引号', 'CV-11：未配对反引号原样保留');

  // ④ URL：http/https 自动成 url 段，尾随中英文标点留在文本。
  const linked = segment('文档 https://example.com/a?b=1&c=2。以及 http://127.0.0.1:9/x');
  const links = linked.filter((s) => s.type === 'url');
  assert.equal(links.length, 2, 'CV-11：两条 URL 都识别');
  assert.equal(links[0].href, 'https://example.com/a?b=1&c=2', 'CV-11：URL 尾随中文句号不并入 URL');
  assert.equal(links[1].href, 'http://127.0.0.1:9/x', 'CV-11：http URL 也识别');
  assert.ok(linked.some((s) => s.type === 'text' && s.text.includes('。')), 'CV-11：标点保留在文本段');

  // ⑤ 普通文本：换行/制表符原样保留，HTML 片段不解析、不丢字符。
  const plain = segment('第一行\n第二行\t缩进\n<b>不是粗体</b> & <script>alert(1)</script>');
  assert.equal(textOf(plain), '第一行\n第二行\t缩进\n<b>不是粗体</b> & <script>alert(1)</script>',
    'CV-11：普通文本逐字保留（无 innerHTML 解析）');

  // ⑥ 渲染层：pre > code[data-lang]、inline code、URL title 文本（渲染层禁导航）。
  const tree = step.MessageText({ text: '前 `x` https://example.com/p\n```bash\nls -la\n```' });
  assert.equal(tree.props.className, 'wb-msg-text', 'CV-11：消息文本容器不再是单个 p');
  const nodes = [];
  (function walk(node) {
    if (!node || typeof node !== 'object') return;
    nodes.push(node);
    for (const child of node.children || []) walk(child);
  })(tree);
  const pre = nodes.find((n) => n.type === 'pre');
  assert.ok(pre && pre.props.className === 'wb-msg-code', 'CV-11：代码块渲染为 pre.wb-msg-code');
  const code = nodes.find((n) => n.type === 'code' && n.props['data-lang'] === 'bash');
  assert.equal(code.children[0], 'ls -la', 'CV-11：pre 内 code 带 data-lang 并保留代码');
  assert.equal(nodes.filter((n) => n.type === 'code' && n.props.className === 'wb-msg-inline-code').length, 1, 'CV-11：行内 code 渲染为 code');
  const urlNode = nodes.find((n) => n.type === 'span' && n.props.className === 'wb-msg-url');
  assert.equal(urlNode.props.title, 'https://example.com/p', 'CV-11：URL 文本带 title 提示');
  assert.equal(urlNode.props['data-url'], 'https://example.com/p', 'CV-11：URL 原文可读取/复制');
  assert.equal(nodes.filter((n) => n.type === 'a').length, 0, 'CV-11：渲染层不走 <a>（R102-A1/D 禁导航）');

  // CV-12：idle + 0 步不出标题气泡；非 idle / 有历史步骤时 fallback 不变。
  const sessionOf = (status, steps = [], goal = '新会话（空）') => ({ status, steps, goal });
  assert.deepEqual(step.conversationTurns(sessionOf('idle')), [], 'CV-12：idle 0 步不再用标题造用户消息');
  const failedTurns = step.conversationTurns(sessionOf('failed'));
  assert.equal(failedTurns.length, 1, 'CV-12：failed 0 步仍保留标题 fallback');
  assert.equal(failedTurns[0].role, 'user', 'CV-12：failed fallback 仍是用户轮次');
  assert.equal(step.conversationTurns(sessionOf('running'))[0].step.summary, '新会话（空）', 'CV-12：running 0 步 fallback 不变');
  assert.equal(step.conversationTurns(sessionOf('idle', [
    { seq: 2, kind: 'assistant', summary: '已有回复', timestamp: '' },
  ]))[0].step.summary, '已有回复', 'CV-12：idle 有历史步骤时照常出消息');
  assert.equal(step.conversationTurns(sessionOf('idle', [
    { seq: 2, kind: 'tool', summary: '工具', timestamp: '' },
  ])).length, 1, 'CV-12：idle 有历史工具步骤时仍保留标题 fallback');

  console.log('R14 消息分段/空轮次自检: CV-11 fenced/inline/URL/转义/渲染 + CV-12 idle 边界通过');
}

// ── R15 LV-03 / ST-04：日志查看器判据真执行 ───────────────────────────────
// 真执行两个组件模块导出的纯函数（TSX 内存转 CJS、依赖显式注入）；DOM 焦点链与
// scrollWidth 由 artifacts/verification/client-ui-r15/lv-03-st-04-probe.cjs 真机断言。
{
  const reactStub = {
    memo: (fn) => fn,
    useCallback: (fn) => fn,
    useEffect: () => {},
    useMemo: (fn) => fn(),
    useRef: (v) => ({ current: v }),
    useState: (v) => [v, () => {}],
    useId: () => 'stub-id',
    createElement: () => null,
    Fragment: Symbol('Fragment'),
  };
  const i18nStub = {
    createCfgTexts: () => (key) => key,
    resolveRendererLocale: () => 'zh',
  };
  const iconStub = { __esModule: true, default: () => null };
  const viewer = loadTsModule(resolve(here, '../components/LogViewer.tsx'), {
    react: reactStub,
    'react-dom': { createPortal: () => null },
    './Icon': iconStub,
    './LogLineList': { __esModule: true, default: () => null },
    '../i18n': i18nStub,
  });
  const list = loadTsModule(resolve(here, '../components/LogLineList.tsx'), {
    react: reactStub,
    './Icon': iconStub,
    './HighlightText': { __esModule: true, default: () => null },
    './FormattedLogText': { __esModule: true, default: () => null, extractLineTrace: () => null },
    '../i18n': i18nStub,
  });

  // LV-03 判据：2 屏宽、5000 字行、窄窗缩放与无 DOM 兜底边界。
  const longLine = 'x'.repeat(5000);
  assert.equal(viewer.AUTO_WRAP_VIEWPORTS, 2, 'LV-03：超长行判据必须是 2 屏宽');
  assert.equal(viewer.isOverlongLogLine(longLine, 1440), true, 'LV-03：5000 字行 @1440 默认折行');
  assert.equal(viewer.isOverlongLogLine('x'.repeat(80), 1440), false, 'LV-03：短行不触发自动折行');
  assert.equal(viewer.isOverlongLogLine('x'.repeat(200), 760), true, 'LV-03：760 窄窗 200 字超 2 屏');
  assert.equal(viewer.isOverlongLogLine('x'.repeat(100), 760), false, 'LV-03：100 字 @760 未超 2 屏');
  assert.equal(viewer.isOverlongLogLine('x'.repeat(380), 0), true, 'LV-03：无 DOM 时 380 字兜底为真');
  assert.equal(viewer.isOverlongLogLine('x'.repeat(379), 0), false, 'LV-03：379 字兜底边界为假');

  // ST-04 roving 纯函数：方向键/Home/End 与越界钳制，非导航键交还容器。
  const move = list.rovingToolIndex;
  assert.equal(move('ArrowDown', 0, 4), 1, 'ST-04：ArrowDown 下一个工具');
  assert.equal(move('ArrowDown', 3, 4), 0, 'ST-04：末尾 ArrowDown 回环到首工具');
  assert.equal(move('ArrowUp', 0, 4), 3, 'ST-04：首工具 ArrowUp 回环到末尾');
  assert.equal(move('ArrowUp', 2, 4), 1, 'ST-04：ArrowUp 上一个工具');
  assert.equal(move('Home', 2, 4), 0, 'ST-04：Home 到首工具');
  assert.equal(move('End', 1, 4), 3, 'ST-04：End 到末工具');
  assert.equal(move('Tab', 1, 4), null, 'ST-04：非导航键不吞（交还容器）');
  assert.equal(move('ArrowDown', 0, 0), null, 'ST-04：0 工具时无移动');
  assert.equal(move('ArrowDown', 99, 4), 0, 'ST-04：越界 current 钳制后回环');

  // 接线锚点：纯函数存在还不够，必须真接到 tabIndex/onKeyDown 与折行容器上。
  const listSrc = readFileSync(resolve(here, '../components/LogLineList.tsx'), 'utf8');
  const viewerSrc = readFileSync(resolve(here, '../components/LogViewer.tsx'), 'utf8');
  const cssSrc = readFileSync(resolve(here, '../styles/components.css'), 'utf8');
  assert.equal(
    (listSrc.match(/tabIndex=\{[^}]*rovingIdx[^}]*\? 0 : -1\}/g) || []).length,
    2,
    'ST-04：打开/复制两个行工具都必须接 roving tabIndex',
  );
  assert.equal(
    (listSrc.match(/onKeyDown=\{\(e\) => onToolKeyDown\(e,/g) || []).length,
    2,
    'ST-04：两个行工具都必须接方向键处理',
  );
  assert.ok(viewerSrc.includes('useAutoWrap(displayed, containerRef)'), 'LV-03：查看器必须调用自动折行 hook');
  assert.ok(viewerSrc.includes('new ResizeObserver(measure)'), 'LV-03：必须随内容区宽度重算判据');
  assert.ok(viewerSrc.includes('log-fs-autowrap'), 'LV-03：工具行必须渲染可见提示');
  assert.match(
    cssSrc,
    /\.log-viewer\.wrap\s*\{[^}]*white-space:\s*pre-wrap[^}]*overflow-wrap:\s*anywhere/s,
    'LV-03：wrap 模式必须 anywhere 断长词',
  );

  console.log('R15 LV-03/ST-04 日志查看器自检: 判据 7 + roving 9 + 接线 7 断言通过');
}

// ── ③ R385 WB-01：Inspector 5 Tab IA / 执行 StepRow / 产物聚合 ─────────────
{
  // 独立 React stub：记录 hook 槽位，支持 setState 后重新调用组件函数。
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
    Fragment: Symbol.for('wb-ux.inspector.Fragment'),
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
    useEffect() {},
    useCallback(fn) { return fn; },
  };
  react.default = react;

  function render(Comp, props) { cursor = 0; return Comp(props); }
  function walk(node, out = []) {
    if (!node || typeof node !== 'object') return out;
    out.push(node);
    (node.children || []).forEach((child) => walk(child, out));
    return out;
  }
  function byTestId(tree, id) { return walk(tree).filter((n) => n.props?.['data-testid'] === id); }
  function byType(tree, name) { return walk(tree).filter((n) => n.type === name); }
  function textOf(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node === 'object') return textOf(node.children);
    return '';
  }

  const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
  /** 与 texts-context.ctxNumber 同口径：千分位，缺值「—」。 */
  const ctxNumberStub = (value) => (typeof value === 'number' && Number.isFinite(value)
    ? value.toLocaleString('en-US')
    : '—');
  const IconStub = { __esModule: true, default: () => createElement('span', null) };
  const vm = loadTsModule(resolve(here, 'view-model.ts'), { './types': { RELAY_MODEL_ID: '__relay__' }, './context-budget': loadTsModule(resolve(here, 'context-budget.ts')) });

  const steps = [
    { seq: 1, kind: 'user', summary: '请执行任务', timestamp: '2026-12-13T00:00:00.000Z' },
    { seq: 2, kind: 'assistant', summary: '开始执行', timestamp: '2026-12-13T00:00:01.000Z', detail: '先读取文件。' },
    { seq: 3, kind: 'tool', summary: '读取 build.log', timestamp: '2026-12-13T00:00:02.000Z', toolName: 'local.read', toolPart: { tool: 'local.read', status: 'error', input: '{"path":"build.log"}', output: 'line1\nline2\n'.repeat(400), outputTruncated: true } },
    { seq: 4, kind: 'file', summary: '写入 docs/a.md', timestamp: '2026-12-13T00:00:03.000Z' },
    { seq: 5, kind: 'verify', summary: '校验通过', timestamp: '2026-12-13T00:00:04.000Z' },
    { seq: 6, kind: 'system', summary: '运行结束', timestamp: '2026-12-13T00:00:05.000Z' },
  ];
  const session = {
    id: 's-exec', title: '执行会话', goal: '执行', workspaceRoot: '/tmp/w', status: 'running',
    createdAt: '2026-12-13T00:00:00.000Z', updatedAt: '2026-12-13T00:01:00.000Z', model: 'm',
    steps, approvals: [],
  };

  // ③-1 执行 Tab：渐进 StepRow（首屏 60）、汇总、空态、200 步首屏 60。
  {
    const execution = loadTsModule(resolve(here, 'components/SessionInspectorExecution.tsx'), {
      react,
      './shared': {
        t: T,
        StepRow: function StepRow() { return null; },
      },
      '../texts': { lt: T },
      '../types': {},
    });
    const Execution = execution.default;

    const tree = render(Execution, { activeSession: session });
    assert.equal(byTestId(tree, 'inspector-execution-list').length, 1, '执行 Tab 必须渲染步骤列表');
    const rows = byType(tree, 'StepRow');
    assert.equal(rows.length, 6, '执行 Tab 必须渲染 steps 全量（6 步）');
    assert.deepEqual(rows.map((row) => row.props.step.kind),
      ['user', 'assistant', 'tool', 'file', 'verify', 'system'], 'assistant/tool/file/verify/system 步骤都必须交给 StepRow');
    assert.ok(rows.every((row) => row.props.sessionId === 's-exec'), 'StepRow 必须带 activeSession.id');
    assert.ok(rows.every((row) => row.props.actions === undefined), '执行 Tab 的 StepRow 必须只读（无 StepActionMenu）');
    assert.equal(textOf(byTestId(tree, 'inspector-execution-total')[0]), T('localWb4.inspector.execution.total', 6), '汇总：共 6 步');
    assert.equal(textOf(byTestId(tree, 'inspector-execution-tools')[0]), T('localWb4.inspector.execution.tools', 1), '汇总：工具 1 次');
    assert.equal(textOf(byTestId(tree, 'inspector-execution-failed')[0]), T('localWb4.inspector.execution.failed', 1), '汇总：失败 1 步');
    assert.equal(textOf(byTestId(tree, 'inspector-execution-running')[0]), T('localWb4.inspector.execution.running'), 'running 会话必须显示「执行中」');

    const emptyTree = render(Execution, { activeSession: { ...session, steps: [] } });
    assert.equal(byTestId(emptyTree, 'inspector-execution-empty').length, 1, '空 steps 必须显示执行空态');
    assert.equal(byTestId(emptyTree, 'inspector-execution-list').length, 0, '空 steps 不得渲染步骤列表');

    const stressSteps = Array.from({ length: 200 }, (_, i) => ({
      seq: i + 1, kind: 'tool', summary: `工具 ${i + 1}`, timestamp: '2026-12-13T00:00:00.000Z',
      toolPart: { tool: 'local.read', status: 'ok', output: `out ${i + 1}` },
    }));
    const stressTree = render(Execution, { activeSession: { ...session, steps: stressSteps } });
    assert.equal(byType(stressTree, 'StepRow').length, 60, '200 步会话首屏只渲染 60 个 StepRow（PERF-03 渐进渲染）');
  }

  // ③-2 产物 Tab：聚合去重、最多 50、定位按钮与禁用原因、空态。
  {
    const artifacts = loadTsModule(resolve(here, 'components/SessionInspectorArtifacts.tsx'), {
      react,
      '../../components/Icon': IconStub,
      '../texts': { lt: T },
      '../texts-result': { tResult: T },
      '../types': {},
    });
    const artifactSteps = [
      { seq: 1, kind: 'assistant', summary: '完成', timestamp: '2026-12-13T00:00:00.000Z', writtenFiles: ['out/a.md', 'out/b.md'] },
      { seq: 2, kind: 'tool', summary: '写入', timestamp: '2026-12-13T00:00:01.000Z', toolPart: { tool: 'local.write', status: 'ok', writtenFiles: ['out/b.md', 'out/c.md'] } },
      { seq: 3, kind: 'assistant', summary: '补记', timestamp: '2026-12-13T00:00:02.000Z', writtenFiles: ['out/a.md', 'out/d.md'] },
    ];
    assert.deepEqual(artifacts.aggregateArtifacts(artifactSteps), ['out/a.md', 'out/b.md', 'out/c.md', 'out/d.md'],
      '产物必须聚合 step/toolPart 两层 writtenFiles 并按首次出现去重');
    const many = [{ seq: 1, kind: 'assistant', summary: '多产物', timestamp: 'x', writtenFiles: Array.from({ length: 60 }, (_, i) => `f/${i}.txt`) }];
    assert.equal(artifacts.aggregateArtifacts(many).length, 50, '产物最多 50 条');
    const unsafe = [{ seq: 1, kind: 'assistant', summary: '异常产物', timestamp: 'x', writtenFiles: ['/etc/passwd', '..\\secret', 'https://x/y', 'C:\\x', 'out/ok.md'] }];
    assert.deepEqual(artifacts.aggregateArtifacts(unsafe), ['out/ok.md'], '产物白名单拒绝绝对路径/盘符/协议/.. 段');

    const Artifacts = artifacts.default;
    const locateCalls = [];
    const tree = render(Artifacts, {
      activeSession: { ...session, steps: artifactSteps },
      revealReady: true,
      revealFeedback: null,
      onReveal: (path) => locateCalls.push(path),
    });
    const rows = byTestId(tree, 'inspector-artifact-row');
    assert.equal(rows.length, 4, '产物列表按路径列出 4 项');
    assert.equal(textOf(byTestId(tree, 'inspector-artifacts-count')[0]), T('localWb4.inspector.artifacts.count', 4), '产物计数徽标显示 4');
    assert.deepEqual(rows.map((row) => row.props['data-path']), ['out/a.md', 'out/b.md', 'out/c.md', 'out/d.md'], '产物路径顺序稳定');
    const buttons = byTestId(tree, 'inspector-artifact-locate');
    assert.equal(buttons.length, 4, '每条产物都要有定位按钮');
    assert.equal(buttons[0].props.disabled, false, '定位桥可用时按钮可点');
    buttons[0].props.onClick();
    assert.deepEqual(locateCalls, ['out/a.md'], '定位按钮复用 onReveal(路径)');

    const disabledTree = render(Artifacts, {
      activeSession: { ...session, steps: artifactSteps }, revealReady: false, revealFeedback: null, onReveal: () => {},
    });
    const disabled = byTestId(disabledTree, 'inspector-artifact-locate')[0];
    assert.equal(disabled.props.disabled, true, '定位桥不可用时按钮必须禁用');
    assert.equal(disabled.props.title, T('result.files.noBridge'), '禁用按钮必须用 title 说明原因');

    const emptyTree = render(Artifacts, {
      activeSession: { ...session, steps: [] }, revealReady: true, revealFeedback: null, onReveal: () => {},
    });
    assert.equal(byTestId(emptyTree, 'inspector-artifacts-empty').length, 1, '无产物必须显示「本会话暂无产物」');
    assert.equal(textOf(byTestId(emptyTree, 'inspector-artifacts-empty')[0]), T('localWb4.inspector.artifacts.empty'), '产物空态文案');
  }

  // ③-3 SessionInspector：5 Tab 顺序、aria 关联、方向键循环、执行/产物懒挂载。
  {
    const InspectorModule = loadTsModule(resolve(here, 'components/SessionInspector.tsx'), {
      react,
      '../../components/Icon': IconStub,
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
      '../texts-context': { tCtx: T, ctxNumber: ctxNumberStub, ctxCost: String },
      '../texts-revert': { tRevert: T },
      './useWorkspaceFileContext': { useInjectedContextSnapshot: () => ({ sessionId: null, files: [], totalChars: 0, lastSent: null }) },
      './SessionInspectorExecution': { __esModule: true, default: function SessionInspectorExecution() { return null; } },
      './SessionInspectorArtifacts': { __esModule: true, default: function SessionInspectorArtifacts() { return null; } },
    });
    const Inspector = InspectorModule.default;
    const inspectorProps = {
      activeSession: session,
      approvals: [],
      selectedProvider: null,
      relayReady: false,
      loading: false,
      onOpenConfig: () => {},
      workspaceFiles: [],
      selectedPaths: [],
      filesError: null,
      filesLoading: false,
      filePreview: null,
      previewError: null,
      onToggleFile: () => {},
      onPreviewFile: () => {},
      onRefreshFiles: () => {},
    };

    slots = [];
    let tree = render(Inspector, { ...inspectorProps, initialTab: 'overview' });
    let tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    assert.equal(tabs.length, 5, 'Inspector 必须有 5 个 Tab');
    assert.deepEqual(tabs.map(textOf), [
      'localWb4.inspector.tab.overview',
      'localWb4.inspector.tab.execution',
      'localWb4.inspector.tab.files',
      'localWb4.inspector.tab.artifacts',
      'localWb4.inspector.tab.approvals',
    ], 'Tab 顺序：概览 / 执行 / 文件与改动 / 产物 / 审批与回退');
    assert.equal(walk(tree).filter((node) => node.props?.role === 'tablist').length, 1, '必须有 role=tablist');
    assert.equal(tabs.filter((tab) => tab.props['aria-selected'] === true).length, 1, '同一时刻只能有一个 aria-selected=true');
    const panel = walk(tree).find((node) => node.props?.role === 'tabpanel');
    assert.equal(panel?.props['aria-labelledby'], 'wb-inspector-tab-overview', '面板 aria-labelledby 必须指向当前 Tab');
    assert.equal(tabs[0].props.tabIndex, 0, '当前 Tab 必须可聚焦');
    assert.equal(tabs[1].props.tabIndex, -1, '非当前 Tab 用 roving tabIndex=-1');

    // 方向键循环 + Home/End（复用真实 onKeyDown 逻辑）。
    let focused = null;
    for (const tab of tabs) tab.focus = () => { focused = tab; };
    const press = (key) => {
      const current = walk(tree).filter((node) => node.props?.role === 'tab');
      current.forEach((tab) => { tab.focus = () => { focused = tab; }; });
      const event = {
        key,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        currentTarget: { parentElement: { querySelectorAll: () => current } },
      };
      current.find((tab) => tab.props['aria-selected'] === true).props.onKeyDown(event);
      assert.equal(event.defaultPrevented, true, `${key} 必须 preventDefault`);
      tree = render(Inspector, { ...inspectorProps, initialTab: 'overview' });
    };
    press('ArrowRight');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    assert.equal(tabs[1].props['aria-selected'], true, 'ArrowRight → 执行');
    assert.equal(focused?.props['data-testid'], tabs[1].props['data-testid'], '方向键后焦点落到新 Tab');
    press('ArrowRight');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    assert.equal(tabs[2].props['aria-selected'], true, 'ArrowRight → 文件与改动');
    press('End');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    assert.equal(tabs[4].props['aria-selected'], true, 'End → 审批与回退');
    press('ArrowRight');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    assert.equal(tabs[0].props['aria-selected'], true, '末尾 ArrowRight 回环到概览');
    press('ArrowLeft');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    assert.equal(tabs[4].props['aria-selected'], true, '首端 ArrowLeft 回环到审批与回退');
    press('Home');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    assert.equal(tabs[0].props['aria-selected'], true, 'Home → 概览');

    // 懒挂载：仅当前 Tab 的子组件出现在树里，切走即消失。
    slots = [];
    tree = render(Inspector, { ...inspectorProps, initialTab: 'execution' });
    const executionNode = byType(tree, 'SessionInspectorExecution')[0];
    assert.equal(executionNode === undefined ? 0 : 1, 1, '执行 Tab 打开时挂载执行组件');
    assert.equal(executionNode?.props.activeSession, session, '执行组件必须收到 activeSession');
    assert.equal(byType(tree, 'SessionInspectorArtifacts').length, 0, '其他 Tab 不预渲染产物组件');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    tabs[2].props.onClick();
    tree = render(Inspector, { ...inspectorProps, initialTab: 'execution' });
    assert.equal(byType(tree, 'SessionInspectorExecution').length, 0, '切到文件与改动后执行组件必须卸载');
    assert.equal(byType(tree, 'FilesContent').length, 1, '文件与改动内容正常渲染');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    tabs[3].props.onClick();
    tree = render(Inspector, { ...inspectorProps, initialTab: 'execution' });
    const artifactsNode = byType(tree, 'SessionInspectorArtifacts')[0];
    assert.equal(artifactsNode === undefined ? 0 : 1, 1, '产物 Tab 打开时挂载产物组件');
    assert.equal(artifactsNode?.props.revealReady, true, '产物组件必须收到 revealReady');
    assert.equal(typeof artifactsNode?.props.onReveal, 'function', '产物组件必须收到 onReveal');
    tabs = walk(tree).filter((node) => node.props?.role === 'tab');
    tabs[1].props.onClick();
    tree = render(Inspector, { ...inspectorProps, initialTab: 'execution' });
    assert.equal(byType(tree, 'SessionInspectorExecution').length, 1, '返回执行 Tab 重新挂载且仅一份');
    assert.equal(byType(tree, 'SessionInspectorArtifacts').length, 0, '返回执行 Tab 后产物组件卸载');

    // R386 WB-07/WB-09：二进制预览不渲染正文；预览截断给出「仅显示前 4,000 字符（共 N 字符）」。
    const filesProps = { activeSession: session, workspaceFiles: [], selectedPaths: [], filesError: null, filesLoading: false, previewError: null, onToggleFile: () => {}, onPreviewFile: () => {}, onRefreshFiles: () => {}, onReveal: () => {}, revealReady: false, fileFilter: 'all', onFileFilterChange: () => {}, exportFeedback: null, revealFeedback: null, onExportMarkdown: () => {}, injectedFiles: 0, injectedChars: 0 };
    tree = InspectorModule.FilesContent({ ...filesProps,
      filePreview: { path: 'assets/logo.bin', content: '', size: 209, binary: true, truncated: false, totalChars: 209 } });
    assert.equal(byTestId(tree, 'wb-file-preview-binary').length, 1, 'WB-07：二进制文件必须显示「二进制文件，无法预览」');
    assert.equal(textOf(byTestId(tree, 'wb-file-preview-binary')[0]), T('localWb2.files.binary'), 'WB-07：二进制提示文案');
    assert.equal(textOf(byTestId(tree, 'wb-file-preview-size')[0]), T('localWb2.files.binarySize', '209 B'), 'WB-07：二进制预览必须显示文件大小'); assert.equal(walk(tree).filter((node) => node.type === 'pre').length, 0, 'WB-07：二进制预览不得渲染 <pre> 乱码');

    tree = InspectorModule.FilesContent({ ...filesProps,
      filePreview: { path: 'src/long.ts', content: 'a'.repeat(4000), size: 4101, binary: false, truncated: true, totalChars: 4101 } });
    assert.equal(textOf(byTestId(tree, 'wb-file-preview-truncated')[0]), T('localWb2.files.previewTruncated', '4,101'), 'WB-09：预览截断必须显示总数（千分位）'); assert.equal(walk(tree).filter((node) => node.type === 'pre').length, 1, '文本文件仍渲染 <pre> 正文');

    // R386 WB-10/EN-11：用量千分位 + 汇总；有步骤无 usage 与无步骤文案区分。
    const usageSession = { ...session, steps: [
      { seq: 1, kind: 'user', summary: '开始', timestamp: '2026-12-13T00:00:00.000Z' },
      { seq: 2, kind: 'assistant', summary: '调用模型', timestamp: '2026-12-13T00:00:01.000Z', usage: { promptTokens: 32000, completionTokens: 48000, totalTokens: 80000, costUsd: 0.0123 } },
      { seq: 3, kind: 'tool', summary: '写文件', timestamp: '2026-12-13T00:00:02.000Z' } ] };
    tree = InspectorModule.OverviewContent({ activeSession: usageSession, selectedProvider: null, relayReady: false, onOpenConfig: () => {} });
    assert.equal(textOf(byTestId(tree, 'wb-usage-summary')[0]), T('ctx.usage.summary', '32,000', '48,000', '80,000'), 'WB-10：汇总 token 必须千分位'); assert.match(textOf(byTestId(tree, 'wb-usage-row')[0]), /32,000/, 'WB-10：单步 token 必须千分位');

    const noUsageSession = { ...session, steps: session.steps.slice(0, 3) };
    tree = InspectorModule.OverviewContent({ activeSession: noUsageSession, selectedProvider: null, relayReady: false, onOpenConfig: () => {} });
    assert.equal(textOf(byTestId(tree, 'wb-usage-empty')[0]), T('ctx.usage.noUsage'), 'EN-11：有步骤无 usage → 此步骤未记录用量');
    tree = InspectorModule.OverviewContent({ activeSession: { ...session, steps: [] }, selectedProvider: null, relayReady: false, onOpenConfig: () => {} });
    assert.equal(textOf(byTestId(tree, 'wb-usage-empty')[0]), T('ctx.usage.empty'), 'EN-11：无步骤文案保持「暂无步骤」');

    // R386 WB-07：二进制 diff 走提示分支，不渲染控制字符。
    const sharedMod = loadTsModule(resolve(here, 'components/shared.tsx'), { react,
      '../../i18n': { createCfgTexts: () => T, resolveRendererLocale: () => 'zh' }, '../view-model': vm,
      '../api': { copyConclusionText: async () => ({ ok: true }), hasClipboardBridge: () => false },
      '../texts': { lt: T }, '../texts-result': { tResult: T },
      '../texts-context': { tCtx: T, ctxNumber: ctxNumberStub, ctxCost: String },
      '../texts-revert': { callRevertFile: async () => ({ ok: true }), hasRevertBridge: () => false, revertErrorText: String, rewindFailureText: String, tRevert: T } });
    assert.equal(sharedMod.looksBinaryText('\u0000abc'), true, 'WB-07：含 NUL 判二进制'); assert.equal(sharedMod.looksBinaryText('x'.repeat(90) + '\uFFFD'.repeat(10)), true, 'WB-07：≥10% U+FFFD 判二进制');
    assert.equal(sharedMod.looksBinaryText('x'.repeat(91) + '\uFFFD'.repeat(9)), false, 'WB-07：<10% U+FFFD 仍是文本'); assert.equal(sharedMod.looksBinaryText('ok\n\ttext'), false, 'WB-07：换行/Tab 不算控制字符');
    assert.deepEqual(sharedMod.clipPreviewText('a'.repeat(4101), 4000),
      { content: 'a'.repeat(4000), truncated: true, totalChars: 4101 }, 'WB-09：预览按 4,000 码点截断并记录总数');
    assert.equal(sharedMod.formatFileSize(209), '209 B', 'WB-07：文件大小格式');
    const binaryDiffTree = sharedMod.StepRow({ step: { seq: 9, kind: 'tool', summary: '写入 assets/logo.bin', timestamp: '2026-12-13T00:00:00.000Z', toolPart: { tool: 'edit', status: 'ok', change: { path: 'assets/logo.bin', before: '\u0000' + '\uFFFD'.repeat(200), after: '' } } }, texts: T, sessionId: 's-exec' });
    assert.equal(byTestId(binaryDiffTree, 'diff-binary').length, 1, 'WB-07：二进制 diff 必须显示提示'); assert.equal(walk(binaryDiffTree).some((node) => node.type === 'pre' && /[\u0000\uFFFD]/.test(textOf(node))), false, 'WB-07：二进制 diff 不得渲染控制字符');

    // R386 WB-11：去确认交棒标记存在；无审批时 LocalWorkbench 退回「会话详情」。
    const inspectorSrc = readFileSync(resolve(here, 'components/SessionInspector.tsx'), 'utf8');
    assert.ok(inspectorSrc.includes('skipReturnFocusRef.current = true'), 'WB-11：去确认必须先置跳过焦点归还标记');
    const workbenchSrc = readFileSync(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), 'utf8');
    assert.ok(workbenchSrc.includes("focusApprovalsInTimeline") && workbenchSrc.includes('wb-inspector-toggle'), 'WB-11：无审批时必须退回「会话详情」入口');

    // R386 文案：texts-context 真执行（ctxNumber 千分位 + 中英成对）。
    const ctxTexts = loadTsModule(resolve(here, 'texts-context.ts'), { '../i18n': { getRendererLocale: () => 'zh' } });
    assert.equal(ctxTexts.ctxNumber(32000), '32,000', 'WB-10：ctxNumber 32000 → 32,000'); assert.equal(ctxTexts.ctxNumber(48000), '48,000', 'WB-10：ctxNumber 48000 → 48,000');
    assert.equal(ctxTexts.ctxNumber(undefined), '—', 'WB-10：缺字段保持 —'); assert.equal(ctxTexts.tCtx('ctx.usage.noUsage'), '此步骤未记录用量', 'EN-11：中文无用量文案');

    // R386 EN-09/10：应用空态不渲染表头；两页 loading 首帧用「—」占位而不是 0。
    const appsPageSrc = readFileSync(resolve(here, '..', 'pages', 'AppsPage.tsx'), 'utf8');
    assert.ok(appsPageSrc.includes('loading && apps.length === 0 ? \'—\'') && appsPageSrc.includes('filteredGroups.length > 0 ? ('), 'EN-09/10：应用空态/loading 页头统计接线');
    const historyPageSrc = readFileSync(resolve(here, '..', 'pages', 'HistoryPage.tsx'), 'utf8');
    assert.ok(historyPageSrc.includes('loading && records.length === 0 ? \'—\''), 'EN-10：历史 loading 页头统计占位');

    const cssSrc = readFileSync(resolve(here, '../styles/local-workbench.css'), 'utf8');
    assert.match(cssSrc, /\.wb-inspector-tab\s*\{[^}]*font-size:\s*var\(--fs-xs\)[^}]*white-space:\s*normal/s,
      '5 Tab 在 400px 抽屉内用 11px 字号并允许折行（不横向溢出）');
  }

  console.log('R385 WB-01 Inspector IA 自检: 5 Tab / 执行 StepRow / 产物聚合与定位 / 键盘循环 断言通过');
}
