/**
 * 员工的一天 API 客户端（Wave 63 · 合同 docs/plan/digital-employee-closeloop-v1.md §2）。
 *
 * 注意：本文件（apps/admin-web/src/api/*.ts）**不能**出现顶格 interface/type
 * 声明——check-web-type-drift 会把手写类型新增判红。类型统一来自
 * ../pages/employee-day/types，这里只 re-export type。
 */
import { client } from './client';
import type { EmployeeDay } from '../pages/employee-day/types';

export type {
  EmployeeDay,
  EmployeeDayApprovalSummary,
  EmployeeDayApprovals,
  EmployeeDayCapabilityHealth,
  EmployeeDayCost,
  EmployeeDayDeliverySummary,
  EmployeeDayEmployeeSummary,
  EmployeeDayPresence,
  EmployeeDayQuickActions,
  EmployeeDayShiftSummary,
  EmployeeDayWorkItemSummary,
  EmployeeDayWorkItems,
} from '../pages/employee-day/types';

/** GET /api/employee-desk/:employeeId/day — 员工的一天聚合读面。 */
export function fetchEmployeeDay(employeeId: string, signal?: AbortSignal): Promise<EmployeeDay> {
  return client.get<EmployeeDay>(
    `/employee-desk/${encodeURIComponent(employeeId)}/day`,
    signal ? { signal } : undefined,
  );
}

/**
 * GET /api/employee-deliveries — 交付回推读面（回执状态）。
 *
 * 「员工的一天」的 deliveries 是聚合读面，本身不带回执态；页面用本接口把
 * deliveryId → noticeStatus 合并进去。读失败是**软失败**：回执行不显示，
 * 不影响员工的一天主体。
 */
export function listDeliveryNoticeStates(signal?: AbortSignal): Promise<unknown> {
  return client.get<unknown>('/employee-deliveries', {
    params: { limit: 50 },
    ...(signal ? { signal } : {}),
  });
}

/**
 * POST /api/employee-deliveries/:id/notice/replay — 幂等重放一次失败的群回执。
 * 已 sent 的行返回 duplicated=true 且不会再发群消息。
 */
export function replayDeliveryNotice(id: string): Promise<unknown> {
  return client.post<unknown>(
    `/employee-deliveries/${encodeURIComponent(id)}/notice/replay`,
    {},
  );
}
