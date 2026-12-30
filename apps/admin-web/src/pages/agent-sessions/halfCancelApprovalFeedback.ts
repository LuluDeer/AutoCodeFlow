/**
 * R114-B2：把 R113-A2 半取消态防复活模型接到审批取消反馈路径的纯桥接层。
 *
 * 以审批单 approvalKey 作为 operationId：用户取消批准确认后置位单调 cancelRequested 闸门；
 * 后续轮询到同一审批单的状态翻转（granted/consumed = 迟到已创建，denied/expired 等 = 确认无副作用）
 * 只更新证据与三档引导，绝不复活旧操作、不触发自动重试。
 */
import {
  applyHalfCancelEvent,
  createHalfCancelState,
  sanitizeOperationId,
  ticketCreatedTier,
  type HalfCancelDecision,
  type HalfCancelEvent,
  type HalfCancelState,
  type TicketCreatedTier,
} from '../../lib/half-cancel-state';

export interface HalfCancelApprovalLabels {
  readonly submitted: string;
  readonly uncertain: string;
  readonly notSubmitted: string;
}

/** 开启并立即置位 cancelRequested 单调闸门；非法 operationId 返回 null（fail-closed）。 */
export function startHalfCancelApprovalGuard(operationId: string | null | undefined): {
  readonly operationId: string;
  readonly decision: HalfCancelDecision;
} | null {
  const opId = sanitizeOperationId(operationId);
  if (!opId) return null;
  const started = applyHalfCancelEvent(createHalfCancelState(), { type: 'start', operationId: opId });
  const canceled = applyHalfCancelEvent(started.state, { type: 'cancel-request', operationId: opId });
  return { operationId: opId, decision: canceled };
}

/** 后端审批状态 → 半取消模型事件；只认同 operationId，created/complete 迟到不复活。 */
export function approvalStatusToHalfCancelEvent(
  state: HalfCancelState,
  operationId: string,
  status: string,
): HalfCancelEvent | null {
  if (!state.operationId || state.operationId !== operationId) return null;
  if (!state.cancelRequested || state.createSettled) return null;
  if (status === 'granted' || status === 'consumed') {
    return { type: 'create-resolved', operationId, ticketId: operationId };
  }
  if (status === 'denied' || status === 'expired' || status === 'aborted' || status === 'revoked') {
    return { type: 'create-rejected', operationId };
  }
  return null;
}

export function applyApprovalHalfCancelEvent(
  state: HalfCancelState,
  event: HalfCancelEvent,
): HalfCancelDecision {
  return applyHalfCancelEvent(state, event);
}

export function halfCancelApprovalTier(state: HalfCancelState): TicketCreatedTier {
  return ticketCreatedTier(state);
}

export function halfCancelApprovalTierText(tier: TicketCreatedTier, labels: HalfCancelApprovalLabels): string {
  if (tier === 'submitted') return labels.submitted;
  if (tier === 'uncertain') return labels.uncertain;
  return labels.notSubmitted;
}