/**
 * Wave 20（w20-session-query）：跨会话消息全文检索的 SQL 构造（纯函数）。
 *
 * 归属判定下推成 SQL：`agent_sessions."createdBy" = ANY($n::text[])`，token
 * 集与全局搜索 / inbox 同源（`viewerOwnerTokens`）。`ownerTokens === null`
 * 表示管理员 / 内部可信调用（不加归属谓词）；空数组在服务层提前短路。
 *
 * 排序 `ORDER BY d."createdAt" DESC, d."id" DESC` + 键集游标
 * `(d."createdAt", d."id") < ($x, $y)`：id 是主键，倒序二元组无并列，所以翻页
 * 不会重复也不会漏。
 */
import {
  buildSessionVisibilityPredicate,
  type SessionQueryCursor,
} from "./session-query.util";

export interface SessionSearchConditions {
  pattern: string;
  role?: string | null;
  tool?: string | null;
  from?: Date | null;
  to?: Date | null;
  cursor?: SessionQueryCursor | null;
  ownerTokens?: string[] | null;
  /** Wave 41（r77 B-1）：非 ADMIN 读面放行交接给本人的会话（`s."assignedToUserId" = $n`）。 */
  assigneeUserId?: number | null;
}

export interface SessionSearchSql {
  sql: string;
  params: unknown[];
}

function buildSessionSearchWhere(conditions: SessionSearchConditions): {
  text: string;
  params: unknown[];
} {
  const params: unknown[] = [];
  const clauses: string[] = [];

  params.push(conditions.pattern);
  clauses.push(`d."text" ILIKE $${params.length}`);

  if (conditions.role) {
    params.push(conditions.role);
    clauses.push(`d."role" = $${params.length}`);
  }
  if (conditions.tool) {
    params.push(conditions.tool);
    clauses.push(`d."toolName" = $${params.length}`);
  }
  if (conditions.from) {
    params.push(conditions.from);
    clauses.push(`d."createdAt" >= $${params.length}`);
  }
  if (conditions.to) {
    params.push(conditions.to);
    clauses.push(`d."createdAt" <= $${params.length}`);
  }
  if (conditions.ownerTokens !== null && conditions.ownerTokens !== undefined) {
    const visibility = buildSessionVisibilityPredicate(
      conditions.ownerTokens,
      conditions.assigneeUserId,
      params.length + 1,
    );
    params.push(...visibility.params);
    clauses.push(visibility.clause);
  }
  if (conditions.cursor) {
    params.push(conditions.cursor.createdAt);
    const atIndex = params.length;
    params.push(conditions.cursor.id);
    clauses.push(
      `(d."createdAt", d."id") < ($${atIndex}::timestamptz, $${params.length}::uuid)`,
    );
  }
  return { text: clauses.join("\n  AND "), params };
}

/** 取 limit+1 行（多取一行用于判断是否还有下一页）。 */
export function buildSessionSearchSql(
  conditions: SessionSearchConditions,
  limit: number,
): SessionSearchSql {
  const where = buildSessionSearchWhere(conditions);
  const params = [...where.params, limit + 1];
  const sql = [
    `SELECT d."id", d."sessionId", d."seq", d."role", d."toolName", d."text", d."createdAt"`,
    `FROM "agent_session_search_docs" d`,
    `INNER JOIN "agent_sessions" s ON s."id" = d."sessionId"`,
    `WHERE ${where.text}`,
    `ORDER BY d."createdAt" DESC, d."id" DESC`,
    `LIMIT $${params.length}`,
  ].join("\n");
  return { sql, params };
}

/** 首页的 total：同过滤条件（不含游标）的命中总数。 */
export function buildSessionSearchCountSql(
  conditions: SessionSearchConditions,
): SessionSearchSql {
  const { cursor: _cursor, ...withoutCursor } = conditions;
  const where = buildSessionSearchWhere(withoutCursor);
  const sql = [
    `SELECT COUNT(*)::int AS "total"`,
    `FROM "agent_session_search_docs" d`,
    `INNER JOIN "agent_sessions" s ON s."id" = d."sessionId"`,
    `WHERE ${where.text}`,
  ].join("\n");
  return { sql, params: where.params };
}
