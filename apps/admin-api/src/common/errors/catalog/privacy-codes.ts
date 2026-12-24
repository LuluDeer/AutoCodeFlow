import type { ErrorCodeDef } from "../error-code-def";

/**
 * W6-9 数据合规导出 / 匿名化删除域错误码分片（privacy）。
 *
 * 归属：`modules/privacy/`。新增码请改本分片，不要往合并点 `error-codes.ts`
 * 塞条目；合并由 lead 统一完成。文案口径：`zh` 服务端兜底自足，`en` 为前端
 * 词条源；占位符 `{{name}}`。
 */
export const PRIVACY_CODES = {
  /** 请求 / 目标用户按 id 寻址不到，或当前用户无权查看该请求。 */
  PRIVACY_NOT_FOUND: {
    status: 404,
    zh: "隐私请求或目标用户不存在，或无权访问",
    en: "Privacy request or subject user not found, or not accessible",
  },
  /** 非管理员尝试发起 erasure / 代他人发起请求。 */
  PRIVACY_FORBIDDEN: {
    status: 403,
    zh: "无权发起该隐私请求（erasure 仅管理员可发起）",
    en: "Not allowed to create this privacy request (erasure is admin-only)",
  },
  /** 同一 subject 已有 pending / approved / processing 的请求。 */
  PRIVACY_DUPLICATE_PENDING: {
    status: 409,
    zh: "该用户已有进行中的隐私请求，请先完成或驳回",
    en: "This user already has an in-flight privacy request; complete or reject it first",
  },
  /** 当前状态不允许该动作（如 approve 非 pending、execute 非 approved）。 */
  PRIVACY_INVALID_STATE: {
    status: 409,
    zh: "当前请求状态不允许该操作",
    en: "The request state does not allow this action",
  },
  /** erasure 的二次确认串与 `ERASE <subjectUserId>` 不一致。 */
  PRIVACY_CONFIRM_MISMATCH: {
    status: 400,
    zh: "确认串不匹配，请逐字输入 {{expected}}",
    en: "Confirmation text mismatch; type {{expected}} exactly",
  },
  /** erasure 的审批人不能是发起人（双人审批）。 */
  PRIVACY_SELF_APPROVAL: {
    status: 403,
    zh: "删除请求必须由另一名管理员审批，不能自批",
    en: "An erasure request must be approved by a different administrator",
  },
  /** 导出快照超过 5MB 上限。 */
  PRIVACY_EXPORT_TOO_LARGE: {
    status: 413,
    zh: "导出数据超过 {{limitMb}}MB 上限，请缩小范围后重试",
    en: "Export exceeds the {{limitMb}}MB limit; narrow the scope and retry",
  },
  /** 执行阶段失败（已落 failed 状态与 errorMessage）。 */
  PRIVACY_EXECUTE_FAILED: {
    status: 500,
    zh: "隐私请求执行失败：{{message}}",
    en: "Privacy request execution failed: {{message}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;
