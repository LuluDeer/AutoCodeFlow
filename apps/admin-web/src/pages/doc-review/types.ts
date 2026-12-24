/**
 * W6-8 知识库文档复审前端契约类型（对齐后端 `modules/doc-review`）。
 *
 * 字段名与后端 DTO 逐字一致；类型刻意放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新增欠账。
 */

/** 复审状态（与后端 CHECK 约束 / DTO 白名单同口径）。 */
export type DocReviewStatus = 'pending' | 'reviewed' | 'snoozed';

/** 全量状态值域（筛选下拉用）。 */
export const DOC_REVIEW_STATUSES: readonly DocReviewStatus[] = [
  'pending',
  'reviewed',
  'snoozed',
];

/** 复审记录视图（对齐 `KbDocReviewViewDto`）。 */
export interface DocReviewView {
  id: string;
  docId: string;
  docTitle: string | null;
  ownerUserId: string;
  dueAt: string;
  status: DocReviewStatus;
  lastReviewedAt: string | null;
  lastNotifiedAt: string | null;
  notes: string | null;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 分页列表信封（对齐 `KbDocReviewListDto`；同时带 items / list 双键）。 */
export interface DocReviewListResponse {
  items: DocReviewView[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 管理面统计（对齐 `KbDocReviewStatsDto`）。 */
export interface DocReviewStats {
  total: number;
  due: number;
  overdue: number;
  reviewed: number;
}

/** ensure 批量补建结果（对齐 `KbDocReviewEnsureResultDto`）。 */
export interface DocReviewEnsureResult {
  created: number;
  skipped: number;
}

/** GET /kb-doc-reviews 查询参数。 */
export interface ListDocReviewsQuery {
  status?: DocReviewStatus;
  mine?: boolean;
  overdue?: boolean;
  /** 仅管理员生效；非管理员恒按当前用户收口。 */
  ownerUserId?: string;
  page?: number;
  pageSize?: number;
}

/** PATCH /kb-doc-reviews/:id 请求体（字段全部可选）。 */
export interface UpdateDocReviewPayload {
  dueAt?: string;
  ownerUserId?: string;
  notes?: string;
}
