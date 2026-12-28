import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 跨环境配置晋升归档表 `config_promotion_bundles`（Dev → Staging → Prod）。
 *
 * 一行 = 一份可审计、可验签、可回滚的跨环境配置晋升包：
 *  - `source_env` / `target_env`：`dev | staging | prod`（varchar + CHECK，且禁止同环境自晋升）；
 *  - `status`：`draft | pending_approval | approved | applied | rolled_back | rejected`；
 *  - `content_hash`：脱敏规范化 `bundle_json` 的 64 位小写 SHA-256 指纹，导出/导入/审批/应用前恒验签；
 *  - `require_dual_control`：是否强制双人复核（分离职责，禁止创建者自批；目标为 `prod` 时默认开启）；
 *  - `bundle_json`：脱敏后的可移植资产清单（严禁含明文凭据或密文列，仅保留 `credential_ref` 名称）；
 *  - `preflight_json`：最近一次干跑差异、缺失依赖告警与风险评级结果；
 *  - `rollback_snapshot_json`：应用前在目标环境捕获的完整前置快照，用于干净回滚；
 *  - `apply_result_json` / `rollback_result_json`：应用与回滚执行明细。
 *
 * 幂等：up / down 全部 `IF [NOT] EXISTS`，down 逆序先拆索引再拆表。
 */
export class AddConfigPromotions1790000000415 implements MigrationInterface {
  name = "AddConfigPromotions1790000000415";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "config_promotion_bundles" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "title" varchar(160) NOT NULL,
        "source_env" varchar(16) NOT NULL,
        "target_env" varchar(16) NOT NULL,
        "status" varchar(24) NOT NULL DEFAULT 'draft',
        "schema_version" varchar(16) NOT NULL DEFAULT '1.0',
        "content_hash" varchar(64) NOT NULL,
        "size_bytes" integer NOT NULL DEFAULT 0,
        "item_count" integer NOT NULL DEFAULT 0,
        "change_notes" text NULL,
        "require_dual_control" boolean NOT NULL DEFAULT false,
        "bundle_json" jsonb NOT NULL,
        "preflight_json" jsonb NULL,
        "rollback_snapshot_json" jsonb NULL,
        "apply_result_json" jsonb NULL,
        "rollback_result_json" jsonb NULL,
        "created_by" varchar(64) NOT NULL,
        "created_by_username" varchar(128) NULL,
        "approved_by" varchar(64) NULL,
        "approved_by_username" varchar(128) NULL,
        "approved_at" timestamptz NULL,
        "approval_comment" text NULL,
        "rejected_by" varchar(64) NULL,
        "rejected_by_username" varchar(128) NULL,
        "rejected_at" timestamptz NULL,
        "rejection_reason" text NULL,
        "applied_by" varchar(64) NULL,
        "applied_by_username" varchar(128) NULL,
        "applied_at" timestamptz NULL,
        "rolled_back_by" varchar(64) NULL,
        "rolled_back_by_username" varchar(128) NULL,
        "rolled_back_at" timestamptz NULL,
        "rollback_reason" text NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_config_promo_source_env" CHECK (
          "source_env" IN ('dev', 'staging', 'prod')
        ),
        CONSTRAINT "chk_config_promo_target_env" CHECK (
          "target_env" IN ('dev', 'staging', 'prod')
        ),
        CONSTRAINT "chk_config_promo_distinct_env" CHECK (
          "source_env" <> "target_env"
        ),
        CONSTRAINT "chk_config_promo_status" CHECK (
          "status" IN (
            'draft',
            'pending_approval',
            'approved',
            'applied',
            'rolled_back',
            'rejected'
          )
        ),
        CONSTRAINT "chk_config_promo_size_bytes" CHECK (
          "size_bytes" >= 0
        ),
        CONSTRAINT "chk_config_promo_item_count" CHECK (
          "item_count" >= 0
        ),
        CONSTRAINT "chk_config_promo_bundle_json_obj" CHECK (
          jsonb_typeof("bundle_json") = 'object'
        )
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_config_promo_env_status_created"
        ON "config_promotion_bundles" (
          "source_env",
          "target_env",
          "status",
          "created_at" DESC
        )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_config_promo_status_created"
        ON "config_promotion_bundles" ("status", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_config_promo_content_hash"
        ON "config_promotion_bundles" ("content_hash")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_config_promo_content_hash"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_config_promo_status_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_config_promo_env_status_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "config_promotion_bundles"`);
  }
}
