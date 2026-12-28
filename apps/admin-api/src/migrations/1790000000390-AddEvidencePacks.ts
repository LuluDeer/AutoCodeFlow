import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W44-14（r78 K5）：企业合规与离职交接证据包归档表 `evidence_packs`（迁移 390）。
 *
 * 一行 = 一份按「员工 / 项目 / 用户 × 时间周期」打包封存的自包含脱敏证据包：
 *  - `scope_type`：`employee | project | user`（varchar + CHECK，不用 PG enum）；
 *  - `scope_id`：varchar(128) —— 兼容 `employee.id` / `projects.id`（uuid）与
 *    `users.id`（integer 主键，如 `"42"`）及历史主体标识，与 `legal_holds.subjectId` 同口径；
 *  - `status`：`ready | sealed | expired`（封存后不可修改、不可删除直至超过 `retention_until`）；
 *  - `sha256`：规范化 `bundle_json` 的 64 位小写 SHA-256 指纹，供事后防篡改验签；
 *  - `size_bytes`：规范化 `bundle_json` UTF-8 字节数；
 *  - `summary_counts`：`{ sessions, deliverables, approvals, auditEvents }`；
 *  - `bundle_json`：脱敏后的自包含结构化证据包；
 *  - `markdown_summary`：人可读执行摘要；
 *  - `created_by` / `sealed_by`：varchar(64) —— 兼容整数 `users.id` 与 UUID 主体标识。
 *
 * 幂等：up / down 全部 `IF [NOT] EXISTS`，down 逆序先拆索引再拆表。
 */
export class AddEvidencePacks1790000000390 implements MigrationInterface {
  name = "AddEvidencePacks1790000000390";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "evidence_packs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "title" varchar(160) NOT NULL,
        "scope_type" varchar(16) NOT NULL,
        "scope_id" varchar(128) NOT NULL,
        "period_start" timestamptz NOT NULL,
        "period_end" timestamptz NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'ready',
        "sha256" varchar(64) NOT NULL,
        "size_bytes" integer NOT NULL DEFAULT 0,
        "summary_counts" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "bundle_json" jsonb NOT NULL,
        "markdown_summary" text NOT NULL,
        "retention_until" timestamptz NULL,
        "sealed_at" timestamptz NULL,
        "sealed_by" varchar(64) NULL,
        "created_by" varchar(64) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_evidence_packs_scope_type" CHECK (
          "scope_type" IN ('employee', 'project', 'user')
        ),
        CONSTRAINT "chk_evidence_packs_status" CHECK (
          "status" IN ('ready', 'sealed', 'expired')
        ),
        CONSTRAINT "chk_evidence_packs_period" CHECK (
          "period_end" >= "period_start"
        ),
        CONSTRAINT "chk_evidence_packs_size_bytes" CHECK (
          "size_bytes" >= 0
        )
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_evidence_packs_scope"
        ON "evidence_packs" ("scope_type", "scope_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_evidence_packs_status_created"
        ON "evidence_packs" ("status", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_evidence_packs_retention_until"
        ON "evidence_packs" ("retention_until")
        WHERE "retention_until" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_evidence_packs_retention_until"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_evidence_packs_status_created"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_evidence_packs_scope"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "evidence_packs"`);
  }
}
