import type { components } from '../types/generated/api-types';
import { client } from './client';

/**
 * 工作项（P2-A）前端契约。
 *
 * 字段口径全部从生成的 OpenAPI 合同派生（ARCH-23 单事实源）：
 * `WorkItemResponseDto` 含 `businessObjectId` 与只读展示字段
 * `businessObjectName` / `employeeName` / `cloneOwnerName`（关联缺失为 null）；
 * 读面不得把 UUID 伪造成名称，缺失时回退短 id + Tooltip。
 */

/** GET /api/employee-work-items 一行。 */
export type WorkItem = components['schemas']['WorkItemResponseDto'];

/** GET /api/employee-work-items 分页响应（data / total / page / pageSize）。 */
export type WorkItemList = components['schemas']['WorkItemListDto'];

/** 工作项状态（服务端状态机词表）。 */
export type WorkItemState =
  components['schemas']['WorkItemResponseDto']['state'];

/**
 * GET /api/employee-work-items?employeeId=...（ADMIN-only，只读）。
 *
 * 分页参数由调用方显式传入（页面默认 20、上限 100）；此层不静默改写，
 * 避免「点第 2 页却悄悄回到第 1 页」这类假成功。
 */
export function listEmployeeWorkItems(
  employeeId: string,
  params: { page?: number; pageSize?: number } = {},
): Promise<WorkItemList> {
  return client.get<WorkItemList>('/employee-work-items', {
    params: { employeeId, ...params },
  });
}
