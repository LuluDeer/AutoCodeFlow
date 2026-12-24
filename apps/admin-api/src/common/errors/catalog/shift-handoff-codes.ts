import type { ErrorCodeDef } from "../error-code-def";

/** Wave 6 分片：班次交接（`shift-handoff`）错误码。 */
export const SHIFT_HANDOFF_CODES = {
  SHIFT_HANDOFF_NOT_FOUND: {
    status: 404,
    zh: "交接单不存在或无权访问",
    en: "Shift handoff not found or not accessible",
  },
  SHIFT_HANDOFF_INVALID_STATE: {
    status: 409,
    zh: "交接单当前状态（{{status}}）不允许该操作",
    en: "The handoff in status {{status}} does not allow this operation",
  },
  SHIFT_HANDOFF_FORBIDDEN: {
    status: 403,
    zh: "只有接班人本人或管理员可以接收该交接单",
    en: "Only the designated receiver or an administrator can acknowledge this handoff",
  },
  SHIFT_HANDOFF_ALREADY_ACK: {
    status: 409,
    zh: "该交接单已被接收，请勿重复操作",
    en: "This handoff has already been acknowledged",
  },
  SHIFT_HANDOFF_RECEIVER_REQUIRED: {
    status: 400,
    zh: "发布交接单前必须指定接班人",
    en: "A receiver must be assigned before the handoff is published",
  },
  SHIFT_HANDOFF_RECEIVER_INVALID: {
    status: 400,
    zh: "接班人不存在或已停用（{{toUserId}}）",
    en: "Receiver {{toUserId}} does not exist or is disabled",
  },
} as const satisfies Record<string, ErrorCodeDef>;
