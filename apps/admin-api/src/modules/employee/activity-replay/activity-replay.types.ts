import { AppError } from "../../../common/errors/app-error";
import {
  ERROR_CATALOG,
  type ErrorCode,
} from "../../../common/errors/error-codes";
import type { ErrorCodeDef } from "../../../common/errors/error-code-def";

/**
 * Digital Employee Cross-Entity Activity Audit Replay Timeline (Scrubbable
 * Forensic Filmstrip) domain types, constants, and self-registering error codes.
 *
 * Zero database migrations required: reads existing runtime and governance
 * tables (`employee`, `employee_grant`, `employee_trigger_runs`,
 * `agent_sessions`, `agent_tool_calls`, `agent_approvals`, `memory`,
 * `audit_logs`) via parameterized SQL with per-lane fail-open on missing tables.
 */

export const ACTIVITY_REPLAY_LANES = [
  "trigger",
  "session",
  "tool",
  "approval",
  "memory",
  "audit",
] as const;

export type ActivityReplayLane = (typeof ACTIVITY_REPLAY_LANES)[number];

export const ACTIVITY_REPLAY_FRAME_STATUSES = [
  "ok",
  "warn",
  "error",
  "blocked",
] as const;

export type ActivityReplayFrameStatus =
  (typeof ACTIVITY_REPLAY_FRAME_STATUSES)[number];

export const ACTIVITY_REPLAY_EXPORT_FORMATS = ["markdown", "json"] as const;

export type ActivityReplayExportFormat =
  (typeof ACTIVITY_REPLAY_EXPORT_FORMATS)[number];

export const ACTIVITY_REPLAY_MIN_LIMIT = 1;
export const ACTIVITY_REPLAY_MAX_LIMIT = 200;
export const ACTIVITY_REPLAY_DEFAULT_LIMIT = 80;
export const ACTIVITY_REPLAY_DEFAULT_EXPORT_LIMIT = 200;
export const ACTIVITY_REPLAY_DEFAULT_WINDOW_DAYS = 14;

export const ACTIVITY_REPLAY_TITLE_MAX_LENGTH = 200;
export const ACTIVITY_REPLAY_SUMMARY_MAX_LENGTH = 400;
export const ACTIVITY_REPLAY_METADATA_STRING_MAX_LENGTH = 300;
export const ACTIVITY_REPLAY_METADATA_MAX_DEPTH = 4;
export const ACTIVITY_REPLAY_METADATA_MAX_KEYS = 24;
export const ACTIVITY_REPLAY_METADATA_MAX_ITEMS = 20;

export const ACTIVITY_REPLAY_AUDIT_ACTION_EXPORT =
  "employee.activity_replay.export";

export const ACTIVITY_REPLAY_EXPORT_SCHEMA_VERSION =
  "acf.employee.activity_replay.v1";

/** Normalized cross-entity forensic frame in the activity replay filmstrip. */
export interface ActivityReplayFrame {
  eventId: string;
  lane: ActivityReplayLane;
  occurredAt: string;
  title: string;
  status: ActivityReplayFrameStatus;
  summary: string;
  entityId: string;
  sessionId?: string;
  correlationId?: string;
  metadata: Record<string, unknown>;
}

/** Per-lane frame count summary for the returned replay slice. */
export type ActivityReplayLaneCounts = Record<ActivityReplayLane, number>;

/** Unified read-only multi-lane activity replay response. */
export interface ActivityReplayTimeline {
  employeeId: string;
  employeeName: string | null;
  from: string;
  to: string;
  laneCounts: ActivityReplayLaneCounts;
  /** Number of frames returned in this replay slice (`frames.length`). */
  totalFrames: number;
  /** ISO-8601 keyset cursor for fetching the next older page, or null if complete. */
  nextCursor: string | null;
  frames: ActivityReplayFrame[];
  /** Selected lanes whose backing table was unavailable (`42P01`) and degraded fail-open. */
  degradedLanes: ActivityReplayLane[];
  generatedAt: string;
}

/** Deterministic, checksummed, secret-scrubbed forensic slice export dossier. */
export interface ActivityReplayExportDossier {
  employeeId: string;
  filename: string;
  format: ActivityReplayExportFormat;
  content: string;
  contentSha256: string;
  frameCount: number;
  scrubbed: true;
  generatedAt: string;
}

/** Service-level query options for timeline retrieval. */
export interface ActivityReplayQueryOptions {
  from?: string;
  to?: string;
  lanes?: string | readonly string[];
  limit?: number;
  cursor?: string;
}

/** Service-level options for forensic slice export. */
export interface ActivityReplayExportOptions {
  from?: string;
  to?: string;
  lanes?: string | readonly string[];
  format?: ActivityReplayExportFormat;
  limit?: number;
}

// ── Raw Database Row Shapes ─────────────────────────────────────────────────

export interface EmployeeReplayRow {
  id: string;
  name: string | null;
  status: string | null;
}

export interface TriggerRunReplayRow {
  id: string;
  triggerId: string;
  employeeId: string;
  triggerSource: string;
  status: string;
  skipReason: string | null;
  startedAt: Date | string;
  endedAt: Date | string | null;
  durationMs: number | null;
  resultRef: string | null;
  errorSummary: string | null;
  summaryText: string | null;
  createdAt: Date | string;
}

export interface SessionReplayRow {
  id: string;
  kind: string;
  status: string;
  title: string | null;
  triggerSource: string;
  createdBy: string | null;
  assignedToUserId?: number | null;
  parentSessionId: string | null;
  summary: string | null;
  errorMessage: string | null;
  waitingFor: string | null;
  totalSteps: number;
  totalTokensIn: number;
  totalTokensOut: number;
  totalToolCalls: number;
  startedAt: Date | string | null;
  finishedAt: Date | string | null;
  createdAt: Date | string;
}

export interface ToolCallReplayRow {
  id: string;
  sessionId: string;
  stepId: string | null;
  toolCallId: string | null;
  toolName: string;
  tier: string;
  status: string;
  errorMessage: string | null;
  approvalId: string | null;
  durationMs: number;
  resultTruncated: boolean;
  stateChangedAt: Date | string | null;
  createdAt: Date | string;
  sessionCreatedBy?: string | null;
  sessionAssignedToUserId?: number | null;
}

export interface ApprovalReplayRow {
  id: string;
  approvalKey: string;
  sessionId: string;
  toolName: string;
  reason: string | null;
  status: string;
  scope: string;
  decidedBy: string | null;
  decidedAt: Date | string | null;
  consumedAt: Date | string | null;
  revokedAt: Date | string | null;
  revokedBy: string | null;
  requiredApprovers: number;
  cosignStatus: string;
  createdAt: Date | string;
  sessionCreatedBy?: string | null;
  sessionAssignedToUserId?: number | null;
}

export interface MemoryReplayRow {
  id: string;
  employeeId: string;
  scope: string;
  ownerUserId: number | null;
  kind: string;
  outcome: string | null;
  content: string;
  sensitivity: string;
  sourceType: string | null;
  sourceId: string | null;
  sourceThreadId: string | null;
  tags: string | null;
  importance: number;
  status: string;
  accessCount: number;
  vitality: number;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface AuditLogReplayRow {
  id: number | string;
  userId: number | null;
  username: string | null;
  action: string;
  resource: string | null;
  resourceId: string | null;
  detail: Record<string, unknown> | null;
  result: string | null;
  createdAt: Date | string;
}

// ── Self-Registering Bilingual Error Codes ──────────────────────────────────

/**
 * Self-registering domain error codes so this module emits stable bilingual
 * `AppError` responses without mutating the shared `error-codes.ts` hub.
 */
export const ACTIVITY_REPLAY_CODES = {
  ACTIVITY_REPLAY_EMPLOYEE_NOT_FOUND: {
    status: 404,
    zh: "目标数字员工不存在",
    en: "Target digital employee not found",
  },
  ACTIVITY_REPLAY_EMPLOYEE_FORBIDDEN: {
    status: 403,
    zh: "无权查看或导出该数字员工的活动审计回放时间线",
    en: "You do not have permission to view or export this employee's activity audit replay timeline",
  },
  ACTIVITY_REPLAY_INVALID_RANGE: {
    status: 400,
    zh: "活动回放时间范围非法：{{detail}}",
    en: "Invalid activity replay time range: {{detail}}",
  },
  ACTIVITY_REPLAY_INVALID_LANE: {
    status: 400,
    zh: "不支持的活动回放泳道：{{detail}}",
    en: "Unsupported activity replay lane: {{detail}}",
  },
  ACTIVITY_REPLAY_INVALID_CURSOR: {
    status: 400,
    zh: "活动回放分页游标必须是合法的 ISO-8601 时间戳",
    en: "Activity replay pagination cursor must be a valid ISO-8601 timestamp",
  },
} as const satisfies Record<string, ErrorCodeDef>;

const errorCatalog = ERROR_CATALOG as Record<string, ErrorCodeDef>;
for (const [code, def] of Object.entries(ACTIVITY_REPLAY_CODES)) {
  if (!errorCatalog[code]) {
    errorCatalog[code] = def;
  }
}

export type ActivityReplayErrorCode = keyof typeof ACTIVITY_REPLAY_CODES;

function fail(
  code: ActivityReplayErrorCode,
  params?: Record<string, unknown>,
): AppError {
  return new AppError(code as ErrorCode, params);
}

export const ActivityReplayErrors = {
  employeeNotFound: (): AppError => fail("ACTIVITY_REPLAY_EMPLOYEE_NOT_FOUND"),
  employeeForbidden: (): AppError => fail("ACTIVITY_REPLAY_EMPLOYEE_FORBIDDEN"),
  invalidRange: (detail: string): AppError =>
    fail("ACTIVITY_REPLAY_INVALID_RANGE", { detail }),
  invalidLane: (detail: string): AppError =>
    fail("ACTIVITY_REPLAY_INVALID_LANE", { detail }),
  invalidCursor: (): AppError => fail("ACTIVITY_REPLAY_INVALID_CURSOR"),
};
