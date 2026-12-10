/**
 * R358 工作事实看板 v1 · 切片 C 真 PG 夹具（helper）。
 *
 * 只承载「授权行 seed + `employee_task_board` / `audit_logs` 直读」样板；
 * 断言全部留在 spec，保证 spec 非注释行 < 900（任务书要求）。
 *
 * 隔离口径与 R347 真 PG 夹具一致：只连 `*_test` 库，schema `etb_<run>`，
 * 连接 search_path 指向该 schema，结束 DROP SCHEMA … CASCADE。夹具复用
 * `employee-grant-request-real-pg.helpers` 的 harness / users / 员工 seed。
 */
export {
  DB,
  countRows,
  createAuditLogsTable,
  createDbHarness,
  destroyDbHarness,
  exec,
  seedEmployee,
  seedUser,
  type DbHarness,
} from "./employee-grant-request-real-pg.helpers";

import { randomUUID } from "node:crypto";

import { exec, type DbHarness } from "./employee-grant-request-real-pg.helpers";

/** 造一条 user 主体 active 授权；空 subset = 不收窄（与 209/211 触发器口径一致）。 */
export async function seedGrant(
  h: DbHarness,
  opts: {
    employeeId: string;
    userId: number;
    subset?: string[];
  },
): Promise<string> {
  const grantId = randomUUID();
  await exec(
    h,
    `INSERT INTO "employee_grant"
       ("id", "employee_id", "user_id", "principal_kind", "capability_subset",
        "granted_by", "granted_at")
     VALUES ($1, $2, $3, 'user', $4::jsonb, 'etb-e2e', now())`,
    [grantId, opts.employeeId, opts.userId, JSON.stringify(opts.subset ?? [])],
  );
  return grantId;
}

export interface TaskBoardRow {
  id: string;
  employeeId: string;
  entityType: string;
  entityId: string;
  state: Record<string, unknown>;
  version: number;
  updatedByThread: string | null;
  updatedByUserId: number | null;
  createdAt: Date;
  updatedAt: Date;
}

/** 直读 `employee_task_board` 原行（反假绿看表事实，不看 HTTP 响应）。 */
export async function readTaskBoardRows(
  h: DbHarness,
  filter: {
    employeeId?: string;
    entityType?: string;
    entityId?: string;
  } = {},
): Promise<TaskBoardRow[]> {
  const clauses: string[] = [];
  const params: unknown[] = [];
  const push = (column: string, value: string) => {
    params.push(value);
    clauses.push(`"${column}" = $${params.length}`);
  };
  if (filter.employeeId !== undefined) push("employee_id", filter.employeeId);
  if (filter.entityType !== undefined) push("entity_type", filter.entityType);
  if (filter.entityId !== undefined) push("entity_id", filter.entityId);
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  return (await exec(
    h,
    `SELECT "id", "employee_id" AS "employeeId",
            "entity_type" AS "entityType", "entity_id" AS "entityId",
            "state", "version", "updated_by_thread" AS "updatedByThread",
            "updated_by_user_id" AS "updatedByUserId",
            "created_at" AS "createdAt", "updated_at" AS "updatedAt"
       FROM "employee_task_board"
       ${where}
      ORDER BY "created_at" ASC, "id" ASC`,
    params,
  )) as TaskBoardRow[];
}

export interface AuditRow {
  id: number;
  action: string;
  resource: string | null;
  resourceId: string | null;
  detail: Record<string, any> | null;
}

/** 按 action + resourceId 直读 `audit_logs`（append-only 事实源）。 */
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
