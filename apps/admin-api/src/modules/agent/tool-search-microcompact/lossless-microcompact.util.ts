import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { estimateTextTokens } from "../runtime/agent-context";

/**
 * Stage-1 Lossless Microcompact Engine (zero-LLM, deterministic).
 *
 * Scans an ordered list of session steps and identifies stale read-only tool
 * outputs older than the latest `keepRecentToolResults` (default 5), while
 * strictly preserving error outputs and pinned step IDs.
 *
 * Bulky stale outputs are replaced with compact tombstones:
 *   `[Old read-only tool output cleared (~N tokens); re-invoke if needed]`
 * ONLY when cumulative `estimatedSavedTokens >= minTokenSavings` (default 256).
 */

export const DEFAULT_KEEP_RECENT_TOOL_RESULTS = 5;
export const MIN_KEEP_RECENT_TOOL_RESULTS = 0;
export const MAX_KEEP_RECENT_TOOL_RESULTS = 100;

export const DEFAULT_MIN_TOKEN_SAVINGS = 256;
export const MIN_TOKEN_SAVINGS_FLOOR = 0;
export const MAX_TOKEN_SAVINGS_CEILING = 100_000;

export const CONTEXT_JSON_PINNED_STEPS_KEY = "compactionPinnedStepIds";
export const MAX_MICROCOMPACT_PINNED_STEPS = 50;

const MESSAGE_OVERHEAD_TOKENS = 4;
const JSON_ERROR_PARSE_MAX_CHARS = 65_536;
const TOMBSTONE_PREFIX = "[Old read-only tool output cleared (";

/** Built-in exact read-only tool names eligible for Stage-1 lossless clearing. */
export const READ_ONLY_MICROCOMPACT_EXACT_TOOLS: ReadonlySet<string> = new Set([
  "get_execution_logs",
  "read_file",
  "grep",
  "kb_search",
  "read_attachment",
  "read_spill",
]);

/** Built-in read-only tool name prefixes eligible for Stage-1 lossless clearing. */
export const READ_ONLY_MICROCOMPACT_PREFIXES: readonly string[] = [
  "list_",
  "get_",
];

const MCP_READ_VERB_TOKENS: ReadonlySet<string> = new Set([
  "get",
  "list",
  "read",
  "grep",
  "search",
  "query",
  "find",
  "fetch",
  "describe",
  "inspect",
  "view",
  "show",
  "lookup",
  "count",
  "check",
  "stat",
  "cat",
  "head",
  "tail",
]);

const MCP_MUTATING_VERB_TOKENS: ReadonlySet<string> = new Set([
  "create",
  "update",
  "delete",
  "remove",
  "drop",
  "write",
  "edit",
  "patch",
  "put",
  "post",
  "set",
  "exec",
  "execute",
  "run",
  "deploy",
  "trigger",
  "approve",
  "deny",
  "revoke",
  "cancel",
  "kill",
  "restart",
  "mutate",
  "send",
  "publish",
  "apply",
  "commit",
  "push",
  "merge",
  "close",
  "reopen",
  "purge",
  "truncate",
]);

const NON_OK_TOOL_STATUSES: ReadonlySet<string> = new Set([
  "error",
  "failed",
  "timeout",
  "denied",
  "circuit_open",
  "awaiting_approval",
  "in_flight",
]);

const AUTOCODEFLOW_ERROR_ENVELOPE_PREFIXES: readonly string[] = [
  "【调用未成功】",
  "【工具结果缺失】",
  "【等待人工审批】",
  "【审批状态读不到】",
  "【已被拒绝】",
  "【审批已过期】",
  "【结果未知】",
  "【未执行】",
];

const TEXT_ERROR_PREFIX_RE =
  /^(?:error|toolerror|tool_error|exception|fatal|traceback\s*\(most recent call last\)|\[error\]|\[tool_error\])\s*[:!\]]/i;

/** Minimal step projection accepted by the Stage-1 microcompact engine (`AgentStep` compatible). */
export interface MicrocompactStepInput {
  id: string;
  seq: number;
  role: string;
  content?: string | null;
  reasoning?: string | null;
  toolCallsJson?: unknown[] | null;
  toolCallId?: string | null;
  summary?: string | null;
  /** Optional explicit metadata overrides (useful for in-memory pipelines & unit tests). */
  toolName?: string | null;
  toolTier?: string | null;
  toolStatus?: string | null;
  isError?: boolean;
  readOnlyHint?: boolean;
}

/** Optional linked tool-call audit record projection (`AgentToolCall` compatible). */
export interface MicrocompactToolCallRef {
  toolCallId?: string | null;
  stepId?: string | null;
  toolName: string;
  tier?: string | null;
  status?: string | null;
  errorMessage?: string | null;
}

/** Configuration options for Stage-1 lossless microcompact. */
export interface LosslessMicrocompactOptions {
  keepRecentToolResults?: number;
  minTokenSavings?: number;
  pinnedStepIds?: Iterable<string>;
  toolCalls?: readonly MicrocompactToolCallRef[];
  /** Optional trusted read-only MCP tool names (lowercase normalized or raw). */
  readOnlyMcpTools?: Iterable<string>;
}

/** Tombstone record describing one stale read-only tool output cleared in Stage-1. */
export interface MicrocompactTombstone {
  stepId: string;
  seq: number;
  toolCallId: string | null;
  toolName: string;
  originalTokens: number;
  tombstoneTokens: number;
  savedTokens: number;
  tombstone: string;
}

/** Complete deterministic output of Stage-1 lossless microcompact. */
export interface LosslessMicrocompactResult<
  TStep extends MicrocompactStepInput = MicrocompactStepInput,
> {
  totalSteps: number;
  eligibleCount: number;
  clearedCount: number;
  preservedErrorCount: number;
  preservedPinnedCount: number;
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
  estimatedSavedTokens: number;
  potentialSavedTokens: number;
  meetsThreshold: boolean;
  tombstones: MicrocompactTombstone[];
  /** Transformed step list (original content replaced ONLY when `meetsThreshold === true`). */
  steps: TStep[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Formats the canonical Stage-1 lossless microcompact tombstone marker. */
export function formatMicrocompactTombstone(estimatedTokens: number): string {
  const safeTokens = Math.max(0, Math.round(estimatedTokens));
  return `[Old read-only tool output cleared (~${safeTokens} tokens); re-invoke if needed]`;
}

/** Checks whether a tool output body has already been replaced with a Stage-1 tombstone. */
export function isMicrocompactTombstone(
  content: string | null | undefined,
): boolean {
  if (typeof content !== "string") return false;
  return content.trimStart().startsWith(TOMBSTONE_PREFIX);
}

/**
 * Safely extracts deduplicated pinned step UUIDs from `agent_sessions.contextJson`
 * (matching the `compactionPinnedStepIds` convention, capped at 50).
 */
export function extractPinnedStepIdsFromContext(
  contextJson: unknown,
): string[] {
  if (!isPlainObject(contextJson)) return [];
  const raw = contextJson[CONTEXT_JSON_PINNED_STEPS_KEY];
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!isUuidShape(trimmed)) continue;
    const canonical = trimmed.toLowerCase();
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(trimmed);
    if (out.length >= MAX_MICROCOMPACT_PINNED_STEPS) break;
  }
  return out;
}

function clampKeepRecentToolResults(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_KEEP_RECENT_TOOL_RESULTS;
  }
  return Math.min(
    MAX_KEEP_RECENT_TOOL_RESULTS,
    Math.max(MIN_KEEP_RECENT_TOOL_RESULTS, Math.trunc(raw)),
  );
}

function clampMinTokenSavings(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_MIN_TOKEN_SAVINGS;
  }
  return Math.min(
    MAX_TOKEN_SAVINGS_CEILING,
    Math.max(MIN_TOKEN_SAVINGS_FLOOR, Math.trunc(raw)),
  );
}

function estimateStepTokens(step: MicrocompactStepInput): number {
  let total = MESSAGE_OVERHEAD_TOKENS;
  const primaryText =
    typeof step.summary === "string" && step.summary.trim().length > 0
      ? step.summary
      : (step.content ?? "");
  if (primaryText) {
    total += estimateTextTokens(primaryText);
  }
  if (typeof step.reasoning === "string" && step.reasoning.length > 0) {
    total += estimateTextTokens(step.reasoning);
  }
  if (Array.isArray(step.toolCallsJson) && step.toolCallsJson.length > 0) {
    total += estimateTextTokens(JSON.stringify(step.toolCallsJson));
  }
  return total;
}

function splitIdentifierWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

/**
 * Classifies whether a tool is a read-only tool eligible for Stage-1 lossless
 * microcompact. Fail-closed: unknown tools, write/dangerous tiers, or mutating
 * MCP tools always return `false`.
 */
export function isReadOnlyMicrocompactTool(
  rawToolName: string | null | undefined,
  hints: {
    toolTier?: string | null;
    readOnlyHint?: boolean;
    readOnlyMcpTools?: ReadonlySet<string>;
  } = {},
): boolean {
  if (typeof rawToolName !== "string") return false;
  const normalized = rawToolName.trim().toLowerCase();
  if (!normalized) return false;

  // Fail-closed: explicit write/dangerous tier or readOnlyHint=false is never cleared.
  const tier =
    typeof hints.toolTier === "string"
      ? hints.toolTier.trim().toLowerCase()
      : "";
  if (tier === "write" || tier === "dangerous") {
    return false;
  }
  if (hints.readOnlyHint === false) {
    return false;
  }

  if (READ_ONLY_MICROCOMPACT_EXACT_TOOLS.has(normalized)) {
    return true;
  }

  for (const prefix of READ_ONLY_MICROCOMPACT_PREFIXES) {
    if (normalized.startsWith(prefix) && normalized.length > prefix.length) {
      return true;
    }
  }

  if (normalized.startsWith("mcp_")) {
    if (hints.readOnlyHint === true || tier === "read") {
      return true;
    }
    if (hints.readOnlyMcpTools && hints.readOnlyMcpTools.has(normalized)) {
      return true;
    }

    // Extract action segment (for `mcp__server__action` take after last `__`, else after `mcp_`).
    const doubleUnderscoreIdx = normalized.lastIndexOf("__");
    const actionSegment =
      doubleUnderscoreIdx >= 0
        ? normalized.slice(doubleUnderscoreIdx + 2)
        : normalized.slice(4);

    if (
      hints.readOnlyMcpTools &&
      actionSegment.length > 0 &&
      hints.readOnlyMcpTools.has(actionSegment)
    ) {
      return true;
    }

    const words = splitIdentifierWords(actionSegment);
    if (words.length === 0) return false;

    const hasMutatingVerb = words.some((w) => MCP_MUTATING_VERB_TOKENS.has(w));
    if (hasMutatingVerb) return false;

    return words.some((w) => MCP_READ_VERB_TOKENS.has(w));
  }

  return false;
}

/**
 * Determines whether a tool output step represents an error, denial, timeout,
 * or non-ok runtime envelope that MUST be strictly preserved.
 */
export function isToolErrorOutput(
  step: MicrocompactStepInput,
  toolCall?: MicrocompactToolCallRef,
): boolean {
  if (step.isError === true) return true;

  const effectiveStatus = step.toolStatus ?? toolCall?.status ?? null;
  if (
    typeof effectiveStatus === "string" &&
    effectiveStatus.trim().length > 0
  ) {
    const normalizedStatus = effectiveStatus.trim().toLowerCase();
    if (normalizedStatus !== "ok" && normalizedStatus !== "success") {
      return true;
    }
  }

  if (
    typeof toolCall?.errorMessage === "string" &&
    toolCall.errorMessage.trim().length > 0
  ) {
    return true;
  }

  const content = typeof step.content === "string" ? step.content : "";
  const trimmed = content.trim();
  if (!trimmed) return false;

  for (const prefix of AUTOCODEFLOW_ERROR_ENVELOPE_PREFIXES) {
    if (trimmed.startsWith(prefix)) return true;
  }

  if (TEXT_ERROR_PREFIX_RE.test(trimmed.slice(0, 160))) {
    return true;
  }

  if (
    trimmed.startsWith("{") &&
    trimmed.endsWith("}") &&
    trimmed.length <= JSON_ERROR_PARSE_MAX_CHARS
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isPlainObject(parsed)) {
        if (
          parsed.ok === false ||
          parsed.isError === true ||
          parsed.is_error === true
        ) {
          return true;
        }
        if (
          (typeof parsed.error === "string" &&
            parsed.error.trim().length > 0) ||
          parsed.error === true ||
          isPlainObject(parsed.error)
        ) {
          return true;
        }
        if (
          typeof parsed.status === "string" &&
          NON_OK_TOOL_STATUSES.has(parsed.status.trim().toLowerCase())
        ) {
          return true;
        }
        if (
          (typeof parsed.exitCode === "number" && parsed.exitCode !== 0) ||
          (typeof parsed.exit_code === "number" && parsed.exit_code !== 0)
        ) {
          return true;
        }
      }
    } catch {
      // Plain text or non-JSON braces — not an error envelope by itself.
    }
  }

  return false;
}

function buildAssistantToolNameMap(
  steps: readonly MicrocompactStepInput[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const step of steps) {
    if (step.role !== "assistant" || !Array.isArray(step.toolCallsJson)) {
      continue;
    }
    for (const rawCall of step.toolCallsJson) {
      if (!isPlainObject(rawCall)) continue;
      const callId =
        typeof rawCall.id === "string" && rawCall.id.trim().length > 0
          ? rawCall.id.trim()
          : null;
      if (!callId) continue;

      const fn = rawCall.function;
      let toolName: string | null = null;
      if (isPlainObject(fn) && typeof fn.name === "string" && fn.name.trim()) {
        toolName = fn.name.trim();
      } else if (typeof rawCall.name === "string" && rawCall.name.trim()) {
        toolName = rawCall.name.trim();
      }

      if (toolName) {
        map.set(callId, toolName);
      }
    }
  }
  return map;
}

/**
 * Runs the deterministic Stage-1 lossless microcompact pass over session steps.
 *
 * Pure function — never mutates input steps or performs I/O.
 */
export function runLosslessMicrocompact<
  TStep extends MicrocompactStepInput = MicrocompactStepInput,
>(
  steps: readonly TStep[],
  options: LosslessMicrocompactOptions = {},
): LosslessMicrocompactResult<TStep> {
  const keepRecentToolResults = clampKeepRecentToolResults(
    options.keepRecentToolResults,
  );
  const minTokenSavings = clampMinTokenSavings(options.minTokenSavings);

  const ordered = [...steps].sort((a, b) => {
    if (a.seq !== b.seq) return a.seq - b.seq;
    return a.id.localeCompare(b.id);
  });

  const pinnedIdSet = new Set<string>();
  if (options.pinnedStepIds) {
    for (const rawId of options.pinnedStepIds) {
      if (typeof rawId !== "string") continue;
      const normalized = rawId.trim().toLowerCase();
      if (normalized) pinnedIdSet.add(normalized);
    }
  }

  const readOnlyMcpSet = new Set<string>();
  if (options.readOnlyMcpTools) {
    for (const rawName of options.readOnlyMcpTools) {
      if (typeof rawName !== "string") continue;
      const normalized = rawName.trim().toLowerCase();
      if (normalized) readOnlyMcpSet.add(normalized);
    }
  }

  const toolCallByCallId = new Map<string, MicrocompactToolCallRef>();
  for (const tc of options.toolCalls ?? []) {
    if (typeof tc.toolCallId === "string" && tc.toolCallId.trim().length > 0) {
      toolCallByCallId.set(tc.toolCallId.trim(), tc);
    }
  }

  const assistantToolNameByCallId = buildAssistantToolNameMap(ordered);

  let estimatedTokensBefore = 0;
  const toolStepIndices: number[] = [];

  for (let i = 0; i < ordered.length; i += 1) {
    const step = ordered[i];
    estimatedTokensBefore += estimateStepTokens(step);
    if (step.role === "tool") {
      toolStepIndices.push(i);
    }
  }

  const staleBoundary = Math.max(
    0,
    toolStepIndices.length - keepRecentToolResults,
  );
  const staleToolIndices = toolStepIndices.slice(0, staleBoundary);

  let preservedErrorCount = 0;
  let preservedPinnedCount = 0;
  const candidateTombstones: MicrocompactTombstone[] = [];
  const candidateByStepIndex = new Map<number, MicrocompactTombstone>();

  for (const stepIndex of staleToolIndices) {
    const step = ordered[stepIndex];

    // Steps already Stage-2 summarized or already tombstoned are skipped.
    if (typeof step.summary === "string" && step.summary.trim().length > 0) {
      continue;
    }
    const body = typeof step.content === "string" ? step.content : "";
    if (!body || isMicrocompactTombstone(body)) {
      continue;
    }

    const callId =
      typeof step.toolCallId === "string" && step.toolCallId.trim().length > 0
        ? step.toolCallId.trim()
        : null;
    const linkedToolCall = callId ? toolCallByCallId.get(callId) : undefined;
    const resolvedToolName =
      (typeof step.toolName === "string" && step.toolName.trim().length > 0
        ? step.toolName.trim()
        : null) ??
      (linkedToolCall?.toolName?.trim() || null) ??
      (callId ? (assistantToolNameByCallId.get(callId) ?? null) : null);

    const isReadOnly = isReadOnlyMicrocompactTool(resolvedToolName, {
      toolTier: step.toolTier ?? linkedToolCall?.tier ?? null,
      readOnlyHint: step.readOnlyHint,
      readOnlyMcpTools: readOnlyMcpSet,
    });

    if (!isReadOnly || !resolvedToolName) {
      continue;
    }

    const isError = isToolErrorOutput(step, linkedToolCall);
    const isPinned = pinnedIdSet.has(step.id.trim().toLowerCase());

    if (isError) preservedErrorCount += 1;
    if (isPinned) preservedPinnedCount += 1;
    if (isError || isPinned) {
      continue;
    }

    const originalTokens = estimateTextTokens(body);
    const tombstone = formatMicrocompactTombstone(originalTokens);
    const tombstoneTokens = estimateTextTokens(tombstone);
    const savedTokens = originalTokens - tombstoneTokens;

    // Only consider bulky outputs where replacement strictly reduces tokens.
    if (savedTokens <= 0) {
      continue;
    }

    const record: MicrocompactTombstone = {
      stepId: step.id,
      seq: step.seq,
      toolCallId: callId,
      toolName: resolvedToolName,
      originalTokens,
      tombstoneTokens,
      savedTokens,
      tombstone,
    };
    candidateTombstones.push(record);
    candidateByStepIndex.set(stepIndex, record);
  }

  const potentialSavedTokens = candidateTombstones.reduce(
    (sum, item) => sum + item.savedTokens,
    0,
  );
  const meetsThreshold =
    candidateTombstones.length > 0 && potentialSavedTokens >= minTokenSavings;

  if (!meetsThreshold) {
    return {
      totalSteps: ordered.length,
      eligibleCount: candidateTombstones.length,
      clearedCount: 0,
      preservedErrorCount,
      preservedPinnedCount,
      estimatedTokensBefore,
      estimatedTokensAfter: estimatedTokensBefore,
      estimatedSavedTokens: 0,
      potentialSavedTokens,
      meetsThreshold: false,
      tombstones: [],
      steps: ordered.map((step) => ({ ...step })),
    };
  }

  const compactedSteps = ordered.map((step, index) => {
    const tombstone = candidateByStepIndex.get(index);
    if (!tombstone) return { ...step };
    return {
      ...step,
      content: tombstone.tombstone,
    };
  });

  const estimatedTokensAfter = Math.max(
    0,
    estimatedTokensBefore - potentialSavedTokens,
  );

  return {
    totalSteps: ordered.length,
    eligibleCount: candidateTombstones.length,
    clearedCount: candidateTombstones.length,
    preservedErrorCount,
    preservedPinnedCount,
    estimatedTokensBefore,
    estimatedTokensAfter,
    estimatedSavedTokens: potentialSavedTokens,
    potentialSavedTokens,
    meetsThreshold: true,
    tombstones: candidateTombstones,
    steps: compactedSteps,
  };
}
