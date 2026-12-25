import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 16 (R10) W16-3：SCIM 2.0 目录同步（迁移时间戳 325）。
 *
 * 两张表：
 *  - `scim_tokens`：Bearer 令牌仅保存 SHA-256 摘要（64 位十六进制）与前 12 位
 *    前缀用于界面辨认；明文只在创建响应中返回一次。吊销采用 `enabled=false`
 *    软禁用，保留历史审计关联。
 *  - `scim_groups`：外部目录组，members 以 SCIM member 数组存 jsonb。
 *
 * 唯一索引与实体 `@Index` 声明逐字一致（名称 / 表 / 列序 / 唯一性），由
 * `scripts/check-index-drift.mjs` 静态比对。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行。
 */
export class CreateScimTokens1790000000325 implements MigrationInterface {
  name = "CreateScimTokens1790000000325";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "scim_tokens" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(120) NOT NULL,
        "tokenHash" varchar(64) NOT NULL,
        "prefix" varchar(16) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "lastUsedAt" timestamptz NULL,
        "createdByUserId" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "scim_groups" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "externalId" varchar(128) NOT NULL,
        "displayName" varchar(160) NOT NULL,
        "members" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_scim_tokens_tokenHash"
        ON "scim_tokens" ("tokenHash")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_scim_groups_externalId"
        ON "scim_groups" ("externalId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_scim_groups_externalId"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_scim_tokens_tokenHash"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "scim_groups"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "scim_tokens"`);
  }
}
