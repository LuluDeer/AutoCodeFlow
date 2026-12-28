import type { ErrorCodeDef } from "../error-code-def";

/**
 * R52 / W15 数字员工授权复核（`access-review`）域错误码分片。
 *
 * 归属：`modules/access-review/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 */
export const ACCESS_REVIEW_CODES = {
  /** 复核活动不存在（或当前用户不是管理员，不可见与不存在同形）。 */
  ACCESS_REVIEW_NOT_FOUND: {
    status: 404,
    zh: "授权复核活动不存在或不可见",
    en: "Access review campaign not found or not visible",
  },
  /** 复核项不存在或不属于该活动。 */
  ACCESS_REVIEW_ITEM_NOT_FOUND: {
    status: 404,
    zh: "授权复核项不存在或不属于该活动",
    en: "Access review item not found in this campaign",
  },
  /** 当前活动状态不允许该操作（如草稿不能裁决、已完成不能再次启动）。 */
  ACCESS_REVIEW_INVALID_STATE: {
    status: 409,
    zh: "当前授权复核状态（{{status}}）不允许该操作",
    en: "The current access review status ({{status}}) does not allow this operation",
  },
  /** 启动复核时没有任何可用于快照的 active 授权。 */
  ACCESS_REVIEW_EMPTY_SCOPE: {
    status: 409,
    zh: "当前没有可复核的生效授权，无法启动复核",
    en: "No active grants are available for review; the campaign cannot start",
  },
  /** 裁决为撤销时，目标授权已不是 active（可能已被他人撤销/过期）。 */
  ACCESS_REVIEW_GRANT_NOT_ACTIVE: {
    status: 409,
    zh: "目标授权已不在生效状态，无法撤销；请刷新后重新裁决",
    en: "The target grant is no longer active and cannot be revoked; refresh and decide again",
  },
  /** 非管理员执行复核管理操作。 */
  ACCESS_REVIEW_FORBIDDEN: {
    status: 403,
    zh: "只有管理员可以管理授权复核",
    en: "Only administrators can manage access reviews",
  },
} as const satisfies Record<string, ErrorCodeDef>;
