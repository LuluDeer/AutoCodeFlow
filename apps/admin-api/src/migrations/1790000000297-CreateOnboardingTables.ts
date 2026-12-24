import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W6-3：入职模板与实例清单（迁移 297，见 docs/PLAN-CLAIMS.md 时间戳分配表）。
 *
 * 两张表：
 *  - `onboarding_templates`：HR / 主管维护的入职模板（账号、设备、培训、导师、
 *    试用期目标等清单项），`items` JSONB 存 [{key,title,description,ownerRole,
 *    dueOffsetDays}]，`enabled` 控制是否可被非管理员读取与实例化；
 *  - `onboarding_runs`：给新员工实例化的清单，创建时复制模板项并补
 *    done / doneAt / note / dueAt（按 `dueOffsetDays` 由 startedAt 推算）。
 *
 * 列口径：camelCase 直落 PG（本仓唯一落库约定，实体属性名 = 库列名）。
 * 归属口径：`employeeUserId` / `managerUserId` / `createdByUserId` 存
 * varchar(64)（与 users.id 同值，兼容未来机器主体），读写一律按当前 JWT 用户
 * 过滤隔离。
 *
 * 并发 / 越权兜底：
 *  - `chk_onboarding_runs_status` 封闭实例状态值域（active/completed/cancelled）；
 *  - `fk_onboarding_runs_template` ON DELETE RESTRICT：已有实例的模板不可删
 *    （服务层同时预检并返回 409，FK 是库级兜底）。
 *
 * 幂等：up/down 全部 IF [NOT] EXISTS；down 逆序先拆索引再拆表（先 runs 后
 * templates，避免 FK 依赖阻塞回滚）。
 */
export class CreateOnboardingTables1790000000297 implements MigrationInterface {
  name = "CreateOnboardingTables1790000000297";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "onboarding_templates" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(100) NOT NULL,
        "description" text NULL,
        "department" varchar(64) NULL,
        "roleKey" varchar(64) NULL,
        "items" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "enabled" boolean NOT NULL DEFAULT true,
        "createdByUserId" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_onboarding_templates_enabled_department"
        ON "onboarding_templates" ("enabled", "department")
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "onboarding_runs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "templateId" uuid NOT NULL,
        "employeeUserId" varchar(64) NOT NULL,
        "managerUserId" varchar(64) NULL,
        "status" varchar(16) NOT NULL DEFAULT 'active',
        "startedAt" timestamptz NOT NULL DEFAULT now(),
        "dueAt" timestamptz NULL,
        "items" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "completedAt" timestamptz NULL,
        "createdByUserId" varchar(64) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_onboarding_runs_status"
          CHECK ("status" IN ('active', 'completed', 'cancelled')),
        CONSTRAINT "fk_onboarding_runs_template"
          FOREIGN KEY ("templateId") REFERENCES "onboarding_templates" ("id")
          ON DELETE RESTRICT
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_onboarding_runs_employee_status"
        ON "onboarding_runs" ("employeeUserId", "status")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_onboarding_runs_manager_status"
        ON "onboarding_runs" ("managerUserId", "status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_onboarding_runs_manager_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_onboarding_runs_employee_status"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "onboarding_runs"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_onboarding_templates_enabled_department"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "onboarding_templates"`);
  }
}
