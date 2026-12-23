/**
 * R34 P2-11：unreadAt 写入规则（纯函数，无 IO）。
 *
 * unreadAt 是「用户还没看过的新结果」游标：只在一次落盘出现新 assistant 结论、
 * 进入待审批或进入终态时点亮；已有 marker 原样保留（不重写），清除只由
 * markRead/update 负责。rename/pin/归档等 update 不经过这里。
 */
import type { LocalApproval, LocalSession, LocalSessionStatus, LocalStep } from './types';

export interface UnreadSnapshot {
  status: LocalSessionStatus;
  assistantKeys: ReadonlySet<string>;
  pendingApprovalKeys: ReadonlySet<string>;
}

const TERMINAL_STATUSES: ReadonlySet<LocalSessionStatus> = new Set(['succeeded', 'failed', 'cancelled']);

/** assistant 输出按 stepId 判新；旧数据无 stepId 时退回内容指纹（timestamp+summary+detail）。 */
function assistantStepKey(step: LocalStep): string {
  if (typeof step.stepId === 'string' && step.stepId) return `id:${step.stepId}`;
  return `fp:${step.timestamp}\u0000${step.summary}\u0000${step.detail ?? ''}`;
}

function assistantKeysOf(steps: readonly LocalStep[]): Set<string> {
  const keys = new Set<string>();
  for (const step of steps) if (step.kind === 'assistant') keys.add(assistantStepKey(step));
  return keys;
}

function pendingApprovalKeysOf(approvals: readonly LocalApproval[]): Set<string> {
  const keys = new Set<string>();
  for (const approval of approvals) if (approval.status === 'pending') keys.add(approval.key);
  return keys;
}

/** 在 mutate 之前调用：当场冻结判定所需的键集合，后续原地改数组不会污染 before。 */
export function snapshotUnreadState(
  session: Pick<LocalSession, 'status' | 'steps' | 'approvals'>,
): UnreadSnapshot {
  return {
    status: session.status,
    assistantKeys: assistantKeysOf(Array.isArray(session.steps) ? session.steps : []),
    pendingApprovalKeys: pendingApprovalKeysOf(Array.isArray(session.approvals) ? session.approvals : []),
  };
}

/**
 * 把一次落盘的 before → after 规则应用到 after（就地写 unreadAt），返回是否写入。
 * - after.unreadAt 已非空：保留原 marker，不重写；
 * - 触发：新 assistant step / 进入 waiting_approval / 新 pending approval / 进入终态；
 * - marker = after.updatedAt（缺省当前时间）截断 64 字符，随同一次落盘持久化。
 */
export function applyUnreadTransition(
  before: UnreadSnapshot,
  after: Pick<LocalSession, 'status' | 'updatedAt' | 'unreadAt' | 'steps' | 'approvals'>,
): boolean {
  if (typeof after.unreadAt === 'string' && after.unreadAt !== '') return false;
  const steps = Array.isArray(after.steps) ? after.steps : [];
  const approvals = Array.isArray(after.approvals) ? after.approvals : [];
  const newAssistant = [...assistantKeysOf(steps)].some((key) => !before.assistantKeys.has(key));
  const enteredWaiting = before.status !== 'waiting_approval' && after.status === 'waiting_approval';
  const newPending = [...pendingApprovalKeysOf(approvals)].some((key) => !before.pendingApprovalKeys.has(key));
  const enteredTerminal = before.status !== after.status && TERMINAL_STATUSES.has(after.status);
  if (!newAssistant && !enteredWaiting && !newPending && !enteredTerminal) return false;
  after.unreadAt = (after.updatedAt || new Date().toISOString()).slice(0, 64);
  return true;
}
