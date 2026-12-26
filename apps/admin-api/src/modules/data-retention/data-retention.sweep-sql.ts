import type {
  LegalHold,
  LegalHoldSubjectType,
} from "./entities/legal-hold.entity";

/**
 * 每类每轮扫描上限：500 行（含受保留保护的行）。
 * 管理员可反复调用 sweep 分批推进，不做全表一次性删除。
 */
export const RETENTION_SWEEP_BATCH_LIMIT = 500;

/** sweep 的 SQL 模板参数固定槽位（保证主体值全部参数化，绝不拼接用户输入）。 */
const P_CUTOFF = "$1";
const P_DATA_CLASS_HOLDS = "$2";
const P_USER_HOLDS = "$3";
const P_TASK_HOLDS = "$4";
const P_EMPLOYEE_HOLDS = "$5";

export interface RetentionDataClassSpec {
  dataClass: string;
  table: string;
  idType: "int" | "uuid";
  /** cut-off 谓词使用的时间列（存量类为 createdAt；memory 为 created_at）。 */
  dateColumn: string;
  /**
   * 按行匹配法律保留主体的 SQL 谓词（表别名固定 `t`）。
   * 空字符串表示该表没有可匹配的行级主体列，只支持 data_class 整类冻结。
   */
  subjectMatchSql: string;
  /**
   * 主行删除后需要连带清理的子表（无 FK 级联的派生行）。joinColumn 是子表
   * 指向主表主键的列名；缺省表示无子表。
   */
  childCleanup?: { table: string; joinColumn: string };
}

/**
 * 受管数据类白名单：表名 / 主键类型 / 主体匹配列全部是编译期常量。
 * 新增数据类须同步评估其行级主体列，避免受保护数据被误删。
 */
export const RETENTION_DATA_CLASSES: readonly RetentionDataClassSpec[] = [
  {
    dataClass: "audit_logs",
    table: "audit_logs",
    idType: "int",
    dateColumn: "createdAt",
    subjectMatchSql: `(
        t."userId"::text = ANY(${P_USER_HOLDS}::text[])
        OR (t."resource" = 'task' AND t."resourceId" = ANY(${P_TASK_HOLDS}::text[]))
        OR (t."detail"->>'employeeId' = ANY(${P_EMPLOYEE_HOLDS}::text[]))
      )`,
  },
  {
    dataClass: "execution_log_lines",
    table: "execution_log_lines",
    idType: "int",
    dateColumn: "createdAt",
    // 日志行本身没有 taskId：通过 executionId → task_executions.id 反查任务主体。
    subjectMatchSql: `EXISTS (
        SELECT 1 FROM "task_executions" te
         WHERE te."id"::text = t."executionId"
           AND te."taskId"::text = ANY(${P_TASK_HOLDS}::text[])
      )`,
  },
  {
    dataClass: "llm_gateway_call_logs",
    table: "llm_gateway_call_logs",
    idType: "uuid",
    dateColumn: "createdAt",
    // 台账仅含 apiKeyId 与模型统计，无 user/task/employee 主体列：靠 data_class 整类保全。
    subjectMatchSql: "",
  },
  {
    dataClass: "task_executions",
    table: "task_executions",
    idType: "uuid",
    dateColumn: "createdAt",
    subjectMatchSql: `t."taskId"::text = ANY(${P_TASK_HOLDS}::text[])`,
  },
  {
    dataClass: "memory",
    table: "memory",
    idType: "uuid",
    dateColumn: "created_at",
    // 主体归属：私有/任务记忆按 owner_user_id（user 保留）；role/team 按员工
    // （employee 保留）。血缘表 memory_origins 无 FK 级联，随主行连带清理。
    subjectMatchSql: `(
        t."owner_user_id"::text = ANY(${P_USER_HOLDS}::text[])
        OR t."employee_id"::text = ANY(${P_EMPLOYEE_HOLDS}::text[])
      )`,
    childCleanup: { table: "memory_origins", joinColumn: "memoryId" },
  },
  {
    dataClass: "kb_docs",
    table: "kb_docs",
    idType: "uuid",
    dateColumn: "createdAt",
    // 文档主体按 ownerUserId（user 保留）；project 文档的项目成员不在行级主体列
    // 内，整类冻结或 user 保留覆盖不到时，由 data_class 保留单兜底。
    subjectMatchSql: `t."ownerUserId"::text = ANY(${P_USER_HOLDS}::text[])`,
    // kb_doc_chunks 无 FK 级联，主行删除后连带清空；versions 有 FK CASCADE。
    childCleanup: { table: "kb_doc_chunks", joinColumn: "docId" },
  },
];

export const RETENTION_DATA_CLASS_NAMES = RETENTION_DATA_CLASSES.map(
  (spec) => spec.dataClass,
);

/** 把生效的法律保留按 subjectType 分桶，供参数化 SQL 使用。 */
export function groupActiveHolds(
  holds: ReadonlyArray<Pick<LegalHold, "subjectType" | "subjectId">>,
): Record<LegalHoldSubjectType, string[]> {
  const grouped: Record<LegalHoldSubjectType, string[]> = {
    data_class: [],
    user: [],
    task: [],
    employee: [],
  };
  for (const hold of holds) {
    if (hold.subjectType in grouped) {
      grouped[hold.subjectType].push(hold.subjectId);
    }
  }
  return grouped;
}

/**
 * 查询某数据类的过期候选（最多 500 行），并给出每行是否受法律保留保护。
 * 返回的 `id` 统一转成文本，删除时再由 `buildDeleteSql` 按主键类型转换参数。
 */
export function buildSweepCandidatesSql(spec: RetentionDataClassSpec): string {
  // data_class 保全按 dataClass 预先过滤进 $2；非空即代表整类冻结。
  const holdMatch = spec.subjectMatchSql
    ? `(cardinality(${P_DATA_CLASS_HOLDS}::text[]) > 0 OR ${spec.subjectMatchSql})`
    : `(cardinality(${P_DATA_CLASS_HOLDS}::text[]) > 0)`;
  return `
    SELECT t."id"::text AS "id", (${holdMatch}) AS "protected"
      FROM "${spec.table}" t
     WHERE t."${spec.dateColumn}" < ${P_CUTOFF}
       AND (
         ${P_USER_HOLDS}::text[] IS NOT NULL
         OR ${P_TASK_HOLDS}::text[] IS NOT NULL
         OR ${P_EMPLOYEE_HOLDS}::text[] IS NOT NULL
       )
     ORDER BY t."${spec.dateColumn}" ASC, t."id" ASC
     LIMIT ${RETENTION_SWEEP_BATCH_LIMIT}
  `;
}

/** 按主键集合删除（同时带 cut-off 谓词兜底，防止并发写入被误删）。 */
export function buildDeleteSql(spec: RetentionDataClassSpec): string {
  return `DELETE FROM "${spec.table}" WHERE "${spec.dateColumn}" < ${P_CUTOFF} AND "id" = ANY($2::${spec.idType}[]) RETURNING "id"`;
}

/** 主行删除后连带清理子表派生行（无 FK 级联的表）；无子表时返回 null。 */
export function buildChildCleanupSql(
  spec: RetentionDataClassSpec,
): string | null {
  if (!spec.childCleanup) return null;
  return `DELETE FROM "${spec.childCleanup.table}" WHERE "${spec.childCleanup.joinColumn}" = ANY($1::uuid[]) RETURNING "${spec.childCleanup.joinColumn}"`;
}

/** TypeORM/PG 对 RETURNING 可能返回 `[rows, rowCount]` 二元组。 */
export function returningRows<T>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length === 2 && Array.isArray(raw[0]) && typeof raw[1] === "number") {
    return raw[0] as T[];
  }
  return raw as T[];
}
