import { createHash } from "crypto";

import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import type {
  ExternalSourceFacts,
  SourceInvestigationKind,
} from "./entities/source-investigation-run.entity";

/** Mandatory bot attribution marker enforced on every outbound writeback comment. */
export const BOT_ATTRIBUTION_MARKER = "[AutoCodeFlow Digital Employee]";

export const MAX_WRITEBACK_COMMENT_LENGTH = 16_000;
export const MAX_TARGET_STATUS_LENGTH = 64;
export const MAX_FACT_LABELS = 50;
export const MAX_FACT_STRING_LENGTH = 160;

/**
 * Normalized external states that signify the ticket/alert has been closed or
 * resolved outside of the active AutoCodeFlow investigation run.
 */
export const CLOSED_OR_RESOLVED_EXTERNAL_STATES: ReadonlySet<string> = new Set([
  "closed",
  "resolved",
  "done",
  "fixed",
  "cancelled",
  "canceled",
  "merged",
  "wontfix",
  "won't fix",
  "duplicate",
  "ignored",
  "completed",
]);

/** Patterns identifying automated/bot accounts rather than human engineers. */
const BOT_ASSIGNEE_PATTERNS: readonly RegExp[] = [
  /\[bot\]$/i,
  /(?:^|[-_.])bot$/i,
  /^bot[-_.]/i,
  /^autocodeflow(?:[-_.].*)?$/i,
  /^digital[-_.]?employee(?:[-_.].*)?$/i,
  /^ai[-_.]?agent(?:[-_.].*)?$/i,
  /^service[-_.]?account(?:[-_.].*)?$/i,
];

const DISALLOWED_CONTROL_CHARS_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export type SourceFactDiffField = "state" | "assignee" | "priority" | "labels";

export interface SourceFactDiff {
  field: SourceFactDiffField;
  before: string | string[] | null;
  after: string | string[] | null;
}

export interface SourceReconcileResult {
  action: "continue" | "pause";
  reason: string | null;
  diffs: SourceFactDiff[];
}

export interface PrepareRedactedWritebackInput {
  comment: string;
  targetStatus?: string | null;
  sourceKind: SourceInvestigationKind;
  externalItemKey: string;
}

export interface PreparedRedactedWriteback {
  redactedComment: string;
  targetStatus: string | null;
  payloadSha256: string;
  canonicalPayload: string;
  attributionMarker: string;
  attributionAdded: boolean;
  hadSecretsRedacted: boolean;
  secretWarnings: string[];
}

function normalizeFactScalar(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(DISALLOWED_CONTROL_CHARS_RE, "").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_FACT_STRING_LENGTH);
}

function normalizeFactLabels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Map<string, string>();
  for (const item of raw) {
    const cleaned = normalizeFactScalar(item);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!unique.has(key)) {
      unique.set(key, cleaned);
    }
    if (unique.size >= MAX_FACT_LABELS) break;
  }
  return Array.from(unique.values()).sort((a, b) =>
    a.toLowerCase().localeCompare(b.toLowerCase()),
  );
}

/**
 * Produces a bounded, secret-scrubbed snapshot of external issue/alert facts.
 */
export function normalizeExternalSourceFacts(
  raw: ExternalSourceFacts | Record<string, unknown> | null | undefined,
): ExternalSourceFacts {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const src = raw as Record<string, unknown>;
  const out: ExternalSourceFacts = {};

  const state = normalizeFactScalar(src.state);
  if (state !== null)
    out.state = sanitizeSecrets(state, { maxLength: MAX_FACT_STRING_LENGTH });

  const assignee = normalizeFactScalar(src.assignee);
  if (assignee !== null) {
    out.assignee = sanitizeSecrets(assignee, {
      maxLength: MAX_FACT_STRING_LENGTH,
    });
  }

  if (typeof src.assigneeIsBot === "boolean") {
    out.assigneeIsBot = src.assigneeIsBot;
  }

  const priority = normalizeFactScalar(src.priority);
  if (priority !== null) {
    out.priority = sanitizeSecrets(priority, {
      maxLength: MAX_FACT_STRING_LENGTH,
    });
  }

  if (Array.isArray(src.labels)) {
    out.labels = normalizeFactLabels(src.labels).map((label) =>
      sanitizeSecrets(label, { maxLength: MAX_FACT_STRING_LENGTH }),
    );
  }

  const updatedAt = normalizeFactScalar(src.updatedAt);
  if (updatedAt !== null) {
    out.updatedAt = updatedAt;
  }

  return out;
}

/**
 * Returns true if the given normalized state represents a closed/resolved ticket.
 */
export function isClosedOrResolvedState(
  state: string | null | undefined,
): boolean {
  if (!state) return false;
  return CLOSED_OR_RESOLVED_EXTERNAL_STATES.has(state.trim().toLowerCase());
}

/**
 * Determines whether an assignee identifier corresponds to a bot/automated agent
 * rather than a human responder.
 */
export function isBotAssignee(
  assignee: string | null | undefined,
  explicitIsBot?: boolean,
): boolean {
  if (typeof explicitIsBot === "boolean") {
    return explicitIsBot;
  }
  if (!assignee) return false;
  const trimmed = assignee.trim();
  if (!trimmed) return false;
  return BOT_ASSIGNEE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function labelsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].toLowerCase() !== b[i].toLowerCase()) return false;
  }
  return true;
}

/**
 * Pure Mid-Run Drift Reconciler.
 *
 * Compares `startFacts` against `currentFacts` across `state`, `assignee`,
 * `priority`, and `labels`:
 *  - Returns `{ action: 'pause', reason, diffs }` whenever the external item was
 *    closed/resolved or reassigned to a human mid-run;
 *  - Otherwise returns `{ action: 'continue', reason: null, diffs }` (with `diffs`
 *    empty when unchanged, or listing non-blocking factual deltas such as priority
 *    or labels updates).
 */
export function reconcileExternalSourceFacts(
  startFacts: ExternalSourceFacts | null | undefined,
  currentFacts: ExternalSourceFacts | null | undefined,
): SourceReconcileResult {
  const before = normalizeExternalSourceFacts(startFacts);
  const after = normalizeExternalSourceFacts(currentFacts);

  const diffs: SourceFactDiff[] = [];
  const pauseReasons: string[] = [];

  // 1. state comparison
  const beforeState = before.state ?? null;
  const afterState = after.state ?? null;
  const stateChanged =
    (beforeState ?? "").toLowerCase() !== (afterState ?? "").toLowerCase();
  if (stateChanged) {
    diffs.push({
      field: "state",
      before: beforeState,
      after: afterState,
    });
    if (isClosedOrResolvedState(afterState)) {
      pauseReasons.push(
        `External item was closed or resolved mid-run (${beforeState ?? "unset"} -> ${afterState}).`,
      );
    }
  }

  // 2. assignee comparison
  const beforeAssignee = before.assignee ?? null;
  const afterAssignee = after.assignee ?? null;
  const assigneeChanged =
    (beforeAssignee ?? "").toLowerCase() !==
    (afterAssignee ?? "").toLowerCase();
  if (assigneeChanged) {
    diffs.push({
      field: "assignee",
      before: beforeAssignee,
      after: afterAssignee,
    });
    if (
      afterAssignee !== null &&
      !isBotAssignee(afterAssignee, after.assigneeIsBot)
    ) {
      pauseReasons.push(
        `External item was reassigned to a human responder mid-run (${beforeAssignee ?? "unassigned"} -> ${afterAssignee}).`,
      );
    }
  }

  // 3. priority comparison (non-blocking factual diff)
  const beforePriority = before.priority ?? null;
  const afterPriority = after.priority ?? null;
  if (
    (beforePriority ?? "").toLowerCase() !== (afterPriority ?? "").toLowerCase()
  ) {
    diffs.push({
      field: "priority",
      before: beforePriority,
      after: afterPriority,
    });
  }

  // 4. labels comparison (order-insensitive, non-blocking factual diff)
  const beforeLabels = before.labels ?? [];
  const afterLabels = after.labels ?? [];
  if (!labelsEqual(beforeLabels, afterLabels)) {
    diffs.push({
      field: "labels",
      before: beforeLabels,
      after: afterLabels,
    });
  }

  if (pauseReasons.length > 0) {
    return {
      action: "pause",
      reason: pauseReasons.join(" "),
      diffs,
    };
  }

  return {
    action: "continue",
    reason: null,
    diffs,
  };
}

/**
 * Inspects a sanitized string relative to its raw input to produce actionable,
 * secret-free warning messages explaining what leak classes were blocked.
 */
function detectSecretLeakWarnings(
  rawText: string,
  sanitizedText: string,
  fieldLabel: string,
): string[] {
  if (rawText === sanitizedText) return [];

  const warnings: string[] = [];
  if (sanitizedText.includes("[REDACTED_PEM]")) {
    warnings.push(
      `Blocked PEM private key material detected in ${fieldLabel} and replaced with [REDACTED_PEM].`,
    );
  }
  if (sanitizedText.includes("[REDACTED_JWT]")) {
    warnings.push(
      `Blocked JWT credential detected in ${fieldLabel} and replaced with [REDACTED_JWT].`,
    );
  }
  if (sanitizedText.includes("[REDACTED_HEX]")) {
    warnings.push(
      `Blocked long hex token/secret detected in ${fieldLabel} and replaced with [REDACTED_HEX].`,
    );
  }
  if (sanitizedText.includes("[REDACTED_B64]")) {
    warnings.push(
      `Blocked high-entropy base64 token detected in ${fieldLabel} and replaced with [REDACTED_B64].`,
    );
  }
  if (sanitizedText.includes("[REDACTED]")) {
    warnings.push(
      `Blocked credential, API key, bearer token, or sensitive assignment detected in ${fieldLabel} and replaced with [REDACTED].`,
    );
  }
  if (warnings.length === 0) {
    warnings.push(
      `Blocked potentially sensitive secret material detected in ${fieldLabel} via redaction scrubber.`,
    );
  }
  return warnings;
}

/**
 * Produces a deterministic canonical JSON string with lexicographically sorted
 * object keys for stable SHA-256 payload hashing.
 */
export function canonicalizeWritebackPayload(payload: {
  sourceKind: SourceInvestigationKind;
  externalItemKey: string;
  redactedComment: string;
  targetStatus: string | null;
}): string {
  return JSON.stringify({
    externalItemKey: payload.externalItemKey,
    redactedComment: payload.redactedComment,
    sourceKind: payload.sourceKind,
    targetStatus: payload.targetStatus,
  });
}

/**
 * Pure Governed Writeback Guard & Secret Scrubber.
 *
 *  1. Strips disallowed control characters and scrubs secrets via `sanitizeSecrets`;
 *  2. Flags every blocked secret-leak category in `secretWarnings` (never echoing
 *     raw secrets);
 *  3. Enforces the mandatory `[AutoCodeFlow Digital Employee]` bot attribution
 *     marker on `redactedComment`;
 *  4. Computes the deterministic 64-hex `payloadSha256` over the redacted payload.
 */
export function prepareRedactedWriteback(
  input: PrepareRedactedWritebackInput,
): PreparedRedactedWriteback {
  const normalizedComment = String(input.comment ?? "")
    .replace(/\r\n/g, "\n")
    .replace(DISALLOWED_CONTROL_CHARS_RE, "")
    .trim();

  const sanitizedCommentBody = sanitizeSecrets(normalizedComment, {
    maxLength: MAX_WRITEBACK_COMMENT_LENGTH,
  });

  const secretWarnings: string[] = detectSecretLeakWarnings(
    normalizedComment,
    sanitizedCommentBody,
    "writeback comment",
  );

  let targetStatus: string | null = null;
  if (typeof input.targetStatus === "string") {
    const cleanedStatus = input.targetStatus
      .replace(DISALLOWED_CONTROL_CHARS_RE, "")
      .trim();
    if (cleanedStatus.length > 0) {
      const sanitizedStatus = sanitizeSecrets(cleanedStatus, {
        maxLength: MAX_TARGET_STATUS_LENGTH,
      });
      secretWarnings.push(
        ...detectSecretLeakWarnings(
          cleanedStatus,
          sanitizedStatus,
          "targetStatus",
        ),
      );
      targetStatus = sanitizedStatus;
    }
  }

  const hasAttribution = sanitizedCommentBody.includes(BOT_ATTRIBUTION_MARKER);
  let redactedComment: string;
  let attributionAdded = false;
  if (hasAttribution) {
    redactedComment = sanitizedCommentBody;
  } else {
    const prefix = `${BOT_ATTRIBUTION_MARKER}\n`;
    const maxBodyLen = Math.max(
      0,
      MAX_WRITEBACK_COMMENT_LENGTH - prefix.length,
    );
    const trimmedBody =
      sanitizedCommentBody.length > maxBodyLen
        ? sanitizedCommentBody.slice(0, maxBodyLen)
        : sanitizedCommentBody;
    redactedComment = trimmedBody
      ? `${prefix}${trimmedBody}`
      : BOT_ATTRIBUTION_MARKER;
    attributionAdded = true;
  }

  const canonicalPayload = canonicalizeWritebackPayload({
    sourceKind: input.sourceKind,
    externalItemKey: String(input.externalItemKey ?? "").trim(),
    redactedComment,
    targetStatus,
  });

  const payloadSha256 = createHash("sha256")
    .update(canonicalPayload, "utf8")
    .digest("hex");

  return {
    redactedComment,
    targetStatus,
    payloadSha256,
    canonicalPayload,
    attributionMarker: BOT_ATTRIBUTION_MARKER,
    attributionAdded,
    hadSecretsRedacted: secretWarnings.length > 0,
    secretWarnings,
  };
}
