/**
 * W4-2：「我的待办」聚合中心常量口径。
 *
 * 待办分类与严重度取值封闭在本文件；不定义全大写对象枚举（避免枚举漂移守卫），
 * 分类用只读数组 + 联合类型收口。
 */

/** 待办分类（聚合口径见 `my-todo.service.ts` 各数据源方法）。 */
export const MY_TODO_KINDS = [
  "approval",
  "delegation",
  "work_item",
  "credential_expiry",
  "subscription_dead_letter",
  /** 转岗移交确认（加分项，表不存在时返回空数组，零并行模块耦合）。 */
  "transfer",
] as const;

/** 待办分类值域（联合类型）。 */
export type MyTodoKind = (typeof MY_TODO_KINDS)[number];

/** 严重度取值域（与前端 Tag 颜色一一对应）。 */
export const MY_TODO_SEVERITIES = [
  "critical",
  "high",
  "medium",
  "low",
] as const;

/** 严重度取值域（联合类型）。 */
export type MyTodoSeverity = (typeof MY_TODO_SEVERITIES)[number];

/** 严重度排序权重：越小越靠前（临期 / 高优先排）。 */
export const SEVERITY_WEIGHT: Readonly<Record<MyTodoSeverity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

/** 凭据临期窗口：now() 到 now()+30 天内视为待办。 */
export const CREDENTIAL_EXPIRY_WINDOW_DAYS = 30;

/** 凭据临期分档：≤3 天 critical，≤7 天 high，≤30 天 medium。 */
export const CREDENTIAL_CRITICAL_DAYS = 3;
export const CREDENTIAL_HIGH_DAYS = 7;

/** 列表默认页大小 / 上限。 */
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;

/** 各分类前端跳转路由（与 `route-registry.ts` 已登记路径对齐）。 */
export const ACTION_URLS: Readonly<Record<MyTodoKind, string>> = {
  approval: "/approval-center",
  delegation: "/employee-delegations",
  work_item: "/employee-delegations",
  credential_expiry: "/me/credentials",
  subscription_dead_letter: "/settings",
  transfer: "/employee-delegations",
};

/** 凭据临期提醒通知种类（站内通知 kind，点号分段沿用既有约定）。 */
export const CREDENTIAL_REMINDER_KIND = "my_todo.credential.expiring";

/** 每日扫描时刻：08:30（Leader 门禁内执行，多副本只跑一轮）。 */
export const CREDENTIAL_REMINDER_CRON = "0 30 8 * * *";
