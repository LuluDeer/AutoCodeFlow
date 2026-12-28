import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 数字员工受控自进化提案表 `employee_evolution_proposals` 与反思显著性状态表
 * `employee_reflection_states`。
 *
 * 治理原则：
 *  - 反思与批准流程永不静默修改线上已发布版本（`employee_version.status='published'`）
 *    或员工当前版本指针（`employee.current_version_id`）；
 *  - 批准提案仅暂存新草稿资产（`employee_version` 草稿或 `sops` 草稿）并在
 *    `staged_asset_id` 留下血缘回链；
 *  - `resolved_by_user_id` 使用 `varchar(64)` 存储 `String(user.id)`（本仓 `users.id`
 *    为 integer，同时兼容 UUID 形态主体标识，与 `agent_feedback` / `config_promotion_bundles`
 *    一致，避免整数用户 ID 写入 `uuid` 列触发 PG 22P02）；
 *  - 全部索引由本迁移 DDL 声明（实体类不重复挂 `@Index`，对齐 `check-index-drift` 守卫）；
 *  - `up` / `down` 严格幂等且对称（`IF [NOT] EXISTS`，先拆索引再拆表，不用 `CONCURRENTLY`）。
 */
export class AddEmployeeEvolutionProposals1790000000419 implements MigrationInterface {
  name = "AddEmployeeEvolutionProposals1790000000419";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_evolution_proposals" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'draft',
        "proposal_type" varchar(32) NOT NULL,
        "title" varchar(200) NOT NULL,
        "rationale" text NOT NULL,
        "patch_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "evidence_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "source" varchar(16) NOT NULL DEFAULT 'reflection',
        "staged_asset_id" uuid NULL,
        "resolved_by_user_id" varchar(64) NULL,
        "resolved_at" timestamptz NULL,
        "resolution_note" text NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_evolution_proposals_status"
          CHECK ("status" IN ('draft', 'approved', 'rejected', 'superseded')),
        CONSTRAINT "chk_employee_evolution_proposals_type"
          CHECK ("proposal_type" IN ('append_lesson', 'refine_constraint', 'graduate_to_sop')),
        CONSTRAINT "chk_employee_evolution_proposals_source"
          CHECK ("source" IN ('reflection', 'manual')),
        CONSTRAINT "chk_employee_evolution_proposals_patch_object"
          CHECK (jsonb_typeof("patch_json") = 'object'),
        CONSTRAINT "chk_employee_evolution_proposals_evidence_array"
          CHECK (jsonb_typeof("evidence_json") = 'array')
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_evolution_proposals_emp_status_created"
        ON "employee_evolution_proposals" ("employee_id", "status", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_evolution_proposals_emp_type_created"
        ON "employee_evolution_proposals" ("employee_id", "proposal_type", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_evolution_proposals_staged_asset"
        ON "employee_evolution_proposals" ("staged_asset_id")
        WHERE "staged_asset_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_reflection_states" (
        "employee_id" uuid PRIMARY KEY,
        "salience_score" double precision NOT NULL DEFAULT 0,
        "failure_count" integer NOT NULL DEFAULT 0,
        "rejection_count" integer NOT NULL DEFAULT 0,
        "negative_feedback_count" integer NOT NULL DEFAULT 0,
        "last_reflected_at" timestamptz NULL,
        "cooldown_until" timestamptz NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_reflection_states_salience_nonneg"
          CHECK ("salience_score" >= 0),
        CONSTRAINT "chk_employee_reflection_states_failure_nonneg"
          CHECK ("failure_count" >= 0),
        CONSTRAINT "chk_employee_reflection_states_rejection_nonneg"
          CHECK ("rejection_count" >= 0),
        CONSTRAINT "chk_employee_reflection_states_neg_feedback_nonneg"
          CHECK ("negative_feedback_count" >= 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_reflection_states_salience"
        ON "employee_reflection_states" ("salience_score" DESC, "updated_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_reflection_states_salience"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "employee_reflection_states"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_evolution_proposals_staged_asset"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_evolution_proposals_emp_type_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_evolution_proposals_emp_status_created"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "employee_evolution_proposals"`,
    );
  }
}
