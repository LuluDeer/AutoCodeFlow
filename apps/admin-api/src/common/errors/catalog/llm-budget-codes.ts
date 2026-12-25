import type { ErrorCodeDef } from "../error-code-def";

/**
 * W16-2：LLM 网关预算熔断域错误码分片（llm-budget）。
 *
 * 归属：`modules/llm-gateway/`（模型单价维护、Key 窗口花费上限熔断）。
 * 新增码只改本分片；合并点 `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 为服务端兜底（含裸 OpenAI 客户端 / 审计留痕），`en` 供前端
 * 英文词条源，占位符统一 `{{name}}`；不含任何请求正文或密钥。
 */
export const LLM_BUDGET_CODES = {
  /** 窗口累计花费即将超过该 Key 的预算上限（按 sum + 1 > cap 熔断）。 */
  LLM_BUDGET_EXCEEDED: {
    status: 429,
    zh: "API Key 花费超出预算上限（周期 {{period}}，上限 {{capMicroUsd}} 微美元，已用 {{spendMicroUsd}} 微美元）",
    en: "API key spend exceeded budget cap (period {{period}}, cap {{capMicroUsd}} micro USD, spent {{spendMicroUsd}} micro USD)",
  },
  /** 模型单价载荷非法（provider / model 为空，价格非非负安全整数）。 */
  LLM_BUDGET_INVALID_PRICE: {
    status: 400,
    zh: "模型单价不合法：{{detail}}",
    en: "Invalid model price: {{detail}}",
  },
  /** 无权维护模型单价或查看花费汇总。 */
  LLM_BUDGET_FORBIDDEN: {
    status: 403,
    zh: "无权操作预算配置：{{detail}}",
    en: "Not allowed to manage budget configuration: {{detail}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
