/**
 * W4-7：值守职责前端类型契约（对齐后端 `/employee-duty`）。
 */

/** 职责范围类型（后端白名单）。 */
export type DutyScopeType = 'project' | 'skill' | 'queue' | 'global_readonly';

/** 动作类型（后端白名单）。 */
export type DutyActionType = 'notify' | 'create_work_item' | 'run_skill';

/** 巡检账本状态（后端状态机）。 */
export type DutyRunStatus =
  | 'running'
  | 'succeeded'
  | 'skipped_cooldown'
  | 'skipped_budget'
  | 'failed'
  | 'missed';

/** 触发来源。 */
export type DutyTriggerSource = 'cron' | 'manual';

/** 触发条件：关键词 / 事件类型 / 最低优先级（均可空）。 */
export interface DutyTriggerConditions {
  keywords?: string[];
  eventTypes?: string[];
  minPriority?: number;
}

/** 动作策略：动作类型 + 接收目标 + 模板参数。 */
export interface DutyActionConfig {
  actionType: DutyActionType;
  target?: {
    userId?: number;
    oncallScheduleId?: string;
    /** `run_skill` 动作目标技能（capabilities.key）。 */
    skillKey?: string;
  };
  template?: {
    title?: string;
    summary?: string;
  };
  /** 技能调用入参 JSON 对象。 */
  params?: Record<string, unknown>;
}

/** 值守职责 charter 列表行 / 详情行。 */
export interface EmployeeDutyCharter {
  id: string;
  name: string;
  employeeId: string;
  scopeType: DutyScopeType;
  scopeRef: string | null;
  intervalMinutes: number;
  triggerConditions: DutyTriggerConditions;
  actionConfig: DutyActionConfig;
  cooldownMinutes: number;
  maxRunsPerHour: number;
  budgetQuotaLimit: number | null;
  enabled: boolean;
  version: number;
  lastRunAt: string | null;
  createdBy: number | null;
  updatedBy: number | null;
  createdAt: string;
  updatedAt: string;
  recentRuns?: EmployeeDutyRun[];
}

/** 巡检账本行。 */
export interface EmployeeDutyRun {
  id: string;
  charterId: string;
  status: DutyRunStatus;
  triggerSource: DutyTriggerSource;
  matchedCount: number;
  summary: string | null;
  unitUsage: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
  createdAt: string;
}

/** 新建 charter 请求体。 */
export interface CreateDutyCharterPayload {
  name: string;
  employeeId: string;
  scopeType: DutyScopeType;
  scopeRef?: string;
  intervalMinutes: number;
  triggerConditions?: DutyTriggerConditions;
  actionConfig: DutyActionConfig;
  cooldownMinutes?: number;
  maxRunsPerHour?: number;
  budgetQuotaLimit?: number | null;
  enabled?: boolean;
}

/** 更新 charter 请求体（CAS 版本号 + 部分字段）。 */
export interface UpdateDutyCharterPayload {
  expectedVersion: number;
  name?: string;
  scopeType?: DutyScopeType;
  scopeRef?: string | null;
  intervalMinutes?: number;
  triggerConditions?: DutyTriggerConditions;
  actionConfig?: DutyActionConfig;
  cooldownMinutes?: number;
  maxRunsPerHour?: number;
  budgetQuotaLimit?: number | null;
  enabled?: boolean;
}

/** 启停切换请求体。 */
export interface ToggleDutyCharterPayload {
  expectedVersion: number;
  enabled: boolean;
}

/** 列表查询参数。 */
export interface DutyListQuery {
  page?: number;
  pageSize?: number;
  enabled?: boolean;
  employeeId?: string;
}

/** 账本分页查询参数。 */
export interface DutyRunsQuery {
  page?: number;
  pageSize?: number;
  status?: DutyRunStatus;
}

/** 手动触发巡检结果。 */
export interface DutyRunOutcome {
  run: EmployeeDutyRun | null;
  claimed: boolean;
}

/** 分页响应信封。 */
export interface DutyPage<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
