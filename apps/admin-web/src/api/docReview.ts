/**
 * W6-8 知识库文档复审 API 客户端（后端前缀 `/api/kb-doc-reviews`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/doc-review/types`——`src/api` 下的手写类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from './client';
import type {
  DocReviewEnsureResult,
  DocReviewListResponse,
  DocReviewStats,
  DocReviewView,
  ListDocReviewsQuery,
  UpdateDocReviewPayload,
} from '../pages/doc-review/types';

/** 分页列出复审记录（非管理员只看自己负责的）。 */
export function listDocReviews(
  params: ListDocReviewsQuery = {},
  signal?: AbortSignal,
): Promise<DocReviewListResponse> {
  return client.get<DocReviewListResponse>('/kb-doc-reviews', { params, signal });
}

/** 管理面统计：待复审 / 逾期 / 已复审计数。 */
export function getDocReviewStats(signal?: AbortSignal): Promise<DocReviewStats> {
  return client.get<DocReviewStats>('/kb-doc-reviews/stats', { signal });
}

/** 管理员为缺失复审记录的文档批量补建（重复调用幂等）。 */
export function ensureDocReviews(docIds?: string[]): Promise<DocReviewEnsureResult> {
  return client.post<DocReviewEnsureResult>(
    '/kb-doc-reviews/ensure',
    docIds && docIds.length > 0 ? { docIds } : {},
  );
}

/** 调整到期时间 / 负责人 / 备注（负责人或管理员）。 */
export function updateDocReview(
  id: string,
  body: UpdateDocReviewPayload,
): Promise<DocReviewView> {
  return client.patch<DocReviewView>(`/kb-doc-reviews/${encodeURIComponent(id)}`, body);
}

/** 标记已复审：advance=true（默认）推进 now+90d 并回到 pending。 */
export function reviewDocReview(id: string, advance = true): Promise<DocReviewView> {
  return client.post<DocReviewView>(
    `/kb-doc-reviews/${encodeURIComponent(id)}/review`,
    undefined,
    { params: { advance } },
  );
}

/** 延后 1~90 天：status=snoozed 且 dueAt += days。 */
export function snoozeDocReview(id: string, days: number): Promise<DocReviewView> {
  return client.post<DocReviewView>(
    `/kb-doc-reviews/${encodeURIComponent(id)}/snooze`,
    { days },
  );
}
