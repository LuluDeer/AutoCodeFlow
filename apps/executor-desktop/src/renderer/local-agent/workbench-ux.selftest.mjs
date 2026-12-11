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
    useEffect() {},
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
    '../local-agent/view-model': { relaunchRequest: () => null },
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

  // ②-7 占位文案的键在 local-agent/texts.ts（lt 的表，不是 i18n.ts 的 CFG_TEXTS）；
  // 真 lt + zh/en 双侧解析由上面 ① 断言，这里不再重复读表。

  console.log('CR-03 主区占位自检: 判定/分支/组件/文案 通过（真机 DOM 见 artifacts/verification/client-ui-r10/cr03-probe.cjs）');
}
