// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1253 > 900、buildSwimlaneModel@L786 函数体 311 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import type { DataSource } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { UserRole } from "../../users/entities/user.entity";
import {
  countUsedReplans,
  DEFAULT_EDGE_TRIGGER_MODE,
  parseEdgeTriggerOn,
} from "../dispatch/orchestration-replan.util";
import {
  ORCHESTRATION_NODE_TYPES,
  type OrchestrationNodeType,
} from "../entities/orchestration-node.entity";
import { validateHandoffContract } from "./handoff-contract.util";
import type {
  HandoffContractValidationResult,
  OrchestrationReplayDossierResponse,
  OrchestrationSwimlaneResponse,
  SwimlaneBar,
  SwimlaneHandoffArrow,
  SwimlaneLane,
  SwimlaneMilestone,
} from "./orchestration-swimlane.types";

const SELECT_RUN_META_SQL = `
  SELECT r."id",
         r."graph_id",
         r."graph_version",
         r."trace_id",
         r."state",
         r."context_snapshot",
         r."started_at",
         r."finished_at",
         r."created_at",
         g."name" AS "graph_name",
         g."created_by" AS "graph_created_by",
         g."owner_employee_id" AS "graph_owner_employee_id"
    FROM "orchestration_run" r
    LEFT JOIN "orchestration_graph" g ON g."id" = r."graph_id"
   WHERE r."id" = $1::uuid
   LIMIT 1
`;

const CHECK_RUN_NODE_OWNERSHIP_SQL = `
  SELECT 1 AS "allowed"
    FROM "orchestration_node_run" nr
    LEFT JOIN "employee_node" en ON en."node_id" = nr."node_id"
   WHERE nr."run_id" = $1::uuid
     AND (
       nr."owner_user_id" = $2
       OR en."owner_user_id" = $2
       OR en."human_owner_user_id" = $2
     )
   LIMIT 1
`;

const CHECK_RUN_NODE_RUN_ONLY_OWNERSHIP_SQL = `
  SELECT 1 AS "allowed"
    FROM "orchestration_node_run" nr
   WHERE nr."run_id" = $1::uuid
     AND nr."owner_user_id" = $2
   LIMIT 1
`;

const CHECK_RUN_EMPLOYEE_GRANT_SQL = `
  SELECT 1 AS "allowed"
    FROM "employee_grant" eg
   WHERE eg."user_id" = $2
     AND eg."principal_kind" = 'user'
     AND eg."status" = 'active'
     AND (eg."expiry_at" IS NULL OR eg."expiry_at" > now())
     AND (
       eg."employee_id" = $3::uuid
       OR EXISTS (
         SELECT 1
           FROM "orchestration_node_run" nr
          WHERE nr."run_id" = $1::uuid
            AND nr."assigned_employee_id" = eg."employee_id"
       )
       OR EXISTS (
         SELECT 1
           FROM "orchestration_node_run" nr
           JOIN "employee_node" en ON en."node_id" = nr."node_id"
          WHERE nr."run_id" = $1::uuid
            AND en."employee_id" = eg."employee_id"
       )
     )
   LIMIT 1
`;

const CHECK_RUN_EMPLOYEE_GRANT_FALLBACK_SQL = `
  SELECT 1 AS "allowed"
    FROM "employee_grant" eg
   WHERE eg."user_id" = $2
     AND eg."principal_kind" = 'user'
     AND eg."status" = 'active'
     AND (eg."expiry_at" IS NULL OR eg."expiry_at" > now())
     AND (
       eg."employee_id" = $3::uuid
       OR EXISTS (
         SELECT 1
           FROM "orchestration_node_run" nr
          WHERE nr."run_id" = $1::uuid
            AND nr."assigned_employee_id" = eg."employee_id"
       )
     )
   LIMIT 1
`;

const SELECT_NODE_RUNS_SQL = `
  SELECT nr."id",
         nr."run_id",
         nr."node_id",
         nr."state",
         nr."attempt",
         nr."assigned_employee_id",
         nr."owner_user_id",
         nr."input_snapshot",
         nr."result",
         nr."started_at",
         nr."finished_at"
    FROM "orchestration_node_run" nr
   WHERE nr."run_id" = $1::uuid
   ORDER BY nr."started_at" ASC NULLS LAST, nr."attempt" ASC, nr."id" ASC
`;

const SELECT_GRAPH_NODES_SQL = `
  SELECT n."id",
         n."graph_id",
         n."node_key",
         n."node_type",
         n."config"
    FROM "orchestration_node" n
   WHERE n."graph_id" = $1::uuid
   ORDER BY n."created_at" ASC, n."node_key" ASC
`;

const SELECT_GRAPH_EDGES_SQL = `
  SELECT e."id",
         e."graph_id",
         e."from_node_id",
         e."to_node_id",
         e."branch_key",
         e."condition"
    FROM "orchestration_edge" e
   WHERE e."graph_id" = $1::uuid
   ORDER BY e."created_at" ASC, e."id" ASC
`;

const SELECT_TRACE_SPANS_SQL = `
  SELECT ts."id",
         ts."trace_id",
         ts."span_id",
         ts."parent_span_id",
         ts."run_id",
         ts."node_run_id",
         ts."employee_id",
         ts."kind",
         ts."payload",
         ts."started_at",
         ts."ended_at"
    FROM "orchestration_trace_span" ts
   WHERE ts."run_id" = $1::uuid
   ORDER BY ts."started_at" ASC, ts."id" ASC
`;

const SELECT_INTERVENTIONS_SQL = `
  SELECT i."id",
         i."run_id",
         i."node_run_id",
         i."action",
         i."actor_user_id",
         i."reason",
         i."before_state",
         i."after_state",
         i."created_at"
    FROM "orchestration_intervention" i
   WHERE i."run_id" = $1::uuid
   ORDER BY i."created_at" ASC, i."id" ASC
`;

const SELECT_EMPLOYEES_BY_IDS_SQL = `
  SELECT e."id",
         e."name",
         e."title"
    FROM "employee" e
   WHERE e."id" = ANY($1::uuid[])
`;

const TERMINAL_RUN_STATES = new Set(["succeeded", "failed", "cancelled"]);
const NODE_TYPE_SET = new Set<string>(ORCHESTRATION_NODE_TYPES);
const MILESTONE_SPAN_KINDS = new Set([
  "graph.start",
  "fork",
  "decision",
  "join",
  "intervention",
  "checkpoint.write",
  "graph.end",
]);

const ERROR_PREVIEW_MAX_CHARS = 240;
const MILESTONE_LABEL_MAX_CHARS = 200;

const EMAIL_PII_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const CN_PHONE_PII_RE =
  /(?<![A-Za-z0-9_-])(?:\+?86[- ]?)?1[3-9]\d{9}(?![A-Za-z0-9_-])/g;
const INTL_PHONE_PII_RE =
  /(?<![A-Za-z0-9_-])(?:\+\d{1,3}[-.\s])?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}(?![A-Za-z0-9_-])/g;
const IPV4_PII_RE =
  /(?<![A-Za-z0-9._-])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![A-Za-z0-9._-])/g;
const SSN_PII_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export interface RunMetaRow {
  id: string;
  graph_id: string;
  graph_version?: number | string | null;
  trace_id?: string | null;
  state: string;
  context_snapshot?: unknown;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  created_at: Date | string | null;
  graph_name?: string | null;
  graph_created_by: number | string | null;
  graph_owner_employee_id: string | null;
}

export interface NodeRunRow {
  id: string;
  run_id: string;
  node_id: string;
  state: string;
  attempt: number | string;
  assigned_employee_id: string | null;
  owner_user_id: number | string | null;
  input_snapshot: unknown;
  result: unknown;
  started_at: Date | string | null;
  finished_at: Date | string | null;
}

export interface GraphNodeRow {
  id: string;
  graph_id: string;
  node_key: string;
  node_type: string;
  config: unknown;
}

export interface GraphEdgeRow {
  id: string;
  graph_id: string;
  from_node_id: string;
  to_node_id: string;
  branch_key: string | null;
  condition: unknown;
}

export interface TraceSpanRow {
  id: string;
  trace_id?: string | null;
  span_id?: string | null;
  parent_span_id?: string | null;
  run_id: string | null;
  node_run_id: string | null;
  employee_id: string | null;
  kind: string;
  payload: unknown;
  started_at: Date | string | null;
  ended_at: Date | string | null;
}

export interface InterventionRow {
  id: string;
  run_id: string;
  node_run_id: string | null;
  action: string;
  actor_user_id: number | string | null;
  reason: string | null;
  before_state: string | null;
  after_state: string | null;
  created_at: Date | string | null;
}

export interface EmployeeRow {
  id: string;
  name: string | null;
  title?: string | null;
}

interface NormalizedActor {
  userId: number;
  username: string;
  isAdmin: boolean;
}

export interface CriticalPathBarInput {
  nodeRunId: string;
  nodeId: string;
  nodeKey: string;
  attempt: number;
  startOffsetMs: number;
  durationMs: number;
  failedFromNodeRunId?: string | null;
}

export interface CriticalPathEdgeInput {
  fromNodeId: string;
  toNodeId: string;
}

export interface CriticalPathComputation {
  criticalPathDurationMs: number;
  criticalPathNodeRunIds: string[];
  criticalSet: Set<string>;
}

export interface SwimlaneAssemblyInput {
  run: RunMetaRow;
  nodeRuns: readonly NodeRunRow[];
  nodes: readonly GraphNodeRow[];
  edges: readonly GraphEdgeRow[];
  spans: readonly TraceSpanRow[];
  interventions?: readonly InterventionRow[];
  employees?: readonly EmployeeRow[];
  nowMs?: number;
}

function parsePositiveInt(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const parsed = Number.parseInt(raw.trim(), 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function normalizeActor(
  actor: RequestUser | null | undefined,
): NormalizedActor {
  if (!actor || typeof actor !== "object") {
    throw new AppError("STATUS_FORBIDDEN", {
      detail: "Authenticated caller context is required.",
    });
  }
  if (isApiKeyUser(actor)) {
    const userId = parsePositiveInt(actor.userId);
    if (userId === null) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Invalid API key principal identity.",
      });
    }
    return {
      userId,
      username: `apikey:${actor.keyPrefix}`,
      isAdmin: false,
    };
  }
  const userId = parsePositiveInt(actor.id);
  if (userId === null) {
    throw new AppError("STATUS_FORBIDDEN", {
      detail: "Invalid user principal identity.",
    });
  }
  return {
    userId,
    username: actor.username || `user:${userId}`,
    isAdmin: actor.role === UserRole.ADMIN,
  };
}

function isPgUndefinedTableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { code?: unknown; driverError?: { code?: unknown } };
  return rec.code === "42P01" || rec.driverError?.code === "42P01";
}

function asJsonRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string" && raw.trim().startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function parseTimestampMs(
  raw: Date | string | null | undefined,
): number | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeNodeType(raw: unknown): OrchestrationNodeType | "unknown" {
  if (typeof raw === "string" && NODE_TYPE_SET.has(raw)) {
    return raw as OrchestrationNodeType;
  }
  return "unknown";
}

/**
 * Scrubs secrets (via repository-wide `sanitizeSecrets`) and common PII tokens
 * (emails, phone numbers, IPv4 addresses, SSNs) for safe Markdown export and
 * timeline previews.
 */
export function scrubDossierText(
  raw: string,
  opts?: { maxLength?: number; singleLine?: boolean },
): string {
  if (!raw) return "";
  let cleaned = raw.replace(CONTROL_CHARS_RE, " ");
  cleaned = sanitizeSecrets(cleaned, { preserveDigests: false });
  cleaned = cleaned
    .replace(EMAIL_PII_RE, "[REDACTED_EMAIL]")
    .replace(CN_PHONE_PII_RE, "[REDACTED_PHONE]")
    .replace(INTL_PHONE_PII_RE, "[REDACTED_PHONE]")
    .replace(IPV4_PII_RE, "[REDACTED_IP]")
    .replace(SSN_PII_RE, "[REDACTED_SSN]");
  // Defense-in-depth second pass via sanitizeSecrets so transformed text never leaks secrets.
  cleaned = sanitizeSecrets(cleaned, { preserveDigests: false });
  if (opts?.singleLine) {
    cleaned = cleaned.replace(/\s+/g, " ").trim();
  }
  if (opts?.maxLength !== undefined && cleaned.length > opts.maxLength) {
    const keep = Math.max(1, opts.maxLength - 3);
    return `${cleaned.slice(0, keep)}...`;
  }
  return cleaned;
}

function extractErrorPreview(state: string, result: unknown): string | null {
  const rec = asJsonRecord(result);
  const nestedError = asJsonRecord(rec.error);
  const rawMessage =
    nonEmptyString(rec.errorSummary) ??
    nonEmptyString(rec.errorMessage) ??
    nonEmptyString(rec.error) ??
    nonEmptyString(nestedError.message) ??
    nonEmptyString(rec.reason) ??
    (state === "failed" || state === "blocked" || state === "escalated"
      ? (nonEmptyString(rec.message) ??
        nonEmptyString(rec.errorCode) ??
        nonEmptyString(nestedError.code))
      : null);

  if (!rawMessage) {
    return state === "failed" ? "Execution failed without error details" : null;
  }

  const scrubbed = scrubDossierText(rawMessage, {
    maxLength: ERROR_PREVIEW_MAX_CHARS,
    singleLine: true,
  });
  return scrubbed || null;
}

function extractFailedFromNodeRunId(inputSnapshot: unknown): string | null {
  const snapshot = asJsonRecord(inputSnapshot);
  const failureContext = asJsonRecord(snapshot.failureContext);
  if (failureContext.triggeredBy !== "on_failure") return null;
  return nonEmptyString(failureContext.failedNodeRunId);
}

function extractFailedNodeKey(inputSnapshot: unknown): string | null {
  const snapshot = asJsonRecord(inputSnapshot);
  const failureContext = asJsonRecord(snapshot.failureContext);
  if (failureContext.triggeredBy !== "on_failure") return null;
  return nonEmptyString(failureContext.failedNodeKey);
}

/**
 * Computes the true longest-path critical path across executed node runs using
 * DAG dynamic programming with cycle-safe edge admission.
 *
 * Edge admission rules:
 *  1. Sequential attempts of the same node (`attempt[k] -> attempt[k+1]`);
 *  2. Explicit replan causal edges (`failureContext.failedNodeRunId -> nodeRunId`);
 *  3. Topology edges (`fromNodeId -> toNodeId`) matched to executed node runs,
 *     discarding any back-edge that would introduce a cycle.
 */
export function computeCriticalPath(
  bars: readonly CriticalPathBarInput[],
  edges: readonly CriticalPathEdgeInput[],
): CriticalPathComputation {
  if (bars.length === 0) {
    return {
      criticalPathDurationMs: 0,
      criticalPathNodeRunIds: [],
      criticalSet: new Set<string>(),
    };
  }

  const barById = new Map<string, CriticalPathBarInput>();
  const barsByNodeId = new Map<string, CriticalPathBarInput[]>();
  const adj = new Map<string, Set<string>>();

  for (const bar of bars) {
    barById.set(bar.nodeRunId, bar);
    adj.set(bar.nodeRunId, new Set<string>());
    const list = barsByNodeId.get(bar.nodeId) ?? [];
    list.push(bar);
    barsByNodeId.set(bar.nodeId, list);
  }

  const compareBars = (
    a: CriticalPathBarInput,
    b: CriticalPathBarInput,
  ): number => {
    if (a.startOffsetMs !== b.startOffsetMs) {
      return a.startOffsetMs - b.startOffsetMs;
    }
    if (a.attempt !== b.attempt) return a.attempt - b.attempt;
    return a.nodeRunId.localeCompare(b.nodeRunId);
  };

  for (const list of barsByNodeId.values()) {
    list.sort(compareBars);
  }

  const canReach = (startId: string, targetId: string): boolean => {
    if (startId === targetId) return true;
    const visited = new Set<string>([startId]);
    const queue: string[] = [startId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const neighbors = adj.get(current);
      if (!neighbors) continue;
      for (const next of neighbors) {
        if (next === targetId) return true;
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    return false;
  };

  const addAcyclicEdge = (fromId: string, toId: string): void => {
    if (fromId === toId) return;
    const neighbors = adj.get(fromId);
    if (!neighbors || !barById.has(toId) || neighbors.has(toId)) return;
    // Reject back-edges that would introduce a cycle.
    if (canReach(toId, fromId)) return;
    neighbors.add(toId);
  };

  // 1. Sequential attempts on the same graph node
  for (const list of barsByNodeId.values()) {
    for (let i = 0; i < list.length - 1; i += 1) {
      addAcyclicEdge(list[i].nodeRunId, list[i + 1].nodeRunId);
    }
  }

  // 2. Explicit failure-replan causal edges
  for (const bar of bars) {
    if (bar.failedFromNodeRunId && barById.has(bar.failedFromNodeRunId)) {
      addAcyclicEdge(bar.failedFromNodeRunId, bar.nodeRunId);
    }
  }

  // 3. Graph topology edges between executed nodes
  for (const edge of edges) {
    const fromList = barsByNodeId.get(edge.fromNodeId);
    const toList = barsByNodeId.get(edge.toNodeId);
    if (!fromList?.length || !toList?.length) continue;

    const firstTarget = toList[0];
    let chosenFrom = fromList[fromList.length - 1];
    for (let i = fromList.length - 1; i >= 0; i -= 1) {
      if (fromList[i].startOffsetMs <= firstTarget.startOffsetMs) {
        chosenFrom = fromList[i];
        break;
      }
    }
    addAcyclicEdge(chosenFrom.nodeRunId, firstTarget.nodeRunId);
  }

  // Kahn's topological sort with deterministic ordering
  const inDegree = new Map<string, number>();
  for (const bar of bars) {
    inDegree.set(bar.nodeRunId, 0);
  }
  for (const neighbors of adj.values()) {
    for (const target of neighbors) {
      inDegree.set(target, (inDegree.get(target) ?? 0) + 1);
    }
  }

  const ready: CriticalPathBarInput[] = [];
  for (const bar of bars) {
    if ((inDegree.get(bar.nodeRunId) ?? 0) === 0) {
      ready.push(bar);
    }
  }
  ready.sort(compareBars);

  const topoOrder: string[] = [];
  while (ready.length > 0) {
    const current = ready.shift()!;
    topoOrder.push(current.nodeRunId);
    const neighbors = Array.from(adj.get(current.nodeRunId) ?? []).sort();
    for (const nextId of neighbors) {
      const nextDeg = (inDegree.get(nextId) ?? 1) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) {
        const nextBar = barById.get(nextId);
        if (nextBar) {
          ready.push(nextBar);
          ready.sort(compareBars);
        }
      }
    }
  }

  // Longest-path DP over DAG
  const dist = new Map<string, number>();
  const hops = new Map<string, number>();
  const prev = new Map<string, string | null>();

  for (const id of topoOrder) {
    const weight = Math.max(0, barById.get(id)?.durationMs ?? 0);
    dist.set(id, weight);
    hops.set(id, 1);
    prev.set(id, null);
  }

  for (const u of topoOrder) {
    const uDist = dist.get(u) ?? 0;
    const uHops = hops.get(u) ?? 1;
    const neighbors = Array.from(adj.get(u) ?? []).sort();
    for (const v of neighbors) {
      const vWeight = Math.max(0, barById.get(v)?.durationMs ?? 0);
      const candidateDist = uDist + vWeight;
      const currentDist = dist.get(v) ?? 0;
      const candidateHops = uHops + 1;
      const currentHops = hops.get(v) ?? 1;

      if (
        candidateDist > currentDist ||
        (candidateDist === currentDist && candidateHops > currentHops)
      ) {
        dist.set(v, candidateDist);
        hops.set(v, candidateHops);
        prev.set(v, u);
      }
    }
  }

  let bestEnd: string | null = null;
  let bestDist = -1;
  let bestHops = -1;

  for (const id of topoOrder) {
    const d = dist.get(id) ?? 0;
    const h = hops.get(id) ?? 1;
    if (d > bestDist || (d === bestDist && h > bestHops)) {
      bestDist = d;
      bestHops = h;
      bestEnd = id;
    }
  }

  if (!bestEnd || bestDist <= 0) {
    return {
      criticalPathDurationMs: 0,
      criticalPathNodeRunIds: [],
      criticalSet: new Set<string>(),
    };
  }

  const criticalPathNodeRunIds: string[] = [];
  let cursor: string | null = bestEnd;
  while (cursor !== null) {
    criticalPathNodeRunIds.push(cursor);
    cursor = prev.get(cursor) ?? null;
  }
  criticalPathNodeRunIds.reverse();

  return {
    criticalPathDurationMs: bestDist,
    criticalPathNodeRunIds,
    criticalSet: new Set<string>(criticalPathNodeRunIds),
  };
}

function buildMilestoneLabelFromSpan(
  span: TraceSpanRow,
  nodeKeyByNodeRunId: ReadonlyMap<string, string>,
): string {
  const payload = asJsonRecord(span.payload);
  const nodeKey =
    (span.node_run_id ? nodeKeyByNodeRunId.get(span.node_run_id) : null) ??
    nonEmptyString(payload.nodeKey) ??
    nonEmptyString(payload.node_key);
  const detail =
    nonEmptyString(payload.label) ??
    nonEmptyString(payload.reason) ??
    nonEmptyString(payload.action) ??
    nonEmptyString(payload.decision) ??
    nonEmptyString(payload.summary);

  let rawLabel: string;
  if (nodeKey && detail) {
    rawLabel = `${span.kind} (${nodeKey}): ${detail}`;
  } else if (detail) {
    rawLabel = `${span.kind}: ${detail}`;
  } else if (nodeKey) {
    rawLabel = `${span.kind} (${nodeKey})`;
  } else {
    rawLabel = span.kind;
  }

  return scrubDossierText(rawLabel, {
    maxLength: MILESTONE_LABEL_MAX_CHARS,
    singleLine: true,
  });
}

function resolveLaneLabel(
  node: GraphNodeRow | undefined,
  nodeKey: string,
  employeeId: string | null,
  employeeById: ReadonlyMap<string, EmployeeRow>,
): string {
  if (employeeId) {
    const emp = employeeById.get(employeeId);
    const empName = nonEmptyString(emp?.name);
    if (empName) {
      return scrubDossierText(empName, { maxLength: 120, singleLine: true });
    }
    const cfg = asJsonRecord(node?.config);
    const cfgName =
      nonEmptyString(cfg.employeeName) ??
      nonEmptyString(cfg.label) ??
      nonEmptyString(cfg.title);
    if (cfgName) {
      return scrubDossierText(cfgName, { maxLength: 120, singleLine: true });
    }
    return `employee:${employeeId.slice(0, 8)}`;
  }

  const cfg = asJsonRecord(node?.config);
  const cfgLabel = nonEmptyString(cfg.label) ?? nonEmptyString(cfg.title);
  if (cfgLabel) {
    return scrubDossierText(cfgLabel, { maxLength: 120, singleLine: true });
  }
  return scrubDossierText(nodeKey, { maxLength: 120, singleLine: true });
}

/**
 * Pure aggregator transforming raw orchestration tables into the multi-agent
 * swimlane read model.
 */
export function buildSwimlaneModel(
  input: SwimlaneAssemblyInput,
): OrchestrationSwimlaneResponse {
  const nowMs = input.nowMs ?? Date.now();
  const run = input.run;
  const nodeById = new Map<string, GraphNodeRow>();
  for (const node of input.nodes) {
    nodeById.set(node.id, node);
  }
  const employeeById = new Map<string, EmployeeRow>();
  for (const emp of input.employees ?? []) {
    employeeById.set(emp.id, emp);
  }

  const runStartedMs = parseTimestampMs(run.started_at);
  const runFinishedMs = parseTimestampMs(run.finished_at);
  const runCreatedMs = parseTimestampMs(run.created_at);

  const earliestNodeStartMs = input.nodeRuns.reduce<number | null>(
    (acc, nr) => {
      const ts = parseTimestampMs(nr.started_at);
      if (ts === null) return acc;
      return acc === null ? ts : Math.min(acc, ts);
    },
    null,
  );

  const earliestSpanStartMs = input.spans.reduce<number | null>((acc, span) => {
    const ts = parseTimestampMs(span.started_at);
    if (ts === null) return acc;
    return acc === null ? ts : Math.min(acc, ts);
  }, null);

  const originMs =
    runStartedMs ??
    earliestNodeStartMs ??
    earliestSpanStartMs ??
    runCreatedMs ??
    nowMs;

  const isTerminalRun = TERMINAL_RUN_STATES.has(run.state);

  interface EnrichedBar extends SwimlaneBar {
    nodeId: string;
    laneId: string;
    laneLabel: string;
    nodeType: OrchestrationNodeType | "unknown";
    failedFromNodeRunId: string | null;
    failedNodeKey: string | null;
  }

  const enrichedBars: EnrichedBar[] = [];
  const nodeKeyByNodeRunId = new Map<string, string>();
  let maxBarEndOffsetMs = 0;
  let failedCount = 0;

  for (const nr of input.nodeRuns) {
    const node = nodeById.get(nr.node_id);
    const nodeKey = node?.node_key ?? nr.node_id;
    const nodeType = normalizeNodeType(node?.node_type);
    const attempt = Math.max(1, Number(nr.attempt) || 1);
    const barStartMs = parseTimestampMs(nr.started_at);
    const barFinishedMs = parseTimestampMs(nr.finished_at);

    let startOffsetMs = 0;
    let durationMs = 0;

    if (barStartMs !== null) {
      startOffsetMs = Math.max(0, barStartMs - originMs);
      if (barFinishedMs !== null) {
        durationMs = Math.max(0, barFinishedMs - barStartMs);
      } else if (runFinishedMs !== null) {
        durationMs = Math.max(0, runFinishedMs - barStartMs);
      } else if (!isTerminalRun) {
        durationMs = Math.max(0, nowMs - barStartMs);
      }
    } else if (barFinishedMs !== null) {
      startOffsetMs = Math.max(0, barFinishedMs - originMs);
      durationMs = 0;
    }

    maxBarEndOffsetMs = Math.max(maxBarEndOffsetMs, startOffsetMs + durationMs);

    if (nr.state === "failed") {
      failedCount += 1;
    }

    const employeeId = nonEmptyString(nr.assigned_employee_id);
    const laneId = employeeId ? `employee:${employeeId}` : `node:${nodeKey}`;
    const laneLabel = resolveLaneLabel(node, nodeKey, employeeId, employeeById);
    const errorPreview = extractErrorPreview(nr.state, nr.result);

    nodeKeyByNodeRunId.set(nr.id, nodeKey);

    enrichedBars.push({
      nodeRunId: nr.id,
      nodeId: nr.node_id,
      nodeKey,
      attempt,
      state: nr.state,
      startOffsetMs,
      durationMs,
      isCriticalPath: false,
      errorPreview,
      laneId,
      laneLabel,
      nodeType,
      failedFromNodeRunId: extractFailedFromNodeRunId(nr.input_snapshot),
      failedNodeKey: extractFailedNodeKey(nr.input_snapshot),
    });
  }

  const critical = computeCriticalPath(
    enrichedBars.map((bar) => ({
      nodeRunId: bar.nodeRunId,
      nodeId: bar.nodeId,
      nodeKey: bar.nodeKey,
      attempt: bar.attempt,
      startOffsetMs: bar.startOffsetMs,
      durationMs: bar.durationMs,
      failedFromNodeRunId: bar.failedFromNodeRunId,
    })),
    input.edges.map((edge) => ({
      fromNodeId: edge.from_node_id,
      toNodeId: edge.to_node_id,
    })),
  );

  for (const bar of enrichedBars) {
    bar.isCriticalPath = critical.criticalSet.has(bar.nodeRunId);
  }

  // Group into swimlanes
  const laneMap = new Map<string, SwimlaneLane>();
  for (const bar of enrichedBars) {
    let lane = laneMap.get(bar.laneId);
    if (!lane) {
      lane = {
        laneId: bar.laneId,
        label: bar.laneLabel,
        nodeType: bar.nodeType,
        bars: [],
      };
      laneMap.set(bar.laneId, lane);
    } else if (lane.nodeType === "unknown" && bar.nodeType !== "unknown") {
      lane.nodeType = bar.nodeType;
    }

    lane.bars.push({
      nodeRunId: bar.nodeRunId,
      nodeKey: bar.nodeKey,
      attempt: bar.attempt,
      state: bar.state,
      startOffsetMs: bar.startOffsetMs,
      durationMs: bar.durationMs,
      isCriticalPath: bar.isCriticalPath,
      errorPreview: bar.errorPreview,
    });
  }

  const lanes = Array.from(laneMap.values());
  for (const lane of lanes) {
    lane.bars.sort((a, b) => {
      if (a.startOffsetMs !== b.startOffsetMs) {
        return a.startOffsetMs - b.startOffsetMs;
      }
      if (a.attempt !== b.attempt) return a.attempt - b.attempt;
      return a.nodeRunId.localeCompare(b.nodeRunId);
    });
  }
  lanes.sort((a, b) => {
    const aStart = a.bars[0]?.startOffsetMs ?? 0;
    const bStart = b.bars[0]?.startOffsetMs ?? 0;
    if (aStart !== bStart) return aStart - bStart;
    return a.laneId.localeCompare(b.laneId);
  });

  // Handoff arrows from graph edges
  const handoffArrows: SwimlaneHandoffArrow[] = input.edges
    .map((edge) => {
      const fromNodeKey =
        nodeById.get(edge.from_node_id)?.node_key ?? edge.from_node_id;
      const toNodeKey =
        nodeById.get(edge.to_node_id)?.node_key ?? edge.to_node_id;
      const triggerOn =
        parseEdgeTriggerOn(asJsonRecord(edge.condition)) ??
        DEFAULT_EDGE_TRIGGER_MODE;
      return {
        fromNodeKey,
        toNodeKey,
        triggerOn,
        branchKey: edge.branch_key ?? null,
      };
    })
    .sort((a, b) => {
      const fromCmp = a.fromNodeKey.localeCompare(b.fromNodeKey);
      if (fromCmp !== 0) return fromCmp;
      const toCmp = a.toNodeKey.localeCompare(b.toNodeKey);
      if (toCmp !== 0) return toCmp;
      return (a.branchKey ?? "").localeCompare(b.branchKey ?? "");
    });

  // Milestones from trace spans + replan waves + interventions + run boundaries
  const milestones: SwimlaneMilestone[] = [];
  let hasGraphStartSpan = false;
  let hasGraphEndSpan = false;

  for (const span of input.spans) {
    if (span.kind === "graph.start") hasGraphStartSpan = true;
    if (span.kind === "graph.end") hasGraphEndSpan = true;
    if (!MILESTONE_SPAN_KINDS.has(span.kind)) continue;

    const spanMs = parseTimestampMs(span.started_at);
    const offsetMs = spanMs !== null ? Math.max(0, spanMs - originMs) : 0;
    milestones.push({
      offsetMs,
      kind: span.kind,
      label: buildMilestoneLabelFromSpan(span, nodeKeyByNodeRunId),
    });
  }

  for (const bar of enrichedBars) {
    if (bar.failedFromNodeRunId || bar.failedNodeKey) {
      const fromLabel =
        bar.failedNodeKey ?? bar.failedFromNodeRunId ?? "upstream";
      milestones.push({
        offsetMs: bar.startOffsetMs,
        kind: "replan",
        label: scrubDossierText(
          `Replan triggered: ${fromLabel} -> ${bar.nodeKey}`,
          { maxLength: MILESTONE_LABEL_MAX_CHARS, singleLine: true },
        ),
      });
    }
  }

  for (const iv of input.interventions ?? []) {
    const ts = parseTimestampMs(iv.created_at);
    const offsetMs = ts !== null ? Math.max(0, ts - originMs) : 0;
    const targetNode = iv.node_run_id
      ? nodeKeyByNodeRunId.get(iv.node_run_id)
      : null;
    const rawReason = nonEmptyString(iv.reason);
    const detail = rawReason ? `: ${rawReason}` : "";
    const targetSuffix = targetNode ? ` on ${targetNode}` : "";
    milestones.push({
      offsetMs,
      kind: "intervention",
      label: scrubDossierText(
        `Intervention ${iv.action}${targetSuffix}${detail}`,
        { maxLength: MILESTONE_LABEL_MAX_CHARS, singleLine: true },
      ),
    });
  }

  if (!hasGraphStartSpan && runStartedMs !== null) {
    milestones.push({
      offsetMs: Math.max(0, runStartedMs - originMs),
      kind: "graph.start",
      label: "Run started",
    });
  }

  if (!hasGraphEndSpan && runFinishedMs !== null) {
    milestones.push({
      offsetMs: Math.max(0, runFinishedMs - originMs),
      kind: "graph.end",
      label: `Run ${run.state}`,
    });
  }

  milestones.sort((a, b) => {
    if (a.offsetMs !== b.offsetMs) return a.offsetMs - b.offsetMs;
    const kindCmp = a.kind.localeCompare(b.kind);
    if (kindCmp !== 0) return kindCmp;
    return a.label.localeCompare(b.label);
  });

  // Compute totalDurationMs
  let totalDurationMs = maxBarEndOffsetMs;
  if (runFinishedMs !== null) {
    totalDurationMs = Math.max(
      totalDurationMs,
      Math.max(0, runFinishedMs - originMs),
    );
  } else if (!isTerminalRun && runStartedMs !== null) {
    totalDurationMs = Math.max(totalDurationMs, Math.max(0, nowMs - originMs));
  }

  const replanCount = countUsedReplans(
    input.nodeRuns.map((nr) => ({
      id: nr.id,
      inputSnapshot: asJsonRecord(nr.input_snapshot),
    })),
    asJsonRecord(run.context_snapshot),
  );

  return {
    summary: {
      runId: run.id,
      graphId: run.graph_id,
      status: run.state,
      totalDurationMs,
      nodeRunCount: input.nodeRuns.length,
      failedCount,
      replanCount,
      criticalPathDurationMs: critical.criticalPathDurationMs,
    },
    lanes,
    handoffArrows,
    milestones,
  };
}

function escapeMdCell(raw: string): string {
  return raw.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(2)}s (${Math.round(ms)}ms)`;
  const mins = Math.floor(seconds / 60);
  const rem = (seconds % 60).toFixed(1);
  return `${mins}m ${rem}s (${Math.round(ms)}ms)`;
}

/**
 * Pure renderer producing a clean, redacted Markdown post-mortem replay dossier.
 */
export function renderReplayDossierMarkdown(params: {
  swimlane: OrchestrationSwimlaneResponse;
  run: RunMetaRow;
  interventions: readonly InterventionRow[];
  generatedAt: string;
}): string {
  const { swimlane, run, interventions, generatedAt } = params;
  const { summary, lanes, handoffArrows, milestones } = swimlane;
  const graphName = nonEmptyString(run.graph_name)
    ? scrubDossierText(run.graph_name!, { maxLength: 120, singleLine: true })
    : summary.graphId;

  const lines: string[] = [];
  lines.push(`# Orchestration Replay Dossier — ${summary.runId}`);
  lines.push("");
  lines.push(`- **Run ID**: \`${summary.runId}\``);
  lines.push(`- **Graph**: ${graphName} (\`${summary.graphId}\`)`);
  lines.push(`- **Status**: \`${summary.status}\``);
  lines.push(`- **Generated At**: ${generatedAt}`);
  lines.push(`- **Redaction Status**: scrubbed (secrets & PII stripped)`);
  lines.push("");

  // 1. Run KPIs
  lines.push("## Run KPIs");
  lines.push("");
  lines.push("| Metric | Value |");
  lines.push("| --- | --- |");
  lines.push(`| Status | ${escapeMdCell(String(summary.status))} |`);
  lines.push(
    `| Total Duration | ${formatDurationMs(summary.totalDurationMs)} |`,
  );
  lines.push(
    `| Critical Path Duration | ${formatDurationMs(summary.criticalPathDurationMs)} |`,
  );
  lines.push(`| Node Runs | ${summary.nodeRunCount} |`);
  lines.push(`| Failed Runs | ${summary.failedCount} |`);
  lines.push(`| Replan Waves | ${summary.replanCount} |`);
  lines.push(`| Swimlanes | ${lanes.length} |`);
  lines.push(`| Handoff Arrows | ${handoffArrows.length} |`);
  lines.push(`| Milestones | ${milestones.length} |`);
  lines.push("");

  // 2. Critical Path
  lines.push("## Critical Path");
  lines.push("");
  const criticalBars: Array<SwimlaneBar & { laneLabel: string }> = [];
  for (const lane of lanes) {
    for (const bar of lane.bars) {
      if (bar.isCriticalPath) {
        criticalBars.push({ ...bar, laneLabel: lane.label });
      }
    }
  }
  criticalBars.sort((a, b) => {
    if (a.startOffsetMs !== b.startOffsetMs) {
      return a.startOffsetMs - b.startOffsetMs;
    }
    if (a.attempt !== b.attempt) return a.attempt - b.attempt;
    return a.nodeRunId.localeCompare(b.nodeRunId);
  });

  if (criticalBars.length === 0) {
    lines.push(
      "_No positive-duration critical path was recorded for this run._",
    );
  } else {
    const sharePct =
      summary.totalDurationMs > 0
        ? Math.min(
            100,
            Math.round(
              (summary.criticalPathDurationMs / summary.totalDurationMs) * 1000,
            ) / 10,
          )
        : 0;
    const chain = criticalBars
      .map(
        (b) =>
          `\`${escapeMdCell(b.nodeKey)}\` (#${b.attempt}, ${b.durationMs}ms)`,
      )
      .join(" -> ");
    lines.push(
      `- **Critical Chain (${formatDurationMs(summary.criticalPathDurationMs)}, ${sharePct}% of total)**: ${chain}`,
    );
    lines.push("");
    lines.push("| # | Lane | Node Key | Attempt | State | Offset | Duration |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");
    criticalBars.forEach((bar, idx) => {
      lines.push(
        `| ${idx + 1} | ${escapeMdCell(bar.laneLabel)} | \`${escapeMdCell(bar.nodeKey)}\` | ${bar.attempt} | \`${escapeMdCell(String(bar.state))}\` | +${bar.startOffsetMs}ms | ${bar.durationMs}ms |`,
      );
    });
  }
  lines.push("");

  // 3. Chronological Lane-by-Lane Execution & Handoffs
  lines.push("## Chronological Lane-by-Lane Execution & Handoffs");
  lines.push("");

  if (lanes.length === 0) {
    lines.push("_No node executions recorded yet._");
    lines.push("");
  } else {
    for (const lane of lanes) {
      lines.push(
        `### Lane: ${escapeMdCell(lane.label)} (\`${escapeMdCell(lane.laneId)}\`, type: \`${escapeMdCell(String(lane.nodeType))}\`)`,
      );
      lines.push("");
      lines.push(
        "| Offset | Node Key | Attempt | State | Duration | Critical | Error Preview |",
      );
      lines.push("| --- | --- | --- | --- | --- | --- | --- |");
      for (const bar of lane.bars) {
        const preview = bar.errorPreview ? escapeMdCell(bar.errorPreview) : "—";
        lines.push(
          `| +${bar.startOffsetMs}ms | \`${escapeMdCell(bar.nodeKey)}\` | ${bar.attempt} | \`${escapeMdCell(String(bar.state))}\` | ${bar.durationMs}ms | ${bar.isCriticalPath ? "YES" : "no"} | ${preview} |`,
        );
      }
      lines.push("");
    }
  }

  lines.push("### Handoff Arrows");
  lines.push("");
  if (handoffArrows.length === 0) {
    lines.push("_No graph handoff edges defined._");
  } else {
    lines.push("| From Node | To Node | Trigger On | Branch Key |");
    lines.push("| --- | --- | --- | --- |");
    for (const arrow of handoffArrows) {
      const branch = arrow.branchKey
        ? `\`${escapeMdCell(scrubDossierText(arrow.branchKey, { singleLine: true }))}\``
        : "—";
      lines.push(
        `| \`${escapeMdCell(arrow.fromNodeKey)}\` | \`${escapeMdCell(arrow.toNodeKey)}\` | \`${arrow.triggerOn}\` | ${branch} |`,
      );
    }
  }
  lines.push("");

  if (milestones.length > 0) {
    lines.push("### Timeline Milestones");
    lines.push("");
    lines.push("| Offset | Kind | Label |");
    lines.push("| --- | --- | --- |");
    for (const m of milestones) {
      lines.push(
        `| +${m.offsetMs}ms | \`${escapeMdCell(m.kind)}\` | ${escapeMdCell(m.label)} |`,
      );
    }
    lines.push("");
  }

  // 4. Errors & Interventions
  lines.push("## Errors & Interventions");
  lines.push("");

  const problemBars: Array<SwimlaneBar & { laneLabel: string }> = [];
  for (const lane of lanes) {
    for (const bar of lane.bars) {
      if (
        bar.state === "failed" ||
        bar.state === "blocked" ||
        bar.state === "escalated" ||
        bar.errorPreview !== null
      ) {
        problemBars.push({ ...bar, laneLabel: lane.label });
      }
    }
  }
  problemBars.sort((a, b) => a.startOffsetMs - b.startOffsetMs);

  const interventionMilestones = milestones.filter(
    (m) => m.kind === "intervention",
  );

  if (
    problemBars.length === 0 &&
    interventions.length === 0 &&
    interventionMilestones.length === 0
  ) {
    lines.push("_No errors or interventions recorded._");
  } else {
    if (problemBars.length > 0) {
      lines.push("### Node Failures & Escalations");
      lines.push("");
      for (const bar of problemBars) {
        const preview = bar.errorPreview ?? "No error details captured";
        lines.push(
          `- **+${bar.startOffsetMs}ms** \`${escapeMdCell(bar.nodeKey)}\` (lane: ${escapeMdCell(bar.laneLabel)}, attempt #${bar.attempt}, state: \`${escapeMdCell(String(bar.state))}\`): ${escapeMdCell(preview)}`,
        );
      }
      lines.push("");
    }

    if (interventions.length > 0) {
      lines.push("### Recorded Interventions");
      lines.push("");
      for (const iv of interventions) {
        const reason = scrubDossierText(iv.reason ?? "No reason provided", {
          maxLength: 240,
          singleLine: true,
        });
        const transition =
          iv.before_state || iv.after_state
            ? ` (${iv.before_state ?? "?"} -> ${iv.after_state ?? "?"})`
            : "";
        lines.push(
          `- **${escapeMdCell(iv.action)}**${transition}: ${escapeMdCell(reason)}`,
        );
      }
      lines.push("");
    } else if (interventionMilestones.length > 0) {
      lines.push("### Intervention Spans");
      lines.push("");
      for (const m of interventionMilestones) {
        lines.push(`- **+${m.offsetMs}ms**: ${escapeMdCell(m.label)}`);
      }
      lines.push("");
    }
  }

  // Final full-document scrubbing guarantee (zero credentials or PII leak).
  return scrubDossierText(lines.join("\n"));
}

/**
 * Multi-Agent Swimlane Sequence Timeline, Redacted Replay Dossier & Typed
 * Handoff Contract Dry-Run Service.
 *
 * Uses parameterized `@InjectDataSource()` queries (zero migrations needed) and
 * fails open to empty collections when optional auxiliary tables are absent.
 */
@Injectable()
export class OrchestrationSwimlaneService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async getSwimlane(
    runId: string,
    actor?: RequestUser | null,
  ): Promise<OrchestrationSwimlaneResponse> {
    const run = await this.assertRunAccess(runId, actor);
    const dataset = await this.loadRunDataset(run);
    return buildSwimlaneModel({
      run,
      nodeRuns: dataset.nodeRuns,
      nodes: dataset.nodes,
      edges: dataset.edges,
      spans: dataset.spans,
      interventions: dataset.interventions,
      employees: dataset.employees,
    });
  }

  async getReplayDossier(
    runId: string,
    actor?: RequestUser | null,
  ): Promise<OrchestrationReplayDossierResponse> {
    const run = await this.assertRunAccess(runId, actor);
    const dataset = await this.loadRunDataset(run);
    const swimlane = buildSwimlaneModel({
      run,
      nodeRuns: dataset.nodeRuns,
      nodes: dataset.nodes,
      edges: dataset.edges,
      spans: dataset.spans,
      interventions: dataset.interventions,
      employees: dataset.employees,
    });
    const generatedAt = new Date().toISOString();
    const markdown = renderReplayDossierMarkdown({
      swimlane,
      run,
      interventions: dataset.interventions,
      generatedAt,
    });

    return {
      runId: run.id,
      filename: `orchestration-replay-${run.id}.md`,
      markdown,
      scrubbed: true,
      generatedAt,
    };
  }

  async validateHandoffDryRun(
    runId: string,
    payload: unknown,
    contract: Record<string, unknown>,
    actor?: RequestUser | null,
  ): Promise<HandoffContractValidationResult> {
    await this.assertRunAccess(runId, actor);
    return validateHandoffContract(payload, contract);
  }

  private async loadRunDataset(run: RunMetaRow): Promise<{
    nodeRuns: NodeRunRow[];
    nodes: GraphNodeRow[];
    edges: GraphEdgeRow[];
    spans: TraceSpanRow[];
    interventions: InterventionRow[];
    employees: EmployeeRow[];
  }> {
    const [nodeRuns, nodes, edges, spans, interventions] = await Promise.all([
      this.queryOptionalRows<NodeRunRow>(SELECT_NODE_RUNS_SQL, [run.id]),
      this.queryOptionalRows<GraphNodeRow>(SELECT_GRAPH_NODES_SQL, [
        run.graph_id,
      ]),
      this.queryOptionalRows<GraphEdgeRow>(SELECT_GRAPH_EDGES_SQL, [
        run.graph_id,
      ]),
      this.queryOptionalRows<TraceSpanRow>(SELECT_TRACE_SPANS_SQL, [run.id]),
      this.queryOptionalRows<InterventionRow>(SELECT_INTERVENTIONS_SQL, [
        run.id,
      ]),
    ]);

    const employeeIds = Array.from(
      new Set(
        nodeRuns
          .map((nr) => nonEmptyString(nr.assigned_employee_id))
          .filter((id): id is string => id !== null && isUuidShape(id)),
      ),
    );

    const employees =
      employeeIds.length > 0
        ? await this.queryOptionalRows<EmployeeRow>(
            SELECT_EMPLOYEES_BY_IDS_SQL,
            [employeeIds],
          )
        : [];

    return {
      nodeRuns,
      nodes,
      edges,
      spans,
      interventions,
      employees,
    };
  }

  private async queryOptionalRows<T>(
    sql: string,
    params: unknown[],
  ): Promise<T[]> {
    try {
      const rows: unknown = await this.dataSource.query(sql, params);
      return Array.isArray(rows) ? (rows as T[]) : [];
    } catch (err) {
      if (isPgUndefinedTableError(err)) {
        return [];
      }
      throw err;
    }
  }

  private async assertRunAccess(
    runId: string,
    actor: RequestUser | null | undefined,
  ): Promise<RunMetaRow> {
    if (!isUuidShape(runId)) {
      throw new AppError(ErrorCode.INVALID_VALUE_FORMAT);
    }
    const caller = normalizeActor(actor);

    const runRows = (await this.dataSource.query(SELECT_RUN_META_SQL, [
      runId,
    ])) as RunMetaRow[];
    const run = Array.isArray(runRows) ? runRows[0] : undefined;
    if (!run) {
      throw new AppError(ErrorCode.ORCH_RUN_NOT_FOUND, { runId });
    }

    if (caller.isAdmin) {
      return run;
    }

    const graphCreatorId = parsePositiveInt(run.graph_created_by);
    if (graphCreatorId !== null && graphCreatorId === caller.userId) {
      return run;
    }

    if (await this.hasNodeOwnership(runId, caller.userId)) {
      return run;
    }

    if (
      await this.hasActiveEmployeeGrant(
        runId,
        caller.userId,
        run.graph_owner_employee_id ?? null,
      )
    ) {
      return run;
    }

    throw new AppError("STATUS_FORBIDDEN", {
      detail: `Caller does not have access to orchestration run ${runId}.`,
    });
  }

  private async hasNodeOwnership(
    runId: string,
    userId: number,
  ): Promise<boolean> {
    try {
      const rows = (await this.dataSource.query(CHECK_RUN_NODE_OWNERSHIP_SQL, [
        runId,
        userId,
      ])) as Array<{ allowed?: unknown }>;
      return Array.isArray(rows) && rows.length > 0;
    } catch (err) {
      if (!isPgUndefinedTableError(err)) {
        throw err;
      }
      const fallbackRows = await this.queryOptionalRows<{ allowed?: unknown }>(
        CHECK_RUN_NODE_RUN_ONLY_OWNERSHIP_SQL,
        [runId, userId],
      );
      return fallbackRows.length > 0;
    }
  }

  private async hasActiveEmployeeGrant(
    runId: string,
    userId: number,
    graphOwnerEmployeeId: string | null,
  ): Promise<boolean> {
    try {
      const rows = (await this.dataSource.query(CHECK_RUN_EMPLOYEE_GRANT_SQL, [
        runId,
        userId,
        graphOwnerEmployeeId,
      ])) as Array<{ allowed?: unknown }>;
      return Array.isArray(rows) && rows.length > 0;
    } catch (err) {
      if (!isPgUndefinedTableError(err)) {
        throw err;
      }
      const fallbackRows = await this.queryOptionalRows<{ allowed?: unknown }>(
        CHECK_RUN_EMPLOYEE_GRANT_FALLBACK_SQL,
        [runId, userId, graphOwnerEmployeeId],
      );
      return fallbackRows.length > 0;
    }
  }
}
