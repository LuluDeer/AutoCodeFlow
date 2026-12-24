import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 7 分片：公司公告与已读回执（`announcements`）错误码。
 *
 * 归属：`modules/announcements/`。新增码只改本分片；合并点 `error-codes.ts`
 * 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作
 * 前端英文词条源。占位符统一 `{{name}}`；不回显用户输入原值。
 */
export const ANNOUNCEMENT_CODES = {
  /** 公告不存在，或当前用户不可见（与不存在同形，不泄露存在性）。 */
  ANNOUNCEMENT_NOT_FOUND: {
    status: 404,
    zh: "公告不存在或无权访问",
    en: "Announcement does not exist or is not accessible",
  },
  /** 仅管理员可创建、修改、发布、归档或删除公告。 */
  ANNOUNCEMENT_FORBIDDEN: {
    status: 403,
    zh: "仅管理员可执行该操作",
    en: "Only administrators can perform this action",
  },
  /** 公告当前状态不允许该操作（如重复发布、重复归档、已归档再修改）。 */
  ANNOUNCEMENT_INVALID_STATE: {
    status: 409,
    zh: "公告当前状态不允许该操作",
    en: "The announcement's current state does not allow this action",
  },
  /** 受众配置无效：role 受众缺 audienceRoles，或 project 受众缺 audienceProjectIds。 */
  ANNOUNCEMENT_INVALID_AUDIENCE: {
    status: 400,
    zh: "公告受众配置无效",
    en: "The announcement audience configuration is invalid",
  },
} as const satisfies Record<string, ErrorCodeDef>;
