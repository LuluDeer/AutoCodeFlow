/**
 * W7-7 知识库文档评论与批注 API 客户端（后端前缀 `/api/kb-comments`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/kb-comments/types`——`src/api` 下的手写类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from './client';
import type {
  CreateKbCommentPayload,
  KbAnnotationSummary,
  KbComment,
  KbCommentAnnotationValidateResult,
  KbCommentListResponse,
  KbCommentSummary,
  ListKbCommentsQuery,
  UpdateKbCommentPayload,
  ValidateKbCommentAnnotationPayload,
} from '../pages/kb-comments/types';

/** 分页列出评论（按创建时间倒序；docId 给出时后端校验文档存在）。 */
export function listKbComments(
  params: ListKbCommentsQuery = {},
  signal?: AbortSignal,
): Promise<KbCommentListResponse> {
  return client.get<KbCommentListResponse>('/kb-comments', { params, signal });
}

/** 文档评论统计（total / open / resolved / participants）。 */
export function getKbCommentSummary(
  docId: string,
  signal?: AbortSignal,
): Promise<KbCommentSummary> {
  return client.get<KbCommentSummary>('/kb-comments/summary', {
    params: { docId },
    signal,
  });
}

/** 读取评论详情。 */
export function getKbComment(id: string, signal?: AbortSignal): Promise<KbComment> {
  return client.get<KbComment>(`/kb-comments/${encodeURIComponent(id)}`, { signal });
}

/** 新建评论或一层回复（父评论跨文档 / 不存在 / 深度超限由后端返回稳定错误码）。 */
export function createKbComment(body: CreateKbCommentPayload): Promise<KbComment> {
  return client.post<KbComment>('/kb-comments', body);
}

/** 编辑评论正文 / 锚点（仅作者或管理员；已解决评论 409）。 */
export function updateKbComment(
  id: string,
  body: UpdateKbCommentPayload,
): Promise<KbComment> {
  return client.patch<KbComment>(`/kb-comments/${encodeURIComponent(id)}`, body);
}

/** 删除评论及其直接回复（仅作者或管理员）。 */
export function deleteKbComment(id: string): Promise<void> {
  return client.delete<void>(`/kb-comments/${encodeURIComponent(id)}`);
}

/** 解决评论（open → resolved；仅作者或管理员）。 */
export function resolveKbComment(id: string): Promise<KbComment> {
  return client.post<KbComment>(`/kb-comments/${encodeURIComponent(id)}/resolve`);
}

/** 重开评论（resolved → open；仅作者或管理员）。 */
export function reopenKbComment(id: string): Promise<KbComment> {
  return client.post<KbComment>(`/kb-comments/${encodeURIComponent(id)}/reopen`);
}

/** 文档批注健康度统计（total / open / resolved / staleAnchors / needsAttention）。 */
export function getKbCommentAnnotationSummary(
  docId: string,
  signal?: AbortSignal,
): Promise<KbAnnotationSummary> {
  return client.get<KbAnnotationSummary>('/kb-comment-annotations/summary', {
    params: { docId },
    signal,
  });
}

/** 依据当前文档正文复核某条评论的锚点有效性。 */
export function validateKbCommentAnnotation(
  commentId: string,
  body: ValidateKbCommentAnnotationPayload,
): Promise<KbCommentAnnotationValidateResult> {
  return client.post<KbCommentAnnotationValidateResult>(
    `/kb-comment-annotations/${encodeURIComponent(commentId)}/validate`,
    body,
  );
}
