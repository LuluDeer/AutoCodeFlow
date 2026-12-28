import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 16 W16-6：执行器出网策略与代理 / CA（迁移时间戳 329）。
 *
 * 单表 `executor_network_policies` 承载「全局默认 + 按执行器覆写」两层策略：
 *  - `scope='global'` 全表至多一行（部分唯一索引 `uq_executor_network_policies_global`）；
 *  - `scope='executor'` 同一 `executorId` 至多一行（部分唯一索引
 *    `uq_executor_network_policies_executor`），`executorId` 为控制面执行器地址。
 *
 * 合并口径（见 `executor-network-policy.util.ts` 的 `resolveEffectivePolicy`）：
 *  - executor 层字段优先于 global 层；
 *  - `proxyUrl` / `noProxy` / `caCert` 为 NULL 表示**显式清空**，不回退继承 global
 *    的敏感代理或证书；字段未设置（DTO 未传）才继承 global。
 *  - `caCert` 仅存密文 PEM 文本，任何读面视图都脱敏为占位符，不回显完整证书。
 *
 * 索引与实体 `@Index` 声明逐字一致（名称 / 表 / 列序 / 唯一性），由
 * `scripts/check-index-drift.mjs` 静态比对；部分索引 WHERE 谓词不参与该比对。
 *
 * 幂等：up / down 全部 `IF [NOT] EXISTS`，可重复执行。
 */
export class CreateExecutorNetworkPolicies1790000000329 implements MigrationInterface {
  name = "CreateExecutorNetworkPolicies1790000000329";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "executor_network_policies" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "scope" varchar(16) NOT NULL DEFAULT 'global',
        "executorId" varchar(128) NULL,
        "proxyUrl" text NULL,
        "noProxy" text NULL,
        "caCert" text NULL,
        "allowHosts" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "denyPrivateNetwork" boolean NOT NULL DEFAULT true,
        "enabled" boolean NOT NULL DEFAULT true,
        "updatedBy" varchar(64) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_executor_network_policies_scope"
          CHECK ("scope" IN ('global', 'executor'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_executor_network_policies_global"
        ON "executor_network_policies" ("scope")
        WHERE "scope" = 'global'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_executor_network_policies_executor"
        ON "executor_network_policies" ("scope", "executorId")
        WHERE "scope" = 'executor'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_executor_network_policies_executor"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_executor_network_policies_global"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "executor_network_policies"`);
  }
}
