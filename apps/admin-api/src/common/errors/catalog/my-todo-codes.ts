import type { ErrorCodeDef } from "../error-code-def";

/**
 * W4-2：「我的待办」聚合中心域错误码分片（my-todo）。
 *
 * 归属：`modules/my-todo/`（待办聚合、凭据临期每日提醒扫描）。新增码只改本分片；
 * 合并点 `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`。不含任何密钥 / 请求正文片段。
 */
export const MY_TODO_CODES = {
  /** 待办分类过滤参数不合法（不在封闭分类值域内）。 */
  MY_TODO_INVALID_KIND: {
    status: 400,
    zh: "待办分类「{{kind}}」不合法",
    en: "Todo category '{{kind}}' is not valid",
  },
  /** 分页参数不合法（页号 / 条数超出允许范围）。 */
  MY_TODO_INVALID_PAGINATION: {
    status: 400,
    zh: "分页参数不合法：{{detail}}",
    en: "Invalid pagination parameters: {{detail}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
