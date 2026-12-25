/**
 * W16-8 知识库检索问答前端契约类型（对齐后端 `modules/kb-retrieval`）。
 *
 * 类型放在页面目录而非 `src/api`：`check-web-type-drift` 棘轮把
 * `src/api` 下的手写类型视为新欠账（与 `pages/access-reviews/types.ts` 同先例）。
 */

export interface KbRetrievalQueryPayload {
  query: string;
  docIds?: string[];
  limit?: number;
}

export interface KbRetrievalCitation {
  citationNo: number;
  docId: string;
  title: string;
  chunkId: string;
  ordinal: number;
  snippet: string;
  startOffset: number;
  endOffset: number;
  score: number;
}

export interface KbRetrievalQueryResult {
  citations: KbRetrievalCitation[];
}

export interface KbRetrievalAnswerResult {
  answer: string;
  citations: KbRetrievalCitation[];
  grounded: boolean;
}

export interface KbChunkAnchor {
  ordinal: number;
  startOffset: number;
  endOffset: number;
}

export interface RebuildChunksResult {
  docId: string;
  chunkCount: number;
  chunks: KbChunkAnchor[];
}

/** 来自既有 `GET /kb-docs/:id` 的最小正文切片契约。 */
export interface KbDocSourceContent {
  id: string;
  title: string;
  content: string;
}

/** 引用卡片 DOM 锚点 id（供答案内联 [n] 点击跳转）。 */
export function citationAnchorId(citationNo: number): string {
  return `kb-retrieval-citation-${citationNo}`;
}
