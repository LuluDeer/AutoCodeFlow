import { DataSource } from "typeorm";

import type { AgentSessionStatus } from "../agent/entities/agent-session.entity";
import type { EmployeeStatus } from "../employee/entities/employee.entity";
import type { NodeCapabilityProfile } from "../node/entities/node.entity";
import {
  MAX_OVERVIEW_ACTIVE_SESSION_SCAN,
  MAX_OVERVIEW_EMPLOYEES,
  MAX_OVERVIEW_EXECUTORS,
  MAX_OVERVIEW_NODES,
  type PresenceViewerScope,
} from "./presence.helpers";

export interface RawExecutorRow {
  id: string;
  appName: string;
  status: string;
  deviceFingerprint: string;
  lastHeartbeat: Date | string | null;
  runningTaskCount: number | string | null;
  reservedSlots: number | string | null;
}

export interface RawExecutorBindingRow {
  executorId: string;
  userId: number | string;
}

export interface RawNodeRow {
  id: string;
  deviceFingerprint: string;
  ownerUserId: number | string | null;
  executorId: string | null;
  capabilityProfile: NodeCapabilityProfile;
  status: string;
  clientVersion: string | null;
  lastHeartbeatAt: Date | string | null;
}

export interface RawEmployeeRow {
  employeeId: string;
  name: string;
  title: string | null;
  avatar: string | null;
  employeeStatus: EmployeeStatus;
  deviceBinding?: unknown;
}

export interface RawEmployeeGrantBindingRow {
  employeeId: string;
  deviceBinding: unknown;
}

export interface RawEmployeeThreadStatRow {
  employeeId: string;
  lastActiveAt: Date | string | null;
  boundNodeIds: string[] | null;
}

export interface RawSessionThreadLinkRow {
  sessionId: string;
  employeeId: string;
  nodeId: string | null;
  lastActiveAt: Date | string | null;
}

export interface RawActiveSessionRow {
  sessionId: string;
  title: string | null;
  kind: string;
  status: AgentSessionStatus;
  waitingFor: string | null;
  startedAt: Date | string | null;
  updatedAt: Date | string;
  contextEmployeeId: string | null;
  contextExtraEmployeeId: string | null;
}

export interface RawApprovalCountRow {
  sessionId: string;
  pendingCount: number | string;
}

export interface RawDutyStatRow {
  employeeId: string;
  enabledCharterCount: number | string;
  runningDutyCount: number | string;
  lastDutyRunAt: Date | string | null;
}

export interface RawEmployeeNameRow {
  employeeId: string;
  name: string;
}

export async function queryAllExecutors(
  dataSource: DataSource,
): Promise<RawExecutorRow[]> {
  return (await dataSource.query(
    `SELECT
       e."id",
       e."appName",
       e."status",
       e."deviceFingerprint",
       e."lastHeartbeat",
       e."runningTaskCount",
       e."reservedSlots"
     FROM "executors" e
     ORDER BY e."createdAt" DESC
     LIMIT $1`,
    [MAX_OVERVIEW_EXECUTORS],
  )) as RawExecutorRow[];
}

export async function queryExecutorsByIds(
  dataSource: DataSource,
  ids: string[],
): Promise<RawExecutorRow[]> {
  if (ids.length === 0) return [];
  return (await dataSource.query(
    `SELECT
       e."id",
       e."appName",
       e."status",
       e."deviceFingerprint",
       e."lastHeartbeat",
       e."runningTaskCount",
       e."reservedSlots"
     FROM "executors" e
     WHERE e."id" = ANY($1::uuid[])`,
    [ids],
  )) as RawExecutorRow[];
}

export async function queryExecutorsByFingerprints(
  dataSource: DataSource,
  fingerprints: string[],
): Promise<RawExecutorRow[]> {
  if (fingerprints.length === 0) return [];
  return (await dataSource.query(
    `SELECT
       e."id",
       e."appName",
       e."status",
       e."deviceFingerprint",
       e."lastHeartbeat",
       e."runningTaskCount",
       e."reservedSlots"
     FROM "executors" e
     WHERE e."deviceFingerprint" = ANY($1::text[])`,
    [fingerprints],
  )) as RawExecutorRow[];
}

export async function queryExecutorUserBindings(
  dataSource: DataSource,
  userId?: number,
): Promise<RawExecutorBindingRow[]> {
  if (userId === undefined) {
    return (await dataSource.query(
      `SELECT DISTINCT ON (b."executorId")
         b."executorId",
         b."userId"
       FROM "executor_user_bindings" b
       ORDER BY b."executorId", b."createdAt" ASC
       LIMIT $1`,
      [MAX_OVERVIEW_NODES],
    )) as RawExecutorBindingRow[];
  }
  return (await dataSource.query(
    `SELECT
       b."executorId",
       b."userId"
     FROM "executor_user_bindings" b
     WHERE b."userId" = $1
     ORDER BY b."createdAt" ASC`,
    [userId],
  )) as RawExecutorBindingRow[];
}

export async function queryAllNodes(
  dataSource: DataSource,
): Promise<RawNodeRow[]> {
  return (await dataSource.query(
    `SELECT
       n."id",
       n."device_fingerprint" AS "deviceFingerprint",
       n."owner_user_id" AS "ownerUserId",
       n."executor_id" AS "executorId",
       n."capability_profile" AS "capabilityProfile",
       n."status",
       n."client_version" AS "clientVersion",
       n."last_heartbeat_at" AS "lastHeartbeatAt"
     FROM "node" n
     ORDER BY n."created_at" DESC
     LIMIT $1`,
    [MAX_OVERVIEW_NODES],
  )) as RawNodeRow[];
}

export async function queryUserNodes(
  dataSource: DataSource,
  userId: number,
): Promise<RawNodeRow[]> {
  return (await dataSource.query(
    `SELECT
       n."id",
       n."device_fingerprint" AS "deviceFingerprint",
       n."owner_user_id" AS "ownerUserId",
       n."executor_id" AS "executorId",
       n."capability_profile" AS "capabilityProfile",
       n."status",
       n."client_version" AS "clientVersion",
       n."last_heartbeat_at" AS "lastHeartbeatAt"
     FROM "node" n
     WHERE n."owner_user_id" = $1
     ORDER BY n."created_at" DESC`,
    [userId],
  )) as RawNodeRow[];
}

export async function queryNodesByIdsOrFingerprints(
  dataSource: DataSource,
  ids: string[],
  fingerprints: string[],
): Promise<RawNodeRow[]> {
  if (ids.length === 0 && fingerprints.length === 0) return [];
  return (await dataSource.query(
    `SELECT
       n."id",
       n."device_fingerprint" AS "deviceFingerprint",
       n."owner_user_id" AS "ownerUserId",
       n."executor_id" AS "executorId",
       n."capability_profile" AS "capabilityProfile",
       n."status",
       n."client_version" AS "clientVersion",
       n."last_heartbeat_at" AS "lastHeartbeatAt"
     FROM "node" n
     WHERE n."id" = ANY($1::uuid[])
        OR n."device_fingerprint" = ANY($2::text[])`,
    [ids, fingerprints],
  )) as RawNodeRow[];
}

export async function queryAuthorizedEmployeesForUser(
  dataSource: DataSource,
  userId: number,
  now: Date,
): Promise<RawEmployeeRow[]> {
  return (await dataSource.query(
    `SELECT DISTINCT ON (g."employee_id")
       e."id" AS "employeeId",
       e."name" AS "name",
       e."title" AS "title",
       e."avatar" AS "avatar",
       e."status" AS "employeeStatus",
       g."device_binding" AS "deviceBinding"
     FROM "employee_grant" g
     INNER JOIN "employee" e ON e."id" = g."employee_id"
     WHERE g."user_id" = $1
       AND g."principal_kind" = 'user'
       AND g."status" = 'active'
       AND (g."expiry_at" IS NULL OR g."expiry_at" > $2)
       AND e."status" = 'published'
     ORDER BY g."employee_id", g."granted_at" DESC
     LIMIT $3`,
    [userId, now, MAX_OVERVIEW_EMPLOYEES],
  )) as RawEmployeeRow[];
}

export async function queryAllEmployeesForAdmin(
  dataSource: DataSource,
): Promise<RawEmployeeRow[]> {
  return (await dataSource.query(
    `SELECT
       e."id" AS "employeeId",
       e."name" AS "name",
       e."title" AS "title",
       e."avatar" AS "avatar",
       e."status" AS "employeeStatus"
     FROM "employee" e
     ORDER BY
       CASE e."status"
         WHEN 'published' THEN 0
         WHEN 'draft' THEN 1
         ELSE 2
       END,
       e."updated_at" DESC
     LIMIT $1`,
    [MAX_OVERVIEW_EMPLOYEES],
  )) as RawEmployeeRow[];
}

export async function querySingleEmployeeForViewer(
  dataSource: DataSource,
  employeeId: string,
  scope: PresenceViewerScope,
  now: Date,
): Promise<RawEmployeeRow | null> {
  if (scope.isAdmin) {
    const rows = (await dataSource.query(
      `SELECT
         e."id" AS "employeeId",
         e."name" AS "name",
         e."title" AS "title",
         e."avatar" AS "avatar",
         e."status" AS "employeeStatus"
       FROM "employee" e
       WHERE e."id" = $1
       LIMIT 1`,
      [employeeId],
    )) as RawEmployeeRow[];
    return rows[0] ?? null;
  }

  if (scope.userId === null) {
    return null;
  }

  const rows = (await dataSource.query(
    `SELECT
       e."id" AS "employeeId",
       e."name" AS "name",
       e."title" AS "title",
       e."avatar" AS "avatar",
       e."status" AS "employeeStatus",
       g."device_binding" AS "deviceBinding"
     FROM "employee_grant" g
     INNER JOIN "employee" e ON e."id" = g."employee_id"
     WHERE g."employee_id" = $1
       AND g."user_id" = $2
       AND g."principal_kind" = 'user'
       AND g."status" = 'active'
       AND (g."expiry_at" IS NULL OR g."expiry_at" > $3)
       AND e."status" = 'published'
     ORDER BY g."granted_at" DESC
     LIMIT 1`,
    [employeeId, scope.userId, now],
  )) as RawEmployeeRow[];
  return rows[0] ?? null;
}

export async function queryActiveGrantBindingsForEmployees(
  dataSource: DataSource,
  employeeIds: string[],
  now: Date,
): Promise<RawEmployeeGrantBindingRow[]> {
  if (employeeIds.length === 0) return [];
  return (await dataSource.query(
    `SELECT
       g."employee_id" AS "employeeId",
       g."device_binding" AS "deviceBinding"
     FROM "employee_grant" g
     WHERE g."employee_id" = ANY($1::uuid[])
       AND g."principal_kind" = 'user'
       AND g."status" = 'active'
       AND (g."expiry_at" IS NULL OR g."expiry_at" > $2)`,
    [employeeIds, now],
  )) as RawEmployeeGrantBindingRow[];
}

export async function queryEmployeeThreadStats(
  dataSource: DataSource,
  employeeIds: string[],
  userId?: number,
): Promise<RawEmployeeThreadStatRow[]> {
  if (employeeIds.length === 0) return [];
  if (userId === undefined) {
    return (await dataSource.query(
      `SELECT
         t."employee_id" AS "employeeId",
         MAX(t."last_active_at") AS "lastActiveAt",
         ARRAY_AGG(DISTINCT t."node_id")
           FILTER (WHERE t."node_id" IS NOT NULL AND t."status" <> 'closed') AS "boundNodeIds"
       FROM "agent_thread" t
       WHERE t."employee_id" = ANY($1::uuid[])
       GROUP BY t."employee_id"`,
      [employeeIds],
    )) as RawEmployeeThreadStatRow[];
  }
  return (await dataSource.query(
    `SELECT
       t."employee_id" AS "employeeId",
       MAX(t."last_active_at") AS "lastActiveAt",
       ARRAY_AGG(DISTINCT t."node_id")
         FILTER (WHERE t."node_id" IS NOT NULL AND t."status" <> 'closed') AS "boundNodeIds"
     FROM "agent_thread" t
     WHERE t."employee_id" = ANY($1::uuid[])
       AND t."user_id" = $2
     GROUP BY t."employee_id"`,
    [employeeIds, userId],
  )) as RawEmployeeThreadStatRow[];
}

export async function queryUserNonClosedThreadSessionIds(
  dataSource: DataSource,
  userId: number,
  employeeId?: string,
): Promise<string[]> {
  const rows = (await (employeeId
    ? dataSource.query(
        `SELECT DISTINCT t."session_id" AS "sessionId"
         FROM "agent_thread" t
         WHERE t."user_id" = $1
           AND t."employee_id" = $2
           AND t."session_id" IS NOT NULL
           AND t."status" <> 'closed'
         LIMIT $3`,
        [userId, employeeId, MAX_OVERVIEW_ACTIVE_SESSION_SCAN],
      )
    : dataSource.query(
        `SELECT DISTINCT t."session_id" AS "sessionId"
         FROM "agent_thread" t
         WHERE t."user_id" = $1
           AND t."session_id" IS NOT NULL
           AND t."status" <> 'closed'
         LIMIT $2`,
        [userId, MAX_OVERVIEW_ACTIVE_SESSION_SCAN],
      ))) as Array<{ sessionId: string }>;
  return rows.map((r) => r.sessionId).filter(Boolean);
}

export async function querySessionThreadLinks(
  dataSource: DataSource,
  sessionIds: string[],
): Promise<RawSessionThreadLinkRow[]> {
  if (sessionIds.length === 0) return [];
  return (await dataSource.query(
    `SELECT DISTINCT ON (t."session_id")
       t."session_id" AS "sessionId",
       t."employee_id" AS "employeeId",
       t."node_id" AS "nodeId",
       t."last_active_at" AS "lastActiveAt"
     FROM "agent_thread" t
     WHERE t."session_id" = ANY($1::uuid[])
     ORDER BY t."session_id", t."last_active_at" DESC`,
    [sessionIds],
  )) as RawSessionThreadLinkRow[];
}

export async function queryActiveSessions(
  dataSource: DataSource,
  scope: PresenceViewerScope,
  threadSessionIds: string[],
  employeeId?: string,
): Promise<RawActiveSessionRow[]> {
  if (scope.isAdmin) {
    if (employeeId) {
      return (await dataSource.query(
        `SELECT
           s."id" AS "sessionId",
           s."title",
           s."kind",
           s."status",
           s."waitingFor",
           s."startedAt",
           s."updatedAt",
           s."contextJson"->>'employeeId' AS "contextEmployeeId",
           CASE
             WHEN jsonb_typeof(s."contextJson"->'extra') = 'object'
             THEN s."contextJson"->'extra'->>'employeeId'
             ELSE NULL
           END AS "contextExtraEmployeeId"
         FROM "agent_sessions" s
         WHERE s."status" IN ('pending', 'running', 'waiting_input')
           AND (
             s."contextJson"->>'employeeId' = $1::text
             OR (
               jsonb_typeof(s."contextJson"->'extra') = 'object'
               AND s."contextJson"->'extra'->>'employeeId' = $1::text
             )
             OR EXISTS (
               SELECT 1
               FROM "agent_thread" t
               WHERE t."session_id" = s."id"
                 AND t."employee_id" = ($1::text)::uuid
             )
           )
         ORDER BY
           CASE
             WHEN s."status" = 'waiting_input' THEN 0
             WHEN s."status" = 'running' THEN 1
             ELSE 2
           END,
           s."updatedAt" DESC
         LIMIT $2`,
        [employeeId, MAX_OVERVIEW_ACTIVE_SESSION_SCAN],
      )) as RawActiveSessionRow[];
    }

    return (await dataSource.query(
      `SELECT
         s."id" AS "sessionId",
         s."title",
         s."kind",
         s."status",
         s."waitingFor",
         s."startedAt",
         s."updatedAt",
         s."contextJson"->>'employeeId' AS "contextEmployeeId",
         CASE
           WHEN jsonb_typeof(s."contextJson"->'extra') = 'object'
           THEN s."contextJson"->'extra'->>'employeeId'
           ELSE NULL
         END AS "contextExtraEmployeeId"
       FROM "agent_sessions" s
       WHERE s."status" IN ('pending', 'running', 'waiting_input')
       ORDER BY
         CASE
           WHEN s."status" = 'waiting_input' THEN 0
           WHEN s."status" = 'running' THEN 1
           ELSE 2
         END,
         s."updatedAt" DESC
       LIMIT $1`,
      [MAX_OVERVIEW_ACTIVE_SESSION_SCAN],
    )) as RawActiveSessionRow[];
  }

  if (
    scope.ownerTokens.length === 0 &&
    scope.userId === null &&
    threadSessionIds.length === 0
  ) {
    return [];
  }

  if (employeeId) {
    return (await dataSource.query(
      `SELECT
         s."id" AS "sessionId",
         s."title",
         s."kind",
         s."status",
         s."waitingFor",
         s."startedAt",
         s."updatedAt",
         s."contextJson"->>'employeeId' AS "contextEmployeeId",
         CASE
           WHEN jsonb_typeof(s."contextJson"->'extra') = 'object'
           THEN s."contextJson"->'extra'->>'employeeId'
           ELSE NULL
         END AS "contextExtraEmployeeId"
       FROM "agent_sessions" s
       WHERE s."status" IN ('pending', 'running', 'waiting_input')
         AND (
           s."createdBy" = ANY($1::text[])
           OR ($2::int IS NOT NULL AND s."assignedToUserId" = $2::int)
           OR s."id" = ANY($3::uuid[])
         )
         AND (
           s."contextJson"->>'employeeId' = $4::text
           OR (
             jsonb_typeof(s."contextJson"->'extra') = 'object'
             AND s."contextJson"->'extra'->>'employeeId' = $4::text
           )
           OR s."id" = ANY($3::uuid[])
           OR EXISTS (
             SELECT 1
             FROM "agent_thread" t
             WHERE t."session_id" = s."id"
               AND t."employee_id" = ($4::text)::uuid
           )
         )
       ORDER BY
         CASE
           WHEN s."status" = 'waiting_input' THEN 0
           WHEN s."status" = 'running' THEN 1
           ELSE 2
         END,
         s."updatedAt" DESC
       LIMIT $5`,
      [
        scope.ownerTokens,
        scope.userId,
        threadSessionIds,
        employeeId,
        MAX_OVERVIEW_ACTIVE_SESSION_SCAN,
      ],
    )) as RawActiveSessionRow[];
  }

  return (await dataSource.query(
    `SELECT
       s."id" AS "sessionId",
       s."title",
       s."kind",
       s."status",
       s."waitingFor",
       s."startedAt",
       s."updatedAt",
       s."contextJson"->>'employeeId' AS "contextEmployeeId",
       CASE
         WHEN jsonb_typeof(s."contextJson"->'extra') = 'object'
         THEN s."contextJson"->'extra'->>'employeeId'
         ELSE NULL
       END AS "contextExtraEmployeeId"
     FROM "agent_sessions" s
     WHERE s."status" IN ('pending', 'running', 'waiting_input')
       AND (
         s."createdBy" = ANY($1::text[])
         OR ($2::int IS NOT NULL AND s."assignedToUserId" = $2::int)
         OR s."id" = ANY($3::uuid[])
       )
     ORDER BY
       CASE
         WHEN s."status" = 'waiting_input' THEN 0
         WHEN s."status" = 'running' THEN 1
         ELSE 2
       END,
       s."updatedAt" DESC
     LIMIT $4`,
    [
      scope.ownerTokens,
      scope.userId,
      threadSessionIds,
      MAX_OVERVIEW_ACTIVE_SESSION_SCAN,
    ],
  )) as RawActiveSessionRow[];
}

export async function queryPendingApprovalsBySessions(
  dataSource: DataSource,
  sessionIds: string[],
  now: Date,
): Promise<RawApprovalCountRow[]> {
  if (sessionIds.length === 0) return [];
  return (await dataSource.query(
    `SELECT
       a."sessionId" AS "sessionId",
       COUNT(*)::int AS "pendingCount"
     FROM "agent_approvals" a
     WHERE a."sessionId" = ANY($1::uuid[])
       AND a."status" = 'pending'
       AND (a."expiresAt" IS NULL OR a."expiresAt" > $2)
     GROUP BY a."sessionId"`,
    [sessionIds, now],
  )) as RawApprovalCountRow[];
}

export async function queryEmployeeDutyStats(
  dataSource: DataSource,
  employeeIds: string[],
): Promise<RawDutyStatRow[]> {
  if (employeeIds.length === 0) return [];
  return (await dataSource.query(
    `SELECT
       c."employeeId" AS "employeeId",
       COUNT(DISTINCT c."id") FILTER (WHERE c."enabled" = true)::int AS "enabledCharterCount",
       COUNT(DISTINCT r."id") FILTER (WHERE r."status" = 'running')::int AS "runningDutyCount",
       MAX(
         GREATEST(
           COALESCE(c."lastRunAt", to_timestamp(0)),
           COALESCE(r."startedAt", to_timestamp(0))
         )
       ) FILTER (WHERE c."lastRunAt" IS NOT NULL OR r."startedAt" IS NOT NULL) AS "lastDutyRunAt"
     FROM "employee_duty_charters" c
     LEFT JOIN "employee_duty_runs" r
       ON r."charterId" = c."id" AND r."status" = 'running'
     WHERE c."employeeId" = ANY($1::uuid[])
     GROUP BY c."employeeId"`,
    [employeeIds],
  )) as RawDutyStatRow[];
}

export async function queryPendingHumanDecisionsForEmployee(
  dataSource: DataSource,
  employeeId: string,
): Promise<number> {
  const rows = (await dataSource.query(
    `SELECT COUNT(*)::int AS "pendingCount"
     FROM "employee_decision" d
     WHERE d."employee_id" = $1
       AND d."status" = 'proposed'
       AND d."needs_human" = true`,
    [employeeId],
  )) as Array<{ pendingCount: number | string }>;
  return Number(rows[0]?.pendingCount ?? 0);
}

export async function queryEmployeeNamesByIds(
  dataSource: DataSource,
  employeeIds: string[],
): Promise<RawEmployeeNameRow[]> {
  if (employeeIds.length === 0) return [];
  return (await dataSource.query(
    `SELECT e."id" AS "employeeId", e."name"
     FROM "employee" e
     WHERE e."id" = ANY($1::uuid[])`,
    [employeeIds],
  )) as RawEmployeeNameRow[];
}
