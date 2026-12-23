import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R40-S1 · 员工目标与里程碑：两张表的唯一 DDL 事实源。
 *
 * ## 为什么是两张表
 *
 *   · `employee_goals` —— 跨天 / 跨会话长目标（状态 / 优先级 / 截止 / 进度 / 小结）；
 *   · `employee_goal_milestones` —— 目标下的里程碑 / 子任务项，进度由服务端按里程碑
 *     重算回写目标行。
 *
 * ## 列与索引口径
 *
 * 列名沿用本仓 camelCase 直落 PG 约定（实体属性名 = 库列名，先例 `user_credentials` /
 * `app_clients`）；值域用 varchar + CHECK 封闭（不用 PG enum）。
 *
 *   · `idx_employee_goals_employee`：目标列表按员工 + 状态过滤；
 *   · `idx_employee_goals_creator`：创建者视角的「我的目标」查询；
 *   · `idx_goal_milestones_goal`：详情按目标取里程碑并按 position 排序。
 *
 * up/down 全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆里程碑索引/表，再拆目标
 * 索引/表。存量零回填——本表只记录迁移上线后的目标动作。
 */
export class CreateEmployeeGoals1790000000258 implements MigrationInterface {
  name = "CreateEmployeeGoals1790000000258";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_goals" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employeeId" uuid NOT NULL
          REFERENCES "employee"("id") ON DELETE CASCADE,
        "title" varchar(200) NOT NULL,
        "objective" text NOT NULL,
        "status" varchar(20) NOT NULL DEFAULT 'active',
        "priority" varchar(16) NOT NULL DEFAULT 'normal',
        "dueAt" timestamptz NULL,
        "creatorUserId" integer NULL
          REFERENCES "users"("id") ON DELETE SET NULL,
        "creatorName" varchar(64) NULL,
        "progress" integer NOT NULL DEFAULT 0,
        "latestSummary" text NULL,
        "version" integer NOT NULL DEFAULT 1,
        "completedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_goals_status"
          CHECK ("status" IN ('active', 'waiting_user', 'paused', 'completed', 'cancelled')),
        CONSTRAINT "chk_employee_goals_priority"
          CHECK ("priority" IN ('low', 'normal', 'high', 'urgent'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_goals_employee"
        ON "employee_goals" ("employeeId", "status")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_goals_creator"
        ON "employee_goals" ("creatorUserId")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_goal_milestones" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "goalId" uuid NOT NULL
          REFERENCES "employee_goals"("id") ON DELETE CASCADE,
        "title" varchar(200) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "position" integer NOT NULL DEFAULT 0,
        "dueAt" timestamptz NULL,
        "note" text NULL,
        "completedAt" timestamptz NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_goal_milestones_status"
          CHECK ("status" IN ('pending', 'in_progress', 'done', 'skipped'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_goal_milestones_goal"
        ON "employee_goal_milestones" ("goalId", "position")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_goal_milestones_goal"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_goal_milestones"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_goals_creator"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_goals_employee"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_goals"`);
  }
}
