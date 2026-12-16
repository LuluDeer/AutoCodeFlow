import type { ConfigService } from "@nestjs/config";

/**
 * 孤儿预算预留 / 租约清扫的常量与候选查询。
 *
 * 候选只有两类，都必须先「终态且过 grace」才动手：
 *   · run 已终态（succeeded/failed/cancelled）的 run-scope 分配仍 reserved>0；
 *   · 节点 run 已 cancelled/failed 的节点所持的租约/切片仍活着。
 * 判定在 SQL 里带 `COALESCE(finished_at, ...) <= cutoff`，宽限前绝不命中。
 */

export const ORCH_BUDGET_RECLAIM_GRACE_MS_DEFAULT = 5 * 60_000;
export const ORCH_BUDGET_RECLAIM_SWEEP_LIMIT = 200;
export const ORCH_BUDGET_RECLAIM_GRACE_ENV = "ORCH_BUDGET_RECLAIM_GRACE_MS";
export const ORCH_BUDGET_RECLAIM_LIMIT_ENV = "ORCH_BUDGET_RECLAIM_SWEEP_LIMIT";

export interface BudgetReclaimSweepOptions {
  graceMs?: number;
  limit?: number;
}

export function resolveOrchestrationBudgetReclaimGraceMs(
  config?: ConfigService | null,
): number {
  const raw = config?.get<unknown>(ORCH_BUDGET_RECLAIM_GRACE_ENV);
  if (raw === undefined || raw === null || raw === "") {
    return ORCH_BUDGET_RECLAIM_GRACE_MS_DEFAULT;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : ORCH_BUDGET_RECLAIM_GRACE_MS_DEFAULT;
}

export function resolveOrchestrationBudgetReclaimLimit(
  config?: ConfigService | null,
): number {
  const raw = config?.get<unknown>(ORCH_BUDGET_RECLAIM_LIMIT_ENV);
  if (raw === undefined || raw === null || raw === "") {
    return ORCH_BUDGET_RECLAIM_SWEEP_LIMIT;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0
    ? parsed
    : ORCH_BUDGET_RECLAIM_SWEEP_LIMIT;
}

/** run 终态、过 grace 的 run-scope allocation（reserved>0）——整笔未用预留。 */
export const SELECT_ORPHAN_RUN_ALLOCATIONS_SQL = `
  SELECT a."id" AS "id", a."reserved"::text AS "reserved"
    FROM "budget_allocation" a
    JOIN "orchestration_run" r ON r."id" = a."scope_id"
   WHERE a."scope" = 'run'
     AND a."reserved" > 0
     AND r."state" IN ('succeeded','failed','cancelled')
     AND COALESCE(r."finished_at", r."created_at") <= $1::timestamptz
   ORDER BY a."id"
   LIMIT $2::int
`;

/**
 * 该 allocation 的全部 node_run 都已是终态（且最近一次终态过 grace）的
 * 剩余预留：即使 run 行没被改成终态（历史缺口），也可以安全整笔回收。
 */
export const SELECT_ORPHAN_NODE_ALLOCATIONS_SQL = `
  SELECT a."id" AS "id", a."reserved"::text AS "reserved"
    FROM "budget_allocation" a
   WHERE a."scope" = 'run'
     AND a."reserved" > 0
     AND NOT EXISTS (
       SELECT 1 FROM "orchestration_node_run" n0
        WHERE n0."budget_allocation_id" = a."id"
          AND n0."state" NOT IN ('succeeded','failed','cancelled','taken_over')
     )
     AND EXISTS (
       SELECT 1 FROM "orchestration_node_run" n1
        WHERE n1."budget_allocation_id" = a."id"
          AND n1."state" IN ('cancelled','failed','taken_over')
          AND COALESCE(n1."finished_at", n1."started_at") <= $1::timestamptz
     )
     AND COALESCE((
       SELECT MAX(COALESCE(n2."finished_at", n2."started_at"))
         FROM "orchestration_node_run" n2
        WHERE n2."budget_allocation_id" = a."id"
     ), a."created_at") <= $1::timestamptz
   ORDER BY a."id"
   LIMIT $2::int
`;

/**
 * 节点级切片（forkBudgetRu）：节点已 cancelled/failed 且过 grace 的残留。
 *
 * 关键：这条语句**原子认领**（UPDATE ... RETURNING）而不只是 SELECT。切片金额
 * 只存在 `input_snapshot.forkBudgetRu` 里，没有独立行可做条件删除；若只 SELECT
 * 再由调用方逐条 `budget.release`，并发两个 sweep（或同一 sweep 的下一拍）会在
 * `allocation.reserved` 仍有在途兄弟节点余额时把同一份切片重复释放，吞掉别人的
 * 预留。认领时写入 `forkBudgetReleased=true`（条件：尚不存在该标记），后续 sweep
 * 的候选条件直接排除；`FOR UPDATE SKIP LOCKED` 保证并发认领互斥、不互相阻塞。
 */
export const SELECT_ORPHAN_NODE_SLICES_SQL = `
  UPDATE "orchestration_node_run" AS n
     SET "input_snapshot" =
           jsonb_set(n."input_snapshot", '{forkBudgetReleased}', 'true'::jsonb, true)
   WHERE n."id" IN (
     SELECT n2."id"
       FROM "orchestration_node_run" n2
       JOIN "budget_allocation" a ON a."id" = n2."budget_allocation_id"
      WHERE n2."state" IN ('cancelled','failed','taken_over')
        AND COALESCE(n2."finished_at", n2."started_at") <= $1::timestamptz
        AND a."scope" = 'run'
        AND a."reserved" > 0
        AND n2."input_snapshot"->>'forkBudgetRu' IS NOT NULL
        AND n2."input_snapshot"->>'forkBudgetReleased' IS NULL
      ORDER BY n2."id"
      LIMIT $2::int
      FOR UPDATE OF n2 SKIP LOCKED
   )
  RETURNING n."id" AS "node_run_id",
            n."budget_allocation_id" AS "allocation_id",
            n."input_snapshot"->>'forkBudgetRu' AS "fork_budget_ru"
`;

/**
 * 补偿候选：节点已终态（含 taken_over）但结算/归还腿失败、预留仍占住的行。
 * 判据是节点快照里的 `budgetCompensation` 标记（QUEUE-03），比「run 终态才兜底」
 * 定向得多：run 还在跑、兄弟节点还在途时也能把这笔没平的预留收回来。
 */
export const SELECT_COMPENSATION_NODE_ALLOCATIONS_SQL = `
  SELECT n."id" AS "node_run_id",
         n."budget_allocation_id" AS "allocation_id",
         a."reserved"::text AS "reserved",
         n."input_snapshot"->'budgetCompensation' AS "compensation"
    FROM "orchestration_node_run" n
    JOIN "budget_allocation" a ON a."id" = n."budget_allocation_id"
   WHERE n."state" IN ('succeeded','failed','cancelled','taken_over')
     AND n."input_snapshot" ? 'budgetCompensation'
     AND a."scope" = 'run'
     AND a."reserved" > 0
     AND COALESCE(n."finished_at", n."started_at") <= $1::timestamptz
   ORDER BY n."id"
   LIMIT $2::int
`;

/** 补偿腿重试后回写节点快照里的标记（更新成功/失败标志与重试次数）。 */
export const WRITE_COMPENSATION_MARKER_SQL = `
  UPDATE "orchestration_node_run"
     SET "input_snapshot" = jsonb_set(
           COALESCE("input_snapshot", '{}'::jsonb),
           '{budgetCompensation}', $2::jsonb, true)
   WHERE "id" = $1::uuid
`;

/** 补偿腿全部回收成功后清除节点快照里的标记。 */
export const CLEAR_COMPENSATION_MARKER_SQL = `
  UPDATE "orchestration_node_run"
     SET "input_snapshot" = "input_snapshot" - 'budgetCompensation'
   WHERE "id" = $1::uuid
`;

/** 节点切片认领后预算释放失败（如并发下 allocation 已归零）时回滚认领标记。 */
export const RELEASE_NODE_SLICE_CLAIM_SQL = `
  UPDATE "orchestration_node_run"
     SET "input_snapshot" = "input_snapshot" - 'forkBudgetReleased'
   WHERE "id" = $1::uuid
     AND "input_snapshot"->>'forkBudgetReleased' = 'true'
`;

/** 仍 active（未过期）且 holder 是「终态 node_run / 终态 run」的租约。 */
export const SELECT_ORPHAN_LEASES_SQL = `
  SELECT l."id" AS "id", l."fencing_token" AS "fencing_token"
    FROM "resource_lease" l
   WHERE l."expires_at" > $2::timestamptz
     AND EXISTS (
       SELECT 1
         FROM "orchestration_node_run" n
         LEFT JOIN "orchestration_run" r ON r."id" = n."run_id"
        WHERE n."id"::text = l."holder_run_id"
          AND (
            (n."state" IN ('cancelled','failed','taken_over')
             AND COALESCE(n."finished_at", n."started_at") <= $1::timestamptz)
            OR (r."state" IN ('succeeded','failed','cancelled')
                AND COALESCE(r."finished_at", r."created_at") <= $1::timestamptz)
          )
     )
   ORDER BY l."id"
   LIMIT $3::int
`;

export interface OrphanAllocationRow {
  id: string;
  reserved: string;
}

export interface OrphanSliceRow {
  node_run_id: string;
  allocation_id: string;
  fork_budget_ru: string | null;
}

export interface OrphanLeaseRow {
  id: string;
  fencing_token: string | number;
}

export interface BudgetReclaimSweepResult {
  scannedAllocations: number;
  scannedLeases: number;
  reclaimedAllocations: string[];
  reclaimedLeases: string[];
  releasedRu: string[];
  /** 补偿腿重试成功的笔数（settle 补结 + release 归还）。 */
  compensationRetried: number;
  /** 补偿记录已清空的节点数（两条腿都平了）。 */
  compensationCleared: number;
  failed: number;
}

/** 补偿候选行：节点终态、快照带 `budgetCompensation`、预留仍占住。 */
export interface CompensationRow {
  node_run_id: string;
  allocation_id: string;
  reserved: string | null;
  compensation: Record<string, unknown> | null;
}
