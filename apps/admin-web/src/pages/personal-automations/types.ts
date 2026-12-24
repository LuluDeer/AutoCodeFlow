/**
 * W7-10 个人自动化规则前端契约类型（对齐后端 `modules/personal-automations`）。
 *
 * 字段名与后端实体 / DTO 逐字一致；类型刻意放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新欠账。
 */

/** 触发类型（与后端 CHECK 约束 / 服务白名单同口径）。 */
export type PersonalAutomationTriggerType =
  | 'task_failed'
  | 'approval_pending'
  | 'mention'
  | 'schedule'
  | 'manual';

/** 动作类型（与后端 CHECK 约束 / 服务白名单同口径）。 */
export type PersonalAutomationActionType = 'notify' | 'record';

/** 运行结果状态。 */
export type PersonalAutomationRunStatus = 'ok' | 'failed' | 'skipped';

/** 触发配置（只存不调度）。 */
export interface PersonalAutomationTriggerConfig {
  taskId?: string;
  projectId?: string;
  cron?: string;
  keyword?: string;
}

/** 动作配置：notify 的 title/body；record 为空对象。 */
export interface PersonalAutomationActionConfig {
  title?: string;
  body?: string;
}

/** 规则视图（对齐 `PersonalAutomationViewDto`）。 */
export interface PersonalAutomation {
  id: string;
  name: string;
  description: string | null;
  ownerUserId: string;
  triggerType: PersonalAutomationTriggerType;
  triggerConfig: PersonalAutomationTriggerConfig;
  actionType: PersonalAutomationActionType;
  actionConfig: PersonalAutomationActionConfig;
  enabled: boolean;
  lastRunAt: string | null;
  runCount: number;
  createdAt: string;
  updatedAt: string;
}

/** 规则列表信封（对齐 `PersonalAutomationListDto`）。 */
export interface PersonalAutomationListResponse {
  items: PersonalAutomation[];
}

/** 运行记录视图（对齐 `PersonalAutomationRunViewDto`）。 */
export interface PersonalAutomationRun {
  id: string;
  automationId: string;
  ownerUserId: string;
  triggerType: string;
  actionType: string;
  status: PersonalAutomationRunStatus;
  detail: string | null;
  payload: Record<string, unknown>;
  startedAt: string;
  finishedAt: string;
  createdAt: string;
}

/** 运行记录分页信封（对齐 `PersonalAutomationRunListDto`）。 */
export interface PersonalAutomationRunListResponse {
  items: PersonalAutomationRun[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 新建规则请求体（对齐 `CreatePersonalAutomationDto`）。 */
export interface CreatePersonalAutomationPayload {
  name: string;
  description?: string | null;
  triggerType: PersonalAutomationTriggerType;
  triggerConfig?: PersonalAutomationTriggerConfig;
  actionType: PersonalAutomationActionType;
  actionConfig?: PersonalAutomationActionConfig;
}

/** 更新规则请求体（对齐 `UpdatePersonalAutomationDto`；缺省字段保留旧值）。 */
export type UpdatePersonalAutomationPayload = Partial<CreatePersonalAutomationPayload>;

/** 启停请求体（对齐 `TogglePersonalAutomationDto`）。 */
export interface TogglePersonalAutomationPayload {
  enabled: boolean;
}

/** 运行记录查询参数（对齐 `ListPersonalAutomationRunsQueryDto`）。 */
export interface ListPersonalAutomationRunsQuery {
  page?: number;
  pageSize?: number;
  status?: PersonalAutomationRunStatus;
}
