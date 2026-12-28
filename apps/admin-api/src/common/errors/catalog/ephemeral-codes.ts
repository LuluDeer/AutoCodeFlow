import type { ErrorCodeDef } from "../error-code-def";

/**
 * 无痕会话（ephemeral session）域错误码分片。
 *
 * 归属：`modules/agent/ephemeral/`。这 4 个码原先以内联 `{ errorCode, message, params }`
 * 形态直抛内置异常（响应体有 errorCode 但不在码表里，前端无法生成词条、英文界面
 * 只能回落到中文兜底）。迁到 AppError 后：`{{message}}` 透传原中文兜底文案，
 * `params` 原样保留 reason / detail 等字段，errorCode 成为可枚举的稳定契约。
 */
export const EPHEMERAL_CODES = {
  EPHEMERAL_AI_UNAVAILABLE: {
    status: 503,
    zh: "{{message}}",
    en: "{{message}}",
  },
  EPHEMERAL_AI_INVOCATION_FAILED: {
    status: 503,
    zh: "{{message}}",
    en: "{{message}}",
  },
  EPHEMERAL_AI_EMPTY_RESPONSE: {
    status: 503,
    zh: "{{message}}",
    en: "{{message}}",
  },
  EPHEMERAL_PROMOTE_UNAVAILABLE: {
    status: 503,
    zh: "{{message}}",
    en: "{{message}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
