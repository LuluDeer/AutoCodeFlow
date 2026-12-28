import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W15-3：合规巡检风险接受 / 豁免表 `compliance_check_waivers`。
 *
 * 一行 = 针对某条「不通过」巡检结果发起的风险接受单：
 *  - `status` 只允许 pending | approved | rejected | cancelled | expired；
 *  - 同一 result 同时只允许一个 pending 与一个 approved（两条部分唯一索引）；
 *  - `approved AND expiresAt <= now()` 的行在写前 / 读前由服务层条件 UPDATE
 *    收敛为 expired，从而释放 approved 部分唯一索引槽位；
 *  - `requestedByUserId` / `decidedByUserId` 存 varchar(64)（与 users.id 同值，
 *    兼容未来外部目录主体），username 为展示快照，用户改名 / 删除不影响历史。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 * 幂等：up/down 全部 `IF [NOT] EXISTS`；down 逆序先拆索引再拆表。
 */
export class CreateComplianceWaivers1790000000321 implements MigrationInterface {
  name = "CreateComplianceWaivers1790000000321";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "compliance_check_waivers" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "resultId" uuid NOT NULL,
        "runId" uuid NOT NULL,
        "templateId" uuid NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "reason" text NOT NULL,
        "requestedByUserId" varchar(64) NOT NULL,
        "requestedByUsername" varchar(64) NULL,
        "decidedByUserId" varchar(64) NULL,
        "decidedByUsername" varchar(64) NULL,
        "decidedAt" timestamptz NULL,
        "decisionNote" text NULL,
        "expiresAt" timestamptz NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_compliance_check_waivers_status"
          CHECK ("status" IN ('pending', 'approved', 'rejected', 'cancelled', 'expired')),
        CONSTRAINT "chk_compliance_check_waivers_reason_nonempty"
          CHECK (btrim("reason") <> '')
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_compliance_check_waivers_pending_result"
        ON "compliance_check_waivers" ("resultId") WHERE "status" = 'pending'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_compliance_check_waivers_approved_result"
        ON "compliance_check_waivers" ("resultId") WHERE "status" = 'approved'
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_compliance_check_waivers_run"
        ON "compliance_check_waivers" ("runId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_compliance_check_waivers_status"
        ON "compliance_check_waivers" ("status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_compliance_check_waivers_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_compliance_check_waivers_run"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_compliance_check_waivers_approved_result"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_compliance_check_waivers_pending_result"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "compliance_check_waivers"`);
  }
}
