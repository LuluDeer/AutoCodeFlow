import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W41 Slice D（r77 D-1 / D-3）：补齐企业成本分摊所需的两项持久化基础：
 *
 * 1. `users."department"`（`varchar(128) NULL`）：
 *    真实部门/团队归属维度。此前 `groupBy=team` 只能重复按 `projectId` 归组，
 *    无法表达跨项目团队的真实部门归因。存量行保持 NULL（查询侧归入 `unassigned` /
 *    「未分组」），不做臆测回填。
 *
 * 2. `cost_attribution_snapshots`：
 *    月度冻结成本分摊报表快照（按 `(periodMonth, groupBy)` 唯一）。每月定时任务
 *    或管理员手工触发时将对应自然月的分摊结果（含网关与 Agent 步骤对账汇总及
 *    `amountIsLowerBound` 下界标记）持久化，确保历史账期可追溯、不随后续调价
 *    或成员调整漂移。
 *
 * 幂等与对称：`up()` 全量 `IF NOT EXISTS`，`down()` 对称移除新建表与新增列。
 */
export class AddUserDepartmentAndCostSnapshots1790000000378 implements MigrationInterface {
  name = "AddUserDepartmentAndCostSnapshots1790000000378";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "department" varchar(128) NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "cost_attribution_snapshots" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "periodMonth" varchar(7) NOT NULL,
        "groupBy" varchar(32) NOT NULL,
        "payload" jsonb NOT NULL,
        "amountIsLowerBound" boolean NOT NULL DEFAULT false,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_cost_attribution_snapshots" PRIMARY KEY ("id"),
        CONSTRAINT "uq_cost_attribution_snapshots_period_group" UNIQUE ("periodMonth", "groupBy")
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TABLE IF EXISTS "cost_attribution_snapshots"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "department"`,
    );
  }
}
