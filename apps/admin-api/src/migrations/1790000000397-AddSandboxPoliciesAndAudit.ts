import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W45-9（r78 K3）：沙箱姿态策略化与执行器沙箱审计回传面。
 *
 * 两张独立表：
 *  - `sandbox_policies`：按 `global / project / employee / capability` 粒度声明
 *    隔离模式、沙箱不可用时是否 fail-closed、文件面读写目录白名单、命令面黑名单、
 *    出站网络模式与主机白名单及内存/CPU 上限；运行时按 `capability > employee > project > global`
 *    合成最严交集策略。
 *  - `sandbox_audit_events`：接收并归档执行器或运行时回传的沙箱拦截/越界/降级/生效审计流水。
 *
 * 约定：
 *  - `updated_by` 为 `integer`（对齐全仓 `users.id` SERIAL 主键），不建级联删除外键，
 *    管理员离职不影响策略存续；
 *  - `sandbox_audit_events.policy_id` 不建级联删除外键，避免策略删除时丢失历史审计证据；
 *  - 索引仅在迁移 DDL 声明（实体不挂 `@Index`），避免 snake_case 物理列与 camelCase 属性
 *    触发 index-drift 假漂移；
 *  - `up` / `down` 全量幂等（IF [NOT] EXISTS），可重复执行与对称回滚。
 */
export class AddSandboxPoliciesAndAudit1790000000397 implements MigrationInterface {
  name = "AddSandboxPoliciesAndAudit1790000000397";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "sandbox_policies" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "scope_type" varchar(24) NOT NULL,
        "scope_id" uuid NULL,
        "name" varchar(120) NOT NULL,
        "mode" varchar(24) NOT NULL DEFAULT 'workspace_only',
        "fail_closed_when_unavailable" boolean NOT NULL DEFAULT true,
        "allowed_read_paths" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "allowed_write_paths" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "denied_commands" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "network_mode" varchar(24) NOT NULL DEFAULT 'none',
        "allowed_hosts" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "max_memory_mb" integer NULL,
        "max_cpu_seconds" integer NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "updated_by" integer NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_sandbox_policies" PRIMARY KEY ("id"),
        CONSTRAINT "chk_sandbox_policies_scope_type"
          CHECK ("scope_type" IN ('global', 'project', 'employee', 'capability')),
        CONSTRAINT "chk_sandbox_policies_scope_consistency"
          CHECK (
            ("scope_type" = 'global' AND "scope_id" IS NULL)
            OR ("scope_type" <> 'global' AND "scope_id" IS NOT NULL)
          ),
        CONSTRAINT "chk_sandbox_policies_mode"
          CHECK ("mode" IN ('strict_confined', 'workspace_only', 'standard', 'disabled')),
        CONSTRAINT "chk_sandbox_policies_network_mode"
          CHECK ("network_mode" IN ('none', 'allowlist', 'unrestricted')),
        CONSTRAINT "chk_sandbox_policies_max_memory_mb"
          CHECK ("max_memory_mb" IS NULL OR "max_memory_mb" > 0),
        CONSTRAINT "chk_sandbox_policies_max_cpu_seconds"
          CHECK ("max_cpu_seconds" IS NULL OR "max_cpu_seconds" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_sandbox_policies_scope"
        ON "sandbox_policies" ("scope_type", "scope_id")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_sandbox_policies_enabled_scope"
        ON "sandbox_policies" ("enabled", "scope_type", "scope_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "sandbox_audit_events" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "execution_id" uuid NULL,
        "session_id" uuid NULL,
        "executor_id" uuid NULL,
        "employee_id" uuid NULL,
        "policy_id" uuid NULL,
        "event_kind" varchar(32) NOT NULL,
        "target" varchar(500) NOT NULL,
        "action" varchar(16) NOT NULL,
        "details" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "occurred_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_sandbox_audit_events" PRIMARY KEY ("id"),
        CONSTRAINT "chk_sandbox_audit_events_event_kind"
          CHECK ("event_kind" IN (
            'fs_denied',
            'cmd_denied',
            'net_denied',
            'sandbox_unavailable',
            'policy_applied'
          )),
        CONSTRAINT "chk_sandbox_audit_events_action"
          CHECK ("action" IN ('blocked', 'warned', 'allowed'))
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_sandbox_audit_events_occurred_at"
        ON "sandbox_audit_events" ("occurred_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_sandbox_audit_events_kind_action"
        ON "sandbox_audit_events" ("event_kind", "action", "occurred_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_sandbox_audit_events_executor_id"
        ON "sandbox_audit_events" ("executor_id", "occurred_at" DESC)
        WHERE "executor_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_sandbox_audit_events_employee_id"
        ON "sandbox_audit_events" ("employee_id", "occurred_at" DESC)
        WHERE "employee_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_sandbox_audit_events_execution_id"
        ON "sandbox_audit_events" ("execution_id")
        WHERE "execution_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_sandbox_audit_events_policy_id"
        ON "sandbox_audit_events" ("policy_id")
        WHERE "policy_id" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_sandbox_audit_events_policy_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_sandbox_audit_events_execution_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_sandbox_audit_events_employee_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_sandbox_audit_events_executor_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_sandbox_audit_events_kind_action"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_sandbox_audit_events_occurred_at"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "sandbox_audit_events"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_sandbox_policies_enabled_scope"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_sandbox_policies_scope"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "sandbox_policies"`);
  }
}
