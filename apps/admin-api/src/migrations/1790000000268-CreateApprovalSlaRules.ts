import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R40-W2：统一审批中心两张表（`approval_sla_rules` + `approval_escalation_events`）。
 *
 * ## 为什么分两张表
 *
 * · `approval_sla_rules` 是人写的催办策略：按来源聚合、首次催办阈值、重复催办间隔、
 *   启停开关；一行一条规则。
 * · `approval_escalation_events` 是去重账本：每一轮催办（规则 × 来源 × 待办 ×
 *   催办轮次）只落一行，唯一索引兜底多副本并发下的重复通知。账本只追加、不改业务状态。
 *
 * ## 边界
 *
 * 本切片的 SLA 只做「催办升级通知」，**不**擅自批准 / 拒绝 / 过期任何待办；待办的
 * 终态收口仍归各来源原有 service（agent_approvals TTL 扫描、员工申请自身状态机）。
 *
 * ## 不建外键
 *
 * `ruleId` 只建普通列 + 索引：规则删除后历史催办账本保留（审计事实），不做硬删除级联。
 *
 * ## 零回填
 * 新表，无存量行。up 全部 `IF NOT EXISTS`，可重复执行；down 逆序拆索引再拆表。
 */
export class CreateApprovalSlaRules1790000000268 implements MigrationInterface {
  name = "CreateApprovalSlaRules1790000000268";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "approval_sla_rules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(100) NOT NULL,
        "source" varchar(32) NOT NULL DEFAULT 'all',
        "minAgeMinutes" integer NOT NULL DEFAULT 60,
        "remindAgainMinutes" integer NOT NULL DEFAULT 240,
        "enabled" boolean NOT NULL DEFAULT true,
        "createdByUserId" varchar(64) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_approval_sla_rules_enabled"
        ON "approval_sla_rules" ("enabled")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "approval_escalation_events" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "ruleId" uuid NOT NULL,
        "source" varchar(32) NOT NULL,
        "targetId" varchar(64) NOT NULL,
        "bucketIndex" integer NOT NULL DEFAULT 0,
        "createdAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_approval_escalation_rule_target_bucket"
        ON "approval_escalation_events" ("ruleId", "source", "targetId", "bucketIndex")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_approval_escalation_source_target"
        ON "approval_escalation_events" ("source", "targetId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_approval_escalation_source_target"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_approval_escalation_rule_target_bucket"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "approval_escalation_events"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_approval_sla_rules_enabled"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "approval_sla_rules"`);
  }
}
