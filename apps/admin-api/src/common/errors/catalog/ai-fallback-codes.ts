import type { ErrorCodeDef } from "../error-code-def";

/**
 * LANG-ERR-01 · R40-S12 用途级 Provider 备选链 / 冷却熔断域错误码分片。
 *
 * 只覆盖 `modules/ai/**` 下 fallback 链配置与校验；运行时调用失败沿用
 * 上游 axios / 既有 AI 错误形态，不在本片新增"调用失败"业务码。
 */
export const AI_FALLBACK_CODES = {
  /** PUT /ai/fallbacks：purpose 不在 analysis | agent | video 内。 */
  AI_FALLBACK_INVALID_PURPOSE: {
    status: 400,
    zh: "用途「{{purpose}}」无效（仅支持 analysis / agent / video）",
    en: "Invalid purpose '{{purpose}}' (expected analysis | agent | video)",
  },
  /** PUT /ai/fallbacks：备选 provider 不在注册表内。 */
  AI_FALLBACK_INVALID_PROVIDER: {
    status: 400,
    zh: "备选 provider「{{provider}}」不在模型接入注册表内",
    en: "Fallback provider '{{provider}}' is not in the model registry",
  },
  /** PUT /ai/fallbacks：单条备选条目形态非法（缺 provider / 字段类型错）。 */
  AI_FALLBACK_ENTRY_MALFORMED: {
    status: 400,
    zh: "第 {{index}} 条备选条目形态非法：{{detail}}",
    en: "Fallback entry at index {{index}} is malformed: {{detail}}",
  },
  /** PUT /ai/fallbacks：备选条数超过上限。 */
  AI_FALLBACK_TOO_MANY: {
    status: 400,
    zh: "备选最多 {{max}} 条（当前 {{count}} 条）",
    en: "At most {{max}} fallbacks allowed (got {{count}})",
  },
} as const satisfies Record<string, ErrorCodeDef>;
