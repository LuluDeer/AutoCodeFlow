import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 编排运行与节点实例（`docs/PLAN-CLAIMS.md` 迁移时间戳分配表 244 预留项，P4-A / ADR-050）。
 *
 * `orchestration_run` 锁 graph_version 与 idempotency_key；
 * `orchestration_node_run` 是节点实例事实源（attempt / sla_at / checkpoint_seq /
 * 双唯一 dedupe）；`employee_node` 存员工/分身绑定与授权快照；
 * `agent_run` 存 agent 节点运行，session_id / thread_id 允许为空。
 * 全部为新建表，零回填，不 ALTER 任何既有表。
 *
 * up/down 全部 IF [NOT] EXISTS，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateOrchestrationRun1790000000244 implements MigrationInterface {
  name = "CreateOrchestrationRun1790000000244";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "orchestration_run" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "graph_id" uuid NOT NULL REFERENCES "orchestration_graph"("id"),
        "graph_version" int NOT NULL CHECK ("graph_version" >= 1),
        "root_work_item_id" uuid NOT NULL,
        "trace_id" varchar(128) NOT NULL,
        "state" varchar(16) NOT NULL DEFAULT 'created',
        "idempotency_key" varchar(256) NOT NULL,
        "context_snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "started_at" timestamptz NULL,
        "finished_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_orch_run_state" CHECK ("state" IN
          ('created','running','paused','blocked','succeeded','failed','cancelled')),
        CONSTRAINT "chk_orch_run_ctx" CHECK (jsonb_typeof("context_snapshot") = 'object')
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_run_idem" ON "orchestration_run" ("idempotency_key")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_orch_run_trace" ON "orchestration_run" ("trace_id","created_at")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_orch_run_state" ON "orchestration_run" ("state","created_at")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "orchestration_node_run" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "run_id" uuid NOT NULL REFERENCES "orchestration_run"("id") ON DELETE CASCADE,
        "node_id" uuid NOT NULL REFERENCES "orchestration_node"("id"),
        "state" varchar(16) NOT NULL DEFAULT 'created',
        "attempt" int NOT NULL DEFAULT 1 CHECK ("attempt" >= 1),
        "join_policy" varchar(8) NULL,
        "assigned_employee_id" uuid NULL,
        "assigned_clone_id" uuid NULL,
        "owner_user_id" int NULL,
        "input_snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "result" jsonb NULL,
        "checkpoint_seq" int NOT NULL DEFAULT 0 CHECK ("checkpoint_seq" >= 0),
        "budget_allocation_id" uuid NULL,
        "dedupe_key" varchar(256) NOT NULL,
        "sla_at" timestamptz NULL,
        "started_at" timestamptz NULL,
        "finished_at" timestamptz NULL,
        CONSTRAINT "chk_orch_node_run_state" CHECK ("state" IN
          ('created','queued','running','blocked','escalated','succeeded','failed','cancelled','taken_over')),
        CONSTRAINT "chk_orch_node_run_sla" CHECK (
          "state" NOT IN ('blocked','escalated') OR "sla_at" IS NOT NULL
        )
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_node_run_attempt"
        ON "orchestration_node_run" ("run_id","node_id","attempt")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_node_run_dedupe"
        ON "orchestration_node_run" ("run_id","dedupe_key")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_orch_node_run_state"
        ON "orchestration_node_run" ("run_id","state")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_node" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "node_id" uuid NOT NULL REFERENCES "orchestration_node"("id") ON DELETE CASCADE,
        "employee_id" uuid NOT NULL,
        "clone_id" uuid NULL,
        "owner_user_id" int NULL,
        "grant_snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "policy_version" varchar(64) NOT NULL,
        "manager_employee_id" uuid NULL,
        "human_owner_user_id" int NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_employee_node_grant" CHECK (jsonb_typeof("grant_snapshot") = 'object')
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_node_binding"
        ON "employee_node" ("node_id","employee_id", COALESCE("clone_id"::text, ''))
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_run" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "node_run_id" uuid NOT NULL REFERENCES "orchestration_node_run"("id") ON DELETE CASCADE,
        "work_item_id" uuid NOT NULL,
        "employee_id" uuid NOT NULL,
        "clone_id" uuid NULL,
        "session_id" uuid NULL,
        "thread_id" uuid NULL,
        "attempt" int NOT NULL CHECK ("attempt" >= 1),
        "state" varchar(16) NOT NULL DEFAULT 'created',
        "idempotency_key" varchar(256) NOT NULL,
        "input_snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "output" jsonb NULL,
        "checkpoint_seq" int NOT NULL DEFAULT 0 CHECK ("checkpoint_seq" >= 0),
        "error_code" varchar(64) NULL,
        "started_at" timestamptz NULL,
        "finished_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_agent_run_state" CHECK ("state" IN
          ('created','running','paused','succeeded','failed','cancelled')),
        CONSTRAINT "chk_agent_run_snapshot" CHECK (jsonb_typeof("input_snapshot") = 'object')
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_run_idem" ON "agent_run" ("idempotency_key")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_run_attempt" ON "agent_run" ("node_run_id","attempt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_agent_run_session" ON "agent_run" ("session_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_agent_run_session"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_agent_run_attempt"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_agent_run_idem"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_employee_node_binding"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_orch_node_run_state"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_orch_node_run_dedupe"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_orch_node_run_attempt"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_orch_run_state"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_orch_run_trace"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_orch_run_idem"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_run"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_node"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "orchestration_node_run"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "orchestration_run"`);
  }
}
