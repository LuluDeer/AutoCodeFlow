/**
 * W16-8 知识库检索问答 API 客户端（后端前缀 `/api/kb-retrieval`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/kb-retrieval/types`，避免 `check-web-type-drift` 新增欠账。
 */
import { client } from './client';
import type {
  KbDocSourceContent,
  KbRetrievalAnswerResult,
  KbRetrievalQueryPayload,
  KbRetrievalQueryResult,
  RebuildChunksResult,
} from '../pages/kb-retrieval/types';

/** 检索：返回按评分排序的带编号引用卡片。 */
export function queryKbRetrieval(
  body: KbRetrievalQueryPayload,
  signal?: AbortSignal,
): Promise<KbRetrievalQueryResult> {
  return client.post<KbRetrievalQueryResult>(
    '/kb-retrieval/query',
    body,
    signal ? { signal } : undefined,
  );
}

/** 问答：返回仅拼接命中片段的回答、`citations` 与 `grounded`。 */
export function answerKbRetrieval(
  body: KbRetrievalQueryPayload,
  signal?: AbortSignal,
): Promise<KbRetrievalAnswerResult> {
  return client.post<KbRetrievalAnswerResult>(
    '/kb-retrieval/answer',
    body,
    signal ? { signal } : undefined,
  );
}

/** 重建指定文档的段落分块（文档 owner 或 ADMIN）。 */
export function rebuildKbDocChunks(docId: string): Promise<RebuildChunksResult> {
  return client.post<RebuildChunksResult>(
    `/kb-retrieval/docs/${encodeURIComponent(docId)}/chunks`,
  );
}

/** 读取可见文档正文（复用既有 `/kb-docs/:id` 读面，用于原文锚点高亮）。 */
export function fetchKbDocSource(
  docId: string,
  signal?: AbortSignal,
): Promise<KbDocSourceContent> {
  return client.get<KbDocSourceContent>(
    `/kb-docs/${encodeURIComponent(docId)}`,
    signal ? { signal } : undefined,
  );
}
