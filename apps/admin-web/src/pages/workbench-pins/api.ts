/**
 * W5-6 个人工作台置顶快捷入口 API 客户端。
 *
 * 后端路由前缀 `/api/workbench-pins`（client baseURL 已含 /api，这里不再重复加）。
 */
import { client } from '../../api/client';
import type {
  CreateWorkbenchPinRequest,
  ReorderWorkbenchPinsRequest,
  WorkbenchPinListResponse,
  WorkbenchPinView,
} from './types';

/** 查询当前用户置顶列表（按排序序号升序）。 */
export function listPins(signal?: AbortSignal): Promise<WorkbenchPinListResponse> {
  return client.get<WorkbenchPinListResponse>('/workbench-pins', { signal });
}

/** 新增置顶；重复目标由后端幂等返回已有条目。 */
export function createPin(
  body: CreateWorkbenchPinRequest,
  signal?: AbortSignal,
): Promise<WorkbenchPinView> {
  return client.post<WorkbenchPinView>('/workbench-pins', body, { signal });
}

/** 取消置顶（仅本人条目可删；非本人后端返回 404）。 */
export function deletePin(id: string, signal?: AbortSignal): Promise<void> {
  return client.delete<void>(`/workbench-pins/${id}`, { signal });
}

/** 批量重排：按提交 id 顺序落排序序号。 */
export function reorderPins(
  body: ReorderWorkbenchPinsRequest,
  signal?: AbortSignal,
): Promise<WorkbenchPinListResponse> {
  return client.put<WorkbenchPinListResponse>('/workbench-pins/order', body, { signal });
}
