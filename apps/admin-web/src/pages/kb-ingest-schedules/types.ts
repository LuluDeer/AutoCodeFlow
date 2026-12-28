/**
 * W7-2 知识库采集定时同步前端契约类型（对齐后端
 * `modules/knowledge-base/ingest/schedules`）。
 *
 * 字段名与后端 DTO 逐字一致；类型刻意放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新增欠账。
 */

/** 计划最近一次运行状态（与后端 CHECK 约束同口径）。 */
export type KbIngestScheduleRunStatus = 'ok' | 'failed';

/** 同步间隔合法区间（分钟），与后端常量同口径。 */
export const KB_INGEST_SCHEDULE_INTERVAL_MIN = 5;
export const KB_INGEST_SCHEDULE_INTERVAL_MAX = 10080;

/** 定时同步计划视图（对齐 `KbIngestScheduleViewDto`）。 */
export interface KbIngestSchedule {
  id: string;
  sourceId: string;
  sourceUrl: string | null;
  sourceTitle: string | null;
  intervalMinutes: number;
  enabled: boolean;
  nextRunAt: string;
  lastRunAt: string | null;
  lastStatus: KbIngestScheduleRunStatus | null;
  lastError: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

/** 计划列表分页信封（对齐 `KbIngestScheduleListDto`）。 */
export interface KbIngestScheduleListResponse {
  items: KbIngestSchedule[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 运行记录视图（对齐 `KbIngestScheduleRunViewDto`）。 */
export interface KbIngestScheduleRun {
  id: string;
  scheduleId: string;
  sourceId: string;
  status: KbIngestScheduleRunStatus;
  startedAt: string;
  finishedAt: string;
  documentsUpserted: number;
  errorMessage: string | null;
  createdAt: string;
}

/** 运行记录分页信封（对齐 `KbIngestScheduleRunListDto`）。 */
export interface KbIngestScheduleRunListResponse {
  items: KbIngestScheduleRun[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 新建请求体（对齐 `CreateKbIngestScheduleDto`）。 */
export interface CreateKbIngestSchedulePayload {
  sourceId: string;
  intervalMinutes: number;
  enabled?: boolean;
}

/** 更新请求体（对齐 `UpdateKbIngestScheduleDto`；字段缺省 = 保留旧值）。 */
export interface UpdateKbIngestSchedulePayload {
  intervalMinutes?: number;
  enabled?: boolean;
  nextRunAt?: string;
}

/** 列表查询参数。 */
export interface ListKbIngestSchedulesQuery {
  page?: number;
  pageSize?: number;
}

/** 立即运行一次的响应（对齐 `RunKbIngestScheduleResultDto`）。 */
export interface RunKbIngestScheduleResult {
  run: KbIngestScheduleRun;
}
