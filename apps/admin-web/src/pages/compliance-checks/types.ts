/**
 * W7-9 合规巡检前端契约类型（对齐后端 `modules/compliance-checks`）。
 *
 * 放在 pages 目录而不是 `src/api`：`check-web-type-drift` 把 `src/api` 下的
 * 手写顶层类型声明算作欠账；业务视图类型按既有约定就近页面。
 */

/** 巡检运行状态（与后端 CHECK / DTO 同口径）。 */
export type ComplianceCheckRunStatus = 'in_progress' | 'completed';

/** 检查项严重级别（与后端 CHECK / DTO 同口径）。 */
export type ComplianceCheckSeverity = 'low' | 'medium' | 'high';

/** 模板检查项。 */
export interface ComplianceCheckTemplateItem {
  key: string;
  title: string;
  description: string | null;
  severity: ComplianceCheckSeverity;
}

/** 合规巡检模板视图（对应后端 `ComplianceCheckTemplateViewDto`）。 */
export interface ComplianceCheckTemplate {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  items: ComplianceCheckTemplateItem[];
  enabled: boolean;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

/** 模板列表响应信封。 */
export interface ComplianceCheckTemplateListResponse {
  items: ComplianceCheckTemplate[];
}

/** 模板检查项请求体。 */
export interface ComplianceCheckTemplateItemInput {
  key: string;
  title: string;
  description?: string | null;
  severity: ComplianceCheckSeverity;
}

/** 新建模板请求体（对应后端 `CreateComplianceCheckTemplateDto`）。 */
export interface CreateComplianceCheckTemplateRequest {
  name: string;
  description?: string | null;
  category?: string | null;
  items: ComplianceCheckTemplateItemInput[];
  enabled?: boolean;
}

/** 更新模板请求体（字段级可选；传 items 即整组替换）。 */
export interface UpdateComplianceCheckTemplateRequest {
  name?: string;
  description?: string | null;
  category?: string | null;
  items?: ComplianceCheckTemplateItemInput[];
  enabled?: boolean;
}

/** GET /compliance-checks/templates 查询参数。 */
export interface ListComplianceCheckTemplatesParams {
  /** ADMIN 为 true 时包含已停用模板；非管理员后端始终只返回启用模板。 */
  includeDisabled?: boolean;
}

/** 巡检结果项视图（对应后端 `ComplianceCheckResultViewDto`）。 */
export interface ComplianceCheckResult {
  id: string;
  runId: string;
  itemKey: string;
  title: string;
  description: string | null;
  severity: ComplianceCheckSeverity;
  /** null = 未填写；true = 通过；false = 不通过。 */
  passed: boolean | null;
  note: string | null;
  evidence: string | null;
  checkedByUserId: string | null;
  checkedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 巡检运行视图（列表项，不含结果明细）。 */
export interface ComplianceCheckRun {
  id: string;
  templateId: string;
  templateName: string;
  status: ComplianceCheckRunStatus;
  totalItems: number;
  passedItems: number;
  failedItems: number;
  startedByUserId: string;
  startedAt: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 巡检运行详情（含结果项列表）。 */
export interface ComplianceCheckRunDetail extends ComplianceCheckRun {
  results: ComplianceCheckResult[];
}

/** 运行列表分页信封。 */
export interface ComplianceCheckRunListResponse {
  items: ComplianceCheckRun[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 发起巡检请求体。 */
export interface CreateComplianceCheckRunRequest {
  templateId: string;
}

/** GET /compliance-checks/runs 查询参数。 */
export interface ListComplianceCheckRunsParams {
  page?: number;
  pageSize?: number;
  status?: ComplianceCheckRunStatus;
  templateId?: string;
}

/** 提交单项结果请求体。 */
export interface PatchComplianceCheckResultRequest {
  passed: boolean;
  note?: string | null;
  evidence?: string | null;
}

/** 模板统计里的单次运行摘要。 */
export interface ComplianceCheckRunSummary {
  runId: string;
  status: ComplianceCheckRunStatus;
  startedAt: string;
  completedAt: string | null;
  passedItems: number;
  failedItems: number;
  totalItems: number;
  passRate: number;
}

/** 模板统计视图。 */
export interface ComplianceCheckTemplateStats {
  templateId: string;
  totalRuns: number;
  completedRuns: number;
  recentRuns: ComplianceCheckRunSummary[];
  lastRun: ComplianceCheckRunSummary | null;
}

/** W9-8 证据类型（与后端 CHECK / DTO 同口径）。 */
export type ComplianceEvidenceType = 'policy_snapshot' | 'result_note' | 'drift_detected';

/** 证据链单行视图（对应后端 `ComplianceEvidenceViewDto`）。 */
export interface ComplianceEvidence {
  id: string;
  runId: string;
  templateId: string;
  templateVersionHash: string;
  evidenceType: ComplianceEvidenceType;
  payload: Record<string, unknown>;
  actorUserId: string | null;
  createdAt: string;
}

/** 证据链分页信封（时间正序）。 */
export interface ComplianceEvidenceListResponse {
  items: ComplianceEvidence[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** POST /compliance-evidence/runs/:runId/snapshot 响应。 */
export interface ComplianceEvidenceSnapshotResponse {
  hash: string;
  driftDetected: boolean;
  evidenceId: string;
}

/** GET /compliance-evidence/verify 响应。 */
export interface ComplianceEvidenceVerifyResponse {
  matched: boolean;
  currentHash: string;
  expectedHash: string;
  snapshotCount: number;
  driftCount: number;
}

/** POST /compliance-evidence/runs/:runId/notes 请求体。 */
export interface CreateComplianceEvidenceNoteRequest {
  note: string;
  evidenceRef?: string;
}

/** GET /compliance-evidence/runs/:runId 查询参数。 */
export interface ListComplianceEvidenceParams {
  page?: number;
  pageSize?: number;
  evidenceType?: ComplianceEvidenceType;
}

/** 风险接受单状态（与后端 CHECK / DTO 同口径）。 */
export type ComplianceWaiverStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'expired';

/** 风险接受单视图（对应后端 `ComplianceWaiverViewDto`）。 */
export interface ComplianceWaiver {
  id: string;
  resultId: string;
  runId: string;
  templateId: string | null;
  status: ComplianceWaiverStatus;
  /** 读面有效状态：approved 且已过期时为 expired。 */
  effectiveStatus: ComplianceWaiverStatus;
  reason: string;
  requestedByUserId: string;
  requestedByUsername: string | null;
  decidedByUsername: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  expiresAt: string;
  resultTitle: string | null;
  resultSeverity: ComplianceCheckSeverity | null;
  runStatus: ComplianceCheckRunStatus | null;
  createdAt: string;
  updatedAt: string;
}

/** 风险接受单分页信封。 */
export interface ComplianceWaiverListResponse {
  items: ComplianceWaiver[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** POST /compliance-checks/waivers 请求体。 */
export interface CreateComplianceWaiverRequest {
  resultId: string;
  reason: string;
  expiresAt: string;
}

/** POST /compliance-checks/waivers/:id/approve|reject 请求体。 */
export interface DecideComplianceWaiverRequest {
  decisionNote?: string | null;
}

/** GET /compliance-checks/waivers 查询参数。 */
export interface ListComplianceWaiversParams {
  page?: number;
  pageSize?: number;
  status?: ComplianceWaiverStatus;
  runId?: string;
}
