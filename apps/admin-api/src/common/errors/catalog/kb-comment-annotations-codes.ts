import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 9 (R46) 分片：文档批注锚点（`kb-comment-annotations`）错误码。
 *
 * 归属：`modules/kb-comments/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底，`en` 只作前端英文词条源。占位符统一 `{{name}}`；
 * 不回显用户输入原值。
 */
export const KB_COMMENT_ANNOTATION_CODES = {
  /** 批注锚点记录不存在（按 commentId 寻址不到）。 */
  KB_COMMENT_ANNOTATION_NOT_FOUND: {
    status: 404,
    zh: "批注锚点 #{{commentId}} 不存在",
    en: "Comment annotation #{{commentId}} does not exist",
  },
  /** 目标知识文档不存在。 */
  KB_COMMENT_ANNOTATION_DOC_NOT_FOUND: {
    status: 404,
    zh: "知识文档 #{{docId}} 不存在",
    en: "Knowledge doc #{{docId}} does not exist",
  },
  /** 锚点文本为空、超长或请求参数不合法。 */
  KB_COMMENT_ANNOTATION_INVALID_ANCHOR: {
    status: 400,
    zh: "批注锚点不合法",
    en: "Comment annotation anchor is invalid",
  },
  /** 无权复核该批注锚点。 */
  KB_COMMENT_ANNOTATION_FORBIDDEN: {
    status: 403,
    zh: "无权复核该批注锚点",
    en: "Not allowed to validate this comment annotation",
  },
} as const satisfies Record<string, ErrorCodeDef>;
