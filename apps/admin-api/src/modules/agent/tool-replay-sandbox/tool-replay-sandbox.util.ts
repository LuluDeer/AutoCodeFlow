// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1328 > 900、evaluateGovernanceLayer@L927 函数体 364 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  APPROVAL_AUTO_POLICY_ACTIONS,
  APPROVAL_AUTO_POLICY_RISK_LEVELS,
  APPROVAL_AUTO_POLICY_SCOPE_TYPES,
  DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS,
  type ApprovalAutoPolicyAction,
  type ApprovalAutoPolicyGuardrails,
  type ApprovalAutoPolicyMatchConditions,
  type ApprovalAutoPolicyRiskLevel,
  type ApprovalAutoPolicyScopeType,
} from "../../approval-auto-policy/entities/approval-auto-policy-rule.entity";
import {
  AUTO_POLICY_RISK_RANK,
  evaluateAutoPolicy,
  inferApprovalRiskLevel,
  isHighOrCriticalRisk,
  isReadOnlyToolCall,
  type AutoPolicyRuleLike,
} from "../../approval-auto-policy/evaluator.util";
import {
  NON_OVERRIDABLE_DENYLIST_RULE_ID,
  PERMISSION_RULE_EFFECTS,
  PERMISSION_RULE_SCOPES,
  evaluatePermissionRules,
  type PermissionRuleEffect,
  type PermissionRuleLike,
  type PermissionRuleScope,
} from "../../permission-rules/matcher.util";
import type { NonOverridableDenyCategory } from "../boundary/non-overridable-denylist.util";
import {
  classifyReadOnlyShellCommand,
  type ShellReadOnlyVerdict,
} from "../safety-classifiers/shell-readonly-classifier.util";
import {
  TOOL_SANDBOX_MAX_ARGS_BYTES,
  TOOL_SANDBOX_MAX_AUDIT_SUMMARY_LENGTH,
  TOOL_SANDBOX_MAX_PREVIEW_NODES,
  TOOL_SANDBOX_MAX_PREVIEW_STRING_LENGTH,
  TOOL_SANDBOX_SHELL_TOOL_NAMES,
  type ToolSandboxFinalVerdict,
  type ToolSandboxGovernanceLayer,
  type ToolSandboxHygieneIssue,
  type ToolSandboxHygieneLayer,
  type ToolSandboxMatchedRule,
  type ToolSandboxPolicySnapshot,
  type ToolSandboxPreflightInput,
  type ToolSandboxPreflightResult,
  type ToolSandboxRedactedPreviewLayer,
  type ToolSandboxRiskTier,
  type ToolSandboxSecretLeakFinding,
  type ToolSandboxSecretLeakKind,
  type ToolSandboxShellLayer,
  type ToolSandboxShellSegment,
  type ToolSandboxShellVerdict,
  type ToolSandboxVerdictSource,
} from "./tool-replay-sandbox.types";

const PROTOTYPE_POLLUTION_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const MAX_WALK_DEPTH = 32;
const MAX_WALK_NODES = 10_000;
const MAX_FINDINGS_PER_CALL = 50;
const MAX_ISSUES_PER_CALL = 100;
const MAX_SECRET_PREVIEW_LENGTH = 160;

const JS_IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Matches known vendor API key prefixes for accurate finding classification (never echoed raw). */
const KEY_PREFIX_CLASSIFY_RE =
  /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[baprs]-[0-9A-Za-z-]{10,}|glpat-[A-Za-z0-9_-]{20,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{35}|npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{30,})\b/;

/** Field names commonly carrying plaintext credentials even when short/custom-formatted. */
const SENSITIVE_ARG_KEY_RE =
  /(?:^|[_.-])(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|authorization|auth[_-]?token|bearer|credential|credentials|signing[_-]?key|webhook[_-]?secret|session[_-]?token|refresh[_-]?token)(?:$|[_.-])|(?:password|passwd|secret|apikey|accesskey|privatekey|clientsecret|authtoken|signingkey|webhooksecret|sessiontoken|refreshtoken)$/i;

/** Values that represent safe placeholders/references rather than plaintext credentials. */
const SAFE_SECRET_PLACEHOLDER_RE =
  /^(?:\[REDACTED(?:_[A-Z0-9_]+)?\]|\$\{[^}]+\}|\{\{[^}]+\}\}|<[^>]+>|\*{3,}|env:[A-Za-z_][A-Za-z0-9_]*)$/;

const PROD_ENV_RE = /^prod(?:uction)?$/i;

const VALID_PERM_SCOPE_SET = new Set<string>(PERMISSION_RULE_SCOPES);
const VALID_PERM_EFFECT_SET = new Set<string>(PERMISSION_RULE_EFFECTS);
const VALID_AUTO_SCOPE_SET = new Set<string>(APPROVAL_AUTO_POLICY_SCOPE_TYPES);
const VALID_AUTO_ACTION_SET = new Set<string>(APPROVAL_AUTO_POLICY_ACTIONS);
const VALID_RISK_SET = new Set<string>(APPROVAL_AUTO_POLICY_RISK_LEVELS);

// ─── General Helpers ──────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function formatChildPath(parentPath: string, key: string): string {
  if (JS_IDENTIFIER_RE.test(key)) {
    return `${parentPath}.${key}`;
  }
  return `${parentPath}[${JSON.stringify(key)}]`;
}

function trimOptionalString(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Safely compute UTF-8 byte length of an arguments object without crashing on
 * cycles, BigInts, or non-standard values.
 */
export function measureArgsPayloadBytes(value: unknown): {
  bytes: number;
  serializable: boolean;
} {
  if (value === undefined) {
    return { bytes: 2, serializable: true }; // "{}"
  }
  try {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== "string") {
      return { bytes: 0, serializable: false };
    }
    return {
      bytes: Buffer.byteLength(serialized, "utf8"),
      serializable: true,
    };
  } catch {
    // Fallback bounded estimator when input contains circular refs or BigInt.
    let estimated = 0;
    const seen = new Set<object>();
    const walk = (node: unknown, depth: number): void => {
      if (
        depth > MAX_WALK_DEPTH ||
        estimated > TOOL_SANDBOX_MAX_ARGS_BYTES + 1
      ) {
        return;
      }
      if (node === null || node === undefined) {
        estimated += 4;
        return;
      }
      if (typeof node === "string") {
        estimated += Buffer.byteLength(node, "utf8") + 2;
        return;
      }
      if (
        typeof node === "number" ||
        typeof node === "boolean" ||
        typeof node === "bigint"
      ) {
        estimated += String(node).length;
        return;
      }
      if (typeof node !== "object") {
        estimated += 8;
        return;
      }
      if (seen.has(node)) {
        estimated += 10;
        return;
      }
      seen.add(node);
      if (Array.isArray(node)) {
        estimated += 2;
        for (const item of node) {
          walk(item, depth + 1);
          estimated += 1;
        }
        return;
      }
      estimated += 2;
      for (const key of Object.getOwnPropertyNames(node)) {
        estimated += Buffer.byteLength(key, "utf8") + 4;
        const descriptor = Object.getOwnPropertyDescriptor(node, key);
        if (descriptor && "value" in descriptor) {
          walk(descriptor.value, depth + 1);
        }
      }
    };
    walk(value, 0);
    return { bytes: estimated, serializable: false };
  }
}

export function isShellToolName(toolName: string): boolean {
  const normalized = toolName.trim().toLowerCase();
  if (!normalized) return false;
  if (TOOL_SANDBOX_SHELL_TOOL_NAMES.has(normalized)) return true;
  // Support namespaced forms such as `local.run_shell` or `sandbox:exec_command`
  const tail = normalized.split(/[.:/]/).pop() ?? "";
  return TOOL_SANDBOX_SHELL_TOOL_NAMES.has(tail);
}

/**
 * Extract effective shell command string from explicit `command` parameter or
 * shell tool `args` (`command` / `cmd` / `script`).
 */
export function extractEffectiveCommand(
  toolName: string,
  args: unknown,
  explicitCommand?: string | null,
): { command: string | null; sourcePath: string | null } {
  if (typeof explicitCommand === "string" && explicitCommand.length > 0) {
    return { command: explicitCommand, sourcePath: "$.command" };
  }
  if (!isShellToolName(toolName) || !isRecord(args)) {
    return { command: null, sourcePath: null };
  }
  for (const key of ["command", "cmd", "script"] as const) {
    if (Object.prototype.hasOwnProperty.call(args, key)) {
      const val = args[key];
      if (typeof val === "string" && val.length > 0) {
        return { command: val, sourcePath: `$.args.${key}` };
      }
    }
  }
  return { command: null, sourcePath: null };
}

/** Extract best-effort filePath hint from tool arguments for pathPrefix rules. */
export function extractFilePathHint(args: unknown): string | null {
  if (!isRecord(args)) return null;
  for (const key of [
    "filePath",
    "file_path",
    "path",
    "targetPath",
    "target_path",
    "file",
    "filename",
    "cwd",
    "workdir",
  ] as const) {
    if (!Object.prototype.hasOwnProperty.call(args, key)) continue;
    const candidate = trimOptionalString(args[key]);
    if (candidate) return candidate;
  }
  return null;
}

/** Extract best-effort targetHost hint from tool arguments for hostPattern rules. */
export function extractTargetHostHint(args: unknown): string | null {
  if (!isRecord(args)) return null;
  for (const key of [
    "targetHost",
    "target_host",
    "host",
    "hostname",
    "domain",
  ] as const) {
    if (!Object.prototype.hasOwnProperty.call(args, key)) continue;
    const candidate = trimOptionalString(args[key]);
    if (candidate) return candidate;
  }
  for (const key of [
    "url",
    "endpoint",
    "uri",
    "baseUrl",
    "base_url",
  ] as const) {
    if (!Object.prototype.hasOwnProperty.call(args, key)) continue;
    const rawUrl = trimOptionalString(args[key]);
    if (!rawUrl) continue;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.hostname) return parsed.hostname;
    } catch {
      // Ignore malformed URLs; fail-safe to null.
    }
  }
  return null;
}

/**
 * Detects PostgreSQL undefined-table (`42P01`) / undefined-column (`42703`)
 * or SQLite missing-table errors so read-only policy queries degrade fail-open.
 */
export function isUnavailableRelationError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as {
    code?: unknown;
    message?: unknown;
    driverError?: { code?: unknown; message?: unknown };
  };
  const code = record.code ?? record.driverError?.code;
  if (code === "42P01" || code === "42703") {
    return true;
  }
  const message = `${typeof record.message === "string" ? record.message : ""} ${typeof record.driverError?.message === "string" ? record.driverError.message : ""}`;
  return /relation\s+["']?[^"']+["']?\s+does not exist|undefined_table|no such table/i.test(
    message,
  );
}

// ─── Layer 1: Schema & Argument Hygiene ───────────────────────────────────────

function classifySecretLeak(
  original: string,
  scrubbed: string,
): { kind: ToolSandboxSecretLeakKind; severity: "high" | "medium" } {
  if (scrubbed.includes("[REDACTED_PEM]")) {
    return { kind: "pem_private_key", severity: "high" };
  }
  if (/\bBearer\s+\[REDACTED\]/i.test(scrubbed)) {
    return { kind: "bearer_token", severity: "high" };
  }
  if (/\bBasic\s+\[REDACTED\]/i.test(scrubbed)) {
    return { kind: "basic_auth", severity: "high" };
  }
  if (scrubbed.includes("[REDACTED_JWT]")) {
    return { kind: "jwt", severity: "high" };
  }
  if (/[a-z][a-z0-9+.-]*:\/\/[^:/@\s]*:\[REDACTED\]@/i.test(scrubbed)) {
    return { kind: "connection_uri", severity: "high" };
  }
  if (KEY_PREFIX_CLASSIFY_RE.test(original)) {
    return { kind: "key_prefix", severity: "high" };
  }
  if (
    scrubbed.includes("[REDACTED_HEX]") ||
    scrubbed.includes("[REDACTED_B64]") ||
    scrubbed.includes("[REDACTED_HIGH_ENTROPY]")
  ) {
    return { kind: "high_entropy_token", severity: "medium" };
  }
  return { kind: "secret_assignment", severity: "high" };
}

function isSensitiveKeyName(keyName: string | null): boolean {
  if (!keyName) return false;
  return SENSITIVE_ARG_KEY_RE.test(keyName);
}

function scanStringForSecretLeak(
  value: string,
  path: string,
  keyName: string | null,
): ToolSandboxSecretLeakFinding | null {
  if (value.length === 0) return null;
  const scrubbed = sanitizeSecrets(value);
  if (scrubbed !== value) {
    const classified = classifySecretLeak(value, scrubbed);
    const preview =
      scrubbed.length > MAX_SECRET_PREVIEW_LENGTH
        ? `${scrubbed.slice(0, MAX_SECRET_PREVIEW_LENGTH)}...`
        : scrubbed;
    return {
      path,
      kind: classified.kind,
      redactedPreview: preview,
      severity: classified.severity,
    };
  }

  // Catch plaintext secrets stored under sensitive field names (e.g., args.password = "hunter2")
  const trimmed = value.trim();
  if (
    isSensitiveKeyName(keyName) &&
    trimmed.length >= 3 &&
    !SAFE_SECRET_PLACEHOLDER_RE.test(trimmed)
  ) {
    return {
      path,
      kind: "sensitive_field",
      redactedPreview: "[REDACTED]",
      severity: "medium",
    };
  }

  return null;
}

export function scanPrototypePollutionKeys(
  rawArgs: unknown,
  rootPath = "$.args",
): string[] {
  if (!isRecord(rawArgs)) return [];
  const found: string[] = [];
  let visited = 0;
  const seen = new Set<object>();

  const walk = (node: unknown, currentPath: string, depth: number): void => {
    if (
      depth > MAX_WALK_DEPTH ||
      visited >= MAX_WALK_NODES ||
      found.length >= MAX_FINDINGS_PER_CALL
    ) {
      return;
    }
    visited += 1;
    if (node === null || typeof node !== "object") return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], `${currentPath}[${i}]`, depth + 1);
      }
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      const childPath = formatChildPath(currentPath, key);
      if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
        if (found.length < MAX_FINDINGS_PER_CALL) {
          found.push(childPath);
        }
      }
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (descriptor && "value" in descriptor) {
        walk(descriptor.value, childPath, depth + 1);
      }
    }
  };

  walk(rawArgs, rootPath, 0);
  return found;
}

export function inspectToolArgumentsHygiene(
  toolName: string,
  rawArgs: unknown,
  explicitCommand?: string | null,
  preDetectedPrototypeKeys?: readonly string[],
): ToolSandboxHygieneLayer {
  const prototypeKeysFound: string[] = [];
  const prototypeKeySet = new Set<string>();
  const nullBytePaths: string[] = [];
  const secretLeakFindings: ToolSandboxSecretLeakFinding[] = [];
  const issues: ToolSandboxHygieneIssue[] = [];

  const pushIssue = (issue: ToolSandboxHygieneIssue): void => {
    if (issues.length < MAX_ISSUES_PER_CALL) {
      issues.push(issue);
    }
  };

  const pushPrototypeKey = (path: string, keyLabel?: string): void => {
    if (prototypeKeySet.has(path)) return;
    prototypeKeySet.add(path);
    if (prototypeKeysFound.length < MAX_FINDINGS_PER_CALL) {
      prototypeKeysFound.push(path);
    }
    const inferredKey = keyLabel ?? path.split(".").pop() ?? "prototype";
    pushIssue({
      code: "prototype_pollution_key",
      severity: "error",
      path,
      message: `Disallowed prototype-pollution key "${inferredKey}" detected at ${path}.`,
    });
  };

  if (Array.isArray(preDetectedPrototypeKeys)) {
    for (const keyPath of preDetectedPrototypeKeys) {
      if (typeof keyPath === "string" && keyPath.length > 0) {
        pushPrototypeKey(keyPath);
      }
    }
  }

  const pushSecretFinding = (finding: ToolSandboxSecretLeakFinding): void => {
    if (secretLeakFindings.length < MAX_FINDINGS_PER_CALL) {
      secretLeakFindings.push(finding);
    }
    pushIssue({
      code: "secret_leak_detected",
      severity: "warning",
      path: finding.path,
      message: `Potential plaintext credential (${finding.kind}) detected at ${finding.path}; value scrubbed to "${finding.redactedPreview}".`,
    });
  };

  let invalidArgsStructure = false;

  // 1. Validate toolName & explicit command for null bytes + secret leaks.
  if (toolName.includes("\0")) {
    nullBytePaths.push("$.toolName");
    pushIssue({
      code: "null_byte_detected",
      severity: "error",
      path: "$.toolName",
      message: "Null byte (\\u0000) detected in toolName.",
    });
  }

  if (typeof explicitCommand === "string" && explicitCommand.length > 0) {
    if (explicitCommand.includes("\0")) {
      nullBytePaths.push("$.command");
      pushIssue({
        code: "null_byte_detected",
        severity: "error",
        path: "$.command",
        message: "Null byte (\\u0000) detected in command.",
      });
    }
    const cmdSecret = scanStringForSecretLeak(
      explicitCommand,
      "$.command",
      null,
    );
    if (cmdSecret) {
      pushSecretFinding(cmdSecret);
    }
  }

  // 2. Validate args container shape (must be undefined/null or a plain object, not array/primitive).
  const hasExplicitArgs = rawArgs !== undefined && rawArgs !== null;
  if (hasExplicitArgs && !isRecord(rawArgs)) {
    invalidArgsStructure = true;
    pushIssue({
      code: "invalid_args_structure",
      severity: "error",
      path: "$.args",
      message: "Tool args must be a JSON object.",
    });
  }

  // 3. Payload size check (> 64 KiB).
  const normalizedArgs = hasExplicitArgs ? rawArgs : {};
  const sizeCheck = measureArgsPayloadBytes(normalizedArgs);
  const payloadBytes = sizeCheck.bytes;
  const oversized = payloadBytes > TOOL_SANDBOX_MAX_ARGS_BYTES;
  if (oversized) {
    pushIssue({
      code: "oversized_payload",
      severity: "error",
      path: "$.args",
      message: `Serialized args payload (${payloadBytes} bytes) exceeds maximum allowed size of ${TOOL_SANDBOX_MAX_ARGS_BYTES} bytes (64 KiB).`,
    });
  }
  if (!sizeCheck.serializable) {
    invalidArgsStructure = true;
    pushIssue({
      code: "invalid_args_structure",
      severity: "error",
      path: "$.args",
      message:
        "Tool args contains non-JSON-serializable values (circular reference or unsupported type).",
    });
  }

  // 4. Deep recursive walk over args for prototype keys, null bytes, and secret leaks.
  let visitedNodes = 0;
  const seenObjects = new Set<object>();

  const walk = (
    node: unknown,
    currentPath: string,
    keyName: string | null,
    depth: number,
  ): void => {
    if (depth > MAX_WALK_DEPTH || visitedNodes >= MAX_WALK_NODES) {
      return;
    }
    visitedNodes += 1;

    if (typeof node === "string") {
      if (node.includes("\0")) {
        nullBytePaths.push(currentPath);
        pushIssue({
          code: "null_byte_detected",
          severity: "error",
          path: currentPath,
          message: `Null byte (\\u0000) detected at ${currentPath}.`,
        });
      }
      const finding = scanStringForSecretLeak(node, currentPath, keyName);
      if (finding) {
        pushSecretFinding(finding);
      }
      return;
    }

    if (typeof node === "number" && !Number.isFinite(node)) {
      invalidArgsStructure = true;
      pushIssue({
        code: "invalid_args_structure",
        severity: "error",
        path: currentPath,
        message: `Non-finite numeric value (${String(node)}) is not permitted at ${currentPath}.`,
      });
      return;
    }

    if (node === null || typeof node !== "object") {
      return;
    }

    if (seenObjects.has(node)) {
      return;
    }
    seenObjects.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], `${currentPath}[${i}]`, keyName, depth + 1);
      }
      return;
    }

    const ownKeys = Object.getOwnPropertyNames(node);
    for (const key of ownKeys) {
      const childPath = formatChildPath(currentPath, key);
      if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
        pushPrototypeKey(childPath, key);
      }
      if (key.includes("\0")) {
        nullBytePaths.push(childPath);
        pushIssue({
          code: "null_byte_detected",
          severity: "error",
          path: childPath,
          message: `Null byte (\\u0000) detected in object key at ${childPath}.`,
        });
      }
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (descriptor && "value" in descriptor) {
        walk(descriptor.value, childPath, key, depth + 1);
      }
    }
  };

  if (isRecord(rawArgs)) {
    walk(rawArgs, "$.args", null, 0);
  }

  const blocked =
    prototypeKeysFound.length > 0 ||
    nullBytePaths.length > 0 ||
    oversized ||
    invalidArgsStructure;
  const passed = !blocked && secretLeakFindings.length === 0;

  return {
    passed,
    blocked,
    payloadBytes,
    maxPayloadBytes: TOOL_SANDBOX_MAX_ARGS_BYTES,
    prototypeKeysFound,
    nullBytePaths,
    oversized,
    secretLeakCount: secretLeakFindings.length,
    secretLeakFindings,
    issues,
  };
}

// ─── Layer 2: Deep Shell Classifier ───────────────────────────────────────────

function mapShellVerdict(
  verdict: ShellReadOnlyVerdict,
): ToolSandboxShellVerdict {
  if (verdict === "read_only_safe") return "read_only";
  if (verdict === "hard_denied") return "hard_denied";
  return "mutating_or_unknown";
}

export function evaluateShellClassificationLayer(
  toolName: string,
  rawArgs: unknown,
  explicitCommand?: string | null,
): ToolSandboxShellLayer {
  const shellTool = isShellToolName(toolName);
  const extracted = extractEffectiveCommand(toolName, rawArgs, explicitCommand);
  const hasCommand = extracted.command !== null;

  if (!shellTool && !hasCommand) {
    return {
      applicable: false,
      commandRedacted: null,
      verdict: null,
      segments: [],
      summary:
        "Not a shell/exec tool call and no command supplied; deep shell classifier skipped.",
    };
  }

  if (!extracted.command || extracted.command.trim().length === 0) {
    return {
      applicable: true,
      commandRedacted: null,
      verdict: "mutating_or_unknown",
      segments: [],
      summary:
        "Shell/exec tool call has empty or missing command; fail-closed as mutating_or_unknown.",
    };
  }

  const classified = classifyReadOnlyShellCommand(extracted.command);
  const mappedVerdict = mapShellVerdict(classified.verdict);
  const segments: ToolSandboxShellSegment[] = classified.segments.map(
    (seg) => ({
      raw: seg.raw,
      command: seg.command,
      verdict: mapShellVerdict(seg.verdict),
      reason: seg.reason,
    }),
  );

  const result: ToolSandboxShellLayer = {
    applicable: true,
    commandRedacted: sanitizeSecrets(extracted.command, {
      maxLength: TOOL_SANDBOX_MAX_PREVIEW_STRING_LENGTH,
    }),
    verdict: mappedVerdict,
    segments,
    summary: sanitizeSecrets(classified.summary, { maxLength: 500 }),
  };

  if (classified.hardDenyCategory) {
    result.hardDenyCategory = classified.hardDenyCategory;
  }

  return result;
}

// ─── Layer 4: Simulated Redacted Tool Preview ─────────────────────────────────

export function buildRedactedToolPreview(
  toolName: string,
  rawArgs: unknown,
  explicitCommand?: string | null,
  preDetectedPrototypeKeys?: readonly string[],
): ToolSandboxRedactedPreviewLayer {
  const safeToolName = sanitizeSecrets(toolName.replace(/\0/g, ""), {
    maxLength: 160,
  });
  const extracted = extractEffectiveCommand(toolName, rawArgs, explicitCommand);
  const redactedCommand =
    extracted.command !== null
      ? sanitizeSecrets(extracted.command.replace(/\0/g, ""), {
          maxLength: TOOL_SANDBOX_MAX_PREVIEW_STRING_LENGTH,
        })
      : null;

  const redactedFieldPaths: string[] = [];
  if (Array.isArray(preDetectedPrototypeKeys)) {
    for (const keyPath of preDetectedPrototypeKeys) {
      if (
        typeof keyPath === "string" &&
        keyPath.length > 0 &&
        !redactedFieldPaths.includes(keyPath)
      ) {
        redactedFieldPaths.push(keyPath);
      }
    }
  }
  let truncated = false;
  let visitedNodes = 0;
  const seenObjects = new Set<object>();

  if (
    extracted.command !== null &&
    redactedCommand !== null &&
    redactedCommand !== extracted.command
  ) {
    redactedFieldPaths.push(extracted.sourcePath ?? "$.command");
  }

  const sanitizeNode = (
    node: unknown,
    currentPath: string,
    keyName: string | null,
    depth: number,
  ): unknown => {
    if (
      visitedNodes >= TOOL_SANDBOX_MAX_PREVIEW_NODES ||
      depth > MAX_WALK_DEPTH
    ) {
      truncated = true;
      return "[TRUNCATED]";
    }
    visitedNodes += 1;

    if (node === null || node === undefined) return node ?? null;

    if (typeof node === "string") {
      const noNull = node.replace(/\0/g, "");
      const scrubbed = sanitizeSecrets(noNull);
      const sensitiveField =
        isSensitiveKeyName(keyName) &&
        noNull.trim().length >= 3 &&
        !SAFE_SECRET_PLACEHOLDER_RE.test(noNull.trim());

      let finalVal = scrubbed;
      if (sensitiveField && scrubbed === noNull) {
        finalVal = "[REDACTED]";
      } else if (sensitiveField && !scrubbed.includes("[REDACTED")) {
        finalVal = "[REDACTED]";
      }

      if (finalVal.length > TOOL_SANDBOX_MAX_PREVIEW_STRING_LENGTH) {
        finalVal = `${finalVal.slice(0, TOOL_SANDBOX_MAX_PREVIEW_STRING_LENGTH)}...[TRUNCATED]`;
        truncated = true;
      }

      if (finalVal !== node && !redactedFieldPaths.includes(currentPath)) {
        redactedFieldPaths.push(currentPath);
      }
      return finalVal;
    }

    if (typeof node === "number") {
      return Number.isFinite(node) ? node : String(node);
    }
    if (typeof node === "boolean") {
      return node;
    }
    if (typeof node === "bigint") {
      return node.toString();
    }
    if (typeof node !== "object") {
      return "[UNSUPPORTED]";
    }
    if (seenObjects.has(node)) {
      truncated = true;
      return "[CIRCULAR]";
    }
    seenObjects.add(node);

    if (Array.isArray(node)) {
      const outArr: unknown[] = [];
      for (let i = 0; i < node.length; i += 1) {
        if (visitedNodes >= TOOL_SANDBOX_MAX_PREVIEW_NODES) {
          truncated = true;
          outArr.push("[TRUNCATED]");
          break;
        }
        outArr.push(
          sanitizeNode(node[i], `${currentPath}[${i}]`, keyName, depth + 1),
        );
      }
      return outArr;
    }

    // Build prototype-safe object skipping prototype pollution keys entirely.
    const safeObj: Record<string, unknown> = {};
    for (const key of Object.getOwnPropertyNames(node)) {
      const childPath = formatChildPath(currentPath, key);
      if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
        if (!redactedFieldPaths.includes(childPath)) {
          redactedFieldPaths.push(childPath);
        }
        continue;
      }
      if (visitedNodes >= TOOL_SANDBOX_MAX_PREVIEW_NODES) {
        truncated = true;
        break;
      }
      const cleanKey = key.replace(/\0/g, "");
      if (cleanKey !== key && !redactedFieldPaths.includes(childPath)) {
        redactedFieldPaths.push(childPath);
      }
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (descriptor && "value" in descriptor) {
        safeObj[cleanKey] = sanitizeNode(
          descriptor.value,
          childPath,
          cleanKey,
          depth + 1,
        );
      }
    }
    return safeObj;
  };

  let sanitizedArgs: Record<string, unknown> = {};
  if (isRecord(rawArgs)) {
    const built = sanitizeNode(rawArgs, "$.args", null, 0);
    if (isRecord(built)) {
      sanitizedArgs = built;
    }
  } else if (rawArgs !== undefined && rawArgs !== null) {
    sanitizedArgs = {
      _invalidArgsType: typeof rawArgs,
    };
    redactedFieldPaths.push("$.args");
  }

  let serializedArgs = "{}";
  try {
    serializedArgs = JSON.stringify(sanitizedArgs);
  } catch {
    serializedArgs = "{}";
  }

  const summaryBase = redactedCommand
    ? `${safeToolName}(command=${JSON.stringify(redactedCommand)})`
    : `${safeToolName}(${serializedArgs})`;
  const auditSummary = sanitizeSecrets(
    summaryBase.replace(/\r?\n+/g, " ").replace(/[ \t]+/g, " "),
    { maxLength: TOOL_SANDBOX_MAX_AUDIT_SUMMARY_LENGTH },
  );

  return {
    toolName: safeToolName,
    command: redactedCommand,
    args: sanitizedArgs,
    auditSummary,
    redactedFieldPaths,
    truncated,
  };
}

// ─── Layer 3: Effective Governance Verdict ────────────────────────────────────

function maxRiskTier(
  a: ToolSandboxRiskTier,
  b: ToolSandboxRiskTier,
): ToolSandboxRiskTier {
  return AUTO_POLICY_RISK_RANK[a] >= AUTO_POLICY_RISK_RANK[b] ? a : b;
}

export function evaluateGovernanceLayer(
  input: ToolSandboxPreflightInput,
  hygiene: ToolSandboxHygieneLayer,
  shellLayer: ToolSandboxShellLayer,
  redactedPreview: ToolSandboxRedactedPreviewLayer,
  policySnapshot: ToolSandboxPolicySnapshot,
  now: Date = new Date(),
): ToolSandboxGovernanceLayer {
  const decisionTrace: string[] = [];
  const matchedRules: ToolSandboxMatchedRule[] = [];
  const toolName = input.toolName.trim();
  const environment = trimOptionalString(input.environment);
  const projectId = trimOptionalString(input.projectId);
  const employeeId = trimOptionalString(input.employeeId);
  const extractedCmd = extractEffectiveCommand(
    toolName,
    input.args,
    input.command,
  );
  const rawCommand = extractedCmd.command;
  const filePathHint = extractFilePathHint(input.args);
  const targetHostHint = extractTargetHostHint(input.args);

  // Determine read-only classification combining Layer 2 deep shell analysis + tool heuristics.
  const shellVerifiedReadOnly =
    shellLayer.applicable && shellLayer.verdict === "read_only";
  const shellHardDenied =
    shellLayer.applicable && shellLayer.verdict === "hard_denied";
  const effectiveReadOnly = shellLayer.applicable
    ? shellVerifiedReadOnly
    : isReadOnlyToolCall({
        toolName,
        command: rawCommand,
        preview: redactedPreview.auditSummary,
      });

  // Compute effective risk tier.
  let effectiveRiskTier: ToolSandboxRiskTier;
  if (shellHardDenied) {
    effectiveRiskTier = "critical";
  } else if (shellVerifiedReadOnly) {
    // Deep shell classifier proved the shell command is strictly read-only.
    // Respect explicit higher caller riskTier if provided; otherwise classify as low.
    effectiveRiskTier = input.riskTier ?? "low";
  } else {
    effectiveRiskTier = inferApprovalRiskLevel({
      toolName,
      command: rawCommand,
      preview: redactedPreview.auditSummary,
      explicitRiskLevel: input.riskTier ?? null,
    });
  }

  // Production environment guard: non-read-only operations in prod/production are at least high risk.
  if (environment && PROD_ENV_RE.test(environment) && !effectiveReadOnly) {
    const elevated = maxRiskTier(effectiveRiskTier, "high");
    if (elevated !== effectiveRiskTier) {
      decisionTrace.push(
        `[Risk] Environment "${environment}" with non-read-only tool elevated effectiveRiskTier from "${effectiveRiskTier}" to "${elevated}".`,
      );
      effectiveRiskTier = elevated;
    }
  }

  // Structural hygiene failures elevate risk to at least high (critical for prototype/null-byte).
  if (hygiene.blocked) {
    effectiveRiskTier = maxRiskTier(
      effectiveRiskTier,
      hygiene.prototypeKeysFound.length > 0 || hygiene.nullBytePaths.length > 0
        ? "critical"
        : "high",
    );
  }

  // Trace Layer 1 summary.
  if (hygiene.blocked) {
    const reasons: string[] = [];
    if (hygiene.prototypeKeysFound.length > 0) {
      reasons.push(`prototype keys (${hygiene.prototypeKeysFound.join(", ")})`);
    }
    if (hygiene.nullBytePaths.length > 0) {
      reasons.push(`null bytes (${hygiene.nullBytePaths.join(", ")})`);
    }
    if (hygiene.oversized) {
      reasons.push(
        `oversized args (${hygiene.payloadBytes} > ${hygiene.maxPayloadBytes} bytes)`,
      );
    }
    if (reasons.length === 0) {
      reasons.push("invalid args structure");
    }
    decisionTrace.push(`[Layer 1 Hygiene] BLOCKED: ${reasons.join("; ")}.`);
  } else if (hygiene.secretLeakCount > 0) {
    decisionTrace.push(
      `[Layer 1 Hygiene] WARNING: ${hygiene.secretLeakCount} potential plaintext secret finding(s) detected and scrubbed in preview.`,
    );
  } else {
    decisionTrace.push(
      `[Layer 1 Hygiene] Passed (${hygiene.payloadBytes} bytes, 0 structural issues, 0 secret leaks).`,
    );
  }

  // Trace Layer 2 summary.
  if (shellLayer.applicable) {
    decisionTrace.push(
      `[Layer 2 Shell] Verdict=${shellLayer.verdict}${shellLayer.hardDenyCategory ? ` (${shellLayer.hardDenyCategory})` : ""}: ${shellLayer.summary}`,
    );
  } else {
    decisionTrace.push(
      `[Layer 2 Shell] Skipped (non-shell tool "${toolName}").`,
    );
  }

  // Evaluate active permission rules via pure `evaluatePermissionRules`.
  const permEval = evaluatePermissionRules(policySnapshot.permissionRules, {
    toolName,
    command: rawCommand,
    filePath: filePathHint,
    targetHost: targetHostHint,
    projectId,
    employeeId,
  });

  const ruleById = new Map<string, PermissionRuleLike>();
  for (const rule of policySnapshot.permissionRules) {
    ruleById.set(rule.id, rule);
  }

  const matchedPermissionRules: Array<{
    rule: PermissionRuleLike;
    reason: string;
  }> = [];
  for (const entry of permEval.trace) {
    if (!entry.matched) continue;
    if (entry.ruleId === NON_OVERRIDABLE_DENYLIST_RULE_ID) continue;
    const rule = ruleById.get(entry.ruleId);
    if (rule) {
      matchedPermissionRules.push({
        rule,
        reason: sanitizeSecrets(entry.reason, { maxLength: 300 }),
      });
    }
  }

  const matchedDenyPermRules = matchedPermissionRules.filter(
    (m) => m.rule.effect === "deny",
  );
  const matchedAskPermRules = matchedPermissionRules.filter(
    (m) => m.rule.effect === "ask",
  );
  const matchedAllowPermRules = matchedPermissionRules.filter(
    (m) => m.rule.effect === "allow",
  );

  // Hard-deny flag across Layer 2 + permission non-overridable denylist.
  const isHardDenied = shellHardDenied || permEval.nonOverridableBlocked;
  const hardDenyCategory: NonOverridableDenyCategory | null =
    shellLayer.hardDenyCategory ?? permEval.nonOverridableCategory ?? null;
  const hardDenyReason = sanitizeSecrets(
    shellHardDenied
      ? shellLayer.summary
      : (permEval.nonOverridableReason ??
          "Blocked by non-overridable destructive command denylist."),
    { maxLength: 300 },
  );

  if (isHardDenied) {
    effectiveRiskTier = "critical";
    matchedRules.push({
      source: "system_denylist",
      ruleId: NON_OVERRIDABLE_DENYLIST_RULE_ID,
      ruleName: "System Non-Overridable Security Denylist",
      scope: "system",
      priority: -1,
      effect: "deny",
      winning: !hygiene.blocked,
      reason: hardDenyReason,
    });
  }

  // Evaluate active approval auto-policy rules via pure `evaluateAutoPolicy`.
  const autoPolicyEval = evaluateAutoPolicy(
    policySnapshot.autoPolicies,
    {
      toolName,
      riskLevel: effectiveRiskTier,
      command: rawCommand,
      preview: redactedPreview.auditSummary,
      readOnly: effectiveReadOnly,
      projectId,
      employeeId,
      hardDenied:
        hygiene.blocked || isHardDenied || matchedDenyPermRules.length > 0,
      hardDenyReason: hygiene.blocked
        ? "Blocked by Layer 1 argument hygiene rejection."
        : isHardDenied
          ? hardDenyReason
          : matchedDenyPermRules.length > 0
            ? `Blocked by permission DENY rule "${matchedDenyPermRules[0].rule.name}".`
            : null,
      now,
    },
    { now },
  );

  const autoPolicyHardDenied =
    autoPolicyEval.decision === "blocked_non_overridable_deny";
  const effectiveHardDenied = isHardDenied || autoPolicyHardDenied;

  if (autoPolicyHardDenied && !isHardDenied) {
    effectiveRiskTier = "critical";
    matchedRules.push({
      source: "system_denylist",
      ruleId: NON_OVERRIDABLE_DENYLIST_RULE_ID,
      ruleName: "System Non-Overridable Security Denylist",
      scope: "system",
      priority: -1,
      effect: "deny",
      winning: !hygiene.blocked,
      reason: sanitizeSecrets(autoPolicyEval.reason, { maxLength: 300 }),
    });
  }

  const autoRuleById = new Map<string, AutoPolicyRuleLike>();
  for (const rule of policySnapshot.autoPolicies) {
    autoRuleById.set(rule.id, rule);
  }

  // Exact deny-first precedence resolution:
  // hygiene_reject > hard_denied > permission_deny > high_risk_require_approval >
  // secret_leak_require_approval > auto_approve / auto_policy_escalate >
  // permission_ask > permission_allow > default_read_only_allow / default_require_approval
  let finalVerdict: ToolSandboxFinalVerdict;
  let verdictSource: ToolSandboxVerdictSource;
  let winningPermissionRuleId: string | null = null;
  let winningAutoPolicyRuleId: string | null = null;

  if (hygiene.blocked) {
    finalVerdict = "deny";
    verdictSource = "hygiene_reject";
    decisionTrace.push(
      "[Layer 3 Precedence] Final verdict DENY via hygiene_reject (structural argument hygiene violation cannot be overridden).",
    );
  } else if (effectiveHardDenied) {
    finalVerdict = "deny";
    verdictSource = "hard_denied";
    decisionTrace.push(
      `[Layer 3 Precedence] Final verdict DENY via hard_denied${hardDenyCategory ? ` [${hardDenyCategory}]` : ""} (non-overridable denylist overrides all allow/auto-approve rules).`,
    );
  } else if (matchedDenyPermRules.length > 0) {
    finalVerdict = "deny";
    verdictSource = "permission_deny";
    winningPermissionRuleId = matchedDenyPermRules[0].rule.id;
    const shadowedAllows = matchedAllowPermRules
      .map((m) => `"${m.rule.name}"`)
      .join(", ");
    decisionTrace.push(
      `[Layer 3 Precedence] Final verdict DENY via permission_deny rule "${matchedDenyPermRules[0].rule.name}" (priority ${matchedDenyPermRules[0].rule.priority})${shadowedAllows ? `; deny-first precedence overrode matching allow rule(s): ${shadowedAllows}` : ""}.`,
    );
  } else if (isHighOrCriticalRisk(effectiveRiskTier)) {
    finalVerdict = "require_approval";
    verdictSource = "high_risk_require_approval";
    decisionTrace.push(
      `[Layer 3 Precedence] Final verdict REQUIRE_APPROVAL via high_risk_require_approval (effectiveRiskTier="${effectiveRiskTier}" cannot be auto-approved or silently allowed).`,
    );
  } else if (hygiene.secretLeakCount > 0) {
    finalVerdict = "require_approval";
    verdictSource = "secret_leak_require_approval";
    decisionTrace.push(
      `[Layer 3 Precedence] Final verdict REQUIRE_APPROVAL via secret_leak_require_approval (${hygiene.secretLeakCount} plaintext credential finding(s) block silent allow/auto-approve).`,
    );
  } else if (autoPolicyEval.decision === "auto_approve") {
    finalVerdict = "auto_approve";
    verdictSource = "auto_approve";
    winningAutoPolicyRuleId = autoPolicyEval.matchedRuleId;
    decisionTrace.push(
      `[Layer 3 Precedence] Final verdict AUTO_APPROVE via approval auto-policy "${autoPolicyEval.matchedRuleName ?? autoPolicyEval.matchedRuleId}" (effectiveRiskTier="${effectiveRiskTier}", readOnly=${String(effectiveReadOnly)}).`,
    );
  } else if (
    autoPolicyEval.decision === "require_cosign" ||
    autoPolicyEval.decision === "escalate_immediately"
  ) {
    finalVerdict = "require_approval";
    verdictSource = "auto_policy_escalate";
    winningAutoPolicyRuleId = autoPolicyEval.matchedRuleId;
    decisionTrace.push(
      `[Layer 3 Precedence] Final verdict REQUIRE_APPROVAL via auto-policy "${autoPolicyEval.matchedRuleName ?? autoPolicyEval.matchedRuleId}" (action=${autoPolicyEval.decision}).`,
    );
  } else if (matchedAskPermRules.length > 0) {
    finalVerdict = "require_approval";
    verdictSource = "permission_ask";
    winningPermissionRuleId = matchedAskPermRules[0].rule.id;
    decisionTrace.push(
      `[Layer 3 Precedence] Final verdict REQUIRE_APPROVAL via permission rule "${matchedAskPermRules[0].rule.name}" (effect=ask, priority ${matchedAskPermRules[0].rule.priority}).`,
    );
  } else if (matchedAllowPermRules.length > 0) {
    finalVerdict = "allow";
    verdictSource = "permission_allow";
    winningPermissionRuleId = matchedAllowPermRules[0].rule.id;
    decisionTrace.push(
      `[Layer 3 Precedence] Final verdict ALLOW via permission rule "${matchedAllowPermRules[0].rule.name}" (effect=allow, priority ${matchedAllowPermRules[0].rule.priority}).`,
    );
  } else if (effectiveReadOnly && effectiveRiskTier === "low") {
    finalVerdict = "allow";
    verdictSource = "default_read_only_allow";
    decisionTrace.push(
      `[Layer 3 Precedence] Final verdict ALLOW via default_read_only_allow (verified read-only low-risk call with no blocking rules).`,
    );
  } else {
    finalVerdict = "require_approval";
    verdictSource = "default_require_approval";
    decisionTrace.push(
      `[Layer 3 Precedence] Final verdict REQUIRE_APPROVAL via default_require_approval (fail-closed default for non-read-only or medium-risk tool call with no matching allow/auto-approve rule).`,
    );
  }

  // Populate matched permission rules (deny rules ordered first for clarity).
  const orderedMatchedPerms = [
    ...matchedDenyPermRules,
    ...matchedAskPermRules,
    ...matchedAllowPermRules,
  ];
  for (const item of orderedMatchedPerms) {
    matchedRules.push({
      source: "permission_rule",
      ruleId: item.rule.id,
      ruleName: item.rule.name,
      scope: item.rule.scope,
      priority: item.rule.priority,
      effect: item.rule.effect,
      winning: winningPermissionRuleId === item.rule.id,
      reason: item.reason,
    });
  }

  // Populate matched approval auto-policy rules from trace.
  for (const entry of autoPolicyEval.trace) {
    if (!entry.matched) continue;
    const rule = autoRuleById.get(entry.ruleId);
    matchedRules.push({
      source: "approval_auto_policy",
      ruleId: entry.ruleId,
      ruleName: entry.ruleName,
      scope: rule?.scopeType ?? "global",
      priority: entry.priority,
      effect: entry.action,
      winning: winningAutoPolicyRuleId === entry.ruleId,
      reason: sanitizeSecrets(entry.reason, { maxLength: 300 }),
    });
  }

  if (policySnapshot.degradedSources.length > 0) {
    decisionTrace.push(
      `[Policy Sources] Fail-open degraded sources (empty/unavailable): ${policySnapshot.degradedSources.join(", ")}.`,
    );
  }

  return {
    finalVerdict,
    verdictSource,
    effectiveRiskTier,
    isReadOnly: effectiveReadOnly,
    matchedRules,
    decisionTrace,
    evaluatedRuleCounts: {
      permissionRules: policySnapshot.permissionRules.length,
      approvalAutoPolicies: policySnapshot.autoPolicies.length,
    },
    degradedSources: [...policySnapshot.degradedSources],
  };
}

// ─── Full 4-Layer Orchestrator (Pure) ─────────────────────────────────────────

export function runToolCallPreflightPure(
  input: ToolSandboxPreflightInput,
  policySnapshot: ToolSandboxPolicySnapshot,
  now: Date = new Date(),
  preDetectedPrototypeKeys?: readonly string[],
): ToolSandboxPreflightResult {
  const toolName = input.toolName.trim();
  const hygiene = inspectToolArgumentsHygiene(
    input.toolName,
    input.args,
    input.command,
    preDetectedPrototypeKeys,
  );
  const shellClassification = evaluateShellClassificationLayer(
    toolName,
    input.args,
    input.command,
  );
  const redactedPreview = buildRedactedToolPreview(
    toolName,
    input.args,
    input.command,
    preDetectedPrototypeKeys,
  );
  const governance = evaluateGovernanceLayer(
    input,
    hygiene,
    shellClassification,
    redactedPreview,
    policySnapshot,
    now,
  );

  return {
    executed: false,
    dryRunOnly: true,
    evaluatedAt: now.toISOString(),
    toolName: sanitizeSecrets(toolName.replace(/\0/g, ""), { maxLength: 160 }),
    environment: trimOptionalString(input.environment),
    projectId: trimOptionalString(input.projectId),
    employeeId: trimOptionalString(input.employeeId),
    hygiene,
    shellClassification,
    governance,
    redactedPreview,
  };
}

// ─── SQL Row Normalizers (Read-Only Parameterized SQL) ────────────────────────

function parseJsonObject<T extends Record<string, unknown>>(
  raw: unknown,
): T | null {
  if (isRecord(raw)) return raw as T;
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) return parsed as T;
    } catch {
      return null;
    }
  }
  return null;
}

export function normalizePermissionRuleRow(
  row: Record<string, unknown>,
): PermissionRuleLike | null {
  const id = trimOptionalString(row.id);
  const name = trimOptionalString(row.name);
  const toolPattern = trimOptionalString(row.toolPattern ?? row.tool_pattern);
  const rawScope = trimOptionalString(row.scope) ?? "global";
  const rawEffect = trimOptionalString(row.effect);
  if (!id || !name || !toolPattern || !rawEffect) return null;
  if (!VALID_PERM_SCOPE_SET.has(rawScope)) return null;
  if (!VALID_PERM_EFFECT_SET.has(rawEffect)) return null;

  const rawPriority = Number(row.priority ?? 100);
  const priority = Number.isFinite(rawPriority) ? Math.trunc(rawPriority) : 100;

  return {
    id,
    name,
    description: trimOptionalString(row.description),
    enabled:
      row.enabled === true || row.enabled === 1 || row.enabled === "true",
    priority,
    scope: rawScope as PermissionRuleScope,
    scopeId: trimOptionalString(row.scopeId ?? row.scope_id),
    effect: rawEffect as PermissionRuleEffect,
    toolPattern,
    commandPattern: trimOptionalString(
      row.commandPattern ?? row.command_pattern,
    ),
    pathPrefix: trimOptionalString(row.pathPrefix ?? row.path_prefix),
    hostPattern: trimOptionalString(row.hostPattern ?? row.host_pattern),
    reason: trimOptionalString(row.reason),
    createdAt:
      row.createdAt instanceof Date || typeof row.createdAt === "string"
        ? row.createdAt
        : row.created_at instanceof Date || typeof row.created_at === "string"
          ? row.created_at
          : null,
  };
}

export function normalizeAutoPolicyRuleRow(
  row: Record<string, unknown>,
): AutoPolicyRuleLike | null {
  const id = trimOptionalString(row.id);
  const name = trimOptionalString(row.name);
  const rawScope =
    trimOptionalString(row.scopeType ?? row.scope_type) ?? "global";
  const rawAction = trimOptionalString(row.action);
  if (!id || !name || !rawAction) return null;
  if (!VALID_AUTO_SCOPE_SET.has(rawScope)) return null;
  if (!VALID_AUTO_ACTION_SET.has(rawAction)) return null;

  const rawConditions = parseJsonObject(
    row.matchConditions ?? row.match_conditions,
  );
  const toolPatterns = Array.isArray(rawConditions?.toolPatterns)
    ? rawConditions.toolPatterns.filter(
        (p): p is string => typeof p === "string" && p.trim().length > 0,
      )
    : [];
  const rawMaxRisk =
    typeof rawConditions?.maxRiskLevel === "string" &&
    VALID_RISK_SET.has(rawConditions.maxRiskLevel)
      ? (rawConditions.maxRiskLevel as ApprovalAutoPolicyRiskLevel)
      : "low";
  const matchConditions: ApprovalAutoPolicyMatchConditions = {
    toolPatterns,
    maxRiskLevel: rawMaxRisk,
    readOnlyOnly: rawConditions?.readOnlyOnly === true,
    ...(typeof rawConditions?.requireActiveMaintenanceWindowId === "string" &&
    rawConditions.requireActiveMaintenanceWindowId.trim().length > 0
      ? {
          requireActiveMaintenanceWindowId:
            rawConditions.requireActiveMaintenanceWindowId.trim(),
        }
      : {}),
  };

  const rawGuardrails = parseJsonObject(row.guardrails);
  const guardrails: ApprovalAutoPolicyGuardrails = {
    maxPerHour:
      typeof rawGuardrails?.maxPerHour === "number" &&
      Number.isFinite(rawGuardrails.maxPerHour)
        ? Math.trunc(rawGuardrails.maxPerHour)
        : DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.maxPerHour,
    maxPerSession:
      typeof rawGuardrails?.maxPerSession === "number" &&
      Number.isFinite(rawGuardrails.maxPerSession)
        ? Math.trunc(rawGuardrails.maxPerSession)
        : DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.maxPerSession,
    tripOnConsecutiveErrors:
      typeof rawGuardrails?.tripOnConsecutiveErrors === "number" &&
      Number.isFinite(rawGuardrails.tripOnConsecutiveErrors)
        ? Math.trunc(rawGuardrails.tripOnConsecutiveErrors)
        : DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.tripOnConsecutiveErrors,
  };

  const rawPriority = Number(row.priority ?? 100);
  const priority = Number.isFinite(rawPriority) ? Math.trunc(rawPriority) : 100;

  return {
    id,
    name,
    enabled:
      row.enabled === true || row.enabled === 1 || row.enabled === "true",
    priority,
    scopeType: rawScope as ApprovalAutoPolicyScopeType,
    scopeId: trimOptionalString(row.scopeId ?? row.scope_id),
    matchConditions,
    action: rawAction as ApprovalAutoPolicyAction,
    guardrails,
    breakerTripped:
      row.breakerTripped === true ||
      row.breaker_tripped === true ||
      row.breakerTripped === 1 ||
      row.breaker_tripped === 1,
    breakerTrippedReason: trimOptionalString(
      row.breakerTrippedReason ?? row.breaker_tripped_reason,
    ),
    expiresAt:
      row.expiresAt instanceof Date || typeof row.expiresAt === "string"
        ? row.expiresAt
        : row.expires_at instanceof Date || typeof row.expires_at === "string"
          ? row.expires_at
          : null,
    createdAt:
      row.createdAt instanceof Date || typeof row.createdAt === "string"
        ? row.createdAt
        : row.created_at instanceof Date || typeof row.created_at === "string"
          ? row.created_at
          : null,
  };
}
