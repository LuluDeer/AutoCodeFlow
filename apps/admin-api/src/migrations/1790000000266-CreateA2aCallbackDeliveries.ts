import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R40-W2：A2A 出站回调表族（迁移时间戳 266）：
 * `a2a_task_callbacks`（任务级回调配置）+ `a2a_callback_deliveries`（投递账本）。
 *
 * ## 边界
 *
 * 两张表只服务 A2A 出站回调：订阅配置、HMAC 签名密钥密文、投递尝试与退避留痕。
 * 不新增第二套派发引擎——任务本身的状态事实仍在 `a2a_task` / `work_item` /
 * `agent_session`，本族只记「对外部承诺过什么、投出去没有」。
 *
 * ## 外键口径
 *
 * `a2a_callback_deliveries.callback_id` 跟随配置 `CASCADE` 删除；两表的
 * `taskId` 跟随 `a2a_task` `CASCADE`（任务句柄不存在时不留孤儿回调/账本）。
 *
 * 幂等：全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateA2aCallbackDeliveries1790000000266 implements MigrationInterface {
  name = "CreateA2aCallbackDeliveries1790000000266";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "a2a_task_callbacks" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "taskId" uuid NOT NULL REFERENCES "a2a_task"("id") ON DELETE CASCADE,
        "callbackUrl" varchar(500) NOT NULL,
        "secretCiphertext" text NULL,
        "events" jsonb NOT NULL DEFAULT '["done","failed","cancelled"]',
        "enabled" boolean NOT NULL DEFAULT true,
        "createdByApiKeyId" int NULL,
        "createdByUserId" int NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_a2a_task_callbacks_url" CHECK (length("callbackUrl") > 0)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_a2a_task_callbacks_task_id"
        ON "a2a_task_callbacks" ("taskId")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "a2a_callback_deliveries" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "callbackId" uuid NOT NULL REFERENCES "a2a_task_callbacks"("id") ON DELETE CASCADE,
        "taskId" uuid NOT NULL REFERENCES "a2a_task"("id") ON DELETE CASCADE,
        "event" varchar(32) NOT NULL,
        "payloadJson" jsonb NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "attemptCount" int NOT NULL DEFAULT 0,
        "nextAttemptAt" timestamptz NULL,
        "lastStatusCode" int NULL,
        "lastError" varchar(500) NULL,
        "lastDurationMs" int NULL,
        "succeededAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_a2a_callback_deliveries_status" CHECK (
          "status" IN ('pending','delivering','succeeded','dead')
        ),
        CONSTRAINT "chk_a2a_callback_deliveries_event" CHECK (length("event") > 0)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_a2a_callback_deliveries_status_next"
        ON "a2a_callback_deliveries" ("status","nextAttemptAt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_a2a_callback_deliveries_task"
        ON "a2a_callback_deliveries" ("taskId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_a2a_callback_deliveries_task"`,
    );
    await queryRunner.query(
      `DROP INDEX IF NOT EXISTS "idx_a2a_callback_deliveries_status_next"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "a2a_callback_deliveries"`);
    await queryRunner.query(
      `DROP INDEX IF NOT EXISTS "uq_a2a_task_callbacks_task_id"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "a2a_task_callbacks"`);
  }
}
