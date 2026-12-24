import type { ErrorCodeDef } from "../error-code-def";

/**
 * W6-8：知识库文档复审（doc-review）域错误码分片。
 *
 * 归属：`modules/doc-review/`（复审记录、到期提醒、逾期看板）。
 * 新增码只改本分片；合并点 `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`。错误文案只回显主键 / 数值，不回显用户输入原文。
 */
export const DOC_REVIEW_CODES = {
  /** 复审记录不存在，或当前用户既非负责人也非管理员（同形 404，不泄露存在性）。 */
  DOC_REVIEW_NOT_FOUND: {
    status: 404,
    zh: "复审记录 #{{id}} 不存在或无权操作",
    en: "Review record #{{id}} does not exist or is not accessible",
  },
  /** 记录存在但当前用户不是负责人且非管理员：改期 / 复审 / 延后一律 403。 */
  DOC_REVIEW_FORBIDDEN: {
    status: 403,
    zh: "仅复审负责人或管理员可操作该复审记录",
    en: "Only the review owner or an administrator can operate this review record",
  },
  /** 状态机不允许的操作（对已复审记录再延后等）。 */
  DOC_REVIEW_INVALID_STATE: {
    status: 409,
    zh: "复审记录当前状态（{{status}}）不允许该操作",
    en: "The review record status ({{status}}) does not allow this operation",
  },
  /** 延后天数越界：闭区间 1~90 天。 */
  DOC_REVIEW_INVALID_DAYS: {
    status: 400,
    zh: "延后天数必须是 1~90 之间的整数（收到 {{days}}）",
    en: "Snooze days must be an integer between 1 and 90 (received {{days}})",
  },
  /** ensure 指定的文档不存在或已归档。 */
  DOC_REVIEW_DOC_MISSING: {
    status: 404,
    zh: "知识文档 #{{docId}} 不存在或已归档",
    en: "Knowledge doc #{{docId}} does not exist or is archived",
  },
} as const satisfies Record<string, ErrorCodeDef>;
