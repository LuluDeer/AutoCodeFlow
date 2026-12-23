/**
 * R34 / C2：Agent 会话批量操作 · 纯逻辑（无 React、无网络）。
 *
 * 口径与单会话控制面板（SessionControlPanel）一致：
 *   · cancel 可执行 = 非终态（终态集合与后端 / 控制面板逐字一致）；
 *   · resume 可执行 = status ∈ {waiting_input, failed, pending} 且**没有**待审批单。
 *     批量没有详情级 approvals，只能依据全库 pendingApprovalIds：
 *     null（未知）或包含该会话 ⇒ 一律不可恢复（fail-closed）。
 *
 * 页面接线见 useSessionBatch，展示见 SessionBatchBar。
 */
import type { TFunction } from 'i18next';
import type { AgentSession } from '../../api/agent';
import { agentStatusLabel } from '../../utils/agent-label';

/** `ReadonlySet<string>` 的别名：避免裸泛型签名被语言守卫误当 JSX 文本（见 R34 集成）。 */
type SessionIdSet = ReadonlySet<string>;
type SessionIdIterable = Iterable<string>;

/** 与后端 TERMINAL_STATUSES / SessionControlPanel 逐字一致。 */
export const TERMINAL_SESSION_STATUSES: readonly string[] = [
  'succeeded',
  'failed',
  'aborted',
  'budget_exceeded',
];

/** 与页面 `resumable` 条件里的状态集合一致（running 不在内：后端 409）。 */
export const RESUMABLE_SESSION_STATUSES: readonly string[] = ['waiting_input', 'failed', 'pending'];

/** 批量执行的并发上限（逐项调用现有单会话 API，不新增后端端点）。 */
export const BATCH_CONCURRENCY = 3;

export type BatchAction = 'cancel' | 'resume';

export type BatchSession = Pick<AgentSession, 'id' | 'status' | 'title'>;

export function isTerminalSessionStatus(status: string): boolean {
  return TERMINAL_SESSION_STATUSES.includes(status);
}

/** 批量取消：仅非终态。终态行调用 cancel 只会拿回 aborted=false（未变更）。 */
export function batchCancelEligible(session: Pick<BatchSession, 'status'>): boolean {
  return !isTerminalSessionStatus(session.status);
}

/** 批量恢复：可恢复状态 + 待审批集合明确「不含该会话」。未知（null）⇒ 不可恢复。 */
export function batchResumeEligible(
  session: Pick<BatchSession, 'id' | 'status'>,
  pendingApprovalIds: ReadonlySet<string> | null,
): boolean {
  if (!RESUMABLE_SESSION_STATUSES.includes(session.status)) return false;
  if (pendingApprovalIds === null) return false; // 未知 ⇒ fail-closed
  return !pendingApprovalIds.has(session.id);
}

/** 行可选 = 至少一个批量动作可做（两个动作都不可做的行 checkbox disabled）。 */
export function batchRowSelectable(
  session: Pick<BatchSession, 'id' | 'status'>,
  pendingApprovalIds: ReadonlySet<string> | null,
): boolean {
  return batchCancelEligible(session) || batchResumeEligible(session, pendingApprovalIds);
}

export type BatchSkipReason =
  | { code: 'cancel-terminal'; status: string }
  | { code: 'resume-status'; status: string }
  | { code: 'resume-approval-pending' }
  | { code: 'resume-approval-unknown' };

/** 某一动作对某行不可执行的原因；null = 可执行。 */
export function batchSkipReason(
  session: Pick<BatchSession, 'id' | 'status'>,
  pendingApprovalIds: ReadonlySet<string> | null,
  action: BatchAction,
): BatchSkipReason | null {
  if (action === 'cancel') {
    return isTerminalSessionStatus(session.status) ? { code: 'cancel-terminal', status: session.status } : null;
  }
  if (!RESUMABLE_SESSION_STATUSES.includes(session.status)) {
    return { code: 'resume-status', status: session.status };
  }
  if (pendingApprovalIds === null) return { code: 'resume-approval-unknown' };
  if (pendingApprovalIds.has(session.id)) return { code: 'resume-approval-pending' };
  return null;
}

/** 把不可执行原因翻成用户可读文案（状态走共享词表 agentStatusLabel）。 */
export function describeBatchSkipReason(reason: BatchSkipReason, t: TFunction): string {
  if (reason.code === 'cancel-terminal') {
    return t('agents.batch.skip.cancelTerminal', { status: agentStatusLabel(reason.status, t) });
  }
  if (reason.code === 'resume-status') {
    return t('agents.batch.skip.resumeStatus', { status: agentStatusLabel(reason.status, t) });
  }
  if (reason.code === 'resume-approval-pending') return t('agents.batch.skip.resumeApprovalPending');
  return t('agents.batch.skip.resumeApprovalUnknown');
}

/**
 * 不可选行的 checkbox title：说明「为什么不能选」。
 * 可选的返回 undefined（checkbox 无 title）。
 */
export function batchRowDisabledTitle(
  session: Pick<BatchSession, 'id' | 'status'>,
  pendingApprovalIds: ReadonlySet<string> | null,
  t: TFunction,
): string | undefined {
  if (batchRowSelectable(session, pendingApprovalIds)) return undefined;
  const status = agentStatusLabel(session.status, t);
  const resume = batchSkipReason(session, pendingApprovalIds, 'resume');
  if (resume?.code === 'resume-approval-pending') return t('agents.batch.rowDisabledPending', { status });
  if (resume?.code === 'resume-approval-unknown') return t('agents.batch.rowDisabledUnknown', { status });
  return t('agents.batch.rowDisabled', { status });
}

/** 全选本页：只选可选行（不可选行 checkbox 是 disabled 的）。 */
export function selectAllSelectableIds(
  items: readonly Pick<BatchSession, 'id' | 'status'>[],
  pendingApprovalIds: ReadonlySet<string> | null,
): Set<string> {
  const next = new Set<string>();
  for (const item of items) {
    if (batchRowSelectable(item, pendingApprovalIds)) next.add(item.id);
  }
  return next;
}

/** 反选（仅在本页可选行内取反；不可选行永远不进选择）。 */
export function invertSelectableIds(
  selected: ReadonlySet<string>,
  items: readonly Pick<BatchSession, 'id' | 'status'>[],
  pendingApprovalIds: ReadonlySet<string> | null,
): Set<string> {
  const next = new Set<string>();
  for (const item of items) {
    if (batchRowSelectable(item, pendingApprovalIds) && !selected.has(item.id)) next.add(item.id);
  }
  return next;
}

/** antd rowSelection.onChange 的 keys → 合法选择（过滤不可选 / 已不在本页的 id）。 */
export function selectionFromKeys(
  keys: readonly (string | number | bigint)[],
  items: readonly Pick<BatchSession, 'id' | 'status'>[],
  pendingApprovalIds: ReadonlySet<string> | null,
): Set<string> {
  const selectable = selectAllSelectableIds(items, pendingApprovalIds);
  const next = new Set<string>();
  for (const key of keys) {
    const id = String(key);
    if (selectable.has(id)) next.add(id);
  }
  return next;
}

/**
 * load 成功后的选择裁剪：只保留当前 items 里仍存在的 id。
 * 无变化时返回原引用（React 直接 bail out，15s 轮询不触发无谓渲染）。
 */
export function pruneSelectionToItems(
  selected: ReadonlySet<string>,
  items: readonly Pick<BatchSession, 'id'>[],
): ReadonlySet<string> {
  const present = new Set(items.map((item) => item.id));
  let changed = false;
  const next = new Set<string>();
  for (const id of selected) {
    if (present.has(id)) next.add(id);
    else changed = true;
  }
  return changed ? next : selected;
}

export interface BatchPlan {
  eligible: AgentSession[];
  skipped: Array<{ session: AgentSession; reason: BatchSkipReason }>;
}

/** 把选中的 id 按某一动作拆成「将处理」与「跳过（带原因）」。 */
export function planBatch(
  action: BatchAction,
  ids: SessionIdIterable,
  items: readonly AgentSession[],
  pendingApprovalIds: ReadonlySet<string> | null,
): BatchPlan {
  const byId = new Map(items.map((item) => [item.id, item]));
  const eligible: AgentSession[] = [];
  const skipped: BatchPlan['skipped'] = [];
  for (const id of ids) {
    const session = byId.get(id);
    if (!session) continue; // 已不在当前 items（load 后会被裁剪）⇒ 无可执行对象
    const reason = batchSkipReason(session, pendingApprovalIds, action);
    if (reason) skipped.push({ session, reason });
    else eligible.push(session);
  }
  return { eligible, skipped };
}

/** 批量条上的「可取消 X · 可恢复 Y」。 */
export function countSelectedEligible(
  selected: SessionIdSet,
  items: readonly AgentSession[],
  pendingApprovalIds: SessionIdSet | null,
): { cancel: number; resume: number } {
  let cancel = 0;
  let resume = 0;
  for (const item of items) {
    if (!selected.has(item.id)) continue;
    if (batchCancelEligible(item)) cancel += 1;
    if (batchResumeEligible(item, pendingApprovalIds)) resume += 1;
  }
  return { cancel, resume };
}

/** 失败列表里展示的会话标签：标题优先，无标题回退 id 短码。 */
export function batchSessionLabel(session: Pick<BatchSession, 'id' | 'title'>): string {
  const title = session.title?.trim();
  return title ? title : session.id.slice(0, 8);
}

/** 批量动作的用户可读名（静态键：不走动态 t 键）。 */
export function batchActionLabel(action: BatchAction, t: TFunction): string {
  return action === 'cancel' ? t('agents.batch.action.cancel') : t('agents.batch.action.resume');
}

/**
 * 有界并发：最多 `limit` 个 worker 同时在飞；结果顺序与输入一致。
 * `fn` 自己 try/catch（单条失败不影响其它项）。
 */
export async function runBounded<T, R>(
  inputs: readonly T[],
  limit: number,
  fn: (input: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(inputs.length);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < inputs.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await fn(inputs[index]);
    }
  };
  const workerCount = Math.min(Math.max(1, limit), inputs.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
