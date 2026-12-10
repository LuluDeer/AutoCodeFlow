import { client } from './client';
import type { components } from '../types/generated/api-types';

/**
 * R285-D `GET /audit-actions` 读面（ADMIN-only）。
 *
 * 契约事实：响应是**裸分页信封** `{data,total,page,pageSize}`（不是列表页常见的
 * `{items,...}`），默认页大小 50、上限 200；排序恒为 `createdAt DESC, id DESC`。
 * 类型全部从生成的 OpenAPI schema 派生，避免手写字段漂移：
 *   - 行：`components['schemas']['AuditActionListItemDto']`
 *   - 信封：`components['schemas']['PaginatedAuditActionsDto']`
 *
 * 只暴露 `argsHash`（sha256 摘要，64 位）；参数原值从未落库，响应里也没有
 * `args` 键 —— UI 不做任何"展开参数"的暗示。
 */
export type AuditActionListItem = components['schemas']['AuditActionListItemDto'];
export type PaginatedAuditActions = components['schemas']['PaginatedAuditActionsDto'];

/** 行决策枚举（从生成类型派生，后端枚举扩充时这里会跟着漂移报警）。 */
export type AuditDecision =
  components['schemas']['AuditActionListItemDto']['decision'];

/** 员工求值审计列表的查询参数（employeeId 必填语义由调用方保证）。 */
export interface AuditActionListParams {
  page?: number;
  pageSize?: number;
  employeeId?: string;
  principalId?: string;
  capabilityId?: string;
  decision?: AuditDecision;
  reasonCode?: string;
  startTime?: string;
  endTime?: string;
}

/** 后端默认页大小 = 50（页大小上限 200）；本面板按任务书固定使用 50。 */
export const AUDIT_ACTION_PAGE_SIZE = 50;

/**
 * 拼查询串：空值不携带，page/pageSize 恒带（服务端需要回显钳制后的实际口径）。
 *
 * 与 `api/audit.ts::buildAuditListQuery` 同一纪律：只在值非空时写键，避免把
 * `undefined` 的序列化行为押在 axios/URLSearchParams 的实现细节上。
 */
export function buildAuditActionQuery(params: AuditActionListParams): string {
  const { page = 1, pageSize = AUDIT_ACTION_PAGE_SIZE, ...filters } = params;
  const query: Record<string, string> = {
    page: String(page),
    pageSize: String(pageSize),
  };
  if (filters.employeeId) query.employeeId = filters.employeeId;
  if (filters.principalId) query.principalId = filters.principalId;
  if (filters.capabilityId) query.capabilityId = filters.capabilityId;
  if (filters.decision) query.decision = filters.decision;
  if (filters.reasonCode) query.reasonCode = filters.reasonCode;
  if (filters.startTime) query.startTime = filters.startTime;
  if (filters.endTime) query.endTime = filters.endTime;
  return new URLSearchParams(query).toString();
}

/** 分页查询员工求值审计（`GET /audit-actions`，ADMIN-only）。 */
export function listAuditActions(
  params: AuditActionListParams = {},
  signal?: AbortSignal,
): Promise<PaginatedAuditActions> {
  return client.get<PaginatedAuditActions>(`/audit-actions?${buildAuditActionQuery(params)}`, {
    signal,
  });
}
