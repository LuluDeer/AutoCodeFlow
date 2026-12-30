/**
 * R16：Agent 会话级 read-cursor（读位点）—— 纯判据 + 数据访问辅助。
 *
 * 解决的是「这条会话我读到哪了、还有多少没读」跨端一致的问题：
 *   · 读位点按 (session_id, subject_key) 单调保存：只允许前进（GREATEST），
 *     重复 ack 同一 seq 幂等，回退的 ack 不改写既有值；
 *   · subject_key 由登录主体确定性派生（有 id 用 id，否则退回 username），
 *     不同用户/跨会话互不串位；
 *   · unread 是 seq 大于 last_read_seq 的事件条数（有界子查询，上限
 *     {@link READ_CURSOR_UNREAD_CAP}），不把长会话的计数变成无界扫描；
 *   · 所有查询都走已注入的 DataSource（与事件流重放同一套 raw SQL 口径）；
 *   · 事件流 synced 帧里的 readCursor 是**可选**字段：查不到/查询失败一律
 *     fail-open（返回 null，不阻断流）。
 *
 * 本文件只做「单表读写 + 纯函数」，会话归属校验仍由 AgentEventStreamService
 * 在调用前用 assertAgentSessionAccess 完成（与既有会话面端点同口径）。
 */
import type { DataSource } from "typeorm";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";

/** subject_key 列宽上限（varchar(200)）：超长主体 id 直接拒绝写入，不静默截断。 */
export const READ_CURSOR_SUBJECT_MAX_LENGTH = 200;

/** unread 计数的有界上限：超过此数一律报上限值（避免长会话 COUNT 全表）。 */
export const READ_CURSOR_UNREAD_CAP = 10000;

/** GET/POST /agent/sessions/:id/read-cursor 的响应体（前后端共用的 wire 形状）。 */
export interface AgentReadCursorView {
  sessionId: string;
  lastReadSeq: number;
  unread: number;
}

/**
 * 归一化 read seq：非负安全整数；NaN/负数/非数字一律归 0。
 * 不做「超过最大值就截断成 MAX_SAFE_INTEGER」的猜测——合法输入本来就来自
 * agent_events.seq（int），越界值按 0 处理让 GREATEST 保持既有值不变。
 */
export function normalizeReadSeq(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const truncated = Math.trunc(n);
  return truncated <= Number.MAX_SAFE_INTEGER ? truncated : 0;
}

/**
 * 把登录主体投影成 read-cursor 的 subject_key。
 *
 * 口径与 mutationSubject 同源（user:<id>），但多一层兼容：
 *   · viewer === undefined ⇒ 内部可信调用（与归属校验同一约定），用 "internal"；
 *   · viewer 有 id ⇒ `user:<id>`（id 按字符串 trim 后取值，兼容数字/字符串形态）；
 *   · id 缺失但有 username ⇒ `user:<username>`；
 *   · null / 空主体 ⇒ null（调用方按「无位点」处理；HTTP 面 null 会先被归属校验拒绝）。
 */
export function readCursorSubjectKey(
  viewer: AuthUser | null | undefined,
): string | null {
  if (viewer === undefined) return "internal";
  if (viewer === null) return null;
  const rawId = (viewer as { id?: unknown }).id;
  if (rawId !== undefined && rawId !== null && String(rawId).trim() !== "") {
    const candidate = `user:${String(rawId).trim()}`;
    return candidate.length <= READ_CURSOR_SUBJECT_MAX_LENGTH
      ? candidate
      : null;
  }
  const username =
    typeof viewer.username === "string" ? viewer.username.trim() : "";
  if (username) {
    const candidate = `user:${username}`;
    return candidate.length <= READ_CURSOR_SUBJECT_MAX_LENGTH
      ? candidate
      : null;
  }
  return null;
}

/** 读取某主体在某会话的 last_read_seq；无行/形状异常 ⇒ 0。 */
export async function loadReadCursorRow(
  dataSource: Pick<DataSource, "query">,
  sessionId: string,
  subjectKey: string,
): Promise<number> {
  const rows = (await dataSource.query(
    `SELECT "last_read_seq" AS "lastReadSeq" FROM "agent_session_read_cursors" ` +
      `WHERE "session_id" = $1::uuid AND "subject_key" = $2`,
    [sessionId, subjectKey],
  )) as Array<{ lastReadSeq?: unknown }> | null;
  return normalizeReadSeq(Array.isArray(rows) ? rows[0]?.lastReadSeq : 0);
}

/**
 * 统计 seq > lastReadSeq 的未读事件数（有界子查询 LIMIT READ_CURSOR_UNREAD_CAP）。
 * 超过上限时返回上限值（语义是「至少这么多」，不是精确值）。
 */
export async function countUnreadEvents(
  dataSource: Pick<DataSource, "query">,
  sessionId: string,
  lastReadSeq: number,
): Promise<number> {
  const rows = (await dataSource.query(
    `SELECT COUNT(*)::int AS "unread" FROM (` +
      `SELECT 1 FROM "agent_events" WHERE "sessionId" = $1::uuid AND "seq" > $2 ` +
      `LIMIT ${READ_CURSOR_UNREAD_CAP}) AS "unread_window"`,
    [sessionId, lastReadSeq],
  )) as Array<{ unread?: unknown }> | null;
  const raw = Number(Array.isArray(rows) ? rows[0]?.unread : 0);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(Math.trunc(raw), READ_CURSOR_UNREAD_CAP);
}

/**
 * 单调 upsert 读位点：GREATEST 保证只前进不回退；同一 (session, subject)
 * 并发 upsert 由主键唯一约束串行化，返回落库后的实际 last_read_seq。
 */
export async function upsertReadCursor(
  dataSource: Pick<DataSource, "query">,
  sessionId: string,
  subjectKey: string,
  seq: number,
): Promise<number> {
  const normalized = normalizeReadSeq(seq);
  const rows = (await dataSource.query(
    `INSERT INTO "agent_session_read_cursors" ` +
      `("session_id", "subject_key", "last_read_seq", "updated_at") ` +
      `VALUES ($1::uuid, $2, $3, now()) ` +
      `ON CONFLICT ("session_id", "subject_key") DO UPDATE SET ` +
      `"last_read_seq" = GREATEST("agent_session_read_cursors"."last_read_seq", EXCLUDED."last_read_seq"), ` +
      `"updated_at" = now() ` +
      `RETURNING "last_read_seq" AS "lastReadSeq"`,
    [sessionId, subjectKey, normalized],
  )) as Array<{ lastReadSeq?: unknown }> | null;
  const returned = Array.isArray(rows) ? rows[0]?.lastReadSeq : undefined;
  return returned === undefined ? normalized : normalizeReadSeq(returned);
}

/** 会话归属依赖（由 AgentEventStreamService 注入；本文件不反向依赖会话服务）。 */
export interface ReadCursorSessionDeps {
  dataSource: Pick<DataSource, "query">;
  /** 校验会话存在且 viewer 有读权限；不通过时抛出既有 404 同形错误。 */
  requireSession: (
    sessionId: string,
    viewer: AuthUser | null | undefined,
  ) => Promise<void>;
}

/** 读取当前主体在某会话的读位点与未读数（归属校验先于任何查询）。 */
export async function getSessionReadCursor(
  deps: ReadCursorSessionDeps,
  sessionId: string,
  viewer?: AuthUser | null,
): Promise<AgentReadCursorView> {
  await deps.requireSession(sessionId, viewer);
  const subjectKey = readCursorSubjectKey(viewer);
  if (!subjectKey) return { sessionId, lastReadSeq: 0, unread: 0 };
  const lastReadSeq = await loadReadCursorRow(
    deps.dataSource,
    sessionId,
    subjectKey,
  );
  const unread = await countUnreadEvents(
    deps.dataSource,
    sessionId,
    lastReadSeq,
  );
  return { sessionId, lastReadSeq, unread };
}

/** 上报已读 seq：单调前进、幂等；返回落库后的位点与未读数。 */
export async function ackSessionReadCursor(
  deps: ReadCursorSessionDeps,
  sessionId: string,
  viewer: AuthUser | null | undefined,
  seq: number,
): Promise<AgentReadCursorView> {
  await deps.requireSession(sessionId, viewer);
  const subjectKey = readCursorSubjectKey(viewer) ?? "internal";
  const lastReadSeq = await upsertReadCursor(
    deps.dataSource,
    sessionId,
    subjectKey,
    normalizeReadSeq(seq),
  );
  const unread = await countUnreadEvents(
    deps.dataSource,
    sessionId,
    lastReadSeq,
  );
  return { sessionId, lastReadSeq, unread };
}

/** synced 帧的可选 readCursor：viewer 缺省/查询失败一律 fail-open 返回 null。 */
export async function loadStreamReadCursorValue(
  dataSource: Pick<DataSource, "query">,
  sessionId: string,
  viewer: AuthUser | null | undefined,
): Promise<number | null> {
  if (viewer === undefined) return null;
  const subjectKey = readCursorSubjectKey(viewer);
  if (!subjectKey) return null;
  try {
    return await loadReadCursorRow(dataSource, sessionId, subjectKey);
  } catch {
    return null;
  }
}
