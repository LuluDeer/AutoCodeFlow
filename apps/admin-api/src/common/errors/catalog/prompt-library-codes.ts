import type { ErrorCodeDef } from "../error-code-def";

/**
 * W6-6：团队提示词库（prompt-library）域错误码分片。
 *
 * 归属：`modules/prompt-library/`（模板 CRUD、可见性、变量渲染、收藏）。
 * 新增码只改本分片；合并点 `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`。错误文案只回显变量名 / 标题，不回显用户
 * 输入的正文片段。
 */
export const PROMPT_LIBRARY_CODES = {
  /** 模板不存在、已归档，或当前用户不可见（三者同形 404，不泄露存在性）。 */
  PROMPT_LIBRARY_NOT_FOUND: {
    status: 404,
    zh: "提示词模板不存在或无权访问",
    en: "Prompt template not found or not accessible",
  },
  /** 非属主且非管理员：改 / 删他人模板。 */
  PROMPT_LIBRARY_FORBIDDEN: {
    status: 403,
    zh: "仅模板属主或管理员可修改或删除该模板",
    en: "Only the template owner or an administrator can modify or delete this template",
  },
  /** 渲染时缺变量：`missing` 列出全部缺失的变量名（去重，按出现顺序）。 */
  PROMPT_LIBRARY_MISSING_VARIABLES: {
    status: 400,
    zh: "缺少模板变量：{{missingText}}",
    en: "Missing template variables: {{missingText}}",
  },
  /** 可见性取值非法（仅允许 private / team / org）。 */
  PROMPT_LIBRARY_INVALID_VISIBILITY: {
    status: 400,
    zh: "可见性只能是 private、team 或 org",
    en: "Visibility must be private, team or org",
  },
  /** 模板已归档：不可再编辑 / 渲染 / 使用 / 复制。 */
  PROMPT_LIBRARY_ARCHIVED: {
    status: 409,
    zh: "提示词模板已归档，不可再编辑或使用",
    en: "This prompt template is archived and can no longer be edited or used",
  },
} as const satisfies Record<string, ErrorCodeDef>;
