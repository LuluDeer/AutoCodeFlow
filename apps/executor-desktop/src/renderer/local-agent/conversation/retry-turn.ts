/**
 * 失败轮次「重试本轮（新分支）」的纯判定。
 *
 * - 只从当前 turn 的 user step 里取最近一个合法 stepId；多轮时取最近一轮。
 * - approvals 只用于 turn 归组边界，不修改任何输入；软删除/坏值 step 直接忽略。
 * - 「缺桥 / 忙」不属于 step 推导，由 retryTurnStateOf 与 UI 状态合成原因。
 */
import type { LocalApproval, LocalStep } from '../types';
import { conversationTurnGroups } from './turn-units';

export type RetryTurnReason = 'ready' | 'no-step' | 'no-bridge' | 'busy';

export interface RetryTurnState {
  targetStepId: string | null;
  reason: RetryTurnReason;
}

function usableStepId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const id = value.trim();
  if (!id || id.length > 64) return null;
  // 控制字符/换行不是合法 stepId；ix 文案要能安全放进 title/aria。
  if (/[\u0000-\u001f\u007f]/.test(id)) return null;
  return id;
}

function isSoftDeleted(step: unknown): boolean {
  if (!step || typeof step !== 'object') return true;
  const record = step as LocalStep & { deleted?: unknown; deletedAt?: unknown };
  if (record.deleted === true) return true;
  return typeof record.deletedAt === 'string' && record.deletedAt.trim() !== '';
}

function seqOf(step: LocalStep): number {
  return typeof step.seq === 'number' && Number.isFinite(step.seq) ? step.seq : 0;
}

/**
 * 从当前 turn / 失败上下文定位最近一个带 stepId 的 user step。
 * 输入为 null、无 user step、无合法 stepId、坏值均返回 null；不修改输入。
 */
export function retryTurnTargetOf(
  steps: readonly LocalStep[] | null | undefined,
  approvals?: readonly LocalApproval[] | null,
): string | null {
  const list = (Array.isArray(steps) ? steps : [])
    .filter((step): step is LocalStep => Boolean(step) && typeof step === 'object' && !isSoftDeleted(step));
  if (list.length === 0) return null;

  const groups = conversationTurnGroups(list, approvals);
  const current = groups[groups.length - 1];
  if (current) {
    for (let i = current.units.length - 1; i >= 0; i -= 1) {
      const unit = current.units[i];
      if (unit.kind === 'message' && unit.step.kind === 'user') {
        const id = usableStepId(unit.step.stepId);
        if (id) return id;
      }
    }
  }

  // 当前 turn 没有合法锚点（旧会话 / 合成 goal）时，再全局取最近一个合法 user step。
  const ordered = [...list].sort((a, b) => seqOf(a) - seqOf(b));
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    if (ordered[i].kind !== 'user') continue;
    const id = usableStepId(ordered[i].stepId);
    if (id) return id;
  }
  return null;
}

/** 把 step 锚点与桥/忙状态合成稳定的禁用原因；never 发起 IPC。 */
export function retryTurnStateOf(
  targetStepId: string | null | undefined,
  options: { bridgeOk: boolean; busy?: boolean },
): RetryTurnState {
  const target = usableStepId(targetStepId);
  if (options.busy) return { targetStepId: target, reason: 'busy' };
  if (!options.bridgeOk) return { targetStepId: target, reason: 'no-bridge' };
  if (!target) return { targetStepId: null, reason: 'no-step' };
  return { targetStepId: target, reason: 'ready' };
}
