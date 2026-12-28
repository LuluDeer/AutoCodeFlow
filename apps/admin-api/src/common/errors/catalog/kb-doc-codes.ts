import type { ErrorCodeDef } from "../error-code-def";

/**
 * 团队知识库 / 业务手册域错误码分片（kb-doc）。
 *
 * 归属：`modules/knowledge-base/`（R40-S4 KB Docs 纵切）。
 * 新增码请改本分片，不要往合并点 `error-codes.ts` 塞条目。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`。
 */
export const KB_DOC_CODES = {
  /** 按 id 寻址不到，或当前主体不可见（不可见与不存在统一 404，防枚举）。 */
  KB_DOC_NOT_FOUND: {
    status: 404,
    zh: "知识文档 #{{id}} 不存在或无权查看",
    en: "Knowledge doc #{{id}} does not exist or is not visible",
  },
  /** 已通过存在性/可见性校验，但当前主体无权写（非 owner / 非 ACL / 非 ADMIN）。 */
  KB_DOC_FORBIDDEN: {
    status: 403,
    zh: "无权修改知识文档 #{{id}}",
    en: "Not allowed to modify knowledge doc #{{id}}",
  },
  /** 乐观锁版本号与服务端当前 version 不一致（并发编辑冲突）。 */
  KB_DOC_VERSION_CONFLICT: {
    status: 409,
    zh: "知识文档 #{{id}} 已被他人修改，请刷新后重试（当前版本 {{version}}）",
    en: "Knowledge doc #{{id}} was modified by someone else; refresh and retry (current version {{version}})",
  },
  /** visibility=project 时缺少 projectId。 */
  KB_DOC_PROJECT_REQUIRED: {
    status: 400,
    zh: "项目可见的知识文档必须指定 projectId",
    en: "A project-visible knowledge doc must specify projectId",
  },
  /** visibility=project 时当前用户不是该项目成员（且非 ADMIN）。 */
  KB_DOC_NOT_PROJECT_MEMBER: {
    status: 403,
    zh: "当前用户不是项目 #{{projectId}} 成员，不能创建或修改该项目的知识文档",
    en: "Current user is not a member of project #{{projectId}} and cannot manage its knowledge docs",
  },
  /** 历史版本号在 kb_doc_versions 中不存在。 */
  KB_DOC_VERSION_NOT_FOUND: {
    status: 404,
    zh: "知识文档 #{{id}} 的版本 v{{version}} 不存在",
    en: "Version v{{version}} of knowledge doc #{{id}} does not exist",
  },
  /** 恢复到历史版本时，目标版本不存在。 */
  KB_DOC_RESTORE_VERSION_MISSING: {
    status: 404,
    zh: "无法恢复：知识文档 #{{id}} 的版本 v{{version}} 不存在",
    en: "Cannot restore: version v{{version}} of knowledge doc #{{id}} does not exist",
  },
} as const satisfies Record<string, ErrorCodeDef>;
