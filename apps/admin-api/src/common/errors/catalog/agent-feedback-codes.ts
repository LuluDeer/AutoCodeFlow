import type { ErrorCodeDef } from "../error-code-def";

/**
 * W6-4：AI 回答反馈与质量分析（agent-feedback）域错误码分片。
 *
 * 归属：`modules/agent-feedback/`（员工点赞/点踩、管理者质量统计）。
 * 新增码只改本分片；合并点 `error-codes.ts` 由 lead 统一接线。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 审计留痕要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`。错误文案只回显字段名 / 封闭取值，不回显用户
 * 评论原文（评论可能含敏感内容，见 recent 的脱敏口径）。
 */
export const AGENT_FEEDBACK_CODES = {
  /** rating 不在 up / down 白名单内。 */
  AGENT_FEEDBACK_INVALID_RATING: {
    status: 400,
    zh: "反馈类型只能是赞或踩",
    en: "Rating must be either up or down",
  },
  /** reasonTags 含白名单外的原因，或条目数超过 5。 */
  AGENT_FEEDBACK_INVALID_REASON: {
    status: 400,
    zh: "反馈原因不合法：仅支持 {{allowed}}，最多 {{limit}} 项",
    en: "Invalid feedback reason: only {{allowed}} are supported, at most {{limit}} items",
  },
  /** sessionId 与 messageRef 必须成对出现（成对才能按部分唯一索引去重）。 */
  AGENT_FEEDBACK_PAIR_INVALID: {
    status: 400,
    zh: "会话 id 与消息定位必须同时提供，或同时留空",
    en: "Session id and message reference must be provided together or omitted together",
  },
  /** 反馈不存在，或不属于当前用户（同形 404，不泄露存在性）。 */
  AGENT_FEEDBACK_NOT_FOUND: {
    status: 404,
    zh: "反馈不存在或无权操作",
    en: "Feedback not found or not accessible",
  },
  /** 非管理员访问管理面统计 / 最近反馈（服务层兜底，HTTP 层由 @Roles 先挡）。 */
  AGENT_FEEDBACK_FORBIDDEN: {
    status: 403,
    zh: "仅管理员可查看 AI 回答质量统计",
    en: "Only administrators can view AI answer quality analytics",
  },
  /** from / to 区间非法（结束早于开始）。 */
  AGENT_FEEDBACK_RANGE_INVALID: {
    status: 400,
    zh: "统计时间区间非法：结束时间早于开始时间",
    en: "Invalid time range: the end is earlier than the start",
  },
} as const satisfies Record<string, ErrorCodeDef>;
