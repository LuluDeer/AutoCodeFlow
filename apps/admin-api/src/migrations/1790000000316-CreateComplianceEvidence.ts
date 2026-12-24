import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W9-8：合规巡检策略指纹与证据链表 `compliance_check_evidence`。
 *
 * 一行 = 某次巡检运行上的一条只追加证据：
 *  - `policy_snapshot`：发起 / 补录时按模板 items + severity 计算的策略指纹；
 *  - `drift_detected`：同 run 出现与既有 snapshot 不同的指纹时追加的漂移信号；
 *  - `result_note`：巡检结论备注与可选证据引用。
 *
 * `templateVersionHash` 是 canonical JSON（键排序 + 无空格）的 sha256，
 * 用于跨运行比对巡检依据的模板版本是否一致。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 * 幂等：up/down 全部 `IF [NOT] EXISTS`；down 逆序先拆索引再拆表。
 */
export class CreateComplianceEvidence1790000000316 implements MigrationInterface {
  name = "CreateComplianceEvidence1790000000316";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "compliance_check_evidence" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "runId" uuid NOT NULL,
        "templateId" uuid NOT NULL,
        "templateVersionHash" varchar(64) NOT NULL,
        "evidenceType" varchar(32) NOT NULL,
        "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "actorUserId" varchar(64) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_compliance_check_evidence_type"
          CHECK ("evidenceType" IN ('policy_snapshot', 'result_note', 'drift_detected'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_compliance_check_evidence_run_created"
        ON "compliance_check_evidence" ("runId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_compliance_check_evidence_hash_created"
        ON "compliance_check_evidence" ("templateVersionHash", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_compliance_check_evidence_hash_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_compliance_check_evidence_run_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "compliance_check_evidence"`);
  }
}
