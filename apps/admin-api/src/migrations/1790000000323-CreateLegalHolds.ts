import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W16-1：法律保留（诉讼/审计保全）表 `legal_holds`（迁移时间戳 323）。
 *
 * 一行 = 一条对某主体的保全要求：
 *  - `subjectType` ∈ data_class | user | task | employee；
 *  - `status` ∈ active | released，只有 `active` 会阻断 sweep；
 *  - `createdByUserId` 存 varchar(64)（与 users.id 同值，兼容外部目录主体）；
 *  - `releasedAt` 在 release 时写入，历史行不删除以便留痕。
 *
 * 索引 `(status, subjectType, subjectId)` 与实体 `@Index` 名称、表、列序逐字一致
 * （由 `scripts/check-index-drift.mjs` 静态比对）。
 * 幂等：up/down 全部 `IF [NOT] EXISTS`。
 */
export class CreateLegalHolds1790000000323 implements MigrationInterface {
  name = "CreateLegalHolds1790000000323";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "legal_holds" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "subjectType" varchar(32) NOT NULL,
        "subjectId" varchar(128) NOT NULL,
        "reason" text NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'active',
        "createdByUserId" varchar(64) NOT NULL,
        "releasedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_legal_holds_subject_type"
          CHECK ("subjectType" IN ('data_class', 'user', 'task', 'employee')),
        CONSTRAINT "chk_legal_holds_status"
          CHECK ("status" IN ('active', 'released')),
        CONSTRAINT "chk_legal_holds_reason_nonempty"
          CHECK (btrim("reason") <> '')
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_legal_holds_status_subject"
        ON "legal_holds" ("status", "subjectType", "subjectId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_legal_holds_status_subject"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "legal_holds"`);
  }
}
