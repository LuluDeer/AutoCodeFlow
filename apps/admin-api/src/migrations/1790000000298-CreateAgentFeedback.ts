import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W6-4：AI 回答反馈表（`agent_feedback`，时间戳 298 见
 * `docs/plan/rounds/2026-12-24-r43-wave6.md` 迁移号分配）。
 *
 * 一行 = 某用户对某条 AI 回答的一次评价：
 *  - `rating` 值域 `up | down`（CHECK 约束，代码白名单同口径）；
 *  - `reasonTags` 为机器码数组（最多 5 项，CHECK 约束兜底，服务层再做白名单校验）；
 *  - `comment` 可空（最长 1000；管理面读端截断 + 脱敏）；
 *  - `userId` 归属（`String(users.id)` 直落 varchar(64)，读 / 改 / 删一律按它过滤）；
 *  - `employeeId` / `model` 可空，供按员工 / 模型聚合。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 *
 * 并发兜底：部分唯一索引 `uq_agent_feedback_session_message_user`
 * （`WHERE "messageRef" IS NOT NULL`）保证同一用户对同一条消息只有一条反馈，
 * 服务层先查后改，并发双写由该索引兜底（撞 23505 回落更新）。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表
 * （CHECK 约束随表回收）。
 */
export class CreateAgentFeedback1790000000298 implements MigrationInterface {
  name = "CreateAgentFeedback1790000000298";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_feedback" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "sessionId" varchar(64) NULL,
        "messageRef" varchar(128) NULL,
        "rating" varchar(8) NOT NULL,
        "reasonTags" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "comment" varchar(1000) NULL,
        "userId" varchar(64) NOT NULL,
        "employeeId" uuid NULL,
        "model" varchar(128) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_feedback_rating"
          CHECK ("rating" IN ('up', 'down')),
        CONSTRAINT "chk_agent_feedback_reason_tags"
          CHECK (
            jsonb_typeof("reasonTags") = 'array'
            AND jsonb_array_length("reasonTags") <= 5
          )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_feedback_user_created"
        ON "agent_feedback" ("userId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_feedback_employee_created"
        ON "agent_feedback" ("employeeId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_feedback_rating_created"
        ON "agent_feedback" ("rating", "createdAt")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_feedback_session_message_user"
        ON "agent_feedback" ("sessionId", "messageRef", "userId")
        WHERE "messageRef" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_feedback_session_message_user"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_feedback_rating_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_feedback_employee_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_feedback_user_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_feedback"`);
  }
}
