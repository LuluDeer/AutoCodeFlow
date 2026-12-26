/**
 * Wave 39（W39-3）· 摄入前「按源遗忘」闸门 + 血缘写入口的共用原始 SQL 口径。
 *
 * ## 为什么是原始 SQL，而不是注入 `MemoryProvenanceService`
 *
 * 摄入侧两个写者——`RememberFactService.rememberFact`（会话内 `remember` 工具）
 * 与 `MemoryEpisodeListener`（工作项终态的 episode 提炼）——都挂在
 * `MemoryModule` 上。该模块只注册 `Memory` 一个实体：既有三套 standalone
 * memory e2e 用 `forRoot({ entities: [Memory] })` 装配，把
 * `MemoryProvenanceModule`（额外注册 `MemoryOrigin` / `MemoryIngestExclusion`）
 * import 进来会直接 EntityMetadataNotFound；而改用 `@Optional()` 注入服务，
 * 在生产里模块不在 import 链上时解析为 undefined ⇒ **闸门静默失效**，比不接更糟。
 *
 * 所以两张新表的**摄入侧**读写在 {@link file} 里只有一份原始 SQL 口径；管理读面
 * （`GET /memory-provenance/*`）继续走 `MemoryProvenanceService` 的 repository。
 * 列名与迁移 1790000000360（`CreateMemoryProvenance`）逐字一致。
 *
 * ## 失败语义（两类，必须分清）
 *
 *  - **闸门查询失败 ⇒ fail-open**（当作「未排除」+ warn）。排除表不可用不能把全部
 *    记忆摄入掐死；代价是「遗忘状态读不到」的那段时间闸门不生效，日志可追。
 *  - **血缘写入失败 ⇒ fail-open + warn**。溯源失败不能否定一条已合法落库的记忆
 *    （与 `RememberFactService.recordOrigin` 既有口径一致）。
 */

/** 只依赖 `query` 的最小句柄（EntityManager / QueryRunner / 测试替身都满足）。 */
export interface ProvenanceSqlDb {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/** 只要 `warn` 的日志面（Nest `Logger` 直接满足）。 */
export interface ProvenanceLogger {
  warn(message: string): void;
}

/** 规范 uuid（`agent_sessions.id` / `work_item.id` 都是 uuid 形态）。 */
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 摄入排除表的存在性谓词（迁移 360 的 `memory_ingest_exclusions.sessionId`，
 * camelCase 物理列名，与实体 `@Index` 逐字一致）。
 */
export const MEMORY_INGEST_EXCLUSION_LOOKUP_SQL = `
  SELECT 1 FROM "memory_ingest_exclusions" WHERE "sessionId" = $1 LIMIT 1
`;

/**
 * 血缘写：列名与迁移 360 的 `memory_origins` 逐字一致（camelCase 物理列名）。
 * `messageSeq` 对「会话级」来源恒为 NULL（按源遗忘只按 sessionId 反查）。
 *
 * `WHERE NOT EXISTS` 让写入在五元组上幂等：`memory_origins` 没有唯一索引（迁移 360
 * 刻意允许「一条记忆多个来源」），所以幂等只能由语句自己保证——episode 提炼侧的
 * 终态事件可能重复投递，重复写会让按源遗忘的 matchedOrigins 虚高。
 * `sourceId IS NOT DISTINCT FROM $4` 是为了 NULL 也算同一条来源。
 * 参数一律显式 `::类型`：`INSERT … SELECT` 的目标列类型与子查询比较两处推断
 * 不一致时，PG 会直接报 `inconsistent types deduced for parameter`（实测踩过）。
 */
export const MEMORY_ORIGIN_INSERT_SQL = `
  INSERT INTO "memory_origins"
    ("memoryId", "sessionId", "messageSeq", "sourceType", "sourceId")
  SELECT $1::uuid, $2::uuid, NULL::integer, $3::varchar, $4::varchar
   WHERE NOT EXISTS (
     SELECT 1 FROM "memory_origins"
      WHERE "memoryId" = $1::uuid
        AND "sessionId" = $2::uuid
        AND "messageSeq" IS NULL
        AND "sourceType" = $3::varchar
        AND "sourceId" IS NOT DISTINCT FROM $4::varchar
   )
`;

/** 按 (来源类型, 来源实体, kind) 反查刚写入的记忆行 id（写血缘用）。 */
export const MEMORY_ID_BY_SOURCE_SQL = `
  SELECT "id" FROM "memory"
   WHERE "source_type" = $1 AND "source_id" = $2 AND "kind" = $3
   ORDER BY "created_at" ASC, "id" ASC
   LIMIT 1
`;

/**
 * 工作项 → 最后执行它的会话（迁移 368 的 `work_item.executed_by_session_id`）。
 * episode 事件载荷本身不带 sessionId（`WorkItemTerminalEventPayload` 只有
 * workItemId / employeeId / state / occurredAt），来源会话只能由这张单反查。
 */
export const WORK_ITEM_SESSION_LOOKUP_SQL = `
  SELECT "executed_by_session_id" AS "sessionId"
    FROM "work_item" WHERE "id" = $1 LIMIT 1
`;

/**
 * sessionId 归一：非 uuid 一律视为「不可能被排除」（`memory_ingest_exclusions.sessionId`
 * 是 uuid 列，拿畸形串去比较只会换来 PG 22P02）。
 */
export function normalizeExclusionSessionId(input: unknown): string {
  const value = typeof input === "string" ? input.trim() : "";
  if (!value || !UUID_PATTERN.test(value)) return "";
  return value;
}

/**
 * 摄入前闸门：该会话是否已被按源遗忘。
 *
 * 与 `MemoryProvenanceService.isExcluded` 同一份实现（后者直接委派到这里），
 * 因此「管理面看到的排除状态」与「摄入面拦不拦」不可能各说各话。
 */
export async function isSessionIngestExcluded(
  db: ProvenanceSqlDb,
  sessionId: unknown,
  logger?: ProvenanceLogger | null,
): Promise<boolean> {
  const sid = normalizeExclusionSessionId(sessionId);
  if (!sid) return false;
  try {
    const rows = (await db.query(MEMORY_INGEST_EXCLUSION_LOOKUP_SQL, [
      sid,
    ])) as unknown;
    return Array.isArray(rows) && rows.length > 0;
  } catch (err: unknown) {
    logger?.warn(
      `memory ingest exclusion lookup failed (fail-open): session=${sid} err=${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return false;
  }
}

/** 写血缘用的入参（`messageSeq` 恒为 NULL，不进接口）。 */
export interface MemoryOriginWrite {
  memoryId: string;
  sessionId: string;
  /** 来源类型：`remember`（会话内写入）/ `work_item`（episode 提炼）。 */
  sourceType: string;
  sourceId?: string | null;
}

/**
 * 写给一条记忆的来源行（fail-open：写失败只 warn，返回 false）。
 *
 * 幂等口径在 SQL 里（`WHERE NOT EXISTS` 五元组）：重复调用只留一条，因此
 * 重复投递的终态事件不会把 origin 行写厚。
 */
export async function writeMemoryOrigin(
  db: ProvenanceSqlDb,
  origin: MemoryOriginWrite,
  logger?: ProvenanceLogger | null,
): Promise<boolean> {
  try {
    await db.query(MEMORY_ORIGIN_INSERT_SQL, [
      origin.memoryId,
      origin.sessionId,
      origin.sourceType,
      origin.sourceId ?? null,
    ]);
    return true;
  } catch (err: unknown) {
    logger?.warn(
      `memory origin write failed (fail-open): memoryId=${origin.memoryId} ` +
        `session=${origin.sessionId} sourceType=${origin.sourceType} err=${
          err instanceof Error ? err.message : String(err)
        }`,
    );
    return false;
  }
}

/** 反查「来源类型 + 来源实体 + kind」对应的记忆 id；查不到返回 null。 */
export async function findMemoryIdBySource(
  db: ProvenanceSqlDb,
  input: { sourceType: string; sourceId: string; kind: string },
): Promise<string | null> {
  const rows = (await db.query(MEMORY_ID_BY_SOURCE_SQL, [
    input.sourceType,
    input.sourceId,
    input.kind,
  ])) as { id?: string }[];
  return rows?.[0]?.id ?? null;
}

/**
 * 工作项 → 最后执行它的会话；查不到（从未被会话执行 / 单子已清理）返回 null。
 * 返回 null 时调用方**不能**写血缘：`memory_origins.sessionId` 是 NOT NULL uuid。
 */
export async function resolveWorkItemSessionId(
  db: ProvenanceSqlDb,
  workItemId: unknown,
): Promise<string | null> {
  const wid = typeof workItemId === "string" ? workItemId.trim() : "";
  if (!UUID_PATTERN.test(wid)) return null;
  const rows = (await db.query(WORK_ITEM_SESSION_LOOKUP_SQL, [wid])) as {
    sessionId?: string | null;
  }[];
  return normalizeExclusionSessionId(rows?.[0]?.sessionId) || null;
}
