/**
 * W6-4 AI 回答反馈与质量分析前端契约类型（对齐后端 `modules/agent-feedback`）。
 *
 * 字段名与后端 DTO 逐字一致；类型刻意放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新增欠账。
 */

/** 评价取值（与后端 `FEEDBACK_RATINGS` / 迁移 CHECK 同口径）。 */
export const FEEDBACK_RATINGS = ['up', 'down'] as const;
export type FeedbackRating = (typeof FEEDBACK_RATINGS)[number];

/** 差评原因机器码（与后端 `FEEDBACK_REASON_TAGS` 同序）。 */
export const FEEDBACK_REASON_TAGS = [
  'irrelevant',
  'incorrect',
  'slow',
  'verbose',
  'format',
  'security',
  'stability',
  'cost',
  'other',
] as const;
export type FeedbackReasonTag = (typeof FEEDBACK_REASON_TAGS)[number];

/** 单条反馈（对齐 `AgentFeedbackViewDto`）。 */
export interface AgentFeedbackView {
  id: string;
  sessionId: string | null;
  messageRef: string | null;
  rating: FeedbackRating;
  reasonTags: FeedbackReasonTag[];
  comment: string | null;
  userId: string;
  employeeId: string | null;
  model: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 我的反馈列表信封（对齐 `AgentFeedbackListDto`）。 */
export interface AgentFeedbackListResponse {
  items: AgentFeedbackView[];
}

/** 按天趋势点（对齐 `AgentFeedbackDayPointDto`）。 */
export interface AgentFeedbackDayPoint {
  date: string;
  total: number;
  up: number;
  down: number;
  positiveRate: number;
}

/** 按员工聚合行（对齐 `AgentFeedbackEmployeeStatDto`）。 */
export interface AgentFeedbackEmployeeStat {
  employeeId: string | null;
  total: number;
  up: number;
  down: number;
  positiveRate: number;
}

/** 按模型聚合行（对齐 `AgentFeedbackModelStatDto`）。 */
export interface AgentFeedbackModelStat {
  model: string | null;
  total: number;
  up: number;
  down: number;
  positiveRate: number;
}

/** 差评原因分布行（对齐 `AgentFeedbackReasonStatDto`）。 */
export interface AgentFeedbackReasonStat {
  reason: string;
  count: number;
}

/** 质量统计结果（对齐 `AgentFeedbackStatsDto`）。 */
export interface AgentFeedbackStats {
  from: string;
  to: string;
  total: number;
  up: number;
  down: number;
  positiveRate: number;
  dailyTrend: AgentFeedbackDayPoint[];
  byEmployee: AgentFeedbackEmployeeStat[];
  byModel: AgentFeedbackModelStat[];
  byReason: AgentFeedbackReasonStat[];
}

/** 管理面最近反馈行（对齐 `AgentFeedbackRecentItemDto`）。 */
export interface AgentFeedbackRecentItem {
  id: string;
  sessionId: string | null;
  messageRef: string | null;
  rating: FeedbackRating;
  reasonTags: FeedbackReasonTag[];
  comment: string | null;
  commentTruncated: boolean;
  userId: string;
  employeeId: string | null;
  model: string | null;
  createdAt: string;
}

/** 最近反馈信封（对齐 `AgentFeedbackRecentListDto`）。 */
export interface AgentFeedbackRecentListResponse {
  items: AgentFeedbackRecentItem[];
}

/** 提交 / 更新请求体（对齐 `SubmitAgentFeedbackDto`）。 */
export interface SubmitAgentFeedbackPayload {
  rating: FeedbackRating;
  reasonTags?: FeedbackReasonTag[];
  comment?: string;
  sessionId?: string;
  messageRef?: string;
  employeeId?: string;
  model?: string;
}

/** 我的反馈查询参数。 */
export interface MyAgentFeedbackQuery {
  sessionId?: string;
}

/** 质量统计查询参数。 */
export interface AgentFeedbackStatsQuery {
  from?: string;
  to?: string;
  employeeId?: string;
  model?: string;
}

/** 最近反馈查询参数。 */
export interface AgentFeedbackRecentQuery {
  limit?: number;
  rating?: FeedbackRating;
}

/** 差评原因机器码 → i18n 键（页面与反馈按钮共用一份映射，避免两处各写一遍）。 */
export const FEEDBACK_REASON_LABEL_KEYS: Record<FeedbackReasonTag, string> = {
  irrelevant: 'agentQuality.reason.irrelevant',
  incorrect: 'agentQuality.reason.incorrect',
  slow: 'agentQuality.reason.slow',
  verbose: 'agentQuality.reason.verbose',
  format: 'agentQuality.reason.format',
  security: 'agentQuality.reason.security',
  stability: 'agentQuality.reason.stability',
  cost: 'agentQuality.reason.cost',
  other: 'agentQuality.reason.other',
};

/** 评价 → i18n 键。 */
export const FEEDBACK_RATING_LABEL_KEYS: Record<FeedbackRating, string> = {
  up: 'agentQuality.rating.up',
  down: 'agentQuality.rating.down',
};

/** 提交面板回填所需的一整份选择（受控组件 `onRate` 的载荷形状）。 */
export interface FeedbackSelection {
  rating: FeedbackRating;
  reasonTags: FeedbackReasonTag[];
  comment: string;
}
