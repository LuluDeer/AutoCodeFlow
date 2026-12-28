import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R40-S3 · 终态情景记忆 / 经验条目 / 私人记忆可编辑。
 *
 * 只改 `memory` 表：新增 kind / outcome / source_type / source_id / tags / updated_at
 * 六列，补两条值域 CHECK、一条普通复合索引、一条 episode 部分唯一索引。
 *
 * ## 存量零回填
 *
 * - `kind` `NOT NULL DEFAULT 'fact'`：既有行一律落 `fact`，不伪造 episode/experience；
 * `outcome` / `source_type` / `source_id` / `tags` 全部 NULL，既有读面与 spec 不变。
 *
 * ## scope 约束的 episode 分支
 *
 * 既有 `chk_memory_owner_by_scope` 要求 `scope='task'` 必须带 `thread_id`。episode
 * 是工作项终态自动沉淀的系统记录，不挂会话，因此在 CHECK 里追加一条互斥分支：
 * `scope='task' AND kind='episode' AND thread_id IS NULL AND owner_user_id IS NULL`。
 * 其余三条原分支原样保留（ADD 而非改写），旧行不落入新分支。
 *
 * ## 索引口径
 *
 * - `idx_memory_employee_kind`：按员工 + 种类 + 时间的常规列表索引（经验/情景读面）；
 * - `uq_memory_episode_source`：部分唯一索引，同一 `source_type + source_id` 的
 *   episode 只落一条，工作项重复进入终态时幂等跳过（应用层先 SELECT 兜底，DB 索引仲裁并发）。
 *
 * 实体沿用 `memory.entity.ts` 既有取舍：索引只在迁移 DDL 声明，实体不挂 `@Index`
 * （实体字段 camelCase、DDL 物理列名 snake_case，双声明会给 check-index-drift 造假漂移）。
 */
export class AddMemoryEpisodeKind1790000000260 implements MigrationInterface {
  name = "AddMemoryEpisodeKind1790000000260";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "memory" ADD COLUMN IF NOT EXISTS "kind" varchar(16) NOT NULL DEFAULT 'fact'`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" ADD COLUMN IF NOT EXISTS "outcome" varchar(16) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" ADD COLUMN IF NOT EXISTS "source_type" varchar(32) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" ADD COLUMN IF NOT EXISTS "source_id" varchar(64) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" ADD COLUMN IF NOT EXISTS "tags" text NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz NOT NULL DEFAULT now()`,
    );

    await queryRunner.query(
      `ALTER TABLE "memory" DROP CONSTRAINT IF EXISTS "chk_memory_kind"`,
    );
    await queryRunner.query(`
      ALTER TABLE "memory"
        ADD CONSTRAINT "chk_memory_kind" CHECK (
          "kind" IN ('fact', 'episode', 'experience')
        )
    `);

    await queryRunner.query(
      `ALTER TABLE "memory" DROP CONSTRAINT IF EXISTS "chk_memory_outcome"`,
    );
    await queryRunner.query(`
      ALTER TABLE "memory"
        ADD CONSTRAINT "chk_memory_outcome" CHECK (
          "outcome" IS NULL OR "outcome" IN ('succeeded', 'failed', 'cancelled')
        )
    `);

    // 重写归属域 CHECK：追加 episode 分支（系统记录、无会话无属主），原三分支保留。
    await queryRunner.query(
      `ALTER TABLE "memory" DROP CONSTRAINT IF EXISTS "chk_memory_owner_by_scope"`,
    );
    await queryRunner.query(`
      ALTER TABLE "memory"
        ADD CONSTRAINT "chk_memory_owner_by_scope" CHECK (
          ("scope" = 'private' AND "owner_user_id" IS NOT NULL AND "team_id" IS NULL AND "thread_id" IS NULL)
          OR ("scope" = 'team' AND "team_id" IS NOT NULL AND "owner_user_id" IS NULL)
          OR ("scope" = 'task' AND "kind" = 'episode' AND "thread_id" IS NULL AND "owner_user_id" IS NULL)
          OR ("scope" = 'task' AND "thread_id" IS NOT NULL AND "owner_user_id" IS NULL)
          OR ("scope" = 'role' AND "owner_user_id" IS NULL AND "team_id" IS NULL AND "thread_id" IS NULL)
        )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_memory_employee_kind"
        ON "memory" ("employee_id", "kind", "created_at")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_memory_episode_source"
        ON "memory" ("source_type", "source_id")
        WHERE "kind" = 'episode' AND "source_id" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_memory_episode_source"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_memory_employee_kind"`);

    // 回滚归属域 CHECK 到迁移 211 的原四分支。
    await queryRunner.query(
      `ALTER TABLE "memory" DROP CONSTRAINT IF EXISTS "chk_memory_owner_by_scope"`,
    );
    await queryRunner.query(`
      ALTER TABLE "memory"
        ADD CONSTRAINT "chk_memory_owner_by_scope" CHECK (
          ("scope" = 'private' AND "owner_user_id" IS NOT NULL AND "team_id" IS NULL AND "thread_id" IS NULL)
          OR ("scope" = 'team' AND "team_id" IS NOT NULL AND "owner_user_id" IS NULL)
          OR ("scope" = 'task' AND "thread_id" IS NOT NULL AND "owner_user_id" IS NULL)
          OR ("scope" = 'role' AND "owner_user_id" IS NULL AND "team_id" IS NULL AND "thread_id" IS NULL)
        )
    `);

    await queryRunner.query(
      `ALTER TABLE "memory" DROP CONSTRAINT IF EXISTS "chk_memory_outcome"`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" DROP CONSTRAINT IF EXISTS "chk_memory_kind"`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" DROP COLUMN IF EXISTS "updated_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" DROP COLUMN IF EXISTS "tags"`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" DROP COLUMN IF EXISTS "source_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" DROP COLUMN IF EXISTS "source_type"`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" DROP COLUMN IF EXISTS "outcome"`,
    );
    await queryRunner.query(
      `ALTER TABLE "memory" DROP COLUMN IF EXISTS "kind"`,
    );
  }
}
