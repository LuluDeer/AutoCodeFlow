import type { ErrorCodeDef } from "../error-code-def";

/**
 * W3-5 值班表 / 告警路由域错误码分片（oncall）。
 *
 * 归属：`modules/oncall/`。新增码请改本分片，不要往合并点 `error-codes.ts` 塞条目；
 * 合并 lead 统一完成。文案口径：`zh` 服务端兜底自足，`en` 为前端词条源；占位符 `{{name}}`。
 */
export const ONCALL_CODES = {
  /** 值班表按 id 寻址不到。 */
  ONCALL_SCHEDULE_NOT_FOUND: {
    status: 404,
    zh: "值班表 #{{id}} 不存在",
    en: "On-call schedule #{{id}} not found",
  },
  /** 成员列表非法：空表或含不存在的内部用户。 */
  ONCALL_SCHEDULE_INVALID_MEMBERS: {
    status: 400,
    zh: "值班成员列表非法：至少包含一名有效的内部用户",
    en: "On-call members invalid: at least one valid internal user is required",
  },
  /** 覆盖窗口区间非法：结束时刻早于等于开始时刻。 */
  ONCALL_OVERRIDE_INVALID_WINDOW: {
    status: 400,
    zh: "覆盖窗口区间非法：结束时刻必须晚于开始时刻",
    en: "Override window invalid: endsAt must be later than startsAt",
  },
  /** 告警路由规则按 id 寻址不到。 */
  ALERT_RULE_NOT_FOUND: {
    status: 404,
    zh: "告警路由规则 #{{id}} 不存在",
    en: "Alert route rule #{{id}} not found",
  },
  /** 告警路由记录按 id 寻址不到。 */
  ALERT_LOG_NOT_FOUND: {
    status: 404,
    zh: "告警记录 #{{id}} 不存在",
    en: "Alert log #{{id}} not found",
  },
  /** 重复确认：记录已关闭（已确认/已升级终态）。 */
  ALERT_LOG_ALREADY_CLOSED: {
    status: 409,
    zh: "告警 #{{id}} 已确认，无需重复操作",
    en: "Alert #{{id}} is already acknowledged",
  },
} as const satisfies Record<string, ErrorCodeDef>;
