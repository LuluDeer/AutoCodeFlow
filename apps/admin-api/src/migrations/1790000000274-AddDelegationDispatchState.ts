import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W3-4 委派派发状态列（迁移时间戳 274）：`employee_delegations` 追加显式派发
 * 链路的状态机与编排运行关联列。
 *
 * ## 派发状态机（与实体 `DelegationDispatchStatus` 同值）
 *
 * ```text
 * pending_dispatch ──accept/重试──▶ dispatching ──成功──▶ dispatched
 *        ▲                              │
 *        └────────────── dispatch_failed ◀┘（失败可重试，回到 pending_dispatch 重入）
 * ```
 *
 * 关联列：
 *  - `orchestration_run_id`：委派工作项启动的编排 `orchestration_run.id`；
 *  - `node_run_id`：根节点实例 `orchestration_node_run.id`；
 *  - `dispatched_at`：最近一次成功派发时刻；
 *  - `dispatch_last_error`：最近一次派发失败的脱敏摘要（截断 500 字符）。
 *
 * 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆列。
 */
export class AddDelegationDispatchState1790000000274 implements MigrationInterface {
  name = "AddDelegationDispatchState1790000000274";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "employee_delegations"
        ADD COLUMN IF NOT EXISTS "dispatch_status" varchar(32) NOT NULL DEFAULT 'pending_dispatch',
        ADD COLUMN IF NOT EXISTS "orchestration_run_id" uuid NULL,
        ADD COLUMN IF NOT EXISTS "node_run_id" uuid NULL,
        ADD COLUMN IF NOT EXISTS "dispatched_at" timestamptz NULL,
        ADD COLUMN IF NOT EXISTS "dispatch_last_error" varchar(500) NULL
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_employee_delegations_dispatch_status'
        ) THEN
          ALTER TABLE "employee_delegations"
            ADD CONSTRAINT "chk_employee_delegations_dispatch_status"
            CHECK (
              "dispatch_status" IN (
                'pending_dispatch', 'dispatching', 'dispatched', 'dispatch_failed'
              )
            );
        END IF;
      END $$;
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_delegations_dispatch_status"
        ON "employee_delegations" ("dispatch_status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_delegations_dispatch_status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations"
        DROP CONSTRAINT IF EXISTS "chk_employee_delegations_dispatch_status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "dispatch_last_error"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "dispatched_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "node_run_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "orchestration_run_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_delegations" DROP COLUMN IF EXISTS "dispatch_status"`,
    );
  }
}
