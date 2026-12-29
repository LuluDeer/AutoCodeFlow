/**
 * Wave 60 / R16 净室借鉴：受控数据销毁的「主体 → 清理目标」映射与参数化 SQL 构造。
 *
 * 约束：
 *  - 清理目标只是受管保留数据类的子集（memory / kb_docs / task_executions），
 *    表名、匹配列、子表名全部是编译期常量，绝不拼接用户输入；
 *  - 保留项（audit_logs / legal_holds / closure_operations）不在本文件出现为清理目标；
 *  - 子表清理沿用既有 sweep 口径（memory_origins / kb_doc_chunks 无 FK 级联，
 *    随主行 id 集合连带删除）。
 */
import type { ClosureSubjectType } from "./closure-checkpoint";

export interface ClosureChildCleanup {
  table: string;
  joinColumn: string;
}

export interface ClosurePurgeTarget {
  /** 固定项名（结果只按它上报）。 */
  itemName: string;
  table: string;
  /** 与 subjectKey 做文本等值比较的主体列。 */
  matchColumn: string;
  /** 主行主键类型（当前三张目标表均为 uuid）。 */
  idType: "uuid";
  childCleanup?: ClosureChildCleanup;
}

const MEMORY_CHILD: ClosureChildCleanup = {
  table: "memory_origins",
  joinColumn: "memoryId",
};

const KB_DOC_CHILD: ClosureChildCleanup = {
  table: "kb_doc_chunks",
  joinColumn: "docId",
};

const PURGE_TARGETS: Record<ClosureSubjectType, readonly ClosurePurgeTarget[]> =
  {
    user: [
      {
        itemName: "memory",
        table: "memory",
        matchColumn: "owner_user_id",
        idType: "uuid",
        childCleanup: MEMORY_CHILD,
      },
      {
        itemName: "kb_docs",
        table: "kb_docs",
        matchColumn: "ownerUserId",
        idType: "uuid",
        childCleanup: KB_DOC_CHILD,
      },
    ],
    employee: [
      {
        itemName: "memory",
        table: "memory",
        matchColumn: "employee_id",
        idType: "uuid",
        childCleanup: MEMORY_CHILD,
      },
    ],
    task: [
      {
        itemName: "task_executions",
        table: "task_executions",
        matchColumn: "taskId",
        idType: "uuid",
      },
    ],
  };

/** 受控销毁（与导出快照）的清理/统计目标。 */
export function closurePurgeTargetsFor(
  subjectType: ClosureSubjectType,
): readonly ClosurePurgeTarget[] {
  return PURGE_TARGETS[subjectType];
}

/** 主体标识形状校验：user 为数字 id，employee/task 为 uuid。 */
export function isValidClosureSubjectKey(
  subjectType: ClosureSubjectType,
  subjectKey: string,
): boolean {
  if (subjectType === "user") return /^[1-9]\d{0,18}$/.test(subjectKey);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    subjectKey,
  );
}

/** 过期候选/剩余计数（固定项名对应的单表）。 */
export function buildClosureCountSql(target: ClosurePurgeTarget): string {
  return `SELECT count(*)::int AS "count" FROM "${target.table}" WHERE "${target.matchColumn}"::text = $1`;
}

/** 删除某主体在本目标表的全部行（按主键返回实际删掉的行 id，重复执行自然为空）。 */
export function buildClosureDeleteSql(target: ClosurePurgeTarget): string {
  return `DELETE FROM "${target.table}" WHERE "${target.matchColumn}"::text = $1 RETURNING "id"::text AS "id"`;
}

/** 主行删除后按 id 集合连带清理无 FK 级联的子表行。 */
export function buildClosureChildDeleteSql(child: ClosureChildCleanup): string {
  return `DELETE FROM "${child.table}" WHERE "${child.joinColumn}" = ANY($1::uuid[])`;
}
