/**
 * 企业级维护窗口与发布冻结日历 API 客户端。
 *
 * 后端路由前缀 `/api/maintenance-windows`（`client` 的 baseURL 已含 `/api`，
 * 此处仅传相对路径）。数据结构接口定义在页面模块 `pages/maintenance-windows/types.ts`
 * 并经 `export type` 重导出，保持与 `check-web-type-drift` 守卫口径一致。
 */
import { client } from './client';
import type {
  ActiveMatchedWindow,
  ActiveWindowEvaluation,
  CalendarDayBucket,
  CalendarWindowOccurrence,
  CandidateMaintenanceWindow,
  CollidingTaskSummary,
  ConflictPreviewRequest,
  ConflictPreviewResponse,
  CreateMaintenanceWindowPayload,
  DeleteMaintenanceWindowResponse,
  EvaluateActiveWindowQuery,
  ImpactHorizonSummary,
  ListMaintenanceWindowsQuery,
  MaintenanceCalendarQuery,
  MaintenanceCalendarResponse,
  MaintenanceCalendarSummary,
  MaintenanceWindowItem,
  MaintenanceWindowListResponse,
  UpdateMaintenanceWindowPayload,
  WindowImpactRequest,
  WindowImpactResponse,
} from '../pages/maintenance-windows/types';

export const MAINTENANCE_WINDOW_MODES = [
  'freeze_block',
  'require_approval',
  'advisory',
] as const;
export type MaintenanceWindowMode = (typeof MAINTENANCE_WINDOW_MODES)[number];

export const MAINTENANCE_WINDOW_SCHEDULE_TYPES = [
  'one_time',
  'recurring',
] as const;
export type MaintenanceWindowScheduleType =
  (typeof MAINTENANCE_WINDOW_SCHEDULE_TYPES)[number];

export const CONFLICT_PREVIEW_SOURCES = [
  'existing',
  'candidate',
  'combined',
] as const;
export type ConflictPreviewSource = (typeof CONFLICT_PREVIEW_SOURCES)[number];

export const CALENDAR_RANGE_PRESETS = [7, 14, 30] as const;
export type CalendarRangePresetDays = (typeof CALENDAR_RANGE_PRESETS)[number];

export const MAX_WINDOW_DURATION_MINUTES = 30 * 24 * 60;
export const MAX_WINDOW_TASK_TAGS = 50;
export const MAX_CALENDAR_RANGE_DAYS = 31;

export type {
  ActiveMatchedWindow,
  ActiveWindowEvaluation,
  CalendarDayBucket,
  CalendarWindowOccurrence,
  CandidateMaintenanceWindow,
  CollidingTaskSummary,
  ConflictPreviewRequest,
  ConflictPreviewResponse,
  CreateMaintenanceWindowPayload,
  DeleteMaintenanceWindowResponse,
  EvaluateActiveWindowQuery,
  ImpactHorizonSummary,
  ListMaintenanceWindowsQuery,
  MaintenanceCalendarQuery,
  MaintenanceCalendarResponse,
  MaintenanceCalendarSummary,
  MaintenanceWindowItem,
  MaintenanceWindowListResponse,
  UpdateMaintenanceWindowPayload,
  WindowImpactRequest,
  WindowImpactResponse,
};

function pruneQueryParams(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null || value === '') continue;
    out[key] = value;
  }
  return out;
}

/** 1. 分页列出企业维护窗口与发布冻结规则（`GET /maintenance-windows`）。 */
export function listMaintenanceWindows(
  query: ListMaintenanceWindowsQuery = {},
  signal?: AbortSignal,
): Promise<MaintenanceWindowListResponse> {
  const params = pruneQueryParams({
    projectId: query.projectId,
    includeGlobal: query.includeGlobal,
    mode: query.mode,
    scheduleType: query.scheduleType,
    enabled: query.enabled,
    search: query.search?.trim(),
    page: query.page,
    pageSize: query.pageSize,
  });
  return client.get<MaintenanceWindowListResponse>('/maintenance-windows', {
    params,
    signal,
  });
}

/** 2. 评估当前（或指定时刻）激活的维护窗口与生效策略（`GET /maintenance-windows/active`）。 */
export function getActiveMaintenanceWindow(
  query: EvaluateActiveWindowQuery = {},
  signal?: AbortSignal,
): Promise<ActiveWindowEvaluation> {
  const normalizedTags = query.tags
    ?.map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
  const params = pruneQueryParams({
    projectId: query.projectId,
    tags: normalizedTags && normalizedTags.length > 0
      ? normalizedTags.join(',')
      : undefined,
    at: query.at,
  });
  return client.get<ActiveWindowEvaluation>('/maintenance-windows/active', {
    params,
    signal,
  });
}

/** 3. 获取维护窗口冻结日历与定时任务碰撞总览（`GET /maintenance-windows/calendar`）。 */
export function getMaintenanceCalendar(
  query: MaintenanceCalendarQuery = {},
  signal?: AbortSignal,
): Promise<MaintenanceCalendarResponse> {
  const params = pruneQueryParams({
    start: query.start,
    end: query.end,
    projectId: query.projectId,
    includeDisabled: query.includeDisabled,
  });
  return client.get<MaintenanceCalendarResponse>('/maintenance-windows/calendar', {
    params,
    signal,
  });
}

/** 4. 干跑预演维护窗口（含未落库草稿）与定时任务排程冲突（`POST /maintenance-windows/conflict-preview`）。 */
export function previewMaintenanceConflicts(
  payload: ConflictPreviewRequest,
  signal?: AbortSignal,
): Promise<ConflictPreviewResponse> {
  return client.post<ConflictPreviewResponse>(
    '/maintenance-windows/conflict-preview',
    payload,
    { signal },
  );
}

/** 5. 创建维护窗口（仅 ADMIN，`POST /maintenance-windows`）。 */
export function createMaintenanceWindow(
  payload: CreateMaintenanceWindowPayload,
): Promise<MaintenanceWindowItem> {
  return client.post<MaintenanceWindowItem>('/maintenance-windows', payload);
}

/** 6. 获取单条维护窗口详情（`GET /maintenance-windows/:id`）。 */
export function getMaintenanceWindow(
  id: string,
  signal?: AbortSignal,
): Promise<MaintenanceWindowItem> {
  return client.get<MaintenanceWindowItem>(
    `/maintenance-windows/${encodeURIComponent(id)}`,
    { signal },
  );
}

/** 7. 更新维护窗口（仅 ADMIN，`PATCH /maintenance-windows/:id`）。 */
export function updateMaintenanceWindow(
  id: string,
  payload: UpdateMaintenanceWindowPayload,
): Promise<MaintenanceWindowItem> {
  return client.patch<MaintenanceWindowItem>(
    `/maintenance-windows/${encodeURIComponent(id)}`,
    payload,
  );
}

/** 8. 删除维护窗口（仅 ADMIN，`DELETE /maintenance-windows/:id`）。 */
export function deleteMaintenanceWindow(
  id: string,
): Promise<DeleteMaintenanceWindowResponse> {
  return client.delete<DeleteMaintenanceWindowResponse>(
    `/maintenance-windows/${encodeURIComponent(id)}`,
  );
}

/** 9. 干跑预估指定维护窗口未来 7 / 30 天影响面（`POST /maintenance-windows/:id/impact`）。 */
export function estimateMaintenanceImpact(
  id: string,
  payload: WindowImpactRequest = {},
  signal?: AbortSignal,
): Promise<WindowImpactResponse> {
  return client.post<WindowImpactResponse>(
    `/maintenance-windows/${encodeURIComponent(id)}/impact`,
    payload,
    { signal },
  );
}
