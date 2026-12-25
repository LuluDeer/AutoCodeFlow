import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 16（W16-12）：线上失败 → 评测候选池 `eval_candidates`（迁移时间戳 334）。
 *
 * 一行 = 从线上使用失败或反馈差评收敛出的评测候选：
 *  - `source` ∈ `production | feedback`，`sourceId` 为来源侧稳定业务键，
 *    `(source, sourceId)` 唯一保证重复扫描幂等；
 *  - `problemSummary` / `citedText` 落库前统一经既有脱敏规则处理，不存原始密钥；
 *  - `status` ∈ `pending | accepted | rejected`，接受后写 `acceptedCaseId`；
 *  - `sessionId` / `createdByUserId` 为可空 varchar(64~128) 归属线索。
 *
 * 列口径：camelCase 直落 PG（实体属性名 = 库列名）；
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行。
 */
export class CreateEvalCandidates1790000000334 implements MigrationInterface {
  name = "CreateEvalCandidates1790000000334";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "eval_candidates" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "source" varchar(16) NOT NULL,
        "sourceId" varchar(128) NOT NULL,
        "sessionId" varchar(128) NULL,
        "problemSummary" text NOT NULL,
        "citedText" text NULL,
        "reasonCode" varchar(64) NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "acceptedCaseId" uuid NULL,
        "createdByUserId" varchar(64) NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_eval_candidates_source"
          CHECK ("source" IN ('production', 'feedback')),
        CONSTRAINT "chk_eval_candidates_status"
          CHECK ("status" IN ('pending', 'accepted', 'rejected'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_eval_candidates_source_source_id"
        ON "eval_candidates" ("source", "sourceId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_eval_candidates_status_created"
        ON "eval_candidates" ("status", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_eval_candidates_status_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_eval_candidates_source_source_id"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "eval_candidates"`);
  }
}
