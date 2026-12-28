import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R38 / P1-1「评价 + 收藏」：让目录像市场（迁移号 256 见 docs/PLAN-CLAIMS.md
 * 的时间戳分配表）。
 *
 * ## 为什么是两张独立表，而不是给 capabilities 加列
 *
 * 评价与收藏都是「能力 × 用户」的**关系行**：一个能力 N 条评价、一个用户 N 个收藏。
 * 加成 capabilities 上的 counter 列就只能存"平均分"这一个快照，拿不到"谁说了
 * 什么、什么时候说的"，也做不了"编辑自己那条评价"。两表各有唯一索引兜幂等，
 * 关系行天然是一等事实。
 *
 * ## user_id 为什么是 int 而不是 uuid
 *
 * users.id 是 integer（ADR-047 §6 C-1，与 employee_favorite 同口径）：外键两侧类型
 * 必须一致，写 uuid 建表会直接失败。
 *
 * ## 唯一索引 = 幂等键
 *
 * (capability_id, user_id) 唯一：同一用户对同一能力**至多一条**评价（再次提交是覆盖，
 * 不是新增），也至多一条收藏（重复收藏幂等）。写入侧不靠"先查再写"，由 DB 仲裁并发
 * （见 capability-social.service.ts 的 ADR-026 注释）。
 *
 * ## 索引口径
 *
 * 除两个唯一索引外各补一条读面索引：
 * - idx_capability_review_capability_created：评价列表按能力 + 时间倒序；
 * - idx_capability_favorite_user_created：GET /me/favorite-capabilities 按收藏时间
 *   倒序（唯一索引以 capability_id 起头，服务不了 user_id 的查找）。
 *
 * ## 回滚
 *
 * 新表零回填；up/down 全部 IF [NOT] EXISTS，down 逆序先拆索引再拆表，可重复 revert。
 */
export class CreateCapabilityMarketSocial1790000000256 implements MigrationInterface {
  name = "CreateCapabilityMarketSocial1790000000256";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "capability_review" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "capability_id" uuid NOT NULL REFERENCES "capabilities"("id") ON DELETE CASCADE,
        "user_id" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "rating" smallint NOT NULL,
        "comment" varchar(500) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_capability_review_rating" CHECK ("rating" BETWEEN 1 AND 5)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "ux_capability_review_capability_user"
        ON "capability_review" ("capability_id", "user_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_capability_review_capability_created"
        ON "capability_review" ("capability_id", "created_at" DESC)
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "capability_favorite" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "capability_id" uuid NOT NULL REFERENCES "capabilities"("id") ON DELETE CASCADE,
        "user_id" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "ux_capability_favorite_capability_user"
        ON "capability_favorite" ("capability_id", "user_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_capability_favorite_user_created"
        ON "capability_favorite" ("user_id", "created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_capability_favorite_user_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "ux_capability_favorite_capability_user"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "capability_favorite"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_capability_review_capability_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "ux_capability_review_capability_user"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "capability_review"`);
  }
}
