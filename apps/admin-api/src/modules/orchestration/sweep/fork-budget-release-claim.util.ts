/**
 * fork 切片预算释放的「同源认领」（claim-at-source）。
 *
 * 背景：`EmployeeBudgetService.release` 是无幂等键的条件减法；sweep 的
 * `SELECT_ORPHAN_NODE_SLICES_SQL` 早已用 `input_snapshot.forkBudgetReleased`
 * 作为唯一去重键。上游成功释放若不写这个标记，grace 后 sweep 会对同一笔
 * forkBudgetRu 再 release 一次，扣掉别的 holder 的 reserved。
 *
 * 本 helper 把「认领」与「退钱」放进**同一个事务**：认领是一条
 * `WHERE marker IS NULL RETURNING` 的原子 UPDATE（与 sweep 写完全同一个 JSON
 * 路径）；0 行 ⇒ 整条腿 no-op；退钱抛错 ⇒ 事务回滚，marker 绝不单独留存。
 *
 * 只用于 forkBudgetRu **切片腿**。退剩余预留 / settle 后的余量归还不是切片
 * 语义，必须保持原样，不能写这个 marker，否则会抑制合法 sweep。
 */
import type { EntityManager } from "typeorm";

import type { OrchBudgetPort } from "../dispatch/employee-lease-budget.port";
import { rowsOf } from "../join/orchestration-shared.util";

/** 与 sweep 的 SELECT_ORPHAN_NODE_SLICES_SQL 共用同一路径、同一「IS NULL」谓词。 */
export const CLAIM_FORK_BUDGET_RELEASE_SQL = `
  UPDATE "orchestration_node_run"
     SET "input_snapshot" = jsonb_set(
           COALESCE("input_snapshot", '{}'::jsonb),
           '{forkBudgetReleased}', 'true'::jsonb, true)
   WHERE "id" = $1::uuid
     AND "input_snapshot"->>'forkBudgetReleased' IS NULL
  RETURNING "id"
`;

export interface ForkBudgetReleaseDeps {
  /**
   * 事务宿主：只取 DataSource / EntityManager 共有的单参 transaction 形态，
   * 不绑定 DataSource 的隔离级别重载（调用方的最小接口也能满足）。
   */
  dataSource: {
    transaction<T>(run: (manager: EntityManager) => Promise<T>): Promise<T>;
  };
  /** 预算端口；release 必须接受可选的 manager 才能同事务退钱。 */
  budget: Pick<OrchBudgetPort, "release">;
}

export interface ForkBudgetReleaseArgs {
  nodeRunId: string;
  allocationId: string;
  forkBudgetRu: string;
}

export interface ForkBudgetReleaseOutcome {
  claimed: boolean;
  released: boolean;
}

export async function claimForkBudgetRelease(
  deps: ForkBudgetReleaseDeps,
  args: ForkBudgetReleaseArgs,
): Promise<ForkBudgetReleaseOutcome> {
  return deps.dataSource.transaction(async (manager: EntityManager) => {
    const claimedRows = rowsOf<{ id: string }>(
      await manager.query(CLAIM_FORK_BUDGET_RELEASE_SQL, [args.nodeRunId]),
    );
    if (claimedRows.length === 0) {
      return { claimed: false, released: false };
    }
    // 与认领共用 manager：release 失败时 marker 与钱一起回滚。
    await deps.budget.release(args.allocationId, args.forkBudgetRu, manager);
    return { claimed: true, released: true };
  });
}
