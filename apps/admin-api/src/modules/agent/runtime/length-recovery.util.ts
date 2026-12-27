import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";

export const DEFAULT_MAX_LENGTH_CONTINUATIONS = 2;
export const HARD_MAX_LENGTH_CONTINUATIONS = 2;
export const TAIL_ANCHOR_MAX_CHARS = 600;
export const DEFAULT_MIN_REMAINING_TOKEN_BUDGET = 256;
export const DEFAULT_MIN_REMAINING_WALL_CLOCK_MS = 5_000;

const SECRET_SCRUB_WINDOW_CHARS = 4_000;
const MAX_OVERLAP_SCAN_CHARS = 800;
const MIN_EXACT_OVERLAP_CHARS = 4;
const UNCONDITIONAL_OVERLAP_CHARS = 12;
const MIN_TRIMMED_OVERLAP_CHARS = 6;

const CLOSING_TAIL_TAG_RE = /<\/already_delivered_tail\s*>/gi;
const OPEN_FENCE_LINE_RE = /^([ \t]*)(`{3,}|~{3,})([^\r\n]*)$/;
const WORD_CHAR_RE = /[A-Za-z0-9_]/;

export type LengthRecoveryMode =
  "truncated_text" | "empty_reasoning_cutoff" | "truncated_tool_call";

export type LengthContinuationSkipReason =
  | "not_length_finish"
  | "max_continuations_reached"
  | "insufficient_token_budget"
  | "insufficient_wall_clock"
  | "no_recoverable_truncation";

export interface RawToolCallInput {
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: unknown;
  };
  name?: string;
  arguments?: unknown;
}

export interface TruncatedToolCallDiagnostic {
  index: number;
  id: string | null;
  name: string;
  reason: string;
  argumentsChars: number;
}

export interface PlanLengthContinuationInput {
  finishReason: string | null | undefined;
  replyContent: string | null | undefined;
  tokensOut?: number | null;
  rawToolCalls?: readonly RawToolCallInput[] | null;
  continuationsUsed: number;
  /** Defaults to 2; hard-capped at `<= 2`. */
  maxContinuations?: number;
  /** Remaining token budget for this session (`null`/`undefined` = unbounded). */
  remainingTokenBudget?: number | null;
  /** Remaining wall-clock milliseconds for this session (`null`/`undefined` = unbounded). */
  remainingWallClockMs?: number | null;
  /** Optional minimum remaining token budget threshold (default 256). */
  minRemainingTokenBudget?: number;
  /** Optional minimum remaining wall-clock threshold in ms (default 5000). */
  minRemainingWallClockMs?: number;
}

export interface LengthContinuationPlan {
  shouldContinue: boolean;
  mode: LengthRecoveryMode | null;
  skipReason: LengthContinuationSkipReason | null;
  /** 1-based ordinal of the continuation attempt when `shouldContinue` is true; otherwise 0. */
  continuationAttempt: number;
  /** Effective max continuations after clamping to `[0, 2]`. */
  maxContinuations: number;
  /** User-role recovery instruction message to inject when `shouldContinue` is true. */
  continuationPrompt: string | null;
  /** Secret-scrubbed `<= 600` char tail anchor (populated for `truncated_text`). */
  anchoredTail: string | null;
  /** Truncated or unparseable tool-call diagnostics (populated for `truncated_tool_call`). */
  truncatedToolCalls: TruncatedToolCallDiagnostic[];
  /** Whether the caller should merge the next text reply via `stitchContinuedReply`. */
  shouldStitchReply: boolean;
  /** Whether the caller must NOT execute `rawToolCalls` from the cut-off response. */
  suppressToolExecution: boolean;
}

function isLengthFinishReason(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "length" || normalized === "max_tokens";
}

function clampMaxContinuations(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return DEFAULT_MAX_LENGTH_CONTINUATIONS;
  }
  return Math.max(0, Math.min(HARD_MAX_LENGTH_CONTINUATIONS, Math.floor(raw)));
}

function sanitizeToolLabel(raw: string): string {
  const cleaned = sanitizeSecrets(raw, { maxLength: 80 })
    .replace(/[\r\n\t`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "<unnamed_tool>";
}

/**
 * Inspect tool calls returned alongside a length-truncated completion and
 * identify any entries with missing names, missing/empty arguments, or
 * unparseable / non-object JSON arguments.
 */
export function inspectTruncatedToolCalls(
  rawToolCalls: readonly RawToolCallInput[] | null | undefined,
): TruncatedToolCallDiagnostic[] {
  if (!Array.isArray(rawToolCalls) || rawToolCalls.length === 0) {
    return [];
  }

  const diagnostics: TruncatedToolCallDiagnostic[] = [];

  for (let idx = 0; idx < rawToolCalls.length; idx += 1) {
    const entry = rawToolCalls[idx];
    if (!entry || typeof entry !== "object") {
      diagnostics.push({
        index: idx,
        id: null,
        name: "<unnamed_tool>",
        reason: "malformed tool call entry",
        argumentsChars: 0,
      });
      continue;
    }

    const id =
      typeof entry.id === "string" && entry.id.trim().length > 0
        ? entry.id.trim()
        : null;
    const rawName =
      typeof entry.function?.name === "string"
        ? entry.function.name
        : typeof entry.name === "string"
          ? entry.name
          : "";
    const name = rawName.trim();
    const rawArgs =
      entry.function !== undefined && "arguments" in entry.function
        ? entry.function.arguments
        : entry.arguments;

    if (!name) {
      diagnostics.push({
        index: idx,
        id,
        name: "<unnamed_tool>",
        reason: "missing or truncated tool name",
        argumentsChars: typeof rawArgs === "string" ? rawArgs.length : 0,
      });
      continue;
    }

    if (rawArgs === undefined || rawArgs === null) {
      diagnostics.push({
        index: idx,
        id,
        name,
        reason: "missing tool call arguments",
        argumentsChars: 0,
      });
      continue;
    }

    if (typeof rawArgs === "string") {
      const trimmed = rawArgs.trim();
      if (trimmed.length === 0) {
        diagnostics.push({
          index: idx,
          id,
          name,
          reason: "empty tool call arguments under length cutoff",
          argumentsChars: 0,
        });
        continue;
      }
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          parsed === null ||
          typeof parsed !== "object" ||
          Array.isArray(parsed)
        ) {
          diagnostics.push({
            index: idx,
            id,
            name,
            reason: "tool call arguments did not parse to a JSON object",
            argumentsChars: rawArgs.length,
          });
        }
      } catch {
        diagnostics.push({
          index: idx,
          id,
          name,
          reason: "truncated or invalid JSON arguments",
          argumentsChars: rawArgs.length,
        });
      }
      continue;
    }

    if (typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
      diagnostics.push({
        index: idx,
        id,
        name,
        reason: "non-object tool call arguments",
        argumentsChars: 0,
      });
    }
  }

  return diagnostics;
}

/**
 * Scrub secrets FIRST and then anchor the last `<= 600` characters cleanly
 * (no split UTF-16 surrogate pairs, no split `[REDACTED]` token, no raw closing tag).
 */
export function buildAnchoredTail(replyText: string): string {
  if (!replyText) return "";

  const windowSlice =
    replyText.length > SECRET_SCRUB_WINDOW_CHARS
      ? replyText.slice(-SECRET_SCRUB_WINDOW_CHARS)
      : replyText;

  const scrubbed = sanitizeSecrets(windowSlice).replace(
    CLOSING_TAIL_TAG_RE,
    "<\\/already_delivered_tail>",
  );

  if (scrubbed.length <= TAIL_ANCHOR_MAX_CHARS) {
    return scrubbed;
  }

  let start = scrubbed.length - TAIL_ANCHOR_MAX_CHARS;

  // Avoid cutting right inside a `[REDACTED...]` placeholder.
  const lookbackStart = Math.max(0, start - 20);
  const lookback = scrubbed.slice(lookbackStart, start);
  const openRedacted = lookback.lastIndexOf("[REDACTED");
  if (openRedacted >= 0 && !lookback.slice(openRedacted).includes("]")) {
    const closeIdx = scrubbed.indexOf("]", start);
    if (closeIdx >= 0 && closeIdx + 1 < scrubbed.length) {
      start = closeIdx + 1;
    }
  }

  // Avoid starting on a UTF-16 low surrogate.
  const firstCode = scrubbed.charCodeAt(start);
  if (
    firstCode >= 0xdc00 &&
    firstCode <= 0xdfff &&
    start + 1 < scrubbed.length
  ) {
    start += 1;
  }

  return scrubbed.slice(start);
}

function buildTruncatedTextPrompt(anchoredTail: string): string {
  return [
    "Your previous response was cut off at the output token limit (`finish_reason: length`).",
    "Continue seamlessly from immediately after the already-delivered tail below.",
    "Do NOT repeat headings, introductions, or previously delivered text; resume directly at the cutoff point and cleanly close any open code blocks, lists, or tables.",
    "",
    "<already_delivered_tail>",
    anchoredTail,
    "</already_delivered_tail>",
  ].join("\n");
}

function buildEmptyReasoningCutoffPrompt(tokensOut: number): string {
  return [
    `Your previous turn hit the output token limit (\`finish_reason: length\`, ${tokensOut} output tokens) during internal reasoning before emitting any visible reply.`,
    "Retry with concise, bounded internal reasoning and output the direct actionable answer or next tool call immediately within the token limit.",
  ].join("\n");
}

function buildTruncatedToolCallPrompt(
  truncatedCalls: readonly TruncatedToolCallDiagnostic[],
): string {
  const listed = truncatedCalls
    .slice(0, 6)
    .map(
      (call) =>
        `- #${call.index + 1} \`${sanitizeToolLabel(call.name)}\` (${call.reason}, ${call.argumentsChars} chars)`,
    )
    .join("\n");

  return [
    "Your previous turn hit the output token limit (`finish_reason: length`) while emitting tool call arguments, so the following tool call(s) were truncated and NOT executed:",
    listed,
    "Recover by splitting large arguments into smaller incremental tool calls or shrinking verbose payloads (e.g. write smaller chunks, narrow filters, omit redundant fields), and emit valid complete JSON arguments.",
  ].join("\n");
}

function skipPlan(
  skipReason: LengthContinuationSkipReason,
  maxContinuations: number,
): LengthContinuationPlan {
  return {
    shouldContinue: false,
    mode: null,
    skipReason,
    continuationAttempt: 0,
    maxContinuations,
    continuationPrompt: null,
    anchoredTail: null,
    truncatedToolCalls: [],
    shouldStitchReply: false,
    suppressToolExecution: false,
  };
}

/**
 * Plan deterministic recovery when an LLM completion terminates with
 * `finishReason === "length"` (or `"max_tokens"`).
 *
 * Enforces `maxContinuations <= 2`, remaining token budget, and remaining
 * wall-clock budget across all three recovery modes:
 *  1. `truncated_tool_call` — cut-off/unparseable tool-call JSON arguments
 *  2. `empty_reasoning_cutoff` — empty visible content with `tokensOut > 0`
 *  3. `truncated_text` — partial text reply anchored with `<= 600` scrubbed chars
 */
export function planLengthContinuation(
  input: PlanLengthContinuationInput,
): LengthContinuationPlan {
  const maxContinuations = clampMaxContinuations(input.maxContinuations);

  if (!isLengthFinishReason(input.finishReason)) {
    return skipPlan("not_length_finish", maxContinuations);
  }

  const used =
    Number.isFinite(input.continuationsUsed) && input.continuationsUsed > 0
      ? Math.floor(input.continuationsUsed)
      : 0;
  if (used >= maxContinuations) {
    return skipPlan("max_continuations_reached", maxContinuations);
  }

  const minTokenBudget =
    input.minRemainingTokenBudget !== undefined &&
    Number.isFinite(input.minRemainingTokenBudget)
      ? Math.max(1, Math.floor(input.minRemainingTokenBudget))
      : DEFAULT_MIN_REMAINING_TOKEN_BUDGET;

  if (
    input.remainingTokenBudget !== undefined &&
    input.remainingTokenBudget !== null
  ) {
    if (
      !Number.isFinite(input.remainingTokenBudget) ||
      input.remainingTokenBudget < minTokenBudget
    ) {
      return skipPlan("insufficient_token_budget", maxContinuations);
    }
  }

  const minWallClockMs =
    input.minRemainingWallClockMs !== undefined &&
    Number.isFinite(input.minRemainingWallClockMs)
      ? Math.max(1, Math.floor(input.minRemainingWallClockMs))
      : DEFAULT_MIN_REMAINING_WALL_CLOCK_MS;

  if (
    input.remainingWallClockMs !== undefined &&
    input.remainingWallClockMs !== null
  ) {
    if (
      !Number.isFinite(input.remainingWallClockMs) ||
      input.remainingWallClockMs < minWallClockMs
    ) {
      return skipPlan("insufficient_wall_clock", maxContinuations);
    }
  }

  const attempt = used + 1;
  const hasRawToolCalls =
    Array.isArray(input.rawToolCalls) && input.rawToolCalls.length > 0;

  // Mode 1: Truncated / unparseable tool call JSON under finishReason="length"
  if (hasRawToolCalls) {
    const truncatedCalls = inspectTruncatedToolCalls(input.rawToolCalls);
    if (truncatedCalls.length > 0) {
      return {
        shouldContinue: true,
        mode: "truncated_tool_call",
        skipReason: null,
        continuationAttempt: attempt,
        maxContinuations,
        continuationPrompt: buildTruncatedToolCallPrompt(truncatedCalls),
        anchoredTail: null,
        truncatedToolCalls: truncatedCalls,
        shouldStitchReply: false,
        suppressToolExecution: true,
      };
    }
    // Every emitted tool call parsed cleanly; let normal tool execution proceed.
    return skipPlan("no_recoverable_truncation", maxContinuations);
  }

  const replyText =
    typeof input.replyContent === "string" ? input.replyContent : "";
  const tokensOut =
    typeof input.tokensOut === "number" && Number.isFinite(input.tokensOut)
      ? Math.max(0, Math.floor(input.tokensOut))
      : 0;

  // Mode 2: Empty visible reply after spending output tokens on reasoning
  if (replyText.trim().length === 0) {
    if (tokensOut > 0) {
      return {
        shouldContinue: true,
        mode: "empty_reasoning_cutoff",
        skipReason: null,
        continuationAttempt: attempt,
        maxContinuations,
        continuationPrompt: buildEmptyReasoningCutoffPrompt(tokensOut),
        anchoredTail: null,
        truncatedToolCalls: [],
        shouldStitchReply: false,
        suppressToolExecution: false,
      };
    }
    return skipPlan("no_recoverable_truncation", maxContinuations);
  }

  // Mode 3: Truncated visible text -> anchor <= 600 scrubbed chars
  const anchoredTail = buildAnchoredTail(replyText);
  return {
    shouldContinue: true,
    mode: "truncated_text",
    skipReason: null,
    continuationAttempt: attempt,
    maxContinuations,
    continuationPrompt: buildTruncatedTextPrompt(anchoredTail),
    anchoredTail,
    truncatedToolCalls: [],
    shouldStitchReply: true,
    suppressToolExecution: false,
  };
}

function detectUnclosedCodeFence(text: string): {
  markerChar: string;
  markerLen: number;
  language: string;
} | null {
  const lines = text.split(/\r?\n/);
  let open: { markerChar: string; markerLen: number; language: string } | null =
    null;

  for (const line of lines) {
    const match = OPEN_FENCE_LINE_RE.exec(line);
    if (!match) continue;
    const fence = match[2];
    const rest = match[3].trim();
    const markerChar = fence[0];
    const markerLen = fence.length;

    if (!open) {
      const lang = rest.split(/\s+/)[0]?.toLowerCase() ?? "";
      open = { markerChar, markerLen, language: lang };
    } else if (
      markerChar === open.markerChar &&
      markerLen >= open.markerLen &&
      rest.length === 0
    ) {
      open = null;
    }
  }

  return open;
}

function stripRedundantOpeningFence(
  previousText: string,
  continuationText: string,
): string {
  const openFence = detectUnclosedCodeFence(previousText);
  if (!openFence || !openFence.language) {
    return continuationText;
  }

  const trimmedLead = continuationText.replace(/^\r?\n/, "");
  const firstNewline = trimmedLead.indexOf("\n");
  if (firstNewline < 0) return continuationText;

  const firstLine = trimmedLead.slice(0, firstNewline).replace(/\r$/, "");
  const match = OPEN_FENCE_LINE_RE.exec(firstLine);
  if (!match) return continuationText;

  const fenceChar = match[2][0];
  const fenceLang = (match[3].trim().split(/\s+/)[0] ?? "").toLowerCase();
  if (fenceChar !== openFence.markerChar || fenceLang !== openFence.language) {
    return continuationText;
  }

  const remainder = trimmedLead.slice(firstNewline + 1);
  // Only strip if the remainder later contains a closing fence (never strip a closing fence).
  const hasClosingFence = remainder.split(/\r?\n/).some((line) => {
    const m = OPEN_FENCE_LINE_RE.exec(line);
    return Boolean(
      m &&
      m[2][0] === openFence.markerChar &&
      m[2].length >= openFence.markerLen &&
      m[3].trim().length === 0,
    );
  });

  if (!hasClosingFence) {
    return continuationText;
  }

  return previousText.endsWith("\n") ? remainder : `\n${remainder}`;
}

function isWordBoundaryBefore(text: string, index: number): boolean {
  if (index <= 0) return true;
  const prevChar = text[index - 1];
  const currChar = text[index];
  return !WORD_CHAR_RE.test(prevChar) || !WORD_CHAR_RE.test(currChar);
}

function findExactBoundaryOverlap(
  previousText: string,
  continuationText: string,
  minOverlapChars: number,
): number {
  const maxLen = Math.min(
    previousText.length,
    continuationText.length,
    MAX_OVERLAP_SCAN_CHARS,
  );
  if (maxLen < minOverlapChars) return 0;

  for (let len = maxLen; len >= minOverlapChars; len -= 1) {
    const startIdx = previousText.length - len;
    if (!continuationText.startsWith(previousText.slice(startIdx))) {
      continue;
    }

    const candidate = previousText.slice(startIdx);
    // Reject purely whitespace overlaps so blank lines aren't silently collapsed.
    if (candidate.trim().length === 0) {
      continue;
    }

    const coversWholeSegment =
      len === previousText.length || len === continuationText.length;

    if (
      len >= UNCONDITIONAL_OVERLAP_CHARS ||
      coversWholeSegment ||
      isWordBoundaryBefore(previousText, startIdx)
    ) {
      return len;
    }
  }

  return 0;
}

/**
 * Pure helper that joins a length-truncated reply and its continuation while
 * deduplicating accidental boundary overlap (exact suffix/prefix repetition,
 * newline-prefixed repeated tail lines, or duplicated opening code fences).
 */
export function stitchContinuedReply(
  previousText: string,
  continuationText: string,
): string {
  const prev = previousText ?? "";
  const rawCont = continuationText ?? "";

  if (!prev) return rawCont;
  if (!rawCont) return prev;

  const cont = stripRedundantOpeningFence(prev, rawCont);

  // 1. Direct exact suffix/prefix overlap
  const exactOverlap = findExactBoundaryOverlap(
    prev,
    cont,
    MIN_EXACT_OVERLAP_CHARS,
  );
  if (exactOverlap > 0) {
    return prev + cont.slice(exactOverlap);
  }

  // 2. Whitespace-trimmed boundary overlap (e.g. trailing newline in prev or
  // leading newline/spaces before a repeated tail sentence in continuation).
  const prevTrimEnd = prev.trimEnd();
  const contTrimStart = cont.trimStart();
  if (
    (prevTrimEnd.length !== prev.length ||
      contTrimStart.length !== cont.length) &&
    prevTrimEnd.length > 0 &&
    contTrimStart.length > 0
  ) {
    const trimmedOverlap = findExactBoundaryOverlap(
      prevTrimEnd,
      contTrimStart,
      MIN_TRIMMED_OVERLAP_CHARS,
    );
    if (trimmedOverlap > 0) {
      return prevTrimEnd + contTrimStart.slice(trimmedOverlap);
    }
  }

  return prev + cont;
}
