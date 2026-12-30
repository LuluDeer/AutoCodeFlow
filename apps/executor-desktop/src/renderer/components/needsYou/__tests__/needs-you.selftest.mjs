/** R16 needsYou：折叠 / 爆发组 / 状态机 / 显式已读 / 面板渲染（内存 hooks，无 Electron）。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const here = new URL('.', import.meta.url);
const root = new URL('../', here);

let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };

function load(rel, deps = {}) {
  const file = new URL(rel, root);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React, esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`needs-you selftest missing dependency: ${rel} -> ${spec}`);
  });
  return mod.exports;
}

let locale = 'zh';
const i18nStub = { getRendererLocale: () => locale };
const texts = load('texts-needs-you.ts', { '../../i18n': i18nStub });
const model = load('needs-you-model.ts');

// ── 文案 zh/en 成对 ──────────────────────────────────────────────────────────
const zhKeys = Object.keys(texts.NEEDS_YOU_TEXTS_ZH).sort();
const enKeys = Object.keys(texts.NEEDS_YOU_TEXTS_EN).sort();
eq(enKeys, zhKeys, 'zh/en 键集逐项一致');
ok(texts.needsYouT('needsYou.title') === '待我处理', 'zh 标题');
locale = 'en';
ok(texts.needsYouT('needsYou.title') === 'Needs you', 'en 标题');
ok(texts.needsYouT('needsYou.unread', 3) === '3 unread', 'en 插值');
locale = 'zh';
ok(texts.needsYouT('needsYou.unread', 3) === '3 条未读', 'zh 插值');

// ── 状态映射 ────────────────────────────────────────────────────────────────
eq(model.needsYouStatusOf('pending'), 'waiting');
eq(model.needsYouStatusOf('granted'), 'allowed');
eq(model.needsYouStatusOf('denied'), 'rejected');
eq(model.needsYouStatusOf('consumed'), 'handled');
eq(model.needsYouStatusOf('expired'), 'handled');
eq(model.needsYouStatusOf('revoked'), 'handled');
eq(model.needsYouStatusOf('something-new'), 'handled');
eq(model.needsYouStatusOf(undefined), 'handled');

// ── 折叠 ────────────────────────────────────────────────────────────────────
const at = (min) => new Date(Date.UTC(2026, 0, 1, 0, min, 0)).toISOString();
const item = (over = {}) => ({
  id: 'a1', sessionId: 's1', sessionTitle: '部署任务', employeeId: 'e1', employeeName: 'Alice',
  toolName: 'shell', reason: '需执行脚本', preview: 'rm -rf build', createdAt: at(0),
  status: 'waiting', scope: 'once', ...over,
});

{
  const rows = model.foldNeedsYouRows([
    item({ id: 'a1', createdAt: at(0) }),
    item({ id: 'a2', createdAt: at(1), status: 'granted' }),
    item({ id: 'b1', sessionId: 's2', employeeId: 'e2', createdAt: at(2) }),
  ]);
  eq(rows.length, 2, '同会话重复事件折成一行');
  const s1 = rows.find((r) => r.key === 'session:s1');
  eq(s1.count, 2, '折叠行计数');
  eq(s1.items.map((i) => i.id), ['a2', 'a1'], '行内新 → 旧');
  eq(s1.primary.id, 'a1', 'primary 取首个等待项');
  eq(s1.status, 'waiting', '聚合态含等待项即等待');
  eq(model.foldNeedsYouRows([
    item({ id: 'a1', employeeId: null, sessionId: '', createdAt: at(0) }),
    item({ id: 'a2', employeeId: null, sessionId: '', createdAt: at(1) }),
  ])[0].key, 'employee:name:Alice', '无会话时按员工折叠');
  eq(model.foldNeedsYouRows([
    item({ id: 'a1', sessionId: 's1', employeeId: null, createdAt: at(0), status: 'allowed' }),
  ])[0].status, 'allowed', '全已允许时聚合态取最新');
}

// ── 爆发组（2 分钟窗口、多员工）──────────────────────────────────────────────
{
  const groups = model.foldNeedsYouItems([
    item({ id: 'a1', sessionId: 's1', employeeId: 'e1', createdAt: at(0) }),
    item({ id: 'b1', sessionId: 's2', employeeId: 'e2', createdAt: at(1) }),
    item({ id: 'c1', sessionId: 's3', employeeId: 'e3', createdAt: at(2) }),
    item({ id: 'd1', sessionId: 's4', employeeId: 'e4', createdAt: at(10) }),
  ]);
  eq(groups.length, 2, '2 分钟内三员工聚成一个爆发组');
  const burst = groups.find((g) => g.kind === 'burst');
  ok(Boolean(burst), '存在爆发组');
  eq(burst.employeeCount, 3, '爆发组员工数');
  eq(burst.count, 3, '爆发组条目数');
  eq(burst.rows.map((r) => r.key), ['session:s3', 'session:s2', 'session:s1'], '爆发组内新 → 旧');
  eq(groups[0].kind, 'row', '更新的事件组排前');
  eq(groups[0].key, 'session:s4', '组按最新时间倒序');
  eq(groups[1].kind, 'burst', '爆发组紧随其后');
  eq(model.NEEDS_YOU_BURST_WINDOW_MS, 120000, '2 分钟窗口常量');

  const far = model.foldNeedsYouItems([
    item({ id: 'a1', sessionId: 's1', employeeId: 'e1', createdAt: at(0) }),
    item({ id: 'b1', sessionId: 's2', employeeId: 'e2', createdAt: at(3) }),
  ]);
  eq(far.map((g) => g.kind), ['row', 'row'], '超过 2 分钟不聚爆发组');

  const sameEmployee = model.foldNeedsYouItems([
    item({ id: 'a1', sessionId: 's1', employeeId: 'e1', createdAt: at(0) }),
    item({ id: 'a2', sessionId: 's2', employeeId: 'e1', createdAt: at(1) }),
  ]);
  eq(sameEmployee.map((g) => g.kind), ['row', 'row'], '单员工多个会话不聚爆发组');
}

// ── 显式已读 ────────────────────────────────────────────────────────────────
{
  const items = [item({ id: 'i1' }), item({ id: 'i2' }), item({ id: 'i3' })];
  eq(model.needsYouUnreadCount(items, ['i1']), 2, '未读数排除已读水位');
  eq(model.needsYouUnreadIds(items, new Set(['i1', 'i2'])), ['i3'], '支持 Set 水位');
  const merged = model.markNeedsYouSeen(['i1', 'i2'], ['i2', 'i3', 'i3', '']);
  eq(merged, ['i1', 'i2', 'i3'], '显式已读并集去重');
  eq(model.markNeedsYouSeen(['a', 'b', 'c'], ['d'], 3), ['b', 'c', 'd'], '水位上限淘汰最旧');
  eq(model.markNeedsYouSeen(null, ['x']), ['x'], '空水位');
}

// ── 行状态机 ────────────────────────────────────────────────────────────────
{
  let state = model.needsYouRowStateOf('waiting');
  eq(state, { phase: 'idle', error: null }, '等待行初始 idle');
  const submitting = model.nextNeedsYouRowState(state, { type: 'decide', decision: 'allow_once' });
  eq(submitting, { phase: 'submitting', error: null });
  eq(model.nextNeedsYouRowState(submitting, { type: 'decide', decision: 'reject_once' }), submitting, '提交中不可重复 decide');
  const failed = model.nextNeedsYouRowState(submitting, { type: 'failed', message: 'boom' });
  eq(failed, { phase: 'error', error: 'boom' }, '失败回退可重试并带原因');
  eq(model.nextNeedsYouRowState(failed, { type: 'succeeded', decision: 'allow_once' }), failed, '失败态不能直接 succeeded');
  ok(model.canDecideNeedsYou(failed.phase), '失败态可重试');
  const retrying = model.nextNeedsYouRowState(failed, { type: 'decide', decision: 'reject_once' });
  eq(retrying, { phase: 'submitting', error: null }, '重试清空错误');
  eq(model.nextNeedsYouRowState(retrying, { type: 'succeeded', decision: 'reject_once' }), { phase: 'rejected', error: null });
  eq(model.needsYouRowStateOf('allowed'), { phase: 'allowed', error: null }, '服务端已允许映射');
  eq(model.needsYouRowStateOf('handled'), { phase: 'idle', error: null }, '已处理映射为不可裁决态');
  eq(model.needsYouDisplayStatus('waiting', 'allowed'), 'allowed', '本地允许优先于折叠聚合态');
  eq(model.needsYouDisplayStatus('handled', 'idle'), 'handled', '无本地裁决时保留聚合态');
}

// ── 组件渲染 ────────────────────────────────────────────────────────────────
const slots = [];
let cursor = 0;
function createElement(type, props = {}, ...children) {
  const kids = children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true);
  if (typeof type === 'function') return type({ ...props, children: kids });
  return { type, props: props ?? {}, children: kids };
}
const react = {
  __esModule: true,
  createElement,
  useState(initial) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
    return [slots[i], (next) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
  },
  useMemo(fn) { return fn(); },
  useRef(value) { return slots[cursor++] ??= { current: value }; },
  useId() { return 'needs-you-selftest-id'; },
  useEffect() {},
};
react.default = react;

const Panel = load('NeedsYouPanel.tsx', {
  react,
  'lucide-react': { Inbox: () => null, ChevronRight: () => null, TriangleAlert: () => null },
  '../../styles/needs-you.css': {},
  './texts-needs-you': texts,
  './needs-you-model': model,
}).NeedsYouPanel;

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { for (const c of node) walk(c, out); return out; }
  if (typeof node !== 'object') return out;
  out.push(node);
  walk(node.children, out);
  return out;
}
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return textOf(node.children);
}
const byTestId = (tree, id) => walk(tree).filter((n) => n.props?.['data-testid'] === id);
let tree;
function renderPanel(props) { cursor = 0; tree = Panel(props); return tree; }
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// 默认渲染不自动已读
{
  slots.length = 0;
  const seenCalls = [];
  const items = [
    item({ id: 'a1', sessionId: 's1', createdAt: at(2) }),
    item({ id: 'a2', sessionId: 's1', createdAt: at(1) }),
    item({ id: 'b1', sessionId: 's2', employeeId: 'e2', createdAt: at(2) }),
    item({ id: 'c1', sessionId: 's3', employeeId: 'e3', createdAt: at(0) }),
  ];
  const props = {
    items,
    onSeenChange: (next) => seenCalls.push(next),
    onDecide: async () => true,
    onOpenSession: () => {},
  };
  renderPanel(props);
  const queueToggle = () => byTestId(tree, 'needs-you-toggle')[0];
  const content = byTestId(tree, 'needs-you-content')[0];
  eq(queueToggle().type, 'button', '队列为键盘原生可达按钮');
  eq(queueToggle().props['aria-expanded'], false, '队列默认收起');
  eq(queueToggle().props['aria-controls'], content.props.id, '入口与展开层关联');
  eq(content.props.hidden, true, '展开层从焦点与可访问树移除');
  eq(seenCalls.length, 0, '打开/渲染不自动已读');
  eq(byTestId(tree, 'needs-you-summary').length, 1, '折叠入口仅一个可见计数');
  eq(textOf(byTestId(tree, 'needs-you-summary')[0]), '4 待确认', '同时有待确认和未读时优先待确认');
  ok(queueToggle().props['aria-label'].includes('4 条未读, 4 待确认'), '入口可访问名称包含两个计数');
  eq(byTestId(tree, 'needs-you-unread').length, 0, '未读数只在展开层单独显示');
  eq(byTestId(tree, 'needs-you-list').length, 0, '折叠不渲染列表');
  eq(byTestId(tree, 'needs-you-mark-all-read').length, 0, '全部已读仅在展开层');

  queueToggle().props.onClick();
  renderPanel(props);
  eq(queueToggle().props['aria-expanded'], true, '队列入口报告展开状态');
  eq(seenCalls.length, 0, '展开列表仍不自动已读');
  eq(textOf(byTestId(tree, 'needs-you-unread')[0]), '4 条未读', '展开层明确标识未读数');
  const burstKey = 'burst:session:s1:session:s3';
  const burstToggle = byTestId(tree, `needs-you-burst-toggle-${burstKey}`);
  eq(burstToggle.length, 1, '多员工 2 分钟内事件聚成爆发组');
  ok(textOf(burstToggle[0]).includes('3 位员工'), '爆发组摘要含员工数');
  ok(textOf(burstToggle[0]).includes('4 条待办'), '爆发组摘要含条目数（折叠后总数）');

  burstToggle[0].props.onClick();
  renderPanel(props);
  const burstList = byTestId(tree, `needs-you-burst-list-${burstKey}`)[0];
  ok(Boolean(burstList), '爆发组可展开');
  const rowA = byTestId(tree, 'needs-you-row-session:s1')[0];
  ok(Boolean(rowA), '折叠行存在');
  ok(textOf(rowA).includes('部署任务'), '折叠行标题');
  eq(rowA.props['data-status'], 'waiting', '折叠行等待态');
  ok(!textOf(rowA).includes('shell'), '折叠条目不重复显示技术操作名');
  ok(textOf(rowA).includes('Alice'), '保留工作员工标识');

  const toggle = byTestId(tree, 'needs-you-detail-toggle-session:s1')[0];
  eq(toggle.props['aria-expanded'], false, '详情默认收起');
  toggle.props.onClick();
  renderPanel(props);
  const detail = byTestId(tree, 'needs-you-details-session:s1')[0];
  ok(Boolean(detail), '行内展开审批详情');
  ok(textOf(detail).includes('需执行脚本'), '详情展示原因');
  ok(walk(detail).some((node) => node.type === 'dd' && node.props.title === 'shell' && textOf(node) === 'shell'), '技术操作名及 title 保留在明细');
  eq(byTestId(tree, 'needs-you-allow-session:s1').length, 1, 'allow_once 入口');
  eq(byTestId(tree, 'needs-you-reject-session:s1').length, 1, 'reject_once 入口');
  eq(byTestId(tree, 'needs-you-open-session:s1').length, 1, '深链会话入口');

  let restored = 0;
  queueToggle().props.ref.current = { focus: () => { restored += 1; } };
  const keyCalls = [];
  tree.props.onKeyDown({
    key: 'Escape', nativeEvent: { isComposing: false },
    preventDefault: () => keyCalls.push('prevent'), stopPropagation: () => keyCalls.push('stop'),
  });
  renderPanel(props);
  eq(restored, 1, 'Escape 折叠前还焦入口');
  eq(keyCalls, ['prevent', 'stop'], '队列先处理 Escape，不关闭外层会话抽屉');
  eq(queueToggle().props['aria-expanded'], false, 'Escape 折叠队列');
  eq(seenCalls.length, 0, '折叠也不写已读');
  queueToggle().props.onClick();
  renderPanel(props);
  eq(byTestId(tree, 'needs-you-details-session:s1').length, 1, '复开保留组和条目详情状态');

  let opened = null;
  renderPanel({ ...props, onOpenSession: (sid) => { opened = sid; } });
  byTestId(tree, 'needs-you-open-session:s1')[0].props.onClick();
  eq(opened, 's1', '深链返回会话 id');
  renderPanel(props);

  // 显式已读折叠行：把折叠内全部 id 标记已读
  byTestId(tree, 'needs-you-read-session:s1')[0].props.onClick();
  eq(seenCalls[seenCalls.length - 1], ['a1', 'a2'], '显式已读折叠行全部条目');
  renderPanel({ ...props, seenIds: seenCalls[seenCalls.length - 1] });
  ok(!textOf(byTestId(tree, 'needs-you-unread')[0]).includes('4'), '已读后计数减少');
  byTestId(tree, 'needs-you-mark-all-read')[0].props.onClick();
  ok(seenCalls[seenCalls.length - 1].length === 4, '全部已读显式清计数');
  renderPanel({ ...props, seenIds: seenCalls[seenCalls.length - 1] });
  queueToggle().props.onClick();
  renderPanel({ ...props, seenIds: seenCalls[seenCalls.length - 1] });
  ok(queueToggle().props['aria-label'].includes('0 条未读, 4 待确认'), '折叠态可访问名称报告零未读');
  eq(textOf(byTestId(tree, 'needs-you-summary')[0]), '4 待确认', '已读仍有待裁决事项');
}

// 裁决成功 / 失败 / 重试 / 深链
{
  slots.length = 0;
  const calls = [];
  const items = [item({ id: 'a1', sessionId: 's1', createdAt: at(0) })];
  const props = {
    items,
    defaultOpen: true,
    onDecide: async (target, decision) => { calls.push([target.id, decision]); return true; },
    onOpenSession: () => {},
  };
  renderPanel(props);
  byTestId(tree, 'needs-you-detail-toggle-session:s1')[0].props.onClick();
  renderPanel(props);
  byTestId(tree, 'needs-you-allow-session:s1')[0].props.onClick();
  await flush();
  renderPanel(props);
  eq(calls, [['a1', 'allow_once']], '执行既有 allow_once');
  eq(byTestId(tree, 'needs-you-row-session:s1')[0].props['data-status'], 'allowed', '成功后显式已允许');
  const summary = byTestId(tree, 'needs-you-summary')[0];
  eq(summary.props['data-kind'], 'unread', '裁决成功后且刷新前也回退至唯一未读计数');
  eq(textOf(summary), '1 条未读', '裁决不自动标记已读');
  ok(byTestId(tree, 'needs-you-toggle')[0].props['aria-label'].includes('1 条未读, 0 待确认'), '名称继续区分未读与零待确认');
  eq(byTestId(tree, 'needs-you-allow-session:s1').length, 0, '已决行不再显示允许按钮');

  slots.length = 0;
  let failFirst = true;
  const rejectCalls = [];
  const retryProps = {
    items, defaultOpen: true,
    onDecide: async (target, decision) => {
      rejectCalls.push([target.id, decision]);
      if (failFirst) { failFirst = false; return { ok: false, error: '权限不足' }; }
      return { ok: true };
    },
  };
  renderPanel(retryProps);
  byTestId(tree, 'needs-you-detail-toggle-session:s1')[0].props.onClick();
  renderPanel(retryProps);
  byTestId(tree, 'needs-you-reject-session:s1')[0].props.onClick();
  await flush();
  renderPanel(retryProps);
  eq(byTestId(tree, 'needs-you-row-session:s1')[0].props['data-status'], 'waiting', '失败后仍为等待');
  ok(textOf(byTestId(tree, 'needs-you-error-session:s1')[0]).includes('权限不足'), '失败原因可见');
  byTestId(tree, 'needs-you-reject-session:s1')[0].props.onClick();
  await flush();
  renderPanel(retryProps);
  eq(byTestId(tree, 'needs-you-row-session:s1')[0].props['data-status'], 'rejected', '重试成功后显式已拒绝');
  eq(rejectCalls.length, 2, '重试复用 reject_once 入口');
  ok(rejectCalls.every((c) => c[1] === 'reject_once'), '两次都为 reject_once');
}

// ── 全会话聚合：纯函数 / 映射 / 已读水位键 / 持久化 ──────────────────────────
{
  const aggregate = load('needs-you-aggregate.ts', { './needs-you-model': model });
  const store = load('needs-you-seen-store.ts', { './needs-you-model': model });

  const merged = aggregate.aggregateNeedsYouItems([
    [item({ id: 'a1', sessionId: 's1', createdAt: at(5), status: 'waiting' })],
    [
      item({ id: 'a1', sessionId: 's1', createdAt: at(5), status: 'granted' }),
      item({ id: 'b1', sessionId: 's2', createdAt: at(1), status: 'waiting' }),
      item({ id: 'c1', sessionId: 's3', createdAt: at(9), status: 'allowed' }),
      item({ id: 'd1', sessionId: 's3', createdAt: at(2), status: 'waiting' }),
    ],
  ], { sessionLabels: { s1: '部署会话', s2: '评审会话' } });
  eq(merged.map((m) => m.id), ['b1', 'd1', 'a1', 'c1'], '聚合去重 + 等待优先 + 等待最久在前 + 非等待新→旧');
  const m1 = merged.find((m) => m.id === 'a1');
  eq(m1.status, 'waiting', '重复键先到来源优先（不被后到 granted 覆盖）');
  eq(m1.sessionLabel, '部署会话', 'sessionLabel 来自会话列表');
  eq(m1.seenKey, 's1::a1', 'seenKey 按 会话::item 派生');
  eq(merged.find((m) => m.id === 'b1').sessionLabel, '评审会话', '另一会话的 sessionLabel');
  eq(aggregate.aggregateNeedsYouItems([[item({ id: 'x1' }), item({ id: 'x2' }), item({ id: 'x3' })]], { max: 2 }).length, 2, '聚合有界上限');
  eq(aggregate.aggregateNeedsYouItems([[{ ...item({ id: '' }) }]]).length, 0, '空 id 丢弃');

  const pending = aggregate.needsYouItemsFromPendingApprovals({ items: [
    { approvalKey: 'p1', sessionId: 's1', sessionTitle: '会话一', toolName: 'shell', reason: 'r', preview: 'p', createdAt: at(1) },
    { approvalKey: '', sessionId: 's1', toolName: 'shell' },
    { approvalKey: 'p2', sessionId: '', toolName: 'shell' },
    'junk',
  ] });
  eq(pending.length, 1, '待审批信封映射：缺键/坏行丢弃');
  eq([pending[0].id, pending[0].sessionId, pending[0].toolName, pending[0].status, pending[0].reason, pending[0].preview], ['p1', 's1', 'shell', 'waiting', 'r', 'p'], '待审批行字段映射');
  eq(aggregate.needsYouItemsFromPendingApprovals([{ approvalKey: 'p3', sessionId: 's2', toolName: 'write' }]).length, 1, '兼容裸数组');

  const local = aggregate.needsYouItemsFromLocalApprovals('s2', '本地会话', [
    { key: 'l1', tool: 'write', status: 'pending', createdAt: at(0), reason: 'r', detail: 'd', scope: 'session' },
    { key: '', tool: 'x' },
  ]);
  eq(local.length, 1, '本地 approvals 映射丢弃无键行');
  eq([local[0].id, local[0].sessionId, local[0].sessionTitle, local[0].toolName, local[0].status, local[0].scope, local[0].preview], ['l1', 's2', '本地会话', 'write', 'waiting', 'session', 'd'], '本地审批行字段映射');
  eq(aggregate.pendingPeerSessionIds([
    { id: 's1', status: 'waiting_approval' }, { id: 's2', status: 'waiting_approval' }, { id: 's3', status: 'running' },
  ], 's1'), ['s2'], '其它等待审批本地会话（排除当前会话）');
  eq(aggregate.pendingPeerSessionIds([{ id: 's1', status: 'waiting_approval' }, { id: 's2', status: 'waiting_approval' }], null, 1), ['s1'], '等待会话候选有界上限');

  const keyed = item({ id: 'a1', sessionId: 's1', seenKey: 's1::a1' });
  eq(model.needsYouSeenKeyOf(keyed), 's1::a1', '已读键优先 seenKey');
  eq(model.needsYouUnreadCount([keyed], ['s1::a1']), 0, '已读水位按 seenKey 命中');
  eq(model.needsYouUnreadCount([keyed], ['a1']), 1, '旧 id 水位不误命中聚合行');
  eq(model.needsYouSeenKeyOf(item({ id: 'z1' })), 'z1', '无 seenKey 退回 id');

  const mem = new Map();
  const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, v); } };
  store.writeNeedsYouSeen(['s1::a1', 's2::b1', ''], storage);
  eq(store.readNeedsYouSeen(storage), ['s1::a1', 's2::b1'], '已读水位持久化并去空');
  mem.set(store.NEEDS_YOU_SEEN_STORAGE_KEY, '{bad json');
  eq(store.readNeedsYouSeen(storage), [], '坏 JSON 退回空水位');
  eq(store.readNeedsYouSeen(null), [], '无存储退回空水位');
}

// ── 面板：sessionLabel 优先展示 + 显式已读写 seenKey ───────────────────────
{
  slots.length = 0;
  const seenCalls = [];
  const items = [item({ id: 'a1', sessionId: 's1', sessionLabel: '聚合会话标签', seenKey: 's1::a1' })];
  const props = { items, seenIds: [], onSeenChange: (next) => seenCalls.push(next), defaultOpen: true, onDecide: async () => true };
  renderPanel(props);
  ok(textOf(byTestId(tree, 'needs-you-row-session:s1')[0]).includes('聚合会话标签'), '聚合行优先展示 sessionLabel');
  byTestId(tree, 'needs-you-detail-toggle-session:s1')[0].props.onClick();
  renderPanel(props);
  byTestId(tree, 'needs-you-read-session:s1')[0].props.onClick();
  eq(seenCalls[seenCalls.length - 1], ['s1::a1'], '显式已读写入 seenKey（会话::item）');
  renderPanel({ ...props, seenIds: ['s1::a1'] });
  eq(byTestId(tree, 'needs-you-row-session:s1')[0].props['data-unread'], 'false', 'seenKey 命中后未读点消失');
}

// ── 聚合 hook：伪桥返回中台待审批 + 等待会话详情 ─────────────────────────────
{
  const aggregate = load('needs-you-aggregate.ts', { './needs-you-model': model });
  const hookSlots = [];
  let hookCursor = 0;
  const hookEffects = [];
  const hookReact = {
    useState(initial) {
      const i = hookCursor++;
      if (!(i in hookSlots)) hookSlots[i] = typeof initial === 'function' ? initial() : initial;
      return [hookSlots[i], (next) => { hookSlots[i] = typeof next === 'function' ? next(hookSlots[i]) : next; }];
    },
    useMemo(fn) { return fn(); },
    useEffect(fn) { hookEffects.push(fn); },
  };
  const hookMod = load('use-needs-you-aggregation.ts', {
    react: hookReact, './needs-you-aggregate': aggregate, './needs-you-model': model,
  });
  const oldWindow = globalThis.window;
  const oldDocument = globalThis.document;
  const cleanups = [];
  try {
    globalThis.document = { hidden: false };
    globalThis.window = { electronAPI: {
      acfConsole: { listPendingApprovals: async () => ({ ok: true, data: { items: [
        { approvalKey: 'p1', sessionId: 's9', sessionTitle: null, toolName: 'shell', createdAt: at(3) },
      ] } }) },
      getSession: async (id) => ({ ok: true, data: { id, title: '等待会话', approvals: [
        { key: 'l1', tool: 'write', status: 'pending', createdAt: at(1) },
      ] } }),
    } };
    const call = () => {
      hookCursor = 0;
      return hookMod.useAggregatedNeedsYouItems({ items: [], sessions: [
        { id: 's1', title: '当前会话', status: 'idle' },
        { id: 's2', title: '等待会话', status: 'waiting_approval' },
      ], activeSessionId: 's1', pollMs: 1_000_000 });
    };
    call();
    for (const fn of hookEffects.splice(0)) { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup); }
    await flush();
    await flush();
    const got = call();
    eq(got.items.map((i) => i.id).sort(), ['l1', 'p1'], 'hook 合并其它等待会话与中台待审批');
    eq(got.stale, false, '来源都成功 ⇒ stale=false');
    eq(typeof got.refresh, 'function', '暴露 refresh（手动重读）');
    const p1 = got.items.find((i) => i.id === 'p1');
    const l1 = got.items.find((i) => i.id === 'l1');
    eq(p1.seenKey, 's9::p1', '中台项 seenKey 按会话派生');
    eq(l1.sessionLabel, '等待会话', '本地会话详情项取会话列表标签');
    eq(l1.seenKey, 's2::l1', '本地项 seenKey 按会话派生');
  } finally {
    for (const cleanup of cleanups) cleanup();
    if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow;
    if (oldDocument === undefined) delete globalThis.document; else globalThis.document = oldDocument;
  }
}

// ── R79：来源读失败 ⇒ stale=true + 保留上次已知 + refresh 恢复 ──────────────
{
  const aggregate = load('needs-you-aggregate.ts', { './needs-you-model': model });
  const hookSlots = [];
  let hookCursor = 0;
  const hookEffects = [];
  const hookReact = {
    useState(initial) {
      const i = hookCursor++;
      if (!(i in hookSlots)) hookSlots[i] = typeof initial === 'function' ? initial() : initial;
      return [hookSlots[i], (next) => { hookSlots[i] = typeof next === 'function' ? next(hookSlots[i]) : next; }];
    },
    useMemo(fn) { return fn(); },
    useEffect(fn) { hookEffects.push(fn); },
  };
  const hookMod = load('use-needs-you-aggregation.ts', {
    react: hookReact, './needs-you-aggregate': aggregate, './needs-you-model': model,
  });
  const oldWindow = globalThis.window;
  const oldDocument = globalThis.document;
  const cleanups = [];
  try {
    globalThis.document = { hidden: false };
    let healthy = true;
    globalThis.window = { electronAPI: {
      acfConsole: { listPendingApprovals: async () => (healthy
        ? { ok: true, data: { items: [
          { approvalKey: 'p1', sessionId: 's9', sessionTitle: null, toolName: 'shell', createdAt: at(3) },
        ] } }
        : { ok: false, error: 'ECONNREFUSED' }) },
      getSession: async (id) => ({ ok: true, data: { id, title: '等待会话', approvals: [] } }),
    } };
    const call = () => {
      hookCursor = 0;
      return hookMod.useAggregatedNeedsYouItems({ items: [], sessions: [
        { id: 's1', title: '当前会话', status: 'idle' },
        { id: 's2', title: '等待会话', status: 'waiting_approval' },
      ], activeSessionId: 's1', pollMs: 1_000_000 });
    };
    const runEffects = () => {
      for (const fn of hookEffects.splice(0)) { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup); }
    };
    call(); runEffects();
    await flush(); await flush();
    let got = call();
    eq(got.stale, false, '首次成功 ⇒ 不陈旧');
    eq(got.items.map((i) => i.id), ['p1'], '成功读到中台待审批');
    ok(typeof got.lastFetchedAt === 'number', '成功读取记录时刻');
    ok(got.lastError === null, '无失败 ⇒ lastError=null');
    healthy = false;
    got.refresh();
    call(); runEffects();
    await flush(); await flush();
    got = call();
    eq(got.stale, true, '来源读失败 ⇒ stale=true');
    eq(got.items.map((i) => i.id), ['p1'], '失败保留上次已知（不伪造也不清空）');
    ok(typeof got.lastError === 'string' && got.lastError.includes('ECONNREFUSED'), '失败原因保留给 UI');
    healthy = true;
    call(); runEffects();
    await flush(); await flush();
    got = call();
    eq(got.stale, false, '恢复成功后 stale 归 false');
    eq(got.lastError, null, '恢复成功后错误清空');
  } finally {
    for (const cleanup of cleanups) cleanup();
    if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow;
    if (oldDocument === undefined) delete globalThis.document; else globalThis.document = oldDocument;
  }
}

// ── R79：聚合结果归一（旧数组桩兼容 + 缺字段不冒充新鲜） ────────────────────
{
  const aggregate = load('needs-you-aggregate.ts', { './needs-you-model': model });
  const legacy = aggregate.normalizeNeedsYouAggregation([item({ id: 'x1' })]);
  eq(legacy.items.map((i) => i.id), ['x1'], '旧数组桩当 items 接住');
  eq(legacy.stale, false, '旧数组桩不造陈旧');
  const bare = aggregate.normalizeNeedsYouAggregation({});
  eq(bare.items, [], '缺 items ⇒ 空数组');
  eq(bare.stale, false, '缺 stale 字段 ⇒ 不当成陈旧');
  eq(bare.lastFetchedAt, null, '缺 lastFetchedAt ⇒ null 不冒充时间');
  eq(typeof bare.refresh, 'function', '缺 refresh ⇒ noop 不伪造成功读取');
  const stale = aggregate.normalizeNeedsYouAggregation({ items: [], stale: true, lastError: 'boom', lastFetchedAt: 123 });
  eq(stale.stale, true, '显式 stale 保留');
  eq(stale.lastError, 'boom', '错误原因保留');
  eq(stale.lastFetchedAt, 123, '读取时刻保留');
}

// ── R79：面板陈旧提示条（stale + 重试） ─────────────────────────────────────
{
  slots.length = 0;
  let retried = 0;
  const staleProps = { items: [], stale: true, onRetry: () => { retried += 1; } };
  const folded = renderPanel(staleProps);
  const toggle = byTestId(folded, 'needs-you-toggle')[0];
  ok(toggle.props['aria-label'].includes('可能已过期'), '数为零时，折叠触发也显式说明陈旧');
  eq(byTestId(folded, 'needs-you-stale-retry').length, 0, '折叠时重试不抢空间');
  eq(byTestId(folded, 'needs-you-summary').length, 0, '没有待确认或未读时不绘制数字');
  toggle.props.onClick();
  const staleTree = renderPanel(staleProps);
  eq(byTestId(staleTree, 'needs-you-stale').length, 1, '陈旧 ⇒ 显示提示条');
  const retry = byTestId(staleTree, 'needs-you-stale-retry')[0];
  ok(Boolean(retry), '陈旧提示条带重试按钮');
  retry.props.onClick();
  eq(retried, 1, '重试按钮走 onRetry');
  const freshTree = renderPanel({ items: [item()], stale: false });
  eq(byTestId(freshTree, 'needs-you-stale').length, 0, '不陈旧不显示提示条');
  const noRetryTree = renderPanel({ items: [item()], stale: true });
  eq(byTestId(noRetryTree, 'needs-you-stale-retry').length, 0, '没有 onRetry 不渲染假重试按钮');
}

// ── R80-U3（D-7）：裁决失败分流（已失效 → 对齐真值并移除该条；网络 → 保留可重试）──
{
  eq(model.classifyNeedsYouDecideFailure('审批单 a1 已被处置（当前状态：granted）——审批结论只能有一个'), 'stale', '已被处置 → stale');
  eq(model.classifyNeedsYouDecideFailure('审批单 a1 不存在'), 'stale', '不存在 → stale');
  eq(model.classifyNeedsYouDecideFailure('审批单不属于会话 s1'), 'stale', '不属于会话 → stale');
  eq(model.classifyNeedsYouDecideFailure('审批单已失效'), 'stale', '已失效 → stale');
  eq(model.classifyNeedsYouDecideFailure('网络请求失败：fetch failed'), 'transient', '网络失败 → transient');
  eq(model.classifyNeedsYouDecideFailure('请求超时 (30000ms)'), 'transient', '超时 → transient');
  eq(model.classifyNeedsYouDecideFailure('HTTP 502'), 'transient', '5xx → transient');
  eq(model.classifyNeedsYouDecideFailure('权限不足'), 'transient', '普通失败 → transient');
  eq(model.classifyNeedsYouDecideFailure(''), 'transient', '空错误 → transient');
  eq(model.classifyNeedsYouDecideFailure(null), 'transient', 'null 错误 → transient');
}
{
  // 已失效：裁决失败 → 触发真值对齐 + 该条从视图移除
  slots.length = 0;
  let refreshCalls = 0;
  const staleItems = [item({ id: 'a1', sessionId: 's1', createdAt: at(0) })];
  const staleProps = {
    items: staleItems,
    defaultOpen: true,
    onDecide: async () => ({ ok: false, error: '审批单 a1 已被处置（当前状态：granted）——审批结论只能有一个' }),
    onRefreshTruth: () => { refreshCalls += 1; },
  };
  renderPanel(staleProps);
  byTestId(tree, 'needs-you-detail-toggle-session:s1')[0].props.onClick();
  renderPanel(staleProps);
  byTestId(tree, 'needs-you-allow-session:s1')[0].props.onClick();
  await flush();
  renderPanel(staleProps);
  eq(refreshCalls, 1, '已失效失败 → 触发一次真值对齐');
  eq(byTestId(tree, 'needs-you-row-session:s1').length, 0, '已失效条目从视图移除');
  eq(byTestId(tree, 'needs-you-list').length, 0, '移除后无残留行');
}
{
  // 网络/5xx：保留条目 + 可重试提示，且不触发真值对齐
  slots.length = 0;
  let refreshCalls = 0;
  const netItems = [item({ id: 'a1', sessionId: 's1', createdAt: at(0) })];
  const netProps = {
    items: netItems,
    defaultOpen: true,
    onDecide: async () => ({ ok: false, error: '网络请求失败：fetch failed' }),
    onRefreshTruth: () => { refreshCalls += 1; },
  };
  renderPanel(netProps);
  byTestId(tree, 'needs-you-detail-toggle-session:s1')[0].props.onClick();
  renderPanel(netProps);
  byTestId(tree, 'needs-you-allow-session:s1')[0].props.onClick();
  await flush();
  renderPanel(netProps);
  eq(refreshCalls, 0, '网络失败不触发真值对齐');
  eq(byTestId(tree, 'needs-you-row-session:s1').length, 1, '网络失败条目保留');
  ok(textOf(byTestId(tree, 'needs-you-error-session:s1')[0]).includes('网络请求失败'), '网络失败原因可见');
  eq(byTestId(tree, 'needs-you-allow-session:s1').length, 1, '仍可重试');
}

// ── 全局队列与工作区是两个独立的导航层 ──────────────────────────────────────
{
  const rail = readFileSync(new URL('../../local-agent/components/SessionRail.tsx', root), 'utf8');
  const offsets = ['<RailHeader', '<NeedsYouPanel', '<RailToolbar', '<RailListBody'].map((node) => rail.indexOf(node));
  ok(offsets.every((offset, i) => offset >= 0 && (i === 0 || offset > offsets[i - 1])), '待办在全局头部之后、工作区工具栏和会话树之前');
}

// ── 样式守卫：零裸 hex + 消费新令牌 ─────────────────────────────────────────
// ── 既有审批桥适配器：allow_once → grant / reject_once → deny ───────────────
{
  const bridgeMod = load('needs-you-bridge.ts');
  const oldWindow = globalThis.window;
  try {
    delete globalThis.window;
    const noBridge = await bridgeMod.decideNeedsYouViaBridge(item(), 'allow_once');
    eq(noBridge.ok, false, '无审批桥不伪造成功');
    ok(typeof noBridge.error === 'string' && noBridge.error.length > 0, '无桥给出原因');
    const calls = [];
    globalThis.window = {
      electronAPI: {
        acfConsole: {
          decideApproval: async (input) => { calls.push(input); return { ok: true }; },
        },
      },
    };
    eq(await bridgeMod.decideNeedsYouViaBridge(item({ id: 'ak-1', sessionId: 'sess-1' }), 'allow_once'), { ok: true }, '允许一次走 grant');
    eq(calls[0], { sessionId: 'sess-1', key: 'ak-1', decision: 'grant' }, '既有 decideApproval 入参');
    eq(await bridgeMod.decideNeedsYouViaBridge(item({ id: 'ak-2', sessionId: 'sess-2' }), 'reject_once', '风险过高'), { ok: true }, '拒绝一次走 deny');
    eq(calls[1], { sessionId: 'sess-2', key: 'ak-2', decision: 'deny', reason: '风险过高' }, '拒绝原因透传');
    globalThis.window.electronAPI.acfConsole.decideApproval = async () => ({ ok: false, error: '409 已处理' });
    const failed = await bridgeMod.decideNeedsYouViaBridge(item(), 'allow_once');
    eq(failed, { ok: false, error: '409 已处理' }, '桥失败原样回传原因');
    globalThis.window.electronAPI.acfConsole.decideApproval = async () => { throw new Error('offline'); };
    eq(await bridgeMod.decideNeedsYouViaBridge(item(), 'allow_once'), { ok: false, error: 'offline' }, '桥抛错不伪造成功');
  } finally {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  }
}

// ── 样式守卫：零裸 hex + 消费新令牌 ─────────────────────────────────────────
{
  const css = readFileSync(new URL('../../styles/needs-you.css', root), 'utf8');
  ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'needs-you.css 零裸 hex');
  ok(css.includes('var(--live'), '消费 --live');
  ok(!/box-shadow|var(--surface-card)/.test(css), '队列不再使用独立卡片底面/阴影');
  ok(css.includes('var(--focus-ring)'), '消费 --focus-ring');
  ok(css.includes('prefers-reduced-motion'), '动效降级');
}

console.log(`ok - needsYou selftests (${checks} checks)`);
