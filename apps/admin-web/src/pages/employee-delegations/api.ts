/**
 * R40-S4 内部委派 API 客户端。
 *
 * 后端路由前缀 `/api/employee-delegations`（client baseURL 已含 /api）。
 */
import { client } from '../../api/client';
import { employeesApi } from '../../api/employees';
import type {
  CreateDelegationPayload,
  DelegationDetail,
  DelegationListParams,
  DelegationListResponse,
  EmployeeOption,
} from './types';

/** 委派列表（sent / received / all 视角 + 状态/员工筛选，分页）。 */
export function listDelegations(
  params: DelegationListParams,
  signal?: AbortSignal,
): Promise<DelegationListResponse> {
  return client.get<DelegationListResponse>('/employee-delegations', {
    params,
    signal,
  });
}

/** 委派详情 + 最近 50 条事件时间线。 */
export function getDelegation(id: string): Promise<DelegationDetail> {
  return client.get<DelegationDetail>(
    `/employee-delegations/${encodeURIComponent(id)}`,
  );
}

/** 发起委派。 */
export function createDelegation(
  payload: CreateDelegationPayload,
): Promise<DelegationDetail> {
  return client.post<DelegationDetail>('/employee-delegations', payload);
}

/** 接受委派（pending → accepted，接受后创建工作项）。 */
export function acceptDelegation(id: string): Promise<DelegationDetail> {
  return client.post<DelegationDetail>(
    `/employee-delegations/${encodeURIComponent(id)}/accept`,
  );
}

/** 拒绝委派（pending → rejected，必填原因）。 */
export function rejectDelegation(
  id: string,
  reason: string,
): Promise<DelegationDetail> {
  return client.post<DelegationDetail>(
    `/employee-delegations/${encodeURIComponent(id)}/reject`,
    { reason },
  );
}

/** 标记完成（accepted → completed；不回写工作项状态）。 */
export function completeDelegation(
  id: string,
  note?: string,
): Promise<DelegationDetail> {
  return client.post<DelegationDetail>(
    `/employee-delegations/${encodeURIComponent(id)}/complete`,
    { note },
  );
}

/** 显式派发（accepted → 编排 run + 根 node_run；失败可重试）。 */
export function dispatchDelegation(id: string): Promise<DelegationDetail> {
  return client.post<DelegationDetail>(
    `/employee-delegations/${encodeURIComponent(id)}/dispatch`,
  );
}

/** 撤回委派（仅 pending；发起人或 ADMIN）。 */
export function cancelDelegation(id: string): Promise<DelegationDetail> {
  return client.post<DelegationDetail>(
    `/employee-delegations/${encodeURIComponent(id)}/cancel`,
  );
}

/** 员工下拉候选（只取 id/name，未归档员工由后端目录口径保证）。 */
export async function listEmployeeOptions(
  signal?: AbortSignal,
): Promise<EmployeeOption[]> {
  const result = await employeesApi.list({ page: 1, pageSize: 100 }, signal);
  return result.items.map((e) => ({ id: e.id, name: e.name }));
}
