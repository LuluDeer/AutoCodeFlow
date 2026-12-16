import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * P2-B · 资源租约 + fencing（`docs/plan/employee-business-object-lease-p2-tasks.md`
 * §4，迁移时间戳 234 已在 PLAN-CLAIMS 预留）。
 *
 * ## 为什么 fencing 计数要单独一张 `resource_lease_counter`
 *
 * `fencing_token` 必须在**同一 resource_key 的整个生命周期内单调**，包括租约行
 * 被 release / 过期清理**删除之后**。若 token 取 `MAX(resource_lease.fencing_token)+1`：
 *   · release 删掉最后一行后，下一次 acquire 会从 1 重新开始，旧持有者手里的
 *     过期 token 会重新「有效」——fencing 的核心保证当场失效；
 *   · 即使不删行，`SELECT MAX(...) FOR UPDATE` 也是全 key 扫描 + 读改写，
 *     并发下仍要额外锁。
 *
 * 独立计数表把「历史最大 token」从可删除的业务行里拆出来：
 *   · 每个 resource_key 一行，`INSERT ... ON CONFLICT DO UPDATE SET
 *     last_token = last_token + 1 RETURNING last_token` 是**单语句原子自增**，
 *     不需要读改写；
 *   · 计数行不随租约删除而删除，因此 token 跨删除单调；
 *   · acquire 已在事务内持有 `pg_advisory_xact_lock(hashtext(resource_key))`，
 *     计数自增与租约行写入同属一个临界区。
 *
 * 计数表只由 `EmployeeLeaseService` 通过原始 SQL 维护，没有 TypeORM 实体
 * （实体只映射 `resource_lease`，索引只在迁移 DDL 声明）。
 *
 * ## 契约
 *
 * - 一个 `resource_key` 同时最多一行租约（`uq_resource_lease_key`）；
 * - `mode` 仅落库供 P3 扩展（P2 的 shared 也按独占行处理）；
 * - `expires_at > created_at` 由 CHECK 兜底（TTL 恒为正整数）；
 * - `fencing_token > 0` 由 CHECK 兜底（0 永远不是合法 token）。
 *
 * up/down 均可重复执行：up 全 `IF NOT EXISTS`，down 逆序拆索引/拆表并
 * `IF EXISTS`。
 */
export class CreateResourceLease1790000000234 implements MigrationInterface {
  name = "CreateResourceLease1790000000234";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "resource_lease" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "resource_key" varchar(255) NOT NULL,
        "holder_run_id" varchar(128) NOT NULL,
        "mode" varchar(16) NOT NULL DEFAULT 'exclusive',
        "fencing_token" bigint NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_resource_lease_mode" CHECK (mode IN ('shared','exclusive')),
        CONSTRAINT "chk_resource_lease_ttl" CHECK (expires_at > created_at),
        CONSTRAINT "chk_resource_lease_fencing_token" CHECK (fencing_token > 0)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_resource_lease_key"
        ON "resource_lease" ("resource_key")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_resource_lease_expiry"
        ON "resource_lease" ("expires_at")
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "resource_lease_counter" (
        "resource_key" varchar(255) PRIMARY KEY,
        "last_token" bigint NOT NULL,
        CONSTRAINT "chk_resource_lease_counter_token" CHECK (last_token >= 1)
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_resource_lease_expiry"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_resource_lease_key"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "resource_lease"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "resource_lease_counter"`);
  }
}
