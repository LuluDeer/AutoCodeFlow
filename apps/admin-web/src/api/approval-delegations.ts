/**
 * W6-1 审批外出委托 API 客户端。
 *
 * 后端路由前缀 `/api/approval-delegations`（client baseURL 已含 /api，这里不再重复加）。
 * 读面只认 JWT 当前用户；写面键入归属由后端按 `delegatorUserId === 当前用户`
 * 强制，越权读 / 改 / 删一律 404，前端不做任何归属推断。
 *
 * 契约类型定义在 `pages/approval-delegations/types`：`check-web-type-drift` 把
 * `src/api/*.ts` 的顶层 interface / type 声明算作手写契约欠账。
 */
import { client } from './client';
import type {
  ApprovalDelegationMineResponse,
  ApprovalDelegationSource,
  ApprovalDelegationView,
  CreateApprovalDelegationRequest,
  EffectiveApprovalDelegationResponse,
  NotifyApprovalDelegationResponse,
  UpdateApprovalDelegationRequest,
} from '../pages/approval-delegations/types';

export type {
  ApprovalDelegationMineResponse,
  ApprovalDelegationSource,
  ApprovalDelegationStatus,
  ApprovalDelegationView,
  CreateApprovalDelegationRequest,
  EffectiveApprovalDelegationResponse,
  NotifyApprovalDelegationResponse,
  UpdateApprovalDelegationRequest,
} from '../pages/approval-delegations/types';

/** 当前用户给出与收到的委托（分两组）。 */
export function listMyDelegations(signal?: AbortSignal): Promise<ApprovalDelegationMineResponse> {
  return client.get<ApprovalDelegationMineResponse>('/approval-delegations/mine', { signal });
}

/** 查询某受托人在指定时刻命中的有效委托（仅本人或 ADMIN）。 */
export function getEffectiveDelegation(
  params: { userId?: string; source?: ApprovalDelegationSource; at?: string },
  signal?: AbortSignal,
): Promise<EffectiveApprovalDelegationResponse> {
  return client.get<EffectiveApprovalDelegationResponse>('/approval-delegations/effective', {
    params,
    signal,
  });
}

/** 创建外出委托。 */
export function createDelegation(
  body: CreateApprovalDelegationRequest,
  signal?: AbortSignal,
): Promise<ApprovalDelegationView> {
  return client.post<ApprovalDelegationView>('/approval-delegations', body, { signal });
}

/** 局部更新委托（仅委托人本人或 ADMIN）。 */
export function updateDelegation(
  id: string,
  body: UpdateApprovalDelegationRequest,
  signal?: AbortSignal,
): Promise<ApprovalDelegationView> {
  return client.patch<ApprovalDelegationView>(`/approval-delegations/${id}`, body, { signal });
}

/** 删除委托（仅委托人本人或 ADMIN）。 */
export function deleteDelegation(id: string, signal?: AbortSignal): Promise<void> {
  return client.delete<void>(`/approval-delegations/${id}`, { signal });
}

/** 手动把委托摘要发给受托人（不受自动提醒节流约束）。 */
export function notifyDelegation(
  id: string,
  signal?: AbortSignal,
): Promise<NotifyApprovalDelegationResponse> {
  return client.post<NotifyApprovalDelegationResponse>(
    `/approval-delegations/${id}/notify`,
    undefined,
    { signal },
  );
}
