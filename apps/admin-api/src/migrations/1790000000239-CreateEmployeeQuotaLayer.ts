import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Phase 2 · 三层配额（user / employee / node）的配置层
 * （`docs/plan/employee-quota-layers-p2-tasks.md` §1，时间戳 239 已在
 * PLAN-CLAIMS 预留）。
 *
 * 一行 = 某一层对象的配额规则集；`scope` 封闭为 user / employee / node，
 * `scope_id` 按 scope 分别存 `users.id` 十进制串、`employee.id` uuid、
 * `node.id` uuid。`rules` 复用 v1 的 `{dailyRuns?, monthlyRuns?, maxActive?}`
 * 三键形状，运行期由 `parseQuota` 做防御性解析。
 *
 * 本迁移建表并补 `agent_thread(node_id)` 索引（node 层用量聚合查询），
 * 存量零回填；同 `(scope, scope_id)` 唯一。up/down 全部 `IF [NOT] EXISTS`，
 * 可重复执行；down 逆序拆索引再拆表。
 */
export class CreateEmployeeQuotaLayer1790000000239 implements MigrationInterface {
  name = "CreateEmployeeQuotaLayer1790000000239";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_quota_layer" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "scope" varchar(16) NOT NULL,
        "scope_id" varchar(128) NOT NULL,
        "rules" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_quota_scope"
          CHECK ("scope" IN ('user','employee','node')),
        CONSTRAINT "chk_employee_quota_rules_object"
          CHECK (jsonb_typeof("rules") = 'object')
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_quota_layer_scope_id"
        ON "employee_quota_layer" ("scope", "scope_id")
    `);
    // node 层每次 startSession 都要按 node_id 聚合 agent_thread；与配额层
    // 同一条迁移补索引，避免 Phase 2 node 维度查询走全表扫描。
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_thread_node"
        ON "agent_thread" ("node_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_agent_thread_node"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_employee_quota_layer_scope_id"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_quota_layer"`);
  }
}
