import type { ErrorCodeDef } from "../error-code-def";

/**
 * W3-5 IM 审批卡片域错误码分片（approval-im）。
 *
 * 归属：`modules/approval-im/`。新增码请改本分片，不要往合并点 `error-codes.ts` 塞条目；
 * 合并 lead 统一完成。安全姿态：回调密钥未配置时端点默认关闭（503），绝不开放无鉴权审批后门。
 */
export const APPROVAL_IM_CODES = {
  /** 卡片记录按 nonce/id 寻址不到，或已被清理。 */
  APPROVAL_IM_CARD_NOT_FOUND: {
    status: 404,
    zh: "审批卡片不存在或已失效",
    en: "Approval card not found or expired",
  },
  /** 回调密钥未配置：端点 fail-closed 关闭。 */
  APPROVAL_IM_CALLBACK_DISABLED: {
    status: 503,
    zh: "审批 IM 回调未配置签名密钥，端点暂不可用",
    en: "Approval IM callback signing key is not configured; endpoint disabled",
  },
  /** HMAC 签名 / 时间窗校验失败。 */
  APPROVAL_IM_SIGNATURE_INVALID: {
    status: 401,
    zh: "回调签名校验失败",
    en: "Callback signature verification failed",
  },
  /** 外部 IM 身份未绑定内部用户，拒绝审批（绝不匿名放行）。 */
  APPROVAL_IM_IDENTITY_UNBOUND: {
    status: 403,
    zh: "当前 IM 身份未绑定内部用户，无法执行审批",
    en: "This IM identity is not bound to an internal user; approval denied",
  },
  /** 卡片已过有效期，不接受决策回调。 */
  APPROVAL_IM_CARD_EXPIRED: {
    status: 410,
    zh: "审批卡片已过期，请在审批中心重新操作",
    en: "Approval card has expired; please act in the approval center",
  },
  /** 决策未被统一审批中心接受（四眼自批 / 已被处理 / 权限不足等），透传业务原因。 */
  APPROVAL_IM_DECISION_FAILED: {
    status: 502,
    zh: "审批决策未通过：{{message}}",
    en: "Approval decision rejected: {{message}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
