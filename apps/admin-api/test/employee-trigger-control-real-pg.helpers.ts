/**
 * R352 员工定时运行控制 v1 · 切片 C 真 PG 夹具（control helper）。
 *
 * 只承载「员工域/触发器的 seed 与 DB 直读」样板；schema 隔离、迁移、HTTP 断言
 * 都留在 spec。复用 R351 helper 的 harness（独立 schema + 前置表 + audit_logs）。
 *
 * 直读口径：所有断言的「事实」都以本文件返回的原始行为准（绕过 service，
 * 防止只改内存/返回值的假绿）。
 */
import {
  exec,
  type DbHarness,
  type TriggerRow,
} from "./employee-trigger-visibility-real-pg.helpers";

export interface SeedTriggerInput {
  employeeId: string;
  versionId: string;
  cronExpression: string;
  timezone?: string;
  params?: Record<string, unknown>;
  enabled?: boolean;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
}

/** 直插一条 employee_trigger；返回 triggerId（绕过发布链，用于 C3/C4）。 */
export async function seedTrigger(
  h: DbHarness,
  input: SeedTriggerInput,
): Promise<string> {
  const rows = (await exec(
    h,
    `INSERT INTO "employee_trigger"
       ("employee_id", "employee_version_id", "kind", "cron_expression",
        "timezone", "params", "enabled", "next_run_at", "last_run_at")
     VALUES ($1, $2, 'cron', $3, $4, $5::jsonb, $6, $7, $8)
     RETURNING "id"`,
    [
      input.employeeId,
      input.versionId,
      input.cronExpression,
      input.timezone ?? "Asia/Shanghai",
      JSON.stringify(input.params ?? {}),
      input.enabled ?? true,
      input.nextRunAt ?? null,
      input.lastRunAt ?? null,
    ],
  )) as { id: string }[];
  return rows[0].id;
}

export async function readTriggerById(
  h: DbHarness,
  triggerId: string,
): Promise<TriggerRow | null> {
  const rows = (await exec(
    h,
    `SELECT "id", "employee_id" AS "employeeId",
            "employee_version_id" AS "employeeVersionId", "kind",
            "cron_expression" AS "cronExpression", "timezone", "params",
            "enabled", "next_run_at" AS "nextRunAt", "last_run_at" AS "lastRunAt"
       FROM "employee_trigger" WHERE "id" = $1`,
    [triggerId],
  )) as TriggerRow[];
  return rows[0] ?? null;
}

export interface TriggerPatch {
  cronExpression?: string;
  enabled?: boolean;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
}

/** 直接改 DB 触发器字段（仅测试造「脏 cron / 陈旧 next_run_at」这类前置状态）。 */
export async function updateTrigger(
  h: DbHarness,
  triggerId: string,
  patch: TriggerPatch,
): Promise<void> {
  const sets: string[] = [];
  const params: unknown[] = [];
  const set = (column: string, value: unknown): void => {
    params.push(value);
    sets.push(`"${column}" = $${params.length}`);
  };
  if (patch.cronExpression !== undefined)
    set("cron_expression", patch.cronExpression);
  if (patch.enabled !== undefined) set("enabled", patch.enabled);
  if (patch.nextRunAt !== undefined) set("next_run_at", patch.nextRunAt);
  if (patch.lastRunAt !== undefined) set("last_run_at", patch.lastRunAt);
  if (sets.length === 0) return;
  params.push(triggerId);
  await exec(
    h,
    `UPDATE "employee_trigger" SET ${sets.join(", ")} WHERE "id" = $${params.length}`,
    params,
  );
}

export interface SessionRow {
  id: string;
  kind: string;
  status: string;
  title: string | null;
  triggerSource: string;
  createdBy: string | null;
  contextJson: Record<string, unknown>;
}

/** 直读 agent_sessions 原行（run-now 的会话副作用事实源）。 */
export async function readSessionRow(
  h: DbHarness,
  sessionId: string,
): Promise<SessionRow | null> {
  const rows = (await exec(
    h,
    `SELECT "id", "kind", "status", "title", "triggerSource", "createdBy",
            "contextJson"
       FROM "agent_sessions" WHERE "id" = $1`,
    [sessionId],
  )) as SessionRow[];
  return rows[0] ?? null;
}

export async function countSessionsForEmployee(
  h: DbHarness,
  employeeId: string,
): Promise<number> {
  const rows = (await exec(
    h,
    `SELECT count(*)::int AS n FROM "agent_thread"
      WHERE "employee_id" = $1`,
    [employeeId],
  )) as { n: number }[];
  return rows[0].n;
}

export interface ThreadRow {
  id: string;
  employeeId: string;
  userId: number | null;
  principalKind: string;
  employeeVersionId: string;
  sessionId: string | null;
  status: string;
  sessionCapabilities: string[];
  sessionResourceScope: string | null;
}

/** 按 session 直读 agent_thread 锚点行。 */
export async function readThreadBySession(
  h: DbHarness,
  sessionId: string,
): Promise<ThreadRow | null> {
  const rows = (await exec(
    h,
    `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId",
            "principal_kind" AS "principalKind",
            "employee_version_id" AS "employeeVersionId",
            "session_id" AS "sessionId", "status",
            "session_capabilities" AS "sessionCapabilities",
            "session_resource_scope" AS "sessionResourceScope"
       FROM "agent_thread" WHERE "session_id" = $1`,
    [sessionId],
  )) as ThreadRow[];
  return rows[0] ?? null;
}

export interface AuditRow {
  id: number;
  action: string;
  resource: string | null;
  resourceId: string | null;
  detail: Record<string, any> | null;
}

/** 按 action + resourceId 直读 audit_logs（append-only 事实源）。 */
export async function readAuditRows(
  h: DbHarness,
  action: string,
  resourceId: string,
): Promise<AuditRow[]> {
  return (await exec(
    h,
    `SELECT "id", "action", "resource", "resourceId", "detail"
       FROM "audit_logs"
      WHERE "action" = $1 AND "resourceId" = $2
      ORDER BY "id" ASC`,
    [action, resourceId],
  )) as AuditRow[];
}
