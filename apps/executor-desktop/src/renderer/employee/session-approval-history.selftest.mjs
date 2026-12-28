/**
 * C9 审批历史（渲染层）自检 —— 裸 Node，无 Electron / 无浏览器 / 无真网。
 *
 * 运行：node src/renderer/employee/session-approval-history.selftest.mjs
 *
 * 判据（每条都能红）：
 *  ① 文案：zh/en 键位严格一致，且「只读」「不能批准」这类事实性措辞在位；
 *  ② 归一：非数组 → null（坏形状不冒充空历史）；缺键/缺工具名整行丢弃；坏列降级；
 *  ③ 筛选：历史小节只列已决行（pending 留给待审批区块），同键去重且保持原顺序；
 *  ④ 描述：grant/deny/expired/unknown 四类决定 + scope 标签 + 「已执行 / 批准后
 *     未执行 / 不适用」三态；
 *  ⑤ 导出合并：按 approvalKey 去重、**已决覆盖待决**、decision 明确（含 expired）、
 *     顺序按 createdAt 升序、只剩待决的行不丢；
 *  ⑥ 组件：加载 / 空 / 失败可重试 / 列表四态；列表行含工具名、决定、范围、处置人、
 *     决定时间、理由；**一个写按钮都没有**（只读证据，不是操作台）；
 *  ⑦ 接线（静态）：SessionPane 把「待决 ∪ 已决」与产物交给导出按钮、挂载历史小节；
 *     SessionArtifactsSection 仅成功路径回传产物；
 *  ⑧ 导出文档：处置人出现在审批段、expired 有独立标签、审批键不外泄。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { createLucideStub, createUiStub } from '../local-agent/selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function compileTs(file, jsx = ts.JsxEmit.React) {
  return ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx,
      esModuleInterop: true,
    },
  }).outputText;
}

function loadTsModule(file, deps = {}, jsx) {
  const js = compileTs(file, jsx);
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`session-approval-history selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// ── 模块装配 ────────────────────────────────────────────────────────────────

const i18nZh = { resolveRendererLocale: () => 'zh' };
const i18nEn = { resolveRendererLocale: () => 'en' };

const view = loadTsModule(resolve(here, 'session-approval-history-view.ts'), {
  '../i18n': i18nZh,
  './model': {},
  './employee-session-export': {},
});
const viewEn = loadTsModule(resolve(here, 'session-approval-history-view.ts'), {
  '../i18n': i18nEn,
  './model': {},
  './employee-session-export': {},
});

// 真实导出模块（脱敏 + 段落渲染都用它，不给替身，避免「替身同意、真实现不同意」）。
const exportMod = loadTsModule(
  resolve(here, 'employee-session-export.ts'),
  {
    '../local-agent/api': { downloadJsonFile: () => {}, downloadMarkdownFile: () => true },
    './model': {},
  },
);

const UI = createUiStub(React.createElement);

// C8/C6：审批行现在还要时效结论与锚点 id ⇒ 加载**真实**模块（不给替身，避免
// 「替身同意、真实现不同意」）。
const expiryZh = loadTsModule(resolve(here, 'approval-expiry.ts'), { '../i18n': i18nZh });
const expiryEn = loadTsModule(resolve(here, 'approval-expiry.ts'), { '../i18n': i18nEn });
const linkZh = loadTsModule(resolve(here, 'approval-link.ts'), { '../i18n': i18nZh });
const linkEn = loadTsModule(resolve(here, 'approval-link.ts'), { '../i18n': i18nEn });

function loadComponent(i18n) {
  const viewModule = i18n === i18nEn ? viewEn : view;
  return loadTsModule(
    resolve(here, 'SessionApprovalHistory.tsx'),
    {
      react: { ...React, __esModule: true, default: React },
      '../ui': UI,
      'lucide-react': createLucideStub(React.createElement),
      './session-approval-history-view': viewModule,
      './approval-expiry': i18n === i18nEn ? expiryEn : expiryZh,
      './approval-link': i18n === i18nEn ? linkEn : linkZh,
    },
    ts.JsxEmit.React,
  ).SessionApprovalHistory;
}

const SessionApprovalHistory = loadComponent(i18nZh);

function row(overrides = {}) {
  return {
    approvalKey: 'apr-1',
    toolName: 'update_task',
    status: 'granted',
    scope: 'once',
    reason: 'write 类操作需要人工点头',
    preview: null,
    decidedBy: 'u1',
    decidedAt: '2026-01-02T03:04:05.000Z',
    consumedAt: '2026-01-02T03:05:00.000Z',
    createdAt: '2026-01-02T03:00:00.000Z',
    // C8：默认「服务端没给时效」（存量行），需要时按行覆盖。
    expiresAt: null,
    expiredAt: null,
    ...overrides,
  };
}

// ── ① 文案 ─────────────────────────────────────────────────────────────────

test('zh/en 文案键位严格一致，只读语义在位', () => {
  const zh = Object.keys(view.APPROVAL_HISTORY_TEXTS.zh).sort();
  const en = Object.keys(view.APPROVAL_HISTORY_TEXTS.en).sort();
  assert.deepEqual(en, zh, 'zh/en 键位必须逐字一致');
  assert.equal(view.tApprovalHistory('employee.approvalHistory.title'), '审批历史');
  const readonly = view.tApprovalHistory('employee.approvalHistory.readonly');
  assert.ok(readonly.includes('只读'), `只读措辞缺失：${readonly}`);
  assert.ok(readonly.includes('不能批准'), `必须说明这里不能批准：${readonly}`);
  assert.equal(viewEn.tApprovalHistory('employee.approvalHistory.title'), 'Approval history');
  assert.equal(view.tApprovalHistory('employee.approvalHistory.decision.grant'), '已批准');
  assert.equal(view.tApprovalHistory('employee.approvalHistory.decision.deny'), '已拒绝');
  assert.ok(
    view.tApprovalHistory('employee.approvalHistory.decision.expired').includes('超时'),
    'expired 要明说超时，不能混进「已拒绝」',
  );
});

// ── ② 归一 ─────────────────────────────────────────────────────────────────

test('归一：非数组 → null；缺键/缺工具名整行丢弃；坏列降级', () => {
  assert.equal(view.normalizeApprovalHistoryView(null), null);
  assert.equal(view.normalizeApprovalHistoryView({ data: [] }), null);
  assert.deepEqual(view.normalizeApprovalHistoryView([]), []);

  const rows = view.normalizeApprovalHistoryView([
    row(),
    row({ approvalKey: '  ' }),
    row({ toolName: null }),
    'nope',
    null,
  ]);
  assert.equal(rows.length, 1, '坏行必须整行丢弃');
  assert.equal(rows[0].approvalKey, 'apr-1');

  const broken = view.normalizeApprovalHistoryRowView(
    row({ status: undefined, scope: 'forever', decidedAt: 'not-a-date', decidedBy: 5, reason: '' }),
  );
  assert.equal(broken.status, 'unknown', '缺状态 → unknown，不假设 pending');
  assert.equal(broken.scope, null);
  assert.equal(broken.decidedAt, null, '坏时间不得兜底成当前时间');
  assert.equal(broken.decidedBy, null);
  assert.equal(broken.reason, null);
});

// C8：时效两列同样**逐列**归一 —— 只有合法 ISO 时间才留，坏值/缺键 → null
// （「未提供时效」是事实，不能拿 createdAt 现算一个出来）。
test('归一：时效两列只认合法时间，坏值/缺键 → null', () => {
  const kept = view.normalizeApprovalHistoryRowView(
    row({ expiresAt: '2026-01-09T03:00:00.000Z', expiredAt: '2026-01-09T03:00:00.000Z' }),
  );
  assert.equal(kept.expiresAt, '2026-01-09T03:00:00.000Z');
  assert.equal(kept.expiredAt, '2026-01-09T03:00:00.000Z');

  const missing = view.normalizeApprovalHistoryRowView(row({ expiresAt: undefined, expiredAt: undefined }));
  assert.equal(missing.expiresAt, null);
  assert.equal(missing.expiredAt, null);

  const broken = view.normalizeApprovalHistoryRowView(row({ expiresAt: 'not-a-date', expiredAt: 42 }));
  assert.equal(broken.expiresAt, null);
  assert.equal(broken.expiredAt, null);
});

test('归一：超长文本按列截断（preview 2KB / 短文本 500）', () => {
  const long = view.normalizeApprovalHistoryRowView(
    row({ preview: 'y'.repeat(5_000), reason: 'x'.repeat(900) }),
  );
  assert.equal(long.preview.length, 2_048);
  assert.equal(long.reason.length, 500);
});

// ── ③ 筛选 ─────────────────────────────────────────────────────────────────

test('只列已决行：pending 留给待审批区块，同键去重，保持后端顺序', () => {
  const rows = [
    row({ approvalKey: 'a', status: 'granted' }),
    row({ approvalKey: 'b', status: 'pending', decidedBy: null, decidedAt: null, consumedAt: null }),
    row({ approvalKey: 'c', status: 'denied' }),
    row({ approvalKey: 'a', status: 'denied' }),
  ];
  const picked = view.selectDecidedApprovals(rows);
  assert.deepEqual(picked.map((r) => r.approvalKey), ['a', 'c']);
  assert.equal(picked[0].status, 'granted', '同键保留第一条，不被后到行改写');
  assert.equal(view.isDecidedApproval(row({ status: 'pending' })), false);
  for (const status of ['granted', 'consumed', 'denied', 'expired', 'revoked', 'weird']) {
    assert.equal(view.isDecidedApproval(row({ status })), true, `${status} 属历史事实`);
  }
});

// ── ④ 描述 ─────────────────────────────────────────────────────────────────

test('描述：四类决定 + scope 标签 + 执行三态', () => {
  const cases = [
    ['granted', 'grant', '已批准'],
    ['consumed', 'grant', '已批准'],
    ['denied', 'deny', '已拒绝'],
    ['expired', 'expired', '已超时（系统收口）'],
    ['weird', 'unknown', '未知状态'],
  ];
  for (const [status, decision, label] of cases) {
    const d = view.describeApprovalHistoryRow(row({ status }));
    assert.equal(d.decision, decision, `${status} → ${decision}`);
    assert.equal(d.decisionLabel, label);
  }

  const executed = view.describeApprovalHistoryRow(row({ status: 'consumed' }));
  assert.equal(executed.execution, 'executed');
  assert.equal(executed.executionLabel, '已执行');

  const grantedNoExec = view.describeApprovalHistoryRow(row({ status: 'granted', consumedAt: null }));
  assert.equal(grantedNoExec.execution, 'notExecuted', '批准但没执行必须能读出来');
  assert.equal(grantedNoExec.executionLabel, '批准后未执行');

  assert.equal(view.describeApprovalHistoryRow(row({ status: 'denied' })).execution, null);

  assert.equal(view.describeApprovalHistoryRow(row({ scope: 'session' })).scopeLabel, '本会话');
  assert.equal(view.describeApprovalHistoryRow(row({ scope: 'once' })).scopeLabel, '一次性');
  assert.equal(view.describeApprovalHistoryRow(row({ scope: null })).scopeLabel, '未记录');
  assert.equal(
    view.describeApprovalHistoryRow(row({ decidedBy: null })).operator,
    '未记录',
    '缺处置人必须如实说未记录，不编造当前用户',
  );
});

// ── ⑤ 导出合并 ─────────────────────────────────────────────────────────────

test('导出合并：按 approvalKey 去重，已决覆盖待决，decision 明确', () => {
  const pending = [
    { approvalKey: 'a', sessionId: 's', sessionTitle: null, toolName: 'update_task', reason: 'r', preview: null, createdAt: '2026-01-02T03:00:00.000Z' },
    { approvalKey: 'b', sessionId: 's', sessionTitle: null, toolName: 'notify.send', reason: 'r2', preview: null, createdAt: '2026-01-02T02:00:00.000Z' },
  ];
  const history = [
    row({ approvalKey: 'a', status: 'denied', scope: 'once', decidedAt: '2026-01-02T03:30:00.000Z', consumedAt: null }),
    row({
      approvalKey: 'c',
      status: 'expired',
      decidedBy: null,
      decidedAt: '2026-01-02T01:00:00.000Z',
      consumedAt: null,
      createdAt: '2026-01-02T01:00:00.000Z',
    }),
  ];
  const merged = view.mergeApprovalsForExport(pending, history);
  assert.deepEqual(merged.map((m) => m.approvalKey), ['c', 'b', 'a'], '按 createdAt 升序（缺时间排最后）');
  const byKey = Object.fromEntries(merged.map((m) => [m.approvalKey, m]));
  assert.equal(byKey.a.decision, 'deny', '已决覆盖待决');
  assert.equal(byKey.a.decidedAt, '2026-01-02T03:30:00.000Z');
  assert.equal(byKey.b.decision, 'pending', '只有待办的行仍导出为 pending');
  assert.equal(byKey.c.decision, 'expired', 'expired 是独立决定，不写成 pending');
});

test('导出合并：status → decision 覆盖全部状态', () => {
  assert.equal(view.exportDecisionOf('pending'), 'pending');
  assert.equal(view.exportDecisionOf('granted'), 'grant');
  assert.equal(view.exportDecisionOf('consumed'), 'grant');
  assert.equal(view.exportDecisionOf('denied'), 'deny');
  assert.equal(view.exportDecisionOf('expired'), 'expired');
  assert.equal(view.exportDecisionOf('revoked'), 'pending');
  assert.equal(view.exportDecisionOf('weird'), 'pending');
});

test('导出合并：空输入 → 空数组，且不返回 null', () => {
  assert.deepEqual(view.mergeApprovalsForExport([], []), []);
});

// ── ⑥ 组件 ─────────────────────────────────────────────────────────────────

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return out;
  }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.props?.children !== undefined) walk(node.props.children, out);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node === 'object' && node.props) return textOf(node.props.children);
  return '';
}

function findByTestId(tree, id) {
  return walk(tree).filter((node) => node.props?.['data-testid'] === id);
}

test('组件：加载态只说读取中，不显示空态文案', () => {
  const tree = SessionApprovalHistory({ rows: [], state: 'loading' });
  const all = textOf(tree);
  assert.ok(all.includes('读取审批历史'), all);
  assert.equal(findByTestId(tree, 'employee-session-approval-history-empty').length, 0);
  assert.equal(findByTestId(tree, 'employee-session-approval-history-item').length, 0);
});

test('组件：空态如实说「还没有已处置的审批」', () => {
  const tree = SessionApprovalHistory({ rows: [], state: 'ready' });
  const empty = findByTestId(tree, 'employee-session-approval-history-empty');
  assert.equal(empty.length, 1);
  assert.ok(textOf(empty[0]).includes('还没有已处置的审批'));
  // 只有 pending 行时同样是空态（pending 不在历史小节里重复渲染）。
  const onlyPending = SessionApprovalHistory({
    rows: [row({ status: 'pending', decidedBy: null, decidedAt: null, consumedAt: null })],
    state: 'ready',
  });
  assert.equal(findByTestId(onlyPending, 'employee-session-approval-history-item').length, 0);
});

test('组件：失败态可重试（点一次调一次 onRetry）', () => {
  let retried = 0;
  const tree = SessionApprovalHistory({
    rows: [],
    state: 'error',
    error: 'AGENT_SESSION_NOT_FOUND',
    onRetry: () => {
      retried += 1;
    },
  });
  const alert = findByTestId(tree, 'employee-session-approval-history-error');
  assert.equal(alert.length, 1);
  assert.ok(textOf(alert[0]).includes('AGENT_SESSION_NOT_FOUND'), '透传服务端原因');
  const retry = findByTestId(tree, 'employee-session-approval-history-retry');
  assert.equal(retry.length, 1);
  retry[0].props.onClick();
  assert.equal(retried, 1);
});

test('组件：列表渲染工具名/决定/范围/处置人/决定时间/理由，且没有写按钮', () => {
  const tree = SessionApprovalHistory({
    rows: [
      row({ approvalKey: 'a', status: 'consumed', toolName: 'update_task' }),
      row({ approvalKey: 'b', status: 'denied', toolName: 'notify.send', scope: 'session', reason: '目标不可信', consumedAt: null, decidedBy: 'u2' }),
      row({ approvalKey: 'c', status: 'pending', decidedBy: null, decidedAt: null, consumedAt: null }),
    ],
    state: 'ready',
  });
  const items = findByTestId(tree, 'employee-session-approval-history-item');
  assert.equal(items.length, 2, 'pending 行不进历史小节');

  const text = textOf(tree);
  assert.ok(text.includes('update_task'), '工具名');
  assert.ok(text.includes('已批准'), '决定');
  assert.ok(text.includes('已执行'), '执行事实');
  assert.ok(text.includes('notify.send'));
  assert.ok(text.includes('已拒绝'));
  assert.ok(text.includes('本会话'), 'scope 标签');
  assert.ok(text.includes('目标不可信'), '理由全文');
  assert.ok(text.includes('u2'), '处置人');
  assert.ok(text.includes('2026-01-02'), '决定时间');

  // 只读证据：没有批准/拒绝按钮，也没有任何 onClick 写入口。
  const clickable = walk(tree).filter((node) => typeof node.props?.onClick === 'function');
  assert.equal(clickable.length, 0, `历史小节不得有可点写入口，实际 ${clickable.length} 个`);
  // 列表态一个 Button 都不该有（重试按钮只在失败态）=> 历史小节没有写入口。
  const buttons = walk(tree).filter((node) => node.type === UI.Button);
  assert.equal(buttons.length, 0, `历史小节不得渲染按钮，实际 ${buttons.length} 个`);
  assert.ok(!text.includes('仅此一次'), '不得出现批准弹窗里的范围选项文案');
});

// ── C8：历史行展示时效（服务端给的绝对值倒计时）─────────────────────────────

test('组件：行内有「还有 N 天 / 今天到期 / 系统已关闭 / 未提供时效」四态', () => {
  const now = Date.now();
  const inThreeDays = new Date(now + 3 * 24 * 60 * 60 * 1000).toISOString();
  const inOneHour = new Date(now + 60 * 60 * 1000).toISOString();
  const longPast = new Date(now - 60 * 1000).toISOString();

  const tree = SessionApprovalHistory({
    rows: [
      row({ approvalKey: 'a', status: 'granted', expiresAt: inThreeDays }),
      row({ approvalKey: 'b', status: 'granted', expiresAt: inOneHour }),
      row({ approvalKey: 'c', status: 'expired', expiresAt: longPast, expiredAt: longPast, consumedAt: null, decidedBy: 'system:approval-ttl' }),
      row({ approvalKey: 'd', status: 'denied', expiresAt: null, expiredAt: null, consumedAt: null }),
    ],
    state: 'ready',
  });

  const spans = findByTestId(tree, 'employee-session-approval-history-expiry');
  assert.equal(spans.length, 4, '每一行都要给出时效结论（缺字段也要明说）');
  assert.deepEqual(
    spans.map((node) => node.props['data-expiry-state']),
    ['normal', 'dueSoon', 'expired', 'unknown'],
  );

  const text = textOf(tree);
  assert.ok(text.includes('还有 3 天'), text);
  assert.ok(text.includes('今天到期'), text);
  assert.ok(text.includes('系统已关闭（超时）'), 'expired 行必须明说被系统关掉');
  assert.ok(text.includes('未提供时效'), '缺字段行必须明说没给时效，不能猜');

  // 「到期」不等于「系统已关闭」：status 不是 expired 的行不得说被关掉。
  const grantedLongPast = SessionApprovalHistory({
    rows: [row({ approvalKey: 'e', status: 'granted', expiresAt: longPast, expiredAt: longPast })],
    state: 'ready',
  });
  assert.ok(textOf(grantedLongPast).includes('已过有效期'), '过期的 granted 行只能说已过有效期');
  assert.ok(!textOf(grantedLongPast).includes('系统已关闭'), '不得把过有效期渲染成系统关闭');
});

test('组件：历史行挂稳定锚点 id（供工具调用行跳转）', () => {
  const tree = SessionApprovalHistory({ rows: [row({ approvalKey: 'apr-x' })], state: 'ready' });
  const [item] = findByTestId(tree, 'employee-session-approval-history-item');
  assert.equal(item.props.id, 'approval-history-apr-x');
});

// ── ⑦ 接线（静态） ──────────────────────────────────────────────────────────

test('SessionPane 接线：导出带「待决 ∪ 已决」与已加载产物，并挂载历史小节', () => {
  const pane = readFileSync(resolve(here, 'SessionPane.tsx'), 'utf8');
  assert.ok(pane.includes('mergeApprovalsForExport(approvals, approvalHistory)'), '导出审批段未合并历史');
  assert.ok(pane.includes('artifacts={artifacts}'), '导出未带产物');
  assert.ok(pane.includes('onArtifactsLoaded={setArtifacts}'), '产物回传未接线');
  assert.ok(pane.includes('<SessionApprovalHistory'), '历史小节未挂载');
  assert.ok(pane.includes('onRetry={() => void refresh()}'), '历史失败必须可重试');
  assert.ok(pane.includes('api.listSessionApprovalHistory(sessionId)'), '历史数据未取自新读面');
  assert.ok(pane.includes('setArtifacts(null)'), '切会话必须清空产物回传值（防串号）');
});

test('SessionArtifactsSection：仅成功路径回传产物，失败不清空上层', () => {
  const src = readFileSync(resolve(here, 'SessionPaneParts.tsx'), 'utf8');
  const load = src.slice(src.indexOf('const load = React.useCallback'), src.indexOf('}, [sessionId, onArtifactsLoaded]);'));
  assert.ok(load.includes('onArtifactsLoaded?.(page.items)'), '成功路径未回传');
  const errorBranch = load.slice(load.indexOf('catch (err)'));
  assert.ok(!errorBranch.includes('onArtifactsLoaded'), '失败路径不得回传（否则抖动清空产物清单）');
  assert.ok(src.includes('onArtifactsLoaded?: (items: EmployeeArtifactView[]) => void'), '可选回调签名缺失');
});

// ── ⑧ 导出文档 ─────────────────────────────────────────────────────────────

test('导出文档：处置人/超时标签进审批段，审批键不外泄', () => {
  const merged = view.mergeApprovalsForExport(
    [],
    [
      row({ approvalKey: 'a', status: 'granted', toolName: 'update_task', decidedBy: 'u1' }),
      row({ approvalKey: 'b', status: 'expired', toolName: 'notify.send', decidedBy: null, consumedAt: null }),
    ],
  );
  const detail = {
    session: { id: 's-1', status: 'succeeded', title: '会话', summary: '', errorMessage: '', waitingFor: '' },
    steps: [],
    toolCalls: [],
    childrenCount: 0,
    approvals: merged,
    artifacts: [{ name: '报告.md', executionId: 'exec-1', sizeBytes: 12, contentType: 'text/markdown', createdAt: null, downloadUrl: 'https://x/y?sig=1' }],
  };
  const md = exportMod.employeeSessionMarkdown(detail, { exportedAt: '2026-01-02T05:00:00.000Z' });
  assert.ok(md.includes('处置人：u1'), '决定人必须进文档');
  assert.ok(md.includes('已超时'), 'expired 有独立标签');
  assert.ok(!md.includes('apr-'), '审批键不得进文档');
  assert.ok(!md.includes('sig=1'), '签名直链不得进文档');

  const json = exportMod.employeeSessionJson(detail, { exportedAt: '2026-01-02T05:00:00.000Z' });
  assert.deepEqual(json.approvals.map((a) => a.decision), ['grant', 'expired']);
  assert.equal(json.approvals[0].decidedBy, 'u1');
  assert.equal(json.approvals[1].decidedBy, '', '缺处置人 → 空串（未记录），不编造');
  assert.ok(!('approvalKey' in json.approvals[0]), 'JSON 审批行不带审批键');
  assert.equal(json.artifacts.length, 1, '产物段有内容');
  assert.ok(md.includes('报告.md'), '产物名进文档');
  assert.ok(md.includes('exec-1'), '产物 executionId 进文档');
});

console.log(`\nsession-approval-history selftest: ${passed} cases passed`);
