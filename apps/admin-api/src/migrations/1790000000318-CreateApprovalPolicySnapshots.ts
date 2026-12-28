import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 11 (R48)：审批策略指纹与漂移复查证据链 `approval_policy_snapshots`。
 *
 * 一行 = 某张审批单上的一条只追加证据：
 *  - `policy_snapshot`：按审批单上的 `policyFingerprint + scope + toolName +
 *    argsDigest` 计算的 canonical sha256（不含 args 原文）；
 *  - `drift_detected`：同 approvalKey 出现与既有 snapshot 不同的指纹时追加的
 *    漂移信号（`policyJson` 只记前/后 hash，不含策略正文）。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 * 幂等：up/down 全部 `IF [NOT] EXISTS`；down 逆序先拆索引再拆表。
 */
export class CreateApprovalPolicySnapshots1790000000318 implements MigrationInterface {
  name = "CreateApprovalPolicySnapshots1790000000318";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "approval_policy_snapshots" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "approvalKey" varchar(128) NOT NULL,
        "sessionId" uuid NULL,
        "policyFingerprint" varchar(64) NOT NULL,
        "snapshotKind" varchar(24) NOT NULL,
        "policyJson" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "actorUserId" varchar(64) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_approval_policy_snapshots_kind"
          CHECK ("snapshotKind" IN ('policy_snapshot', 'drift_detected'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_approval_policy_snapshots_key_created"
        ON "approval_policy_snapshots" ("approvalKey", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_approval_policy_snapshots_hash_created"
        ON "approval_policy_snapshots" ("policyFingerprint", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_approval_policy_snapshots_hash_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_approval_policy_snapshots_key_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "approval_policy_snapshots"`);
  }
}
