import type { ErrorCodeDef } from "../error-code-def";

/**
 * W4-1：OpenAI 兼容 LLM 网关域错误码分片（llm-gateway）。
 *
 * 归属：`modules/llm-gateway/`（网关鉴权、Key 模型白名单、每分钟速率闸、
 * 别名映射校验、调用台账）。新增码只改本分片；合并点 `error-codes.ts` 由
 * lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 OpenAI 客户端 / 审计留痕要自足），`en`
 * 只作前端英文词条源。占位符统一 `{{name}}`。不含任何密钥 / 请求正文片段。
 *
 * 网关对外同时吐 OpenAI 风格错误体（`{error:{message,type,code}}`），OpenAI
 * 侧 `code`/`type` 是协议标识，与本分片稳定业务码一一对应，由本地异常类透出。
 */
export const LLM_GATEWAY_CODES = {
  /** 网关 Bearer 凭据无效 / 已过期 / 已吊销 / 属主失活。 */
  LLM_GATEWAY_KEY_INVALID: {
    status: 401,
    zh: "API Key 无效或已过期",
    en: "Invalid or expired API key",
  },
  /** 该 Key 在网关策略里被显式停用。 */
  LLM_GATEWAY_POLICY_DISABLED: {
    status: 403,
    zh: "该 API Key 已被网关停用",
    en: "This API key is disabled for the gateway",
  },
  /** 请求模型不在该 Key 的白名单内。 */
  LLM_GATEWAY_MODEL_DENIED: {
    status: 403,
    zh: "模型「{{model}}」不在该 Key 的白名单内",
    en: "Model '{{model}}' is not allowed for this API key",
  },
  /** 每分钟调用次数超出该 Key 的限额。 */
  LLM_GATEWAY_RATE_LIMITED: {
    status: 429,
    zh: "调用频率超出该 Key 的每分钟限额",
    en: "Rate limit exceeded for this API key",
  },
  /** 别名映射载荷非法（键名、空目标、自映射或别名环）。 */
  LLM_GATEWAY_ALIAS_INVALID: {
    status: 400,
    zh: "别名映射不合法：{{detail}}",
    en: "Invalid model alias mapping: {{detail}}",
  },
  /** 别名指向的 provider / 模型在注册表里不存在或未启用。 */
  LLM_GATEWAY_TARGET_UNKNOWN: {
    status: 400,
    zh: "目标模型「{{providerId}}/{{model}}」在注册表中不存在或未启用",
    en: "Target model '{{providerId}}/{{model}}' is not registered or disabled",
  },
  /** OpenAI 请求体结构非法（messages / model 缺失或形态错误）。 */
  LLM_GATEWAY_REQUEST_INVALID: {
    status: 400,
    zh: "请求体不合法：{{detail}}",
    en: "Invalid request body: {{detail}}",
  },
  /** 上游模型调用失败（透传给网关客户端，台账记 error）。 */
  LLM_GATEWAY_UPSTREAM_ERROR: {
    status: 502,
    zh: "上游模型调用失败：{{detail}}",
    en: "Upstream model call failed: {{detail}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
