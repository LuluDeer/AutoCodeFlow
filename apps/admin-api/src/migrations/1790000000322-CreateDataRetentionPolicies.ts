import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W16-1：可配置数据保留策略表 `retention_policies`（迁移时间戳 322）。
 *
 * 一行 = 一个受管数据类的保留期规则：
 *  - `dataClass` 唯一（受管集合见 data-retention 模块的 RETENTION_DATA_CLASSES）；
 *  - `retentionDays > 0`：超过该天数的行才进入清理候选；
 *  - `maxBytes` / `truncateColumns` 为后续容量治理预留的声明字段，sweep 当前
 *    只依据 `retentionDays` 与 `enabled` 执行分批删除，不做截断；
 *  - `enabled=false` 时该数据类完全不进入 sweep。
 *
 * 列口径：camelCase 直落 PG（属性名 = 物理列名）。
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行。
 */
export class CreateDataRetentionPolicies1790000000322 implements MigrationInterface {
  name = "CreateDataRetentionPolicies1790000000322";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "retention_policies" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "dataClass" varchar(64) NOT NULL,
        "retentionDays" int NOT NULL,
        "maxBytes" bigint NULL,
        "truncateColumns" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "enabled" boolean NOT NULL DEFAULT true,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_retention_policies_dataClass" UNIQUE ("dataClass"),
        CONSTRAINT "chk_retention_policies_retentionDays_nonpositive"
          CHECK ("retentionDays" > 0)
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "retention_policies"`);
  }
}
