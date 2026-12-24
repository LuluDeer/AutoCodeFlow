/**
 * W7-7 知识库文档评论与批注前端契约类型（对齐后端 `modules/kb-comments`）。
 *
 * 字段名与后端实体 / DTO 逐字一致；类型刻意放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新增欠账。
 */

/** 评论状态（与后端 CHECK 约束 / DTO 白名单同口径）。 */
export type KbCommentStatus = 'open' | 'resolved';

/** 全量状态值域（筛选下拉用）。 */
export const KB_COMMENT_STATUSES: readonly KbCommentStatus[] = ['open', 'resolved'];

/** 评论视图（对齐 `KbCommentViewDto`）。 */
export interface KbComment {
  id: string;
  docId: string;
  parentId: string | null;
  authorUserId: string;
  content: string;
  anchor: string | null;
  mentionUserIds: string[];
  status: KbCommentStatus;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 列表项视图（对齐 `KbCommentListItemDto`）：在评论上附加直接回复数。 */
export interface KbCommentListItem extends KbComment {
  replyCount: number;
}

/** 分页列表信封（对齐 `KbCommentListDto`）。 */
export interface KbCommentListResponse {
  items: KbCommentListItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 文档评论统计（对齐 `KbCommentSummaryDto`）。 */
export interface KbCommentSummary {
  total: number;
  open: number;
  resolved: number;
  participants: number;
}

/** `GET /kb-comments` 查询参数。 */
export interface ListKbCommentsQuery {
  docId?: string;
  status?: KbCommentStatus;
  mine?: boolean;
  page?: number;
  pageSize?: number;
}

/** `POST /kb-comments` 请求体（对齐 `CreateKbCommentDto`）。 */
export interface CreateKbCommentPayload {
  docId: string;
  content: string;
  anchor?: string | null;
  parentId?: string | null;
  mentionUserIds?: string[];
}

/** `PATCH /kb-comments/:id` 请求体（对齐 `UpdateKbCommentDto`）。 */
export interface UpdateKbCommentPayload {
  content?: string;
  anchor?: string | null;
}

/** 批注健康度统计（对齐 `KbCommentAnnotationSummaryDto`）。 */
export interface KbAnnotationSummary {
  total: number;
  open: number;
  resolved: number;
  staleAnchors: number;
  needsAttention: number;
}

/** 批注列表排序方式（未解决优先 / 时间倒序）。 */
export type KbCommentSortMode = 'unresolvedFirst' | 'newestFirst';

/** 批注有效性复核响应（对齐 `KbCommentAnnotationValidateDto`）。 */
export interface KbCommentAnnotationValidateResult {
  commentId: string;
  valid: boolean;
  anchor: string;
  anchorHash: string;
}

/** `POST /kb-comment-annotations/:commentId/validate` 请求体。 */
export interface ValidateKbCommentAnnotationPayload {
  docContent?: string;
}
