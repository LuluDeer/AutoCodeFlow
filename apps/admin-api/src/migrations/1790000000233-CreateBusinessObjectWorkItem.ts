import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * P2-A · 业务对象与工作项（任务书 `employee-business-object-lease-p2-tasks.md` §2）。
 *
 * DDL 逐字采用任务书 §2：`business_object` 承载对象身份/归属/ACL/乐观锁
 * `version`；`work_item` 承载员工工作项与状态机，`business_object_id` 必填，
 * `blocked`/`escalated` 由 CHECK 强制必须有 `sla_at`。
 *
 * `dedupe_key` 用部分唯一索引 `(employee_id, dedupe_key) WHERE dedupe_key IS NOT
 * NULL`：NULL 不参与幂等，并发重复触发由该唯一索引仲裁。索引只在迁移声明，
 * 实体不挂 `@Index`（与 employee-clone.entity.ts 同款取舍，避免 index-drift
 * 守卫把「属性路径 vs 物理列名」误判成漂移）。
 *
 * up/down 均可重复执行；down 逆序先删索引再删表。
 */
export class CreateBusinessObjectWorkItem1790000000233 implements MigrationInterface {
  name = "CreateBusinessObjectWorkItem1790000000233";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "business_object" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "object_type" varchar(32) NOT NULL,
        "external_ref" varchar(128) NOT NULL,
        "name" varchar(256) NOT NULL,
        "owner_user_id" int NULL,
        "acl_scope" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "version" int NOT NULL DEFAULT 1,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_business_object_type" CHECK (object_type IN
          ('customer','order','ticket','project','custom','internal')),
        CONSTRAINT "chk_business_object_version" CHECK (version >= 1)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_business_object_type_ref"
        ON "business_object" ("object_type", "external_ref")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "work_item" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
        "clone_id" uuid NULL REFERENCES "employee_clone"("id") ON DELETE SET NULL,
        "business_object_id" uuid NOT NULL REFERENCES "business_object"("id") ON DELETE RESTRICT,
        "parent_work_item_id" uuid NULL REFERENCES "work_item"("id") ON DELETE SET NULL,
        "employee_version_id" uuid NULL REFERENCES "employee_version"("id") ON DELETE SET NULL,
        "policy_version" varchar(64) NULL,
        "source" varchar(16) NOT NULL DEFAULT 'human',
        "state" varchar(16) NOT NULL DEFAULT 'created',
        "acceptance_criteria" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "priority" int NOT NULL DEFAULT 0,
        "dedupe_key" varchar(255) NULL,
        "due_at" timestamptz NULL,
        "sla_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_work_item_source" CHECK (source IN
          ('human','trigger','parent','peer')),
        CONSTRAINT "chk_work_item_state" CHECK (state IN
          ('created','assigned','running','blocked','escalated','done','failed','cancelled')),
        CONSTRAINT "chk_work_item_sla" CHECK
          (state NOT IN ('blocked','escalated') OR sla_at IS NOT NULL)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_work_item_employee_dedupe"
        ON "work_item" ("employee_id", "dedupe_key") WHERE dedupe_key IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_work_item_object"
        ON "work_item" ("business_object_id", "state")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_work_item_clone"
        ON "work_item" ("clone_id", "created_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_work_item_clone"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_work_item_object"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_work_item_employee_dedupe"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "work_item"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_business_object_type_ref"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "business_object"`);
  }
}
