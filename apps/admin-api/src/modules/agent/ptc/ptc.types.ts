import type { AgentToolTier } from "../entities/agent-tool-call.entity";

/** Maximum UTF-8 byte length of a batch script accepted by the PTC sandbox. */
export const PTC_MAX_SCRIPT_BYTES = 16_384;

/** Inner tool call bounds (`1..25`, default `15`). */
export const PTC_MIN_INNER_CALLS = 1;
export const PTC_MAX_INNER_CALLS = 25;
export const PTC_DEFAULT_INNER_CALLS = 15;

/** Wall-clock timeout bounds in ms (`500..15000`, default `5000`). */
export const PTC_MIN_TIMEOUT_MS = 500;
export const PTC_MAX_TIMEOUT_MS = 15_000;
export const PTC_DEFAULT_TIMEOUT_MS = 5_000;
export const PTC_MIN_PER_CALL_TIMEOUT_MS = 100;

/** Console capture bounds (at most 50 lines and 8 KiB total). */
export const PTC_MAX_CONSOLE_LINES = 50;
export const PTC_MAX_CONSOLE_BYTES = 8_192;

/** Output payload bounds (`<= 32_768` bytes). */
export const PTC_MIN_OUTPUT_BYTES = 256;
export const PTC_MAX_OUTPUT_BYTES = 32_768;

/** Safety caps on per-call argument and result payloads crossing the VM boundary. */
export const PTC_MAX_INNER_ARGS_BYTES = 16_384;
export const PTC_MAX_INNER_RESULT_BYTES = 65_536;
export const PTC_MAX_INNER_TRACE_ENTRIES = 40;

/**
 * Estimated LLM round-trip framing tokens saved per avoided serial tool turn
 * (assistant tool-call envelope + system/history replay overhead).
 */
export const PTC_TOKENS_PER_AVOIDED_TURN = 220;

export const PTC_INNER_CALL_STATUSES = [
  "ok",
  "error",
  "denied",
  "timeout",
] as const;
export type PtcInnerCallStatus = (typeof PTC_INNER_CALL_STATUSES)[number];

export const PTC_ERROR_CODES = [
  "PTC_SCRIPT_EMPTY",
  "PTC_SCRIPT_TOO_LARGE",
  "PTC_ESCAPE_BLOCKED",
  "PTC_SYNTAX_ERROR",
  "PTC_WRITE_TOOL_BLOCKED",
  "PTC_TOOL_NOT_ALLOWLISTED",
  "PTC_MAX_INNER_CALLS_EXCEEDED",
  "PTC_TIMEOUT",
  "PTC_RUNTIME_ERROR",
  "PTC_NO_READ_ONLY_TOOLS",
] as const;
export type PtcErrorCode = (typeof PTC_ERROR_CODES)[number];

/** Trace record for one inner `tools.<name>(args)` invocation inside a PTC script. */
export interface PtcInnerCallTrace {
  seq: number;
  tool: string;
  durationMs: number;
  status: PtcInnerCallStatus;
  summaryBytes: number;
}

/** Context passed into an allowlisted read-only tool binding handler. */
export interface PtcToolHandlerContext {
  signal: AbortSignal;
}

/**
 * Tool binding provided to the PTC read-only batch runner.
 * Only bindings with `tier === "read"` (and not marked non-read/hardDisabled in
 * the agent tool registry) are ever exposed inside the VM sandbox.
 */
export interface PtcReadOnlyToolBinding {
  name: string;
  tier: AgentToolTier | string;
  description?: string;
  handler: (
    args: Record<string, unknown>,
    ctx: PtcToolHandlerContext,
  ) => Promise<unknown> | unknown;
}

/** Execution options for `runPtcSandboxScript` / `executeReadOnlyBatchScript`. */
export interface PtcSandboxOptions {
  /** Max inner `tools.*` calls allowed (`1..25`, default `15`). */
  maxInnerCalls?: number;
  /** Overall execution timeout in milliseconds (`500..15000`, default `5000`). */
  timeoutMs?: number;
  /** Per-call timeout cap in milliseconds (clamped to `100..timeoutMs`). */
  perCallTimeoutMs?: number;
  /** Max serialized output bytes (`256..32768`, default `32768`). */
  maxOutputBytes?: number;
  /** Optional explicit subset of read-only tool names to expose. */
  allowedTools?: readonly string[];
}

/** Deterministic result returned by the hardened PTC sandbox runner. */
export interface PtcSandboxResult {
  ok: boolean;
  value: unknown;
  consoleTail: string[];
  innerCalls: PtcInnerCallTrace[];
  totalDurationMs: number;
  estimatedTokensSaved: number;
  truncated: boolean;
  error?: string;
  errorCode?: PtcErrorCode;
  blockedToken?: string;
}

/** Result of the static pre-execution escape token scan. */
export interface PtcScriptScanResult {
  ok: boolean;
  errorCode?: PtcErrorCode;
  blockedToken?: string;
  error?: string;
}
