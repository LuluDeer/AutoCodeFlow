import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * C6（Wave 29）：发送幂等键——`agent_steps` 增加 `clientMessageId` 列 + 会话内部分唯一索引。
 *
 * - 列：`varchar(64) NULL`。只有 `role = "user"` 的步会带它；存量行零回填即为 NULL
 *   （= 不做幂等，历史数据行为不变）。
 * - 索引：`uq_agent_steps_client_message (sessionId, clientMessageId)`，**部分**唯一
 *   （`WHERE "clientMessageId" IS NOT NULL`）。为什么是部分索引：模型回复/工具结果这些
 *   没有幂等键的行不该被算进同一个唯一域；显式 `IS NOT NULL` 让索引只覆盖客户端声明
 *   了幂等键的那些行，正是这个约束要表达的范围。
 * - 为什么必须有 DB 级唯一而不只靠应用层「先查后写」：重试与首次请求可能落在两个副本
 *   上，读-写之间有窗口；唯一索引把「判定 + 写入」压成一条原子语句，撞上即说明首次
 *   已落库，服务端回读首次行按幂等成功返回（见 `sendMessageAndResume`）。
 * - 幂等：up `ADD COLUMN IF NOT EXISTS` + `CREATE UNIQUE INDEX IF NOT EXISTS`；
 *   down 对称 `DROP INDEX IF EXISTS` + `DROP COLUMN IF EXISTS`（可回滚）。
 * - 建索引不用 `CONCURRENTLY`：本迁移与其他 agent 迁移同批执行（迁移事务内不允许
 *   CONCURRENTLY），而 `agent_steps` 上要扫的写只在幂等键非空的行——建索引开销随
 *   「带键的步数」增长，远小于全表步数。
 */
export class AddAgentStepClientMessageId1790000000362 implements MigrationInterface {
  name = "AddAgentStepClientMessageId1790000000362";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "agent_steps" ADD COLUMN IF NOT EXISTS "clientMessageId" varchar(64)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_steps_client_message" ON "agent_steps" ("sessionId", "clientMessageId") WHERE "clientMessageId" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_agent_steps_client_message"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_steps" DROP COLUMN IF EXISTS "clientMessageId"`,
    );
  }
}
