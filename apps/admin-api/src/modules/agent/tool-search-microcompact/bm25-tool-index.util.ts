/**
 * Zero-dependency Okapi BM25 deferred MCP tool search index.
 *
 * Indexes tool metadata (tool name with 2x weight, server name, description,
 * and recursively extracted JSON Schema property names & descriptions up to
 * bounded depth 5) into unigrams + bigrams covering camelCase, snake_case,
 * hyphenated identifiers, and CJK bigrams.
 *
 * Supports Okapi BM25 ranking (`k1 = 1.2`, `b = 0.75`), exact-name boost, and
 * bounded Levenshtein typo suggestion (`nearestSuggestion`).
 */

export const BM25_DEFAULT_K1 = 1.2;
export const BM25_DEFAULT_B = 0.75;
export const BM25_NAME_WEIGHT = 2;
export const BM25_SCHEMA_MAX_DEPTH = 5;
export const BM25_DEFAULT_LIMIT = 8;
export const BM25_MIN_LIMIT = 1;
export const BM25_MAX_LIMIT = 30;

const BM25_EXACT_NAME_BOOST = 10.0;
const BM25_COMPACT_NAME_BOOST = 5.0;

const MAX_TOKENIZE_INPUT_CHARS = 16_384;
const MAX_SCHEMA_TEXT_PARTS = 256;
const MAX_COMPACT_IDENTIFIER_LEN = 64;

const LEVENSHTEIN_MAX_CANDIDATE_LEN = 128;
const LEVENSHTEIN_MAX_ALLOWED_DISTANCE = 4;
const LEVENSHTEIN_MAX_DISTANCE_RATIO = 0.4;

const TOKEN_SEGMENT_RE =
  /[a-zA-Z0-9]+|[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;
const LATIN_SEGMENT_RE = /^[a-zA-Z0-9]+$/;
const SENTENCE_BREAK_RE = /[,;\n\r!?()[\]{}]/;

/** Input descriptor for a single indexable MCP or deferred tool. */
export interface IndexableToolInput {
  name: string;
  serverId: string;
  serverName?: string | null;
  description?: string | null;
  inputSchema?: Record<string, unknown> | null;
  readOnlyHint?: boolean;
}

/** Optional tuning parameters for a BM25 search query. */
export interface Bm25SearchOptions {
  limit?: number;
  k1?: number;
  b?: number;
}

/** Single ranked tool match returned by the BM25 search index. */
export interface Bm25ToolMatch {
  name: string;
  serverId: string;
  score: number;
  matchedTokens: string[];
  description: string | null;
  inputSchema: Record<string, unknown>;
}

/** Full result payload of a BM25 tool search. */
export interface Bm25SearchResult {
  query: string;
  totalIndexed: number;
  matches: Bm25ToolMatch[];
  nearestSuggestion: string | null;
}

/** Tokenization output split into unigrams, bigrams, and combined token stream. */
export interface TokenizedBm25Text {
  unigrams: string[];
  bigrams: string[];
  tokens: string[];
}

interface IndexedToolDocument {
  readonly name: string;
  readonly serverId: string;
  readonly serverName: string | null;
  readonly description: string | null;
  readonly inputSchema: Record<string, unknown>;
  readonly normalizedName: string;
  readonly compactName: string;
  readonly tf: ReadonlyMap<string, number>;
  readonly docLength: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeCompactIdentifier(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(
      /[^a-z0-9\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g,
      "",
    );
}

function clampSearchLimit(limit: number | undefined): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    return BM25_DEFAULT_LIMIT;
  }
  return Math.min(BM25_MAX_LIMIT, Math.max(BM25_MIN_LIMIT, Math.trunc(limit)));
}

/**
 * Splits camelCase, PascalCase, acronyms, snake_case, hyphenated identifiers,
 * and CJK sequences into unigrams and bigrams.
 */
export function tokenizeBm25Text(rawText: string): TokenizedBm25Text {
  if (typeof rawText !== "string" || rawText.length === 0) {
    return { unigrams: [], bigrams: [], tokens: [] };
  }

  const bounded =
    rawText.length > MAX_TOKENIZE_INPUT_CHARS
      ? rawText.slice(0, MAX_TOKENIZE_INPUT_CHARS)
      : rawText;

  // Insert spaces on camelCase and acronym boundaries before segment scanning.
  const splitText = bounded
    .normalize("NFKC")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");

  const unigrams: string[] = [];
  const bigrams: string[] = [];

  let prevLatinToken: string | null = null;
  let prevEndIndex = -1;

  TOKEN_SEGMENT_RE.lastIndex = 0;
  let match: RegExpExecArray | null = TOKEN_SEGMENT_RE.exec(splitText);

  while (match !== null) {
    const segment = match[0];
    const startIndex = match.index;
    const endIndex = startIndex + segment.length;

    if (LATIN_SEGMENT_RE.test(segment)) {
      const lower = segment.toLowerCase();
      unigrams.push(lower);

      if (prevLatinToken !== null && prevEndIndex >= 0) {
        const between = splitText.slice(prevEndIndex, startIndex);
        if (!SENTENCE_BREAK_RE.test(between)) {
          bigrams.push(`${prevLatinToken} ${lower}`);
        }
      }

      prevLatinToken = lower;
      prevEndIndex = endIndex;
    } else {
      // CJK / Kana / Hangul run: emit overlapping 2-character bigrams (or single char if len === 1).
      prevLatinToken = null;
      prevEndIndex = -1;

      const chars = Array.from(segment);
      if (chars.length === 1) {
        unigrams.push(chars[0]);
      } else {
        for (let i = 0; i < chars.length - 1; i += 1) {
          bigrams.push(chars[i] + chars[i + 1]);
        }
      }
    }

    match = TOKEN_SEGMENT_RE.exec(splitText);
  }

  const tokens = [...unigrams, ...bigrams];
  return { unigrams, bigrams, tokens };
}

/**
 * Recursively extracts property names, titles, and descriptions from a JSON Schema
 * object up to a strictly bounded recursion depth (default 5).
 */
export function extractJsonSchemaTextParts(
  schema: Record<string, unknown> | null | undefined,
  maxDepth: number = BM25_SCHEMA_MAX_DEPTH,
): string[] {
  if (!isPlainObject(schema)) return [];
  const boundedDepth = Math.max(0, Math.trunc(maxDepth));
  const parts: string[] = [];
  const ancestors = new Set<object>();

  const pushText = (value: unknown): void => {
    if (parts.length >= MAX_SCHEMA_TEXT_PARTS) return;
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      parts.push(trimmed);
    }
  };

  const visit = (node: unknown, depth: number): void => {
    if (depth > boundedDepth || parts.length >= MAX_SCHEMA_TEXT_PARTS) return;
    if (!isPlainObject(node) || ancestors.has(node)) return;

    ancestors.add(node);
    try {
      pushText(node.title);
      pushText(node.description);

      const nextDepth = depth + 1;
      if (nextDepth > boundedDepth) return;

      if (isPlainObject(node.properties)) {
        for (const [propName, propSchema] of Object.entries(node.properties)) {
          if (parts.length >= MAX_SCHEMA_TEXT_PARTS) break;
          pushText(propName);
          visit(propSchema, nextDepth);
        }
      }

      if (isPlainObject(node.patternProperties)) {
        for (const propSchema of Object.values(node.patternProperties)) {
          if (parts.length >= MAX_SCHEMA_TEXT_PARTS) break;
          visit(propSchema, nextDepth);
        }
      }

      if (node.items !== undefined) {
        if (Array.isArray(node.items)) {
          for (const itemSchema of node.items) {
            if (parts.length >= MAX_SCHEMA_TEXT_PARTS) break;
            visit(itemSchema, nextDepth);
          }
        } else {
          visit(node.items, nextDepth);
        }
      }

      if (isPlainObject(node.additionalProperties)) {
        visit(node.additionalProperties, nextDepth);
      }

      for (const combinatorKey of ["anyOf", "oneOf", "allOf"] as const) {
        const branches = node[combinatorKey];
        if (!Array.isArray(branches)) continue;
        for (const branch of branches) {
          if (parts.length >= MAX_SCHEMA_TEXT_PARTS) break;
          visit(branch, nextDepth);
        }
      }

      for (const defsKey of ["$defs", "definitions"] as const) {
        const defs = node[defsKey];
        if (!isPlainObject(defs)) continue;
        for (const [defName, defSchema] of Object.entries(defs)) {
          if (parts.length >= MAX_SCHEMA_TEXT_PARTS) break;
          pushText(defName);
          visit(defSchema, nextDepth);
        }
      }
    } finally {
      ancestors.delete(node);
    }
  };

  visit(schema, 0);
  return parts;
}

/**
 * Computes bounded Levenshtein edit distance using O(min(m, n)) memory with
 * early pruning once the minimum cost of the active DP row exceeds `maxDistance`.
 * Returns `null` when distance exceeds `maxDistance` or inputs exceed length guard.
 */
export function boundedLevenshtein(
  a: string,
  b: string,
  maxDistance: number,
): number | null {
  if (maxDistance < 0) return null;
  if (a === b) return 0;
  if (
    a.length > LEVENSHTEIN_MAX_CANDIDATE_LEN ||
    b.length > LEVENSHTEIN_MAX_CANDIDATE_LEN
  ) {
    return null;
  }

  let s1 = a;
  let s2 = b;
  if (s1.length > s2.length) {
    s1 = b;
    s2 = a;
  }

  const len1 = s1.length;
  const len2 = s2.length;
  if (len2 - len1 > maxDistance) return null;
  if (len1 === 0) return len2 <= maxDistance ? len2 : null;

  let prevRow = new Int32Array(len1 + 1);
  let currRow = new Int32Array(len1 + 1);
  for (let i = 0; i <= len1; i += 1) {
    prevRow[i] = i;
  }

  for (let j = 1; j <= len2; j += 1) {
    currRow[0] = j;
    let rowMin = currRow[0];
    const ch2 = s2.charCodeAt(j - 1);

    for (let i = 1; i <= len1; i += 1) {
      const cost = s1.charCodeAt(i - 1) === ch2 ? 0 : 1;
      const deletion = prevRow[i] + 1;
      const insertion = currRow[i - 1] + 1;
      const substitution = prevRow[i - 1] + cost;
      let cell = deletion < insertion ? deletion : insertion;
      if (substitution < cell) cell = substitution;
      currRow[i] = cell;
      if (cell < rowMin) rowMin = cell;
    }

    if (rowMin > maxDistance) return null;
    const swap = prevRow;
    prevRow = currRow;
    currRow = swap;
  }

  const distance = prevRow[len1];
  return distance <= maxDistance ? distance : null;
}

/**
 * Finds the nearest candidate tool name within a bounded Levenshtein typo threshold.
 * Returns `null` if an exact case-insensitive match exists or no candidate is close enough.
 */
export function findNearestToolName(
  query: string,
  toolNames: readonly string[],
): string | null {
  const normalizedQuery = query.trim().toLowerCase();
  if (
    normalizedQuery.length < 2 ||
    normalizedQuery.length > LEVENSHTEIN_MAX_CANDIDATE_LEN ||
    toolNames.length === 0
  ) {
    return null;
  }

  const compactQuery = normalizeCompactIdentifier(normalizedQuery);
  let bestName: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  let bestLenDiff = Number.POSITIVE_INFINITY;

  for (const rawName of toolNames) {
    const trimmedName = rawName.trim();
    if (!trimmedName) continue;
    const normalizedCandidate = trimmedName.toLowerCase();

    // Exact match is not a typo — suppress nearest suggestion.
    if (normalizedCandidate === normalizedQuery) {
      return null;
    }

    const maxAllowed = Math.min(
      LEVENSHTEIN_MAX_ALLOWED_DISTANCE,
      Math.max(
        1,
        Math.floor(
          Math.max(normalizedQuery.length, normalizedCandidate.length) *
            LEVENSHTEIN_MAX_DISTANCE_RATIO,
        ),
      ),
    );

    const rawDist = boundedLevenshtein(
      normalizedQuery,
      normalizedCandidate,
      maxAllowed,
    );

    const compactCandidate = normalizeCompactIdentifier(normalizedCandidate);
    let compactDist: number | null = null;
    if (
      compactQuery.length >= 2 &&
      compactCandidate.length >= 2 &&
      compactQuery !== compactCandidate
    ) {
      const compactMax = Math.min(
        LEVENSHTEIN_MAX_ALLOWED_DISTANCE,
        Math.max(
          1,
          Math.floor(
            Math.max(compactQuery.length, compactCandidate.length) *
              LEVENSHTEIN_MAX_DISTANCE_RATIO,
          ),
        ),
      );
      compactDist = boundedLevenshtein(
        compactQuery,
        compactCandidate,
        compactMax,
      );
    }

    let candidateDist: number | null = rawDist;
    if (
      compactDist !== null &&
      (candidateDist === null || compactDist < candidateDist)
    ) {
      candidateDist = compactDist;
    }

    if (candidateDist === null || candidateDist <= 0) continue;

    const lenDiff = Math.abs(
      normalizedQuery.length - normalizedCandidate.length,
    );
    if (
      candidateDist < bestDistance ||
      (candidateDist === bestDistance && lenDiff < bestLenDiff) ||
      (candidateDist === bestDistance &&
        lenDiff === bestLenDiff &&
        bestName !== null &&
        trimmedName.localeCompare(bestName) < 0)
    ) {
      bestDistance = candidateDist;
      bestLenDiff = lenDiff;
      bestName = trimmedName;
    }
  }

  return bestName;
}

function addWeightedTokens(
  tf: Map<string, number>,
  tokens: readonly string[],
  weight: number,
): number {
  let added = 0;
  for (const token of tokens) {
    tf.set(token, (tf.get(token) ?? 0) + weight);
    added += weight;
  }
  return added;
}

/**
 * In-memory, zero-dependency Okapi BM25 inverted index over deferred MCP tools.
 */
export class Bm25ToolIndex {
  private readonly docs: readonly IndexedToolDocument[];
  private readonly df: ReadonlyMap<string, number>;
  private readonly avgDocLength: number;
  private readonly toolNames: readonly string[];

  constructor(tools: readonly IndexableToolInput[]) {
    const docs: IndexedToolDocument[] = [];
    const df = new Map<string, number>();
    const toolNames: string[] = [];
    let totalDocLength = 0;

    for (const tool of tools) {
      if (!tool || typeof tool.name !== "string") continue;
      const trimmedName = tool.name.trim();
      if (!trimmedName) continue;

      const serverId =
        typeof tool.serverId === "string" && tool.serverId.trim().length > 0
          ? tool.serverId.trim()
          : "inline";
      const serverName =
        typeof tool.serverName === "string" && tool.serverName.trim().length > 0
          ? tool.serverName.trim()
          : null;
      const description =
        typeof tool.description === "string" &&
        tool.description.trim().length > 0
          ? tool.description.trim()
          : null;
      const inputSchema = isPlainObject(tool.inputSchema)
        ? tool.inputSchema
        : {};

      const tf = new Map<string, number>();
      let docLength = 0;

      // 1. Tool name indexed at 2x weight (unigrams + bigrams).
      const nameTokenized = tokenizeBm25Text(trimmedName);
      docLength += addWeightedTokens(
        tf,
        nameTokenized.tokens,
        BM25_NAME_WEIGHT,
      );

      const compactName = normalizeCompactIdentifier(trimmedName);
      if (
        compactName.length >= 2 &&
        compactName.length <= MAX_COMPACT_IDENTIFIER_LEN &&
        !tf.has(compactName)
      ) {
        docLength += addWeightedTokens(tf, [compactName], 1);
      }

      // 2. Server name (and serverId when distinct/non-empty) indexed at 1x weight.
      if (serverName) {
        docLength += addWeightedTokens(
          tf,
          tokenizeBm25Text(serverName).tokens,
          1,
        );
      }
      if (serverId !== "inline" && serverId !== serverName) {
        docLength += addWeightedTokens(
          tf,
          tokenizeBm25Text(serverId).tokens,
          1,
        );
      }

      // 3. Description indexed at 1x weight.
      if (description) {
        docLength += addWeightedTokens(
          tf,
          tokenizeBm25Text(description).tokens,
          1,
        );
      }

      // 4. Recursively extracted JSON Schema property names & descriptions (bounded depth 5).
      const schemaParts = extractJsonSchemaTextParts(
        inputSchema,
        BM25_SCHEMA_MAX_DEPTH,
      );
      for (const part of schemaParts) {
        docLength += addWeightedTokens(tf, tokenizeBm25Text(part).tokens, 1);
      }

      for (const term of tf.keys()) {
        df.set(term, (df.get(term) ?? 0) + 1);
      }

      totalDocLength += docLength;
      toolNames.push(trimmedName);
      docs.push({
        name: trimmedName,
        serverId,
        serverName,
        description,
        inputSchema,
        normalizedName: trimmedName.toLowerCase(),
        compactName,
        tf,
        docLength,
      });
    }

    this.docs = docs;
    this.df = df;
    this.avgDocLength = docs.length > 0 ? totalDocLength / docs.length : 0;
    this.toolNames = toolNames;
  }

  get size(): number {
    return this.docs.length;
  }

  search(query: string, options: Bm25SearchOptions = {}): Bm25SearchResult {
    const safeQuery = typeof query === "string" ? query : "";
    const trimmedQuery = safeQuery.trim();
    const limit = clampSearchLimit(options.limit);
    const k1 =
      typeof options.k1 === "number" &&
      Number.isFinite(options.k1) &&
      options.k1 >= 0
        ? options.k1
        : BM25_DEFAULT_K1;
    const b =
      typeof options.b === "number" &&
      Number.isFinite(options.b) &&
      options.b >= 0 &&
      options.b <= 1
        ? options.b
        : BM25_DEFAULT_B;

    if (!trimmedQuery || this.docs.length === 0) {
      return {
        query: trimmedQuery,
        totalIndexed: this.docs.length,
        matches: [],
        nearestSuggestion: null,
      };
    }

    const normalizedQuery = trimmedQuery.toLowerCase();
    const compactQuery = normalizeCompactIdentifier(trimmedQuery);
    const tokenizedQuery = tokenizeBm25Text(trimmedQuery);
    const uniqueQueryTokens = Array.from(new Set(tokenizedQuery.tokens));

    const totalDocs = this.docs.length;
    const avgdl = this.avgDocLength > 0 ? this.avgDocLength : 1;

    const scored: Bm25ToolMatch[] = [];

    for (const doc of this.docs) {
      let score = 0;
      const matchedTokens: string[] = [];

      for (const term of uniqueQueryTokens) {
        const freq = doc.tf.get(term);
        if (!freq || freq <= 0) continue;

        const docFreq = this.df.get(term) ?? 0;
        // Smoothed non-negative Okapi BM25 IDF (stays strictly positive even when N = 1).
        const idf = Math.log(1 + (totalDocs - docFreq + 0.5) / (docFreq + 0.5));
        const denom = freq + k1 * (1 - b + b * (doc.docLength / avgdl));
        score += idf * ((freq * (k1 + 1)) / denom);
        matchedTokens.push(term);
      }

      if (doc.normalizedName === normalizedQuery) {
        score += BM25_EXACT_NAME_BOOST;
      } else if (compactQuery.length >= 2 && doc.compactName === compactQuery) {
        score += BM25_COMPACT_NAME_BOOST;
      }

      if (score <= 0) continue;

      scored.push({
        name: doc.name,
        serverId: doc.serverId,
        score: Number(score.toFixed(6)),
        matchedTokens,
        description: doc.description,
        inputSchema: doc.inputSchema,
      });
    }

    scored.sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      if (right.matchedTokens.length !== left.matchedTokens.length) {
        return right.matchedTokens.length - left.matchedTokens.length;
      }
      const nameCmp = left.name.localeCompare(right.name);
      if (nameCmp !== 0) return nameCmp;
      return left.serverId.localeCompare(right.serverId);
    });

    const nearestSuggestion = findNearestToolName(trimmedQuery, this.toolNames);

    return {
      query: trimmedQuery,
      totalIndexed: this.docs.length,
      matches: scored.slice(0, limit),
      nearestSuggestion,
    };
  }
}

/** One-shot convenience helper that indexes `tools` and executes an Okapi BM25 search. */
export function searchToolsBm25(
  tools: readonly IndexableToolInput[],
  query: string,
  options: Bm25SearchOptions = {},
): Bm25SearchResult {
  return new Bm25ToolIndex(tools).search(query, options);
}
