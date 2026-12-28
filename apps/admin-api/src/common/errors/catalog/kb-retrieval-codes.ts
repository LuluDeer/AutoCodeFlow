import type { ErrorCodeDef } from "../error-code-def";

/**
 * W16-8 知识库检索问答引用溯源（`kb-retrieval`）域错误码分片。
 *
 * 归属：`modules/kb-retrieval/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 集中接线。
 *
 * 文案口径：`zh` 是服务端兜底，`en` 供前端英文词条生成；占位符统一 `{{name}}`。
 */
export const KB_RETRIEVAL_CODES = {
  /** 目标文档不存在、已归档，或当前主体不可见（不可见与不存在同形，防枚举）。 */
  KB_RETRIEVAL_NOT_FOUND: {
    status: 404,
    zh: "知识文档 #{{docId}} 不存在或无权访问",
    en: "Knowledge doc #{{docId}} does not exist or is not accessible",
  },
  /** 重建分块时，调用者既非文档 owner 也非 ADMIN。 */
  KB_RETRIEVAL_FORBIDDEN: {
    status: 403,
    zh: "无权重建知识文档 #{{docId}} 的分块",
    en: "Not allowed to rebuild chunks for knowledge doc #{{docId}}",
  },
  /** 检索/问答请求体为空、超长或无法提取检索词。 */
  KB_RETRIEVAL_INVALID_QUERY: {
    status: 400,
    zh: "检索问题无效或为空，请提供 1..{{maxLength}} 字符的查询内容",
    en: "Invalid or empty query; provide 1..{{maxLength}} characters",
  },
} as const satisfies Record<string, ErrorCodeDef>;
