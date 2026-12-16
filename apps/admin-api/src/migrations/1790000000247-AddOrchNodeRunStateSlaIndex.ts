import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * DATA-02 / S2-4：`orchestration_node_run` 补 `(state, sla_at)` 复合索引。
 *
 * 两条热查询此前都落在全表扫描上：
 *   · SLA 超时扫描（`transport/sla-scan.util.ts` `SELECT_SLA_BREACHED_NODES_SQL`）：
 *     `state = 'running' AND sla_at IS NOT NULL AND sla_at < $1 ORDER BY sla_at, id`；
 *   · 升级待处置视图（`intervention-escalation.util.ts` `SELECT_PENDING_ESCALATIONS_SQL`）：
 *     `state = 'escalated'`（可再按 `run_id` 过滤）`ORDER BY sla_at ASC NULLS LAST, id ASC`，
 *     同谓词还有一条 `count(*)`。
 *
 * 首列 `state` 收窄候选集（两个热谓词各自落在单一状态上），次列 `sla_at` 支撑
 * 范围/排序；既有 `idx_orch_node_run_state (run_id, state)`（迁移 1790000000244）
 * 是按 run 内检索的口径，不替代本表级状态扫描。
 *
 * ## 并发建索引纪律（与 1790000000077 / 1790000000082 同口径）
 *
 *   · `transaction = false`：`CREATE INDEX CONCURRENTLY` 不能在事务块内执行；
 *   · 会话级 `SET statement_timeout = 0` + finally `RESET`：连接池 30s 超时会取消
 *     建索引并留下 `indisvalid=false` 的同名索引，而 `IF NOT EXISTS` 重跑命中它
 *     直接跳过，索引永远建不起来；
 *   · down 同样 `DROP INDEX CONCURRENTLY`：回滚也不在表上持写锁（对称棘轮判据）。
 *
 * 幂等：既有库若已存在同名索引，`IF NOT EXISTS` 是 no-op。
 */
export class AddOrchNodeRunStateSlaIndex1790000000247 implements MigrationInterface {
  name = "AddOrchNodeRunStateSlaIndex1790000000247";

  transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET statement_timeout = 0`);
    try {
      await queryRunner.query(`
        CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_orch_node_run_state_sla"
          ON "orchestration_node_run" ("state", "sla_at")
      `);
    } finally {
      await queryRunner.query(`RESET statement_timeout`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET statement_timeout = 0`);
    try {
      await queryRunner.query(
        `DROP INDEX CONCURRENTLY IF EXISTS "idx_orch_node_run_state_sla"`,
      );
    } finally {
      await queryRunner.query(`RESET statement_timeout`);
    }
  }
}
