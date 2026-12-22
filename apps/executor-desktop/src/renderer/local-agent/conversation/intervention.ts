/**
 * R31 intervention = 审批 ∪ 提问：纯类型 / 归一化 / 状态机。
 *
 * 零 React / 零 DOM / 零 IPC：可在渲染层与 node 自测里直接驱动。只消费既有 data shape，
 * 不新增任何后端字段：
 *
 * - 审批：`LocalApproval`（key/title/detail/createdAt/status:'pending'|'granted'|'denied'/
 *   scope?/reason?/tool?）。没有 expiresAt，也没有 timed_out / withdrawn 状态字段。
 * - 提问：`LocalStep` 的 `summary` 里的 `[[ask|decisionId=...]]{JSON}` 标记，经 view-model
 *   的 `messageViewOf(step)` 派生成 `MessageViewMeta { displayKind:'ask', decisionId?, ask? }`；
 *   `AskMessagePayload` 只有 decisionId/question/options/status/slaAt。`LocalToolPart` 没有
 *   displayKind 字段——ask 不是 toolPart，而是消息派生形状（本模块的 meta 由调用方传
 *   `messageViewOf(step)` 的结果，避免重复解析逻辑）。
 *
 * 状态口径（终端状态一旦落定不可回退）：
 *   pending ──答/批准──▶ answered      （审批 granted / 提问 decided|applied）
 *   pending ──拒/驳回──▶ declined      （审批 denied / 提问由卡片本地拒绝）
 *   pending ──SLA 过期──▶ timed_out    （仅当 ask.slaAt 是有效且已过的时刻，本地派生）
 *   pending ──请求消失──▶ withdrawn    （present:false / 会话终态 / ask.status superseded）
 *   pending ──无法回答──▶ unavailable  （缺 payload/decisionId/status 或未知状态）
 *
 * 「请求已失效的卡不得仍可回答」= isInterventionTerminal(status) 后：
 *   ① `interventionReducer` 忽略一切 begin/settled/failed/timeout/withdraw/unavailable/sync(回 pending)；
 *   ② `canSubmitIntervention(state)` 为 false；
 *   ③ `buildAskResolvePayload` / `buildApprovalResolvePayload` 返回 null；
 *   ④ AskUserCard 的输入/选项/提交/拒绝全部 disabled。
 *
 * 边界（后端字段缺失，只呈现不提交）：
 *   - 桌面本地桥没有 ask 的 resolve IPC（只有审批的 decideApproval(key, grant|deny)）；
 *     提问 resolvable 只能由上层注入的 `onResolve` 回调承接，缺省只读呈现。
 *   - AskMessagePayload 没有「回答正文 / 回答人 / 决议结果（同意还是拒绝）/ 超时时刻」字段；
 *     decided 只能笼统视为 answered，declined 仅来自本地卡片动作。
 *   - LocalApproval 没有过期时间与撤销字段；timed_out/withdrawn 只能从 present/sessionStatus
 *     或状态机事件本地派生，不是后端协议。
 */

import type {
  ApprovalScope,
  LocalApproval,
  LocalStep,
  MessageViewMeta,
} from '../types';

/** 干预的类型：审批（LocalApproval）∪ 提问（displayKind:'ask' 的消息派生）。 */
export type InterventionKind = 'approval' | 'ask';

/** 归一化后的状态；pending 是唯一可动作状态，其余五个是终态。 */
export type InterventionStatus =
  | 'pending'
  | 'answered'
  | 'declined'
  | 'timed_out'
  | 'withdrawn'
  | 'unavailable';

export const INTERVENTION_STATUSES: readonly InterventionStatus[] = [
  'pending',
  'answered',
  'declined',
  'timed_out',
  'withdrawn',
  'unavailable',
] as const;

export type InterventionTerminalStatus = Exclude<InterventionStatus, 'pending'>;

export const INTERVENTION_TERMINAL_STATUSES: readonly InterventionTerminalStatus[] = [
  'answered',
  'declined',
  'timed_out',
  'withdrawn',
  'unavailable',
] as const;

const TERMINAL_STATUS_SET: ReadonlySet<string> = new Set(INTERVENTION_TERMINAL_STATUSES);

export function isInterventionTerminal(
  status: string | null | undefined,
): status is InterventionTerminalStatus {
  return typeof status === 'string' && TERMINAL_STATUS_SET.has(status);
}

/** 本地派生终态的原因机读码（不是后端字段，只用于呈现与排查）。 */
export type InterventionLocalReason =
  | 'missing-payload'
  | 'missing-decision-id'
  | 'missing-status'
  | 'unknown-status'
  | 'request-gone'
  | 'session-ended'
  | 'sla-expired';

export interface InterventionOption {
  key: string;
  label: string;
}

export interface InterventionBase {
  /** 稳定身份：`approval:<key>` / `ask:<decisionId|stepId|seq>`（后端键前缀避免跨类碰撞）。 */
  id: string;
  kind: InterventionKind;
  status: InterventionStatus;
  /** 后端原始状态字符串（LocalApproval.status / AskMessagePayload.status），只读展示/排查用。 */
  sourceStatus: string;
  /** 本地派生终态的原因；后端直接给的终态没有此字段。 */
  localReason?: InterventionLocalReason;
  /** ISO 时间。审批取 createdAt，提问取 step.timestamp。 */
  createdAt?: string;
}

export interface ApprovalIntervention extends InterventionBase {
  kind: 'approval';
  approvalKey: string;
  title: string;
  detail: string;
  scope?: ApprovalScope;
  tool?: string;
  reason?: string;
}

export interface AskIntervention extends InterventionBase {
  kind: 'ask';
  decisionId: string;
  question: string;
  options: InterventionOption[];
  /** 既有 ask 载荷的 SLA 时刻（ISO）；没有就是 null。 */
  slaAt: string | null;
  stepSeq?: number;
  stepId?: string;
}

export type Intervention = ApprovalIntervention | AskIntervention;

export interface NormalizeInterventionOptions {
  /**
   * 该请求是否仍存在于最新快照。false 时，pending 会在本地派生为 withdrawn
   * （「请求已消失的卡不得仍可回答」）。缺省 true。
   */
  present?: boolean;
  /**
   * 会话快照状态（可选）。succeeded / failed / cancelled 时，仍 pending 的请求本地派生为
   * withdrawn（流结束或取消轮次后旧卡必须就地失效）。缺省不参与推导。
   */
  sessionStatus?: string | null;
  /** 本地时钟（毫秒 / ISO / Date），仅用于 ask.slaAt 的本地超时派生；缺省 Date.now()。 */
  now?: number | string | Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function epochMsOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function nowMsOf(now: number | string | Date | undefined): number {
  return epochMsOf(now) ?? Date.now();
}

function sessionEnded(sessionStatus: string | null | undefined): boolean {
  return sessionStatus === 'succeeded'
    || sessionStatus === 'failed'
    || sessionStatus === 'cancelled';
}

function scopeOf(value: unknown): ApprovalScope | undefined {
  return value === 'once' || value === 'session' || value === 'workspace' ? value : undefined;
}

/**
 * 审批归一化：LocalApproval.status → intervention 状态。
 * pending→pending / granted→answered / denied→declined；未知值→unavailable。
 * 缺 key 时无法稳定标识该审批单，返回 null（不渲染伪造卡）。
 */
export function normalizeApprovalIntervention(
  approval: LocalApproval | null | undefined,
  options: NormalizeInterventionOptions = {},
): ApprovalIntervention | null {
  if (!isRecord(approval)) return null;
  const approvalKey = textOf(approval.key);
  if (!approvalKey) return null;

  const sourceStatus = textOf(approval.status).toLowerCase();
  let status: InterventionStatus;
  let localReason: InterventionLocalReason | undefined;

  if (sourceStatus === 'pending') status = 'pending';
  else if (sourceStatus === 'granted') status = 'answered';
  else if (sourceStatus === 'denied') status = 'declined';
  else if (sourceStatus === '') {
    status = 'unavailable';
    localReason = 'missing-status';
  } else {
    status = 'unavailable';
    localReason = 'unknown-status';
  }

  if (status === 'pending') {
    if (options.present === false) {
      status = 'withdrawn';
      localReason = 'request-gone';
    } else if (sessionEnded(options.sessionStatus)) {
      status = 'withdrawn';
      localReason = 'session-ended';
    }
  }

  const intervention: ApprovalIntervention = {
    id: `approval:${approvalKey}`,
    kind: 'approval',
    status,
    sourceStatus,
    approvalKey,
    title: textOf(approval.title),
    detail: textOf(approval.detail),
  };
  if (localReason) intervention.localReason = localReason;
  if (typeof approval.createdAt === 'string' && approval.createdAt.trim() !== '') {
    intervention.createdAt = approval.createdAt;
  }
  const scope = scopeOf(approval.scope);
  if (scope) intervention.scope = scope;
  const tool = textOf(approval.tool);
  if (tool) intervention.tool = tool;
  const reason = typeof approval.reason === 'string' ? approval.reason : '';
  if (reason) intervention.reason = reason;
  return intervention;
}

function normalizeAskOptions(raw: unknown): InterventionOption[] {
  if (!Array.isArray(raw)) return [];
  const out: InterventionOption[] = [];
  const seen = new Set<string>();
  raw.forEach((item) => {
    if (!isRecord(item)) return;
    const rawKey = textOf(item.key);
    const rawLabel = textOf(item.label);
    if (!rawKey && !rawLabel) return;
    // 既有 ConversationAskCard 的展示约定：缺 key 用 A/B/C 字母兜底（按已收下的选项序号，
    // 避免坏项占位后与后面的显式 key 撞车）；label 缺省回退 key。
    const key = rawKey || String.fromCharCode(65 + out.length);
    const label = rawLabel || key;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ key, label });
  });
  return out;
}

/** 旧卡片 messageViewOf 的可见正文规则：摘要里 marker 之前的文本（marker 开头则空）。 */
function visibleAskTextFromSummary(summary: unknown): string {
  if (typeof summary !== 'string') return '';
  const marker = summary.indexOf('[[ask|decisionId=');
  const head = marker >= 0 ? summary.slice(0, marker) : summary;
  return head.trim();
}

function mapAskSourceStatus(
  rawStatus: string,
  hasPayload: boolean,
  decisionId: string,
): { status: InterventionStatus; localReason?: InterventionLocalReason } {
  if (!hasPayload) return { status: 'unavailable', localReason: 'missing-payload' };
  if (!decisionId) return { status: 'unavailable', localReason: 'missing-decision-id' };
  switch (rawStatus) {
    case 'proposed':
    case 'pending':
      return { status: 'pending' };
    case 'decided':
    case 'applied':
    case 'answered':
      return { status: 'answered' };
    case 'declined':
    case 'denied':
    case 'rejected':
      return { status: 'declined' };
    case 'superseded':
    case 'withdrawn':
    case 'cancelled':
      return { status: 'withdrawn' };
    case 'timed_out':
    case 'expired':
      return { status: 'timed_out' };
    case 'unavailable':
      return { status: 'unavailable' };
    case '':
      return { status: 'unavailable', localReason: 'missing-status' };
    default:
      return { status: 'unavailable', localReason: 'unknown-status' };
  }
}

export function isAskSlaExpired(
  ask: Pick<AskIntervention, 'slaAt'>,
  now: number | string | Date = Date.now(),
): boolean {
  if (typeof ask.slaAt !== 'string' || ask.slaAt.trim() === '') return false;
  const deadline = epochMsOf(ask.slaAt);
  if (deadline === null) return false;
  return deadline <= nowMsOf(now);
}

/**
 * 提问归一化：LocalStep + 既有 messageViewOf(step) 派生出的 MessageViewMeta。
 * meta 由调用方传入（ConversationPane 已计算 `const meta = messageViewOf(step)`），
 * 本模块不重复解析 `[[ask|decisionId=...]]` 标记。
 *
 * 只有 AskMessagePayload.status === 'proposed' 才是 pending；缺 payload / status /
 * decisionId 或未知状态一律 unavailable，绝不让「不知道是否还有效」的卡仍可回答。
 */
export function normalizeAskIntervention(
  step: Pick<LocalStep, 'seq' | 'summary' | 'timestamp'> & Partial<Pick<LocalStep, 'stepId'>> | null | undefined,
  meta: MessageViewMeta | null | undefined,
  options: NormalizeInterventionOptions = {},
): AskIntervention | null {
  if (!step || !meta || meta.displayKind !== 'ask') return null;

  const payload = isRecord(meta.ask) ? meta.ask : null;
  const decisionId = textOf(meta.decisionId) || (payload ? textOf(payload.decisionId) : '');
  const rawStatus = payload ? textOf(payload.status).toLowerCase() : '';
  const labelled = mapAskSourceStatus(rawStatus, Boolean(payload), decisionId);
  let status = labelled.status;
  let localReason = labelled.localReason;

  if (status === 'pending') {
    if (options.present === false) {
      status = 'withdrawn';
      localReason = 'request-gone';
    } else if (sessionEnded(options.sessionStatus)) {
      status = 'withdrawn';
      localReason = 'session-ended';
    } else if (isAskSlaExpired({ slaAt: typeof payload?.slaAt === 'string' ? payload.slaAt : null }, options.now)) {
      status = 'timed_out';
      localReason = 'sla-expired';
    }
  }

  const payloadQuestion = payload ? textOf(payload.question) : '';
  const question = payloadQuestion || visibleAskTextFromSummary(step.summary);
  const optionsList = payload ? normalizeAskOptions(payload.options) : [];
  const slaAt = payload && typeof payload.slaAt === 'string' && payload.slaAt.trim() !== ''
    ? payload.slaAt
    : null;
  const anchor = textOf(step.stepId) || `seq-${typeof step.seq === 'number' ? step.seq : 0}`;

  const intervention: AskIntervention = {
    id: decisionId ? `ask:${decisionId}` : `ask:step:${anchor}`,
    kind: 'ask',
    status,
    sourceStatus: rawStatus,
    decisionId,
    question,
    options: optionsList,
    slaAt,
  };
  if (localReason) intervention.localReason = localReason;
  if (typeof step.timestamp === 'string' && step.timestamp.trim() !== '') {
    intervention.createdAt = step.timestamp;
  }
  if (typeof step.seq === 'number' && Number.isFinite(step.seq)) intervention.stepSeq = step.seq;
  if (textOf(step.stepId)) intervention.stepId = textOf(step.stepId);
  return intervention;
}

export interface InterventionSnapshotInput {
  approvals?: readonly LocalApproval[] | null;
  steps?: readonly LocalStep[] | null;
  /** `messageViewOf(step)` 的派生函数；缺省时无法识别 ask（LocalStep 本身没有 displayKind 字段）。 */
  metaOf?: ((step: LocalStep) => MessageViewMeta | null | undefined) | null;
  sessionStatus?: string | null;
  now?: number | string | Date;
}

/**
 * 会话级归一化：审批 ∪ 提问，pending 在前（其余保持输入顺序；JS sort 稳定）。
 * 调用方接 view-model.messageViewOf 作为 metaOf 即可识别 ask 消息。
 */
export function normalizeInterventions(input: InterventionSnapshotInput): Intervention[] {
  const out: Intervention[] = [];
  if (Array.isArray(input.approvals)) {
    for (const approval of input.approvals) {
      const item = normalizeApprovalIntervention(approval, {
        sessionStatus: input.sessionStatus,
        now: input.now,
      });
      if (item) out.push(item);
    }
  }
  if (Array.isArray(input.steps) && typeof input.metaOf === 'function') {
    for (const step of input.steps) {
      const meta = input.metaOf(step);
      if (!meta || meta.displayKind !== 'ask') continue;
      const item = normalizeAskIntervention(step, meta, {
        sessionStatus: input.sessionStatus,
        now: input.now,
      });
      if (item) out.push(item);
    }
  }
  return out.sort((a, b) => {
    const rank = (item: Intervention): number => (item.status === 'pending' ? 0 : 1);
    return rank(a) - rank(b);
  });
}

/** 仅保留 pending（可动作）项，顺序不变。 */
export function pendingInterventions(interventions: readonly Intervention[]): Intervention[] {
  return interventions.filter((item) => item.status === 'pending');
}

/**
 * 用最新快照调和对账：上一轮 pending 但在 next 中已不存在的请求 → 本地派生 withdrawn
 * （保留为墓碑，让原卡就地失效而不是静默可答）。next 中仍存在的项以 next 为准。
 */
export function reconcileInterventions(
  previous: readonly Intervention[],
  next: readonly Intervention[],
): Intervention[] {
  const nextById = new Map(next.map((item) => [item.id, item]));
  const result: Intervention[] = [...next];
  for (const prev of previous) {
    if (nextById.has(prev.id)) continue;
    if (prev.status !== 'pending') continue;
    result.push({ ...prev, status: 'withdrawn', localReason: 'request-gone' });
  }
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// 一份 resolve 载荷：审批与提问共用同一结构（kind + decision 区分），不直接发 IPC。
// ─────────────────────────────────────────────────────────────────────────────

export const INTERVENTION_DECISIONS = ['grant', 'deny', 'answer', 'decline'] as const;
export type InterventionDecision = (typeof INTERVENTION_DECISIONS)[number];

export interface InterventionResolvePayload {
  /** intervention.id（`approval:<key>` / `ask:<decisionId>`）。 */
  id: string;
  kind: InterventionKind;
  /** 审批：grant | deny；提问：answer | decline。 */
  decision: InterventionDecision;
  /** 审批：LocalApproval.key（decideApproval 的 key）。 */
  approvalKey?: string;
  /** 提问：AskMessagePayload.decisionId。 */
  decisionId?: string;
  /** 提问：自由文本回答（trim 后非空才带）。 */
  answer?: string;
  /** 提问：所选选项 key（必须命中归一化后的 options）。 */
  optionKey?: string;
  /** 审批：授权范围（once/session/workspace）。 */
  scope?: ApprovalScope;
  /** 审批拒绝 / 提问拒绝理由（trim，≤500）。 */
  reason?: string;
}

const MAX_ANSWER_CHARS = 4_000;
const MAX_REASON_CHARS = 500;

function clipText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

export function decisionOutcome(decision: InterventionDecision): InterventionTerminalStatus {
  return decision === 'grant' || decision === 'answer' ? 'answered' : 'declined';
}

/**
 * 提问 resolve 载荷：只有 pending + 有 decisionId + 非空回答（文本或有效选项 key）才成立。
 * 终态 / 缺 decisionId / 空回答 → null（组件据此显示「请先输入回答」或禁用）。
 */
export function buildAskResolvePayload(
  intervention: AskIntervention | null | undefined,
  input: { decision?: string; answer?: string; optionKey?: string; reason?: string },
): InterventionResolvePayload | null {
  if (!intervention || intervention.kind !== 'ask') return null;
  if (intervention.status !== 'pending') return null;
  if (input.decision !== 'answer' && input.decision !== 'decline') return null;
  const decisionId = textOf(intervention.decisionId);
  if (!decisionId) return null;

  const payload: InterventionResolvePayload = {
    id: intervention.id,
    kind: 'ask',
    decision: input.decision,
    decisionId,
  };
  if (input.decision === 'decline') {
    const reason = clipText(input.reason, MAX_REASON_CHARS);
    if (reason) payload.reason = reason;
    return payload;
  }
  const answer = clipText(input.answer, MAX_ANSWER_CHARS);
  const optionKey = textOf(input.optionKey);
  const option = optionKey
    ? (Array.isArray(intervention.options) ? intervention.options.find((item) => item.key === optionKey) : undefined)
    : undefined;
  if (!answer && !option) return null;
  if (answer) payload.answer = answer;
  if (option) payload.optionKey = option.key;
  return payload;
}

/** 审批 resolve 载荷：只有 pending + 有 approvalKey 才成立。scope 仅收合法三值。 */
export function buildApprovalResolvePayload(
  intervention: ApprovalIntervention | null | undefined,
  input: { decision?: string; scope?: ApprovalScope; reason?: string },
): InterventionResolvePayload | null {
  if (!intervention || intervention.kind !== 'approval') return null;
  if (intervention.status !== 'pending') return null;
  if (input.decision !== 'grant' && input.decision !== 'deny') return null;
  const approvalKey = textOf(intervention.approvalKey);
  if (!approvalKey) return null;

  const payload: InterventionResolvePayload = {
    id: intervention.id,
    kind: 'approval',
    decision: input.decision,
    approvalKey,
  };
  const scope = scopeOf(input.scope);
  if (scope) payload.scope = scope;
  const reason = clipText(input.reason, MAX_REASON_CHARS);
  if (reason) payload.reason = reason;
  return payload;
}

// ─────────────────────────────────────────────────────────────────────────────
// 在途保护状态机：begin（加锁）→ settled / failed；终态吸收一切事件。
// ─────────────────────────────────────────────────────────────────────────────

export interface InterventionState {
  id: string;
  status: InterventionStatus;
  /** 正在提交的动作；null = 空闲。非 null 时任何 begin 都会被忽略（在途防重）。 */
  inFlight: InterventionDecision | null;
  /** 最近一次提交失败信息（失败后回到 pending 可重试；begin / 成功 / 终态清空）。 */
  error: string | null;
}

export function createInterventionState(
  intervention: Pick<Intervention, 'id' | 'status'>,
): InterventionState {
  return { id: intervention.id, status: intervention.status, inFlight: null, error: null };
}

export type InterventionEvent =
  | { type: 'begin'; decision: InterventionDecision }
  | { type: 'settled' }
  | { type: 'failed'; error: string }
  | { type: 'timeout' }
  | { type: 'withdraw' }
  | { type: 'unavailable' }
  | { type: 'sync'; intervention: Pick<Intervention, 'id' | 'status'> };

/** pending 且没有在途动作才可开始提交。 */
export function canSubmitIntervention(state: InterventionState): boolean {
  return state.status === 'pending' && state.inFlight === null;
}

function withTerminal(state: InterventionState, status: InterventionTerminalStatus): InterventionState {
  return { id: state.id, status, inFlight: null, error: null };
}

/**
 * 纯 reducer（不可变；被拒绝的事件原样返回同一个对象引用，便于 selftest 断言不变量）。
 * - begin：pending + inFlight===null 才加锁；重复 begin 是 no-op（在途防重）。
 * - settled：只有 inFlight 才落 answered/declined（由 inFlight 的 decision 推导）。
 * - failed：inFlight → 回 pending + error 可见，允许重试。
 * - timeout / withdraw / unavailable：pending（含 inFlight）→ 对应终态。
 * - sync：来源快照的状态；换 id 重置；本状态终态吸收一切；来源终态（pending 时）采纳。
 */
export function interventionReducer(
  state: InterventionState,
  event: InterventionEvent,
): InterventionState {
  if (event.type === 'sync') {
    if (event.intervention.id !== state.id) return createInterventionState(event.intervention);
    if (isInterventionTerminal(state.status)) return state;
    if (!isInterventionTerminal(event.intervention.status)) return state;
    return withTerminal(state, event.intervention.status);
  }
  if (isInterventionTerminal(state.status)) return state;
  switch (event.type) {
    case 'begin': {
      if (state.inFlight !== null) return state;
      if (state.status !== 'pending') return state;
      if (!INTERVENTION_DECISIONS.includes(event.decision)) return state;
      return { ...state, inFlight: event.decision, error: null };
    }
    case 'settled': {
      if (state.inFlight === null) return state;
      return withTerminal(state, decisionOutcome(state.inFlight));
    }
    case 'failed': {
      if (state.inFlight === null) return state;
      const message = typeof event.error === 'string' && event.error.trim() !== ''
        ? event.error
        : 'failed';
      return { ...state, inFlight: null, error: message };
    }
    case 'timeout':
      return withTerminal(state, 'timed_out');
    case 'withdraw':
      return withTerminal(state, 'withdrawn');
    case 'unavailable':
      return withTerminal(state, 'unavailable');
    default:
      return state;
  }
}

/**
 * 卡片侧的有效状态：本地终态优先（一旦 answered/declined 就不被旧 pending 快照拉回），
 * 其次来源终态，最后在 pending 时按当前时钟再判一次 slaAt（不必等归一化重跑）。
 */
export function effectiveInterventionStatus(
  intervention: Pick<Intervention, 'id' | 'status'> & Partial<Pick<AskIntervention, 'slaAt'>>,
  state: Pick<InterventionState, 'id' | 'status'>,
  now: number | string | Date = Date.now(),
): InterventionStatus {
  let status: InterventionStatus = state.id === intervention.id ? state.status : intervention.status;
  if (!isInterventionTerminal(status) && isInterventionTerminal(intervention.status)) {
    status = intervention.status;
  }
  if (status === 'pending' && typeof (intervention as Partial<AskIntervention>).slaAt === 'string') {
    if (isAskSlaExpired({ slaAt: (intervention as AskIntervention).slaAt }, now)) return 'timed_out';
  }
  return status;
}
