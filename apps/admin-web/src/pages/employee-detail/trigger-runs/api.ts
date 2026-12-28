import { client } from '../../../api/client';

/**
 * R40-S2 · 值守运行记录（`employee_trigger_runs`）只读 API。
 *
 * 与 `api/employees.ts` 既有员工写面分开：本文件只挂本切片两个 GET 端点，
 * 类型为本地声明（openapi/types 为 lead 独占，不在本切片再生）。
 */

/** 触发来源：cron 定时扫描 / 手动 run-now / 事件触发（预留）。 */
export type TriggerRunSource = 'cron' | 'manual' | 'event';

/** 单次触发尝试终态。 */
export type TriggerRunStatus = 'running' | 'succeeded' | 'failed' | 'skipped';

/** 运行记录一行（后端 `TriggerRunItemDto` 投影）。 */
export interface TriggerRunItem {
  id: string;
  triggerId: string;
  employeeId: string;
  triggerSource: TriggerRunSource;
  status: TriggerRunStatus;
  skipReason: string | null;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  resultRef: string | null;
  errorSummary: string | null;
  summaryText: string | null;
}

/** 列表响应信封（与后端 `TriggerRunListResponseDto` 同构）。 */
export interface TriggerRunListResponse {
  data: TriggerRunItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** 列表查询参数（status 缺省返回全部）。 */
export interface TriggerRunListParams {
  page?: number;
  pageSize?: number;
  status?: TriggerRunStatus;
}

/**
 * GET `/api/employees/:employeeId/triggers/:triggerId/runs`
 * 分页 + 状态筛选，按开始时间倒序；ADMIN-only，鉴权口径同既有触发器读面。
 */
export async function listTriggerRuns(
  employeeId: string,
  triggerId: string,
  params: TriggerRunListParams = {},
): Promise<TriggerRunListResponse> {
  return client.get(
    `/employees/${encodeURIComponent(employeeId)}/triggers/${encodeURIComponent(triggerId)}/runs`,
    { params },
  );
}

/** GET `/api/employee-trigger-runs/:id` 单条详情；不存在 404 `TRIGGER_RUN_NOT_FOUND`。 */
export async function getTriggerRun(id: string): Promise<TriggerRunItem> {
  return client.get(`/employee-trigger-runs/${encodeURIComponent(id)}`);
}
