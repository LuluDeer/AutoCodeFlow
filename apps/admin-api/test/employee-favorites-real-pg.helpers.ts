/**
 * R353 员工收藏与置顶 v1 · 切片 C 真 PG 夹具（helper）。
 *
 * 复用 R347/R350 真 PG 样板（`employee-grant-request-real-pg.helpers`）的
 * schema / 前置表 / seed / DB 直读；只补本切片特有的「授权行」「线程活跃时间」
 * 与「收藏表直读」三类工具。断言全部留在 spec，保证 spec 非注释行 < 900
 * （任务书要求）。
 *
 * 隔离口径与既有真 PG 夹具一致：只连 `*_test` 库，schema `efav_<run>`，
 * 连接 search_path 指向该 schema，结束 DROP SCHEMA … CASCADE。
 */
export {
  DB,
  countRows,
  createDbHarness,
  destroyDbHarness,
  exec,
  seedEmployee,
  seedUser,
  type DbHarness,
} from "./employee-grant-request-real-pg.helpers";

import { randomUUID } from "node:crypto";

import { exec, type DbHarness } from "./employee-grant-request-real-pg.helpers";

/** 造一条 user 主体 active 授权；空 subset = 不收窄（E ∩ G = E，与 209/211 触发器口径一致）。 */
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
     VALUES ($1, $2, $3, 'user', $4::jsonb, 'efav-e2e', now())`,
    [grantId, opts.employeeId, opts.userId, JSON.stringify(opts.subset ?? [])],
  );
  return grantId;
}

/** 造一条 user 主体线程锚点，显式指定 last_active_at（工位排序的事实源）。 */
export async function seedThread(
  h: DbHarness,
  opts: {
    employeeId: string;
    userId: number;
    versionId: string;
    lastActiveAt: Date;
  },
): Promise<string> {
  const threadId = randomUUID();
  await exec(
    h,
    `INSERT INTO "agent_thread"
       ("id", "employee_id", "user_id", "principal_kind",
        "employee_version_id", "status", "last_active_at")
     VALUES ($1, $2, $3, 'user', $4, 'idle', $5)`,
    [
      threadId,
      opts.employeeId,
      opts.userId,
      opts.versionId,
      opts.lastActiveAt.toISOString(),
    ],
  );
  return threadId;
}

export interface FavoriteRow {
  id: string;
  userId: number;
  employeeId: string;
  createdAt: Date;
}

/** 直读 `employee_favorite` 原行（反假绿看表事实，不看 HTTP 响应）。 */
export async function readFavoriteRows(
  h: DbHarness,
  filter: { userId?: number; employeeId?: string } = {},
): Promise<FavoriteRow[]> {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.userId !== undefined) {
    params.push(filter.userId);
    clauses.push(`"user_id" = $${params.length}`);
  }
  if (filter.employeeId !== undefined) {
    params.push(filter.employeeId);
    clauses.push(`"employee_id" = $${params.length}`);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  return (await exec(
    h,
    `SELECT "id", "user_id" AS "userId", "employee_id" AS "employeeId",
            "created_at" AS "createdAt"
       FROM "employee_favorite"
       ${where}
      ORDER BY "created_at" ASC, "id" ASC`,
    params,
  )) as FavoriteRow[];
}
