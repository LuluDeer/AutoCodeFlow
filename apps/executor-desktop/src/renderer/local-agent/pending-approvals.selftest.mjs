/**
 * R391 待审批入口自检：真实执行 texts / 派生纯函数 / WorkbenchHeader 组件树 /
 * LocalWorkbench 组合层接线，覆盖 0/1/3 个待审批会话、删除排除、审批后递减、
 * 点击选中第一个、标题前 3、原生按钮键盘语义与窄屏样式约束。
 *
 * 真机 DOM/布局（1440/1024/760 × 亮暗、Tab/Enter、审批后徽标消失）见
 * artifacts/verification/client-ui-r27/pending-approvals-probe.cjs。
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
    throw new Error(`pending-approvals selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let slots = [];
let cursor = 0;
function resetRender() {
  slots = [];
  cursor = 0;
}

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
  Fragment: Symbol.for('pending-approvals.Fragment'),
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
  useMemo(fn) { return fn(); },
};
react.default = react;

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
const IconStub = { __esModule: true, default: () => null };

// ── ① 文案 zh/en 成对：aria 与 title（前 3 标题）真解析 ───────────────────
{
  let locale = 'zh';
  const texts = loadTsModule(resolve(here, 'texts.ts'), {
    '../i18n': { resolveRendererLocale: () => locale, createCfgTexts: () => T },
  });
  const hadNavigator = typeof globalThis.navigator !== 'undefined';
  if (!hadNavigator) {
    Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true });
  }
  try {
    locale = 'zh';
    assert.equal(texts.lt('localWb4.header.pendingApprovals.aria', 3), '待审批 3 个会话', 'R391：中文 aria 含真实数量');
    assert.equal(texts.lt('localWb4.header.pendingApprovals.title', 3, '甲、乙、丙'), '待审批 3 个会话：甲、乙、丙', 'R391：中文 title 列标题');
    assert.equal(texts.lt('localWb4.header.pendingApprovals.separator'), '、', 'R391：中文标题分隔符');
    locale = 'en';
    assert.equal(texts.lt('localWb4.header.pendingApprovals.aria', 3), '3 sessions awaiting approval', 'R391：英文 aria');
    assert.equal(texts.lt('localWb4.header.pendingApprovals.aria', 1), '1 session awaiting approval', 'R391：英文单数');
    assert.equal(texts.lt('localWb4.header.pendingApprovals.title', 3, 'Alpha, Beta, Gamma'), '3 sessions awaiting approval: Alpha, Beta, Gamma', 'R391：英文 title');
    assert.equal(texts.lt('localWb4.header.pendingApprovals.separator'), ', ', 'R391：英文标题分隔符');
  } finally {
    if (!hadNavigator) delete globalThis.navigator;
  }
}

// ── ② 派生：0/1/3、删除排除、审批后递减 / 全部处理完消失 ──────────────────
let controller = null;
const page = loadTsModule(resolve(here, '..', 'pages', 'LocalWorkbench.tsx'), {
  react,
  'react-dom': { createPortal: (node) => node },
  '../local-agent/api': {
    filterSessionsByStatus: (list, status) => (status === 'all' ? list : list.filter((s) => s.status === status)),
    sendMessage: async () => ({}),
  },
  '../local-agent/view-model': { relaunchRequest: () => null, usageTotalTokensOf: () => null },
  '../local-agent/error-copy': { railLoadErrorKeyOf: () => null },
  '../local-agent/components/shared': {
    setWorkbenchPortal() {},
    t: (key) => key,
    useDialogFocus: () => ({ onKeyDown() {} }),
  },
  '../local-agent/components/SessionRail': { __esModule: true, default: function SessionRail() { return null; } },
  '../local-agent/components/ConversationPane': { __esModule: true, default: function ConversationPane() { return null; } },
  '../local-agent/components/WorkbenchLanding': { __esModule: true, default: function WorkbenchLanding() { return null; } },
  '../local-agent/components/WorkbenchHeader': { __esModule: true, default: function WorkbenchHeader() { return null; } },
  '../local-agent/components/SessionInspector': { __esModule: true, default: function SessionInspector() { return null; } },
  '../local-agent/components/ConnectionPanel': { __esModule: true, default: function ConnectionPanel() { return null; } },
  '../local-agent/components/useLocalWorkbenchController': { useLocalWorkbenchController: () => controller },
  '../local-agent/useWorkbenchAttention': { WORKBENCH_FOCUS_SESSION_EVENT: 'wb-focus-session' },
  '../local-agent/texts': { lt: (key) => key },
  '../components/Icon': IconStub,
});

const mkSession = (id, status, extra = {}) => ({
  id,
  title: `标题 ${id}`,
  goal: `目标 ${id}`,
  workspaceRoot: '/tmp/r391',
  status,
  createdAt: '2026-12-13T00:00:00.000Z',
  updatedAt: '2026-12-13T00:00:00.000Z',
  model: 'qa-model',
  steps: [],
  approvals: [],
  ...extra,
});

assert.deepEqual(page.pendingApprovalSummary([]), { count: 0, titles: [], firstId: null }, 'R391：0 个待审批 → count 0');
assert.deepEqual(
  page.pendingApprovalSummary([mkSession('run', 'running'), mkSession('one', 'waiting_approval')]),
  { count: 1, titles: ['标题 one'], firstId: 'one' },
  'R391：1 个待审批 → count 1',
);
assert.deepEqual(
  page.pendingApprovalSummary([
    mkSession('w1', 'waiting_approval'), mkSession('w2', 'waiting_approval'), mkSession('w3', 'waiting_approval'),
    mkSession('w4', 'waiting_approval'), mkSession('bad', 'failed'), mkSession('done', 'succeeded'),
  ]),
  { count: 4, titles: ['标题 w1', '标题 w2', '标题 w3'], firstId: 'w1' },
  'R391：多个待审批 → count 全量、title 只取前 3',
);
assert.deepEqual(
  page.pendingApprovalSummary([mkSession('deleted', 'waiting_approval', { deletedAt: '2026-12-13T01:00:00.000Z' })]),
  { count: 0, titles: [], firstId: null },
  'R391：已删除/归档的待审批不计数',
);
assert.equal(
  page.pendingApprovalSummary([mkSession('a', 'running'), mkSession('b', 'waiting_approval')]).count,
  1,
  'R391：审批处理后（waiting_approval → running）count 递减',
);
assert.equal(
  page.pendingApprovalSummary([mkSession('a', 'running'), mkSession('b', 'failed')]).count,
  0,
  'R391：全部处理完 count 归零',
);

// ── ③ WorkbenchHeader：0 不渲染，1/3 渲染徽标、aria/title、点击与键盘语义 ──
{
  const Header = loadTsModule(resolve(here, 'components', 'WorkbenchHeader.tsx'), {
    react,
    '../../components/Icon': IconStub,
    '../texts': { lt: T },
    './shared': {},
  }).default;
  const baseProps = {
    connectionText: '在线', connectionTone: 'ok', connectionOpen: false, hasSession: true, busy: false,
    drawer: 'none', railId: 'rail', connectionId: 'conn',
    models: [{ id: 'p1', label: 'Provider One', model: 'model-1' }],
    model: 'p1', relayReady: false, onModelChange: () => {}, usageTotal: 12345,
    onToggleConnection() {}, onNewSession() {}, onOpenConfig() {}, onToggleRail() {},
  };

  const zero = Header({ ...baseProps, pendingApprovals: 0, pendingApprovalTitles: [], onOpenPendingApprovals() {} });
  assert.equal(byTestId(zero, 'wb-pending-approvals').length, 0, 'R391：0 个待审批不渲染入口');

  let opened = 0;
  const one = Header({ ...baseProps, pendingApprovals: 1, pendingApprovalTitles: ['修复登录'], onOpenPendingApprovals: () => { opened += 1; } });
  const oneButton = byTestId(one, 'wb-pending-approvals')[0];
  assert.ok(oneButton, 'R391：1 个待审批渲染入口');
  assert.equal(oneButton.type, 'button', 'R391：入口是原生 button（Tab 可达 / Enter 触发）');
  assert.equal(oneButton.props.type, 'button', 'R391：显式 type=button（不提交表单）');
  assert.equal(oneButton.props.tabIndex, undefined, 'R391：不设置负 tabIndex（键盘可达）');
  assert.equal(oneButton.props['aria-label'], T('localWb4.header.pendingApprovals.aria', 1), 'R391：aria-label 带数量');
  assert.equal(oneButton.props.title, T('localWb4.header.pendingApprovals.title', 1, '修复登录'), 'R391：单个会话 title 含标题');
  assert.equal(textOf(oneButton), '1', 'R391：数字徽标 1');
  oneButton.props.onClick();
  assert.equal(opened, 1, 'R391：点击触发 onOpenPendingApprovals');
  assert.equal(byTestId(one, 'wb-model-select').length, 1, 'R391：模型选择保留');
  assert.equal(byTestId(one, 'wb-header-usage').length, 1, 'R391：token 用量保留');
  assert.equal(byTestId(one, 'wb-connection-status').length, 1, 'R391：连接状态保留');
  assert.equal(byTestId(one, 'wb-new-session').length, 1, 'R391：新任务保留');

  const three = Header({
    ...baseProps,
    pendingApprovals: 3,
    pendingApprovalTitles: ['甲会话', '乙会话', '丙会话', '不该出现'],
    onOpenPendingApprovals() {},
  });
  const threeButton = byTestId(three, 'wb-pending-approvals')[0];
  assert.equal(textOf(threeButton), '3', 'R391：数字徽标 3');
  const threeTitle = threeButton.props.title;
  for (const title of ['甲会话', '乙会话', '丙会话']) assert.ok(threeTitle.includes(title), `R391：title 列出「${title}」`);
  assert.ok(!threeTitle.includes('不该出现'), 'R391：title 最多列前 3 个标题');

  const two = Header({ ...baseProps, pendingApprovals: 2, pendingApprovalTitles: ['甲', '乙'], onOpenPendingApprovals() {} });
  assert.equal(textOf(byTestId(two, 'wb-pending-approvals')[0]), '2', 'R391：审批后 count 递减到 2 同步到徽标');
  assert.equal(byTestId(Header({ ...baseProps, pendingApprovals: 0, onOpenPendingApprovals() {} }), 'wb-pending-approvals').length, 0, 'R391：审批处理完后入口消失');

  const css = readFileSync(resolve(here, '..', 'styles', 'local-workbench.css'), 'utf8');
  assert.match(css, /\.wb-pending-btn\s*\{[^}]*position:\s*relative/s, 'R391：待审批按钮定位上下文（徽标绝对定位）');
  assert.match(css, /\.wb-pending-btn:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--border-focus\)/s, 'R391：键盘焦点环');
  assert.match(css, /\.wb-pending-badge\s*\{[^}]*position:\s*absolute/s, 'R391：数字徽标不额外占窄屏宽度');
  assert.match(css, /\.wb-pending-badge\s*\{[^}]*min-width:\s*14px/s, 'R391：数字徽标最小宽度');
}

// ── ④ LocalWorkbench 接线：count 来自 controller.sessions；点击选中第一个 ──
{
  function fakeController(overrides) {
    const base = {
      bootstrapLoading: false, firstRun: false, drawer: 'none', busy: false,
      sessions: [], visibleSessions: [], selectedId: null, activeSession: null,
      query: '', steps: [], approvals: [],
      ...overrides,
    };
    return new Proxy(base, { get: (target, prop) => (prop in target ? target[prop] : () => {}) });
  }
  const renderPage = () => {
    resetRender();
    return page.default({ active: true });
  };
  const headerOf = (tree) => walk(tree).find((node) => node.type === 'WorkbenchHeader');

  controller = fakeController({
    sessions: [
      mkSession('w1', 'waiting_approval'), mkSession('w2', 'waiting_approval'), mkSession('w3', 'waiting_approval'),
      mkSession('deleted', 'waiting_approval', { deletedAt: '2026-12-13T01:00:00.000Z' }),
      mkSession('run', 'running'),
    ],
    visibleSessions: [],
    selectedId: 'w1',
    activeSession: mkSession('w1', 'waiting_approval'),
  });
  const tree = renderPage();
  const header = headerOf(tree);
  assert.ok(header, 'R391：LocalWorkbench 渲染 WorkbenchHeader');
  assert.equal(header.props.pendingApprovals, 3, 'R391：count 从 controller.sessions 派生（删除项排除）');
  assert.deepEqual(header.props.pendingApprovalTitles, ['标题 w1', '标题 w2', '标题 w3'], 'R391：title 列表前 3');
  assert.equal(typeof header.props.onOpenPendingApprovals, 'function', 'R391：onOpenPendingApprovals 已接线');

  const selected = [];
  controller = fakeController({
    sessions: [mkSession('w1', 'waiting_approval'), mkSession('w2', 'waiting_approval')],
    visibleSessions: [],
    selectedId: 'w2',
    activeSession: mkSession('w2', 'waiting_approval'),
    selectSession: (id) => { selected.push(id); },
  });
  const entry = headerOf(renderPage()).props;
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const focused = [];
  const scrolled = [];
  globalThis.window = {
    requestAnimationFrame(cb) { cb(); return 1; },
    setTimeout(cb) { cb(); return 1; },
  };
  globalThis.document = {
    querySelector(selector) {
      if (selector !== '[data-testid="timeline-approvals"]') return null;
      return {
        scrollIntoView(options) { scrolled.push(options); },
        querySelector() { return { focus() { focused.push('approval'); } }; },
      };
    },
  };
  try {
    entry.onOpenPendingApprovals();
    assert.deepEqual(selected, ['w1'], 'R391：点击入口选中第一个 waiting_approval 会话');
    assert.deepEqual(focused, ['approval'], 'R391：选中后聚焦审批区第一个可用按钮');
    assert.equal(scrolled.length, 1, 'R391：审批区滚入视口');
  } finally {
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
  }

  controller = fakeController({ sessions: [mkSession('run', 'running')], visibleSessions: [], selectedId: null, activeSession: null });
  assert.equal(headerOf(renderPage()).props.pendingApprovals, 0, 'R391：没有待审批会话时传入 count 0');
}

console.log('R391 待审批入口自检: 0/1/3 计数、删除排除、审批递减、渲染/文案/点击/键盘/窄屏样式 通过');
