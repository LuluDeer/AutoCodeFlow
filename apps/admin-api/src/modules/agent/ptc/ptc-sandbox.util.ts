import { randomBytes } from "node:crypto";
import * as vm from "node:vm";

import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { AGENT_TOOL_BY_NAME } from "../tools/tool-registry";
import {
  PTC_DEFAULT_INNER_CALLS,
  PTC_DEFAULT_TIMEOUT_MS,
  PTC_MAX_CONSOLE_BYTES,
  PTC_MAX_CONSOLE_LINES,
  PTC_MAX_INNER_ARGS_BYTES,
  PTC_MAX_INNER_CALLS,
  PTC_MAX_INNER_RESULT_BYTES,
  PTC_MAX_INNER_TRACE_ENTRIES,
  PTC_MAX_OUTPUT_BYTES,
  PTC_MAX_SCRIPT_BYTES,
  PTC_MAX_TIMEOUT_MS,
  PTC_MIN_INNER_CALLS,
  PTC_MIN_OUTPUT_BYTES,
  PTC_MIN_PER_CALL_TIMEOUT_MS,
  PTC_MIN_TIMEOUT_MS,
  PTC_TOKENS_PER_AVOIDED_TURN,
  type PtcErrorCode,
  type PtcInnerCallTrace,
  type PtcReadOnlyToolBinding,
  type PtcSandboxOptions,
  type PtcSandboxResult,
  type PtcScriptScanResult,
} from "./ptc.types";

const MAX_SCRUB_DEPTH = 24;
const MAX_ERROR_MESSAGE_LENGTH = 500;
const SCRUB_CHUNK_CHARS = 2_048;
const MAX_RAW_VM_JSON_PARSE_BYTES = PTC_MAX_OUTPUT_BYTES * 4;
const SAFE_TOOL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/;

const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const SENSITIVE_FIELD_KEY_RE =
  /(?:^|[_-])(password|passwd|secret|api[-_]?key|access[-_]?key|private[-_]?key|auth[-_]?token|bearer|credential)s?$/i;

/**
 * Well-known shell / mutating / destructive tool names that must ALWAYS be
 * classified as write/shell hard-blocks even if absent from `AGENT_TOOL_BY_NAME`.
 */
const KNOWN_SHELL_OR_MUTATING_TOOLS: ReadonlySet<string> = new Set([
  "run_shell",
  "shell",
  "bash",
  "sh",
  "exec",
  "execute_command",
  "write_file",
  "edit_file",
  "delete_file",
  "delete_task",
  "update_task",
  "create_task",
  "trigger_task",
  "pause_task",
  "resume_task",
  "kill_execution",
  "retry_execution",
  "deploy_application",
  "approve_deployment",
  "reject_deployment",
  "http_post",
  "http_put",
  "http_delete",
]);

const MUTATING_NAME_PREFIX_RE =
  /^(?:create|update|delete|remove|drop|write|edit|patch|put|post|exec|run_shell|shell|bash|deploy|approve|reject|trigger|kill|pause|resume|revoke|grant|mutate|set)_/i;

interface BlockedTokenRule {
  token: string;
  pattern: RegExp;
}

/**
 * Fail-closed static escape pre-scan patterns (checked on both raw source and
 * JS unicode/hex-escape decoded shadow text before VM compilation).
 */
const BLOCKED_TOKEN_RULES: readonly BlockedTokenRule[] = [
  { token: "constructor", pattern: /\bconstructor\b/ },
  { token: "__proto__", pattern: /__proto__/ },
  { token: "prototype", pattern: /\bprototype\b/ },
  { token: "import(", pattern: /\bimport\s*\(/ },
  { token: "import.meta", pattern: /\bimport\s*\.\s*meta\b/ },
  { token: "import", pattern: /(?:^|[;\n])\s*import\b/ },
  { token: "process", pattern: /\bprocess\b/ },
  { token: "require", pattern: /\brequire\b/ },
  { token: "child_process", pattern: /child_process/ },
  {
    token: "Function",
    pattern: /\b(?:Async|Generator|AsyncGenerator)?Function\b/,
  },
  { token: "eval", pattern: /\beval\b/ },
  { token: "globalThis", pattern: /\bglobalThis\b/ },
  { token: "global", pattern: /\bglobal\b/ },
  { token: "Buffer", pattern: /\bBuffer\b/ },
  { token: "WebAssembly", pattern: /\bWebAssembly\b/ },
  { token: "Proxy", pattern: /\bProxy\b/ },
  { token: "Reflect", pattern: /\bReflect\b/ },
  { token: "fetch", pattern: /\bfetch\b/ },
  { token: "setPrototypeOf", pattern: /\bsetPrototypeOf\b/ },
  { token: "getPrototypeOf", pattern: /\bgetPrototypeOf\b/ },
  { token: "__lookupGetter__", pattern: /__lookupGetter__/ },
  { token: "__defineGetter__", pattern: /__defineGetter__/ },
  { token: "__lookupSetter__", pattern: /__lookupSetter__/ },
  { token: "__defineSetter__", pattern: /__defineSetter__/ },
];

/**
 * Decodes `\uXXXX`, `\u{XXXXX}`, and `\xXX` JS escape sequences into a shadow
 * string so obfuscated escape identifiers like `\u0063onstructor` cannot bypass
 * the static pre-scan.
 */
function decodeJsEscapesForScan(source: string): string {
  return source
    .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (match, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      if (!Number.isFinite(cp) || cp > 0x10ffff) return match;
      try {
        return String.fromCodePoint(cp);
      } catch {
        return match;
      }
    })
    .replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/\\x([0-9a-fA-F]{2})/g, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
}

/**
 * Pre-scans caller-provided script source fail-closed for blocked escape tokens
 * and size constraints before creating or executing a `node:vm` context.
 */
export function scanPtcScriptForBlockedTokens(
  script: string,
): PtcScriptScanResult {
  if (typeof script !== "string" || script.trim().length === 0) {
    return {
      ok: false,
      errorCode: "PTC_SCRIPT_EMPTY",
      error: "PTC script must be a non-empty JavaScript string.",
    };
  }

  const byteLen = Buffer.byteLength(script, "utf8");
  if (byteLen > PTC_MAX_SCRIPT_BYTES) {
    return {
      ok: false,
      errorCode: "PTC_SCRIPT_TOO_LARGE",
      error: `PTC script size (${byteLen} bytes) exceeds maximum allowed ${PTC_MAX_SCRIPT_BYTES} bytes.`,
    };
  }

  if (script.includes("\0")) {
    return {
      ok: false,
      errorCode: "PTC_ESCAPE_BLOCKED",
      blockedToken: "\\0",
      error: "PTC_ESCAPE_BLOCKED: NUL byte is not allowed in batch script.",
    };
  }

  const decoded = decodeJsEscapesForScan(script);

  for (const rule of BLOCKED_TOKEN_RULES) {
    if (rule.pattern.test(script) || rule.pattern.test(decoded)) {
      return {
        ok: false,
        errorCode: "PTC_ESCAPE_BLOCKED",
        blockedToken: rule.token,
        error: `PTC_ESCAPE_BLOCKED: Blocked token "${rule.token}" detected during static sandbox pre-scan.`,
      };
    }
  }

  return { ok: true };
}

function clampInt(
  raw: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  const floored = Math.floor(raw);
  if (floored < min) return min;
  if (floored > max) return max;
  return floored;
}

/**
 * UTF-8-safe byte truncation that never splits a surrogate pair or multi-byte
 * UTF-8 code point.
 */
export function truncateUtf8(input: string, maxBytes: number): string {
  if (maxBytes <= 0 || input.length === 0) return "";
  if (Buffer.byteLength(input, "utf8") <= maxBytes) return input;

  let bytes = 0;
  let endIndex = 0;
  for (let i = 0; i < input.length;) {
    const cp = input.codePointAt(i);
    if (cp === undefined) break;
    const charLen = cp > 0xffff ? 2 : 1;
    const utf8Len = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (bytes + utf8Len > maxBytes) break;
    bytes += utf8Len;
    endIndex = i + charLen;
    i += charLen;
  }
  return input.slice(0, endIndex);
}

/**
 * Runs `sanitizeSecrets` in bounded chunks to guarantee linear-time execution
 * even if a sandbox script emits a single massive unbroken string.
 */
function scrubStringSafe(input: string, maxChars?: number): string {
  if (!input) return input;
  const bounded =
    maxChars !== undefined && input.length > maxChars
      ? input.slice(0, maxChars)
      : input;
  if (bounded.length <= SCRUB_CHUNK_CHARS) {
    return sanitizeSecrets(bounded);
  }

  const parts: string[] = [];
  let cursor = 0;
  while (cursor < bounded.length) {
    let end = Math.min(bounded.length, cursor + SCRUB_CHUNK_CHARS);
    if (end < bounded.length) {
      // Prefer splitting at a whitespace or punctuation boundary so secret tokens aren't split.
      const ws = bounded.lastIndexOf(" ", end);
      if (ws > cursor + Math.floor(SCRUB_CHUNK_CHARS / 2)) {
        end = ws + 1;
      }
    }
    parts.push(sanitizeSecrets(bounded.slice(cursor, end)));
    cursor = end;
  }
  return parts.join("");
}

/**
 * Recursively strips prototype-pollution keys and scrubs secret patterns from
 * JSON-compatible values.
 */
export function scrubPtcValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_SCRUB_DEPTH) {
    return "[MAX_DEPTH_TRUNCATED]";
  }
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return scrubStringSafe(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubPtcValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, rawChild] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (FORBIDDEN_PROTO_KEYS.has(key)) continue;
      if (
        typeof rawChild === "string" &&
        rawChild.length > 0 &&
        SENSITIVE_FIELD_KEY_RE.test(key)
      ) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = scrubPtcValue(rawChild, depth + 1);
      }
    }
    return out;
  }
  return scrubStringSafe(String(value));
}

function sanitizeToolArgs(raw: unknown): Record<string, unknown> | null {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const clean = scrubPlainArgs(raw as Record<string, unknown>, 0);
  return clean;
}

function scrubPlainArgs(
  obj: Record<string, unknown>,
  depth: number,
): Record<string, unknown> {
  if (depth > MAX_SCRUB_DEPTH) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
    if (v === null || v === undefined) {
      out[k] = v;
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) =>
        item && typeof item === "object" && !Array.isArray(item)
          ? scrubPlainArgs(item as Record<string, unknown>, depth + 1)
          : item,
      );
    } else if (typeof v === "object") {
      out[k] = scrubPlainArgs(v as Record<string, unknown>, depth + 1);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Checks whether a tool name is authoritatively non-read-only (write/dangerous,
 * hardDisabled, or known shell/mutating tool name).
 */
export function isNonReadOrMutatingTool(
  toolName: string,
  bindingTier?: string,
): boolean {
  if (bindingTier !== undefined && bindingTier !== "read") {
    return true;
  }
  const spec = AGENT_TOOL_BY_NAME.get(toolName);
  if (spec) {
    if (spec.tier !== "read" || spec.hardDisabled === true) {
      return true;
    }
  }
  if (KNOWN_SHELL_OR_MUTATING_TOOLS.has(toolName.toLowerCase())) {
    return true;
  }
  if (MUTATING_NAME_PREFIX_RE.test(toolName)) {
    return true;
  }
  return false;
}

/**
 * Caps a scrubbed value so its `JSON.stringify` UTF-8 representation never
 * exceeds `maxOutputBytes`.
 */
function capSerializedOutput(
  scrubbedValue: unknown,
  maxOutputBytes: number,
): { value: unknown; serializedBytes: number; truncated: boolean } {
  const normalized = scrubbedValue === undefined ? null : scrubbedValue;
  let serialized: string;
  try {
    serialized = JSON.stringify(normalized);
  } catch {
    serialized = "null";
  }
  if (serialized === undefined) {
    serialized = "null";
  }

  const originalBytes = Buffer.byteLength(serialized, "utf8");
  if (originalBytes <= maxOutputBytes) {
    return {
      value: normalized,
      serializedBytes: originalBytes,
      truncated: false,
    };
  }

  // Construct a deterministic truncated envelope strictly <= maxOutputBytes.
  const envelopeBase = {
    _truncated: true,
    originalBytes,
    maxOutputBytes,
    preview: "",
  };
  const overheadBytes = Buffer.byteLength(JSON.stringify(envelopeBase), "utf8");
  let previewBudget = Math.max(0, maxOutputBytes - overheadBytes - 8);
  let preview = truncateUtf8(serialized, previewBudget);
  let candidate = {
    _truncated: true,
    originalBytes,
    maxOutputBytes,
    preview,
  };

  // Account for JSON string escaping expansion (quotes / backslashes / unicode).
  let candidateBytes = Buffer.byteLength(JSON.stringify(candidate), "utf8");
  while (candidateBytes > maxOutputBytes && previewBudget > 0) {
    const excess = candidateBytes - maxOutputBytes;
    previewBudget = Math.max(0, previewBudget - Math.max(excess, 16));
    preview = truncateUtf8(serialized, previewBudget);
    candidate = {
      _truncated: true,
      originalBytes,
      maxOutputBytes,
      preview,
    };
    candidateBytes = Buffer.byteLength(JSON.stringify(candidate), "utf8");
  }

  if (candidateBytes > maxOutputBytes) {
    // Fallback for tiny custom budgets: plain truncated string strictly <= maxOutputBytes.
    const tiny = truncateUtf8("[TRUNCATED]", Math.max(0, maxOutputBytes - 2));
    return {
      value: tiny,
      serializedBytes: Buffer.byteLength(JSON.stringify(tiny), "utf8"),
      truncated: true,
    };
  }

  return {
    value: candidate,
    serializedBytes: candidateBytes,
    truncated: true,
  };
}

/**
 * Estimates context + round-trip tokens saved vs serial multi-turn tool calling.
 */
export function computeEstimatedTokensSaved(
  innerCalls: readonly PtcInnerCallTrace[],
  finalVisibleBytes: number,
): number {
  const okCalls = innerCalls.filter((c) => c.status === "ok");
  if (okCalls.length === 0) return 0;

  const rawInnerBytes = okCalls.reduce(
    (sum, item) => sum + Math.max(0, item.summaryBytes),
    0,
  );
  const avoidedTurns = Math.max(0, okCalls.length - 1);
  const turnTokensSaved = avoidedTurns * PTC_TOKENS_PER_AVOIDED_TURN;
  const payloadBytesReduced = Math.max(0, rawInnerBytes - finalVisibleBytes);
  const payloadTokensSaved = Math.floor(payloadBytesReduced / 4);
  return Math.max(0, turnTokensSaved + payloadTokensSaved);
}

function scrubErrorMessage(raw: unknown): string {
  const text =
    raw instanceof Error
      ? raw.message
      : typeof raw === "string"
        ? raw
        : String(raw);
  return sanitizeSecrets(text, { maxLength: MAX_ERROR_MESSAGE_LENGTH });
}

function classifyVmErrorCode(message: string, err?: unknown): PtcErrorCode {
  const errName =
    err && typeof err === "object" && "name" in err
      ? String((err as { name?: unknown }).name ?? "")
      : "";
  const errCode =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";

  if (
    errCode === "ERR_SCRIPT_EXECUTION_TIMEOUT" ||
    message.startsWith("PTC_TIMEOUT:")
  ) {
    return "PTC_TIMEOUT";
  }
  if (
    errName === "EvalError" ||
    /Code generation from strings disallowed/i.test(message) ||
    /Wasm code generation disallowed/i.test(message) ||
    message.startsWith("PTC_ESCAPE_BLOCKED:")
  ) {
    return "PTC_ESCAPE_BLOCKED";
  }
  if (message.startsWith("PTC_WRITE_TOOL_BLOCKED:")) {
    return "PTC_WRITE_TOOL_BLOCKED";
  }
  if (message.startsWith("PTC_TOOL_NOT_ALLOWLISTED:")) {
    return "PTC_TOOL_NOT_ALLOWLISTED";
  }
  if (message.startsWith("PTC_MAX_INNER_CALLS_EXCEEDED:")) {
    return "PTC_MAX_INNER_CALLS_EXCEEDED";
  }
  if (errName === "SyntaxError") {
    return "PTC_SYNTAX_ERROR";
  }
  return "PTC_RUNTIME_ERROR";
}

interface VmBootstrapHandles {
  start: unknown;
  resume: unknown;
}

/**
 * Executes a caller-provided JavaScript batch script inside a hardened,
 * zero-host-object `node:vm` sandbox restricted strictly to allowlisted
 * read-only (`tier === "read"`) tool bindings.
 */
export async function runPtcSandboxScript(
  script: string,
  bindings: readonly PtcReadOnlyToolBinding[],
  options: PtcSandboxOptions = {},
): Promise<PtcSandboxResult> {
  const startedAt = Date.now();
  const maxInnerCalls = clampInt(
    options.maxInnerCalls,
    PTC_DEFAULT_INNER_CALLS,
    PTC_MIN_INNER_CALLS,
    PTC_MAX_INNER_CALLS,
  );
  const timeoutMs = clampInt(
    options.timeoutMs,
    PTC_DEFAULT_TIMEOUT_MS,
    PTC_MIN_TIMEOUT_MS,
    PTC_MAX_TIMEOUT_MS,
  );
  const perCallTimeoutMs = clampInt(
    options.perCallTimeoutMs ?? timeoutMs,
    timeoutMs,
    PTC_MIN_PER_CALL_TIMEOUT_MS,
    timeoutMs,
  );
  const maxOutputBytes = clampInt(
    options.maxOutputBytes,
    PTC_MAX_OUTPUT_BYTES,
    PTC_MIN_OUTPUT_BYTES,
    PTC_MAX_OUTPUT_BYTES,
  );

  // 1. Fail-closed static escape pre-scan before creating VM context.
  const scan = scanPtcScriptForBlockedTokens(script);
  if (!scan.ok) {
    return {
      ok: false,
      value: null,
      consoleTail: [],
      innerCalls: [],
      totalDurationMs: Math.max(0, Date.now() - startedAt),
      estimatedTokensSaved: 0,
      truncated: false,
      error: scan.error,
      errorCode: scan.errorCode,
      ...(scan.blockedToken ? { blockedToken: scan.blockedToken } : {}),
    };
  }

  // 2. Partition bindings strictly: ONLY `tier === "read"` (and registry-safe) allowed.
  const readOnlyMap = new Map<string, PtcReadOnlyToolBinding>();
  const blockedWriteNames = new Set<string>();

  for (const binding of bindings) {
    if (!binding || typeof binding.name !== "string") continue;
    const name = binding.name.trim();
    if (!SAFE_TOOL_NAME_RE.test(name)) continue;
    if (isNonReadOrMutatingTool(name, binding.tier)) {
      blockedWriteNames.add(name);
      continue;
    }
    readOnlyMap.set(name, binding);
  }

  // Apply explicit `allowedTools` narrowing (fail-closed if caller asks for a write tool).
  if (Array.isArray(options.allowedTools)) {
    const requestedSet = new Set<string>();
    for (const rawName of options.allowedTools) {
      const name = typeof rawName === "string" ? rawName.trim() : "";
      if (!name) continue;
      if (blockedWriteNames.has(name) || isNonReadOrMutatingTool(name)) {
        return {
          ok: false,
          value: null,
          consoleTail: [],
          innerCalls: [],
          totalDurationMs: Math.max(0, Date.now() - startedAt),
          estimatedTokensSaved: 0,
          truncated: false,
          error: `PTC_WRITE_TOOL_BLOCKED: Requested tool "${name}" is not a read-only tool and cannot be allowlisted.`,
          errorCode: "PTC_WRITE_TOOL_BLOCKED",
        };
      }
      requestedSet.add(name);
    }

    for (const key of [...readOnlyMap.keys()]) {
      if (!requestedSet.has(key)) {
        readOnlyMap.delete(key);
      }
    }

    if (readOnlyMap.size === 0 && options.allowedTools.length > 0) {
      return {
        ok: false,
        value: null,
        consoleTail: [],
        innerCalls: [],
        totalDurationMs: Math.max(0, Date.now() - startedAt),
        estimatedTokensSaved: 0,
        truncated: false,
        error:
          "PTC_TOOL_NOT_ALLOWLISTED: None of the requested allowedTools exist in the read-only catalog.",
        errorCode: "PTC_TOOL_NOT_ALLOWLISTED",
      };
    }
  }

  const allowedToolNames = [...readOnlyMap.keys()];

  // 3. Console capture state (bounded <= 50 lines, <= 8 KiB, secret-scrubbed).
  const consoleTail: string[] = [];
  let consoleBytesUsed = 0;
  let consoleTruncated = false;

  const appendConsoleLine = (rawLine: string): void => {
    if (
      consoleTail.length >= PTC_MAX_CONSOLE_LINES ||
      consoleBytesUsed >= PTC_MAX_CONSOLE_BYTES
    ) {
      consoleTruncated = true;
      return;
    }

    const remainingBytes = PTC_MAX_CONSOLE_BYTES - consoleBytesUsed;
    const singleLine = rawLine.replace(/[\r\n]+/g, " ");
    const preClipped =
      Buffer.byteLength(singleLine, "utf8") > remainingBytes + 1024
        ? ((consoleTruncated = true),
          truncateUtf8(singleLine, remainingBytes + 1024))
        : singleLine;
    const scrubbed = scrubStringSafe(preClipped);

    const lineBytes = Buffer.byteLength(scrubbed, "utf8");
    if (lineBytes <= remainingBytes) {
      consoleTail.push(scrubbed);
      consoleBytesUsed += lineBytes;
      return;
    }

    consoleTruncated = true;
    const clipped = truncateUtf8(scrubbed, remainingBytes);
    if (clipped.length > 0) {
      consoleTail.push(clipped);
      consoleBytesUsed += Buffer.byteLength(clipped, "utf8");
    }
  };

  // 4. Inner tool call tracking + overall timeout & abort coordination.
  const innerCalls: PtcInnerCallTrace[] = [];
  const inFlightRecords = new Map<
    number,
    { trace: PtcInnerCallTrace; startedAt: number }
  >();
  let innerCallAttemptCount = 0;
  const overallAbort = new AbortController();
  const deadlineMs = startedAt + timeoutMs;

  const remainingTimeoutMs = (): number => Math.max(1, deadlineMs - Date.now());

  const recordTrace = (trace: PtcInnerCallTrace): void => {
    if (innerCalls.length < PTC_MAX_INNER_TRACE_ENTRIES) {
      innerCalls.push(trace);
    }
  };

  // 5. Create isolated null-prototype VM context with string/wasm codegen disabled.
  const sandboxBase = Object.create(null) as Record<string, unknown>;
  const context = vm.createContext(sandboxBase, {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: "afterEvaluate",
  });

  // Per-execution random slot prefix (deleted before user code executes).
  const nonce = randomBytes(8).toString("hex");
  const bootInvokeKey = `__ptc_bi_${nonce}`;
  const bootLogKey = `__ptc_bl_${nonce}`;
  const bootDoneKey = `__ptc_bd_${nonce}`;
  const bootNamesKey = `__ptc_bn_${nonce}`;

  let settled = false;
  let resolveRun!: (result: PtcSandboxResult) => void;
  const runPromise = new Promise<PtcSandboxResult>((resolve) => {
    resolveRun = resolve;
  });

  // Serialized queue so resume calls never run re-entrantly inside vm.runInContext.
  let resumeChain: Promise<void> = Promise.resolve();
  let bootHandles: VmBootstrapHandles | null = null;

  const finish = (outcome: {
    ok: boolean;
    rawValue?: unknown;
    forceTruncated?: boolean;
    error?: string;
    errorCode?: PtcErrorCode;
    blockedToken?: string;
  }): void => {
    if (settled) return;
    settled = true;
    overallAbort.abort();

    const now = Date.now();
    // Mark any still-in-flight tool calls accurately when the batch settles early.
    const abortStatus =
      outcome.errorCode === "PTC_TIMEOUT" ? "timeout" : "error";
    for (const [, entry] of inFlightRecords) {
      entry.trace.durationMs = Math.max(0, now - entry.startedAt);
      entry.trace.status = abortStatus;
    }
    inFlightRecords.clear();

    const totalDurationMs = Math.max(0, now - startedAt);
    if (!outcome.ok) {
      const safeError = scrubErrorMessage(
        outcome.error ?? "Sandbox execution failed",
      );
      const finalCode = outcome.errorCode ?? classifyVmErrorCode(safeError);
      resolveRun({
        ok: false,
        value: null,
        consoleTail,
        innerCalls,
        totalDurationMs,
        estimatedTokensSaved: computeEstimatedTokensSaved(
          innerCalls,
          consoleBytesUsed,
        ),
        truncated: consoleTruncated,
        error: safeError,
        errorCode: finalCode,
        ...(outcome.blockedToken ? { blockedToken: outcome.blockedToken } : {}),
      });
      return;
    }

    const scrubbed = scrubPtcValue(outcome.rawValue);
    const capped = capSerializedOutput(scrubbed, maxOutputBytes);
    const totalVisibleBytes = capped.serializedBytes + consoleBytesUsed;

    resolveRun({
      ok: true,
      value: capped.value,
      consoleTail,
      innerCalls,
      totalDurationMs,
      estimatedTokensSaved: computeEstimatedTokensSaved(
        innerCalls,
        totalVisibleBytes,
      ),
      truncated:
        Boolean(outcome.forceTruncated) || capped.truncated || consoleTruncated,
    });
  };

  const overallTimer = setTimeout(() => {
    finish({
      ok: false,
      errorCode: "PTC_TIMEOUT",
      error: `PTC_TIMEOUT: Batch script exceeded overall timeout of ${timeoutMs}ms.`,
    });
  }, timeoutMs);
  overallTimer.unref?.();

  const scheduleVmResume = (
    callId: number,
    ok: boolean,
    payload: string,
  ): void => {
    resumeChain = resumeChain.then(() => {
      if (settled || !bootHandles) return;
      if (Date.now() >= deadlineMs) {
        finish({
          ok: false,
          errorCode: "PTC_TIMEOUT",
          error: `PTC_TIMEOUT: Batch script exceeded overall timeout of ${timeoutMs}ms.`,
        });
        return;
      }

      const fnKey = `__ptc_rf_${nonce}`;
      const argKey = `__ptc_ra_${nonce}`;
      sandboxBase[fnKey] = bootHandles.resume;
      sandboxBase[argKey] = payload;
      try {
        vm.runInContext(
          `{ const _r = ${fnKey}, _a = ${argKey}; delete ${fnKey}; delete ${argKey}; _r(${callId}, ${ok ? "true" : "false"}, _a); }`,
          context,
          { timeout: remainingTimeoutMs() },
        );
      } catch (err: unknown) {
        const msg = scrubErrorMessage(err);
        finish({
          ok: false,
          errorCode: classifyVmErrorCode(msg, err),
          error: msg,
        });
      } finally {
        delete sandboxBase[fnKey];
        delete sandboxBase[argKey];
      }
    });
  };

  const dispatchInnerToolCall = async (
    callId: number,
    toolName: string,
    argsJson: string,
  ): Promise<void> => {
    // Always yield one microtask so we never re-enter vm.runInContext synchronously.
    await Promise.resolve();
    if (settled) return;

    const seq = ++innerCallAttemptCount;
    const callStartedAt = Date.now();

    // Hard-block any non-read / mutating / shell tool before budget or dispatch.
    if (
      blockedWriteNames.has(toolName) ||
      (!readOnlyMap.has(toolName) && isNonReadOrMutatingTool(toolName))
    ) {
      recordTrace({
        seq,
        tool: toolName,
        durationMs: 0,
        status: "denied",
        summaryBytes: 0,
      });
      scheduleVmResume(
        callId,
        false,
        `PTC_WRITE_TOOL_BLOCKED: Tool "${toolName}" is not a read-only tool and is hard-blocked in PTC sandbox.`,
      );
      return;
    }

    const binding = readOnlyMap.get(toolName);
    if (!binding) {
      recordTrace({
        seq,
        tool: toolName,
        durationMs: 0,
        status: "denied",
        summaryBytes: 0,
      });
      scheduleVmResume(
        callId,
        false,
        `PTC_TOOL_NOT_ALLOWLISTED: Tool "${toolName}" is not in the read-only allowlist.`,
      );
      return;
    }

    // Enforce maxInnerCalls budget atomically.
    if (seq > maxInnerCalls) {
      recordTrace({
        seq,
        tool: toolName,
        durationMs: 0,
        status: "denied",
        summaryBytes: 0,
      });
      scheduleVmResume(
        callId,
        false,
        `PTC_MAX_INNER_CALLS_EXCEEDED: Inner tool call limit (${maxInnerCalls}) exceeded while invoking "${toolName}".`,
      );
      return;
    }

    // Validate & sanitize serialized arguments.
    if (Buffer.byteLength(argsJson, "utf8") > PTC_MAX_INNER_ARGS_BYTES) {
      recordTrace({
        seq,
        tool: toolName,
        durationMs: 0,
        status: "error",
        summaryBytes: 0,
      });
      scheduleVmResume(
        callId,
        false,
        `Tool "${toolName}" arguments exceed ${PTC_MAX_INNER_ARGS_BYTES} bytes.`,
      );
      return;
    }

    let parsedArgs: Record<string, unknown> | null = null;
    try {
      const rawParsed: unknown = JSON.parse(argsJson);
      parsedArgs = sanitizeToolArgs(rawParsed);
    } catch {
      parsedArgs = null;
    }
    if (parsedArgs === null) {
      recordTrace({
        seq,
        tool: toolName,
        durationMs: 0,
        status: "error",
        summaryBytes: 0,
      });
      scheduleVmResume(
        callId,
        false,
        `Tool "${toolName}" arguments must be a JSON object.`,
      );
      return;
    }

    const trace: PtcInnerCallTrace = {
      seq,
      tool: toolName,
      durationMs: 0,
      status: "ok",
      summaryBytes: 0,
    };
    recordTrace(trace);
    inFlightRecords.set(callId, { trace, startedAt: callStartedAt });

    const callTimeoutBudget = Math.min(perCallTimeoutMs, remainingTimeoutMs());
    const callAbort = new AbortController();
    const onOverallAbort = () => callAbort.abort();
    overallAbort.signal.addEventListener("abort", onOverallAbort, {
      once: true,
    });

    let perCallTimer: NodeJS.Timeout | undefined;
    try {
      const rawResult = await new Promise<unknown>((resolve, reject) => {
        perCallTimer = setTimeout(() => {
          callAbort.abort();
          reject(
            new Error(
              `PTC_TIMEOUT: Tool "${toolName}" exceeded per-call timeout of ${callTimeoutBudget}ms.`,
            ),
          );
        }, callTimeoutBudget);
        perCallTimer.unref?.();

        Promise.resolve()
          .then(() =>
            binding.handler(parsedArgs as Record<string, unknown>, {
              signal: callAbort.signal,
            }),
          )
          .then(resolve, reject);
      });

      if (settled) return;
      inFlightRecords.delete(callId);
      trace.durationMs = Math.max(0, Date.now() - callStartedAt);

      const scrubbedResult = scrubPtcValue(rawResult);
      const cappedResult = capSerializedOutput(
        scrubbedResult,
        PTC_MAX_INNER_RESULT_BYTES,
      );
      const resultJson = JSON.stringify(cappedResult.value) ?? "null";
      trace.status = "ok";
      trace.summaryBytes = Buffer.byteLength(resultJson, "utf8");
      scheduleVmResume(callId, true, resultJson);
    } catch (err: unknown) {
      if (settled) return;
      inFlightRecords.delete(callId);
      trace.durationMs = Math.max(0, Date.now() - callStartedAt);
      const safeErr = scrubErrorMessage(err);
      trace.status = safeErr.startsWith("PTC_TIMEOUT:") ? "timeout" : "error";
      trace.summaryBytes = 0;
      scheduleVmResume(callId, false, safeErr);
    } finally {
      if (perCallTimer) clearTimeout(perCallTimer);
      overallAbort.signal.removeEventListener("abort", onOverallAbort);
    }
  };

  // Host callbacks passed ONLY to the VM-realm bootstrap IIFE, then deleted from context.
  sandboxBase[bootInvokeKey] = (
    callId: unknown,
    toolName: unknown,
    argsJson: unknown,
  ): void => {
    if (
      settled ||
      typeof callId !== "number" ||
      typeof toolName !== "string" ||
      typeof argsJson !== "string"
    ) {
      return;
    }
    void dispatchInnerToolCall(callId, toolName, argsJson);
  };

  sandboxBase[bootLogKey] = (line: unknown): void => {
    if (settled || typeof line !== "string") return;
    appendConsoleLine(line);
  };

  sandboxBase[bootDoneKey] = (ok: unknown, payload: unknown): void => {
    if (settled) return;
    if (ok === true && typeof payload === "string") {
      const rawBytes = Buffer.byteLength(payload, "utf8");
      if (rawBytes > MAX_RAW_VM_JSON_PARSE_BYTES) {
        const preview = scrubStringSafe(
          truncateUtf8(payload, maxOutputBytes),
          maxOutputBytes,
        );
        const capped = capSerializedOutput(
          {
            _truncated: true,
            originalBytes: rawBytes,
            maxOutputBytes,
            preview,
          },
          maxOutputBytes,
        );
        finish({
          ok: true,
          rawValue: capped.value,
          forceTruncated: true,
        });
        return;
      }
      try {
        const parsed: unknown = JSON.parse(payload);
        finish({ ok: true, rawValue: parsed });
      } catch (err: unknown) {
        finish({
          ok: false,
          errorCode: "PTC_RUNTIME_ERROR",
          error: `Failed to parse script return value: ${scrubErrorMessage(err)}`,
        });
      }
      return;
    }

    const errMsg = typeof payload === "string" ? payload : "Script failed";
    finish({
      ok: false,
      errorCode: classifyVmErrorCode(errMsg),
      error: errMsg,
    });
  };

  sandboxBase[bootNamesKey] = JSON.stringify(allowedToolNames);

  // 6. Execute VM-realm bootstrap & lock down dangerous realm globals.
  const bootstrapSource = `
    (function() {
      "use strict";
      const hostInvoke = ${bootInvokeKey};
      const hostLog = ${bootLogKey};
      const hostDone = ${bootDoneKey};
      const allowedNames = JSON.parse(${bootNamesKey});

      const pending = Object.create(null);
      let nextCallId = 0;

      const NON_TOOL_PROPS = Object.create(null);
      NON_TOOL_PROPS.then = true;
      NON_TOOL_PROPS.toJSON = true;
      NON_TOOL_PROPS.toString = true;
      NON_TOOL_PROPS.valueOf = true;
      NON_TOOL_PROPS.constructor = true;
      NON_TOOL_PROPS.__proto__ = true;
      NON_TOOL_PROPS.prototype = true;

      function makeToolInvoker(toolName) {
        return function ptcToolInvoker(args) {
          return new Promise(function(resolve, reject) {
            let argsJson = "{}";
            if (args !== undefined) {
              try {
                const encoded = JSON.stringify(args);
                argsJson = encoded === undefined ? "{}" : encoded;
              } catch (err) {
                reject(new Error("Invalid tool arguments: " + (err && err.message ? err.message : String(err))));
                return;
              }
            }
            const id = ++nextCallId;
            pending[id] = { resolve, reject };
            hostInvoke(id, toolName, argsJson);
          });
        };
      }

      const toolsTarget = Object.create(null);
      for (let i = 0; i < allowedNames.length; i += 1) {
        const name = allowedNames[i];
        Object.defineProperty(toolsTarget, name, {
          value: makeToolInvoker(name),
          enumerable: true,
          writable: false,
          configurable: false,
        });
      }
      Object.freeze(toolsTarget);

      const tools = new Proxy(toolsTarget, {
        get(target, prop) {
          if (typeof prop !== "string") return undefined;
          if (Object.prototype.hasOwnProperty.call(target, prop)) {
            return target[prop];
          }
          if (NON_TOOL_PROPS[prop]) return undefined;
          return makeToolInvoker(prop);
        },
        set() { return false; },
        deleteProperty() { return false; },
        defineProperty() { return false; },
        setPrototypeOf() { return false; },
      });

      function formatLogArg(arg) {
        if (typeof arg === "string") return arg;
        if (arg === null) return "null";
        if (arg === undefined) return "undefined";
        if (typeof arg === "number" || typeof arg === "boolean") return String(arg);
        if (arg instanceof Error) return arg.name + ": " + arg.message;
        try {
          const json = JSON.stringify(arg);
          return json === undefined ? String(arg) : json;
        } catch (_err) {
          return "[Unserializable]";
        }
      }

      function emitConsole() {
        const parts = [];
        for (let i = 0; i < arguments.length; i += 1) {
          parts.push(formatLogArg(arguments[i]));
        }
        hostLog(parts.join(" "));
      }

      const safeConsole = Object.create(null);
      Object.defineProperties(safeConsole, {
        log: { value: emitConsole, enumerable: true, writable: false, configurable: false },
        info: { value: emitConsole, enumerable: true, writable: false, configurable: false },
        warn: { value: emitConsole, enumerable: true, writable: false, configurable: false },
        error: { value: emitConsole, enumerable: true, writable: false, configurable: false },
      });
      Object.freeze(safeConsole);

      const resume = function(id, ok, payload) {
        const entry = pending[id];
        if (!entry) return;
        delete pending[id];
        if (ok) {
          try {
            entry.resolve(JSON.parse(payload));
          } catch (err) {
            entry.reject(new Error("Invalid tool response payload: " + (err && err.message ? err.message : String(err))));
          }
        } else {
          entry.reject(new Error(payload));
        }
      };

      const start = function(userFn) {
        Promise.resolve()
          .then(function() {
            return userFn.call(undefined, tools, safeConsole);
          })
          .then(
            function(val) {
              try {
                const encoded = JSON.stringify(val === undefined ? null : val);
                hostDone(true, encoded === undefined ? "null" : encoded);
              } catch (err) {
                hostDone(false, "Return value is not JSON-serializable: " + (err && err.message ? err.message : String(err)));
              }
            },
            function(err) {
              const msg = err && typeof err.message === "string"
                ? (err.name === "EvalError" ? "PTC_ESCAPE_BLOCKED: " + err.message : err.message)
                : String(err);
              hostDone(false, msg);
            }
          );
      };

      // Expose ONLY tools & console; permanently seal dangerous globals.
      const g = globalThis;
      Object.defineProperty(g, "tools", { value: tools, enumerable: true, writable: false, configurable: false });
      Object.defineProperty(g, "console", { value: safeConsole, enumerable: true, writable: false, configurable: false });
      const sealedUndefined = [
        "eval",
        "Function",
        "WebAssembly",
        "global",
        "process",
        "require",
        "Buffer",
        "fs",
        "net",
        "fetch",
        "module",
        "exports",
        "globalThis",
      ];
      for (let i = 0; i < sealedUndefined.length; i += 1) {
        try {
          Object.defineProperty(g, sealedUndefined[i], {
            value: undefined,
            enumerable: false,
            writable: false,
            configurable: false,
          });
        } catch (_err) {
          // Ignore non-configurable builtins if any.
        }
      }

      return { start, resume };
    })();
  `;

  try {
    bootHandles = vm.runInContext(bootstrapSource, context, {
      timeout: remainingTimeoutMs(),
      filename: "ptc-bootstrap.vm.js",
    }) as VmBootstrapHandles;
  } catch (err: unknown) {
    clearTimeout(overallTimer);
    const msg = scrubErrorMessage(err);
    return {
      ok: false,
      value: null,
      consoleTail,
      innerCalls,
      totalDurationMs: Math.max(0, Date.now() - startedAt),
      estimatedTokensSaved: 0,
      truncated: false,
      error: msg,
      errorCode: classifyVmErrorCode(msg, err),
    };
  } finally {
    delete sandboxBase[bootInvokeKey];
    delete sandboxBase[bootLogKey];
    delete sandboxBase[bootDoneKey];
    delete sandboxBase[bootNamesKey];
  }

  // 7. Compile and start user batch script inside locked-down VM context.
  const wrappedUserSource = `(async function __ptc_user__(tools, console) {\n"use strict";\n${script}\n})`;

  let userFn: unknown;
  try {
    const compiled = new vm.Script(wrappedUserSource, {
      filename: "ptc-batch-script.vm.js",
    });
    userFn = compiled.runInContext(context, {
      timeout: remainingTimeoutMs(),
    });
  } catch (err: unknown) {
    clearTimeout(overallTimer);
    const msg = scrubErrorMessage(err);
    return {
      ok: false,
      value: null,
      consoleTail,
      innerCalls,
      totalDurationMs: Math.max(0, Date.now() - startedAt),
      estimatedTokensSaved: 0,
      truncated: consoleTruncated,
      error: msg,
      errorCode: classifyVmErrorCode(msg, err),
    };
  }

  const startFnKey = `__ptc_sf_${nonce}`;
  const startUserKey = `__ptc_su_${nonce}`;
  sandboxBase[startFnKey] = bootHandles.start;
  sandboxBase[startUserKey] = userFn;
  try {
    vm.runInContext(
      `{ const _s = ${startFnKey}, _u = ${startUserKey}; delete ${startFnKey}; delete ${startUserKey}; _s(_u); }`,
      context,
      {
        timeout: remainingTimeoutMs(),
        filename: "ptc-invoke.vm.js",
      },
    );
  } catch (err: unknown) {
    const msg = scrubErrorMessage(err);
    finish({
      ok: false,
      errorCode: classifyVmErrorCode(msg, err),
      error: msg,
    });
  } finally {
    delete sandboxBase[startFnKey];
    delete sandboxBase[startUserKey];
  }

  try {
    return await runPromise;
  } finally {
    clearTimeout(overallTimer);
  }
}
