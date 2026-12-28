/**
 * W7-4 数字员工评测集与回归运行前端契约类型（对齐后端 `modules/agent-evals`）。
 *
 * 字段名与后端 DTO 逐字一致；类型刻意放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新增欠账。
 */

/** 评测集可见范围（与后端 CHECK 约束 / DTO 白名单同口径）。 */
export type EvalDatasetScope = 'private' | 'team';

/** 运行状态（与后端 CHECK 约束 / DTO 白名单同口径）。 */
export type EvalRunStatus = 'running' | 'completed' | 'cancelled';

/** 运行模式（当前仅人工提交结果）。 */
export type EvalRunMode = 'manual';

/** 全量可见范围值域（筛选下拉用）。 */
export const EVAL_DATASET_SCOPES: readonly EvalDatasetScope[] = ['team', 'private'];

/** 全量运行状态值域（筛选下拉用）。 */
export const EVAL_RUN_STATUSES: readonly EvalRunStatus[] = [
  'running',
  'completed',
  'cancelled',
];

/** 评测运行视图（对齐后端 `EvalRunViewDto`）。 */
export interface EvalRun {
  id: string;
  datasetId: string;
  status: EvalRunStatus;
  mode: EvalRunMode;
  totalCases: number;
  settledCases: number;
  passedCases: number;
  failedCases: number;
  passRate: number | null;
  note: string | null;
  createdByUserId: string;
  startedAt: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 评测集视图（对齐后端 `EvalDatasetViewDto`）。 */
export interface EvalDataset {
  id: string;
  name: string;
  description: string | null;
  scope: EvalDatasetScope;
  createdByUserId: string;
  caseCount: number;
  latestRun: EvalRun | null;
  createdAt: string;
  updatedAt: string;
}

/** 评测集分页列表信封（对齐后端 `EvalDatasetListDto`）。 */
export interface EvalDatasetListResponse {
  items: EvalDataset[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 评测用例视图（对齐后端 `EvalCaseViewDto`）。 */
export interface EvalCase {
  id: string;
  datasetId: string;
  input: string;
  expectedOutput: string | null;
  rubric: string | null;
  weight: number;
  orderIndex: number;
  createdAt: string;
  updatedAt: string;
}

/** 评测用例列表信封（对齐后端 `EvalCaseListDto`）。 */
export interface EvalCaseListResponse {
  items: EvalCase[];
  total: number;
}

/** 评测结果视图（对齐后端 `EvalCaseResultViewDto`）。 */
export interface EvalCaseResult {
  id: string;
  runId: string;
  caseId: string;
  inputSnapshot: string;
  expectedSnapshot: string | null;
  rubricSnapshot: string | null;
  weight: number;
  actualOutput: string | null;
  passed: boolean | null;
  score: number | null;
  note: string | null;
  settledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 评测运行详情（对齐后端 `EvalRunDetailDto`）。 */
export interface EvalRunDetail extends EvalRun {
  results: EvalCaseResult[];
}

/** 评测运行分页列表信封（对齐后端 `EvalRunListDto`）。 */
export interface EvalRunListResponse {
  items: EvalRun[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 通过率趋势点（对齐后端 `EvalRunTrendPointDto`）。 */
export interface EvalRunTrendPoint {
  runId: string;
  completedAt: string | null;
  passRate: number | null;
  passedCases: number;
  totalCases: number;
}

/** 评测集统计（对齐后端 `EvalDatasetStatsDto`）。 */
export interface EvalDatasetStats {
  datasetId: string;
  items: EvalRunTrendPoint[];
}

/** 新建评测集请求体（对齐后端 `CreateEvalDatasetDto`）。 */
export interface CreateEvalDatasetPayload {
  name: string;
  description?: string | null;
  scope?: EvalDatasetScope;
}

/** 更新评测集请求体（对齐后端 `UpdateEvalDatasetDto`）。 */
export type UpdateEvalDatasetPayload = Partial<CreateEvalDatasetPayload>;

/** 评测集列表查询参数（对齐后端 `ListEvalDatasetsQueryDto`）。 */
export interface ListEvalDatasetsQuery {
  page?: number;
  pageSize?: number;
  scope?: EvalDatasetScope;
}

/** 新建评测用例请求体（对齐后端 `CreateEvalCaseDto`）。 */
export interface CreateEvalCasePayload {
  input: string;
  expectedOutput?: string | null;
  rubric?: string | null;
  weight?: number;
  orderIndex?: number;
}

/** 更新评测用例请求体（对齐后端 `UpdateEvalCaseDto`）。 */
export type UpdateEvalCasePayload = Partial<CreateEvalCasePayload>;

/** 发起评测运行请求体（对齐后端 `CreateEvalRunDto`）。 */
export interface CreateEvalRunPayload {
  note?: string | null;
}

/** 运行列表查询参数（对齐后端 `ListEvalRunsQueryDto`）。 */
export interface ListEvalRunsQuery {
  datasetId?: string;
  status?: EvalRunStatus;
  page?: number;
  pageSize?: number;
}

/** 提交单条评测结果请求体（对齐后端 `SubmitEvalResultDto`）。 */
export interface SubmitEvalResultPayload {
  actualOutput?: string | null;
  passed: boolean;
  score?: number | null;
  note?: string | null;
}
