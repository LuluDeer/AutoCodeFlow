import type { ErrorCodeDef } from "../error-code-def";

/**
 * W16-5：事件订阅过滤 DSL（clause 间 AND / values 间 OR，R13 口径；R2 仅借组合思路）
 * 错误码分片。文案要求：`zh` 自足（裸 API / CLI / MCP / 日志直接消费），
 * `en` 供前端生成词条；两侧 `{{param}}` 占位符集合一致。
 */
export const EVENT_FILTER_CODES = {
  /** 过滤 DSL 形状、字段/操作符白名单或数量上限非法。 */
  EVENT_FILTER_INVALID: {
    status: 400,
    zh: "事件订阅过滤条件不合法：{{reason}}",
    en: "Invalid event subscription filter: {{reason}}",
  },
  /** 无权设置 / 查看该订阅的过滤条件（沿用订阅属主口径）。 */
  EVENT_FILTER_FORBIDDEN: {
    status: 403,
    zh: "无权操作该事件订阅的过滤条件",
    en: "Not permitted to manage this event subscription filter",
  },
  /** 按 id 寻址不到过滤条件所属订阅。 */
  EVENT_FILTER_NOT_FOUND: {
    status: 404,
    zh: "事件订阅 {{subscriptionId}} 的过滤条件不存在",
    en: "Filter for event subscription {{subscriptionId}} not found",
  },
} as const satisfies Record<string, ErrorCodeDef>;
