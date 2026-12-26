import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W43-G（X-10）：应用灰度批次持久化台账 `deployment_rollouts`（迁移 384）。
 *
 * 一行 = 一个应用灰度批次：
 *  - `batchId` 唯一索引 `uq_deployment_rollouts_batchId`（同批次幂等 upsert，兜并发双建）；
 *  - `applicationId` 普通索引 `idx_deployment_rollouts_applicationId`（推进器按应用扫在途批次）；
 *  - `strategy` canary|all；`percentage` 灰度百分比；
 *  - `targetIds` 全量有序目标（jsonb），`upgradedIds`/`promotedIds` 对齐既有两轮拆分；
 *  - `state` pending|probing|promoted|failed|rolled_back；`cursor` 幂等续推游标；
 *  - `createdAt`/`updatedAt` 默认 now()，`startedAt`/`finishedAt` 可空。
 *
 * 幂等：up/down 全部 IF [NOT] EXISTS，可重复执行；down 先拆索引再拆表，与 up 对称。
 * 索引命名与实体 `@Index` 声明逐字一致（check-index-drift 静态比对）。
 */
export class AddDeploymentRollouts1790000000384 implements MigrationInterface {
  name = "AddDeploymentRollouts1790000000384";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "deployment_rollouts" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "batchId" varchar(64) NOT NULL,
        "applicationId" uuid NOT NULL,
        "strategy" varchar(16) NOT NULL,
        "percentage" integer NOT NULL DEFAULT 50,
        "targetIds" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "upgradedIds" jsonb NULL,
        "promotedIds" jsonb NULL,
        "state" varchar(16) NOT NULL DEFAULT 'pending',
        "cursor" integer NOT NULL DEFAULT 0,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        "startedAt" timestamptz NULL,
        "finishedAt" timestamptz NULL
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_deployment_rollouts_batchId"
        ON "deployment_rollouts" ("batchId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_deployment_rollouts_applicationId"
        ON "deployment_rollouts" ("applicationId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_deployment_rollouts_applicationId"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_deployment_rollouts_batchId"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "deployment_rollouts"`);
  }
}
