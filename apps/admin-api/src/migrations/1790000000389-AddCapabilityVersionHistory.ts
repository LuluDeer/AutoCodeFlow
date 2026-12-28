import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * W44-11（r78 K2）：能力 / 技能包安装版本历史、配置快照与回滚账本（迁移 389）。
 *
 * ## 事实源与表结构
 *
 * 1. `capability_installations.configSnapshot`：在安装行上保存当前生效的配置/参数快照
 *    （默认 `'{}'::jsonb`），使安装/升级/回滚都能围绕同一份结构化配置闭环恢复。
 * 2. `capability_installation_revisions`：每次安装、升级、配置更新与回滚追加一行不可变
 *    修订记录（append-only）：
 *    - `installation_id`（外键 `ON DELETE CASCADE`）+ `revision_no` 唯一索引，保证同一
 *      安装实例的修订号严格单调、并发安全；
 *    - `action` 由 CHECK 约束封闭在 `'install' | 'upgrade' | 'rollback' | 'config_update'`；
 *    - `actor_user_id` 采用 `varchar(64) NULL`（与 `approval_policy_snapshots.actorUserId` /
 *      `employee_appointments.operator_id` 同口径）：本仓 `users.id` 为整型而非 uuid，
 *      同时兼容整型用户 ID 与 UUID 主体，避免真 PG 写入时报 `22P02`。
 *
 * ## 幂等与可回滚
 *
 * up 全部使用 `IF NOT EXISTS`（不用 `CONCURRENTLY`，TypeORM 迁移在事务内执行）；
 * down 严格逆序先拆索引、再拆表、最后拆列，全部 `IF EXISTS`，可重复执行。
 */
export class AddCapabilityVersionHistory1790000000389 implements MigrationInterface {
  name = "AddCapabilityVersionHistory1790000000389";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "capability_installations"
      ADD COLUMN IF NOT EXISTS "configSnapshot" jsonb NOT NULL DEFAULT '{}'::jsonb
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "capability_installation_revisions" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "installation_id" uuid NOT NULL,
        "capability_id" uuid NOT NULL,
        "revision_no" integer NOT NULL,
        "version" varchar(64) NOT NULL,
        "action" varchar(32) NOT NULL,
        "config_snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "change_note" varchar(500) NULL,
        "actor_user_id" varchar(64) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_capability_installation_revisions" PRIMARY KEY ("id"),
        CONSTRAINT "fk_capability_installation_revisions_installation"
          FOREIGN KEY ("installation_id") REFERENCES "capability_installations"("id") ON DELETE CASCADE,
        CONSTRAINT "chk_capability_installation_revisions_action"
          CHECK ("action" IN ('install', 'upgrade', 'rollback', 'config_update'))
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_capability_installation_revisions_inst_rev"
        ON "capability_installation_revisions" ("installation_id", "revision_no")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_capability_installation_revisions_installation_id"
        ON "capability_installation_revisions" ("installation_id", "revision_no" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_capability_installation_revisions_installation_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_capability_installation_revisions_inst_rev"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "capability_installation_revisions"`,
    );
    await queryRunner.query(
      `ALTER TABLE "capability_installations" DROP COLUMN IF EXISTS "configSnapshot"`,
    );
  }
}
