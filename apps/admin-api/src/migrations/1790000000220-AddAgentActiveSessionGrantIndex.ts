import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R312 · 全局授权盘点读面（`GET /agent/grants`，R309/R311）部分索引。
 *
 * 背景：该读面的谓词收口在三类 active 行上——`scope = 'session' AND
 * status = 'granted' AND "revokedAt" IS NULL`，并在此基础上叠 `expiresAt > now()`
 * 范围扫描，排序固定 `expiresAt ASC, approvalKey ASC`，分页 LIMIT 20/50/100。
 * 现状只有实体上声明的 `(status, createdAt)` 通用索引：`createdAt` 列对这条
 * 排序与范围扫描都用不上，盘点列表靠 heap 过滤 + 额外排序。
 *
 * 方案：部分 btree 索引 `(expiresAt, approvalKey)`，谓词与读面 active 收口逐字
 * 对齐。前两列同时服务两件事：
 *  1. `expiresAt` 左前缀承接 `expiresAt > now()` 的范围扫描；
 *  2. `(expiresAt, approvalKey)` 覆盖 `ORDER BY expiresAt ASC, approvalKey ASC`，
 *     按索引顺序取前 N 行可避免显式 sort（小表统计偏置时仍可能选 Seq Scan，
 *     属正常；索引可用性由真 PG EXPLAIN 证据钉住，见 e2e spec）。
 *
 * 为什么不放 `policyFingerprint`：策略态 current/stale/unknown 只在 heap 阶段
 * 按行派生（指纹相等 / IS DISTINCT FROM / 快照缺席），索引列加指纹**不改变
 * 选择率**（active 子集内指纹几乎都不同），只会放大索引体量与每次授权写放大，
 * 故不入索引。
 *
 * 为什么不建 `(toolName, expiresAt)`：发起人/工具名过滤是次级低频筛选，工具名
 * 等值选择性有限；先只付一份读面主路径写放大，第二份复合索引留待实测工具名过滤
 * 成为瓶颈再补。
 *
 * 写入纪律照抄迁移 219：`transaction = false`（CONCURRENTLY 不能在迁移事务内
 * 跑）；`SET statement_timeout = 0` 防止长索引构建被默认语句超时打断，
 * `try/finally` 里 `RESET statement_timeout`；up/down 对称 `CONCURRENTLY`；
 * `IF [NOT] EXISTS` 幂等；不触碰任何数据行。
 */
export class AddAgentActiveSessionGrantIndex1790000000220 implements MigrationInterface {
  public readonly name = "AddAgentActiveSessionGrantIndex1790000000220";

  public transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET statement_timeout = 0`);
    try {
      await queryRunner.query(
        `CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_agent_approvals_active_session_grants"
         ON "agent_approvals" ("expiresAt", "approvalKey")
         WHERE "scope" = 'session' AND "status" = 'granted' AND "revokedAt" IS NULL`,
      );
    } finally {
      await queryRunner.query(`RESET statement_timeout`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 与 up 对称：`DROP INDEX CONCURRENTLY` 在大会话级表上同样可能超过连接池的
    // 30s statement_timeout（并发拆索引并非瞬时；被取消会留下 indisvalid=false
    // 的残骸），故 down 也做会话级豁免并在 finally 复位——口径同 up 与迁移 219。
    await queryRunner.query(`SET statement_timeout = 0`);
    try {
      await queryRunner.query(
        `DROP INDEX CONCURRENTLY IF EXISTS "idx_agent_approvals_active_session_grants"`,
      );
    } finally {
      await queryRunner.query(`RESET statement_timeout`);
    }
  }
}
