/**
 * RAG Retrieval & Chunk Inspector frontend contract types (`POST /api/kb-retrieval/inspect`).
 *
 * Types are defined in this page module (and re-exported via `export type` from
 * `src/api/kbRetrievalInspector.ts`) to keep `check-web-type-drift` at 0.
 */

export type KbRetrievalInspectMode = 'hybrid' | 'lexical_fallback';

/** Request payload for `POST /kb-retrieval/inspect`. */
export interface KbRetrievalInspectRequest {
  query: string;
  projectId?: string;
  kbDocIds?: string[];
  /** Number of top-ranked chunks to return (1..30). */
  topK?: number;
  /** Minimum final score threshold (0..1). */
  minScore?: number;
  /** Vector similarity weight (0..1). */
  vectorWeight?: number;
  /** Lexical matching weight (0..1). */
  lexicalWeight?: number;
  /** Whether to apply freshness decay to documents unreviewed for >30 days. */
  includeUnreviewedPenalty?: boolean;
}

/** Per-chunk score decomposition returned by the retrieval inspector. */
export interface KbRetrievalInspectChunkScores {
  finalScore: number;
  vectorScore: number | null;
  lexicalScore: number;
  freshnessMultiplier: number;
  sensitivityMultiplier: number;
}

/** Single ranked chunk returned by `POST /kb-retrieval/inspect`. */
export interface KbRetrievalInspectChunk {
  chunkId: string;
  docId: string;
  docTitle: string;
  chunkIndex: number;
  sensitivity: string;
  isMasked: boolean;
  snippet: string;
  matchedTerms: string[];
  scores: KbRetrievalInspectChunkScores;
  charCount: number;
  reviewedAt: string | null;
}

/** Full response envelope from `POST /kb-retrieval/inspect`. */
export interface KbRetrievalInspectResponse {
  query: string;
  normalizedTerms: string[];
  elapsedMs: number;
  mode: KbRetrievalInspectMode;
  candidateCount: number;
  returnedCount: number;
  chunks: KbRetrievalInspectChunk[];
}

/** Mutable tuning parameters managed by the inspector drawer. */
export interface KbRetrievalTuningState {
  topK: number;
  minScore: number;
  vectorWeight: number;
  lexicalWeight: number;
  includeUnreviewedPenalty: boolean;
}

/** Safe highlighted text segment for snippet rendering (zero innerHTML). */
export interface KbSnippetHighlightSegment {
  text: string;
  matched: boolean;
}

/** Props for `<KbRetrievalInspectorDrawer />`. */
export interface KbRetrievalInspectorDrawerProps {
  open: boolean;
  onClose: () => void;
  /** Optional project scope passed to `POST /kb-retrieval/inspect`. */
  projectId?: string;
  /** Optional KB document IDs to narrow retrieval inspection scope. */
  kbDocIds?: string[];
  /** Optional prefilled query text when opening the drawer. */
  initialQuery?: string;
  /** Invoked when the user clicks to open a chunk's source document. */
  onOpenDoc?: (docId: string) => void;
}

export const KB_RETRIEVAL_INSPECT_DEFAULTS: Readonly<KbRetrievalTuningState> = {
  topK: 8,
  minScore: 0.1,
  vectorWeight: 0.65,
  lexicalWeight: 0.35,
  includeUnreviewedPenalty: true,
};

export const KB_RETRIEVAL_INSPECT_LIMITS = {
  topKMin: 1,
  topKMax: 30,
  minScoreMin: 0,
  minScoreMax: 1,
  minScoreStep: 0.05,
  weightStep: 0.05,
} as const;

const MAX_HIGHLIGHT_TERMS = 50;

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Split a chunk snippet into safe React segments marking matched terms.
 * Never outputs HTML strings; callers render plain text inside `<span>` nodes.
 */
export function highlightSnippetTerms(
  snippet: string,
  matchedTerms: readonly string[],
): KbSnippetHighlightSegment[] {
  if (!snippet) return [];
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const raw of matchedTerms) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(trimmed);
    if (normalized.length >= MAX_HIGHLIGHT_TERMS) break;
  }
  if (normalized.length === 0) {
    return [{ text: snippet, matched: false }];
  }

  // Sort longer terms first so multi-char matches beat shorter prefixes.
  normalized.sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(${normalized.map(escapeRegExp).join('|')})`, 'gi');

  const segments: KbSnippetHighlightSegment[] = [];
  let cursor = 0;
  for (const match of snippet.matchAll(pattern)) {
    const idx = match.index ?? -1;
    if (idx < 0 || match[0].length === 0) continue;
    if (idx > cursor) {
      segments.push({ text: snippet.slice(cursor, idx), matched: false });
    }
    segments.push({ text: match[0], matched: true });
    cursor = idx + match[0].length;
  }
  if (cursor < snippet.length) {
    segments.push({ text: snippet.slice(cursor), matched: false });
  }
  return segments.length > 0 ? segments : [{ text: snippet, matched: false }];
}
