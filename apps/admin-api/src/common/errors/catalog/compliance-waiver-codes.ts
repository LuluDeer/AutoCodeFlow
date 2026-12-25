import type { ErrorCodeDef } from "../error-code-def";

/**
 * R52 / W15 合规巡检风险接受（`compliance-waiver`）域错误码分片。
 *
 * 归属：`modules/compliance-checks/` 的 waiver 子域。新增码只改本分片；
 * 合并点 `error-codes.ts` 由 lead 统一接线。
 */
export const COMPLIANCE_WAIVER_CODES = {
  /** 风险接受单不存在或当前用户无权查看。 */
  COMPLIANCE_WAIVER_NOT_FOUND: {
    status: 404,
    zh: "风险接受单不存在或无权查看",
    en: "Compliance waiver not found or not accessible",
  },
  /** 当前状态不允许该操作（如已裁决不能再批准 / 已过期不能批准）。 */
  COMPLIANCE_WAIVER_INVALID_STATE: {
    status: 409,
    zh: "当前风险接受单状态（{{status}}）不允许该操作",
    en: "The current waiver status ({{status}}) does not allow this operation",
  },
  /** 只能对「不通过」的巡检结果申请风险接受。 */
  COMPLIANCE_WAIVER_RESULT_NOT_FAILED: {
    status: 409,
    zh: "只能对未通过的巡检结果申请风险接受",
    en: "A waiver can only be requested for a failed compliance check result",
  },
  /** 同一巡检结果已有 pending / 未过期的 approved 风险接受单。 */
  COMPLIANCE_WAIVER_ALREADY_ACTIVE: {
    status: 409,
    zh: "该巡检结果已有待处理或生效中的风险接受单",
    en: "This compliance check result already has a pending or effective waiver",
  },
  /** 有效期必须晚于当前时间。 */
  COMPLIANCE_WAIVER_EXPIRED: {
    status: 409,
    zh: "风险接受有效期必须晚于当前时间",
    en: "The waiver expiry must be later than the current time",
  },
  /** 非管理员批准 / 驳回。 */
  COMPLIANCE_WAIVER_FORBIDDEN: {
    status: 403,
    zh: "只有管理员可以批准或驳回风险接受",
    en: "Only administrators can approve or reject waivers",
  },
} as const satisfies Record<string, ErrorCodeDef>;
