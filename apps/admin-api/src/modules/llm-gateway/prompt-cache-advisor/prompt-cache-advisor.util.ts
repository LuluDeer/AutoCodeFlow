// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1345 > 900、analyzePromptPrefixStability@L720 函数体 363 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  lookupModelPrice,
  microUsdToUsd,
  type ModelPrice,
  type PriceBook,
} from "../../cost-attribution/cost-attribution.pricing";
import { calcCacheHitRate } from "../../cost-attribution/detailed-pricing.util";
import {
  matchBundledModel,
  type BundledModelCatalogEntry,
} from "../catalog-sync/bundled-model-catalog";
import type {
  AnalyzePricingSource,
  AnalyzePromptPrefixResponseDto,
  PrefixLayoutDiffItemDto,
  PrefixLayoutSegmentDto,
  PrefixLayoutSegmentKind,
  PromptCacheAntiPatternCode,
  PromptCacheHealthGrade,
  PromptCacheModelBreakdownDto,
  PromptCachePrefixFindingDto,
  PromptCachePricingSource,
  PromptCacheProviderBreakdownDto,
  PromptCacheReportResponseDto,
  ReorderedPrefixPlanDto,
  StabilityGrade,
} from "./dto/prompt-cache-advisor.dto";

/** Automatic KV-cache minimum static prefix token threshold (Anthropic / OpenAI standard). */
export const CACHE_MIN_TOKENS_THRESHOLD = 1024;

/** Default ephemeral KV-cache TTL in seconds (5 minutes). */
export const EPHEMERAL_CACHE_TTL_SEC = 300;

/** Top 70% of the static system prompt prefix where volatile values bust KV cache. */
export const PREFIX_VOLATILE_ZONE_RATIO = 0.7;

export const DEFAULT_WINDOW_DAYS = 14;
export const MIN_WINDOW_DAYS = 1;
export const MAX_WINDOW_DAYS = 90;

/** Target KV-cache hit ratio used when estimating missed savings for cache-capable models. */
export const DEFAULT_TARGET_CACHE_HIT_RATIO = 0.75;

/** Default monthly request assumption when caller omits `monthlyRequests`. */
export const DEFAULT_MONTHLY_REQUESTS = 10_000;

/** Benchmark input rate ($3.00 / 1M tokens = 3_000 micro-USD / 1k tokens) when no model price is resolved. */
export const DEFAULT_BENCHMARK_INPUT_MICRO_USD_PER_1K = 3_000n;

/** Benchmark cache-read rate ($0.30 / 1M tokens = 300 micro-USD / 1k tokens, 90% discount). */
export const DEFAULT_BENCHMARK_CACHE_READ_MICRO_USD_PER_1K = 300n;

/** Estimated JSON-schema serialization overhead per declared tool name. */
const TOOL_DECLARATION_BASE_TOKENS = 80;
const SNIPPET_MAX_LENGTH = 160;
const SEGMENT_PREVIEW_MAX_LENGTH = 240;
const OUTLINE_MAX_LENGTH = 4_000;
const DYNAMIC_RAG_MIN_CHARS = 160;
const DYNAMIC_RAG_MIN_TOKENS = 40;

export interface AnalyzePromptPrefixMessageInput {
  role: string;
  content: string;
}

export interface AnalyzePromptPrefixPricingInput {
  pricingSource: AnalyzePricingSource;
  model: string | null;
  inputMicroUsdPer1k: bigint;
  cacheReadMicroUsdPer1k: bigint;
}

export interface AnalyzePromptPrefixInput {
  systemPrompt: string;
  toolNames?: readonly string[];
  messages?: readonly AnalyzePromptPrefixMessageInput[];
  requestIntervalSec?: number;
  monthlyRequests?: number;
  pricing?: AnalyzePromptPrefixPricingInput;
  now?: Date;
}

export interface LedgerCacheAggregateRow {
  providerId: string;
  model: string;
  totalCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  cacheReadTokens: number;
}

export interface ResolvedModelCachePricing {
  pricingSource: PromptCachePricingSource;
  promptCacheSupported: boolean;
  inputMicroUsdPer1k: bigint;
  cacheReadMicroUsdPer1k: bigint;
}

export interface BuildPromptCacheReportInput {
  windowDays: number;
  windowStart: Date;
  windowEnd: Date;
  generatedAt: Date;
  rows: readonly LedgerCacheAggregateRow[];
  priceBook: PriceBook;
  priceSourceByComposite?: ReadonlyMap<string, PromptCachePricingSource>;
  priceSourceByModel?: ReadonlyMap<string, PromptCachePricingSource>;
  degraded?: boolean;
  degradedReason?: string | null;
}

// ── Regex Detectors ──────────────────────────────────────────────────────────

const ISO_TIMESTAMP_RE =
  /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?\b/g;

const DYNAMIC_CLOCK_EXPR_RE =
  /\b(?:Date\.now\s*\(\)|new\s+Date\s*\([^)]*\)|datetime\.now\s*\([^)]*\)|time\.time\s*\(\))|\{\{\s*(?:now|current_?time|timestamp|today|current_?date|utc_?now)\s*\}\}/gi;

const CURRENT_TIME_LABEL_RE =
  /(?:\b(?:current\s+(?:utc\s+)?(?:time|timestamp|date|datetime)|today'?s?\s+date|system\s+time|now\s+is)\b|(?:当前时间|当前日期|今天是|系统时间))\s*[:：=]\s*[^\n]{2,64}/gi;

const TAGGED_EPOCH_RE =
  /\b(?:timestamp|epoch|unix_?time|current_?ts)\s*[:=]\s*\d{10,13}\b/gi;

const UUID_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-7][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;

const VOLATILE_ID_ASSIGN_RE =
  /\b(?:request[_-]?id|req[_-]?id|trace[_-]?id|correlation[_-]?id|invocation[_-]?id|turn[_-]?id|run[_-]?id|session[_-]?nonce|nonce|idempotency[_-]?key|ephemeral[_-]?id)\s*[:=]\s*["']?[A-Za-z0-9._-]{4,80}["']?/gi;

const DYNAMIC_ID_EXPR_RE =
  /\b(?:crypto\.randomUUID|uuidv4|uuid4|Math\.random)\s*\(|\{\{\s*(?:request_?id|req_?id|trace_?id|correlation_?id|nonce|uuid|random_?id)\s*\}\}/gi;

const VOLATILE_TOOL_NAME_RE =
  /(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-7][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|(?:^|[_-])\d{10,13}(?:$|[_-])|(?:^|[_-])(?:tmp|nonce|rand|ephemeral)[_-][a-z0-9]{4,})/i;

const EXPLICIT_RAG_CONTAINER_RE =
  /<(?:rag|retrieved(?:_docs|_context|_chunks)?|context_chunks|memory|episodic_memory|user_memory|documents|search_results|knowledge_context)\b/i;

const DYNAMIC_RAG_MARKER_RE =
  /(?:^|\n)\s*(?:#{1,6}\s*|\[|\*\*)?(?:retrieved\s+(?:context|documents?|chunks?|snippets?|knowledge)|rag\s+(?:context|results?|snippets?|documents?)|knowledge\s+base\s+results?|search\s+results?|(?:user|episodic|long[- ]term|conversation|recent)\s+memory|relevant\s+(?:chunks?|documents?|excerpts?)|context\s+snippets?|检索结果|检索上下文|相关文档|记忆片段|历史记忆|参考资料|知识库片段)\b/i;

const STATIC_RULES_MARKER_RE =
  /(?:^|\n)\s*(?:#{1,6}\s*|\[|\*\*)?(?:system\s+(?:rules?|instructions?|policy|policies)|policy|policies|constraints?|guidelines?|behavioral\s+rules?|safety\s+(?:rules?|guidelines?)|guardrails?|output\s+format|coding\s+standards?|instructions?|系统规则|安全策略|行为规范|输出格式|约束条件|核心指令)\b|<(?:rules|policy|policies|instructions|system_rules|guidelines|guardrails)\b/i;

const STATIC_PERSONA_MARKER_RE =
  /(?:^|\n)\s*(?:#{1,6}\s*|\[|\*\*)?(?:persona|role|identity|system\s+prompt|agent\s+profile|角色设定|身份设定)\b|<(?:persona|role|identity)\b|\byou\s+are\s+(?:a|an|the)\b/i;

const STATIC_DIRECTIVE_SENTENCE_RE =
  /\b(?:you\s+must|never\s+(?:reveal|expose|fabricate|ignore)|always\s+(?:respond|verify|cite|follow)|follow\s+these\s+rules|adhere\s+to\s+the\s+following)\b|(?:必须遵守|严禁|不得泄露|请严格按照)/i;

const VOLATILE_LINE_RE =
  /(?:\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?\b|\b(?:Date\.now\s*\(\)|new\s+Date\s*\([^)]*\)|datetime\.now\s*\([^)]*\)|time\.time\s*\(\)|crypto\.randomUUID\s*\(|uuidv4\s*\(|uuid4\s*\(|Math\.random\s*\()|\{\{\s*(?:now|current_?time|timestamp|today|current_?date|utc_?now|request_?id|req_?id|trace_?id|correlation_?id|nonce|uuid|random_?id)\s*\}\}|(?:\b(?:current\s+(?:utc\s+)?(?:time|timestamp|date|datetime)|today'?s?\s+date|system\s+time|now\s+is)\b|(?:当前时间|当前日期|今天是|系统时间))\s*[:：=]|\b(?:timestamp|epoch|unix_?time|current_?ts)\s*[:=]\s*\d{10,13}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[1-7][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b|\b(?:request[_-]?id|req[_-]?id|trace[_-]?id|correlation[_-]?id|invocation[_-]?id|turn[_-]?id|run[_-]?id|session[_-]?nonce|nonce|idempotency[_-]?key|ephemeral[_-]?id)\s*[:=])/i;

// ── Numeric & Rounding Helpers ───────────────────────────────────────────────

export function clampWindowDays(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_WINDOW_DAYS;
  }
  const rounded = Math.floor(raw);
  if (rounded < MIN_WINDOW_DAYS) return MIN_WINDOW_DAYS;
  if (rounded > MAX_WINDOW_DAYS) return MAX_WINDOW_DAYS;
  return rounded;
}

export function clampMonthlyRequests(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_MONTHLY_REQUESTS;
  }
  const floored = Math.floor(raw);
  if (floored < 1) return 1;
  if (floored > 100_000_000) return 100_000_000;
  return floored;
}

export function toNonNegativeInt(value: unknown): number {
  if (typeof value === "bigint") {
    if (value <= 0n) return 0;
    const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
    return Number(value > maxSafe ? maxSafe : value);
  }
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

export function bigIntToSafeNumber(value: bigint): number {
  if (value <= 0n) return 0;
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  return Number(value > maxSafe ? maxSafe : value);
}

function ceilDiv1000(numerator: bigint): bigint {
  if (numerator <= 0n) return 0n;
  return (numerator + 999n) / 1000n;
}

function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10_000) / 10_000;
}

function ratioToPct(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  return round2(Math.min(1, ratio) * 100);
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// ── Token Estimation ─────────────────────────────────────────────────────────

/**
 * Deterministic mixed CJK + ASCII/code token estimator.
 * CJK ideographs average ~0.7 tokens/char; ASCII/Latin/punctuation averages ~0.25 tokens/char.
 */
export function estimatePromptTokens(text: string): number {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    const isCjk =
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef);
    if (isCjk) cjkCount += 1;
    else otherCount += 1;
  }
  return Math.max(1, Math.ceil(cjkCount * 0.7) + Math.ceil(otherCount / 4));
}

export function estimateToolDeclarationsTokens(
  toolNames?: readonly string[],
): number {
  if (!Array.isArray(toolNames) || toolNames.length === 0) return 0;
  let total = 0;
  for (const rawName of toolNames) {
    const name = String(rawName ?? "").trim();
    if (!name) continue;
    total += TOOL_DECLARATION_BASE_TOKENS + estimatePromptTokens(name);
  }
  return total;
}

// ── Secret-Safe Snippet Helpers ──────────────────────────────────────────────

function scrubInlineSnippet(
  raw: string,
  maxLength = SNIPPET_MAX_LENGTH,
): string {
  const scrubbed = sanitizeSecrets(String(raw ?? ""));
  const collapsed = scrubbed.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, Math.max(1, maxLength - 1))}…`;
}

function scrubMultilineText(
  raw: string,
  maxLength = OUTLINE_MAX_LENGTH,
): string {
  const scrubbed = sanitizeSecrets(String(raw ?? "")).trim();
  if (scrubbed.length <= maxLength) return scrubbed;
  return `${scrubbed.slice(0, Math.max(1, maxLength - 1))}…`;
}

/**
 * Extracts the line containing `[matchStart, matchStart + matchLen)` from the
 * original text, runs `sanitizeSecrets` over a safe full-line / PEM-aware slice,
 * and truncates cleanly so no secret can ever leak in an evidence snippet.
 */
function extractScrubbedEvidence(
  source: string,
  matchStart: number,
  matchLen: number,
): string {
  const lineStart = Math.max(0, source.lastIndexOf("\n", matchStart) + 1);
  const nextNewline = source.indexOf("\n", matchStart + Math.max(1, matchLen));
  const lineEnd = nextNewline === -1 ? source.length : nextNewline;

  // Expand window slightly if a multi-line PEM block starts earlier in the prompt
  // so sanitizeSecrets always sees complete private-key headers.
  const pemMarkerIdx = source.lastIndexOf("-----BEGIN", matchStart);
  const sliceStart =
    pemMarkerIdx !== -1 && source.indexOf("-----END", pemMarkerIdx) > matchStart
      ? pemMarkerIdx
      : lineStart;
  const pemEndIdx =
    sliceStart === pemMarkerIdx ? source.indexOf("-----END", matchStart) : -1;
  const sliceEnd =
    pemEndIdx !== -1 ? Math.min(source.length, pemEndIdx + 64) : lineEnd;

  const rawSlice = source.slice(sliceStart, sliceEnd);
  return scrubInlineSnippet(rawSlice, SNIPPET_MAX_LENGTH);
}

// ── Regex First-Match Scanner ────────────────────────────────────────────────

interface PatternMatch {
  index: number;
  length: number;
  value: string;
}

function findEarliestPatternMatch(
  text: string,
  patterns: readonly RegExp[],
  maxOffsetExclusive: number,
): PatternMatch | null {
  let earliest: PatternMatch | null = null;
  for (const proto of patterns) {
    const flags = proto.flags.includes("g") ? proto.flags : `${proto.flags}g`;
    const re = new RegExp(proto.source, flags);
    let m: RegExpExecArray | null = re.exec(text);
    while (m !== null) {
      if (m.index < maxOffsetExclusive) {
        if (!earliest || m.index < earliest.index) {
          earliest = {
            index: m.index,
            length: m[0].length,
            value: m[0],
          };
        }
        break;
      }
      if (m[0].length === 0) {
        re.lastIndex += 1;
      }
      m = re.exec(text);
    }
  }
  return earliest;
}

// ── Prompt Block Parser & Classifier ─────────────────────────────────────────

interface ParsedPromptBlock {
  readonly index: number;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly rawText: string;
  readonly tokens: number;
  readonly kind: Exclude<PrefixLayoutSegmentKind, "sorted_tools">;
}

function isSubstantialDynamicRagBlock(text: string, tokens: number): boolean {
  if (EXPLICIT_RAG_CONTAINER_RE.test(text)) {
    return text.trim().length >= 32;
  }
  if (!DYNAMIC_RAG_MARKER_RE.test(text)) {
    return false;
  }
  if (
    text.trim().length >= DYNAMIC_RAG_MIN_CHARS ||
    tokens >= DYNAMIC_RAG_MIN_TOKENS
  ) {
    return true;
  }
  const bulletLines = text
    .split("\n")
    .filter((line) =>
      /^\s*(?:[-*]|\d+[.)]|\[(?:doc|chunk|mem|\d+)\])/i.test(line),
    );
  return bulletLines.length >= 2;
}

function isStaticRulesBlock(text: string): boolean {
  return (
    STATIC_RULES_MARKER_RE.test(text) || STATIC_DIRECTIVE_SENTENCE_RE.test(text)
  );
}

function isStaticPersonaBlock(text: string): boolean {
  return STATIC_PERSONA_MARKER_RE.test(text);
}

function isPurelyVolatileBlock(text: string): boolean {
  const nonEmptyLines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (nonEmptyLines.length === 0) return false;
  return nonEmptyLines.every((line) => VOLATILE_LINE_RE.test(line));
}

/**
 * Splits a system prompt into ordered logical blocks (preserving character offsets)
 * using explicit XML sections, markdown headings, and blank-line paragraph boundaries.
 */
function parsePromptBlocks(systemPrompt: string): ParsedPromptBlock[] {
  if (!systemPrompt || !systemPrompt.trim()) return [];

  // Split at blank lines OR immediately before markdown headings (`# ...`) OR XML open tags.
  const boundaryRe =
    /(?:\r?\n[ \t]*\r?\n+|\r?\n(?=#{1,6}\s+)|\r?\n(?=<(?:rag|retrieved|context_chunks|memory|episodic_memory|user_memory|documents|search_results|knowledge_context|rules|policy|policies|instructions|persona|role|system_rules|guidelines|guardrails)\b))/gi;

  const rawChunks: Array<{
    startOffset: number;
    endOffset: number;
    text: string;
  }> = [];
  let cursor = 0;
  let match: RegExpExecArray | null = boundaryRe.exec(systemPrompt);
  while (match !== null) {
    const end = match.index;
    const chunkText = systemPrompt.slice(cursor, end);
    if (chunkText.trim()) {
      const leadingWs = chunkText.length - chunkText.trimStart().length;
      const trailingWs = chunkText.length - chunkText.trimEnd().length;
      rawChunks.push({
        startOffset: cursor + leadingWs,
        endOffset: end - trailingWs,
        text: chunkText.trim(),
      });
    }
    cursor = match.index + match[0].length;
    if (match[0].length === 0) {
      boundaryRe.lastIndex += 1;
    }
    match = boundaryRe.exec(systemPrompt);
  }
  const tailText = systemPrompt.slice(cursor);
  if (tailText.trim()) {
    const leadingWs = tailText.length - tailText.trimStart().length;
    const trailingWs = tailText.length - tailText.trimEnd().length;
    rawChunks.push({
      startOffset: cursor + leadingWs,
      endOffset: systemPrompt.length - trailingWs,
      text: tailText.trim(),
    });
  }

  let sawStaticPersona = false;
  return rawChunks.map((chunk, idx) => {
    const tokens = estimatePromptTokens(chunk.text);
    let kind: Exclude<PrefixLayoutSegmentKind, "sorted_tools">;

    if (isPurelyVolatileBlock(chunk.text)) {
      kind = "volatile_runtime_tail";
    } else if (isSubstantialDynamicRagBlock(chunk.text, tokens)) {
      kind = "dynamic_memory_rag";
    } else if (isStaticRulesBlock(chunk.text)) {
      kind = "policy_rules";
    } else if (isStaticPersonaBlock(chunk.text)) {
      kind = "static_persona";
      sawStaticPersona = true;
    } else if (!sawStaticPersona) {
      kind = "static_persona";
      sawStaticPersona = true;
    } else {
      kind = "policy_rules";
    }

    return {
      index: idx,
      startOffset: chunk.startOffset,
      endOffset: chunk.endOffset,
      rawText: chunk.text,
      tokens,
      kind,
    };
  });
}

// ── Prefix Stability Analyzer (Pure) ─────────────────────────────────────────

const SEGMENT_LABELS: Readonly<Record<PrefixLayoutSegmentKind, string>> = {
  static_persona: "Static Persona & Role",
  sorted_tools: "Sorted Tool Declarations",
  policy_rules: "Static Policy & Guardrail Rules",
  dynamic_memory_rag: "Dynamic Memory / RAG Context",
  volatile_runtime_tail: "Volatile Runtime Metadata (Time / IDs)",
};

const CANONICAL_SEGMENT_ORDER: readonly PrefixLayoutSegmentKind[] = [
  "static_persona",
  "sorted_tools",
  "policy_rules",
  "dynamic_memory_rag",
  "volatile_runtime_tail",
];

const HIT_RATE_RETENTION_MULTIPLIER: Readonly<
  Record<PromptCacheAntiPatternCode, number>
> = {
  volatile_timestamp_in_prefix: 0.15,
  volatile_id_in_prefix: 0.2,
  dynamic_rag_before_static_rules: 0.35,
  unsorted_or_unstable_tools: 0.45,
  ttl_gap_exceeded: 0.25,
  below_cache_min_tokens: 0,
};

function gradeFromStabilityScore(score: number): StabilityGrade {
  if (score >= 85) return "excellent";
  if (score >= 65) return "good";
  if (score >= 40) return "fair";
  return "poor";
}

function buildReorderedPrefixPlan(params: {
  blocks: readonly ParsedPromptBlock[];
  toolNames: readonly string[];
  toolsWereReordered: boolean;
  hasVolatileTimestamp: boolean;
  hasVolatileId: boolean;
  hasRagBeforeStatic: boolean;
}): ReorderedPrefixPlanDto {
  const {
    blocks,
    toolNames,
    toolsWereReordered,
    hasVolatileTimestamp,
    hasVolatileId,
    hasRagBeforeStatic,
  } = params;

  const cleanTools = toolNames
    .map((t) => sanitizeSecrets(String(t ?? "").trim()))
    .filter(Boolean);
  const sortedToolNames = [...new Set(cleanTools)].sort(compareAscii);

  const bucketTexts = new Map<PrefixLayoutSegmentKind, string[]>();
  const bucketEarliestOrder = new Map<PrefixLayoutSegmentKind, number>();
  let orderCounter = 0;

  const pushBucket = (kind: PrefixLayoutSegmentKind, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const existing = bucketTexts.get(kind);
    if (existing) {
      existing.push(trimmed);
    } else {
      bucketTexts.set(kind, [trimmed]);
    }
    if (!bucketEarliestOrder.has(kind)) {
      orderCounter += 1;
      bucketEarliestOrder.set(kind, orderCounter);
    }
  };

  for (const block of blocks) {
    if (block.kind === "volatile_runtime_tail") {
      pushBucket("volatile_runtime_tail", sanitizeSecrets(block.rawText));
      continue;
    }

    // Separate inline volatile timestamp / ID lines out of static blocks into the tail.
    if (
      (block.kind === "static_persona" || block.kind === "policy_rules") &&
      (hasVolatileTimestamp || hasVolatileId)
    ) {
      const staticLines: string[] = [];
      const volatileLines: string[] = [];
      for (const line of block.rawText.split("\n")) {
        if (VOLATILE_LINE_RE.test(line)) {
          volatileLines.push(sanitizeSecrets(line));
        } else {
          staticLines.push(sanitizeSecrets(line));
        }
      }
      if (staticLines.join("\n").trim()) {
        pushBucket(block.kind, staticLines.join("\n"));
      }
      if (volatileLines.length > 0) {
        pushBucket("volatile_runtime_tail", volatileLines.join("\n"));
      }
    } else {
      pushBucket(block.kind, sanitizeSecrets(block.rawText));
    }
  }

  if (sortedToolNames.length > 0) {
    // Wire-order position of tools relative to system prompt blocks.
    const toolSummary = `Tools (${sortedToolNames.length}): ${sortedToolNames.join(", ")}`;
    bucketTexts.set("sorted_tools", [toolSummary]);
    orderCounter += 1;
    bucketEarliestOrder.set("sorted_tools", orderCounter);
  }

  // Build ordered segments according to canonical KV-cache layout:
  // static_persona -> sorted_tools -> policy_rules -> dynamic_memory_rag -> volatile_runtime_tail
  const segments: PrefixLayoutSegmentDto[] = [];
  for (const kind of CANONICAL_SEGMENT_ORDER) {
    const texts = bucketTexts.get(kind);
    if (!texts || texts.length === 0) continue;
    const combined = texts.join("\n\n");
    const estimatedTokens =
      kind === "sorted_tools"
        ? estimateToolDeclarationsTokens(sortedToolNames)
        : estimatePromptTokens(combined);
    const cacheable =
      kind === "static_persona" ||
      kind === "sorted_tools" ||
      kind === "policy_rules";
    segments.push({
      kind,
      label: SEGMENT_LABELS[kind],
      cacheable,
      estimatedTokens,
      preview: scrubInlineSnippet(combined, SEGMENT_PREVIEW_MAX_LENGTH),
    });
  }

  // Compute current relative order among present segments to populate layoutDiff accurately.
  const presentKindsByCurrentPos = [...segments]
    .map((seg) => ({
      kind: seg.kind,
      rawOrder: bucketEarliestOrder.get(seg.kind) ?? 999,
    }))
    .sort((a, b) => a.rawOrder - b.rawOrder);

  const currentPosMap = new Map<PrefixLayoutSegmentKind, number>();
  presentKindsByCurrentPos.forEach((item, idx) => {
    currentPosMap.set(item.kind, idx + 1);
  });

  const layoutDiff: PrefixLayoutDiffItemDto[] = segments.map((seg, idx) => {
    const recommendedPosition = idx + 1;
    const currentPosition = currentPosMap.get(seg.kind) ?? 0;
    const orderChanged =
      currentPosition !== 0 && currentPosition !== recommendedPosition;
    const moved =
      orderChanged ||
      (seg.kind === "sorted_tools" && toolsWereReordered) ||
      (seg.kind === "volatile_runtime_tail" &&
        (hasVolatileTimestamp || hasVolatileId));

    let reason: string;
    if (seg.kind === "static_persona") {
      reason = moved
        ? "Moved static persona ahead of dynamic blocks to anchor a stable KV-cache prefix."
        : "Anchored at prefix head for maximum KV-cache reuse.";
    } else if (seg.kind === "sorted_tools") {
      reason = moved
        ? "Canonicalized and sorted tool declarations lexicographically inside the static prefix."
        : "Deterministic sorted tool declarations preserve JSON-schema cache stability.";
    } else if (seg.kind === "policy_rules") {
      reason =
        moved || hasRagBeforeStatic
          ? "Promoted static policy/rules ahead of dynamic RAG/memory context to prevent per-query invalidation."
          : "Positioned in the cacheable static prefix right after persona and tools.";
    } else if (seg.kind === "dynamic_memory_rag") {
      reason =
        moved || hasRagBeforeStatic
          ? "Deferred dynamic RAG/memory context after static rules so static prefix stays cached across queries."
          : "Placed after cacheable static segments so dynamic retrieval does not bust prefix cache.";
    } else {
      reason = moved
        ? "Relocated volatile timestamps / per-request IDs to the prompt tail (or user turn) to preserve prefix hash."
        : "Isolated volatile per-request metadata at the prompt tail.";
    }

    return {
      segmentKind: seg.kind,
      label: seg.label,
      currentPosition,
      recommendedPosition,
      moved,
      reason,
    };
  });

  const outlineSections = segments.map((seg, idx) => {
    const badge = seg.cacheable ? "CACHEABLE STATIC PREFIX" : "DYNAMIC TAIL";
    return `[${idx + 1}. ${seg.label} — ${badge} (~${seg.estimatedTokens} tokens)]\n${seg.preview}`;
  });

  const recommendedOutline =
    outlineSections.length > 0
      ? scrubMultilineText(outlineSections.join("\n\n"), OUTLINE_MAX_LENGTH)
      : "[1. Static Persona & Role — CACHEABLE STATIC PREFIX]\n(Provide >= 1024 tokens of stable persona, sorted tools, and policy instructions before dynamic context.)";

  const totalSegmentTokens = segments.reduce(
    (sum, s) => sum + s.estimatedTokens,
    0,
  );
  const cacheablePrefixTokens = segments
    .filter((s) => s.cacheable)
    .reduce((sum, s) => sum + s.estimatedTokens, 0);
  const cacheablePrefixRatio =
    totalSegmentTokens > 0
      ? round4(Math.min(1, cacheablePrefixTokens / totalSegmentTokens))
      : 0;

  return {
    segments,
    sortedToolNames,
    layoutDiff,
    recommendedOutline,
    cacheablePrefixTokens,
    cacheablePrefixRatio,
  };
}

/**
 * Pure deterministic Prompt-Prefix Stability Analyzer.
 *
 * Detects 6 concrete KV-cache-busting anti-patterns, builds a canonical
 * reordered prefix plan (`static_persona -> sorted_tools -> policy_rules ->
 * dynamic_memory_rag -> volatile_runtime_tail`), scrubs all echoed snippets
 * via `sanitizeSecrets`, and computes exact BigInt micro-USD monthly savings.
 */
export function analyzePromptPrefixStability(
  input: AnalyzePromptPrefixInput,
): AnalyzePromptPrefixResponseDto {
  const systemPrompt = String(input.systemPrompt ?? "");
  const toolNames = Array.isArray(input.toolNames) ? input.toolNames : [];
  const messages = Array.isArray(input.messages) ? input.messages : [];
  const now = input.now ?? new Date();
  const monthlyRequests = clampMonthlyRequests(input.monthlyRequests);

  const systemTokens = estimatePromptTokens(systemPrompt);
  const toolTokens = estimateToolDeclarationsTokens(toolNames);
  const estimatedPrefixTokens = systemTokens + toolTokens;

  const findings: PromptCachePrefixFindingDto[] = [];
  const prefixVolatileCutoff = Math.ceil(
    systemPrompt.length * PREFIX_VOLATILE_ZONE_RATIO,
  );

  // ── 1. volatile_timestamp_in_prefix ────────────────────────────────────────
  let hasVolatileTimestamp = false;
  if (systemPrompt.length > 0 && prefixVolatileCutoff > 0) {
    const tsMatch = findEarliestPatternMatch(
      systemPrompt,
      [
        CURRENT_TIME_LABEL_RE,
        ISO_TIMESTAMP_RE,
        DYNAMIC_CLOCK_EXPR_RE,
        TAGGED_EPOCH_RE,
      ],
      prefixVolatileCutoff,
    );
    if (tsMatch) {
      hasVolatileTimestamp = true;
      const relPos = round4(tsMatch.index / systemPrompt.length);
      findings.push({
        code: "volatile_timestamp_in_prefix",
        severity: "high",
        title: "Volatile timestamp embedded in static prompt prefix",
        detail: `Detected a dynamic timestamp or clock reference at ${round2(relPos * 100)}% into the system prompt (inside the top 70% prefix zone), invalidating provider KV cache on every turn.`,
        remediation:
          "Move current date/time metadata out of the static system prefix to the tail of the prompt or into the latest user message; round static date references to coarse day granularity only if strictly required.",
        scorePenalty: 26,
        estimatedHitRateImpactPct: 45,
        evidenceSnippet: extractScrubbedEvidence(
          systemPrompt,
          tsMatch.index,
          tsMatch.length,
        ),
        relativePosition: relPos,
      });
    }
  }

  // ── 2. volatile_id_in_prefix ───────────────────────────────────────────────
  let hasVolatileId = false;
  if (systemPrompt.length > 0 && prefixVolatileCutoff > 0) {
    const idMatch = findEarliestPatternMatch(
      systemPrompt,
      [VOLATILE_ID_ASSIGN_RE, UUID_RE, DYNAMIC_ID_EXPR_RE],
      prefixVolatileCutoff,
    );
    if (idMatch) {
      hasVolatileId = true;
      const relPos = round4(idMatch.index / systemPrompt.length);
      findings.push({
        code: "volatile_id_in_prefix",
        severity: "high",
        title: "Per-request ID or random nonce embedded in static prefix",
        detail: `Detected a per-request UUID, request/trace identifier, or random nonce at ${round2(relPos * 100)}% into the system prompt (top 70% prefix zone), forcing a full cache miss every invocation.`,
        remediation:
          "Strip per-request UUIDs, trace IDs, and nonces from the static system prompt prefix; pass tracing metadata in HTTP headers or at the dynamic tail after static rules.",
        scorePenalty: 22,
        estimatedHitRateImpactPct: 38,
        evidenceSnippet: extractScrubbedEvidence(
          systemPrompt,
          idMatch.index,
          idMatch.length,
        ),
        relativePosition: relPos,
      });
    }
  }

  // ── 3. unsorted_or_unstable_tools ──────────────────────────────────────────
  let toolsWereReordered = false;
  const cleanedTools = toolNames
    .map((t) => String(t ?? "").trim())
    .filter(Boolean);
  if (cleanedTools.length > 0) {
    const seen = new Set<string>();
    let duplicateName: string | null = null;
    let volatileTool: string | null = null;
    for (const name of cleanedTools) {
      if (!duplicateName && seen.has(name)) {
        duplicateName = name;
      }
      seen.add(name);
      if (!volatileTool && VOLATILE_TOOL_NAME_RE.test(name)) {
        volatileTool = name;
      }
    }

    let firstOutOfOrderPair: [string, string] | null = null;
    for (let i = 1; i < cleanedTools.length; i += 1) {
      if (compareAscii(cleanedTools[i - 1], cleanedTools[i]) > 0) {
        firstOutOfOrderPair = [cleanedTools[i - 1], cleanedTools[i]];
        break;
      }
    }

    if (firstOutOfOrderPair || duplicateName || volatileTool) {
      toolsWereReordered = true;
      const reasons: string[] = [];
      let evidence = "";
      if (firstOutOfOrderPair) {
        reasons.push("tool declarations are not lexicographically sorted");
        evidence = `Out-of-order tools: "${firstOutOfOrderPair[0]}" precedes "${firstOutOfOrderPair[1]}"`;
      }
      if (duplicateName) {
        reasons.push("duplicate tool names detected");
        evidence = evidence
          ? `${evidence}; duplicate "${duplicateName}"`
          : `Duplicate tool declaration: "${duplicateName}"`;
      }
      if (volatileTool) {
        reasons.push("volatile identifier embedded in tool name");
        evidence = evidence
          ? `${evidence}; unstable tool "${volatileTool}"`
          : `Unstable dynamic tool name: "${volatileTool}"`;
      }

      findings.push({
        code: "unsorted_or_unstable_tools",
        severity: "medium",
        title: "Tool declarations are unsorted or non-deterministic",
        detail: `Tool schema prefix stability is compromised because ${reasons.join(" and ")}. Any permutation in tool schema serialization invalidates the KV-cache prefix.`,
        remediation:
          "Sort tool declarations deterministically by canonical ASCII name, deduplicate before serialization, and keep tool names free of ephemeral timestamps or UUIDs.",
        scorePenalty: 16,
        estimatedHitRateImpactPct: 25,
        evidenceSnippet: scrubInlineSnippet(evidence, SNIPPET_MAX_LENGTH),
        relativePosition: null,
      });
    }
  }

  // ── 4. dynamic_rag_before_static_rules ─────────────────────────────────────
  const blocks = parsePromptBlocks(systemPrompt);
  let hasRagBeforeStatic = false;
  let ragEvidence: string | null = null;
  let ragRelPos: number | null = null;

  const firstRagBlock = blocks.find((b) => b.kind === "dynamic_memory_rag");
  if (firstRagBlock) {
    const laterStaticBlock = blocks.find(
      (b) =>
        b.startOffset > firstRagBlock.startOffset &&
        (b.kind === "policy_rules" || b.kind === "static_persona"),
    );
    if (laterStaticBlock) {
      hasRagBeforeStatic = true;
      ragRelPos =
        systemPrompt.length > 0
          ? round4(firstRagBlock.startOffset / systemPrompt.length)
          : 0;
      const ragPreview = scrubInlineSnippet(firstRagBlock.rawText, 70);
      const staticPreview = scrubInlineSnippet(laterStaticBlock.rawText, 70);
      ragEvidence = scrubInlineSnippet(
        `Dynamic RAG/memory ("${ragPreview}") placed before static rules ("${staticPreview}")`,
        SNIPPET_MAX_LENGTH,
      );
    }
  }

  // Also detect dynamic RAG/memory placed in an earlier system message before static rules in a later system message.
  if (!hasRagBeforeStatic && messages.length >= 2) {
    const systemMessages = messages
      .map((m, idx) => ({
        idx,
        role: String(m.role ?? "")
          .trim()
          .toLowerCase(),
        content: String(m.content ?? ""),
      }))
      .filter((m) => m.role === "system" && m.content.trim().length > 0);

    let earliestRagMsgIdx = -1;
    let earliestRagContent = "";
    for (const sm of systemMessages) {
      const tokens = estimatePromptTokens(sm.content);
      if (isSubstantialDynamicRagBlock(sm.content, tokens)) {
        earliestRagMsgIdx = sm.idx;
        earliestRagContent = sm.content;
        break;
      }
    }
    if (earliestRagMsgIdx >= 0) {
      const laterStaticMsg = systemMessages.find(
        (sm) =>
          sm.idx > earliestRagMsgIdx &&
          (isStaticRulesBlock(sm.content) || isStaticPersonaBlock(sm.content)),
      );
      if (laterStaticMsg) {
        hasRagBeforeStatic = true;
        ragEvidence = scrubInlineSnippet(
          `Earlier system message #${earliestRagMsgIdx + 1} injects RAG/memory ("${scrubInlineSnippet(earliestRagContent, 60)}") before static rules in message #${laterStaticMsg.idx + 1}`,
          SNIPPET_MAX_LENGTH,
        );
      }
    }
  }

  if (hasRagBeforeStatic) {
    findings.push({
      code: "dynamic_rag_before_static_rules",
      severity: "high",
      title: "Dynamic RAG or memory block injected before static rules",
      detail:
        "A dynamic retrieval or memory section appears ahead of static persona/policy instructions, invalidating all subsequent static instructions whenever retrieved context changes.",
      remediation:
        "Place all static persona, sorted tool schemas, and policy/guardrail rules first; append dynamic RAG chunks and episodic memory at the tail of the prompt or in a dedicated dynamic user/context turn.",
      scorePenalty: 20,
      estimatedHitRateImpactPct: 32,
      evidenceSnippet: ragEvidence,
      relativePosition: ragRelPos,
    });
  }

  // ── 5. ttl_gap_exceeded ────────────────────────────────────────────────────
  const intervalSec =
    typeof input.requestIntervalSec === "number" &&
    Number.isFinite(input.requestIntervalSec) &&
    input.requestIntervalSec >= 0
      ? input.requestIntervalSec
      : null;

  if (intervalSec !== null && intervalSec > EPHEMERAL_CACHE_TTL_SEC) {
    findings.push({
      code: "ttl_gap_exceeded",
      severity: "medium",
      title: "Inter-turn interval exceeds 5-minute ephemeral KV-cache TTL",
      detail: `Median request interval (${round2(intervalSec)}s) exceeds the ${EPHEMERAL_CACHE_TTL_SEC}s ephemeral KV-cache TTL, causing warm prefixes to evict between turns.`,
      remediation:
        "Tighten multi-turn execution bursts within 300s, use provider extended-TTL cache breakpoints (e.g. 1-hour tier) for high-reuse system prefixes, or batch scheduled calls on the same worker cadence.",
      scorePenalty: 14,
      estimatedHitRateImpactPct: 30,
      evidenceSnippet: `requestIntervalSec=${round2(intervalSec)}s > ${EPHEMERAL_CACHE_TTL_SEC}s ephemeral KV-cache TTL`,
      relativePosition: null,
    });
  }

  // ── 6. below_cache_min_tokens ──────────────────────────────────────────────
  const belowMinTokens = estimatedPrefixTokens < CACHE_MIN_TOKENS_THRESHOLD;
  if (belowMinTokens) {
    findings.push({
      code: "below_cache_min_tokens",
      severity: "low",
      title: "Static prefix is below provider automatic KV-cache threshold",
      detail: `Estimated prefix length (~${estimatedPrefixTokens} tokens) is below the ${CACHE_MIN_TOKENS_THRESHOLD}-token minimum required by Anthropic/OpenAI automatic prompt caching.`,
      remediation:
        "Consolidate shared domain instructions, canonical tool schemas, and static few-shot examples into a single >= 1024-token prefix when running high-frequency multi-turn workloads; otherwise no cache discount applies.",
      scorePenalty: 10,
      estimatedHitRateImpactPct: 15,
      evidenceSnippet: `estimatedPrefixTokens=${estimatedPrefixTokens} < ${CACHE_MIN_TOKENS_THRESHOLD} minimum cacheable tokens`,
      relativePosition: null,
    });
  }

  // ── Reordered Prefix Plan ──────────────────────────────────────────────────
  const reorderedPrefixPlan = buildReorderedPrefixPlan({
    blocks,
    toolNames: cleanedTools,
    toolsWereReordered,
    hasVolatileTimestamp,
    hasVolatileId,
    hasRagBeforeStatic,
  });

  // ── Stability Score & Hit-Rate Projection ──────────────────────────────────
  const totalPenalty = findings.reduce((sum, f) => sum + f.scorePenalty, 0);
  const stabilityScore = Math.max(0, Math.min(100, 100 - totalPenalty));
  const grade = gradeFromStabilityScore(stabilityScore);

  let baselineHitRatePct = 0;
  let projectedHitRatePct = 0;

  if (!belowMinTokens) {
    // Achievable cache-hit rate once static prefix is clean and properly ordered.
    const cacheableShare = Math.max(
      0.2,
      reorderedPrefixPlan.cacheablePrefixRatio,
    );
    projectedHitRatePct = round2(
      Math.min(90, Math.max(15, cacheableShare * 88)),
    );

    if (findings.length === 0) {
      baselineHitRatePct = projectedHitRatePct;
    } else {
      let retention = 1;
      for (const finding of findings) {
        retention *= HIT_RATE_RETENTION_MULTIPLIER[finding.code];
      }
      baselineHitRatePct = round2(projectedHitRatePct * retention);
    }
  }

  const projectedHitRateLiftPct = round2(
    Math.max(0, projectedHitRatePct - baselineHitRatePct),
  );

  // ── Exact BigInt Monthly Savings Projection ────────────────────────────────
  const pricing: AnalyzePromptPrefixPricingInput = input.pricing ?? {
    pricingSource: "default_benchmark",
    model: null,
    inputMicroUsdPer1k: DEFAULT_BENCHMARK_INPUT_MICRO_USD_PER_1K,
    cacheReadMicroUsdPer1k: DEFAULT_BENCHMARK_CACHE_READ_MICRO_USD_PER_1K,
  };

  const discountPer1k =
    pricing.inputMicroUsdPer1k > pricing.cacheReadMicroUsdPer1k
      ? pricing.inputMicroUsdPer1k - pricing.cacheReadMicroUsdPer1k
      : 0n;

  const liftBps = BigInt(Math.round(projectedHitRateLiftPct * 100));
  const cacheableTokensBig = BigInt(
    Math.max(0, reorderedPrefixPlan.cacheablePrefixTokens),
  );
  const monthlySavingsBig =
    liftBps > 0n && discountPer1k > 0n && cacheableTokensBig > 0n
      ? (BigInt(monthlyRequests) *
          cacheableTokensBig *
          liftBps *
          discountPer1k) /
        10_000_000n
      : 0n;

  const projectedMonthlySavingsMicroUsd = bigIntToSafeNumber(monthlySavingsBig);
  const projectedMonthlySavingsUsd = microUsdToUsd(monthlySavingsBig);

  return {
    stabilityScore,
    grade,
    estimatedPrefixTokens,
    cacheMinTokensThreshold: CACHE_MIN_TOKENS_THRESHOLD,
    ephemeralTtlThresholdSec: EPHEMERAL_CACHE_TTL_SEC,
    baselineHitRatePct,
    projectedHitRatePct,
    projectedHitRateLiftPct,
    projectedMonthlySavingsMicroUsd,
    projectedMonthlySavingsUsd,
    savingsAssumptions: {
      monthlyRequests,
      model: pricing.model,
      pricingSource: pricing.pricingSource,
      inputMicroUsdPer1k: bigIntToSafeNumber(pricing.inputMicroUsdPer1k),
      cacheReadMicroUsdPer1k: bigIntToSafeNumber(
        pricing.cacheReadMicroUsdPer1k,
      ),
    },
    findings,
    reorderedPrefixPlan,
    analyzedAt: now.toISOString(),
  };
}

// ── Ledger Report Aggregation & Pricing Helpers ──────────────────────────────

/**
 * Provider-standard prompt-cache read price multiplier when a model has an
 * `inputMicroUsdPer1k` configured without an explicit `cacheReadMicroUsdPer1k`.
 */
function defaultCacheReadMultiplierPct(
  providerId: string,
  model: string,
): bigint {
  const combined = `${providerId}/${model}`.toLowerCase();
  if (
    combined.includes("anthropic") ||
    combined.includes("claude") ||
    combined.includes("deepseek")
  ) {
    return 10n; // 90% cache-read discount
  }
  if (combined.includes("gemini") || combined.includes("google")) {
    return 25n; // 75% cache-read discount
  }
  return 50n; // 50% conservative cache-read discount (OpenAI / Qwen / others)
}

export function resolveModelCachePricing(params: {
  providerId: string;
  model: string;
  priceBook: PriceBook;
  priceSourceByComposite?: ReadonlyMap<string, PromptCachePricingSource>;
  priceSourceByModel?: ReadonlyMap<string, PromptCachePricingSource>;
}): ResolvedModelCachePricing {
  const {
    providerId,
    model,
    priceBook,
    priceSourceByComposite,
    priceSourceByModel,
  } = params;

  const cleanProvider = providerId.trim();
  const cleanModel = model.trim();
  const lookupKey = cleanProvider
    ? `${cleanProvider}/${cleanModel}`
    : cleanModel;
  const dbPrice: ModelPrice | undefined = lookupModelPrice(
    priceBook,
    lookupKey,
  );
  const bundled: BundledModelCatalogEntry | null = matchBundledModel(lookupKey);

  if (dbPrice) {
    const compositeKey = `${cleanProvider}\u0000${cleanModel}`;
    const pricingSource: PromptCachePricingSource =
      priceSourceByComposite?.get(compositeKey) ??
      priceSourceByModel?.get(cleanModel) ??
      "model_price_table";

    const inputRate = dbPrice.inputMicroUsdPer1k;
    let cacheReadRate: bigint;
    if (
      dbPrice.cacheReadMicroUsdPer1k !== undefined &&
      dbPrice.cacheReadMicroUsdPer1k !== null
    ) {
      cacheReadRate = dbPrice.cacheReadMicroUsdPer1k;
    } else if (
      bundled &&
      bundled.promptCacheSupported &&
      bundled.defaultCacheReadMicroUsdPer1M !== null &&
      bundled.defaultInputMicroUsdPer1M > 0
    ) {
      cacheReadRate =
        (inputRate * BigInt(bundled.defaultCacheReadMicroUsdPer1M)) /
        BigInt(bundled.defaultInputMicroUsdPer1M);
    } else if (bundled && !bundled.promptCacheSupported) {
      cacheReadRate = inputRate;
    } else {
      cacheReadRate =
        (inputRate * defaultCacheReadMultiplierPct(cleanProvider, cleanModel)) /
        100n;
    }

    const promptCacheSupported = bundled ? bundled.promptCacheSupported : true;
    return {
      pricingSource,
      promptCacheSupported,
      inputMicroUsdPer1k: inputRate,
      cacheReadMicroUsdPer1k:
        cacheReadRate <= inputRate ? cacheReadRate : inputRate,
    };
  }

  if (bundled) {
    const inputRate = BigInt(
      Math.round(bundled.defaultInputMicroUsdPer1M / 1000),
    );
    const cacheReadRate =
      bundled.promptCacheSupported &&
      bundled.defaultCacheReadMicroUsdPer1M !== null
        ? BigInt(Math.round(bundled.defaultCacheReadMicroUsdPer1M / 1000))
        : inputRate;
    return {
      pricingSource: "bundled_catalog",
      promptCacheSupported: bundled.promptCacheSupported,
      inputMicroUsdPer1k: inputRate,
      cacheReadMicroUsdPer1k:
        cacheReadRate <= inputRate ? cacheReadRate : inputRate,
    };
  }

  return {
    pricingSource: "unpriced",
    promptCacheSupported: true,
    inputMicroUsdPer1k: 0n,
    cacheReadMicroUsdPer1k: 0n,
  };
}

export function classifyCacheHealthGrade(
  cacheHitRatio: number,
  totalInputTokens: number,
  promptCacheSupported: boolean,
): PromptCacheHealthGrade {
  if (!promptCacheSupported || totalInputTokens <= 0) {
    return "unsupported";
  }
  if (cacheHitRatio >= 0.65) return "optimal";
  if (cacheHitRatio >= 0.35) return "moderate";
  if (cacheHitRatio >= 0.1) return "low";
  return "cold";
}

export function computeCacheSavingsAndMissedMicroUsd(params: {
  totalInputTokens: number;
  cacheReadTokens: number;
  inputMicroUsdPer1k: bigint;
  cacheReadMicroUsdPer1k: bigint;
  promptCacheSupported: boolean;
  targetCacheHitRatio?: number;
}): {
  cacheSavingsMicroUsd: bigint;
  missedSavingsMicroUsd: bigint;
} {
  const safeInput = toNonNegativeInt(params.totalInputTokens);
  const safeCached = Math.min(
    safeInput,
    toNonNegativeInt(params.cacheReadTokens),
  );
  const safeUncached = Math.max(0, safeInput - safeCached);
  const { inputMicroUsdPer1k, cacheReadMicroUsdPer1k, promptCacheSupported } =
    params;

  if (safeInput <= 0 || inputMicroUsdPer1k <= cacheReadMicroUsdPer1k) {
    return { cacheSavingsMicroUsd: 0n, missedSavingsMicroUsd: 0n };
  }

  const baselineInputCost = ceilDiv1000(BigInt(safeInput) * inputMicroUsdPer1k);
  const actualInputCost = ceilDiv1000(
    BigInt(safeUncached) * inputMicroUsdPer1k +
      BigInt(safeCached) * cacheReadMicroUsdPer1k,
  );
  const cacheSavingsMicroUsd =
    baselineInputCost > actualInputCost
      ? baselineInputCost - actualInputCost
      : 0n;

  if (!promptCacheSupported) {
    return { cacheSavingsMicroUsd, missedSavingsMicroUsd: 0n };
  }

  const targetRatio =
    params.targetCacheHitRatio ?? DEFAULT_TARGET_CACHE_HIT_RATIO;
  const targetCached = Math.floor(safeInput * targetRatio);
  const missedCachedTokens = Math.max(0, targetCached - safeCached);
  const discountPer1k = inputMicroUsdPer1k - cacheReadMicroUsdPer1k;
  const missedSavingsMicroUsd =
    missedCachedTokens > 0
      ? ceilDiv1000(BigInt(missedCachedTokens) * discountPer1k)
      : 0n;

  return { cacheSavingsMicroUsd, missedSavingsMicroUsd };
}

export function buildEmptyPromptCacheReport(params: {
  windowDays: number;
  windowStart: Date;
  windowEnd: Date;
  generatedAt: Date;
  degraded?: boolean;
  degradedReason?: string | null;
}): PromptCacheReportResponseDto {
  return {
    windowDays: params.windowDays,
    windowStart: params.windowStart.toISOString(),
    windowEnd: params.windowEnd.toISOString(),
    generatedAt: params.generatedAt.toISOString(),
    degraded: Boolean(params.degraded),
    degradedReason: params.degradedReason
      ? scrubInlineSnippet(params.degradedReason, 240)
      : null,
    summary: {
      totalCalls: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      cacheReadTokens: 0,
      uncachedInputTokens: 0,
      cacheHitRatio: 0,
      cacheHitRatePct: 0,
      targetCacheHitRatio: DEFAULT_TARGET_CACHE_HIT_RATIO,
      targetCacheHitRatePct: ratioToPct(DEFAULT_TARGET_CACHE_HIT_RATIO),
      cacheSavingsMicroUsd: 0,
      cacheSavingsUsd: 0,
      missedSavingsMicroUsd: 0,
      missedSavingsUsd: 0,
      estimatedMonthlyMissedSavingsMicroUsd: 0,
      estimatedMonthlyMissedSavingsUsd: 0,
      unpricedModelCount: 0,
      healthGrade: "unsupported",
    },
    byProvider: [],
    byModel: [],
    recommendations: [],
  };
}

export function buildPromptCacheReport(
  input: BuildPromptCacheReportInput,
): PromptCacheReportResponseDto {
  if (input.degraded || input.rows.length === 0) {
    return buildEmptyPromptCacheReport({
      windowDays: input.windowDays,
      windowStart: input.windowStart,
      windowEnd: input.windowEnd,
      generatedAt: input.generatedAt,
      degraded: input.degraded,
      degradedReason: input.degradedReason,
    });
  }

  let totalCalls = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheSavingsBig = 0n;
  let totalMissedSavingsBig = 0n;
  let unpricedModelCount = 0;
  let anyCacheSupported = false;

  const byModel: PromptCacheModelBreakdownDto[] = [];
  const providerAcc = new Map<
    string,
    {
      providerId: string;
      totalCalls: number;
      totalInputTokens: number;
      totalOutputTokens: number;
      cacheReadTokens: number;
      cacheSavingsBig: bigint;
      missedSavingsBig: bigint;
      modelsCount: number;
      anyCacheSupported: boolean;
    }
  >();

  for (const row of input.rows) {
    const providerId = String(row.providerId ?? "").trim() || "unknown";
    const model = String(row.model ?? "").trim() || "unknown";
    const calls = toNonNegativeInt(row.totalCalls);
    const tokensIn = toNonNegativeInt(row.totalInputTokens);
    const tokensOut = toNonNegativeInt(row.totalOutputTokens);
    const cacheRead = Math.min(tokensIn, toNonNegativeInt(row.cacheReadTokens));
    const uncachedIn = Math.max(0, tokensIn - cacheRead);

    const pricing = resolveModelCachePricing({
      providerId,
      model,
      priceBook: input.priceBook,
      priceSourceByComposite: input.priceSourceByComposite,
      priceSourceByModel: input.priceSourceByModel,
    });

    if (pricing.pricingSource === "unpriced") {
      unpricedModelCount += 1;
    }
    if (pricing.promptCacheSupported) {
      anyCacheSupported = true;
    }

    const { cacheSavingsMicroUsd, missedSavingsMicroUsd } =
      computeCacheSavingsAndMissedMicroUsd({
        totalInputTokens: tokensIn,
        cacheReadTokens: cacheRead,
        inputMicroUsdPer1k: pricing.inputMicroUsdPer1k,
        cacheReadMicroUsdPer1k: pricing.cacheReadMicroUsdPer1k,
        promptCacheSupported: pricing.promptCacheSupported,
      });

    const hitRatio = calcCacheHitRate(cacheRead, tokensIn);
    const healthGrade = classifyCacheHealthGrade(
      hitRatio,
      tokensIn,
      pricing.promptCacheSupported,
    );

    byModel.push({
      providerId,
      model,
      totalCalls: calls,
      totalInputTokens: tokensIn,
      totalOutputTokens: tokensOut,
      cacheReadTokens: cacheRead,
      uncachedInputTokens: uncachedIn,
      cacheHitRatio: hitRatio,
      cacheHitRatePct: ratioToPct(hitRatio),
      cacheSavingsMicroUsd: bigIntToSafeNumber(cacheSavingsMicroUsd),
      cacheSavingsUsd: microUsdToUsd(cacheSavingsMicroUsd),
      missedSavingsMicroUsd: bigIntToSafeNumber(missedSavingsMicroUsd),
      missedSavingsUsd: microUsdToUsd(missedSavingsMicroUsd),
      pricingSource: pricing.pricingSource,
      promptCacheSupported: pricing.promptCacheSupported,
      healthGrade,
    });

    totalCalls += calls;
    totalInputTokens += tokensIn;
    totalOutputTokens += tokensOut;
    totalCacheReadTokens += cacheRead;
    totalCacheSavingsBig += cacheSavingsMicroUsd;
    totalMissedSavingsBig += missedSavingsMicroUsd;

    const existingProv = providerAcc.get(providerId);
    if (existingProv) {
      existingProv.totalCalls += calls;
      existingProv.totalInputTokens += tokensIn;
      existingProv.totalOutputTokens += tokensOut;
      existingProv.cacheReadTokens += cacheRead;
      existingProv.cacheSavingsBig += cacheSavingsMicroUsd;
      existingProv.missedSavingsBig += missedSavingsMicroUsd;
      existingProv.modelsCount += 1;
      existingProv.anyCacheSupported =
        existingProv.anyCacheSupported || pricing.promptCacheSupported;
    } else {
      providerAcc.set(providerId, {
        providerId,
        totalCalls: calls,
        totalInputTokens: tokensIn,
        totalOutputTokens: tokensOut,
        cacheReadTokens: cacheRead,
        cacheSavingsBig: cacheSavingsMicroUsd,
        missedSavingsBig: missedSavingsMicroUsd,
        modelsCount: 1,
        anyCacheSupported: pricing.promptCacheSupported,
      });
    }
  }

  byModel.sort(
    (a, b) =>
      b.missedSavingsMicroUsd - a.missedSavingsMicroUsd ||
      b.totalInputTokens - a.totalInputTokens ||
      compareAscii(a.providerId, b.providerId) ||
      compareAscii(a.model, b.model),
  );

  const byProvider: PromptCacheProviderBreakdownDto[] = [
    ...providerAcc.values(),
  ]
    .map((p) => {
      const hitRatio = calcCacheHitRate(p.cacheReadTokens, p.totalInputTokens);
      const uncachedIn = Math.max(0, p.totalInputTokens - p.cacheReadTokens);
      return {
        providerId: p.providerId,
        totalCalls: p.totalCalls,
        totalInputTokens: p.totalInputTokens,
        totalOutputTokens: p.totalOutputTokens,
        cacheReadTokens: p.cacheReadTokens,
        uncachedInputTokens: uncachedIn,
        cacheHitRatio: hitRatio,
        cacheHitRatePct: ratioToPct(hitRatio),
        cacheSavingsMicroUsd: bigIntToSafeNumber(p.cacheSavingsBig),
        cacheSavingsUsd: microUsdToUsd(p.cacheSavingsBig),
        missedSavingsMicroUsd: bigIntToSafeNumber(p.missedSavingsBig),
        missedSavingsUsd: microUsdToUsd(p.missedSavingsBig),
        modelsCount: p.modelsCount,
        healthGrade: classifyCacheHealthGrade(
          hitRatio,
          p.totalInputTokens,
          p.anyCacheSupported,
        ),
      };
    })
    .sort(
      (a, b) =>
        b.missedSavingsMicroUsd - a.missedSavingsMicroUsd ||
        b.totalInputTokens - a.totalInputTokens ||
        compareAscii(a.providerId, b.providerId),
    );

  const overallHitRatio = calcCacheHitRate(
    totalCacheReadTokens,
    totalInputTokens,
  );
  const totalUncachedInputTokens = Math.max(
    0,
    totalInputTokens - totalCacheReadTokens,
  );
  const monthlyMissedBig =
    input.windowDays > 0
      ? (totalMissedSavingsBig * 30n) / BigInt(input.windowDays)
      : 0n;

  const recommendations: string[] = [];
  if (totalInputTokens > 0 && overallHitRatio < 0.35 && anyCacheSupported) {
    recommendations.push(
      `Overall KV-cache hit rate is ${ratioToPct(overallHitRatio)}% (target ${ratioToPct(DEFAULT_TARGET_CACHE_HIT_RATIO)}%). Run POST /analyze-prefix on top system prompts to eliminate volatile timestamps, per-request IDs, and unsorted tool declarations.`,
    );
  }
  const topMissed = byModel.find(
    (m) =>
      m.promptCacheSupported &&
      m.missedSavingsMicroUsd > 0 &&
      m.cacheHitRatio < 0.5,
  );
  if (topMissed) {
    recommendations.push(
      `Highest missed-savings model is ${topMissed.providerId}/${topMissed.model} (${topMissed.cacheHitRatePct}% hit rate, ~$${topMissed.missedSavingsUsd.toFixed(4)} missed over ${input.windowDays}d). Stabilize its static prefix and keep inter-turn gaps under ${EPHEMERAL_CACHE_TTL_SEC}s.`,
    );
  }
  if (unpricedModelCount > 0) {
    recommendations.push(
      `${unpricedModelCount} model(s) lack configured pricing in model_prices; add input and cache-read rates to quantify exact USD savings.`,
    );
  }

  return {
    windowDays: input.windowDays,
    windowStart: input.windowStart.toISOString(),
    windowEnd: input.windowEnd.toISOString(),
    generatedAt: input.generatedAt.toISOString(),
    degraded: false,
    degradedReason: null,
    summary: {
      totalCalls,
      totalInputTokens,
      totalOutputTokens,
      cacheReadTokens: totalCacheReadTokens,
      uncachedInputTokens: totalUncachedInputTokens,
      cacheHitRatio: overallHitRatio,
      cacheHitRatePct: ratioToPct(overallHitRatio),
      targetCacheHitRatio: DEFAULT_TARGET_CACHE_HIT_RATIO,
      targetCacheHitRatePct: ratioToPct(DEFAULT_TARGET_CACHE_HIT_RATIO),
      cacheSavingsMicroUsd: bigIntToSafeNumber(totalCacheSavingsBig),
      cacheSavingsUsd: microUsdToUsd(totalCacheSavingsBig),
      missedSavingsMicroUsd: bigIntToSafeNumber(totalMissedSavingsBig),
      missedSavingsUsd: microUsdToUsd(totalMissedSavingsBig),
      estimatedMonthlyMissedSavingsMicroUsd:
        bigIntToSafeNumber(monthlyMissedBig),
      estimatedMonthlyMissedSavingsUsd: microUsdToUsd(monthlyMissedBig),
      unpricedModelCount,
      healthGrade: classifyCacheHealthGrade(
        overallHitRatio,
        totalInputTokens,
        anyCacheSupported,
      ),
    },
    byProvider,
    byModel,
    recommendations,
  };
}
