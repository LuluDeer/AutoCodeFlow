import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W6-9：数据合规导出 / 匿名化删除（`privacy_requests`，时间戳 302 见
 * `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * 一行 = 一次员工数据导出或匿名化删除。列口径：camelCase 直落 PG（本仓唯一
 * 落库约定，实体属性名 = 库列名），与既有实体一致。
 *
 * 并发兜底：部分唯一索引 `uq_privacy_requests_active_subject` 保证同一
 * `subjectUserId` 同时只有一条在途请求（pending / approved / processing）；
 * 服务层的重复检查只为给出稳定的 409，竞态最终由本索引收口。
 *
 * 结果体积：`result` 是 jsonb（导出快照或删除摘要），应用层 5MB 上限之外再加
 * `chk_privacy_requests_result_size` 兜底，避免异常载荷把行撑爆。
 *
 * users 资料列：合规删除要求匿名化 email / displayName / phone / avatar。
 * 当前 `users` 表只有 email（displayName / phone / avatar 尚不存在，属共享
 * 实体与共享迁移的写域），故本迁移**不改 `users`**；erasure 执行时按
 * information_schema 探测，列存在才置空，email 恒重写为匿名地址。
 *
 * 幂等：up 全部 `IF [NOT] EXISTS`（CREATE INDEX / CREATE TABLE），可重复
 * 执行；down 逆序回收索引、CHECK 约束与表。
 */
export class CreatePrivacyRequests1790000000302 implements MigrationInterface {
  name = "CreatePrivacyRequests1790000000302";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "privacy_requests" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "subjectUserId" varchar(64) NOT NULL,
        "requestedByUserId" varchar(64) NOT NULL,
        "type" varchar(16) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "reason" varchar(500) NULL,
        "result" jsonb NULL,
        "approvedByUserId" varchar(64) NULL,
        "approvedAt" timestamptz NULL,
        "completedAt" timestamptz NULL,
        "errorMessage" varchar(500) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_privacy_requests_type"
          CHECK ("type" IN ('export', 'erasure')),
        CONSTRAINT "chk_privacy_requests_status"
          CHECK ("status" IN ('pending', 'approved', 'rejected', 'processing', 'completed', 'failed')),
        CONSTRAINT "chk_privacy_requests_result_size"
          CHECK ("result" IS NULL OR pg_column_size("result") <= 5242880)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_privacy_requests_subject_created"
        ON "privacy_requests" ("subjectUserId", "createdAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_privacy_requests_status"
        ON "privacy_requests" ("status")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_privacy_requests_active_subject"
        ON "privacy_requests" ("subjectUserId")
        WHERE "status" IN ('pending', 'approved', 'processing')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_privacy_requests_active_subject"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_privacy_requests_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_privacy_requests_subject_created"`,
    );
    await queryRunner.query(`
      ALTER TABLE "privacy_requests"
        DROP CONSTRAINT IF EXISTS "chk_privacy_requests_result_size"
    `);
    await queryRunner.query(`
      ALTER TABLE "privacy_requests"
        DROP CONSTRAINT IF EXISTS "chk_privacy_requests_status"
    `);
    await queryRunner.query(`
      ALTER TABLE "privacy_requests"
        DROP CONSTRAINT IF EXISTS "chk_privacy_requests_type"
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS "privacy_requests"`);
  }
}
