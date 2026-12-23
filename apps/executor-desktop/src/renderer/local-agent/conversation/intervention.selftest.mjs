/**
 * R31 intervention（审批 ∪ 提问）纯模块自检。
 *
 * 运行：node apps/executor-desktop/src/renderer/local-agent/conversation/intervention.selftest.mjs
 * 覆盖：归一化（LocalApproval / LocalStep + MessageViewMeta）→ 状态流转 / 终态吸收 /
 *       在途防重 / 一份 resolve 载荷 / zh-en 文案成对 / AskUserCard 渲染与交互
 *       （最小 hooks 替身，内存态，不启动 Electron/DOM）。
 *
 * 未接共享 runner（由 lead 接入 local-agent.selftest.mjs 的 spec 列表）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { createLucideStub, createUiStub } from '../selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };

function loadTs(rel, deps = {}) {
  const file = resolve(here, rel);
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
    throw new Error(`intervention selftest: 未注入依赖 ${spec}（${rel}）`);
  });
  return mod.exports;
}

const iv = loadTs('intervention.ts');
const {
  INTERVENTION_STATUSES,
  INTERVENTION_TERMINAL_STATUSES,
  isInterventionTerminal,
  normalizeApprovalIntervention,
  normalizeAskIntervention,
  normalizeInterventions,
  pendingInterventions,
  reconcileInterventions,
  isAskSlaExpired,
  createInterventionState,
  canSubmitIntervention,
  interventionReducer,
  effectiveInterventionStatus,
  decisionOutcome,
  buildAskResolvePayload,
  buildApprovalResolvePayload,
} = iv;

const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const ASK_ID = '11111111-2222-3333-4444-555555555555';

// ── ① 审批归一化：只用 LocalApproval 已有字段 ───────────────────────────────
const approvalPending = {
  key: 'trial-1',
  title: '第 1 轮试跑审批',
  detail: '候选：改 a.ts',
  createdAt: '2026-12-21T10:00:00.000Z',
  status: 'pending',
  scope: 'once',
  tool: 'local.trialRun',
};
{
  const a = normalizeApprovalIntervention(approvalPending, { now: NOW });
  eq(a.id, 'approval:trial-1', '审批稳定 id');
  eq(a.kind, 'approval', 'kind=approval');
  eq(a.status, 'pending', 'pending→pending');
  eq(a.sourceStatus, 'pending', '保留后端原始状态');
  eq(a.approvalKey, 'trial-1', '保留 approvalKey');
  eq(a.title, approvalPending.title, 'title 原样');
  eq(a.detail, approvalPending.detail, 'detail 原样');
  eq(a.scope, 'once', 'scope 原样');
  eq(a.tool, 'local.trialRun', 'tool 原样');
  eq(a.createdAt, approvalPending.createdAt, 'createdAt 原样');
  eq(a.localReason, undefined, '来源 pending 无本地原因');

  eq(normalizeApprovalIntervention({ ...approvalPending, status: 'granted' }).status, 'answered', 'granted→answered');
  eq(normalizeApprovalIntervention({ ...approvalPending, status: 'denied' }).status, 'declined', 'denied→declined');
  eq(normalizeApprovalIntervention({ ...approvalPending, status: 'weird' }).status, 'unavailable', '未知状态→unavailable');
  eq(normalizeApprovalIntervention({ ...approvalPending, status: 'weird' }).localReason, 'unknown-status', '未知状态带本地原因');
  eq(normalizeApprovalIntervention({ ...approvalPending, key: '' }), null, '缺 key → null');
  eq(normalizeApprovalIntervention(null), null, 'null → null');
  eq(normalizeApprovalIntervention(undefined), null, 'undefined → null');

  // 本地派生「请求已失效」：present:false / 会话终态 → withdrawn；终态审批保持原状态。
  eq(normalizeApprovalIntervention(approvalPending, { present: false }).status, 'withdrawn', 'present:false→withdrawn');
  eq(normalizeApprovalIntervention(approvalPending, { present: false }).localReason, 'request-gone', 'request-gone 原因');
  for (const sessionStatus of ['succeeded', 'failed', 'cancelled']) {
    const ended = normalizeApprovalIntervention(approvalPending, { sessionStatus });
    eq(ended.status, 'withdrawn', `会话 ${sessionStatus} → withdrawn`);
    eq(ended.localReason, 'session-ended', `会话 ${sessionStatus} localReason`);
  }
  for (const sessionStatus of ['waiting_approval', 'running', 'queued', 'idle', undefined]) {
    eq(normalizeApprovalIntervention(approvalPending, { sessionStatus }).status, 'pending', `会话 ${sessionStatus} 仍 pending`);
  }
  eq(normalizeApprovalIntervention({ ...approvalPending, status: 'granted' }, { sessionStatus: 'cancelled' }).status, 'answered',
    '已 granted 不因会话结束回退');
  eq(normalizeApprovalIntervention({ ...approvalPending, scope: 'all' }).scope, undefined, '非法 scope 不保留');
}

// ── ② 提问归一化：LocalStep + 既有 messageViewOf 派生的 MessageViewMeta ──────
function askPayload(overrides = {}) {
  return {
    displayKind: 'ask',
    decisionId: ASK_ID,
    question: '预算冲突，选 A 还是 B？',
    options: [
      { key: 'A', label: '采用客户口径' },
      { key: 'B', label: '采用订单口径' },
    ],
    status: 'proposed',
    slaAt: null,
    ...overrides,
  };
}
function askMeta(overrides = {}) {
  const payload = askPayload(overrides);
  return { displayKind: 'ask', decisionId: ASK_ID, ask: payload };
}
function askStep(overrides = {}) {
  const payload = askPayload();
  return {
    seq: 7,
    stepId: 'step-ask-1',
    kind: 'assistant',
    summary: `【请示】${payload.question}\n[[ask|decisionId=${ASK_ID}]]${JSON.stringify(payload)}`,
    timestamp: '2026-12-21T10:30:00.000Z',
    ...overrides,
  };
}
const askPending = normalizeAskIntervention(askStep(), askMeta(), { now: NOW });
{
  eq(askPending.id, `ask:${ASK_ID}`, '提问稳定 id');
  eq(askPending.kind, 'ask', 'kind=ask');
  eq(askPending.status, 'pending', 'proposed→pending');
  eq(askPending.decisionId, ASK_ID, '保留 decisionId');
  eq(askPending.question, '预算冲突，选 A 还是 B？', '优先 payload.question');
  eq(askPending.options, [{ key: 'A', label: '采用客户口径' }, { key: 'B', label: '采用订单口径' }], 'options 归一');
  eq(askPending.slaAt, null, '无 slaAt 为 null');
  eq(askPending.createdAt, '2026-12-21T10:30:00.000Z', 'createdAt 取 step.timestamp');
  eq(askPending.stepSeq, 7, '保留 stepSeq');
  eq(askPending.stepId, 'step-ask-1', '保留 stepId');

  eq(normalizeAskIntervention(askStep(), { displayKind: 'text' }), null, '非 ask meta → null');
  eq(normalizeAskIntervention(askStep(), null), null, '无 meta → null');
  eq(normalizeAskIntervention(null, askMeta()), null, '无 step → null');

  // 后端现有四个 ask status 的映射（decided/applied 只表示已裁决，无同意/拒绝结果字段）。
  for (const [status, want] of [['proposed', 'pending'], ['decided', 'answered'], ['applied', 'answered'], ['superseded', 'withdrawn']]) {
    eq(normalizeAskIntervention(askStep(), askMeta({ status }), { now: NOW }).status, want, `ask.status ${status} → ${want}`);
  }
  const unknown = normalizeAskIntervention(askStep(), askMeta({ status: 'mystery' }), { now: NOW });
  eq(unknown.status, 'unavailable', '未知 ask 状态 → unavailable');
  eq(unknown.localReason, 'unknown-status', '未知 ask 状态 localReason');
  const noPayloadMeta = { displayKind: 'ask', decisionId: ASK_ID };
  const noPayload = normalizeAskIntervention(askStep(), noPayloadMeta, { now: NOW });
  eq(noPayload.status, 'unavailable', '只有 marker 没 JSON → unavailable（不可回答）');
  eq(noPayload.localReason, 'missing-payload', 'missing-payload 原因');
  ok(noPayload.question.includes('请示'), '无 payload 时用可见摘要兜底问题文本');
  const noId = normalizeAskIntervention(askStep(), { displayKind: 'ask', ask: askPayload({ decisionId: '' }) }, { now: NOW });
  eq(noId.status, 'unavailable', '缺 decisionId → unavailable');
  eq(noId.localReason, 'missing-decision-id', 'missing-decision-id 原因');
  const noStatus = normalizeAskIntervention(askStep(), askMeta({ status: '' }), { now: NOW });
  eq(noStatus.status, 'unavailable', '缺 status → unavailable（不默认 pending）');
  eq(noStatus.localReason, 'missing-status', 'missing-status 原因');

  // slaAt：有效且已过 → timed_out；未来/非法/null → pending。
  const expired = normalizeAskIntervention(askStep(), askMeta({ slaAt: '2026-12-21T11:00:00.000Z' }), { now: NOW });
  eq(expired.status, 'timed_out', 'slaAt 已过 → timed_out');
  eq(expired.localReason, 'sla-expired', 'sla-expired 原因');
  eq(normalizeAskIntervention(askStep(), askMeta({ slaAt: '2026-12-21T13:00:00.000Z' }), { now: NOW }).status, 'pending', 'slaAt 未来仍 pending');
  eq(normalizeAskIntervention(askStep(), askMeta({ slaAt: 'not-a-date' }), { now: NOW }).status, 'pending', '非法 slaAt 不判超时');
  eq(isAskSlaExpired({ slaAt: '2026-12-21T12:00:00.000Z' }, NOW), true, 'slaAt 等于 now 视为超时');
  eq(isAskSlaExpired({ slaAt: null }, NOW), false, 'null slaAt 不超时');
  // 已 answered 的提问不因 slaAt 变成 timed_out。
  eq(normalizeAskIntervention(askStep(), askMeta({ status: 'decided', slaAt: '2026-12-20T00:00:00.000Z' }), { now: NOW }).status, 'answered', '终态不被 slaAt 覆盖');

  // 请求消失 / 会话终态 → withdrawn。
  eq(normalizeAskIntervention(askStep(), askMeta(), { now: NOW, present: false }).status, 'withdrawn', 'ask present:false → withdrawn');
  eq(normalizeAskIntervention(askStep(), askMeta(), { now: NOW, sessionStatus: 'cancelled' }).status, 'withdrawn', 'ask 会话终态 → withdrawn');

  // options 归一：缺 key/label 的兜底、坏项丢弃、重复 key 去重。
  const oddOptions = normalizeAskIntervention(askStep(), askMeta({
    options: [
      { key: 'A', label: '甲' },
      { key: 'A', label: '重复' },
      { label: '无 key 的选项' },
      { key: 'C' },
      { key: '   ', label: '  ' },
      null,
      42,
    ],
  }), { now: NOW }).options;
  eq(oddOptions, [
    { key: 'A', label: '甲' },
    { key: 'B', label: '无 key 的选项' },
    { key: 'C', label: 'C' },
  ], 'options 归一：去重 + key 字母兜底 + label 回退 key');
  eq(normalizeAskIntervention(askStep(), askMeta({ options: 'nope' }), { now: NOW }).options, [], '非数组 options → []');
}

// ── ③ 会话级归一化 / pending 过滤 / 消失对账 ─────────────────────────────────
{
  const granted = { ...approvalPending, key: 'trial-0', status: 'granted' };
  const textStep = { seq: 8, kind: 'assistant', summary: '普通回答', timestamp: '2026-12-21T10:31:00.000Z' };
  const metaOf = (step) => {
    if (step.seq === 7) return askMeta();
    if (step.seq === 8) return { displayKind: 'text' };
    return null;
  };
  const list = normalizeInterventions({ approvals: [granted, approvalPending], steps: [textStep, askStep()], metaOf, now: NOW });
  eq(list.length, 3, '审批 ∪ 提问 = 3 条');
  eq(list.map((item) => item.id), ['approval:trial-1', `ask:${ASK_ID}`, 'approval:trial-0'], 'pending 在前，其余保持输入顺序');
  eq(pendingInterventions(list).map((item) => item.id), ['approval:trial-1', `ask:${ASK_ID}`], 'pendingInterventions 只留 pending');
  eq(normalizeInterventions({ approvals: [approvalPending], steps: [askStep()] }).length, 1, '无 metaOf 不臆测 ask（LocalStep 无 displayKind 字段）');

  const next = [normalizeApprovalIntervention(granted)];
  const reconciled = reconcileInterventions(list, next);
  eq(reconciled[0].id, 'approval:trial-0', 'next 快照项在前');
  const tombstones = reconciled.filter((item) => item.status === 'withdrawn');
  eq(tombstones.map((item) => item.id).sort(), ['approval:trial-1', `ask:${ASK_ID}`].sort(), '上一轮 pending 消失 → withdrawn 墓碑');
  ok(tombstones.every((item) => item.localReason === 'request-gone'), '墓碑带 request-gone');
  eq(reconcileInterventions(list, list).length, 3, '同快照对账不新增墓碑');
}

// ── ④ 状态机：pending→answered/declined/timed_out/withdrawn/unavailable ─────
{
  let st = createInterventionState(askPending);
  eq(st, { id: askPending.id, status: 'pending', inFlight: null, error: null }, '初始 state');
  ok(canSubmitIntervention(st), 'pending 可提交');
  ok(!isInterventionTerminal('pending'), 'pending 不是终态');
  for (const status of INTERVENTION_TERMINAL_STATUSES) ok(isInterventionTerminal(status), `${status} 是终态`);
  ok(!isInterventionTerminal('nope'), '未知字符串不是终态');

  // pending→answered（answer）
  st = interventionReducer(st, { type: 'begin', decision: 'answer' });
  eq(st.inFlight, 'answer', 'begin 加锁');
  ok(!canSubmitIntervention(st), '在途不可再提交');
  const dup = interventionReducer(st, { type: 'begin', decision: 'decline' });
  ok(dup === st, '在途重复 begin 是 no-op（同一引用）');
  st = interventionReducer(st, { type: 'settled' });
  eq(st.status, 'answered', 'answer + settled → answered');
  eq(st.inFlight, null, '落定清 inFlight');
  ok(!canSubmitIntervention(st), 'answered 不可提交');
  const afterAnswered = interventionReducer(st, { type: 'begin', decision: 'answer' });
  ok(afterAnswered === st, '终态 begin 是 no-op');

  // pending→declined（decline）
  let st2 = createInterventionState(askPending);
  st2 = interventionReducer(st2, { type: 'begin', decision: 'decline' });
  st2 = interventionReducer(st2, { type: 'settled' });
  eq(st2.status, 'declined', 'decline + settled → declined');

  // approval grant→answered, deny→declined
  let stg = createInterventionState({ id: 'approval:x', status: 'pending' });
  stg = interventionReducer(stg, { type: 'begin', decision: 'grant' });
  stg = interventionReducer(stg, { type: 'settled' });
  eq(stg.status, 'answered', 'grant → answered');
  let std = createInterventionState({ id: 'approval:x', status: 'pending' });
  std = interventionReducer(std, { type: 'begin', decision: 'deny' });
  std = interventionReducer(std, { type: 'settled' });
  eq(std.status, 'declined', 'deny → declined');
  eq(decisionOutcome('answer'), 'answered', 'decisionOutcome answer');
  eq(decisionOutcome('deny'), 'declined', 'decisionOutcome deny');

  // pending→timed_out / withdrawn / unavailable（含在途中被外部终止）
  const timed = interventionReducer(createInterventionState(askPending), { type: 'timeout' });
  eq(timed.status, 'timed_out', 'timeout → timed_out');
  eq(interventionReducer(createInterventionState(askPending), { type: 'withdraw' }).status, 'withdrawn', 'withdraw → withdrawn');
  eq(interventionReducer(createInterventionState(askPending), { type: 'unavailable' }).status, 'unavailable', 'unavailable → unavailable');
  let inFlight = interventionReducer(createInterventionState(askPending), { type: 'begin', decision: 'answer' });
  inFlight = interventionReducer(inFlight, { type: 'withdraw' });
  eq(inFlight.status, 'withdrawn', '在途中 withdraw 立即落终态');
  eq(inFlight.inFlight, null, '终态清 inFlight');
  ok(interventionReducer(inFlight, { type: 'settled' }) === inFlight, '终态后迟到的 settled 被忽略');

  // failed：回到 pending + 可见 error，可重试；begin 清错。
  let failed = interventionReducer(createInterventionState(askPending), { type: 'begin', decision: 'answer' });
  failed = interventionReducer(failed, { type: 'failed', error: '网络超时' });
  eq(failed.status, 'pending', '失败回 pending');
  eq(failed.inFlight, null, '失败清 inFlight');
  eq(failed.error, '网络超时', '失败 error 可见');
  ok(canSubmitIntervention(failed), '失败后可重试');
  const retried = interventionReducer(failed, { type: 'begin', decision: 'answer' });
  eq(retried.error, null, 'begin 清 error');
  ok(interventionReducer(createInterventionState(askPending), { type: 'settled' }).status === 'pending', '未 begin 的 settled 是 no-op');
  ok(interventionReducer(createInterventionState(askPending), { type: 'failed', error: 'x' }).error === null, '未在途的 failed 是 no-op');

  // 终态吸收所有事件（同一 id 的 sync 也不行）。
  for (const status of INTERVENTION_TERMINAL_STATUSES) {
    const terminal = { id: askPending.id, status, inFlight: null, error: null };
    for (const event of [
      { type: 'begin', decision: 'answer' },
      { type: 'begin', decision: 'decline' },
      { type: 'settled' },
      { type: 'failed', error: 'x' },
      { type: 'timeout' },
      { type: 'withdraw' },
      { type: 'unavailable' },
      { type: 'sync', intervention: { id: askPending.id, status: 'pending' } },
    ]) {
      ok(interventionReducer(terminal, event) === terminal, `${status} 吸收 ${event.type}`);
    }
  }

  // sync：来源终态被 pending 采纳；来源 pending 不打断在途；换 id 重置。
  let synced = createInterventionState(askPending);
  synced = interventionReducer(synced, { type: 'begin', decision: 'answer' });
  ok(interventionReducer(synced, { type: 'sync', intervention: { id: askPending.id, status: 'pending' } }) === synced,
    '来源仍 pending 时保留在途锁');
  const withdrawnSync = interventionReducer(synced, { type: 'sync', intervention: { id: askPending.id, status: 'withdrawn' } });
  eq(withdrawnSync.status, 'withdrawn', '来源 withdrawn → 采纳');
  eq(withdrawnSync.inFlight, null, '来源终态清 inFlight');
  ok(interventionReducer(withdrawnSync, { type: 'sync', intervention: { id: askPending.id, status: 'pending' } }) === withdrawnSync,
    '终态不被 sync 拉回 pending');
  const other = interventionReducer(withdrawnSync, { type: 'sync', intervention: { id: 'ask:other', status: 'pending' } });
  eq(other.id, 'ask:other', '换 id 重置 state');
  eq(other.status, 'pending', '换 id 用来源状态');
  eq(createInterventionState({ id: 'x', status: 'answered' }).status, 'answered', '终态来源初始化保持终态');
  ok(!canSubmitIntervention(createInterventionState({ id: 'x', status: 'answered' })), '终态来源不可提交');

  // effectiveInterventionStatus：本地终态优先，来源终态覆盖 pending，slaAt 现场再判一次。
  const pendingState = createInterventionState(askPending);
  eq(effectiveInterventionStatus(askPending, pendingState, NOW), 'pending', 'effective pending');
  eq(effectiveInterventionStatus({ ...askPending, slaAt: '2026-12-21T11:00:00.000Z' }, pendingState, NOW), 'timed_out',
    'effective 现场判 slaAt');
  eq(effectiveInterventionStatus({ ...askPending, status: 'withdrawn' }, pendingState, NOW), 'withdrawn', '来源终态覆盖 pending');
  eq(effectiveInterventionStatus(askPending, { ...pendingState, status: 'answered' }, NOW), 'answered', '本地终态优先于来源 pending');
  eq(effectiveInterventionStatus({ ...askPending, id: 'ask:other' }, pendingState, NOW), 'pending', 'id 不同按来源状态');
}

// ── ⑤ 一份 resolve 载荷：ask / approval 共用结构 ────────────────────────────
{
  const answerPayload = buildAskResolvePayload(askPending, { decision: 'answer', answer: '  用客户口径  ' });
  eq(answerPayload, {
    id: `ask:${ASK_ID}`,
    kind: 'ask',
    decision: 'answer',
    decisionId: ASK_ID,
    answer: '用客户口径',
  }, 'ask answer 载荷 trim 后带 answer');
  const optionPayload = buildAskResolvePayload(askPending, { decision: 'answer', optionKey: 'B' });
  eq(optionPayload, {
    id: `ask:${ASK_ID}`,
    kind: 'ask',
    decision: 'answer',
    decisionId: ASK_ID,
    optionKey: 'B',
  }, 'ask 选选项：无 answer 字段');
  eq(buildAskResolvePayload(askPending, { decision: 'answer', optionKey: 'Z' }), null, '无效选项且无文本 → null');
  eq(buildAskResolvePayload(askPending, { decision: 'answer', optionKey: 'Z', answer: '自由文本' }).answer, '自由文本', '无效选项但文本有效仍可答');
  eq(buildAskResolvePayload(askPending, { decision: 'answer', answer: '   ' }), null, '空白回答 → null');
  eq(buildAskResolvePayload(askPending, { decision: 'decline' }), {
    id: `ask:${ASK_ID}`,
    kind: 'ask',
    decision: 'decline',
    decisionId: ASK_ID,
  }, 'ask decline 载荷（无 reason 字段）');
  eq(buildAskResolvePayload(askPending, { decision: 'decline', reason: '  不合适  ' }).reason, '不合适', 'decline reason trim');
  eq(buildAskResolvePayload({ ...askPending, status: 'answered' }, { decision: 'answer', answer: 'x' }), null, '终态 ask 不可再构造载荷');
  eq(buildAskResolvePayload({ ...askPending, decisionId: '' }, { decision: 'answer', answer: 'x' }), null, '缺 decisionId 不可构造');
  eq(buildAskResolvePayload(askPending, { decision: 'grant', answer: 'x' }), null, 'ask 不接受 grant');
  eq(buildAskResolvePayload(askPending, { decision: 'answer', answer: 'x'.repeat(5000) }).answer.length, 4000, 'answer 有界 4000');
  eq(buildAskResolvePayload(askPending, { decision: 'decline', reason: 'x'.repeat(800) }).reason.length, 500, 'reason 有界 500');

  const approvalPendingNormalized = normalizeApprovalIntervention(approvalPending);
  eq(buildApprovalResolvePayload(approvalPendingNormalized, { decision: 'grant', scope: 'session' }), {
    id: 'approval:trial-1',
    kind: 'approval',
    decision: 'grant',
    approvalKey: 'trial-1',
    scope: 'session',
  }, 'approval grant 载荷');
  const denyPayload = buildApprovalResolvePayload(approvalPendingNormalized, { decision: 'deny', reason: ' 命令风险太高 ' });
  eq(denyPayload.reason, '命令风险太高', 'approval deny reason trim');
  eq(denyPayload.scope, undefined, '无 scope 不带字段');
  eq(buildApprovalResolvePayload(approvalPendingNormalized, { decision: 'deny', scope: 'all' }).scope, undefined, '非法 scope 丢弃');
  eq(buildApprovalResolvePayload(approvalPendingNormalized, { decision: 'answer' }), null, 'approval 不接受 answer');
  eq(buildApprovalResolvePayload({ ...approvalPendingNormalized, status: 'granted' }, { decision: 'grant' }), null, '终态 approval 不可构造载荷');
  eq(buildApprovalResolvePayload({ ...approvalPendingNormalized, approvalKey: '' }, { decision: 'grant' }), null, '缺 approvalKey 不可构造');
}

// ── ⑥ 文案 zh/en 成对 ───────────────────────────────────────────────────────
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true });
let locale = 'zh';
const texts = loadTs('intervention-texts.ts', {
  '../../i18n': { resolveRendererLocale: () => locale },
});
{
  const zhKeys = Object.keys(texts.INTERVENTION_TEXTS_ZH).sort();
  const enKeys = Object.keys(texts.INTERVENTION_TEXTS_EN).sort();
  eq(zhKeys, enKeys, 'zh/en 键集完全一致');
  ok(zhKeys.length >= 20, '文案键数量');
  for (const key of zhKeys) {
    const zh = texts.INTERVENTION_TEXTS_ZH[key];
    const en = texts.INTERVENTION_TEXTS_EN[key];
    ok((typeof zh === 'string' && zh.trim() !== '') || typeof zh === 'function', `zh ${key} 非空`);
    ok((typeof en === 'string' && en.trim() !== '') || typeof en === 'function', `en ${key} 非空`);
  }
  eq(texts.interventionT('intervention.ask.submit'), '提交回答', 'zh 提交文案');
  eq(texts.interventionT('intervention.ask.decline'), '拒绝', 'zh 拒绝文案');
  locale = 'en';
  eq(texts.interventionT('intervention.ask.submit'), 'Submit answer', 'en 提交文案');
  eq(texts.interventionT('intervention.ask.decline'), 'Decline', 'en 拒绝文案');
  eq(texts.interventionT('intervention.ask.noChannel'), texts.INTERVENTION_TEXTS_EN['intervention.ask.noChannel'], 'en noChannel');
  locale = 'zh';
  eq(texts.interventionT('intervention.ask.noChannel'), texts.INTERVENTION_TEXTS_ZH['intervention.ask.noChannel'], 'zh noChannel');
  for (const status of INTERVENTION_STATUSES) {
    locale = 'zh';
    const zhText = texts.interventionStatusText(status);
    locale = 'en';
    const enText = texts.interventionStatusText(status);
    ok(zhText && zhText !== 'intervention.status.' + status, `zh 状态文案 ${status}`);
    ok(enText && enText !== 'intervention.status.' + status, `en 状态文案 ${status}`);
    ok(zhText !== enText, `状态 ${status} zh/en 不同`);
  }
  locale = 'zh';
  eq(texts.interventionTerminalHint('pending'), '', 'pending 无终态提示');
  for (const status of INTERVENTION_TERMINAL_STATUSES) {
    locale = 'zh';
    const zhHint = texts.interventionTerminalHint(status);
    locale = 'en';
    const enHint = texts.interventionTerminalHint(status);
    ok(zhHint.length > 0, `zh 终态提示 ${status}`);
    ok(enHint.length > 0 && enHint !== zhHint, `en 终态提示 ${status}`);
  }
  locale = 'zh';
  eq(texts.interventionT('nope'), 'nope', '未知键回退键名');
}

// ── ⑦ AskUserCard：渲染 + 交互（最小 hooks 替身，内存态） ─────────────────────
function createReactRuntime() {
  const slots = [];
  let cursor = 0;
  let rendering = false;
  let dirty = false;
  let lastProps = null;
  let lastTree = null;
  let component = null;
  let pendingEffects = [];

  function renderWith(nextProps) {
    if (nextProps !== undefined) lastProps = nextProps;
    if (rendering) { dirty = true; return lastTree; }
    rendering = true;
    try {
      do {
        dirty = false;
        cursor = 0;
        pendingEffects = [];
        lastTree = component(lastProps);
        const effects = pendingEffects;
        pendingEffects = [];
        for (const effect of effects) effect();
      } while (dirty);
    } finally {
      rendering = false;
    }
    return lastTree;
  }
  function schedule() {
    if (rendering) { dirty = true; return; }
    renderWith(lastProps);
  }

  const api = {
    useState(init) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
      const setState = (next) => {
        const value = typeof next === 'function' ? next(slots[i]) : next;
        if (Object.is(value, slots[i])) return;
        slots[i] = value;
        schedule();
      };
      return [slots[i], setState];
    },
    useReducer(reducer, initialArg, init) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = init ? init(initialArg) : initialArg;
      const dispatch = (action) => {
        const next = reducer(slots[i], action);
        if (Object.is(next, slots[i])) return;
        slots[i] = next;
        schedule();
      };
      return [slots[i], dispatch];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useEffect(effect, deps) {
      const i = cursor++;
      const prev = slots[i];
      const changed = !prev || !deps || deps.length !== prev.deps.length
        || deps.some((dep, index) => !Object.is(dep, prev.deps[index]));
      if (changed) {
        slots[i] = { deps };
        pendingEffects.push(effect);
      }
    },
  };

  const Fragment = Symbol.for('intervention.selftest.fragment');
  function createElement(type, props, ...children) {
    const flat = children.flat(Infinity)
      .filter((child) => child !== null && child !== undefined && child !== false && child !== true);
    if (type === Fragment) return { type: Fragment, props: {}, children: flat };
    if (typeof type === 'function') return type({ ...(props || {}), children: flat });
    return { type: String(type), props: props || {}, children: flat };
  }
  api.createElement = createElement;
  api.Fragment = Fragment;
  const reactModule = { __esModule: true, default: api };
  return {
    react: reactModule,
    api,
    setComponent(fn) { component = fn; },
    render(props) {
      slots.length = 0;
      cursor = 0;
      rendering = false;
      dirty = false;
      pendingEffects = [];
      return renderWith(props);
    },
    rerender(props) { return renderWith(props); },
    get tree() { return lastTree; },
  };
}

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.children !== undefined) walk(node.children, out);
  return out;
}
function byTestId(tree, id) {
  return walk(tree).filter((node) => node.props?.['data-testid'] === id);
}
function one(tree, id) {
  const found = byTestId(tree, id);
  eq(found.length, 1, `data-testid=${id} 存在且唯一`);
  return found[0];
}
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object' && node.children !== undefined) return textOf(node.children);
  return '';
}
const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };

const runtime = createReactRuntime();
const uiStub = createUiStub(runtime.api.createElement);
const lucideStub = createLucideStub(runtime.api.createElement);
const cardMod = loadTs('../components/AskUserCard.tsx', {
  react: runtime.react,
  '../../ui': uiStub,
  'lucide-react': lucideStub,
  '../conversation/intervention': iv,
  '../conversation/intervention-texts': texts,
});
const AskUserCard = cardMod.AskUserCard;
ok(typeof AskUserCard === 'function', 'AskUserCard 具名导出');
ok(typeof cardMod.default === 'function', 'AskUserCard default 导出');
runtime.setComponent(AskUserCard);

const deepLink = `/employee-decisions?decisionId=${encodeURIComponent(ASK_ID)}`;
const openCalls = [];
const baseProps = (overrides = {}) => ({
  intervention: askPending,
  onResolve: () => {},
  deepLinkPath: deepLink,
  onOpenDecision: (id, href) => openCalls.push([id, href]),
  now: NOW,
  ...overrides,
});

// 7a pending + 有通道：问题/选项/输入/按钮齐全且可用。
{
  const tree = runtime.render(baseProps());
  eq(one(tree, 'wb-ask-intervention').props['data-status'], 'pending', 'pending 渲染状态');
  eq(one(tree, 'wb-ask-intervention').props['data-decision-id'], ASK_ID, 'data-decision-id');
  ok(textOf(one(tree, 'wb-ask-question')).includes('预算冲突'), '展示问题');
  ok(byTestId(tree, 'wb-ask-options').length === 1, '有 options 时渲染选项区');
  eq(one(tree, 'wb-ask-option-A').props['aria-checked'], false, '选项初始未选');
  eq(one(tree, 'wb-ask-submit').props.disabled, false, '有通道时提交可用');
  eq(one(tree, 'wb-ask-decline').props.disabled, false, '有通道时拒绝可用');
  eq(one(tree, 'wb-ask-answer').props.disabled, false, '输入可用');
  eq(textOf(one(tree, 'wb-ask-status')), '待回答', 'zh 状态文案');
  ok(byTestId(tree, 'wb-ask-hint').length === 0, '有通道不显示 noChannel 提示');
  ok(byTestId(tree, 'wb-ask-terminal').length === 0, 'pending 不显示终态提示');
  ok(byTestId(tree, 'wb-ask-error').length === 0, '初始无错误');

  // 深链按钮点击转发
  one(tree, 'wb-ask-open-decision').props.onClick();
  eq(openCalls.length, 1, '深链点击一次');
  eq(openCalls[0], [ASK_ID, deepLink], '深链参数 decisionId + href');
}

// 7b 未接通道（本仓当前形态）：只读呈现，按钮/输入全禁用 + 提示。
{
  const tree = runtime.render(baseProps({ onResolve: undefined }));
  eq(one(tree, 'wb-ask-submit').props.disabled, true, '无通道提交禁用');
  eq(one(tree, 'wb-ask-decline').props.disabled, true, '无通道拒绝禁用');
  eq(one(tree, 'wb-ask-answer').props.disabled, true, '无通道输入禁用');
  eq(one(tree, 'wb-ask-option-A').props.disabled, true, '无通道选项禁用');
  ok(textOf(one(tree, 'wb-ask-hint')).length > 0, '无通道提示可见');
}

// 7c busy / 外部 error / 终态 / 超时：全部不可回答。
{
  const busyTree = runtime.render(baseProps({ busy: true }));
  eq(one(busyTree, 'wb-ask-submit').props.disabled, true, 'busy 时提交禁用');
  eq(one(busyTree, 'wb-ask-decline').props.disabled, true, 'busy 时拒绝禁用');
  eq(one(busyTree, 'wb-ask-answer').props.disabled, true, 'busy 时输入禁用');
  eq(one(busyTree, 'wb-ask-intervention').props['aria-busy'], true, 'busy 时 aria-busy');

  const errTree = runtime.render(baseProps({ error: '提交失败：网络错误' }));
  eq(textOf(one(errTree, 'wb-ask-error')), '提交失败：网络错误', '外部 error 可见');
  eq(one(errTree, 'wb-ask-error').props.role, 'alert', 'error role=alert');

  for (const status of INTERVENTION_TERMINAL_STATUSES) {
    const tree = runtime.render(baseProps({ intervention: { ...askPending, status } }));
    eq(one(tree, 'wb-ask-intervention').props['data-status'], status, `终态 ${status} 渲染`);
    eq(one(tree, 'wb-ask-submit').props.disabled, true, `终态 ${status} 提交禁用`);
    eq(one(tree, 'wb-ask-decline').props.disabled, true, `终态 ${status} 拒绝禁用`);
    eq(one(tree, 'wb-ask-answer').props.disabled, true, `终态 ${status} 输入禁用`);
    eq(one(tree, 'wb-ask-option-A').props.disabled, true, `终态 ${status} 选项禁用`);
    ok(textOf(one(tree, 'wb-ask-terminal')).length > 0, `终态 ${status} 提示可见`);
  }

  const expiredTree = runtime.render(baseProps({
    intervention: { ...askPending, slaAt: '2026-12-21T11:00:00.000Z' },
  }));
  eq(one(expiredTree, 'wb-ask-intervention').props['data-status'], 'timed_out', 'slaAt 过期现场派生 timed_out');
  eq(one(expiredTree, 'wb-ask-submit').props.disabled, true, 'timed_out 提交禁用');
  ok(textOf(one(expiredTree, 'wb-ask-terminal')).includes('超时'), 'timed_out 文案可见');
}

// 7d 交互：空回答校验 → 输入 → 提交 → 在途禁用 → 防重 → 成功终态。
{
  const calls = [];
  let release;
  const pending = new Promise((res) => { release = res; });
  runtime.render(baseProps({ onResolve: (payload) => { calls.push(payload); return pending; } }));

  one(runtime.tree, 'wb-ask-submit').props.onClick();
  eq(calls.length, 0, '空回答不触发 onResolve');
  ok(textOf(one(runtime.tree, 'wb-ask-error')).includes('请先输入回答'), '空回答校验错误可见');
  eq(one(runtime.tree, 'wb-ask-intervention').props['data-status'], 'pending', '校验失败仍 pending');

  one(runtime.tree, 'wb-ask-answer').props.onChange({ target: { value: '采用客户口径' } });
  ok(byTestId(runtime.tree, 'wb-ask-error').length === 0, '输入后清校验错误');
  eq(one(runtime.tree, 'wb-ask-answer').props.value, '采用客户口径', '输入值受控');

  one(runtime.tree, 'wb-ask-submit').props.onClick();
  eq(calls.length, 1, '提交触发一次 onResolve');
  eq(calls[0], {
    id: `ask:${ASK_ID}`,
    kind: 'ask',
    decision: 'answer',
    decisionId: ASK_ID,
    answer: '采用客户口径',
  }, '提交载荷为统一 resolve 形状');
  eq(one(runtime.tree, 'wb-ask-submit').props.disabled, true, '在途时提交禁用');
  eq(one(runtime.tree, 'wb-ask-decline').props.disabled, true, '在途时拒绝禁用');
  eq(one(runtime.tree, 'wb-ask-answer').props.disabled, true, '在途时输入禁用');
  eq(one(runtime.tree, 'wb-ask-intervention').props['aria-busy'], true, '在途 aria-busy');
  ok(byTestId(runtime.tree, 'wb-ask-busy').length === 1, '在途提示可见');

  one(runtime.tree, 'wb-ask-submit').props.onClick();
  one(runtime.tree, 'wb-ask-submit').props.onClick();
  eq(calls.length, 1, '在途重复点击不重复 onResolve（防重）');

  release();
  await flush();
  eq(one(runtime.tree, 'wb-ask-intervention').props['data-status'], 'answered', '成功后 answered');
  eq(one(runtime.tree, 'wb-ask-submit').props.disabled, true, 'answered 后提交禁用');
  ok(textOf(one(runtime.tree, 'wb-ask-terminal')).length > 0, 'answered 终态提示');
  eq(one(runtime.tree, 'wb-ask-answer').props.value, '采用客户口径', '终态仍显示已输入草稿');

  one(runtime.tree, 'wb-ask-submit').props.onClick();
  eq(calls.length, 1, '终态点击不触发 onResolve');
}

// 7e 选项提交 + 拒绝 + 失败重试。
{
  const calls = [];
  let mode = 'resolve';
  runtime.render(baseProps({
    onResolve: (payload) => {
      calls.push(payload);
      if (mode === 'reject') return Promise.reject(new Error('网络超时'));
      return undefined;
    },
  }));
  one(runtime.tree, 'wb-ask-option-B').props.onClick();
  eq(one(runtime.tree, 'wb-ask-option-B').props['aria-checked'], true, '点击选项后选中');
  one(runtime.tree, 'wb-ask-submit').props.onClick();
  eq(calls.length, 1, '选项提交调用一次');
  eq(calls[0], {
    id: `ask:${ASK_ID}`,
    kind: 'ask',
    decision: 'answer',
    decisionId: ASK_ID,
    optionKey: 'B',
  }, '选项提交载荷只带 optionKey');
  await flush();
  eq(one(runtime.tree, 'wb-ask-intervention').props['data-status'], 'answered', '同步 onResolve 立即 answered');

  // 拒绝 + 失败重试
  mode = 'reject';
  const calls2 = [];
  runtime.render(baseProps({ onResolve: (payload) => { calls2.push(payload); return Promise.reject(new Error('网络超时')); } }));
  one(runtime.tree, 'wb-ask-decline').props.onClick();
  eq(calls2[0].decision, 'decline', '拒绝载荷 decision=decline');
  await flush();
  eq(one(runtime.tree, 'wb-ask-intervention').props['data-status'], 'pending', '失败回 pending 可重试');
  ok(textOf(one(runtime.tree, 'wb-ask-error')).includes('网络超时'), '拒绝失败错误可见');
  eq(one(runtime.tree, 'wb-ask-submit').props.disabled, false, '失败后按钮恢复可用');

  const calls3 = [];
  runtime.rerender(baseProps({ onResolve: (payload) => { calls3.push(payload); return undefined; } }));
  one(runtime.tree, 'wb-ask-option-A').props.onClick();
  one(runtime.tree, 'wb-ask-submit').props.onClick();
  eq(calls3.length, 1, '重试提交一次');
  eq(calls3[0].optionKey, 'A', '重试载荷用新选选项');
  await flush();
  eq(one(runtime.tree, 'wb-ask-intervention').props['data-status'], 'answered', '重试成功 answered');
}

// 7f 外部状态同步：pending 卡收到 withdrawn 快照 → 立即失效。
{
  runtime.render(baseProps());
  eq(one(runtime.tree, 'wb-ask-submit').props.disabled, false, '同步前可提交');
  runtime.rerender(baseProps({ intervention: { ...askPending, status: 'withdrawn' } }));
  eq(one(runtime.tree, 'wb-ask-intervention').props['data-status'], 'withdrawn', 'rerender 后采用 withdrawn');
  eq(one(runtime.tree, 'wb-ask-submit').props.disabled, true, 'withdrawn 后提交禁用');
  eq(one(runtime.tree, 'wb-ask-answer').props.disabled, true, 'withdrawn 后输入禁用');
  ok(textOf(one(runtime.tree, 'wb-ask-terminal')).length > 0, 'withdrawn 提示可见');
}

// 7g 没有 options 的 ask：不渲染选项区，仍可输入文本提交。
{
  const noOptionsAsk = normalizeAskIntervention(
    { ...askStep(), summary: '需要你回答\n[[ask|decisionId=' + ASK_ID + ']]' },
    { displayKind: 'ask', decisionId: ASK_ID, ask: askPayload({ options: undefined, question: '你选哪个？' }) },
    { now: NOW },
  );
  eq(noOptionsAsk.options, [], '无 options 归一为空数组');
  const calls = [];
  runtime.render(baseProps({ intervention: noOptionsAsk, onResolve: (payload) => { calls.push(payload); } }));
  eq(byTestId(runtime.tree, 'wb-ask-options').length, 0, '无 options 不渲染选项区');
  one(runtime.tree, 'wb-ask-answer').props.onChange({ target: { value: '选 A' } });
  one(runtime.tree, 'wb-ask-submit').props.onClick();
  eq(calls.length, 1, '无 options 文本回答可提交');
  eq(calls[0].answer, '选 A', '无 options 回答文本');
}

console.log(`intervention selftest passed (${checks} checks)`);
