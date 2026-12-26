/**
 * W3-5 值班表与告警路由共享常量与封闭取值。
 *
 * 归属：`modules/oncall/`。枚举值与库列一一对应（varchar 落库，不用 PG enum——
 * 与 employee 系列 / mcp-client 实体同款约定）。
 */

/** 轮换周期：按天 / 按周。 */
export const ROTATION_PERIODS = ["daily", "weekly"] as const;
export type RotationPeriod = (typeof ROTATION_PERIODS)[number];

/** 周期时长（毫秒）。槽位按锚点 instant 做 UTC 数学划分，不依赖进程时区。 */
export const ROTATION_PERIOD_MS: Record<RotationPeriod, number> = {
  daily: 86_400_000,
  weekly: 7 * 86_400_000,
};

/** 告警严重级别（与通知渠道 AlertLevel 对齐，去掉 error 别名）。 */
export const ALERT_SEVERITIES = ["info", "warning", "critical"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

/** 级别排序值：数值越大越严重。规则按「告警级别 ≥ 规则最低级别」命中。 */
export const SEVERITY_RANK: Record<AlertSeverity, number> = {
  info: 0,
  warning: 1,
  critical: 2,
};

/** 路由规则允许的投递渠道（`inbox` 为站内信，由站内通知服务单独投递，不走 IM 扇出）。 */
export const ALERT_ROUTE_CHANNELS = [
  "dingtalk",
  "feishu",
  "wecom",
  "webhook",
  "email",
  "slack",
  "inbox",
] as const;
export type AlertRouteChannel = (typeof ALERT_ROUTE_CHANNELS)[number];

/** 路由记录状态机：routed → acknowledged；routed/escalated → escalated；冷却窗口内重复告警 = deduped；无规则命中 = unmatched。 */
export const ALERT_LOG_STATUSES = [
  "routed",
  "acknowledged",
  "escalated",
  "deduped",
  "unmatched",
] as const;
export type AlertLogStatus = (typeof ALERT_LOG_STATUSES)[number];

/** 升级接收人缺省：规则未配 `escalateToUserId` 时的兜底目标（站内信 kind 键）。 */
export const ALERT_INBOX_KIND = "alert_route";

/** 未匹配规则告警小时级汇总通知 kind（C-2）。 */
export const ALERT_UNMATCHED_DIGEST_KIND = "oncall.alert.unmatched_digest";

/** 未匹配告警汇总节拍：每小时第 15 分执行（仅 Leader）。 */
export const ALERT_UNMATCHED_DIGEST_CRON = "15 * * * *";

/** 未匹配告警汇总回看窗口（分钟）。 */
export const ALERT_UNMATCHED_DIGEST_WINDOW_MINUTES = 60;

/** 未匹配告警汇总中附带的标题样例上限。 */
export const ALERT_UNMATCHED_DIGEST_SAMPLE_LIMIT = 3;
