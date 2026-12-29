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
