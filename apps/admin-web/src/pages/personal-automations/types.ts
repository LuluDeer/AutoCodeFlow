/**
 * W7-10 个人自动化规则前端契约类型（对齐后端 `modules/personal-automations`）。
 *
 * 字段名与后端实体 / DTO 逐字一致；类型刻意放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新欠账。
 *
 * Wave 42 AUTO-1：新增 `webhook` 触发类型、`run_employee` / `run_task` 动作类型、
 * 规则级 webhook 令牌前缀字段、运行记录 `sessionId` 与精选模板 / 轮换令牌响应。
 */

/** 触发类型（与后端 CHECK 约束 / 服务白名单同口径）。 */
export type PersonalAutomationTriggerType =
  | 'task_failed'
  | 'approval_pending'
  | 'mention'
  | 'schedule'
  | 'manual'
  | 'webhook';

/** 动作类型（与后端 CHECK 约束 / 服务白名单同口径）。 */
export type PersonalAutomationActionType = 'notify' | 'record' | 'run_employee' | 'run_task';

/** 运行结果状态。 */
export type PersonalAutomationRunStatus = 'ok' | 'failed' | 'skipped';

/** 触发配置（只存不调度）。 */
export interface PersonalAutomationTriggerConfig {
  taskId?: string;
  projectId?: string;
  cron?: string;
  keyword?: string;
  /** 事件分发规则级冷却窗（毫秒，0–300000）；webhook 入站同样适用。 */
  cooldownMs?: number;
}

/**
 * 动作配置：
 * - `notify`：title / body；
 * - `record`：空对象；
 * - `run_employee`：employeeId + promptTemplate（≤4000 字，支持 `{{event.*}}`）+ notifySummary；
 * - `run_task`：taskId。
 */
export interface PersonalAutomationActionConfig {
  title?: string;
  body?: string;
  employeeId?: string;
  promptTemplate?: string;
  taskId?: string;
  notifySummary?: boolean;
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
  /**
   * 入站 Webhook 令牌展示前缀（明文令牌只在轮换响应返回一次）。
   * 可选：旧测试夹具 / 旧响应可能不带该字段，消费方按缺失兜底。
   */
  webhookTokenPrefix?: string | null;
  hasWebhookToken?: boolean;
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
  /** `run_employee` 动作创建的数字员工会话 id（可直接跳转会话详情）。 */
  sessionId?: string | null;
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

/** 生成 / 轮换入站 Webhook 令牌响应（对齐 `RotatePersonalAutomationWebhookTokenResultDto`）。 */
export interface RotatePersonalAutomationWebhookTokenResponse {
  automation: PersonalAutomation;
  /** 明文令牌，只在本次响应返回一次。 */
  webhookToken: string;
  webhookTokenPrefix: string;
  webhookPath: string;
}

/** 精选模板分类。 */
export type PersonalAutomationRecipeCategory = 'employee' | 'webhook' | 'schedule' | 'task';

/** 精选模板视图（对齐 `PersonalAutomationRecipeDto`）。 */
export interface PersonalAutomationRecipe {
  id: string;
  /** 中文展示名。 */
  name: string;
  /** English display name. */
  nameEn: string;
  /** 中文说明。 */
  description: string;
  /** English description. */
  descriptionEn: string;
  category: PersonalAutomationRecipeCategory;
  triggerType: PersonalAutomationTriggerType;
  triggerConfig: PersonalAutomationTriggerConfig;
  actionType: PersonalAutomationActionType;
  actionConfig: PersonalAutomationActionConfig;
  requiresWebhookToken: boolean;
  promptVariables?: string[];
}

/** 精选模板列表信封（对齐 `PersonalAutomationRecipeListDto`）。 */
export interface PersonalAutomationRecipeListResponse {
  items: PersonalAutomationRecipe[];
}