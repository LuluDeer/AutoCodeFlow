import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W7-3：内容安全护栏表（`guardrail_policies` + `guardrail_hits`，时间戳 306）。
 *
 * 策略表：一行 = 一条输入 / 输出内容策略，规则集合以 jsonb 数组落库
 * （`{ type, pattern?, replacement?, label?, caseSensitive? }`）。`name` 全局
 * 唯一；`direction` / `action` 值域由 CHECK 约束与代码白名单同口径。
 *
 * 命中表：一行 = 一次评估中某条规则的一次命中（脱敏后的片段 `excerpt`，
 * 不存原文）。`policyId` 不设外键：策略删除后命中记录仍保留可审计的
 * `policyName` / 规则快照。
 *
 * 列口径：camelCase 直落 PG（实体属性名 = 库列名）。
 *
 * 索引：
 *  - `uq_guardrail_policies_name`：策略名唯一；
 *  - `idx_guardrail_policies_enabled_priority`：评估 / 列表按启用态 + 优先级；
 *  - `idx_guardrail_hits_created_at`：命中记录时间倒序分页；
 *  - `idx_guardrail_hits_policy_created`：按策略筛命中记录。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateGuardrails1790000000306 implements MigrationInterface {
  name = "CreateGuardrails1790000000306";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "guardrail_policies" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(120) NOT NULL,
        "description" text NULL,
        "direction" varchar(16) NOT NULL DEFAULT 'both',
        "action" varchar(16) NOT NULL DEFAULT 'block',
        "enabled" boolean NOT NULL DEFAULT true,
        "builtin" boolean NOT NULL DEFAULT false,
        "rules" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "priority" int NOT NULL DEFAULT 0,
        "createdByUserId" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_guardrail_policies_direction"
          CHECK ("direction" IN ('input', 'output', 'both')),
        CONSTRAINT "chk_guardrail_policies_action"
          CHECK ("action" IN ('block', 'redact', 'flag'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_guardrail_policies_name"
        ON "guardrail_policies" ("name")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_guardrail_policies_enabled_priority"
        ON "guardrail_policies" ("enabled", "priority")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "guardrail_hits" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "policyId" uuid NULL,
        "policyName" varchar(120) NOT NULL,
        "direction" varchar(16) NOT NULL,
        "action" varchar(16) NOT NULL,
        "ruleLabel" varchar(200) NOT NULL,
        "excerpt" varchar(500) NOT NULL,
        "userId" varchar(64) NULL,
        "source" varchar(64) NOT NULL DEFAULT 'evaluate',
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_guardrail_hits_direction"
          CHECK ("direction" IN ('input', 'output', 'both')),
        CONSTRAINT "chk_guardrail_hits_action"
          CHECK ("action" IN ('block', 'redact', 'flag'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_guardrail_hits_created_at"
        ON "guardrail_hits" ("createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_guardrail_hits_policy_created"
        ON "guardrail_hits" ("policyId", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_guardrail_hits_policy_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_guardrail_hits_created_at"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "guardrail_hits"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_guardrail_policies_enabled_priority"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_guardrail_policies_name"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "guardrail_policies"`);
  }
}
