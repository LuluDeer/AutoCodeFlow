// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1487 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash } from "crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { DataSource } from "typeorm";

import {
  isApiKeyUser,
  type AuthUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { viewerOwnerTokens } from "../../agent/runtime/agent-session-ownership";
import { AuditService, type AuditLogPayload } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  ACTIVITY_REPLAY_AUDIT_ACTION_EXPORT,
  ACTIVITY_REPLAY_DEFAULT_EXPORT_LIMIT,
  ACTIVITY_REPLAY_DEFAULT_LIMIT,
  ACTIVITY_REPLAY_DEFAULT_WINDOW_DAYS,
  ACTIVITY_REPLAY_EXPORT_SCHEMA_VERSION,
  ACTIVITY_REPLAY_LANES,
  ACTIVITY_REPLAY_MAX_LIMIT,
  ACTIVITY_REPLAY_METADATA_MAX_DEPTH,
  ACTIVITY_REPLAY_METADATA_MAX_ITEMS,
  ACTIVITY_REPLAY_METADATA_MAX_KEYS,
  ACTIVITY_REPLAY_METADATA_STRING_MAX_LENGTH,
  ACTIVITY_REPLAY_MIN_LIMIT,
  ACTIVITY_REPLAY_SUMMARY_MAX_LENGTH,
  ACTIVITY_REPLAY_TITLE_MAX_LENGTH,
  ActivityReplayErrors,
  type ActivityReplayExportDossier,
  type ActivityReplayExportFormat,
  type ActivityReplayExportOptions,
  type ActivityReplayFrame,
  type ActivityReplayFrameStatus,
  type ActivityReplayLane,
  type ActivityReplayLaneCounts,
  type ActivityReplayQueryOptions,
  type ActivityReplayTimeline,
  type ApprovalReplayRow,
  type AuditLogReplayRow,
  type EmployeeReplayRow,
  type MemoryReplayRow,
  type SessionReplayRow,
  type ToolCallReplayRow,
  type TriggerRunReplayRow,
} from "./activity-replay.types";

const DAY_MS = 86_400_000;

const LANE_SET: ReadonlySet<string> = new Set(ACTIVITY_REPLAY_LANES);

const LANE_SORT_ORDER: Readonly<Record<ActivityReplayLane, number>> = {
  trigger: 0,
  session: 1,
  tool: 2,
  approval: 3,
  memory: 4,
  audit: 5,
};

const SENSITIVE_METADATA_KEY_RE =
  /pass(word|phrase)?|secret|token|api[-_]?key|auth(orization)?|cookie|credential|private[-_]?key|access[-_]?key|bearer|jwt|dsn|connection[-_]?string/i;

const AUDIT_BLOCKED_ACTION_RE =
  /(deny|denied|block|blocked|reject|rejected|forbid|forbidden)/i;

const AUDIT_WARN_ACTION_RE =
  /(revoke|revoked|expire|expired|archive|archived)/i;

const REDACTED_SENSITIVE_MEMORY_PLACEHOLDER = "[REDACTED_SENSITIVE_MEMORY]";

/**
 * Detects PostgreSQL undefined-table (`42P01`) / undefined-column (`42703`)
 * errors so optional replay lanes degrade fail-open without failing healthy
 * lanes.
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
  const message = String(record.message ?? record.driverError?.message ?? "");
  return /relation\s+"?[\w.]+"?\s+does not exist|no such table/i.test(message);
}

/**
 * Parses comma-separated string or array of lane names into a deduplicated list
 * in canonical lane order. Rejects unknown lane names with 400.
 */
export function parseReplayLanes(
  raw?: string | readonly string[] | null,
): ActivityReplayLane[] {
  if (raw === undefined || raw === null) {
    return [...ACTIVITY_REPLAY_LANES];
  }

  let tokens: string[];
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [...ACTIVITY_REPLAY_LANES];
    tokens = trimmed
      .split(",")
      .map((part) => part.trim().toLowerCase())
      .filter((part) => part.length > 0);
  } else if (Array.isArray(raw)) {
    tokens = raw
      .map((item) =>
        String(item ?? "")
          .trim()
          .toLowerCase(),
      )
      .filter((item) => item.length > 0);
  } else {
    throw ActivityReplayErrors.invalidLane(String(raw));
  }

  if (tokens.length === 0) {
    return [...ACTIVITY_REPLAY_LANES];
  }

  const invalid = tokens.filter((tok) => !LANE_SET.has(tok));
  if (invalid.length > 0) {
    throw ActivityReplayErrors.invalidLane(invalid.join(", "));
  }

  const chosen = new Set(tokens);
  return ACTIVITY_REPLAY_LANES.filter((lane) => chosen.has(lane));
}

/** Clamps page limit into `[1, 200]`, falling back to the given default. */
export function normalizeReplayLimit(
  raw?: number,
  fallback: number = ACTIVITY_REPLAY_DEFAULT_LIMIT,
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return fallback;
  }
  return Math.max(
    ACTIVITY_REPLAY_MIN_LIMIT,
    Math.min(ACTIVITY_REPLAY_MAX_LIMIT, Math.trunc(raw)),
  );
}

/** Converts a Date or timestamp string to epoch ms, or null if invalid. */
export function toTimestampMs(
  value: Date | string | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const ms =
    value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

/** Converts a Date or timestamp string to ISO-8601 UTC string, or null if invalid. */
export function toIsoOrNull(
  value: Date | string | null | undefined,
): string | null {
  const ms = toTimestampMs(value);
  return ms === null ? null : new Date(ms).toISOString();
}

export interface ParsedReplayCursor {
  ms: number;
  date: Date;
  iso: string;
  laneOrder: number | null;
  eventId: string | null;
  entityId: string | null;
}

const CURSOR_LANE_ORDER_RE = /^[0-5]$/;
const CURSOR_EVENT_ID_RE = /^[^\s|]{1,160}$/;

function compareStringsAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Encodes a lossless composite keyset cursor `<iso>|<laneOrder>|<eventId>` so
 * same-millisecond frames across lanes or within the same lane are never dropped.
 */
export function encodeReplayCursor(
  frame: Pick<ActivityReplayFrame, "occurredAt" | "lane" | "eventId">,
): string {
  const laneOrder = LANE_SORT_ORDER[frame.lane];
  return `${frame.occurredAt}|${laneOrder}|${frame.eventId}`;
}

/**
 * Parses either a composite `<iso>|<laneOrder>|<eventId>` cursor or a legacy
 * bare ISO-8601 timestamp cursor. Throws `ACTIVITY_REPLAY_INVALID_CURSOR` (400)
 * on malformed inputs.
 */
export function parseReplayCursor(raw: string): ParsedReplayCursor {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 220) {
    throw ActivityReplayErrors.invalidCursor();
  }

  if (!trimmed.includes("|")) {
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) {
      throw ActivityReplayErrors.invalidCursor();
    }
    const date = new Date(ms);
    return {
      ms,
      date,
      iso: date.toISOString(),
      laneOrder: null,
      eventId: null,
      entityId: null,
    };
  }

  const parts = trimmed.split("|");
  if (parts.length !== 3) {
    throw ActivityReplayErrors.invalidCursor();
  }
  const [isoPart, laneOrderPart, eventIdPart] = parts;
  const ms = Date.parse(isoPart);
  if (
    !isoPart ||
    !Number.isFinite(ms) ||
    !CURSOR_LANE_ORDER_RE.test(laneOrderPart) ||
    !CURSOR_EVENT_ID_RE.test(eventIdPart)
  ) {
    throw ActivityReplayErrors.invalidCursor();
  }
  const laneOrder = Number(laneOrderPart);
  const laneName = ACTIVITY_REPLAY_LANES[laneOrder];
  const prefix = `${laneName}:`;
  const entityId =
    eventIdPart.startsWith(prefix) && eventIdPart.length > prefix.length
      ? eventIdPart.slice(prefix.length)
      : null;

  const date = new Date(ms);
  return {
    ms,
    date,
    iso: date.toISOString(),
    laneOrder,
    eventId: eventIdPart,
    entityId,
  };
}

export interface ResolvedReplayTimeBounds {
  fromDate: Date;
  toDate: Date;
  cursorDate: Date | null;
  fromMs: number;
  toMs: number;
  cursorMs: number | null;
  cursorLaneOrder: number | null;
  cursorEventId: string | null;
  cursorEntityId: string | null;
  fromIso: string;
  toIso: string;
}

/**
 * Validates and resolves `from`, `to`, and `cursor` into deterministic UTC
 * bounds. Defaults `to = now` and `from = to - 14 days`.
 */
export function resolveReplayTimeBounds(input: {
  from?: string;
  to?: string;
  cursor?: string;
  now?: Date;
}): ResolvedReplayTimeBounds {
  const now = input.now ?? new Date();

  let toMs: number;
  if (input.to !== undefined && input.to.trim() !== "") {
    const parsed = Date.parse(input.to);
    if (!Number.isFinite(parsed)) {
      throw ActivityReplayErrors.invalidRange(
        "'to' must be a valid ISO-8601 timestamp",
      );
    }
    toMs = parsed;
  } else {
    toMs = now.getTime();
  }

  let fromMs: number;
  if (input.from !== undefined && input.from.trim() !== "") {
    const parsed = Date.parse(input.from);
    if (!Number.isFinite(parsed)) {
      throw ActivityReplayErrors.invalidRange(
        "'from' must be a valid ISO-8601 timestamp",
      );
    }
    fromMs = parsed;
  } else {
    fromMs = toMs - ACTIVITY_REPLAY_DEFAULT_WINDOW_DAYS * DAY_MS;
  }

  if (fromMs > toMs) {
    throw ActivityReplayErrors.invalidRange(
      "'from' must be earlier than or equal to 'to'",
    );
  }

  let parsedCursor: ParsedReplayCursor | null = null;
  if (input.cursor !== undefined && input.cursor.trim() !== "") {
    parsedCursor = parseReplayCursor(input.cursor);
  }

  const fromDate = new Date(fromMs);
  const toDate = new Date(toMs);

  return {
    fromDate,
    toDate,
    cursorDate: parsedCursor ? parsedCursor.date : null,
    fromMs,
    toMs,
    cursorMs: parsedCursor ? parsedCursor.ms : null,
    cursorLaneOrder: parsedCursor ? parsedCursor.laneOrder : null,
    cursorEventId: parsedCursor ? parsedCursor.eventId : null,
    cursorEntityId: parsedCursor ? parsedCursor.entityId : null,
    fromIso: fromDate.toISOString(),
    toIso: toDate.toISOString(),
  };
}

/**
 * Scrubs secrets via `sanitizeSecrets` and collapses line breaks into a bounded
 * single-line string suitable for timeline titles and summaries.
 */
export function scrubReplayText(
  raw: string | null | undefined,
  maxLength: number = ACTIVITY_REPLAY_SUMMARY_MAX_LENGTH,
): string {
  if (typeof raw !== "string") return "";
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  return sanitizeSecrets(collapsed, { maxLength });
}

/**
 * Scrubs an optional identifier string (`sessionId` / `correlationId`) so even
 * unexpected token-like payloads are redacted while valid UUIDs pass intact.
 */
function scrubOptionalId(raw: string | null | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return sanitizeSecrets(trimmed, { maxLength: 160 });
}

/**
 * Recursively scrubs every string value through `sanitizeSecrets` and masks
 * sensitive key names (`password`, `token`, `secret`, `apiKey`, etc.) with
 * `"[REDACTED]"`. Caps depth, key count, and array length for safety.
 */
export function sanitizeReplayValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    return sanitizeSecrets(value, {
      maxLength: ACTIVITY_REPLAY_METADATA_STRING_MAX_LENGTH,
    });
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (value instanceof Date) {
    return toIsoOrNull(value);
  }
  if (depth >= ACTIVITY_REPLAY_METADATA_MAX_DEPTH) {
    return "[TRUNCATED]";
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, ACTIVITY_REPLAY_METADATA_MAX_ITEMS)
      .map((item) => sanitizeReplayValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).slice(
      0,
      ACTIVITY_REPLAY_METADATA_MAX_KEYS,
    );
    for (const [key, entryVal] of entries) {
      if (SENSITIVE_METADATA_KEY_RE.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = sanitizeReplayValue(entryVal, depth + 1);
      }
    }
    return out;
  }
  return sanitizeSecrets(String(value), {
    maxLength: ACTIVITY_REPLAY_METADATA_STRING_MAX_LENGTH,
  });
}

export function sanitizeReplayMetadata(
  input: Record<string, unknown>,
): Record<string, unknown> {
  const sanitized = sanitizeReplayValue(input, 0);
  if (sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)) {
    return sanitized as Record<string, unknown>;
  }
  return {};
}

export function createEmptyLaneCounts(): ActivityReplayLaneCounts {
  return {
    trigger: 0,
    session: 0,
    tool: 0,
    approval: 0,
    memory: 0,
    audit: 0,
  };
}

// ── Per-Lane Status Mapping & Frame Normalizers ─────────────────────────────

function mapTriggerRunStatus(status: string): ActivityReplayFrameStatus {
  switch (status) {
    case "succeeded":
    case "running":
      return "ok";
    case "skipped":
      return "warn";
    case "failed":
      return "error";
    default:
      return "warn";
  }
}

function mapSessionStatus(status: string): ActivityReplayFrameStatus {
  switch (status) {
    case "succeeded":
    case "running":
    case "pending":
      return "ok";
    case "waiting_input":
    case "aborted":
      return "warn";
    case "budget_exceeded":
      return "blocked";
    case "failed":
      return "error";
    default:
      return "warn";
  }
}

function mapToolCallStatus(status: string): ActivityReplayFrameStatus {
  switch (status) {
    case "ok":
    case "in_flight":
      return "ok";
    case "awaiting_approval":
      return "warn";
    case "denied":
    case "circuit_open":
      return "blocked";
    case "error":
    case "timeout":
      return "error";
    default:
      return "warn";
  }
}

function mapApprovalStatus(status: string): ActivityReplayFrameStatus {
  switch (status) {
    case "granted":
    case "consumed":
      return "ok";
    case "pending":
    case "expired":
      return "warn";
    case "denied":
    case "revoked":
      return "blocked";
    default:
      return "warn";
  }
}

function mapMemoryStatus(
  status: string,
  outcome: string | null,
): ActivityReplayFrameStatus {
  if (outcome === "failed") return "error";
  if (
    status === "pending_review" ||
    status === "archived" ||
    status === "superseded" ||
    outcome === "cancelled"
  ) {
    return "warn";
  }
  return "ok";
}

function mapAuditStatus(
  action: string,
  result: string | null,
): ActivityReplayFrameStatus {
  if (result === "failure") return "error";
  if (AUDIT_BLOCKED_ACTION_RE.test(action)) return "blocked";
  if (AUDIT_WARN_ACTION_RE.test(action)) return "warn";
  return "ok";
}

export function normalizeTriggerRunFrame(
  row: TriggerRunReplayRow,
): ActivityReplayFrame | null {
  const occurredAt = toIsoOrNull(row.startedAt) ?? toIsoOrNull(row.createdAt);
  if (!occurredAt) return null;

  const source = scrubReplayText(row.triggerSource, 32) || "unknown";
  const rawStatus = scrubReplayText(row.status, 32) || "unknown";
  const title = scrubReplayText(
    `Trigger run (${source}) — ${rawStatus}`,
    ACTIVITY_REPLAY_TITLE_MAX_LENGTH,
  );
  const summarySource =
    row.errorSummary ||
    row.skipReason ||
    row.summaryText ||
    `Trigger ${row.triggerId} (${source}) ${rawStatus}`;
  const summary = scrubReplayText(
    summarySource,
    ACTIVITY_REPLAY_SUMMARY_MAX_LENGTH,
  );

  const sessionId = scrubOptionalId(row.resultRef);
  const correlationId = scrubOptionalId(row.triggerId);

  return {
    eventId: `trigger:${row.id}`,
    lane: "trigger",
    occurredAt,
    title,
    status: mapTriggerRunStatus(row.status),
    summary,
    entityId: String(row.id),
    ...(sessionId ? { sessionId } : {}),
    ...(correlationId ? { correlationId } : {}),
    metadata: sanitizeReplayMetadata({
      triggerId: row.triggerId,
      triggerSource: row.triggerSource,
      rawStatus: row.status,
      durationMs: row.durationMs,
      skipReason: row.skipReason,
      endedAt: toIsoOrNull(row.endedAt),
      resultRef: row.resultRef,
    }),
  };
}

export function normalizeSessionFrame(
  row: SessionReplayRow,
): ActivityReplayFrame | null {
  const occurredAt = toIsoOrNull(row.createdAt);
  if (!occurredAt) return null;

  const kind = scrubReplayText(row.kind, 40) || "session";
  const rawStatus = scrubReplayText(row.status, 40) || "unknown";
  const titleRaw = row.title
    ? `Session (${kind}): ${row.title}`
    : `Session (${kind}) — ${rawStatus}`;
  const title = scrubReplayText(titleRaw, ACTIVITY_REPLAY_TITLE_MAX_LENGTH);

  const summaryRaw =
    row.errorMessage ||
    row.waitingFor ||
    row.summary ||
    `Session ${kind} (${rawStatus}, steps=${row.totalSteps ?? 0}, tools=${row.totalToolCalls ?? 0})`;
  const summary = scrubReplayText(
    summaryRaw,
    ACTIVITY_REPLAY_SUMMARY_MAX_LENGTH,
  );

  const sessionId = scrubOptionalId(row.id);
  const correlationId = scrubOptionalId(row.parentSessionId ?? row.id);

  return {
    eventId: `session:${row.id}`,
    lane: "session",
    occurredAt,
    title,
    status: mapSessionStatus(row.status),
    summary,
    entityId: String(row.id),
    ...(sessionId ? { sessionId } : {}),
    ...(correlationId ? { correlationId } : {}),
    metadata: sanitizeReplayMetadata({
      kind: row.kind,
      rawStatus: row.status,
      triggerSource: row.triggerSource,
      createdBy: row.createdBy,
      parentSessionId: row.parentSessionId,
      totalSteps: Number(row.totalSteps ?? 0),
      totalTokensIn: Number(row.totalTokensIn ?? 0),
      totalTokensOut: Number(row.totalTokensOut ?? 0),
      totalToolCalls: Number(row.totalToolCalls ?? 0),
      startedAt: toIsoOrNull(row.startedAt),
      finishedAt: toIsoOrNull(row.finishedAt),
    }),
  };
}

export function normalizeToolCallFrame(
  row: ToolCallReplayRow,
): ActivityReplayFrame | null {
  const occurredAt = toIsoOrNull(row.createdAt);
  if (!occurredAt) return null;

  const toolName = scrubReplayText(row.toolName, 80) || "unknown_tool";
  const tier = scrubReplayText(row.tier, 24) || "read";
  const rawStatus = scrubReplayText(row.status, 32) || "unknown";
  const title = scrubReplayText(
    `Tool ${toolName} [${tier}] — ${rawStatus}`,
    ACTIVITY_REPLAY_TITLE_MAX_LENGTH,
  );

  const durationMs = Number(row.durationMs ?? 0);
  const summaryRaw =
    row.errorMessage ||
    `Executed ${toolName} (${tier}, ${durationMs}ms, status=${rawStatus})`;
  const summary = scrubReplayText(
    summaryRaw,
    ACTIVITY_REPLAY_SUMMARY_MAX_LENGTH,
  );

  const sessionId = scrubOptionalId(row.sessionId);
  const correlationId = scrubOptionalId(
    row.approvalId ?? row.toolCallId ?? row.stepId ?? row.sessionId,
  );

  return {
    eventId: `tool:${row.id}`,
    lane: "tool",
    occurredAt,
    title,
    status: mapToolCallStatus(row.status),
    summary,
    entityId: String(row.id),
    ...(sessionId ? { sessionId } : {}),
    ...(correlationId ? { correlationId } : {}),
    metadata: sanitizeReplayMetadata({
      toolName: row.toolName,
      tier: row.tier,
      rawStatus: row.status,
      durationMs,
      approvalId: row.approvalId,
      stepId: row.stepId,
      toolCallId: row.toolCallId,
      resultTruncated: Boolean(row.resultTruncated),
      stateChangedAt: toIsoOrNull(row.stateChangedAt),
    }),
  };
}

export function normalizeApprovalFrame(
  row: ApprovalReplayRow,
): ActivityReplayFrame | null {
  const occurredAt = toIsoOrNull(row.createdAt);
  if (!occurredAt) return null;

  const toolName = scrubReplayText(row.toolName, 80) || "unknown_tool";
  const scope = scrubReplayText(row.scope, 24) || "once";
  const rawStatus = scrubReplayText(row.status, 32) || "unknown";
  const title = scrubReplayText(
    `Approval ${toolName} (${scope}) — ${rawStatus}`,
    ACTIVITY_REPLAY_TITLE_MAX_LENGTH,
  );

  const summaryRaw =
    row.reason ||
    `Approval ${row.approvalKey} (${rawStatus}${row.decidedBy ? `, decidedBy=${row.decidedBy}` : ""})`;
  const summary = scrubReplayText(
    summaryRaw,
    ACTIVITY_REPLAY_SUMMARY_MAX_LENGTH,
  );

  const sessionId = scrubOptionalId(row.sessionId);
  const correlationId = scrubOptionalId(row.approvalKey);

  return {
    eventId: `approval:${row.id}`,
    lane: "approval",
    occurredAt,
    title,
    status: mapApprovalStatus(row.status),
    summary,
    entityId: String(row.id),
    ...(sessionId ? { sessionId } : {}),
    ...(correlationId ? { correlationId } : {}),
    metadata: sanitizeReplayMetadata({
      approvalKey: row.approvalKey,
      toolName: row.toolName,
      rawStatus: row.status,
      scope: row.scope,
      decidedBy: row.decidedBy,
      decidedAt: toIsoOrNull(row.decidedAt),
      consumedAt: toIsoOrNull(row.consumedAt),
      revokedBy: row.revokedBy,
      revokedAt: toIsoOrNull(row.revokedAt),
      requiredApprovers: Number(row.requiredApprovers ?? 1),
      cosignStatus: row.cosignStatus,
    }),
  };
}

export function normalizeMemoryFrame(
  row: MemoryReplayRow,
): ActivityReplayFrame | null {
  const occurredAt = toIsoOrNull(row.createdAt) ?? toIsoOrNull(row.updatedAt);
  if (!occurredAt) return null;

  const scope = scrubReplayText(row.scope, 24) || "fact";
  const kind = scrubReplayText(row.kind, 24) || "fact";
  const rawStatus = scrubReplayText(row.status, 24) || "active";
  const title = scrubReplayText(
    `Memory (${scope}/${kind}) — ${rawStatus}`,
    ACTIVITY_REPLAY_TITLE_MAX_LENGTH,
  );

  const summary =
    row.sensitivity === "sensitive"
      ? REDACTED_SENSITIVE_MEMORY_PLACEHOLDER
      : scrubReplayText(row.content, 280) || `Memory entry ${row.id}`;

  const correlationId = scrubOptionalId(row.sourceId ?? row.sourceThreadId);

  return {
    eventId: `memory:${row.id}`,
    lane: "memory",
    occurredAt,
    title,
    status: mapMemoryStatus(row.status, row.outcome),
    summary,
    entityId: String(row.id),
    ...(correlationId ? { correlationId } : {}),
    metadata: sanitizeReplayMetadata({
      scope: row.scope,
      kind: row.kind,
      rawStatus: row.status,
      outcome: row.outcome,
      sensitivity: row.sensitivity,
      sourceType: row.sourceType,
      sourceId: row.sourceId,
      sourceThreadId: row.sourceThreadId,
      tags: row.tags,
      importance: Number(row.importance ?? 0.5),
      accessCount: Number(row.accessCount ?? 0),
      vitality: Number(row.vitality ?? 1),
      updatedAt: toIsoOrNull(row.updatedAt),
    }),
  };
}

function readDetailString(
  detail: Record<string, unknown> | null,
  keys: readonly string[],
): string | undefined {
  if (!detail || typeof detail !== "object") return undefined;
  for (const key of keys) {
    const candidate = detail[key];
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return undefined;
}

export function normalizeAuditLogFrame(
  row: AuditLogReplayRow,
): ActivityReplayFrame | null {
  const occurredAt = toIsoOrNull(row.createdAt);
  if (!occurredAt) return null;

  const action = scrubReplayText(row.action, 96) || "audit.event";
  const result = scrubReplayText(row.result ?? "success", 24) || "success";
  const actor = scrubReplayText(row.username ?? "system", 64) || "system";
  const resource =
    scrubReplayText(row.resource ?? "employee", 48) || "employee";
  const resourceId = row.resourceId ? scrubReplayText(row.resourceId, 96) : "";

  const title = scrubReplayText(
    `Audit ${action} (${result})`,
    ACTIVITY_REPLAY_TITLE_MAX_LENGTH,
  );

  const detail =
    row.detail && typeof row.detail === "object" && !Array.isArray(row.detail)
      ? row.detail
      : null;

  const detailNote = readDetailString(detail, ["reason", "summary", "format"]);
  const baseSummary = `Actor ${actor} performed ${action} on ${resource}${
    resourceId ? `:${resourceId}` : ""
  }`;
  const summary = scrubReplayText(
    detailNote ? `${baseSummary} — ${detailNote}` : baseSummary,
    ACTIVITY_REPLAY_SUMMARY_MAX_LENGTH,
  );

  const sessionId = scrubOptionalId(readDetailString(detail, ["sessionId"]));
  const correlationId = scrubOptionalId(
    readDetailString(detail, [
      "correlationId",
      "approvalKey",
      "grantId",
      "triggerId",
      "memoryId",
      "sopId",
    ]) ?? row.resourceId,
  );

  return {
    eventId: `audit:${row.id}`,
    lane: "audit",
    occurredAt,
    title,
    status: mapAuditStatus(row.action, row.result),
    summary,
    entityId: String(row.id),
    ...(sessionId ? { sessionId } : {}),
    ...(correlationId ? { correlationId } : {}),
    metadata: sanitizeReplayMetadata({
      action: row.action,
      resource: row.resource,
      resourceId: row.resourceId,
      username: row.username,
      result: row.result ?? "success",
      detail,
    }),
  };
}

// ── Chronological Merge & Keyset Pagination ─────────────────────────────────

/**
 * Deterministically filters frames by `[fromMs, toMs]` and keyset cursor
 * (composite `(occurredAt DESC, laneOrder ASC, eventId DESC)` tuple or legacy
 * bare `occurredAt < cursorMs`), sorts chronologically descending, slices to
 * `limit`, and computes composite `nextCursor` and per-lane counts.
 */
export function mergeAndPaginateReplayFrames(input: {
  frames: readonly ActivityReplayFrame[];
  fromMs: number;
  toMs: number;
  cursorMs: number | null;
  cursorLaneOrder?: number | null;
  cursorEventId?: string | null;
  limit: number;
}): {
  frames: ActivityReplayFrame[];
  laneCounts: ActivityReplayLaneCounts;
  totalFrames: number;
  nextCursor: string | null;
} {
  const hasCompositeCursor =
    input.cursorMs !== null &&
    typeof input.cursorLaneOrder === "number" &&
    typeof input.cursorEventId === "string" &&
    input.cursorEventId.length > 0;

  const filtered: Array<{ frame: ActivityReplayFrame; ms: number }> = [];
  for (const frame of input.frames) {
    const ms = toTimestampMs(frame.occurredAt);
    if (ms === null) continue;
    if (ms < input.fromMs || ms > input.toMs) continue;
    if (input.cursorMs !== null) {
      if (hasCompositeCursor) {
        if (ms > input.cursorMs) continue;
        if (ms === input.cursorMs) {
          const laneOrder = LANE_SORT_ORDER[frame.lane];
          if (laneOrder < input.cursorLaneOrder!) continue;
          if (
            laneOrder === input.cursorLaneOrder! &&
            compareStringsAsc(frame.eventId, input.cursorEventId!) >= 0
          ) {
            continue;
          }
        }
      } else if (ms >= input.cursorMs) {
        continue;
      }
    }
    filtered.push({ frame, ms });
  }

  filtered.sort((a, b) => {
    if (b.ms !== a.ms) return b.ms - a.ms;
    const laneDiff =
      LANE_SORT_ORDER[a.frame.lane] - LANE_SORT_ORDER[b.frame.lane];
    if (laneDiff !== 0) return laneDiff;
    return compareStringsAsc(b.frame.eventId, a.frame.eventId);
  });

  const hasMore = filtered.length > input.limit;
  const pageFrames = filtered.slice(0, input.limit).map((item) => item.frame);

  const laneCounts = createEmptyLaneCounts();
  for (const frame of pageFrames) {
    laneCounts[frame.lane] += 1;
  }

  const nextCursor =
    hasMore && pageFrames.length > 0
      ? encodeReplayCursor(pageFrames[pageFrames.length - 1])
      : null;

  return {
    frames: pageFrames,
    laneCounts,
    totalFrames: pageFrames.length,
    nextCursor,
  };
}

// ── Deterministic Forensic Slice Dossier Rendering ──────────────────────────

function formatCompactUtcStamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/**
 * Renders a deterministic, SHA-256 checksummed, secret-scrubbed forensic
 * timeline dossier in Markdown or JSON format.
 */
export function renderForensicExportDossier(input: {
  timeline: ActivityReplayTimeline;
  selectedLanes: readonly ActivityReplayLane[];
  format: ActivityReplayExportFormat;
  generatedAt: Date;
}): ActivityReplayExportDossier {
  const { timeline, selectedLanes, format, generatedAt } = input;
  const generatedAtIso = generatedAt.toISOString();
  const safeShortId =
    timeline.employeeId.replace(/[^a-zA-Z0-9-]/g, "").slice(0, 8) || "employee";
  const ext = format === "json" ? "json" : "md";
  const filename = `activity-replay-${safeShortId}-${formatCompactUtcStamp(generatedAt)}.${ext}`;

  let content: string;
  if (format === "json") {
    const payload = {
      schemaVersion: ACTIVITY_REPLAY_EXPORT_SCHEMA_VERSION,
      employeeId: timeline.employeeId,
      employeeName: timeline.employeeName,
      from: timeline.from,
      to: timeline.to,
      lanes: [...selectedLanes],
      degradedLanes: [...timeline.degradedLanes],
      laneCounts: { ...timeline.laneCounts },
      frameCount: timeline.frames.length,
      scrubbed: true as const,
      generatedAt: generatedAtIso,
      frames: timeline.frames.map((frame) => ({
        eventId: frame.eventId,
        lane: frame.lane,
        occurredAt: frame.occurredAt,
        status: frame.status,
        title: frame.title,
        summary: frame.summary,
        entityId: frame.entityId,
        ...(frame.sessionId ? { sessionId: frame.sessionId } : {}),
        ...(frame.correlationId ? { correlationId: frame.correlationId } : {}),
        metadata: sanitizeReplayMetadata(frame.metadata),
      })),
    };
    // Every leaf string inside `payload` has already passed through `sanitizeSecrets`
    // and sensitive metadata keys are redacted to "[REDACTED]".
    content = `${JSON.stringify(payload, null, 2)}\n`;
  } else {
    const lines: string[] = [
      `# Digital Employee Activity Audit Replay Dossier`,
      ``,
      `- **Schema Version**: \`${ACTIVITY_REPLAY_EXPORT_SCHEMA_VERSION}\``,
      `- **Employee ID**: \`${timeline.employeeId}\``,
      `- **Employee Name**: ${timeline.employeeName ?? "(unnamed)"}`,
      `- **Window**: \`${timeline.from}\` -> \`${timeline.to}\``,
      `- **Selected Lanes**: ${selectedLanes.map((l) => `\`${l}\``).join(", ")}`,
      `- **Degraded Lanes**: ${
        timeline.degradedLanes.length > 0
          ? timeline.degradedLanes.map((l) => `\`${l}\``).join(", ")
          : "none"
      }`,
      `- **Frame Count**: ${timeline.frames.length}`,
      `- **Scrubbed**: \`true\``,
      `- **Generated At**: \`${generatedAtIso}\``,
      ``,
      `## Lane Counts`,
      ``,
      `| Lane | Count |`,
      `| --- | ---: |`,
      ...ACTIVITY_REPLAY_LANES.map(
        (lane) => `| \`${lane}\` | ${timeline.laneCounts[lane]} |`,
      ),
      ``,
      `## Chronological Frames (Newest First)`,
      ``,
    ];

    if (timeline.frames.length === 0) {
      lines.push(`_No activity frames recorded in this window._`);
    } else {
      lines.push(
        `| Timestamp (UTC) | Lane | Status | Title | Summary | Correlation |`,
        `| --- | --- | --- | --- | --- | --- |`,
      );
      for (const frame of timeline.frames) {
        const corr = frame.correlationId ?? frame.sessionId ?? frame.entityId;
        lines.push(
          `| \`${escapeMdCell(frame.occurredAt)}\` | \`${frame.lane}\` | \`${frame.status}\` | ${escapeMdCell(frame.title)} | ${escapeMdCell(frame.summary)} | \`${escapeMdCell(corr)}\` |`,
        );
      }
    }

    lines.push(``);
    // Defense-in-depth scrubbing pass over the entire rendered Markdown dossier.
    content = sanitizeSecrets(lines.join("\n"));
  }

  const contentSha256 = createHash("sha256")
    .update(content, "utf8")
    .digest("hex");

  return {
    employeeId: timeline.employeeId,
    filename,
    format,
    content,
    contentSha256,
    frameCount: timeline.frames.length,
    scrubbed: true,
    generatedAt: generatedAtIso,
  };
}

function resolveAuditActor(user?: RequestUser | null): {
  userId?: number;
  username?: string;
} {
  if (!user) return {};
  if (isApiKeyUser(user)) {
    return {
      userId: user.userId,
      username: `apiKey:${user.keyPrefix}`,
    };
  }
  return {
    userId: user.id,
    username: user.username,
  };
}

interface ViewerAccessContext {
  isAdmin: boolean;
  userId: number | null;
  username: string | null;
  ownerTokens: string[];
}

function isSessionVisibleToViewer(
  createdBy: string | null | undefined,
  assignedToUserId: number | string | null | undefined,
  access: ViewerAccessContext,
): boolean {
  if (access.isAdmin) return true;
  const creator = typeof createdBy === "string" ? createdBy.trim() : "";
  if (creator.startsWith("system:")) return true;
  if (creator && access.ownerTokens.includes(creator)) return true;
  if (
    access.userId !== null &&
    assignedToUserId !== undefined &&
    assignedToUserId !== null
  ) {
    const numeric = Number(assignedToUserId);
    if (Number.isSafeInteger(numeric) && numeric === access.userId) {
      return true;
    }
  }
  return false;
}

@Injectable()
export class EmployeeActivityReplayService {
  private readonly logger = new Logger(EmployeeActivityReplayService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * Builds the unified read-only multi-lane activity replay timeline for a
   * single digital employee across up to 6 lanes (`trigger`, `session`, `tool`,
   * `approval`, `memory`, `audit`).
   */
  async getActivityReplay(
    employeeId: string,
    options: ActivityReplayQueryOptions = {},
    viewer?: RequestUser | null,
    now: Date = new Date(),
  ): Promise<ActivityReplayTimeline> {
    const employee = await this.requireEmployee(employeeId);
    const access = await this.assertViewerAccess(employeeId, viewer);

    const selectedLanes = parseReplayLanes(options.lanes);
    const limit = normalizeReplayLimit(
      options.limit,
      ACTIVITY_REPLAY_DEFAULT_LIMIT,
    );
    const bounds = resolveReplayTimeBounds({
      from: options.from,
      to: options.to,
      cursor: options.cursor,
      now,
    });

    const perLaneLimit = limit + 1;
    const laneResults = await Promise.all(
      selectedLanes.map((lane) =>
        this.loadLaneFrames(lane, employeeId, bounds, perLaneLimit, access),
      ),
    );

    const degradedLanes: ActivityReplayLane[] = [];
    const allFrames: ActivityReplayFrame[] = [];
    for (const res of laneResults) {
      if (!res.available) {
        degradedLanes.push(res.lane);
      }
      allFrames.push(...res.frames);
    }

    const merged = mergeAndPaginateReplayFrames({
      frames: allFrames,
      fromMs: bounds.fromMs,
      toMs: bounds.toMs,
      cursorMs: bounds.cursorMs,
      cursorLaneOrder: bounds.cursorLaneOrder,
      cursorEventId: bounds.cursorEventId,
      limit,
    });

    const safeName = employee.name
      ? scrubReplayText(employee.name, 128) || null
      : null;

    return {
      employeeId,
      employeeName: safeName,
      from: bounds.fromIso,
      to: bounds.toIso,
      laneCounts: merged.laneCounts,
      totalFrames: merged.totalFrames,
      nextCursor: merged.nextCursor,
      frames: merged.frames,
      degradedLanes,
      generatedAt: now.toISOString(),
    };
  }

  /**
   * Generates a deterministic, SHA-256 checksummed, secret-scrubbed forensic
   * timeline dossier (`markdown` or `json`) and writes a metadata-only audit
   * entry (`employee.activity_replay.export`).
   */
  async exportActivityReplay(
    employeeId: string,
    options: ActivityReplayExportOptions = {},
    viewer?: RequestUser | null,
    now: Date = new Date(),
  ): Promise<ActivityReplayExportDossier> {
    const selectedLanes = parseReplayLanes(options.lanes);
    const format: ActivityReplayExportFormat = options.format ?? "markdown";
    const limit = normalizeReplayLimit(
      options.limit,
      ACTIVITY_REPLAY_DEFAULT_EXPORT_LIMIT,
    );

    const timeline = await this.getActivityReplay(
      employeeId,
      {
        from: options.from,
        to: options.to,
        lanes: selectedLanes,
        limit,
      },
      viewer,
      now,
    );

    const dossier = renderForensicExportDossier({
      timeline,
      selectedLanes,
      format,
      generatedAt: now,
    });

    const actor = resolveAuditActor(viewer);
    await this.safeAudit({
      userId: actor.userId,
      username: actor.username,
      action: ACTIVITY_REPLAY_AUDIT_ACTION_EXPORT,
      resource: "employee",
      resourceId: employeeId,
      detail: {
        employeeId,
        format: dossier.format,
        from: timeline.from,
        to: timeline.to,
        lanes: selectedLanes,
        degradedLanes: timeline.degradedLanes,
        frameCount: dossier.frameCount,
        contentSha256: dossier.contentSha256,
        filename: dossier.filename,
        scrubbed: true,
      },
    });

    return dossier;
  }

  // ── Access Control & Employee Lookup ──────────────────────────────────────

  private async requireEmployee(
    employeeId: string,
  ): Promise<EmployeeReplayRow> {
    const rows = (await this.dataSource.query(
      `
      SELECT "id",
             "name",
             "status"
        FROM "employee"
       WHERE "id" = $1
       LIMIT 1
      `,
      [employeeId],
    )) as EmployeeReplayRow[];

    if (!Array.isArray(rows) || rows.length === 0) {
      throw ActivityReplayErrors.employeeNotFound();
    }
    return rows[0];
  }

  /**
   * Fail-closed access control:
   * - Missing/anonymous `viewer` is rejected with 403 (`employeeForbidden`);
   * - `ADMIN` JWT callers receive full employee visibility;
   * - Non-ADMIN callers must hold an active, unexpired `employee_grant` for the
   *   target employee (fail-closed if missing or if `employee_grant` is missing)
   *   and are further scoped to their own/assigned/system sessions & own audit logs.
   */
  private async assertViewerAccess(
    employeeId: string,
    viewer?: RequestUser | null,
  ): Promise<ViewerAccessContext> {
    if (!viewer) {
      throw ActivityReplayErrors.employeeForbidden();
    }
    if (!isApiKeyUser(viewer) && viewer.role === UserRole.ADMIN) {
      return {
        isAdmin: true,
        userId: viewer.id,
        username: viewer.username ?? null,
        ownerTokens: viewerOwnerTokens(viewer),
      };
    }

    const userId = isApiKeyUser(viewer) ? viewer.userId : viewer.id;
    if (!Number.isInteger(userId) || userId <= 0) {
      throw ActivityReplayErrors.employeeForbidden();
    }
    const username = isApiKeyUser(viewer)
      ? null
      : typeof viewer.username === "string" && viewer.username.trim().length > 0
        ? viewer.username.trim()
        : null;
    const ownerTokens = viewerOwnerTokens({
      id: userId,
      username: username ?? "",
    } as AuthUser);

    try {
      const grants = (await this.dataSource.query(
        `
        SELECT "id"
          FROM "employee_grant"
         WHERE "employee_id" = $1
           AND "user_id" = $2
           AND "principal_kind" = 'user'
           AND "status" = 'active'
           AND ("expiry_at" IS NULL OR "expiry_at" > NOW())
         LIMIT 1
        `,
        [employeeId, userId],
      )) as Array<{ id: string }>;

      if (!Array.isArray(grants) || grants.length === 0) {
        throw ActivityReplayErrors.employeeForbidden();
      }
      return { isAdmin: false, userId, username, ownerTokens };
    } catch (err) {
      if (isUnavailableRelationError(err)) {
        throw ActivityReplayErrors.employeeForbidden();
      }
      throw err;
    }
  }

  // ── Per-Lane Parameterized Queries (Fail-Open on 42P01) ───────────────────

  private async safeLaneQuery<T>(
    lane: ActivityReplayLane,
    sql: string,
    params: unknown[],
  ): Promise<{ available: boolean; rows: T[] }> {
    try {
      const rows = (await this.dataSource.query(sql, params)) as T[];
      return {
        available: true,
        rows: Array.isArray(rows) ? rows : [],
      };
    } catch (err) {
      if (isUnavailableRelationError(err)) {
        this.logger.warn(
          `[activity-replay] lane=${lane} table unavailable; degrading fail-open`,
        );
        return { available: false, rows: [] };
      }
      throw err;
    }
  }

  private async loadLaneFrames(
    lane: ActivityReplayLane,
    employeeId: string,
    bounds: ResolvedReplayTimeBounds,
    perLaneLimit: number,
    access: ViewerAccessContext,
  ): Promise<{
    lane: ActivityReplayLane;
    available: boolean;
    frames: ActivityReplayFrame[];
  }> {
    switch (lane) {
      case "trigger": {
        const res = await this.queryTriggerLane(
          employeeId,
          bounds,
          perLaneLimit,
        );
        return {
          lane,
          available: res.available,
          frames: res.rows
            .map((row) => normalizeTriggerRunFrame(row))
            .filter((f): f is ActivityReplayFrame => f !== null),
        };
      }
      case "session": {
        const res = await this.querySessionLane(
          employeeId,
          bounds,
          perLaneLimit,
          access,
        );
        return {
          lane,
          available: res.available,
          frames: res.rows
            .filter((row) =>
              isSessionVisibleToViewer(
                row.createdBy,
                row.assignedToUserId,
                access,
              ),
            )
            .map((row) => normalizeSessionFrame(row))
            .filter((f): f is ActivityReplayFrame => f !== null),
        };
      }
      case "tool": {
        const res = await this.queryToolLane(
          employeeId,
          bounds,
          perLaneLimit,
          access,
        );
        return {
          lane,
          available: res.available,
          frames: res.rows
            .filter((row) =>
              isSessionVisibleToViewer(
                row.sessionCreatedBy,
                row.sessionAssignedToUserId,
                access,
              ),
            )
            .map((row) => normalizeToolCallFrame(row))
            .filter((f): f is ActivityReplayFrame => f !== null),
        };
      }
      case "approval": {
        const res = await this.queryApprovalLane(
          employeeId,
          bounds,
          perLaneLimit,
          access,
        );
        return {
          lane,
          available: res.available,
          frames: res.rows
            .filter((row) =>
              isSessionVisibleToViewer(
                row.sessionCreatedBy,
                row.sessionAssignedToUserId,
                access,
              ),
            )
            .map((row) => normalizeApprovalFrame(row))
            .filter((f): f is ActivityReplayFrame => f !== null),
        };
      }
      case "memory": {
        const res = await this.queryMemoryLane(
          employeeId,
          bounds,
          perLaneLimit,
          access,
        );
        return {
          lane,
          available: res.available,
          frames: res.rows
            .filter(
              (row) =>
                access.isAdmin ||
                row.scope !== "private" ||
                row.ownerUserId === access.userId,
            )
            .map((row) => normalizeMemoryFrame(row))
            .filter((f): f is ActivityReplayFrame => f !== null),
        };
      }
      case "audit": {
        const res = await this.queryAuditLane(
          employeeId,
          bounds,
          perLaneLimit,
          access,
        );
        return {
          lane,
          available: res.available,
          frames: res.rows
            .filter(
              (row) =>
                access.isAdmin ||
                (access.userId !== null && row.userId === access.userId),
            )
            .map((row) => normalizeAuditLogFrame(row))
            .filter((f): f is ActivityReplayFrame => f !== null),
        };
      }
    }
  }

  /**
   * Builds parameterized keyset cursor SQL predicate.
   * - Bare ISO cursor (legacy): `< $cursorDate`.
   * - Composite cursor: `<= $cursorDate` (plus intra-lane tie-breaker for the
   *   cursor's own lane, and `< $cursorDate` for lanes that strictly precede the
   *   cursor's lane in canonical order) so same-millisecond frames are never dropped.
   */
  private buildCursorSqlClause(
    lane: ActivityReplayLane,
    tsExpr: string,
    idExpr: string,
    bounds: ResolvedReplayTimeBounds,
    params: unknown[],
  ): string {
    if (!bounds.cursorDate) return "";
    if (bounds.cursorLaneOrder === null) {
      params.push(bounds.cursorDate);
      return `AND ${tsExpr} < $${params.length}`;
    }

    const laneOrder = LANE_SORT_ORDER[lane];
    params.push(bounds.cursorDate);
    const tsParam = `$${params.length}`;
    if (laneOrder < bounds.cursorLaneOrder) {
      return `AND ${tsExpr} < ${tsParam}`;
    }
    if (laneOrder === bounds.cursorLaneOrder && bounds.cursorEntityId) {
      params.push(bounds.cursorEntityId);
      const idParam = `$${params.length}`;
      return `AND ${tsExpr} <= ${tsParam} AND (${tsExpr} < ${tsParam} OR ${idExpr}::text < ${idParam})`;
    }
    return `AND ${tsExpr} <= ${tsParam}`;
  }

  /**
   * Non-ADMIN session isolation predicate on `agent_sessions s`: caller sees only
   * their own sessions (`createdBy` matching canonical `viewerOwnerTokens`),
   * sessions handed over to them (`assignedToUserId`), or system-triggered runs
   * (`system:%`).
   */
  private buildSessionScopeSqlClause(
    access: ViewerAccessContext,
    params: unknown[],
  ): string {
    if (access.isAdmin) return "";
    params.push(access.ownerTokens);
    const ownerTokensParam = `$${params.length}`;
    params.push(access.userId);
    const assignedUserParam = `$${params.length}`;
    return `AND (s."createdBy" = ANY(${ownerTokensParam}::text[]) OR s."assignedToUserId" = ${assignedUserParam} OR s."createdBy" LIKE 'system:%')`;
  }

  private queryTriggerLane(
    employeeId: string,
    bounds: ResolvedReplayTimeBounds,
    perLaneLimit: number,
  ): Promise<{ available: boolean; rows: TriggerRunReplayRow[] }> {
    const params: unknown[] = [employeeId, bounds.fromDate, bounds.toDate];
    const cursorClause = this.buildCursorSqlClause(
      "trigger",
      'COALESCE("startedAt", "createdAt")',
      '"id"',
      bounds,
      params,
    );
    params.push(perLaneLimit);
    const limitParam = `$${params.length}`;

    return this.safeLaneQuery<TriggerRunReplayRow>(
      "trigger",
      `
      SELECT "id",
             "triggerId",
             "employeeId",
             "triggerSource",
             "status",
             "skipReason",
             "startedAt",
             "endedAt",
             "durationMs",
             "resultRef",
             "errorSummary",
             "summaryText",
             "createdAt"
        FROM "employee_trigger_runs"
       WHERE "employeeId" = $1
         AND COALESCE("startedAt", "createdAt") >= $2
         AND COALESCE("startedAt", "createdAt") <= $3
         ${cursorClause}
       ORDER BY COALESCE("startedAt", "createdAt") DESC, "id" DESC
       LIMIT ${limitParam}
      `,
      params,
    );
  }

  private querySessionLane(
    employeeId: string,
    bounds: ResolvedReplayTimeBounds,
    perLaneLimit: number,
    access: ViewerAccessContext,
  ): Promise<{ available: boolean; rows: SessionReplayRow[] }> {
    const params: unknown[] = [employeeId, bounds.fromDate, bounds.toDate];
    const cursorClause = this.buildCursorSqlClause(
      "session",
      's."createdAt"',
      's."id"',
      bounds,
      params,
    );
    const sessionScopeClause = this.buildSessionScopeSqlClause(access, params);
    params.push(perLaneLimit);
    const limitParam = `$${params.length}`;

    return this.safeLaneQuery<SessionReplayRow>(
      "session",
      `
      SELECT s."id",
             s."kind",
             s."status",
             s."title",
             s."triggerSource",
             s."createdBy",
             s."assignedToUserId",
             s."parentSessionId",
             s."summary",
             s."errorMessage",
             s."waitingFor",
             s."totalSteps",
             s."totalTokensIn",
             s."totalTokensOut",
             s."totalToolCalls",
             s."startedAt",
             s."finishedAt",
             s."createdAt"
        FROM "agent_sessions" s
       WHERE (
               s."contextJson"->>'employeeId' = $1
               OR s."contextJson"->'extra'->>'employeeId' = $1
             )
         AND s."createdAt" >= $2
         AND s."createdAt" <= $3
         ${cursorClause}
         ${sessionScopeClause}
       ORDER BY s."createdAt" DESC, s."id" DESC
       LIMIT ${limitParam}
      `,
      params,
    );
  }

  private queryToolLane(
    employeeId: string,
    bounds: ResolvedReplayTimeBounds,
    perLaneLimit: number,
    access: ViewerAccessContext,
  ): Promise<{ available: boolean; rows: ToolCallReplayRow[] }> {
    const params: unknown[] = [employeeId, bounds.fromDate, bounds.toDate];
    const cursorClause = this.buildCursorSqlClause(
      "tool",
      'tc."createdAt"',
      'tc."id"',
      bounds,
      params,
    );
    const sessionScopeClause = this.buildSessionScopeSqlClause(access, params);
    params.push(perLaneLimit);
    const limitParam = `$${params.length}`;

    return this.safeLaneQuery<ToolCallReplayRow>(
      "tool",
      `
      SELECT tc."id",
             tc."sessionId",
             tc."stepId",
             tc."toolCallId",
             tc."toolName",
             tc."tier",
             tc."status",
             tc."errorMessage",
             tc."approvalId",
             tc."durationMs",
             tc."resultTruncated",
             tc."stateChangedAt",
             tc."createdAt",
             s."createdBy" AS "sessionCreatedBy",
             s."assignedToUserId" AS "sessionAssignedToUserId"
        FROM "agent_tool_calls" tc
        INNER JOIN "agent_sessions" s ON s."id" = tc."sessionId"
       WHERE (
               s."contextJson"->>'employeeId' = $1
               OR s."contextJson"->'extra'->>'employeeId' = $1
             )
         AND tc."createdAt" >= $2
         AND tc."createdAt" <= $3
         ${cursorClause}
         ${sessionScopeClause}
       ORDER BY tc."createdAt" DESC, tc."id" DESC
       LIMIT ${limitParam}
      `,
      params,
    );
  }

  private queryApprovalLane(
    employeeId: string,
    bounds: ResolvedReplayTimeBounds,
    perLaneLimit: number,
    access: ViewerAccessContext,
  ): Promise<{ available: boolean; rows: ApprovalReplayRow[] }> {
    const params: unknown[] = [employeeId, bounds.fromDate, bounds.toDate];
    const cursorClause = this.buildCursorSqlClause(
      "approval",
      'ap."createdAt"',
      'ap."id"',
      bounds,
      params,
    );
    const sessionScopeClause = this.buildSessionScopeSqlClause(access, params);
    params.push(perLaneLimit);
    const limitParam = `$${params.length}`;

    return this.safeLaneQuery<ApprovalReplayRow>(
      "approval",
      `
      SELECT ap."id",
             ap."approvalKey",
             ap."sessionId",
             ap."toolName",
             ap."reason",
             ap."status",
             ap."scope",
             ap."decidedBy",
             ap."decidedAt",
             ap."consumedAt",
             ap."revokedAt",
             ap."revokedBy",
             ap."requiredApprovers",
             ap."cosignStatus",
             ap."createdAt",
             s."createdBy" AS "sessionCreatedBy",
             s."assignedToUserId" AS "sessionAssignedToUserId"
        FROM "agent_approvals" ap
        INNER JOIN "agent_sessions" s ON s."id" = ap."sessionId"
       WHERE (
               s."contextJson"->>'employeeId' = $1
               OR s."contextJson"->'extra'->>'employeeId' = $1
             )
         AND ap."createdAt" >= $2
         AND ap."createdAt" <= $3
         ${cursorClause}
         ${sessionScopeClause}
       ORDER BY ap."createdAt" DESC, ap."id" DESC
       LIMIT ${limitParam}
      `,
      params,
    );
  }

  private queryMemoryLane(
    employeeId: string,
    bounds: ResolvedReplayTimeBounds,
    perLaneLimit: number,
    access: ViewerAccessContext,
  ): Promise<{ available: boolean; rows: MemoryReplayRow[] }> {
    const params: unknown[] = [employeeId, bounds.fromDate, bounds.toDate];
    const cursorClause = this.buildCursorSqlClause(
      "memory",
      '"created_at"',
      '"id"',
      bounds,
      params,
    );
    let scopeIsolationClause = "";
    if (!access.isAdmin && access.userId !== null) {
      params.push(access.userId);
      scopeIsolationClause = `AND ("scope" <> 'private' OR "owner_user_id" = $${params.length})`;
    }
    params.push(perLaneLimit);
    const limitParam = `$${params.length}`;

    return this.safeLaneQuery<MemoryReplayRow>(
      "memory",
      `
      SELECT "id",
             "employee_id" AS "employeeId",
             "scope",
             "owner_user_id" AS "ownerUserId",
             "kind",
             "outcome",
             "content",
             "sensitivity",
             "source_type" AS "sourceType",
             "source_id" AS "sourceId",
             "source_thread_id" AS "sourceThreadId",
             "tags",
             "importance",
             "status",
             "accessCount",
             "vitality",
             "created_at" AS "createdAt",
             "updated_at" AS "updatedAt"
        FROM "memory"
       WHERE "employee_id" = $1
         AND "created_at" >= $2
         AND "created_at" <= $3
         ${cursorClause}
         ${scopeIsolationClause}
       ORDER BY "created_at" DESC, "id" DESC
       LIMIT ${limitParam}
      `,
      params,
    );
  }

  private queryAuditLane(
    employeeId: string,
    bounds: ResolvedReplayTimeBounds,
    perLaneLimit: number,
    access: ViewerAccessContext,
  ): Promise<{ available: boolean; rows: AuditLogReplayRow[] }> {
    const params: unknown[] = [employeeId, bounds.fromDate, bounds.toDate];
    const cursorClause = this.buildCursorSqlClause(
      "audit",
      '"createdAt"',
      '"id"',
      bounds,
      params,
    );
    let userScopeClause = "";
    if (!access.isAdmin) {
      params.push(access.userId);
      userScopeClause = `AND "userId" = $${params.length}`;
    }
    params.push(perLaneLimit);
    const limitParam = `$${params.length}`;

    return this.safeLaneQuery<AuditLogReplayRow>(
      "audit",
      `
      SELECT "id",
             "userId",
             "username",
             "action",
             "resource",
             "resourceId",
             "detail",
             "result",
             "createdAt"
        FROM "audit_logs"
       WHERE (
               ("resource" = 'employee' AND "resourceId" = $1)
               OR "detail"->>'employeeId' = $1
             )
         AND "createdAt" >= $2
         AND "createdAt" <= $3
         ${cursorClause}
         ${userScopeClause}
       ORDER BY "createdAt" DESC, "id"::text DESC
       LIMIT ${limitParam}
      `,
      params,
    );
  }

  private async safeAudit(payload: AuditLogPayload): Promise<boolean> {
    if (!this.audit) return false;
    try {
      await this.audit.log(payload);
      return true;
    } catch (err) {
      this.logger.warn(
        `[activity-replay] audit log failed for action=${payload.action}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }
}
