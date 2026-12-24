/**
 * W7-6 员工建议与问题反馈箱前端契约类型（对齐后端 `modules/user-feedback`）。
 *
 * 字段名与后端实体 / DTO 逐字一致；类型放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新欠账。
 */

/** 反馈类别（与后端 CHECK 约束 / DTO 白名单同口径）。 */
export const USER_FEEDBACK_CATEGORIES = [
  'bug',
  'feature',
  'improvement',
  'question',
  'other',
] as const;
export type UserFeedbackCategory = (typeof USER_FEEDBACK_CATEGORIES)[number];

/** 反馈状态（与后端 CHECK 约束 / DTO 白名单同口径）。 */
export const USER_FEEDBACK_STATUSES = [
  'open',
  'triaged',
  'planned',
  'in_progress',
  'resolved',
  'closed',
] as const;
export type UserFeedbackStatus = (typeof USER_FEEDBACK_STATUSES)[number];

/** 反馈优先级（与后端 CHECK 约束 / DTO 白名单同口径）。 */
export const USER_FEEDBACK_PRIORITIES = [
  'low',
  'normal',
  'high',
  'urgent',
] as const;
export type UserFeedbackPriority = (typeof USER_FEEDBACK_PRIORITIES)[number];

/** 管理员分诊目标状态（open 仅作初始状态，不在目标白名单内）。 */
export const USER_FEEDBACK_TRIAGE_STATUSES = [
  'triaged',
  'planned',
  'in_progress',
  'resolved',
  'closed',
] as const;
export type UserFeedbackTriageStatus =
  (typeof USER_FEEDBACK_TRIAGE_STATUSES)[number];

/** 反馈视图（对齐 `UserFeedbackViewDto`）。 */
export interface UserFeedback {
  id: string;
  title: string;
  content: string;
  category: UserFeedbackCategory;
  status: UserFeedbackStatus;
  priority: UserFeedbackPriority;
  anonymous: boolean;
  createdByUserId: string | null;
  contact: string | null;
  voteCount: number;
  adminNote: string | null;
  triagedByUserId: string | null;
  triagedAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  voted: boolean;
  canEdit: boolean;
}

/** 分页列表信封（对齐 `UserFeedbackListDto`）。 */
export interface UserFeedbackListResponse {
  items: UserFeedback[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 投票 toggle 结果（对齐 `UserFeedbackVoteResultDto`）。 */
export interface UserFeedbackVoteResult {
  voted: boolean;
  voteCount: number;
}

/** 看板统计（对齐 `UserFeedbackStatsDto`）。 */
export interface UserFeedbackStats {
  total: number;
  byStatus: Record<UserFeedbackStatus, number>;
  byCategory: Record<UserFeedbackCategory, number>;
}

/** 新建请求体（对齐 `CreateUserFeedbackDto`）。 */
export interface CreateUserFeedbackPayload {
  title: string;
  content: string;
  category?: UserFeedbackCategory;
  anonymous?: boolean;
  contact?: string | null;
}

/** 更新请求体（对齐 `UpdateUserFeedbackDto`；字段缺省 = 保留旧值）。 */
export interface UpdateUserFeedbackPayload {
  title?: string;
  content?: string;
  category?: UserFeedbackCategory;
  contact?: string | null;
}

/** 列表查询参数。 */
export interface ListUserFeedbackQuery {
  page?: number;
  pageSize?: number;
  status?: UserFeedbackStatus;
  category?: UserFeedbackCategory;
  mine?: boolean;
  sort?: 'recent' | 'votes';
}

/** 管理员分诊请求体（对齐 `TriageUserFeedbackDto`）。 */
export interface TriageUserFeedbackPayload {
  status: UserFeedbackTriageStatus;
  priority?: UserFeedbackPriority;
  adminNote?: string | null;
}
