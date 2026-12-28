import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 16 (W16-4) 审批双人复核 / 会签（迁移时间戳 327）。
 *
 * 两张落点：
 *  - `agent_approval_decisions`：逐人决策轨迹，`UNIQUE ("approvalKey", "userId")`
 *    保证同一审批人只能投一票，同时支撑幂等 `ON CONFLICT DO NOTHING`；
 *  - `agent_approvals` 追加 `requiredApprovers`（1..5，默认 1 = 既有单人审批行为
 *    逐字节不变）与 `cosignStatus`（none → pending_second → complete）。
 *
 * 索引与实体 `@Index` 声明逐字一致（名称 / 表 / 列序 / 唯一性），由
 * `scripts/check-index-drift.mjs` 静态比对。
 *
 * 幂等：建表 / 建索引 / 加列全部 `IF [NOT] EXISTS`；PG 无 `ADD CONSTRAINT IF NOT
 * EXISTS`，故 CHECK 约束用 `pg_constraint` 存在性探测包裹。down 逆序先拆索引与
 * 约束、再拆列与表。
 */
export class CreateApprovalCosignDecisions1790000000327 implements MigrationInterface {
  name = "CreateApprovalCosignDecisions1790000000327";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_approval_decisions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "approvalKey" varchar(128) NOT NULL,
        "userId" int NOT NULL,
        "username" varchar(64) NOT NULL,
        "decision" varchar(16) NOT NULL,
        "note" varchar(1000) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_agent_approval_decisions_key_user"
          UNIQUE ("approvalKey", "userId"),
        CONSTRAINT "chk_agent_approval_decisions_decision"
          CHECK ("decision" IN ('approve', 'reject'))
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_approval_decisions_approvalKey"
        ON "agent_approval_decisions" ("approvalKey")
    `);

    await queryRunner.query(`
      ALTER TABLE "agent_approvals"
        ADD COLUMN IF NOT EXISTS "requiredApprovers" int NOT NULL DEFAULT 1,
        ADD COLUMN IF NOT EXISTS "cosignStatus" varchar(16) NOT NULL DEFAULT 'none'
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_agent_approvals_required_approvers'
        ) THEN
          ALTER TABLE "agent_approvals"
            ADD CONSTRAINT "chk_agent_approvals_required_approvers"
            CHECK ("requiredApprovers" BETWEEN 1 AND 5);
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_agent_approvals_cosign_status'
        ) THEN
          ALTER TABLE "agent_approvals"
            ADD CONSTRAINT "chk_agent_approvals_cosign_status"
            CHECK ("cosignStatus" IN ('none', 'pending_second', 'complete'));
        END IF;
      END $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "agent_approvals" DROP CONSTRAINT IF EXISTS "chk_agent_approvals_cosign_status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_approvals" DROP CONSTRAINT IF EXISTS "chk_agent_approvals_required_approvers"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_approvals" DROP COLUMN IF EXISTS "cosignStatus"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_approvals" DROP COLUMN IF EXISTS "requiredApprovers"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_approval_decisions_approvalKey"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_approval_decisions"`);
  }
}
