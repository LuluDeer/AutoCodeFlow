/**
 * 企业级维护窗口与发布冻结日历前端契约类型定义。
 *
 * 与后端 `/api/maintenance-windows` DTO（`maintenance-window-response.dto.ts` /
 * `maintenance-window-write.dto.ts`）逐字段对齐，并由 `api/maintenanceWindows.ts`
 * 通过 `export type` 重导出以保持 `check-web-type-drift` 守卫口径一致。
 */
import type {
  CalendarRangePresetDays,
  ConflictPreviewSource,
  MaintenanceWindowMode,
  MaintenanceWindowScheduleType,
} from '../../api/maintenanceWindows';

/** 双语辅助函数签名（对齐 ops-briefing / sandbox-policies 页面的无裸 key 模式）。 */
export type BiFn = (zh: string, en: string) => string;

/** 项目下拉选项精简模型。 */
export interface ProjectSelectOption {
  id: string;
  name: string;
}

/** 单条维护窗口实体视图（对应 `MaintenanceWindowResponseDto`）。 */
export interface MaintenanceWindowItem {
  id: string;
  name: string;
  description: string | null;
  mode: MaintenanceWindowMode;
  scheduleType: MaintenanceWindowScheduleType;
  enabled: boolean;
  timezone: string;
  startsAt: string | null;
  endsAt: string | null;
  cronExpr: string | null;
  durationMinutes: number | null;
  projectId: string | null;
  taskTags: string[];
  allowEmergencyOverride: boolean;
  createdBy: number | null;
  updatedBy: number | null;
  createdAt: string;
  updatedAt: string;
}

/** 维护窗口分页列表响应（对应 `MaintenanceWindowListResponseDto`）。 */
export interface MaintenanceWindowListResponse {
  items: MaintenanceWindowItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** 删除维护窗口响应（对应 `DeleteMaintenanceWindowResponseDto`）。 */
export interface DeleteMaintenanceWindowResponse {
  deleted: boolean;
  id: string;
}

/** 当前时刻命中的单条维护窗口实例（对应 `ActiveMatchedWindowDto`）。 */
export interface ActiveMatchedWindow {
  id: string;
  name: string;
  mode: MaintenanceWindowMode;
  scheduleType: MaintenanceWindowScheduleType;
  timezone: string;
  projectId: string | null;
  taskTags: string[];
  allowEmergencyOverride: boolean;
  activeStartsAt: string;
  activeEndsAt: string;
}

/** 实时维护窗口评估响应（对应 `ActiveWindowEvaluationDto`）。 */
export interface ActiveWindowEvaluation {
  evaluatedAt: string;
  projectId: string | null;
  tags: string[];
  active: boolean;
  effectiveMode: MaintenanceWindowMode | null;
  blocked: boolean;
  requiresApproval: boolean;
  allowEmergencyOverride: boolean;
  nextClearAt: string | null;
  matchedWindows: ActiveMatchedWindow[];
}

/** 冻结日历展开的单段维护窗口实例（对应 `CalendarWindowOccurrenceDto`）。 */
export interface CalendarWindowOccurrence {
  windowId: string;
  name: string;
  mode: MaintenanceWindowMode;
  scheduleType: MaintenanceWindowScheduleType;
  enabled: boolean;
  timezone: string;
  projectId: string | null;
  taskTags: string[];
  allowEmergencyOverride: boolean;
  startsAt: string;
  endsAt: string;
  occurrenceStartsAt: string;
  occurrenceEndsAt: string;
  collidingTaskCount: number;
  collidingExecutionCount: number;
}

/** 与维护窗口发生排程碰撞的定时任务明细（对应 `CollidingTaskSummaryDto`）。 */
export interface CollidingTaskSummary {
  taskId: string;
  taskName: string;
  projectId: string | null;
  triggerType: string;
  cronExpression: string | null;
  fixedRate: number | null;
  timezone: string | null;
  tags: string[];
  totalScheduledRunsInRange: number;
  collidingRunsCount: number;
  blockedRunsCount: number;
  approvalRequiredRunsCount: number;
  advisoryRunsCount: number;
  matchedWindowIds: string[];
  sampleCollisionTimes: string[];
}

/** 按 UTC 自然日聚合的碰撞热力日历桶（对应 `CalendarDayBucketDto`）。 */
export interface CalendarDayBucket {
  date: string;
  activeWindowCount: number;
  collidingTaskCount: number;
  collidingExecutionCount: number;
  modes: MaintenanceWindowMode[];
}

/** 冻结日历与冲突推演汇总统计（对应 `MaintenanceCalendarSummaryDto`）。 */
export interface MaintenanceCalendarSummary {
  totalWindows: number;
  totalOccurrences: number;
  totalScheduledTasksScanned: number;
  collidingTaskCount: number;
  totalCollidingExecutions: number;
  blockedExecutions: number;
  approvalRequiredExecutions: number;
  advisoryExecutions: number;
  truncatedTasks: boolean;
}

/** `GET /maintenance-windows/calendar` 响应（对应 `MaintenanceCalendarResponseDto`）。 */
export interface MaintenanceCalendarResponse {
  rangeStart: string;
  rangeEnd: string;
  rangeDays: number;
  projectId: string | null;
  summary: MaintenanceCalendarSummary;
  windows: CalendarWindowOccurrence[];
  collidingTasks: CollidingTaskSummary[];
  dailyBuckets: CalendarDayBucket[];
}

/** `POST /maintenance-windows/conflict-preview` 响应（对应 `ConflictPreviewResponseDto`）。 */
export interface ConflictPreviewResponse extends MaintenanceCalendarResponse {
  previewSource: ConflictPreviewSource;
}

/** 单窗口未来 7 / 30 天影响汇总（对应 `ImpactHorizonSummaryDto`）。 */
export interface ImpactHorizonSummary {
  days: number;
  rangeStart: string;
  rangeEnd: string;
  windowOccurrences: number;
  affectedTaskCount: number;
  affectedExecutionCount: number;
  blockedExecutionCount: number;
  approvalRequiredExecutionCount: number;
  advisoryExecutionCount: number;
}

/** `POST /maintenance-windows/:id/impact` 响应（对应 `WindowImpactResponseDto`）。 */
export interface WindowImpactResponse {
  window: MaintenanceWindowItem;
  evaluatedAt: string;
  horizonDays: number;
  next7Days: ImpactHorizonSummary;
  next30Days: ImpactHorizonSummary;
  affectedTasks: CollidingTaskSummary[];
  upcomingOccurrences: CalendarWindowOccurrence[];
  totalScheduledTasksScanned: number;
  truncatedTasks: boolean;
}

/** `GET /maintenance-windows` 查询参数（对应 `ListMaintenanceWindowsQueryDto`）。 */
export interface ListMaintenanceWindowsQuery {
  projectId?: string;
  includeGlobal?: boolean;
  mode?: MaintenanceWindowMode;
  scheduleType?: MaintenanceWindowScheduleType;
  enabled?: boolean;
  search?: string;
  page?: number;
  pageSize?: number;
}

/** `GET /maintenance-windows/active` 查询参数（对应 `EvaluateActiveWindowQueryDto`）。 */
export interface EvaluateActiveWindowQuery {
  projectId?: string;
  tags?: string[];
  at?: string;
}

/** `GET /maintenance-windows/calendar` 查询参数（对应 `MaintenanceCalendarQueryDto`）。 */
export interface MaintenanceCalendarQuery {
  start?: string;
  end?: string;
  projectId?: string;
  includeDisabled?: boolean;
}

/** 冲突预演草稿窗口结构（对应 `CandidateMaintenanceWindowDto`）。 */
export interface CandidateMaintenanceWindow {
  name?: string;
  mode?: MaintenanceWindowMode;
  scheduleType?: MaintenanceWindowScheduleType;
  timezone?: string;
  startsAt?: string | null;
  endsAt?: string | null;
  cronExpr?: string | null;
  durationMinutes?: number | null;
  projectId?: string | null;
  taskTags?: string[];
  allowEmergencyOverride?: boolean;
}

/** `POST /maintenance-windows/conflict-preview` 请求体（对应 `ConflictPreviewRequestDto`）。 */
export interface ConflictPreviewRequest {
  start?: string;
  end?: string;
  projectId?: string;
  windowIds?: string[];
  candidateWindow?: CandidateMaintenanceWindow;
  includeExistingWindows?: boolean;
}

/** `POST /maintenance-windows` 请求体（对应 `CreateMaintenanceWindowDto`）。 */
export interface CreateMaintenanceWindowPayload {
  name: string;
  description?: string | null;
  mode?: MaintenanceWindowMode;
  scheduleType?: MaintenanceWindowScheduleType;
  enabled?: boolean;
  timezone?: string;
  startsAt?: string | null;
  endsAt?: string | null;
  cronExpr?: string | null;
  durationMinutes?: number | null;
  projectId?: string | null;
  taskTags?: string[];
  allowEmergencyOverride?: boolean;
}

/** `PATCH /maintenance-windows/:id` 请求体（对应 `UpdateMaintenanceWindowDto`）。 */
export interface UpdateMaintenanceWindowPayload {
  name?: string;
  description?: string | null;
  mode?: MaintenanceWindowMode;
  scheduleType?: MaintenanceWindowScheduleType;
  enabled?: boolean;
  timezone?: string;
  startsAt?: string | null;
  endsAt?: string | null;
  cronExpr?: string | null;
  durationMinutes?: number | null;
  projectId?: string | null;
  taskTags?: string[];
  allowEmergencyOverride?: boolean;
}

/** `POST /maintenance-windows/:id/impact` 请求体（对应 `WindowImpactRequestDto`）。 */
export interface WindowImpactRequest {
  days?: number;
  from?: string;
}

/** 日历范围选择预设（天）。 */
export type CalendarRangeDays = CalendarRangePresetDays;
