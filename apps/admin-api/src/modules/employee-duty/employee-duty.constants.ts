/**
 * W4-7：值守职责 charter 词表与默认值。
 *
 * 词表数组用 `as const` 元组（enum-drift 守卫不纳入元组形态）；值域与迁移
 * 1790000000287 的 PG CHECK 同值，应用层校验与 DB 约束双保险。
 */

/** 职责范围类型。 */
export const DUTY_SCOPE_TYPES = [
  "project",
  "skill",
  "queue",
  "global_readonly",
] as const;
export type DutyScopeType = (typeof DUTY_SCOPE_TYPES)[number];

/** 触发后执行的动作类型。 */
export const DUTY_ACTION_TYPES = [
  "notify",
  "create_work_item",
  "run_skill",
] as const;
export type DutyActionType = (typeof DUTY_ACTION_TYPES)[number];

/** 巡检账本状态机终态/中间态（与迁移 1790000000377 的 PG CHECK 同值）。 */
export const DUTY_RUN_STATUSES = [
  "running",
  "succeeded",
  "skipped_cooldown",
  "skipped_budget",
  "failed",
  "missed",
] as const;
export type DutyRunStatus = (typeof DUTY_RUN_STATUSES)[number];

/** 触发来源。 */
export const DUTY_TRIGGER_SOURCES = ["cron", "manual"] as const;
export type DutyTriggerSource = (typeof DUTY_TRIGGER_SOURCES)[number];

/** 账本终态（计入每小时上限与预算消耗统计的状态）。 */
export const DUTY_TERMINAL_RUN_STATUSES: readonly DutyRunStatus[] = [
  "succeeded",
  "failed",
  "skipped_cooldown",
  "skipped_budget",
];

/** 巡检周期下界（分钟）。 */
export const DUTY_INTERVAL_MIN = 5;
/** 巡检周期上界（分钟，一天）。 */
export const DUTY_INTERVAL_MAX = 1440;
/** 冷却缺省（分钟）。 */
export const DUTY_DEFAULT_COOLDOWN_MINUTES = 30;
/** 每小时运行次数缺省上限。 */
export const DUTY_DEFAULT_MAX_RUNS_PER_HOUR = 10;

/** 单轮巡检默认最多创建的工作项数（0 = 只读巡检）。 */
export const DUTY_DEFAULT_MAX_WORK_ITEMS_PER_ROUND = 3;
/** 单轮巡检工作项上限配置最大值。 */
export const DUTY_MAX_WORK_ITEMS_PER_ROUND_LIMIT = 100;

/** 连续无发现（no-op）触发自动降级/推荐降频的默认阈值（0 = 关闭）。 */
export const DUTY_DEFAULT_NOOP_STEPDOWN_THRESHOLD = 10;
/** 连续无发现阈值配置最大值。 */
export const DUTY_NOOP_STEPDOWN_THRESHOLD_MAX = 1000;

/** 职责重叠检测默认告警阈值（Jaccard + bigram 综合分 >= 0.35）。 */
export const DUTY_OVERLAP_DEFAULT_THRESHOLD = 0.35;

/** 零 token 预检门控类型（仅管理员可配置）。 */
export const DUTY_PRECHECK_KINDS = [
  "http_health",
  "backlog_threshold",
] as const;
export type DutyPrecheckKind = (typeof DUTY_PRECHECK_KINDS)[number];

/** HTTP 健康检查预检默认超时（毫秒）。 */
export const DUTY_PRECHECK_DEFAULT_TIMEOUT_MS = 3000;
export const DUTY_PRECHECK_MIN_TIMEOUT_MS = 200;
export const DUTY_PRECHECK_MAX_TIMEOUT_MS = 15000;

/** 效能 KPI 状态词表。 */
export const DUTY_EFFECTIVENESS_KPI_STATUSES = [
  "healthy",
  "noisy",
  "stepdown_recommended",
  "idle",
] as const;
export type DutyEffectivenessKpiStatus =
  (typeof DUTY_EFFECTIVENESS_KPI_STATUSES)[number];

/** 静默巡检收口标记（启用 quietReplyEnabled 且无发现时写入摘要）。 */
export const DUTY_QUIET_REPLY_MARKER = "NO_REPLY";

/** 连续无发现达到降级阈值时的提醒通知 kind。 */
export const DUTY_STEPDOWN_NOTIFICATION_KIND = "employee.duty.stepdown";

/**
 * 定时巡检节拍（每分钟一轮）：charter 自身的 `intervalMinutes` 决定是否到期，
 * 节拍只负责唤起扫描；同周期去重由账本 `dedupeKey` 唯一索引仲裁。
 */
export const DUTY_TICK_CRON = "0 */1 * * * *";

/** 站内通知 kind（`user_notification.kind` 无 CHECK 词表，varchar 64）。 */
export const DUTY_NOTIFICATION_KIND = "employee_duty.charter";

/** 值守巡检漏跑告警通知 kind（单次恢复补记 >= 3 个周期时触发）。 */
export const DUTY_MISSED_NOTIFICATION_KIND = "employee.duty.missed";

/** 单次恢复 tick 最多补记的漏跑槽位上限（防长时间停机后无界回填）。 */
export const DUTY_MISSED_MAX_SLOTS_PER_TICK = 24;

/** 单次恢复补记达到该阈值时触发高优先级漏跑告警。 */
export const DUTY_MISSED_ALERT_THRESHOLD = 3;

/** 工作项来源（与 `work_item.source` 冻结词表对齐）。 */
export const DUTY_WORK_ITEM_SOURCE = "trigger";

/** 触发条件：关键词 / 事件类型 / 最低优先级（均可空，空 = 不约束）。 */
export interface DutyTriggerConditions {
  keywords?: string[];
  eventTypes?: string[];
  minPriority?: number;
}

/** 动作策略：动作类型 + 接收目标 + 模板参数。 */
export interface DutyActionConfig {
  actionType: DutyActionType;
  /** 通知接收人 / 技能目标（可空；按动作类型取用对应字段）。 */
  target?: {
    userId?: number;
    oncallScheduleId?: string;
    /** `run_skill` 动作要触发的技能（能力注册表 `capabilities.key`）。 */
    skillKey?: string;
  };
  /** 通知 / 工单模板参数。 */
  template?: {
    title?: string;
    summary?: string;
  };
  /** 动作透传参数（`run_skill` 的技能入参 JSON 对象）。 */
  params?: Record<string, unknown>;
}

/** `run_skill` 触发的值守会话类型（与 agent_sessions.kind 词表对齐）。 */
export const DUTY_SKILL_SESSION_KIND = "ops_watch" as const;

/** 值守会话发起人主体。 */
export const DUTY_SKILL_ACTOR = "system:employee_duty";

/** 零 token 预检门控配置（仅管理员可配）。 */
export interface DutyPrecheckConfig {
  kind: DutyPrecheckKind;
  /** `http_health` 探测目标 HTTP(S) URL（经 SSRF 校验与 DNS pin）。 */
  url?: string;
  /** `backlog_threshold` 积压阈值：当前未关闭待办数 <= maxBacklog 时零 token 放行。 */
  maxBacklog?: number;
  /** `http_health` 请求超时毫秒数（200..15000，默认 3000）。 */
  timeoutMs?: number;
}

/** 巡检效能缓存快照（落在 `employee_duty_charters.last_effectiveness_json`）。 */
export interface DutyEffectivenessSnapshot {
  patrolRounds: number;
  actionableCount: number;
  noopCount: number;
  actionableRate: number;
  kpiStatus: DutyEffectivenessKpiStatus;
}
