import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 16 分片：成本按项目 / 团队分摊（`modules/cost-attribution`）错误码。
 *
 * 归属：`modules/cost-attribution/`。新增码只改本分片；合并点
 * `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 日志要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`；不回显用户输入原值。
 */
export const COST_ATTRIBUTION_CODES = {
  /** `groupBy` 不在 project / team / employee 闭集内。 */
  COST_ATTRIBUTION_INVALID_GROUP_BY: {
    status: 400,
    zh: "成本分摊分组维度非法：{{groupBy}}",
    en: "Invalid cost attribution grouping: {{groupBy}}",
  },
  /** 非 ADMIN 主体访问只读成本分摊报表或导出。 */
  COST_ATTRIBUTION_FORBIDDEN: {
    status: 403,
    zh: "只有管理员可以查看或导出成本分摊报表",
    en: "Only administrators can view or export the cost attribution report",
  },
  /** 时间窗不可解析 / from 晚于 to / 跨度超过上限。 */
  COST_ATTRIBUTION_INVALID_RANGE: {
    status: 400,
    zh: "成本分摊时间窗非法：{{detail}}",
    en: "Invalid cost attribution time range: {{detail}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;

/** 本分片的错误码联合类型（拼错即编译期报错）。 */
export type CostAttributionErrorCode = keyof typeof COST_ATTRIBUTION_CODES;
