import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 编排图定义（`docs/PLAN-CLAIMS.md` 迁移时间戳分配表 243 预留项，P4-A / ADR-050）。
 *
 * 事实源是三张新表：`orchestration_graph`（图版本 + dedupe_key）、
 * `orchestration_node`（七类节点 + join_policy + 图内唯一 node_key）、
 * `orchestration_edge`（显式边，branch_key / condition；成环由写入面 Kahn 校验，
 * 不在单表 CHECK 表达）。全部为新建表，零回填，不 ALTER 任何既有表
 * （尤其 `tasks` / `task_executions`）。
 *
 * up/down 全部 IF [NOT] EXISTS，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateOrchestrationGraph1790000000243 implements MigrationInterface {
  name = "CreateOrchestrationGraph1790000000243";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "orchestration_graph" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar(128) NOT NULL,
        "version" int NOT NULL CHECK ("version" >= 1),
        "owner_employee_id" uuid NOT NULL,
        "spec" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "status" varchar(16) NOT NULL DEFAULT 'active',
        "dedupe_key" varchar(256) NOT NULL,
        "created_by" int NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_orch_graph_status" CHECK ("status" IN ('active','archived')),
        CONSTRAINT "chk_orch_graph_spec" CHECK (jsonb_typeof("spec") = 'object')
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_graph_dedupe"
        ON "orchestration_graph" ("dedupe_key")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_orch_graph_owner"
        ON "orchestration_graph" ("owner_employee_id","status")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "orchestration_node" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "graph_id" uuid NOT NULL REFERENCES "orchestration_graph"("id") ON DELETE CASCADE,
        "node_key" varchar(64) NOT NULL,
        "node_type" varchar(24) NOT NULL,
        "join_policy" varchar(8) NULL,
        "config" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "sla_ms" int NULL CHECK ("sla_ms" IS NULL OR "sla_ms" > 0),
        "max_attempts" int NOT NULL DEFAULT 1 CHECK ("max_attempts" BETWEEN 1 AND 5),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_orch_node_type" CHECK ("node_type" IN
          ('agent_run','employee_node','human_approval','script','sop','wait_event','merge_decision')),
        CONSTRAINT "chk_orch_node_join" CHECK (
          "join_policy" IS NULL OR
          ("join_policy" IN ('all','any','brain') AND "node_type" IN ('employee_node','merge_decision'))
        ),
        CONSTRAINT "uq_orch_node_key" UNIQUE ("graph_id","node_key")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "orchestration_edge" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "graph_id" uuid NOT NULL REFERENCES "orchestration_graph"("id") ON DELETE CASCADE,
        "from_node_id" uuid NOT NULL REFERENCES "orchestration_node"("id") ON DELETE CASCADE,
        "to_node_id" uuid NOT NULL REFERENCES "orchestration_node"("id") ON DELETE CASCADE,
        "branch_key" varchar(64) NULL,
        "condition" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_orch_edge_no_self" CHECK ("from_node_id" <> "to_node_id"),
        CONSTRAINT "chk_orch_edge_cond" CHECK (jsonb_typeof("condition") = 'object')
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_edge_branch" ON "orchestration_edge"
        ("graph_id","from_node_id","to_node_id", COALESCE("branch_key", ''::varchar))
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_orch_edge_to" ON "orchestration_edge" ("to_node_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_orch_edge_to"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_orch_edge_branch"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_orch_graph_owner"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_orch_graph_dedupe"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "orchestration_edge"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "orchestration_node"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "orchestration_graph"`);
  }
}
