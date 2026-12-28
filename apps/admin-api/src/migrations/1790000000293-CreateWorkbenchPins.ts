import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W5-6：个人工作台置顶快捷入口表（`workbench_pins`，时间戳 293 见
 * `docs/PLAN-CLAIMS.md` 迁移时间戳分配表）。
 *
 * 一行 = 当前用户置顶的一个快捷入口，可指向任务 / 任务模板 / 站内安全页面：
 *  - `userId` 归属用户 id（`users.id`，integer），读 / 改 / 删一律按它过滤隔离；
 *  - `targetType` 值域 `task | task_template | page`（CHECK 约束，代码白名单同口径）；
 *  - `targetRef` 对 task / template 为 uuid，对 page 为站内纯路径（最长 128）；
 *  - `title` 可空；`sortOrder` 排序序号，越小越靠前。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 *
 * 并发兜底：唯一索引 `uq_workbench_pins_user_target` 从库级硬性保证同一用户
 * 对同一 `(targetType, targetRef)` 只能置顶一次（重复 pin 由服务层幂等返回）。
 *
 * 幂等：up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateWorkbenchPins1790000000293 implements MigrationInterface {
  name = "CreateWorkbenchPins1790000000293";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "workbench_pins" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "userId" integer NOT NULL,
        "targetType" varchar(32) NOT NULL,
        "targetRef" varchar(128) NOT NULL,
        "title" varchar(128) NULL,
        "sortOrder" integer NOT NULL DEFAULT 0,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_workbench_pins_target_type"
          CHECK ("targetType" IN ('task', 'task_template', 'page'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_workbench_pins_user_sort"
        ON "workbench_pins" ("userId", "sortOrder")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_workbench_pins_user_target"
        ON "workbench_pins" ("userId", "targetType", "targetRef")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_workbench_pins_user_target"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_workbench_pins_user_sort"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "workbench_pins"`);
  }
}
