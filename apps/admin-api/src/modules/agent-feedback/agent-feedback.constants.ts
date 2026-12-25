/**
 * W6-4：AI 回答反馈（agent-feedback）共享值域与上限。
 *
 * 值域三处同口径：本常量（DTO 白名单 + 服务层兜底）↔ 实体类型 ↔ 迁移 CHECK 约束。
 * 库内存**稳定机器码**而不是中文标签：中文是展示层文案，由前端 i18n 单元
 * `agentQuality` 渲染；落库中文会让英文界面永远看到中文原因。
 */

/** 竖大拇指 / 踩。 */
export const FEEDBACK_RATINGS = ["up", "down"] as const;
export type FeedbackRating = (typeof FEEDBACK_RATINGS)[number];

/**
 * 踩（down）可选的差评原因机器码 —— 顺序即前端选择器顺序：
 *  `irrelevant` 答非所问 / `incorrect` 事实错误 / `slow` 太慢 /
 *  `verbose` 太啰嗦 / `format` 格式差 / `security` 安全/权限 /
 *  `stability` 服务稳定性 / `cost` 资源成本 / `other` 其他。
 */
export const FEEDBACK_REASON_TAGS = [
  "irrelevant",
  "incorrect",
  "slow",
  "verbose",
  "format",
  "security",
  "stability",
  "cost",
  "other",
] as const;
export type FeedbackReasonTag = (typeof FEEDBACK_REASON_TAGS)[number];

/** 单条反馈最多选几个原因（与迁移 CHECK 的 jsonb 数组长度上限一致）。 */
export const FEEDBACK_REASON_TAGS_MAX = 5;

/** 评论列宽（`comment` varchar(1000)）。 */
export const FEEDBACK_COMMENT_MAX = 1000;

/**
 * 管理面「最近反馈」里评论的展示截断长度。
 *
 * 读端只回显这么多字符：评论可能贴进工号、手机号、内网地址等与质量分析无关的
 * 敏感片段，管理面是**多人可见**的读面，原文照登等于扩大暴露面。
 */
export const FEEDBACK_COMMENT_DISPLAY_MAX = 500;

/** 「最近反馈」单页上限（`limit` 查询参数硬顶）。 */
export const FEEDBACK_RECENT_MAX_LIMIT = 100;

/** 「最近反馈」缺省条数。 */
export const FEEDBACK_RECENT_DEFAULT_LIMIT = 20;

/** 统计窗口缺省回溯天数（`from` / `to` 都不传时）。 */
export const FEEDBACK_STATS_DEFAULT_DAYS = 30;

/** 审计资源域（action 形如 `agent_feedback.create`）。 */
export const AGENT_FEEDBACK_AUDIT_RESOURCE = "agent_feedback";
