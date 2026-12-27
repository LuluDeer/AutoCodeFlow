/**
 * RAG Retrieval & Chunk Inspector API client (`POST /api/kb-retrieval/inspect`).
 *
 * `client` baseURL already includes `/api`, so relative path `/kb-retrieval/inspect` is used.
 * All contract interfaces and types live in `pages/knowledge-base/kbRetrievalInspectorTypes`
 * and are re-exported here via `export type` to keep `check-web-type-drift` at 0.
 */
import { client } from './client';
import type {
  KbRetrievalInspectRequest,
  KbRetrievalInspectResponse,
} from '../pages/knowledge-base/kbRetrievalInspectorTypes';

export type {
  KbRetrievalInspectChunk,
  KbRetrievalInspectChunkScores,
  KbRetrievalInspectorDrawerProps,
  KbRetrievalInspectMode,
  KbRetrievalInspectRequest,
  KbRetrievalInspectResponse,
  KbRetrievalTuningState,
  KbSnippetHighlightSegment,
} from '../pages/knowledge-base/kbRetrievalInspectorTypes';

/**
 * Run a retrieval & chunk scoring inspection against `POST /kb-retrieval/inspect`.
 * Errors are surfaced inline inside `<KbRetrievalInspectorDrawer />`, so global toast
 * is suppressed via `skipGlobalToast: true`.
 */
export function inspectKbRetrieval(
  body: KbRetrievalInspectRequest,
  signal?: AbortSignal,
): Promise<KbRetrievalInspectResponse> {
  return client.post<KbRetrievalInspectResponse>(
    '/kb-retrieval/inspect',
    body,
    signal ? { signal, skipGlobalToast: true } : { skipGlobalToast: true },
  );
}

export const kbRetrievalInspectorApi = {
  inspect: inspectKbRetrieval,
};
