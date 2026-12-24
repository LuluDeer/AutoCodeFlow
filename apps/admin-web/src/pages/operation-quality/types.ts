/**
 * W9-6 客观运行质量汇总快照前端契约类型（对齐后端 `modules/operation-quality`）。
 *
 * 字段名与后端 DTO 逐字一致；类型放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新欠账。
 */

/** 快照统计范围（与后端 CHECK 约束 / DTO 白名单同口径）。 */
export const OPERATION_QUALITY_SCOPES = ['all', 'project', 'user'] as const;
export type OperationQualityScope = (typeof OPERATION_QUALITY_SCOPES)[number];

/** 失败原因 Top5 条目。 */
export interface TopFailureItem {
  reason: string;
  count: number;
}

/** 降级工具 Top5 条目。 */
export interface DegradedToolItem {
  toolName: string;
  errorCount: number;
  avgDurationMs: number | null;
}

/** 快照视图（对齐 `OperationQualitySnapshotViewDto`）。 */
export interface OperationQualitySnapshot {
  id: string;
  scope: OperationQualityScope;
  scopeId: string | null;
  periodStart: string;
  periodEnd: string;
  totalExecutions: number;
  succeeded: number;
  failed: number;
  timeout: number;
  successRate: number;
  avgDurationMs: number | null;
  topFailures: TopFailureItem[];
  degradedTools: DegradedToolItem[];
  generatedByUserId: string | null;
  createdAt: string;
}

/** 分页列表信封（对齐 `OperationQualitySnapshotListDto`）。 */
export interface OperationQualitySnapshotListResponse {
  items: OperationQualitySnapshot[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 最近 30 天汇总（对齐 `OperationQualitySummaryDto`）。 */
export interface OperationQualitySummary {
  totalExecutions: number;
  successRate: number;
  avgDurationMs: number | null;
  topFailures: TopFailureItem[];
  degradedTools: DegradedToolItem[];
  snapshotCount: number;
}

/** 生成周期快照请求体（对齐 `GenerateSnapshotDto`）。 */
export interface GenerateSnapshotPayload {
  scope: OperationQualityScope;
  scopeId?: string | null;
  periodStart: string;
  periodEnd: string;
}

/** 列表查询参数。 */
export interface ListSnapshotsQuery {
  page?: number;
  pageSize?: number;
  scope?: OperationQualityScope;
  status?: 'empty' | 'non_empty';
  from?: string;
  to?: string;
}

/** 汇总查询参数。 */
export interface OperationQualitySummaryQuery {
  scope?: OperationQualityScope;
  days?: number;
}
