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

/** 零 token 预检门控类型（对齐后端 DUTY_PRECHECK_KINDS）。 */
export type DutyPrecheckKind = 'http_health' | 'backlog_threshold';

/** 巡检效能 KPI 状态（对齐后端 DUTY_EFFECTIVENESS_KPI_STATUSES）。 */
export type DutyEffectivenessKpiStatus =
  | 'healthy'
  | 'noisy'
  | 'stepdown_recommended'
  | 'idle';

/** 零 token 预检门控配置（对齐后端 DutyPrecheckConfigDto）。 */
export interface DutyPrecheckConfig {
  kind: DutyPrecheckKind;
  url?: string;
  maxBacklog?: number;
  timeoutMs?: number;
}

/** 缓存的巡检效能快照（对齐后端 DutyEffectivenessSnapshotDto）。 */
export interface DutyEffectivenessSnapshot {
  patrolRounds: number;
  actionableCount: number;
  noopCount: number;
  actionableRate: number;
  kpiStatus: DutyEffectivenessKpiStatus;
}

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
  maxWorkItemsPerRound?: number;
  quietReplyEnabled?: boolean;
  precheckConfig?: DutyPrecheckConfig | null;
  consecutiveNoopRuns?: number;
  noopStepdownThreshold?: number;
  lastEffectiveness?: DutyEffectivenessSnapshot | null;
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
  maxWorkItemsPerRound?: number;
  quietReplyEnabled?: boolean;
  precheckConfig?: DutyPrecheckConfig | null;
  noopStepdownThreshold?: number;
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
  maxWorkItemsPerRound?: number;
  quietReplyEnabled?: boolean;
  precheckConfig?: DutyPrecheckConfig | null;
  noopStepdownThreshold?: number;
  resetNoopCounter?: boolean;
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

/** POST /employee-duty/check-overlap 请求体（对齐后端 CheckDutyOverlapDto）。 */
export interface CheckDutyOverlapPayload {
  excludeCharterId?: string;
  employeeId?: string;
  scopeType: DutyScopeType;
  scopeRef?: string | null;
  name?: string;
  title?: string;
  description?: string;
  triggerCondition?: string;
  triggerConditions?: DutyTriggerConditions;
  threshold?: number;
  includeDisabled?: boolean;
}

/** 单个职责重叠候选条目（对齐后端 DutyOverlapMatchDto）。 */
export interface DutyOverlapMatch {
  charterId: string;
  charterName: string;
  employeeId: string;
  scopeType: DutyScopeType;
  scopeRef: string | null;
  enabled: boolean;
  score: number;
  tokenJaccard: number;
  bigramJaccard: number;
  scopeOverlap: boolean;
  matchedKeywords: string[];
  reasons: string[];
}

/** POST /employee-duty/check-overlap 响应体（仅预警，不硬拦截）。 */
export interface CheckDutyOverlapResponse {
  hasOverlap: boolean;
  threshold: number;
  candidates: DutyOverlapMatch[];
}

/** GET /employee-duty/effectiveness 查询过滤。 */
export interface DutyEffectivenessQuery {
  employeeId?: string;
  enabled?: boolean;
  windowDays?: number;
}

/** 单本 charter 的效能指标明细（对齐后端 DutyCharterEffectivenessItemDto）。 */
export interface DutyCharterEffectivenessItem {
  charterId: string;
  charterName: string;
  employeeId: string;
  scopeType: DutyScopeType;
  scopeRef: string | null;
  enabled: boolean;
  patrolRounds: number;
  actionableCount: number;
  noopCount: number;
  actionableRate: number;
  consecutiveNoopRuns: number;
  noopStepdownThreshold: number;
  stepdownRecommended: boolean;
  kpiStatus: DutyEffectivenessKpiStatus;
  duplicateRiskCount: number;
  maxWorkItemsPerRound: number;
  quietReplyEnabled: boolean;
  hasPrecheck: boolean;
  lastRunAt: string | null;
}

/** GET /employee-duty/effectiveness 汇总响应体（对齐后端 DutyEffectivenessSummaryDto）。 */
export interface DutyEffectivenessSummary {
  totalCharters: number;
  enabledCharters: number;
  patrolRounds: number;
  actionableCount: number;
  noopCount: number;
  actionableRate: number;
  consecutiveNoopRuns: number;
  stepdownRecommended: boolean;
  stepdownRecommendedCount: number;
  duplicateRiskCount: number;
  windowDays: number;
  items: DutyCharterEffectivenessItem[];
}
