import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R355 切片 A · 团队记忆升格 v1（契约 `docs/plan/team-memory-promotion-v1.md`
 * §2.1 A-1）：建 `memory_promotion_request`。
 *
 * ## 为什么是独立申请表
 *
 * 升格是「私人记忆 → 团队记忆」的审批状态机：pending → approved/rejected，
 * 有决定人/决定时间/理由/桥接的团队记忆 id。把它塞回 `memory` 会让同一行
 * 同时承担「源私人记忆」与「审批结果」两种生命周期，sensitive 的行也会
 * 失去独立的拒绝历史。故单独建表，approved 后只把生成的 team memory id
 * 桥接回申请行。
 *
 * ## 约束口径
 *
 *  · `chk_memory_promotion_request_status`：值域 pending/approved/rejected；
 *  · `chk_memory_promotion_request_decision`：状态与决定列一一对应——
 *      pending  ⇒ decided_at / decided_by / promoted_memory_id 全 NULL；
 *      approved ⇒ 三者全非空；
 *      rejected ⇒ decided_at / decided_by 非空、promoted_memory_id NULL；
 *  · 部分唯一索引 `uq_memory_promotion_pending` 只挡同一条 memory 的第二条
 *    pending；历史 approved/rejected 不占槽位，拒绝后原记忆可重新申请；
 *  · `promoted_memory_id` 用 `ON DELETE SET NULL`：团队记忆被物理删除时申请
 *    历史仍保留，只是失去桥接 id（本轮不提供删除团队记忆的产品路径）；
 *  · `team_id` 无 FK：取员工 projectId ?? DEFAULT_PROJECT_ID，项目删除不
 *    牵连审批历史。
 *
 * ## 幂等与回滚
 *
 * up 全部 `IF NOT EXISTS`；down 逆序 DROP INDEX ×3 → DROP TABLE，可重复 revert。
 */
export class CreateMemoryPromotionRequest1790000000225 implements MigrationInterface {
  name = "CreateMemoryPromotionRequest1790000000225";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "memory_promotion_request" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "memory_id" uuid NOT NULL REFERENCES "memory"("id") ON DELETE CASCADE,
        "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
        "requester_user_id" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "team_id" uuid NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "reason" varchar(500) NULL,
        "decision_note" varchar(500) NULL,
        "decided_at" timestamptz NULL,
        "decided_by" varchar(64) NULL,
        "promoted_memory_id" uuid NULL REFERENCES "memory"("id") ON DELETE SET NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_memory_promotion_request_status"
          CHECK ("status" IN ('pending', 'approved', 'rejected')),
        CONSTRAINT "chk_memory_promotion_request_decision" CHECK (
          ("status" = 'pending'
            AND "decided_at" IS NULL
            AND "decided_by" IS NULL
            AND "promoted_memory_id" IS NULL)
          OR ("status" = 'approved'
            AND "decided_at" IS NOT NULL
            AND "decided_by" IS NOT NULL
            AND "promoted_memory_id" IS NOT NULL)
          OR ("status" = 'rejected'
            AND "decided_at" IS NOT NULL
            AND "decided_by" IS NOT NULL
            AND "promoted_memory_id" IS NULL)
        )
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_memory_promotion_pending"
        ON "memory_promotion_request" ("memory_id")
        WHERE "status" = 'pending'
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_memory_promotion_status_created"
        ON "memory_promotion_request" ("status", "created_at" DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_memory_promotion_employee_status"
        ON "memory_promotion_request" ("employee_id", "status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_memory_promotion_employee_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_memory_promotion_status_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_memory_promotion_pending"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "memory_promotion_request"`);
  }
}
