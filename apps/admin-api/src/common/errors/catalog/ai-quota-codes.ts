import type { ErrorCodeDef } from "../error-code-def";

/**
 * W3-2：AI 调用配额闸 / 消耗台账域错误码分片（ai-quota）。
 *
 * 归属：`modules/ai/`（配额规则 CRUD、调用前预算预占、台账聚合）。
 * 新增码只改本分片；合并点 `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`。不含任何密钥 / 请求正文片段。
 */
export const AI_QUOTA_CODES = {
  /** 调用前配额闸：当前周期预算已用尽（token 或调用次数）。 */
  AI_QUOTA_EXCEEDED: {
    status: 429,
    zh: "AI 用途「{{purpose}}」配额已耗尽（周期 {{period}}，已用 {{used}} / 预算 {{budget}}）",
    en: "AI quota exhausted for '{{purpose}}' (period {{period}}, used {{used}} / budget {{budget}})",
  },
  /** 按 id 寻址不到配额规则。 */
  AI_QUOTA_RULE_NOT_FOUND: {
    status: 404,
    zh: "配额规则 #{{id}} 不存在",
    en: "Quota rule #{{id}} not found",
  },
  /** 配额规则载荷非法（purpose / 周期 / 预算维度校验失败）。 */
  AI_QUOTA_RULE_INVALID: {
    status: 400,
    zh: "配额规则不合法：{{detail}}",
    en: "Invalid quota rule: {{detail}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
