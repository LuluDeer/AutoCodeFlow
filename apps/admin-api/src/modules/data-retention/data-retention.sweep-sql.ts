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
  /**
   * 按行匹配法律保留主体的 SQL 谓词（表别名固定 `t`）。
   * 空字符串表示该表没有可匹配的行级主体列，只支持 data_class 整类冻结。
   */
  subjectMatchSql: string;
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
    // 台账仅含 apiKeyId 与模型统计，无 user/task/employee 主体列：靠 data_class 整类保全。
    subjectMatchSql: "",
  },
  {
    dataClass: "task_executions",
    table: "task_executions",
    idType: "uuid",
    subjectMatchSql: `t."taskId"::text = ANY(${P_TASK_HOLDS}::text[])`,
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
     WHERE t."createdAt" < ${P_CUTOFF}
       AND (
         ${P_USER_HOLDS}::text[] IS NOT NULL
         OR ${P_TASK_HOLDS}::text[] IS NOT NULL
         OR ${P_EMPLOYEE_HOLDS}::text[] IS NOT NULL
       )
     ORDER BY t."createdAt" ASC, t."id" ASC
     LIMIT ${RETENTION_SWEEP_BATCH_LIMIT}
  `;
}

/** 按主键集合删除（同时带 cut-off 谓词兜底，防止并发写入被误删）。 */
export function buildDeleteSql(spec: RetentionDataClassSpec): string {
  return `DELETE FROM "${spec.table}" WHERE "createdAt" < ${P_CUTOFF} AND "id" = ANY($2::${spec.idType}[]) RETURNING "id"`;
}

/** TypeORM/PG 对 RETURNING 可能返回 `[rows, rowCount]` 二元组。 */
export function returningRows<T>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length === 2 && Array.isArray(raw[0]) && typeof raw[1] === "number") {
    return raw[0] as T[];
  }
  return raw as T[];
}
