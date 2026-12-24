/**
 * W7-5 换班申请与审批 API 客户端（后端前缀 `/api/shift-swaps`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/shift-swap/types`——`src/api` 下的手写类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from './client';
import type {
  CreateShiftSwapPayload,
  DecideShiftSwapPayload,
  ListShiftSwapsQuery,
  ShiftSwap,
  ShiftSwapListResponse,
} from '../pages/shift-swap/types';

/** 分页列出换班申请（scope 缺省 mine）。 */
export function listShiftSwaps(
  params: ListShiftSwapsQuery = {},
  signal?: AbortSignal,
): Promise<ShiftSwapListResponse> {
  return client.get<ShiftSwapListResponse>('/shift-swaps', { params, signal });
}

/** 读取换班申请详情；不可见与不存在同为 404。 */
export function getShiftSwap(id: string, signal?: AbortSignal): Promise<ShiftSwap> {
  return client.get<ShiftSwap>(`/shift-swaps/${encodeURIComponent(id)}`, { signal });
}

/** 发起换班申请（申请人恒为当前用户）。 */
export function createShiftSwap(body: CreateShiftSwapPayload): Promise<ShiftSwap> {
  return client.post<ShiftSwap>('/shift-swaps', body);
}

/** 目标人同意：pending_peer → pending_admin。 */
export function acceptShiftSwap(id: string): Promise<ShiftSwap> {
  return client.post<ShiftSwap>(`/shift-swaps/${encodeURIComponent(id)}/accept`);
}

/** 目标人拒绝：pending_peer → rejected。 */
export function rejectShiftSwap(id: string): Promise<ShiftSwap> {
  return client.post<ShiftSwap>(`/shift-swaps/${encodeURIComponent(id)}/reject`);
}

/** 申请人撤销：pending_peer | pending_admin → cancelled。 */
export function cancelShiftSwap(id: string): Promise<ShiftSwap> {
  return client.post<ShiftSwap>(`/shift-swaps/${encodeURIComponent(id)}/cancel`);
}

/** 管理员审批（approve 落值班覆盖 / reject 驳回）。 */
export function decideShiftSwap(
  id: string,
  body: DecideShiftSwapPayload,
): Promise<ShiftSwap> {
  return client.post<ShiftSwap>(`/shift-swaps/${encodeURIComponent(id)}/decide`, body);
}
