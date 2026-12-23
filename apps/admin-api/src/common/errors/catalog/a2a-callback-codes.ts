import type { ErrorCodeDef } from "../error-code-def";

/**
 * A2A 出站回调（R40-W2）错误码分片。
 *
 * 出站投递本身的失败（非 2xx / 网络错 / 超时）不落业务错误码——它们是账本上的
 * `pending`/`dead` 状态，由重投与死留痕表达；本分片只覆盖管理面/注册面的
 * 确定性拒绝：配置不存在、任务不存在、账本行不存在、URL 被 SSRF 闸拒绝、事件子集非法。
 */
export const A2A_CALLBACK_CODES = {
  A2A_CALLBACK_NOT_FOUND: {
    status: 404,
    zh: "该任务的回调配置不存在",
    en: "The callback configuration for this task does not exist",
  },
  A2A_CALLBACK_TASK_NOT_FOUND: {
    status: 404,
    zh: "关联的 A2A 任务不存在",
    en: "The referenced A2A task does not exist",
  },
  A2A_CALLBACK_DELIVERY_NOT_FOUND: {
    status: 404,
    zh: "该投递记录不存在",
    en: "The delivery record does not exist",
  },
  A2A_CALLBACK_URL_REJECTED: {
    status: 400,
    zh: "回调地址不被允许：{{reason}}",
    en: "Callback URL rejected: {{reason}}",
  },
  A2A_CALLBACK_EVENTS_INVALID: {
    status: 400,
    zh: "订阅事件子集非法：只能是 done / failed / cancelled 的非空子集",
    en: "Invalid subscribed events: must be a non-empty subset of done / failed / cancelled",
  },
} as const satisfies Record<string, ErrorCodeDef>;
