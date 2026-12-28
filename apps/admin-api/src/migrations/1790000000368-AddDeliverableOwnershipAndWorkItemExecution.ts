import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Wave 38（W38-2 / r74 P0-2 + P0-4）：归属键——让「谁产出的」「哪次执行办的」可回答。
 *
 * ## 两个键，全部可空、全部不建 FK
 *
 * · `agent_turn_deliverables."employeeId"`：交付物归属的员工主体。
 *   **列名沿用该表既有 camelCase 口径**（`sessionId` / `turnSeq` / `createdAt`），
 *   所以这里不是任务书里的 `employee_id`；实体属性同名，TypeORM 默认映射即可。
 * · `work_item."executed_by_session_id"` / `"executed_by_run_id"`：这张单最后
 *   一次由哪个会话、哪次执行（口径 = `agent_run.id`，一次具体执行行，不是
 *   `orchestration_run.id`）办理。工作项表沿用既有 snake_case 列名。
 *
 * 为什么可空：存量行、非员工会话、尚未执行过的单子都**没有**可确定的主体。
 * NULL = 不知道；本迁移只回填能证明的那一部分，不猜（「编一个」会让
 * 「可回答」退化成「看似可回答」）。
 *
 * 为什么不建外键：本仓迁移的既有取舍（`1790000000233` / `1790000000240` 同款）——
 * 会话/执行行可被清理，历史交付物与工作项不该因此被删改阻塞；索引负责查询面。
 *
 * ## 回填只收「确定行」
 *
 * 交付物 ← 会话的 employeeId：`agent_sessions.contextJson.employeeId`，其次
 * `contextJson.extra.employeeId`（workbench 形状）。三条收紧：
 *   ① 只填空值行（`employeeId IS NULL`）⇒ 可重复执行；
 *   ② 只认**服务器写入**的主体形态（`createdBy` 以 `user:` / `system:` 开头）——
 *      与运行期解析同一个判据，避免把模型可写字段当成归属证据；
 *   ③ 只认 UUID 形状（否则 `::uuid` 会让整条迁移失败）。其余如实留 NULL。
 *
 * 存量 `work_item` 不回填：没有可回指的会话/执行事实行，任何 UPDATE 都只能编。
 * 运行期由 `WorkItemService.transition` 在**终态迁移**时读该工作项最近一条
 * `agent_run` 补齐（读不到就不写）。
 *
 * 幂等：up/down 全部 IF [NOT] EXISTS；down 逆序先拆索引再拆列。
 */
export class AddDeliverableOwnershipAndWorkItemExecution1790000000368 implements MigrationInterface {
  name = "AddDeliverableOwnershipAndWorkItemExecution1790000000368";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "agent_turn_deliverables"
        ADD COLUMN IF NOT EXISTS "employeeId" uuid NULL
    `);
    // 员工产出读面按 (employeeId, createdAt DESC) 翻页；索引列序与该查询逐字对齐。
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_turn_deliverables_employeeId_createdAt"
        ON "agent_turn_deliverables" ("employeeId", "createdAt" DESC)
    `);

    await queryRunner.query(`
      ALTER TABLE "work_item"
        ADD COLUMN IF NOT EXISTS "executed_by_session_id" uuid NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "work_item"
        ADD COLUMN IF NOT EXISTS "executed_by_run_id" uuid NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_work_item_executed_by_session_id"
        ON "work_item" ("executed_by_session_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_work_item_executed_by_run_id"
        ON "work_item" ("executed_by_run_id")
    `);

    // 只回填「会话上下文里写明、且服务器主体形态成立」的行；其余留 NULL。
    await queryRunner.query(`
      UPDATE "agent_turn_deliverables" AS d
         SET "employeeId" = resolved."employeeId"::uuid
        FROM (
          SELECT s."id" AS "sessionId",
                 COALESCE(
                   NULLIF(btrim(s."contextJson" ->> 'employeeId'), ''),
                   NULLIF(btrim(s."contextJson" -> 'extra' ->> 'employeeId'), '')
                 ) AS "employeeId"
            FROM "agent_sessions" AS s
           WHERE s."createdBy" LIKE 'user:%'
              OR s."createdBy" LIKE 'system:%'
        ) AS resolved
       WHERE d."sessionId" = resolved."sessionId"
         AND d."employeeId" IS NULL
         AND resolved."employeeId" ~*
             '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_work_item_executed_by_run_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_work_item_executed_by_session_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "work_item" DROP COLUMN IF EXISTS "executed_by_run_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "work_item" DROP COLUMN IF EXISTS "executed_by_session_id"`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_agent_turn_deliverables_employeeId_createdAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_turn_deliverables" DROP COLUMN IF EXISTS "employeeId"`,
    );
  }
}
