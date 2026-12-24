import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 7 分片：知识库文档评论与批注（`kb-comments`）错误码。
 *
 * 归属：`modules/kb-comments/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作
 * 前端英文词条源。占位符统一 `{{name}}`；不回显用户输入原值。
 */
export const KB_COMMENT_CODES = {
  /** 评论不存在（按 id 寻址不到）。 */
  KB_COMMENT_NOT_FOUND: {
    status: 404,
    zh: "评论 #{{id}} 不存在",
    en: "Comment #{{id}} does not exist",
  },
  /** 评论存在，但当前用户既非作者也非管理员。 */
  KB_COMMENT_FORBIDDEN: {
    status: 403,
    zh: "仅评论作者或管理员可执行该操作",
    en: "Only the comment author or an administrator can perform this action",
  },
  /** 评论当前状态不允许该操作（重复解决 / 重开，或编辑已解决评论）。 */
  KB_COMMENT_INVALID_STATE: {
    status: 409,
    zh: "评论当前状态（{{status}}）不允许该操作",
    en: "The comment status ({{status}}) does not allow this operation",
  },
  /** 目标知识文档不存在（通过 DataSource 参数化查询确认）。 */
  KB_COMMENT_DOC_NOT_FOUND: {
    status: 404,
    zh: "知识文档 #{{docId}} 不存在",
    en: "Knowledge doc #{{docId}} does not exist",
  },
  /** 父评论不存在，或与当前评论不属于同一文档。 */
  KB_COMMENT_PARENT_MISMATCH: {
    status: 400,
    zh: "父评论 #{{parentId}} 不存在或不属于同一文档",
    en: "Parent comment #{{parentId}} does not exist or does not belong to the same document",
  },
  /** 回复只能一层：父评论本身已经是回复。 */
  KB_COMMENT_DEPTH_EXCEEDED: {
    status: 400,
    zh: "回复只能一层：不能回复一条回复",
    en: "Replies are limited to one level: cannot reply to a reply",
  },
} as const satisfies Record<string, ErrorCodeDef>;
