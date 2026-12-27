/**
 * Streaming degenerate-loop guard for upstream LLM responses.
 *
 * Monitors incremental text, reasoning, and tool-call argument chunks with
 * bounded O(1) memory per channel and aborts early with a typed
 * `LlmStreamDegenerateLoopError` (`code = "LLM_STREAM_DEGENERATE_LOOP"`) before
 * runaway repetition burns thousands of output tokens.
 *
 * Detection rules:
 *  (a) Exact cyclic repetition: period 4..120 chars repeated >= 6 consecutive
 *      times AND covering at least `minCyclicSpanChars` (default 192) total
 *      characters (excluding pure whitespace, JSON-escaped whitespace up to
 *      `maxConsecutiveWhitespace`, and short formatting/divider or repetitive
 *      literal/separator runs up to `borderRunawayChars` so legitimate JSON
 *      arrays, SQL placeholders, Markdown tables, hex zeros, and Base64 blocks
 *      do not false-positive).
 *  (b) Whitespace / blank-token runaway: >= 512 consecutive whitespace chars.
 *  (c) Repeated identical lines: >= 8 consecutive identical non-empty lines.
 *
 * Zero external dependencies.
 */

export const LLM_STREAM_DEGENERATE_LOOP_CODE =
  "LLM_STREAM_DEGENERATE_LOOP" as const;

export const DEFAULT_CYCLIC_MIN_PERIOD = 4;
export const DEFAULT_CYCLIC_MAX_PERIOD = 120;
export const DEFAULT_CYCLIC_MIN_REPEATS = 6;
/** Minimum total repeated span in characters before cyclic repetition triggers. */
export const DEFAULT_MIN_CYCLIC_SPAN_CHARS = 192;
export const DEFAULT_MAX_CONSECUTIVE_WHITESPACE = 512;
export const DEFAULT_MIN_REPEATED_LINES = 8;
/** Minimum total repeated length before pure border/divider or repetitive literal runs trigger. */
export const DEFAULT_BORDER_RUNAWAY_CHARS = 240;

const MAX_TRACKED_STREAMS = 64;
const MAX_PENDING_LINE_CHARS = 8_192;
const PURE_WHITESPACE_RE = /^\s+$/;
/** JSON-escaped whitespace sequences (e.g. `\n\n\n`, `\r\n`, `\t`) governed by `maxConsecutiveWhitespace`. */
const JSON_ESCAPED_WHITESPACE_RE = /^(?:\\[nrt]|\s)+$/;
/**
 * Formatting/table divider characters common in code comment banners, ASCII
 * boxes, and Markdown table separators (e.g. `| --- |`, `===`, `---`, `+---+`).
 */
const PURE_BORDER_OR_DIVIDER_RE = /^[-\s=|_:+*~.#/\\]+$/;
/** Base64 zero/padding runs (e.g. `AAAA...`, `====`) exempt up to `borderRunawayChars`. */
const BASE64_ZERO_OR_PADDING_RE = /^[A=]+$/;
/**
 * Repetitive structured-data literal/separator runs common in legitimate JSON
 * arrays (`0, `, `null, `, `"", `), SQL placeholders (`?, `), hex zero blocks,
 * and Markdown table cells (`| N/A |`), exempt up to `borderRunawayChars`.
 */
const REPETITIVE_LITERAL_OR_SEPARATOR_RE =
  /^(?:0+|null|none|nil|n\/a|true|false|""|''|\?|[-\s=|_:+*~.#/\\,;'"`[\]{}()])+$/i;

export type DegenerateLoopReason =
  "cyclic_repetition" | "whitespace_runaway" | "repeated_lines";

export type DegenerateLoopChannel = "text" | "reasoning" | "tool_args";

export interface DegenerateLoopDetails {
  reason: DegenerateLoopReason;
  channel: DegenerateLoopChannel;
  period?: number;
  repeatCount: number;
  samplePreview?: string;
  totalCharsObserved: number;
}

export class LlmStreamDegenerateLoopError extends Error {
  readonly code = LLM_STREAM_DEGENERATE_LOOP_CODE;
  readonly reason: DegenerateLoopReason;
  readonly channel: DegenerateLoopChannel;
  readonly period?: number;
  readonly repeatCount: number;
  readonly samplePreview?: string;
  readonly totalCharsObserved: number;

  constructor(details: DegenerateLoopDetails, message?: string) {
    const fallbackMsg = formatDefaultErrorMessage(details);
    super(message ?? fallbackMsg);
    this.name = "LlmStreamDegenerateLoopError";
    this.reason = details.reason;
    this.channel = details.channel;
    if (details.period !== undefined) {
      this.period = details.period;
    }
    this.repeatCount = details.repeatCount;
    if (details.samplePreview !== undefined) {
      this.samplePreview = details.samplePreview;
    }
    this.totalCharsObserved = details.totalCharsObserved;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isLlmStreamDegenerateLoopError(
  err: unknown,
): err is LlmStreamDegenerateLoopError {
  if (err instanceof LlmStreamDegenerateLoopError) return true;
  if (!err || typeof err !== "object") return false;
  const e = err as Record<string, unknown>;
  return (
    e.code === LLM_STREAM_DEGENERATE_LOOP_CODE &&
    typeof e.reason === "string" &&
    typeof e.channel === "string" &&
    typeof e.repeatCount === "number"
  );
}

export interface StreamDegenerateLoopOptions {
  /** Disable detection completely when false (default: true). */
  enabled?: boolean;
  /** Minimum cyclic period in characters (default: 4). */
  minCyclicPeriod?: number;
  /** Maximum cyclic period in characters (default: 120). */
  maxCyclicPeriod?: number;
  /** Minimum consecutive cyclic repetitions required to trigger (default: 6). */
  minCyclicRepeats?: number;
  /** Minimum total repeated span in characters before cyclic repetition triggers (default: 192). */
  minCyclicSpanChars?: number;
  /** Consecutive whitespace characters required to trigger (default: 512). */
  maxConsecutiveWhitespace?: number;
  /** Consecutive identical non-empty lines required to trigger (default: 8). */
  minRepeatedLines?: number;
  /** Minimum repeated span for pure divider/border units (default: 240). */
  borderRunawayChars?: number;
  /** Optional notification callback invoked right before throwing. */
  onDetected?: (err: LlmStreamDegenerateLoopError) => void;
}

interface ChannelState {
  rollingWindow: string;
  consecutiveWhitespace: number;
  pendingLine: string;
  pendingLineOverflowed: boolean;
  lastNonEmptyLine: string | null;
  consecutiveIdenticalLines: number;
  totalCharsObserved: number;
}

function formatDefaultErrorMessage(details: DegenerateLoopDetails): string {
  switch (details.reason) {
    case "cyclic_repetition":
      return (
        `LLM stream degenerate loop detected on channel "${details.channel}": ` +
        `cyclic repetition (period=${details.period ?? 0}, repeats=${details.repeatCount})`
      );
    case "whitespace_runaway":
      return (
        `LLM stream degenerate loop detected on channel "${details.channel}": ` +
        `whitespace runaway (${details.repeatCount} consecutive whitespace chars)`
      );
    case "repeated_lines":
      return (
        `LLM stream degenerate loop detected on channel "${details.channel}": ` +
        `repeated identical lines (${details.repeatCount} consecutive lines)`
      );
  }
}

function makePreview(raw: string, maxLen = 80): string {
  const escaped = raw
    .replace(/\\/g, "\\\\")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return escaped.length > maxLen ? `${escaped.slice(0, maxLen)}...` : escaped;
}

function isWhitespaceCharCode(code: number): boolean {
  return (
    code === 32 || // space
    code === 9 || // \t
    code === 10 || // \n
    code === 13 || // \r
    code === 11 || // \v
    code === 12 || // \f
    code === 0x00a0 || // nbsp
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function clampPositiveInt(
  value: number | undefined,
  fallback: number,
  min = 1,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.floor(value));
}

function isJsonEscapedWhitespaceUnit(unit: string): boolean {
  if (JSON_ESCAPED_WHITESPACE_RE.test(unit)) return true;
  // Handle cyclic phase rotation landing right after `\` (e.g. `n\n\`).
  if (unit.length >= 2 && unit.endsWith("\\")) {
    return JSON_ESCAPED_WHITESPACE_RE.test(`\\${unit.slice(0, -1)}`);
  }
  return false;
}

function isRepetitiveLiteralOrSeparatorUnit(unit: string): boolean {
  if (
    PURE_BORDER_OR_DIVIDER_RE.test(unit) ||
    BASE64_ZERO_OR_PADDING_RE.test(unit) ||
    REPETITIVE_LITERAL_OR_SEPARATOR_RE.test(unit)
  ) {
    return true;
  }
  // Check cyclic rotations aligned to separator-to-token boundaries so scan
  // positions landing mid-token (e.g. `ll, nu` from `null, ` or `A | N/` from
  // `| N/A `) are consistently recognized.
  for (let i = 1; i < unit.length; i += 1) {
    const prev = unit.charCodeAt(i - 1);
    const curr = unit.charCodeAt(i);
    const prevIsSep =
      prev === 32 ||
      prev === 9 ||
      prev === 10 ||
      prev === 13 ||
      prev === 44 || // ,
      prev === 124 || // |
      prev === 59; // ;
    const currIsSep =
      curr === 32 ||
      curr === 9 ||
      curr === 10 ||
      curr === 13 ||
      curr === 44 ||
      curr === 124 ||
      curr === 59;
    if (prevIsSep && !currIsSep) {
      const rotated = unit.slice(i) + unit.slice(0, i);
      if (REPETITIVE_LITERAL_OR_SEPARATOR_RE.test(rotated)) {
        return true;
      }
    }
  }
  return false;
}

function createEmptyChannelState(): ChannelState {
  return {
    rollingWindow: "",
    consecutiveWhitespace: 0,
    pendingLine: "",
    pendingLineOverflowed: false,
    lastNonEmptyLine: null,
    consecutiveIdenticalLines: 0,
    totalCharsObserved: 0,
  };
}

/**
 * Stateful streaming degenerate-loop detector with isolated per-channel state.
 */
export class StreamDegenerateLoopDetector {
  private readonly enabled: boolean;
  private readonly minCyclicPeriod: number;
  private readonly maxCyclicPeriod: number;
  private readonly minCyclicRepeats: number;
  private readonly minCyclicSpanChars: number;
  private readonly maxConsecutiveWhitespace: number;
  private readonly minRepeatedLines: number;
  private readonly borderRunawayChars: number;
  private readonly keepWindowSize: number;
  private readonly onDetected?: (err: LlmStreamDegenerateLoopError) => void;

  private readonly channels = new Map<string, ChannelState>();
  private lastError: LlmStreamDegenerateLoopError | null = null;

  constructor(options: StreamDegenerateLoopOptions = {}) {
    this.enabled = options.enabled !== false;
    this.minCyclicPeriod = clampPositiveInt(
      options.minCyclicPeriod,
      DEFAULT_CYCLIC_MIN_PERIOD,
      1,
    );
    this.maxCyclicPeriod = Math.max(
      this.minCyclicPeriod,
      clampPositiveInt(options.maxCyclicPeriod, DEFAULT_CYCLIC_MAX_PERIOD, 1),
    );
    this.minCyclicRepeats = clampPositiveInt(
      options.minCyclicRepeats,
      DEFAULT_CYCLIC_MIN_REPEATS,
      2,
    );
    this.minCyclicSpanChars = clampPositiveInt(
      options.minCyclicSpanChars,
      DEFAULT_MIN_CYCLIC_SPAN_CHARS,
      1,
    );
    this.maxConsecutiveWhitespace = clampPositiveInt(
      options.maxConsecutiveWhitespace,
      DEFAULT_MAX_CONSECUTIVE_WHITESPACE,
      1,
    );
    this.minRepeatedLines = clampPositiveInt(
      options.minRepeatedLines,
      DEFAULT_MIN_REPEATED_LINES,
      2,
    );
    this.borderRunawayChars = clampPositiveInt(
      options.borderRunawayChars,
      DEFAULT_BORDER_RUNAWAY_CHARS,
      1,
    );
    this.keepWindowSize = Math.max(
      1_024,
      this.maxCyclicPeriod * this.minCyclicRepeats + 256,
      this.minCyclicSpanChars + this.maxCyclicPeriod,
      this.borderRunawayChars + this.maxCyclicPeriod,
      this.maxConsecutiveWhitespace + this.maxCyclicPeriod,
    );
    this.onDetected = options.onDetected;
  }

  get detected(): boolean {
    return this.lastError !== null;
  }

  get error(): LlmStreamDegenerateLoopError | null {
    return this.lastError;
  }

  /** Feed an assistant text chunk. Throws `LlmStreamDegenerateLoopError` on loop. */
  pushText(chunk: string): void {
    this.push("text", chunk);
  }

  /** Feed a reasoning / thinking chunk. Throws `LlmStreamDegenerateLoopError` on loop. */
  pushReasoning(chunk: string): void {
    this.push("reasoning", chunk);
  }

  /**
   * Feed a tool-call arguments chunk. Parallel tool calls are isolated by
   * `toolCallIndex` so interleaved arguments never cross-contaminate.
   */
  pushToolCallArgs(chunk: string, toolCallIndex = 0): void {
    const safeIdx =
      Number.isInteger(toolCallIndex) && toolCallIndex >= 0 ? toolCallIndex : 0;
    this.push("tool_args", chunk, `tool_args:${safeIdx}`);
  }

  /** Feed a chunk into the specified logical channel. */
  push(
    channel: DegenerateLoopChannel,
    chunk: string,
    streamKey?: string,
  ): void {
    if (!this.enabled || typeof chunk !== "string" || chunk.length === 0) {
      return;
    }

    const key = streamKey ?? channel;
    let state = this.channels.get(key);
    if (!state) {
      if (this.channels.size >= MAX_TRACKED_STREAMS) {
        const oldestKey = this.channels.keys().next().value;
        if (oldestKey !== undefined) {
          this.channels.delete(oldestKey);
        }
      }
      state = createEmptyChannelState();
      this.channels.set(key, state);
    }

    state.totalCharsObserved += chunk.length;

    // 1. Whitespace / blank-token runaway check (exact across chunk boundaries).
    this.checkWhitespaceRunaway(channel, state, chunk);

    // 2. Consecutive identical non-empty line check (exact across chunk boundaries).
    this.checkRepeatedLines(channel, state, chunk);

    // 3. Rolling exact cyclic repetition check.
    this.checkCyclicRepetition(channel, state, chunk);
  }

  /**
   * Flush trailing unterminated lines across all tracked channels (useful at
   * stream EOF to catch an Nth identical line without a trailing newline).
   */
  flush(): void {
    if (!this.enabled) return;
    for (const [key, state] of this.channels.entries()) {
      if (state.pendingLine.length === 0 && !state.pendingLineOverflowed) {
        continue;
      }
      const channel: DegenerateLoopChannel = key.startsWith("tool_args")
        ? "tool_args"
        : key === "reasoning"
          ? "reasoning"
          : "text";
      const line = state.pendingLineOverflowed ? null : state.pendingLine;
      state.pendingLine = "";
      state.pendingLineOverflowed = false;
      if (line !== null) {
        this.processCompletedLine(channel, state, line);
      } else {
        state.lastNonEmptyLine = null;
        state.consecutiveIdenticalLines = 0;
      }
    }
  }

  /** Reset all tracked channel buffers and error state. */
  reset(): void {
    this.channels.clear();
    this.lastError = null;
  }

  private trigger(details: DegenerateLoopDetails): never {
    const err = new LlmStreamDegenerateLoopError(details);
    this.lastError = err;
    try {
      this.onDetected?.(err);
    } catch {
      // Never allow an observer callback failure to mask the typed loop error.
    }
    throw err;
  }

  private checkWhitespaceRunaway(
    channel: DegenerateLoopChannel,
    state: ChannelState,
    chunk: string,
  ): void {
    for (let i = 0; i < chunk.length; i += 1) {
      if (isWhitespaceCharCode(chunk.charCodeAt(i))) {
        state.consecutiveWhitespace += 1;
        if (state.consecutiveWhitespace >= this.maxConsecutiveWhitespace) {
          this.trigger({
            reason: "whitespace_runaway",
            channel,
            repeatCount: state.consecutiveWhitespace,
            totalCharsObserved: state.totalCharsObserved,
          });
        }
      } else {
        state.consecutiveWhitespace = 0;
      }
    }
  }

  private checkRepeatedLines(
    channel: DegenerateLoopChannel,
    state: ChannelState,
    chunk: string,
  ): void {
    let start = 0;
    let nlIndex = chunk.indexOf("\n", start);

    while (nlIndex !== -1) {
      const segment = chunk.slice(start, nlIndex);
      if (state.pendingLineOverflowed) {
        // Very long single line (> MAX_PENDING_LINE_CHARS) cannot safely be
        // compared for exact equality; treat as distinct and reset.
        state.pendingLine = "";
        state.pendingLineOverflowed = false;
        state.lastNonEmptyLine = null;
        state.consecutiveIdenticalLines = 0;
      } else {
        const completed =
          state.pendingLine.length > 0 ? state.pendingLine + segment : segment;
        state.pendingLine = "";
        this.processCompletedLine(channel, state, completed);
      }
      start = nlIndex + 1;
      nlIndex = chunk.indexOf("\n", start);
    }

    if (start < chunk.length) {
      const remainder = chunk.slice(start);
      if (!state.pendingLineOverflowed) {
        if (
          state.pendingLine.length + remainder.length >
          MAX_PENDING_LINE_CHARS
        ) {
          state.pendingLine = "";
          state.pendingLineOverflowed = true;
        } else {
          state.pendingLine += remainder;
        }
      }
    }
  }

  private processCompletedLine(
    channel: DegenerateLoopChannel,
    state: ChannelState,
    rawLine: string,
  ): void {
    // Strip trailing CR and trailing spaces while preserving leading indentation
    // so deeply nested closing braces at different indentation levels stay distinct.
    const normalized = rawLine.replace(/\r$/, "").trimEnd();
    if (normalized.trim().length === 0) {
      state.lastNonEmptyLine = null;
      state.consecutiveIdenticalLines = 0;
      return;
    }

    if (normalized === state.lastNonEmptyLine) {
      state.consecutiveIdenticalLines += 1;
      if (state.consecutiveIdenticalLines >= this.minRepeatedLines) {
        this.trigger({
          reason: "repeated_lines",
          channel,
          repeatCount: state.consecutiveIdenticalLines,
          samplePreview: makePreview(normalized),
          totalCharsObserved: state.totalCharsObserved,
        });
      }
    } else {
      state.lastNonEmptyLine = normalized;
      state.consecutiveIdenticalLines = 1;
    }
  }

  private checkCyclicRepetition(
    channel: DegenerateLoopChannel,
    state: ChannelState,
    chunk: string,
  ): void {
    // Keep bounded rolling window while preserving enough lookback before slicing.
    if (state.rollingWindow.length > this.keepWindowSize * 2) {
      state.rollingWindow = state.rollingWindow.slice(-this.keepWindowSize);
    }

    const prevLen = state.rollingWindow.length;
    state.rollingWindow += chunk;
    const buf = state.rollingWindow;
    const minSpan = Math.max(
      this.minCyclicPeriod * this.minCyclicRepeats,
      this.minCyclicSpanChars,
    );
    if (buf.length < minSpan) {
      return;
    }

    const scanStart = Math.max(minSpan, prevLen + 1);
    for (let endPos = scanStart; endPos <= buf.length; endPos += 1) {
      const hit = this.detectCyclicAtEnd(buf, endPos);
      if (hit) {
        this.trigger({
          reason: "cyclic_repetition",
          channel,
          period: hit.period,
          repeatCount: hit.repeatCount,
          samplePreview: makePreview(hit.unit),
          totalCharsObserved: state.totalCharsObserved,
        });
      }
    }

    if (state.rollingWindow.length > this.keepWindowSize * 2) {
      state.rollingWindow = state.rollingWindow.slice(-this.keepWindowSize);
    }
  }

  private detectCyclicAtEnd(
    buf: string,
    endPos: number,
  ): { period: number; unit: string; repeatCount: number } | null {
    const maxP = Math.min(
      this.maxCyclicPeriod,
      Math.floor(endPos / this.minCyclicRepeats),
    );
    if (maxP < this.minCyclicPeriod) return null;

    const lastCode = buf.charCodeAt(endPos - 1);

    for (let p = this.minCyclicPeriod; p <= maxP; p += 1) {
      // Fast 2-point rejection before comparing full spans.
      if (buf.charCodeAt(endPos - 1 - p) !== lastCode) continue;
      if (buf.charCodeAt(endPos - 1 - 2 * p) !== lastCode) continue;

      const minTotalSpan = p * this.minCyclicRepeats;
      const spanStart = endPos - minTotalSpan;
      let matched = true;
      for (let offset = 0; offset < minTotalSpan - p; offset += 1) {
        if (
          buf.charCodeAt(spanStart + offset) !==
          buf.charCodeAt(spanStart + offset + p)
        ) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;

      const unit = buf.slice(endPos - p, endPos);

      // Pure whitespace is exclusively governed by the whitespace runaway rule.
      if (PURE_WHITESPACE_RE.test(unit)) {
        continue;
      }

      // Count full consecutive repetitions available in the rolling window.
      let repeatCount = this.minCyclicRepeats;
      let cursor = spanStart;
      while (cursor >= p) {
        let prevMatches = true;
        const nextStart = cursor - p;
        for (let offset = 0; offset < p; offset += 1) {
          if (
            buf.charCodeAt(nextStart + offset) !==
            buf.charCodeAt(endPos - p + offset)
          ) {
            prevMatches = false;
            break;
          }
        }
        if (!prevMatches) break;
        repeatCount += 1;
        cursor = nextStart;
      }

      const totalSpan = repeatCount * p;

      // Enforce minimum total repeated span so short structured-data sequences
      // (JSON arrays, SQL placeholders, hex/Base64 runs) do not false-positive.
      if (totalSpan < this.minCyclicSpanChars) {
        continue;
      }

      // JSON-escaped whitespace runs (`\n\n\n...`, `\r\n`, `\t`) share the
      // whitespace runaway threshold (`maxConsecutiveWhitespace`).
      if (
        isJsonEscapedWhitespaceUnit(unit) &&
        totalSpan < this.maxConsecutiveWhitespace
      ) {
        continue;
      }

      // Allow normal code comment banners, ASCII dividers, Markdown table
      // cells/separators, and repetitive literal/separator runs (zeros, nulls,
      // empty strings, `?, `, Base64 zero blocks) up to `borderRunawayChars`.
      if (
        isRepetitiveLiteralOrSeparatorUnit(unit) &&
        totalSpan < this.borderRunawayChars
      ) {
        continue;
      }

      return { period: p, unit, repeatCount };
    }

    return null;
  }
}

export function createStreamDegenerateLoopDetector(
  options?: StreamDegenerateLoopOptions,
): StreamDegenerateLoopDetector {
  return new StreamDegenerateLoopDetector(options);
}
