import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 7 分片：换班申请与审批（`shift-swap`）错误码。
 *
 * 归属：`modules/shift-swap/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作
 * 前端英文词条源。占位符统一 `{{name}}`；不回显用户输入原值。
 */
export const SHIFT_SWAP_CODES = {
  /** 换班申请不存在，或当前用户既非申请人也非目标人也非管理员。 */
  SHIFT_SWAP_NOT_FOUND: {
    status: 404,
    zh: "换班申请不存在或无权访问",
    en: "Shift swap request does not exist or is not accessible",
  },
  /** 当前用户不是该操作要求的申请人 / 目标人 / 管理员。 */
  SHIFT_SWAP_FORBIDDEN: {
    status: 403,
    zh: "当前用户无权执行该换班操作",
    en: "The current user is not allowed to perform this shift swap action",
  },
  /** 换班申请当前状态不允许该操作（含并发重复审批）。 */
  SHIFT_SWAP_INVALID_STATE: {
    status: 409,
    zh: "换班申请当前状态（{{status}}）不允许该操作",
    en: "The shift swap request in status {{status}} does not allow this operation",
  },
  /** 换班起止时间区间非法。 */
  SHIFT_SWAP_INVALID_WINDOW: {
    status: 400,
    zh: "换班时间区间非法：结束时间必须晚于开始时间",
    en: "Shift swap window invalid: endsAt must be later than startsAt",
  },
  /** 不能向自己发起换班申请。 */
  SHIFT_SWAP_SELF_TARGET: {
    status: 400,
    zh: "不能向自己发起换班申请",
    en: "You cannot create a shift swap request targeting yourself",
  },
  /** 引用的值班表不存在。 */
  SHIFT_SWAP_SCHEDULE_NOT_FOUND: {
    status: 404,
    zh: "值班表 #{{scheduleId}} 不存在",
    en: "On-call schedule #{{scheduleId}} not found",
  },
  /** 目标用户不存在或已停用。 */
  SHIFT_SWAP_TARGET_NOT_FOUND: {
    status: 404,
    zh: "目标用户 #{{targetUserId}} 不存在或已停用",
    en: "Target user #{{targetUserId}} does not exist or is disabled",
  },
  /** 管理员批准时写入值班覆盖失败，整笔事务已回滚。 */
  SHIFT_SWAP_OVERRIDE_FAILED: {
    status: 500,
    zh: "写入值班覆盖失败，换班申请已回滚",
    en: "Failed to write the on-call override; the shift swap was rolled back",
  },
} as const satisfies Record<string, ErrorCodeDef>;
