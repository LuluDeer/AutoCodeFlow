/**
 * R350 员工授权体验 v2 · 切片 D 真 PG 夹具（helper）。
 *
 * 复用 R347 的 schema/前置表/seed/DB 直读样板（`employee-grant-request-real-pg.helpers`），
 * 只补本切片特有的「带 title 的员工」「audit 行直读」两类工具；断言全部留在 spec，
 * 保证 spec 非注释行数 < 900（任务书要求）。
 *
 * 隔离口径与既有真 PG 夹具一致：只连 `*_test` 库，schema `egbd_<run>`，
 * 连接 search_path 指向该 schema，结束 DROP SCHEMA … CASCADE。
 */
export {
  DB,
  countRows,
  createAuditLogsTable,
  createDbHarness,
  destroyDbHarness,
  exec,
  readGrantRows,
  readRequestRow,
  seedEmployee,
  seedUser,
  type DbHarness,
} from "./employee-grant-request-real-pg.helpers";

import {
  exec,
  seedEmployee,
  type DbHarness,
} from "./employee-grant-request-real-pg.helpers";

/** 造已发布员工 + 版本，并把 title 覆写成指定岗位（D1 目录搜索需要 name/title 双口径）。 */
export async function seedEmployeeWithTitle(
  h: DbHarness,
  opts: {
    name: string;
    title: string;
    employeeStatus?: "draft" | "published" | "archived";
    versionStatus?: "draft" | "published" | "deprecated";
    capabilitySet?: string[];
  },
): Promise<{ employeeId: string; versionId: string }> {
  const seeded = await seedEmployee(h, opts);
  await exec(h, `UPDATE "employee" SET "title" = $2 WHERE "id" = $1`, [
    seeded.employeeId,
    opts.title,
  ]);
  return seeded;
}

export interface AuditRow {
  id: number;
  userId: number | null;
  username: string | null;
  action: string;
  resource: string | null;
  resourceId: string | null;
  detail: Record<string, any> | null;
  result: string;
}

/** 直读 `audit_logs` 原行；resourceIds 省略时返回该 action 全量（按 id 升序）。 */
export async function readAuditRows(
  h: DbHarness,
  action: string,
  resourceIds?: string[],
): Promise<AuditRow[]> {
  const base = `SELECT "id", "userId", "username", "action", "resource",
                       "resourceId", "detail", "result"
                  FROM "audit_logs"
                 WHERE "action" = $1`;
  if (resourceIds) {
    return (await exec(
      h,
      `${base} AND "resourceId" = ANY($2::text[]) ORDER BY "id" ASC`,
      [action, resourceIds],
    )) as AuditRow[];
  }
  return (await exec(h, `${base} ORDER BY "id" ASC`, [action])) as AuditRow[];
}

/** 按 action（+可选 resourceIds）数 audit 行；用于「批量动作不额外写 batch 级审计」。 */
export async function countAuditRows(
  h: DbHarness,
  action: string,
  resourceIds?: string[],
): Promise<number> {
  return (await readAuditRows(h, action, resourceIds)).length;
}
