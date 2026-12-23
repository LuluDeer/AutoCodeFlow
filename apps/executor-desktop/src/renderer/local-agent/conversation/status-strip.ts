/**
 * D18 会话态对话状态条的纯投影。
 *
 * 只消费现有会话字段与派生数据（steps / approvals / completionCountsOf 的 changedFiles /
 * deriveRunStage 的阶段），不新增 IPC、不伪造 iteration / budget / phase 等字段。
 */
import type { LocalApproval, LocalSession, LocalSessionStatus, LocalStep } from '../types';
import type { RunStageView } from '../view-model';
import type { ConversationStatusTextKey } from '../conversation-status-texts';

export type ConversationStatusTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'accent';

export interface ConversationStatusView {
  visible: boolean;
  goal: string;
  stageLabel: string;
  stageTone: ConversationStatusTone;
  changedFiles: number;
  pendingApprovals: number;
}

export interface ConversationStatusInput {
  session: Pick<LocalSession, 'title' | 'goal' | 'status' | 'steps'> &
    Partial<Pick<LocalSession, 'approvals'>>;
  /** 当前对话流使用的 steps；缺省回落到 session.steps（两者通常同源）。 */
  steps?: readonly LocalStep[];
  /** 当前审批列表；缺省回落到 session.approvals。 */
  approvals?: readonly Pick<LocalApproval, 'status'>[];
  /** completionCountsOf(steps).changedFiles 的结果，由调用方按既有口径派生。 */
  changedFiles: number;
  /** deriveRunStage(session) 的结果；状态条只借用既有阶段事实。 */
  stage?: Pick<RunStageView, 'kind'> | null;
  t: (key: ConversationStatusTextKey, ...args: (string | number | boolean)[]) => string;
}

/** 与工作台最近会话/左栏一致的语义色：running 用 accent，等待审批用 warning。 */
const STATUS_TONE: Record<LocalSessionStatus, ConversationStatusTone> = {
  idle: 'neutral',
  queued: 'info',
  running: 'accent',
  waiting_approval: 'warning',
  succeeded: 'success',
  failed: 'danger',
  cancelled: 'neutral',
};

const STAGE_TEXT_KEY: Record<RunStageView['kind'], ConversationStatusTextKey> = {
  queued: 'conversationStatus.stage.queued',
  waiting_approval: 'conversationStatus.stage.waitingApproval',
  plan: 'conversationStatus.stage.plan',
  read: 'conversationStatus.stage.read',
  tool: 'conversationStatus.stage.tool',
  write: 'conversationStatus.stage.write',
  trial: 'conversationStatus.stage.trial',
  verify: 'conversationStatus.stage.verify',
  file: 'conversationStatus.stage.file',
  processing: 'conversationStatus.stage.processing',
};

/** 目标最长展示字符数；超出折成「…」，完整长文不进入单行状态条。 */
export const CONVERSATION_STATUS_GOAL_MAX = 48;

/** 折叠空白并把目标截断到单行可读长度；空值返回空串。 */
export function clipConversationGoal(
  raw: string | null | undefined,
  max = CONVERSATION_STATUS_GOAL_MAX,
): string {
  const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!text) return '';
  const chars = Array.from(text);
  if (!Number.isFinite(max) || max <= 0) return '';
  return chars.length > max ? `${chars.slice(0, Math.floor(max)).join('')}…` : text;
}

function stageTextKeyOf(
  status: LocalSessionStatus,
  stage: Pick<RunStageView, 'kind'> | null | undefined,
): ConversationStatusTextKey {
  switch (status) {
    case 'succeeded':
      return 'conversationStatus.stage.succeeded';
    case 'failed':
      return 'conversationStatus.stage.failed';
    case 'cancelled':
      return 'conversationStatus.stage.cancelled';
    case 'queued':
      return 'conversationStatus.stage.queued';
    case 'waiting_approval':
      return 'conversationStatus.stage.waitingApproval';
    case 'running':
      return stage ? STAGE_TEXT_KEY[stage.kind] : 'conversationStatus.stage.processing';
    default:
      return 'conversationStatus.stage.processing';
  }
}

function countOf(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.trunc(value));
}

export function conversationStatusOf(input: ConversationStatusInput): ConversationStatusView {
  const session = input.session;
  const steps = Array.isArray(input.steps)
    ? input.steps
    : Array.isArray(session.steps) ? session.steps : [];
  const approvals = Array.isArray(input.approvals)
    ? input.approvals
    : Array.isArray(session.approvals) ? session.approvals : [];
  const status = session.status;
  const goal = clipConversationGoal(session.goal) || clipConversationGoal(session.title);
  const stageLabel = input.t(stageTextKeyOf(status, input.stage));

  return {
    visible: steps.length > 0 && status !== 'idle',
    goal,
    stageLabel,
    stageTone: STATUS_TONE[status] ?? 'neutral',
    changedFiles: countOf(input.changedFiles),
    pendingApprovals: approvals.filter((item) => item?.status === 'pending').length,
  };
}
