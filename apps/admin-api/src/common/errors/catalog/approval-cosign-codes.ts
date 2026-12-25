import type { ErrorCodeDef } from "../error-code-def";

/**
 * W16-4 审批双人复核 / 会签（approval cosign）域错误码分片。
 *
 * 归属：`modules/approval-center/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 *
 * `zh` 与 `en` 的 `{{param}}` 占位符集合必须一致，占位符统一双花括号。
 */
export const APPROVAL_COSIGN_CODES = {
  /** 同一 userId 重复批准同一审批单（会签唯一性约束）。 */
  APPROVAL_COSIGN_DUPLICATE: {
    status: 409,
    zh: "审批人 {{username}} 已批准过审批单 {{approvalKey}}，不可重复批准",
    en: "Approver {{username}} has already approved {{approvalKey}}; duplicate approval is not allowed",
  },
  /** 会签状态 / 审批单状态不允许当前操作（如已裁决、状态错位、重复投票）。 */
  APPROVAL_COSIGN_INVALID_STATE: {
    status: 409,
    zh: "审批单当前会签状态（{{status}}）不允许该操作",
    en: "The current cosign status ({{status}}) of this approval does not allow this operation",
  },
  /** 非管理员且非审批相关人读取会签轨迹。 */
  APPROVAL_COSIGN_FORBIDDEN: {
    status: 403,
    zh: "只有管理员或该审批相关人可以查看会签轨迹",
    en: "Only administrators or involved approvers can view the cosign trail",
  },
  /** 审批单不存在或不在会签读面可见范围。 */
  APPROVAL_COSIGN_NOT_FOUND: {
    status: 404,
    zh: "审批会签单 {{approvalKey}} 不存在或不可见",
    en: "Approval cosign record {{approvalKey}} was not found or is not visible",
  },
} as const satisfies Record<string, ErrorCodeDef>;
