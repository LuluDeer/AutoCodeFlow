import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 9 (W9-6) 分片：客观运行质量汇总快照（`operation-quality`）错误码。
 *
 * 归属：`modules/operation-quality/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作
 * 前端英文词条源。占位符统一 `{{name}}`；不回显用户输入原值。
 */
export const OPERATION_QUALITY_CODES = {
  /** 快照不存在，或当前用户无权查看（普通用户仅可看自己的 user 快照）。 */
  OPERATION_QUALITY_NOT_FOUND: {
    status: 404,
    zh: "质量快照不存在或无权访问",
    en: "Quality snapshot does not exist or is not accessible",
  },
  /** 可见但无权操作（仅 ADMIN 可生成周期快照）。 */
  OPERATION_QUALITY_FORBIDDEN: {
    status: 403,
    zh: "仅管理员可执行该操作",
    en: "Only an administrator can perform this action",
  },
  /** 统计时间窗不合法：终点不晚于起点、跨度超过 90 天或时间格式非法。 */
  OPERATION_QUALITY_INVALID_PERIOD: {
    status: 400,
    zh: "统计时间窗不合法：需满足起点早于终点且跨度不超过 90 天",
    en: "Invalid period: start must be before end and the span must not exceed 90 days",
  },
  /** 同 scope + scopeId + periodStart 的快照已存在。 */
  OPERATION_QUALITY_DUPLICATE_SNAPSHOT: {
    status: 409,
    zh: "该范围与起始时间的快照已存在",
    en: "A snapshot for this scope and period start already exists",
  },
} as const satisfies Record<string, ErrorCodeDef>;
