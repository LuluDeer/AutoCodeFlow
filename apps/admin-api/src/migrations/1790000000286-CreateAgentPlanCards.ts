import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W4-5：Plan 计划卡表 `agent_plan_cards`。
 *
 * ## 事实源
 *
 *  · 一张卡 = 一次 Plan 模式提案 / 批准留痕：步骤、资源、预期副作用、提案授权范围；
 *  · `planDigest` 是规范化计划内容的 sha256，批准时做 TOCTOU 摘要比对；
 *  · `allowedScope` 为 JSONB（tools / pathPrefixes / resourceTypes / maxSideEffects），
 *    批准时只能收紧、不可放宽。
 *
 * ## 取舍
 *
 * - 列名 camelCase（与 `agent_sessions` 同口径），索引名显式声明；
 * - 状态值域用 varchar + CHECK（与既有表同款，不用 PG enum）；
 * - 不建硬外键：会话删除后历史卡成为无害留痕，保留审计可读；
 * - partial 唯一索引：同会话至多一张 `proposed` / `approved` 活跃卡，
 *   服务层 CAS 二次收敛。
 *
 * ## 零回填
 *
 * 新表，无存量行。up/down 全部 `IF [NOT] EXISTS`；down 逆序先拆索引再拆表。
 */
export class CreateAgentPlanCards1790000000286 implements MigrationInterface {
  name = "CreateAgentPlanCards1790000000286";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_plan_cards" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sessionId" uuid NOT NULL,
        "planDigest" varchar(64) NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "status" varchar(16) NOT NULL DEFAULT 'proposed',
        "baseMode" varchar(32) NOT NULL,
        "steps" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "resources" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "sideEffects" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "allowedScope" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "approvedBy" varchar(64) NULL,
        "approvedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_plan_cards_status" CHECK (
          "status" IN ('proposed','approved','exited','rejected')
        )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_plan_cards_sessionId"
        ON "agent_plan_cards" ("sessionId")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_plan_cards_active_session"
        ON "agent_plan_cards" ("sessionId")
        WHERE "status" IN ('proposed','approved')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_plan_cards_active_session"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_plan_cards_sessionId"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_plan_cards"`);
  }
}
