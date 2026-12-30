/** R16：会话栏芯片/占位行 + 队列状态 + 审批回执行（内存渲染，无 Electron）。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const componentsDir = new URL('../', import.meta.url);
const here = new URL('./', import.meta.url);

let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };

// ── SessionRail：真实模块链 + 内存 hooks（同 rail-ux 夹具口径）─────────────────
const slots = [];
let cursor = 0;
const react = {
  createElement(type, props, ...children) {
    const kids = children.flat(Infinity).filter((child) => child != null && typeof child !== 'boolean');
    return typeof type === 'function' ? type({ ...props, children: kids }) : { type, props: props ?? {}, children: kids };
  },
  memo: (fn) => fn,
  useMemo: (fn) => fn(),
  useEffect() {},
  useRef(value) { return slots[cursor++] ??= { current: value }; },
  useState(initial) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
  },
};
const stub = () => null;
const textKey = (key) => key;
const lucideStub = new Proxy({}, { get: (_t, name) => (props) => react.createElement('svg', { 'data-icon': String(name), ...props }) });
const uiStub = new Proxy({}, {
  get: (_t, name) => {
    if (name === 'cn') return (...parts) => parts.flat(Infinity).filter(Boolean).join(' ');
    return (props) => react.createElement('span', { 'data-ui': String(name), ...props }, props?.children);
  },
});
const deps = {
  react,
  '../../ui': uiStub,
  'lucide-react': lucideStub,
  '../texts': { lt: textKey },
  '../texts-session': { tSession: textKey },
  './shared': { t: textKey },
  '../../components/shell/ShellChromeContext': { useShellChrome: stub },
  '../../components/shell/ModeSwitch': stub,
  '../../components/shell/employee-attention': { useEmployeeAttentionBadge: stub },
  '../../components/needsYou': { NeedsYouPanel: () => null, decideNeedsYouViaBridge: async () => ({ ok: true }), needsYouStatusOf: () => 'waiting', useAggregatedNeedsYouItems: () => [], readNeedsYouSeen: () => [], writeNeedsYouSeen: () => {} },
  './ExecutorMetrics': stub,
  '../../assets/acf-fox.png': '',
  './session-rail-shell': {},
  '../i18n': { resolveRendererLocale: () => 'zh' },
  '../view-model': {},
  './rail-bridge': { hasRailMethod: () => false },
};
function loadComponent(file) {
  const source = readFileSync(new URL(`../${file}`, here), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  });
  const exports = {};
  new Function('exports', 'require', outputText)(exports, (id) => {
    assert.ok(id in deps, `r16 selftest missing dependency: ${file} -> ${id}`);
    return deps[id];
  });
  deps[file.replace(/\.tsx?$/, '')] = exports;
  return exports;
}
function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.children) walk(node.children, out);
  return out;
}
function text(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(text).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return text(node.children);
}
const oldWindow = globalThis.window;
try {
  for (const file of ['../workspace-order.ts', '../error-copy.ts', '../rail-status-texts.ts', './rail-organization.ts',
    './rail-extra.tsx', './session-rail-parts.tsx', './session-rail-ordering.ts', './session-row.tsx', './session-rail-list.tsx']) {
    loadComponent(file);
  }
  const railMod = loadComponent('./SessionRail.tsx');
  const Rail = railMod.default;

  // 纯函数：类型 × 状态正交
  const s1 = { id: 's1', status: 'failed', updatedAt: '2026-01-01T00:00:00Z', title: 'Alpha', workspaceRoot: '/w/a' };
  const s2 = { id: 's2', status: 'running', updatedAt: '2026-01-01T00:00:00Z', title: 'Beta', workspaceRoot: '/w/a', unreadAt: '2026-01-02T00:00:00Z' };
  eq(railMod.sessionRailKindOf(s1), 'session', '缺省类型归入会话');
  eq(railMod.sessionRailKindOf(s1, () => 'employee'), 'employee', '可注入类型分类器');
  eq(railMod.matchesSessionChips(s1, {}, new Set(), new Set()), true, '无芯片不过滤');
  eq(railMod.matchesSessionChips(s1, {}, new Set(['employee']), new Set(), () => 'employee'), true, '类型命中');
  eq(railMod.matchesSessionChips(s1, {}, new Set(['employee']), new Set(), () => 'session'), false, '类型不命中');
  eq(railMod.matchesSessionChips(s2, {}, new Set(['session']), new Set(['unread'])), true, '类型 × 未读正交 AND');
  eq(railMod.matchesSessionChips(s1, {}, new Set(['session']), new Set(['unread'])), false, '未读芯片不命中已读会话');
  eq(railMod.matchesSessionChips(s2, {}, new Set(), new Set(['unread', 'running'])), true, '状态多选 OR');
  eq(railMod.matchesSessionChips(s1, {}, new Set(), new Set(['running'])), false, '运行芯片不命中失败会话');

  const now = Date.now();
  const pending = [
    { id: 'p1', title: '初始化任务', createdAt: now },
    { id: 's1', createdAt: now },
    { id: 'old', createdAt: now - 60_000 },
    { id: 'p1', createdAt: now },
  ];
  eq(railMod.livePendingSessions(pending, [s1], now, 20_000).map((p) => p.id), ['p1'], '占位行：真会话到达剔除、超时清理、去重');
  eq(railMod.PENDING_SESSION_TIMEOUT_MS, 20_000, '占位超时常量');

  // 渲染：筛选弹层承载 chips，侧栏默认不展开 + 占位行
  globalThis.window = { requestAnimationFrame: (fn) => fn(), localStorage: { getItem: () => null } };
  const props = {
    sessions: [s1, s2], selectedId: null, query: '', statusFilter: 'all', deletedCount: 0, showDeleted: false,
    workspaceRoots: ['/w/a'], drawerOpen: true, loading: false,
    onQueryChange() {}, onStatusFilterChange() {}, onToggleShowDeleted() {}, onSelect() {}, onRestore() {}, onRemove() {},
    pendingSessions: [{ id: 'p1', title: '初始化任务', createdAt: now }, { id: 's1', createdAt: now }, { id: 'old', createdAt: now - 60_000 }],
  };
  let nodes;
  function render() {
    cursor = 0;
    nodes = walk(Rail(props));
  }
  const byTestId = (id) => nodes.filter((n) => n.props?.['data-testid'] === id);
  render();
  eq(byTestId('wb-filter-panel')[0].props.hidden, true, '默认隐藏筛选弹层');
  eq(byTestId('wb-rail-scope').length, 0, '无筛选时无摘要');
  eq(byTestId('wb-workspace-filter')[0].props['aria-pressed'], false, '按钮默认无已选筛选');
  byTestId('wb-workspace-filter')[0].props.onClick();
  render();
  eq(byTestId('wb-filter-panel')[0].props.hidden, false, '现有筛选入口打开同一个弹层');
  eq(walk(byTestId('wb-filter-panel')[0]).filter((n) => n.props?.['data-testid'] === 'wb-rail-chips').length, 1, '芯片属于筛选弹层');
  eq(byTestId('wb-rail-kind-session').length, 1, '类型芯片：会话');
  eq(byTestId('wb-rail-kind-employee').length, 1, '类型芯片：员工');
  eq(byTestId('wb-rail-kind-localTask').length, 1, '类型芯片：本地任务');
  eq(byTestId('wb-rail-chip-unread').length, 1, '状态芯片：未读');
  eq(byTestId('wb-rail-chip-running').length, 1, '状态芯片：运行');
  eq(byTestId('wb-rail-chip-unread')[0].props['aria-pressed'], false, '芯片默认为未选');
  eq(byTestId('wb-pending-session-p1').length, 1, '未到达任务的初始化中占位行');
  ok(text(byTestId('wb-pending-session-p1')[0]).includes('初始化任务'), '占位行显示标题');
  ok(/初始化中|Initializing/.test(text(byTestId('wb-pending-session-p1')[0])), '占位行显示初始化中');
  eq(byTestId('wb-pending-session-s1').length, 0, '真会话到达后不再渲染占位行');
  eq(byTestId('wb-pending-session-old').length, 0, '超时占位行被清理不留幽灵行');

  // 点击状态芯片：只显示运行中会话
  byTestId('wb-rail-chip-running')[0].props.onClick();
  render();
  eq(byTestId('wb-rail-chip-running')[0].props['aria-pressed'], true, '状态芯片选中');
  const titles = () => byTestId('wb-session-title').map((n) => text(n));
  eq(titles(), ['Beta'], '运行芯片过滤掉失败会话');
  eq(byTestId('wb-workspace-filter')[0].props['aria-pressed'], true, '单独选择快捷状态也标记筛选已激活');
  ok(/运行|Running/.test(text(byTestId('wb-rail-scope')[0])), '摘要展示选中的快捷状态');
  byTestId('wb-rail-chip-unread')[0].props.onClick();
  render();
  eq(titles(), ['Beta'], '状态多选为 OR，不把未读运行会话过滤掉');
  byTestId('wb-rail-chip-unread')[0].props.onClick();
  render();
  eq(titles(), ['Beta'], '取消未读后仍按运行过滤');
  byTestId('wb-rail-chip-running')[0].props.onClick();
  render();
  eq(titles().sort(), ['Alpha', 'Beta'], '取消全部芯片恢复完整列表');

  // 类型芯片：注入分类器后员工面与状态面正交
  props.sessionKindOf = (session) => (session.id === 's2' ? 'employee' : 'session');
  render();
  byTestId('wb-rail-kind-employee')[0].props.onClick();
  render();
  eq(titles(), ['Beta'], '类型芯片只留员工会话');
  byTestId('wb-rail-chip-running')[0].props.onClick();
  render();
  eq(titles(), ['Beta'], '类型 × 运行同时命中');
  byTestId('wb-rail-kind-session')[0].props.onClick();
  render();
  eq(titles(), ['Beta'], '类型 × 运行仍为 AND（运行芯片还开着）');
  byTestId('wb-rail-chip-running')[0].props.onClick();
  render();
  eq(titles().sort(), ['Alpha', 'Beta'], '同面多选 OR');
  byTestId('wb-rail-chip-running')[0].props.onClick();
  render();
  byTestId('wb-rail-reset-filters')[0].props.onClick();
  render();
  eq(byTestId('wb-filter-panel')[0].props.hidden, true, '全量重置关闭弹层');
  eq(byTestId('wb-rail-scope').length, 0, '全量重置清除摘要');
  eq(byTestId('wb-rail-kind-employee')[0].props['aria-pressed'], false, '重置清除类型芯片');
  eq(byTestId('wb-rail-chip-running')[0].props['aria-pressed'], false, '重置清除快捷状态');
  eq(titles().sort(), ['Alpha', 'Beta'], '重置恢复列表');
  console.log('ok - SessionRail chips + optimistic placeholders');

  // ── MessageQueuePanel：未连接锁定 / 已送达待确认 / 单行失败原因 + 原地重试 ──
  {
    let locale = 'zh';
    const mqTexts = (() => {
      const file = new URL('../../message-queue-texts.ts', here);
      const js = ts.transpileModule(readFileSync(file, 'utf8'), {
        fileName: file.pathname,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      }).outputText;
      const mod = { exports: {} };
      new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
        if (spec === '../i18n') return { getRendererLocale: () => locale };
        throw new Error(`missing ${spec}`);
      });
      return mod.exports;
    })();
    let states = [];
    const refs = {};
    let hookIndex = 0;
    const reactStub = {
      ...react,
      __esModule: true,
      default: react,
      useState: (init) => {
        const i = hookIndex++;
        if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
        return [states[i], (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
      },
      useRef: (init) => {
        const i = hookIndex++;
        if (!(i in refs)) refs[i] = { current: init };
        return refs[i];
      },
    };
    const panelFile = new URL('../MessageQueuePanel.tsx', here);
    const panelJs = ts.transpileModule(readFileSync(panelFile, 'utf8'), {
      fileName: panelFile.pathname,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
    }).outputText;
    const panelMod = { exports: {} };
    new Function('exports', 'module', 'require', panelJs)(panelMod.exports, panelMod, (spec) => {
      if (spec === 'react') return reactStub;
      if (spec === '../message-queue-texts') return mqTexts;
      throw new Error(`missing queue dep ${spec}`);
    });
    const { MessageQueuePanel } = panelMod.exports;
    const byId = (tree, id) => walk(tree).filter((n) => n.props?.['data-testid'] === id);
    const items = [{ id: 'a', text: '第一条', createdAt: 1 }, { id: 'b', text: '第二条', createdAt: 2 }];
    const sent = [];
    const renderQueue = (extra = {}) => {
      states = []; hookIndex = 0;
      return MessageQueuePanel({
        items, active: true,
        onEdit: () => true, onRemove: () => {}, onClear: () => {}, onSend: (id) => sent.push(id),
        ...extra,
      });
    };
    const base = renderQueue();
    eq(byId(base, 'wb-queue-send').length, 2, '已连接时每行有发送按钮');
    eq(byId(base, 'wb-queue-send')[0].props.disabled, false, '队首可发送');
    eq(byId(base, 'wb-queue-send')[1].props.disabled, true, '非队首禁用');

    const offline = renderQueue({ connected: false });
    eq(byId(offline, 'wb-queue-offline').length, 1, '未连接显示锁定状态');
    eq(byId(offline, 'wb-queue-send').length, 0, '未连接不渲染假发送按钮');
    eq(byId(offline, 'wb-queue-locked').length, items.length, '每行显示未连接锁定');
    eq(byId(offline, 'wb-queue-send').length, 0, '未连接没有可点发送');

    const offlineError = renderQueue({ connected: false, error: 'ECONNREFUSED' });
    eq(byId(offlineError, 'wb-queue-error').length, 1, '失败原因仍显示');
    eq(byId(offlineError, 'wb-queue-retry').length, 0, '未连接不渲染假重试按钮');
    eq(byId(offlineError, 'wb-queue-retry-locked').length, 1, '未连接显示暂不能重试');

    const delivered = renderQueue({ awaitingConfirmIds: ['a'] });
    eq(byId(delivered, 'wb-queue-delivered').length, 1, '已送达待确认显示态');
    eq(byId(delivered, 'wb-queue-send')[0].props.disabled, true, '待确认时不可重复发送');

    const failed = renderQueue({ error: '超时：远端无响应' });
    const reason = byId(failed, 'wb-queue-error-reason')[0];
    ok(Boolean(reason), '失败原因单行显示');
    ok(String(reason.props.className).includes('truncate'), '失败原因单行截断');
    ok(String(reason.props.title).includes('超时：远端无响应'), '截断后 title 保留完整原因');
    const retry = byId(failed, 'wb-queue-retry')[0];
    ok(String(retry.props.className).includes('min-w-[24px]'), '重试按钮 ≥24×24');
    ok(String(retry.props.className).includes('min-h-[24px]'), '重试按钮高度 ≥24');
    retry.props.onClick();
    eq(sent, ['a'], '失败后原地重试发送队首');
    ok(!('connect' in MessageQueuePanel.prototype), '面板为函数组件');
    console.log('ok - MessageQueuePanel offline lock / delivered / inline retry');
  }

  // ── ConversationStep：审批回执行 ──────────────────────────────────────────
  {
    const loadTs = (rel, depsMap) => {
      const file = new URL(rel, here);
      const js = ts.transpileModule(readFileSync(file, 'utf8'), {
        fileName: file.pathname,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
      }).outputText;
      const mod = { exports: {} };
      new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
        if (Object.prototype.hasOwnProperty.call(depsMap, spec)) return depsMap[spec];
        throw new Error(`missing ConversationStep dep ${spec}`);
      });
      return mod.exports;
    };
    const stepDeps = {
      react,
      'lucide-react': lucideStub,
      '../../ui': uiStub,
      '../types': {},
      '../view-model': { formatClock: (value) => `clock:${value}`, messageViewOf: () => ({ displayKind: 'text' }) },
      './shared': { t: (key) => key },
      '../texts': { lt: (key) => key },
      '../message-render-texts': { messageRenderT: (key) => key },
      './MarkdownProse': { MarkdownProse: () => null, copyTextToClipboard: async () => true },
      './conversation-message-parts': {
        ApprovalCardHeader: () => null, ApprovalCommandStrip: () => null,
        ApprovalAffectedPaths: (p) => react.createElement('div', { 'data-testid': 'wb-approval-affected-paths' }, (p.paths || []).join(',')),
        ApprovalResolvedFooter: (p) => react.createElement('div', { 'data-testid': 'resolved-footer' }, p.item?.status),
        ApprovalScopeOptionList: () => null, ApprovalTechnicalDetails: () => null, deriveApprovalEffects: () => [],
      },
    };
    const stepMod = loadTs('../ConversationStep.tsx', stepDeps);
    const at = '2026-01-02T03:04:05.000Z';
    const pendingItem = { key: 'k1', title: '部署', detail: '', createdAt: at, status: 'pending' };
    eq(stepMod.approvalEchoOf(pendingItem, at), null, 'pending 无回执行（不伪造结果）');
    const granted = { ...pendingItem, status: 'granted', scope: 'once' };
    const echoOf = stepMod.approvalEchoOf(granted, at);
    eq(echoOf.result, 'allowed', '允许结果词');
    eq(echoOf.scope, 'once', '范围来自本地投影');
    eq(echoOf.at, at, '时间为本地投影时刻');
    eq(echoOf.localOnly, true, '标注仅本地投影');
    eq(stepMod.approvalEchoOf({ ...pendingItem, status: 'denied' }, at).result, 'denied', '拒绝结果词');
    eq(stepMod.approvalEchoOf({ ...pendingItem, status: 'granted' }, at).scope, null, '缺 scope 不猜，保持 null');

    const echoTree = stepMod.ApprovalEchoRow({ item: granted, at });
    const echoNodes = walk(echoTree).filter((n) => n.props?.['data-testid'] === 'wb-approval-echo');
    eq(echoNodes.length, 1, '回执行渲染');
    eq(echoNodes[0].props['data-echo-result'], 'allowed', '回执行结果词');
    eq(echoNodes[0].props['data-echo-local'], 'true', '回执行只读本地投影标记');
    ok(text(echoTree).includes('localWb.approval.granted'), '允许结果文案');
    ok(text(echoTree).includes('localWb2.approval.once'), '范围文案');
    ok(text(echoTree).includes(`clock:${at}`), '本地时间显示');
    ok(/本地投影|Local projection/.test(text(echoTree)), '标注本地投影');
    eq(stepMod.ApprovalEchoRow({ item: pendingItem, at }) === null, true, 'pending 不渲染回执行');

    const card = stepMod.ConversationApprovalCard({ item: { ...granted }, actingKey: null, onDecide: () => {} });
    eq(walk(card).filter((n) => n.props?.['data-testid'] === 'wb-approval-echo').length, 1, '已决卡片追加只读回执行');
    const pendingCard = stepMod.ConversationApprovalCard({ item: { ...pendingItem }, actingKey: null, onDecide: () => {} });
    eq(walk(pendingCard).filter((n) => n.props?.['data-testid'] === 'wb-approval-echo').length, 0, '待决卡片不显示回执行');
    // R16：只按宿主给的 optionIds 渲染；缺失即降级，绝不合成按钮。
    eq(
      stepMod.approvalOptionsOf({ ...pendingItem, optionIds: ['grant_once', 'deny'] }),
      { hasOptions: true, grantScopes: ['once'], canDeny: true },
      '按宿主 optionIds 收敛可选范围与拒绝',
    );
    eq(stepMod.approvalOptionsOf({ ...pendingItem, optionIds: [] }).hasOptions, false, '空 optionIds 即降级');
    eq(stepMod.approvalOptionsOf(pendingItem).hasOptions, false, '缺 optionIds 即降级');
    const degradedCard = stepMod.ConversationApprovalCard({ item: { ...pendingItem }, actingKey: null, onDecide: () => {} });
    eq(
      walk(degradedCard).filter((n) => n.props?.['data-testid'] === 'wb-approval-no-options').length,
      1,
      '缺 optionIds 渲染显式降级态',
    );
    eq(
      walk(degradedCard).filter((n) => typeof n.props?.className === 'string' && n.props.className.includes('wb-approval-grant-btn')).length,
      0,
      '降级态不出猜测的允许按钮',
    );
    const factCard = stepMod.ConversationApprovalCard({
      item: { ...pendingItem, optionIds: ['grant_once', 'deny'], policyFingerprint: 'abc123', argsDigest: 'def456', affectedPaths: ['src/a.ts'] },
      actingKey: null,
      onDecide: () => {},
    });
    eq(
      walk(factCard).filter((n) => n.props?.['data-testid'] === 'wb-approval-affected-paths').length,
      1,
      '宿主给的影响路径进入卡片',
    );
    console.log('ok - ConversationStep approval echo');
  }
} finally {
  if (oldWindow === undefined) delete globalThis.window;
  else globalThis.window = oldWindow;
}

console.log(`ok - r16 desktop interactions (${checks} checks)`);
