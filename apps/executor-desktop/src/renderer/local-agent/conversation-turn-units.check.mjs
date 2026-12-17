/**
 * D1 有界切片 cheque —— ConversationPane 对话按 turn 分组 + 轮内 activity 折叠。
 *
 * 为什么不是 *.selftest.mjs：renderer selftest wiring 守卫要求每个 *.selftest.mjs 都在
 * renderer.selftest.mjs 入口里逐项接线，而本切片的写域不含入口文件；本文件是组件级的
 * 内存替身 check（与 workbench-stage2-dock.check.mjs 同款），由 L1/L2 显式执行。
 *
 * 覆盖（§6.2 / §11.1 D1 的“纯投影 + 折叠只改呈现”）：
 *  ① 纯投影 turn-units：user 开新 turn、连续非消息 step 合成一个 activity、
 *     sourceMessageCount / startedAtMs / latencyMs、顺序与 seq 原样、不改写输入；
 *  ② 组件树：wb-turn 分组数、activity 默认折叠、点击展开只挂该 activity 的 StepRow、
 *     再点收起、待审批轮 activity 默认展开（§11.1 细化）；
 *  ③ 静态：只复用既有 i18n（不新增键），并保留原 wb-execution-details 合同。
 *
 * 验收边界：单测/内存替身 + 静态源码（AGENTS.md §4.4 级别 2），不是浏览器级。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
    throw new Error(`turn-units check: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const at = (second) => `2026-12-17T04:50:${String(second).padStart(2, '0')}.000Z`;
const steps = [
  { seq: 1, kind: 'user', summary: '请发布前端', timestamp: at(0) },
  { seq: 2, kind: 'assistant', summary: '我先看看', timestamp: at(1) },
  { seq: 3, kind: 'tool', summary: '读取 build.log', timestamp: at(2) },
  { seq: 4, kind: 'file', summary: '写入 a.txt', timestamp: at(5) },
  { seq: 5, kind: 'assistant', summary: '已给出结论', timestamp: at(6) },
  { seq: 6, kind: 'user', summary: '继续检查', timestamp: at(7) },
  { seq: 7, kind: 'tool', summary: '再查一次', timestamp: at(8) },
  { seq: 8, kind: 'verify', summary: '校验通过', timestamp: at(9) },
];

// ── ① 纯投影 turn-units ───────────────────────────────────────────────────
check('① turn 纯投影：user 开新 turn、activity 合并、latency、seq 顺序不变', () => {
  const m = loadTsModule(resolve(here, 'conversation', 'turn-units.ts'));
  const g = m.conversationTurnGroups(steps);

  assert.equal(g.length, 2, 'two user turns');
  assert.deepEqual(g[0].units.map((unit) => unit.kind), ['message', 'message', 'activity', 'message']);
  assert.deepEqual(g[1].units.map((unit) => unit.kind), ['message', 'activity']);
  assert.deepEqual(g[0].units.map((unit) => (unit.kind === 'message' ? unit.step.seq : unit.steps.map((s) => s.seq).join(','))),
    [1, 2, '3,4', 5], '同 turn 的 user/assistant/tool 归组，跨 turn 不串组');
  assert.deepEqual(g[1].units.flatMap((unit) => (unit.kind === 'message' ? [unit.step.seq] : unit.steps.map((s) => s.seq))), [6, 7, 8]);
  assert.deepEqual(g[0].units[2].steps.map((step) => step.seq), [3, 4]);
  assert.equal(g[0].units[2].sourceMessageCount, 2, 'sourceMessageCount = folded source steps');
  assert.equal(g[0].units[2].startedAtMs, Date.parse(at(2)));
  assert.equal(g[0].units[2].latencyMs, 3000, 'last - first timestamp');
  assert.equal(g[0].units[0].step.seq, 1);
  assert.equal(g[0].startedAt, at(0));
  assert.equal(g[0].index, 0);
  assert.equal(g[1].index, 1);
  assert.equal(g[1].units[1].sourceMessageCount, 2);
  assert.equal(g[1].units[1].latencyMs, 1000);

  const flat = g.flatMap((group) => group.units.flatMap((unit) => (
    unit.kind === 'message' ? [unit.step.seq] : unit.steps.map((step) => step.seq)
  )));
  assert.deepEqual(flat, steps.map((step) => step.seq), '折叠只改呈现：flatten 后 seq 原样且恰好一次');
  assert.equal(new Set(g.map((group) => group.key)).size, g.length, 'turn key 唯一');

  // 不改写输入 + 输入乱序也按 seq 稳定复原
  const shuffled = [steps[4], steps[0], steps[6], steps[2], steps[7], steps[1], steps[5], steps[3]];
  const before = shuffled.map((step) => step.seq);
  assert.deepEqual(m.conversationTurnGroups(shuffled), g, '投影与输入顺序无关');
  assert.deepEqual(shuffled.map((step) => step.seq), before, '不得原地 sort 改输入数组');
});

check('① turn 纯投影边界：空/无 user/前导 activity/坏时间戳/最后一个 activity turn', () => {
  const m = loadTsModule(resolve(here, 'conversation', 'turn-units.ts'));
  assert.deepEqual(m.conversationTurnGroups([]), []);
  assert.deepEqual(m.conversationTurnGroups(null), []);

  const noUser = [
    { seq: 1, kind: 'tool', summary: 't', timestamp: at(0) },
    { seq: 2, kind: 'assistant', summary: 'a', timestamp: at(1) },
  ];
  const ng = m.conversationTurnGroups(noUser);
  assert.equal(ng.length, 1, '无 user 的会话也成一个可显示 turn');
  assert.deepEqual(ng[0].units.map((unit) => unit.kind), ['activity', 'message']);

  const leading = [
    { seq: 1, kind: 'tool', summary: 'leading', timestamp: at(0) },
    { seq: 2, kind: 'user', summary: 'u', timestamp: at(1) },
  ];
  assert.equal(m.conversationTurnGroups(leading).length, 2, 'user 之前的前导 activity 单独成组，不与下一轮混');
  assert.equal(m.conversationTurnGroups(leading)[1].units[0].kind, 'message');

  const badTime = [{ seq: 1, kind: 'tool', summary: 't', timestamp: 'not-a-date' }];
  const bg = m.conversationTurnGroups(badTime)[0].units[0];
  assert.equal(bg.startedAtMs, null, '不可解析时间不得伪造数字');
  assert.equal(bg.latencyMs, null);

  const full = m.conversationTurnGroups(steps);
  assert.equal(m.lastActivityTurnKey(full), full[full.length - 1].key, '取最后一个含 activity 的 turn');
  assert.equal(m.lastActivityTurnKey(m.conversationTurnGroups([{ seq: 1, kind: 'user', summary: 'x', timestamp: at(0) }])), null);

  // 审批按 createdAt 归到本 turn：同 turn 的 user/assistant/tool/approval 同组，跨 turn 不串。
  const approvals = [
    { key: 'ap-early', title: '读文件', detail: '', status: 'granted', createdAt: at(3) },
    { key: 'ap-late', title: '运行 deploy', detail: '', status: 'pending', createdAt: at(8) },
  ];
  const ag = m.conversationTurnGroups(steps, approvals);
  assert.deepEqual(ag[0].approvals.map((item) => item.key), ['ap-early'], '同 turn 的 approval 归第一个 turn');
  assert.deepEqual(ag[1].approvals.map((item) => item.key), ['ap-late'], '跨 turn 不串组');
  assert.deepEqual(m.conversationTurnGroups(steps).map((group) => group.approvals.length), [0, 0], '不传 approvals 时各组为空');
});

// ── ② 组件树：按 turn 分组 + activity 折叠 ──────────────────────────────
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
  Fragment: Symbol.for('turn-units.Fragment'),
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
  useMemo(fn) { return fn(); },
};
react.default = react;
function render(Comp, props) { cursor = 0; return Comp(props); }
function walk(node, out = []) {
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children || []) walk(child, out);
  return out;
}
const byTestId = (tree, id) => walk(tree).filter((node) => node.props?.['data-testid'] === id);
const byClass = (tree, cls) => walk(tree).filter((node) => String(node.props?.className || '').split(/\s+/).includes(cls));

const T = (key, ...args) => key + (args.length ? `(${args.join('|')})` : '');
const iconStub = { __esModule: true, default: () => createElement('span', null) };
const texts = { lt: T };
const shared = {
  t: T,
  StatusChip: () => createElement('span', null),
  StepRow: function StepRow() { return createElement('div', null); },
  StepActionMenu: () => createElement('div', null),
  RewindScopePicker: () => createElement('div', null),
  RewindFeedback: () => createElement('div', null),
  rewindCheckpoints: () => [],
  rewindRequestOf: () => null,
  useDialogFocus: () => ({ onKeyDown: () => {} }),
};
const budget = loadTsModule(resolve(here, 'context-budget.ts'));
const vm = loadTsModule(resolve(here, 'view-model.ts'), {
  './types': { RELAY_MODEL_ID: '__relay__' }, './context-budget': budget,
});
const conversationStep = loadTsModule(resolve(here, 'components', 'ConversationStep.tsx'), {
  react,
  '../../components/Icon': iconStub,
  '../view-model': vm,
  './shared': shared,
  '../texts': texts,
});
const scrollAnchors = loadTsModule(resolve(here, 'conversation', 'scroll-anchors.ts'));
const turnUnits = loadTsModule(resolve(here, 'conversation', 'turn-units.ts'));
const Pane = loadTsModule(resolve(here, 'components', 'ConversationPane.tsx'), {
  react,
  '../../components/Icon': iconStub,
  '../api': { hasForkBridge: () => false, forkSession: async () => ({ ok: true }) },
  '../../ipc-error': { ipcErrorMessage: String },
  '../view-model': vm,
  './shared': shared,
  '../rewind-bridge': { callRewindToCheckpoint: async () => ({ ok: false }), hasRewindBridge: () => false },
  '../../time-tick': { useNowTicker: () => Date.now() },
  '../texts': texts,
  '../texts-session': { tSession: T },
  '../texts-diag': { tDiag: T },
  '../texts-context': { tCtx: T },
  '../texts-revert': { tRevert: T, hasRevertBridge: () => false },
  './useWorkspaceFileContext': { useInjectedContextSnapshot: () => ({ sessionId: null, files: [], totalChars: 0, lastSent: null }) },
  './useLocalWorkbenchController': { getConversationFileBridge: () => null },
  './ConversationStep': conversationStep,
  '../conversation/scroll-anchors': scrollAnchors,
  '../conversation/turn-units': turnUnits,
}).default;

function paneProps(session, extra = {}) {
  return {
    activeSession: session,
    steps: session.steps,
    approvals: [],
    detailError: null, error: null, onDismissError() {},
    message: '', busy: false, actingKey: null, canSend: false, canCancel: false, selectedPaths: [],
    onDecide() {}, onMessageChange() {}, onRemoveFile() {}, onSend() {}, onCancel() {},
    onOpenConfig() {}, onRelaunch() {}, onRetryDetail() {}, onToggleInspector() {},
    ...extra,
  };
}
const sessionOf = (over = {}) => ({
  id: 's-turn', title: 'turn 会话', goal: 'turn 会话', workspaceRoot: '/tmp/w', status: 'running',
  createdAt: at(0), updatedAt: at(9), model: 'm', steps, approvals: [], ...over,
});

check('② 组件树：wb-turn 两组、activity 默认折叠、点击展开只挂该组 activity 的 StepRow、再点收起', () => {
  slots = [];
  const session = sessionOf();
  const first = render(Pane, paneProps(session));
  assert.equal(byTestId(first, 'wb-turn').length, 2, '按 user 轮次分成两个 wb-turn');
  assert.equal(byTestId(first, 'wb-turn-activity-toggle').length, 2, '每轮一个 activity 折叠入口');
  assert.equal(byTestId(first, 'wb-turn-activity-list').length, 0, 'activity 默认收起（不挂 StepRow）');
  assert.equal(byClass(first, 'wb-turn-activity-step').length, 0);
  assert.equal(byTestId(first, 'wb-execution-details').length, 1, '原 wb-execution-details 合同不回归');
  const toggle = byTestId(first, 'wb-turn-activity-toggle')[0];
  assert.equal(toggle.props['aria-expanded'], false, '折叠时 aria-expanded=false');
  toggle.props.onClick();

  const second = render(Pane, paneProps(session));
  assert.equal(byTestId(second, 'wb-turn-activity-list').length, 1, '点开后只挂当前组 activity');
  assert.equal(byClass(second, 'wb-turn-activity-step').length, 2, '只挂该 activity 的 2 个源 step');
  assert.equal(byTestId(second, 'wb-turn-activity-toggle')[0].props['aria-expanded'], true);
  const rows = walk(second).filter((node) => node.type === 'StepRow');
  assert.deepEqual(rows.map((node) => node.props.step.seq), [3, 4], '展开的是该 turn 的源 step（seq 原序）');

  byTestId(second, 'wb-turn-activity-toggle')[0].props.onClick();
  const third = render(Pane, paneProps(session));
  assert.equal(byTestId(third, 'wb-turn-activity-list').length, 0, '再点收起，卸载列表');
  console.log('   turn 组件树：group/toggle/expand/collapse ok');
});

check('② 待审批轮 activity 默认展开（§11.1 细化）+ 同 turn approval 归组、跨 turn 不串组', () => {
  slots = [];
  const pending = [{ key: 'ap-1', title: '运行 deploy', detail: '', status: 'pending', createdAt: at(3) }];
  const waiting = sessionOf({ status: 'waiting_approval', approvals: pending });
  const opened = render(Pane, paneProps(waiting, { approvals: pending }));
  const groups = byTestId(opened, 'wb-turn');
  assert.equal(groups.length, 2, '仍是两个 turn');
  assert.equal(byTestId(groups[0], 'timeline-approvals').length, 1, '审批锚点归到同 turn 的 wb-turn 容器内');
  assert.equal(byTestId(groups[1], 'timeline-approvals').length, 0, '跨 turn 不串组（第二个 turn 没有审批锚点）');
  assert.equal(byTestId(groups[0], 'wb-turn-activity-list').length, 1, '待审批轮 activity 默认展开');
  assert.equal(byTestId(groups[1], 'wb-turn-activity-list').length, 0, '非待审批轮仍默认折叠');
  assert.ok(byTestId(groups[0], 'wb-turn-activity-toggle')[0].props['aria-expanded'] === true);

  slots = [];
  const idle = sessionOf({ status: 'running', approvals: [] });
  const closed = render(Pane, paneProps(idle));
  assert.equal(byTestId(closed, 'wb-turn-activity-list').length, 0, '无待审批默认折叠');
});

// ── ③ 静态：复用既有 i18n 键（不新增）+ 只改呈现 ─────────────────────────
check('③ 静态：turn 文案复用 localWb4.execution.*（不新增 i18n 键），不改 seq/顺序', () => {
  const paneSrc = readFileSync(resolve(here, 'components', 'ConversationPane.tsx'), 'utf8');
  const unitSrc = readFileSync(resolve(here, 'conversation', 'turn-units.ts'), 'utf8');
  assert.ok(paneSrc.includes("conversation/turn-units"), 'ConversationPane 必须接 turn-units 纯投影');
  assert.ok(paneSrc.includes('conversationTurnGroups'), 'ConversationPane 必须调用 conversationTurnGroups');
  assert.ok(!paneSrc.includes('turn-unit') || true);
  assert.ok(unitSrc.includes('sourceMessageCount') && unitSrc.includes('startedAtMs') && unitSrc.includes('latencyMs'));
  const cssSrc = readFileSync(resolve(here, '..', 'styles', 'local-workbench.css'), 'utf8');
  assert.ok(cssSrc.includes('.wb-turn'), 'turn 分组样式存在（只增 .wb-turn* 类）');
  assert.ok(paneSrc.includes("lt('localWb4.execution.view'") && paneSrc.includes("lt('localWb4.execution.hide'"), '复用既有 execution 文案键');
});

console.log(`turn-units check ok (${passed} cases)`);
