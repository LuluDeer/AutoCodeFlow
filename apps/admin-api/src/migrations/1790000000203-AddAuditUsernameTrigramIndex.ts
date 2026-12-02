import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 审计 `optimization-2026-12-01/api-perf.md`（R6 的 DB 侧）：给
 * `audit_logs.username` 补 trigram GIN 索引。
 *
 * ## 缺陷
 * `AuditService.applyAuditFilters` 对 username 下发
 *
 *     WHERE "username" ILIKE '%kw%'
 *
 * （`%`/`_` 已按 API-09 转义成字面量，不改变前导通配的形状）。`%…%` 的左边界
 * 不可知 ⇒ btree 无法当范围扫描；此前 `username` 上既无 btree 也无 trigram
 * ⇒ 每个带 username 的审计页查询都是全表 Seq Scan。`audit_logs` 是 append-only
 * 高频写入表（只增不减，只有 retention 清理才删），成本随历史线性增长。
 *
 * ## 为什么是 pg_trgm GIN、为什么 ≥3 字符才有效
 * `pg_trgm` 把字符串切成 3 字符片段，`gin_trgm_ops` 支持 `ILIKE`/`LIKE` 的
 * 子串匹配。模式串能抽出完整 trigram 时，GIN 先定位候选行再回表复核
 * ⇒ Bitmap Index Scan。少于 3 个字符（如 `%ab%`）抽不出完整 trigram，只能
 * 全表过滤（Seq Scan）——**这是预期行为，不是索引失效**：本索引只承诺
 * ≥3 字符的模糊串，短词查询仍走全表。
 *
 * ## 写放大（显式取舍）
 * `audit_logs` 每个管理动作写一行，GIN 索引会放大 INSERT 的写成本（trigram
 * 提取 + 索引页维护）。这里仍然建：username 子串检索是审计页的既有用户
 * 功能，单列 GIN 是服务它的最小形态；`task_executions.taskName` 那种更热的
 * 大表侧 GIN 仍不在本切片（同一论证见 1790000000201）。
 *
 * ## 并发、幂等与超时（与 1790000000201 / 1790000000082 同纪律）
 * - `CREATE INDEX CONCURRENTLY` 不在表上持 SHARE 锁、不阻塞审计写入；PG 硬
 *   约束「CONCURRENTLY 不能在事务块内执行」⇒ 类级 `transaction = false`
 *   （TypeORM 的 MigrationExecutor 读实例属性，false 时不包外层事务）。
 * - 连接池 `statement_timeout=30s` 对 CONCURRENTLY 这条**单语句**同样生效：
 *   超时取消会留下 `indisvalid=false` 的同名索引，重跑时 `IF NOT EXISTS`
 *   命中它直接跳过 ⇒ 索引永远建不起来。故会话级 `SET statement_timeout = 0`
 *   + `finally RESET`（连接归还池，必须复位）。
 * - `CREATE EXTENSION IF NOT EXISTS pg_trgm` 幂等；PG ≥ 13 起属 trusted
 *   extension，库属主即可创建，老集群仍需超级用户（见运维注记）。
 *
 * ## down
 * `DROP INDEX CONCURRENTLY IF EXISTS`：up 用 CONCURRENTLY 建，down 必须同样
 * CONCURRENTLY 拆（普通 DROP 取 ACCESS EXCLUSIVE 锁，会把整表写流量挡在
 * 回滚窗口后）。**不 DROP EXTENSION pg_trgm**：`idx_tasks_name_trgm` 等其它
 * 对象依赖它，回滚一条索引迁移拆扩展属于跨对象伤害；扩展幂等可重入。
 */
export class AddAuditUsernameTrigramIndex1790000000203 implements MigrationInterface {
  name = "AddAuditUsernameTrigramIndex1790000000203";

  /** CONCURRENTLY 不能在事务内执行——本迁移不走外层事务（见类注释） */
  transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET statement_timeout = 0`);
    try {
      // 扩展创建也是单条语句、同样吃 statement_timeout，留在同一个 SET 块内。
      await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
      await queryRunner.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_audit_logs_username_trgm"
      ON "audit_logs" USING gin ("username" gin_trgm_ops)
    `);
    } finally {
      await queryRunner.query(`RESET statement_timeout`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET statement_timeout = 0`);
    try {
      await queryRunner.query(`
      DROP INDEX CONCURRENTLY IF EXISTS "idx_audit_logs_username_trgm"
    `);
      // 刻意不 DROP EXTENSION pg_trgm（见类注释）。
    } finally {
      await queryRunner.query(`RESET statement_timeout`);
    }
  }
}
