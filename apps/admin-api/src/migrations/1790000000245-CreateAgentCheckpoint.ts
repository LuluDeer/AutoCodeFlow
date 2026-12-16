import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 检查点 / 汇合裁决 / 人工干预（`docs/PLAN-CLAIMS.md` 迁移时间戳分配表 245 预留项，
 * P4-A / ADR-049）。类名沿用 PLAN-CLAIMS 预留名 CreateAgentCheckpoint。
 *
 * `agent_checkpoint` 是一等持久化事实（(run_id, attempt, seq) 唯一），与
 * node_run.checkpoint_seq 同事务提交；`merge_decision` 只引用既有
 * `employee_decision(id)`（ON DELETE SET NULL），不复制裁决引擎；
 * `orchestration_intervention` 记录 pause/retry/reassign/takeover 的前后状态。
 * 全部为新建表，零回填，不 ALTER 任何既有表。
 *
 * up/down 全部 IF [NOT] EXISTS，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateAgentCheckpoint1790000000245 implements MigrationInterface {
  name = "CreateAgentCheckpoint1790000000245";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_checkpoint" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "run_id" uuid NOT NULL REFERENCES "agent_run"("id") ON DELETE CASCADE,
        "node_run_id" uuid NOT NULL REFERENCES "orchestration_node_run"("id") ON DELETE CASCADE,
        "seq" int NOT NULL CHECK ("seq" > 0),
        "attempt" int NOT NULL CHECK ("attempt" >= 1),
        "kind" varchar(24) NOT NULL,
        "cursor" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "event_seq" int NULL,
        "lease_fencing_token" bigint NULL,
        "budget_reserved_ru" numeric(18,4) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_checkpoint_kind" CHECK ("kind" IN
          ('before_tool','after_tool','await_approval','node_done','node_failed')),
        CONSTRAINT "chk_checkpoint_cursor" CHECK (jsonb_typeof("cursor") = 'object'),
        CONSTRAINT "uq_checkpoint" UNIQUE ("run_id","attempt","seq")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_checkpoint_node"
        ON "agent_checkpoint" ("node_run_id","seq" DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "merge_decision" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "run_id" uuid NOT NULL REFERENCES "orchestration_run"("id"),
        "node_run_id" uuid NOT NULL REFERENCES "orchestration_node_run"("id"),
        "join_policy" varchar(8) NOT NULL CHECK ("join_policy" IN ('all','any','brain')),
        "branch_results" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "decision_id" uuid NULL REFERENCES "employee_decision"("id") ON DELETE SET NULL,
        "chosen" varchar(128) NULL,
        "rationale" text NULL,
        "decided_by" varchar(16) NULL CHECK ("decided_by" IN ('brain','human','manager') OR "decided_by" IS NULL),
        "policy_version" varchar(64) NULL,
        "sla_at" timestamptz NULL,
        "status" varchar(16) NOT NULL DEFAULT 'proposed',
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "decided_at" timestamptz NULL,
        CONSTRAINT "chk_merge_status" CHECK ("status" IN ('proposed','decided','applied','superseded','cancelled')),
        CONSTRAINT "chk_merge_decided_fields" CHECK (
          "status" NOT IN ('decided','applied') OR
          ("chosen" IS NOT NULL AND length(btrim("rationale")) > 0
            AND "decided_by" IS NOT NULL AND "policy_version" IS NOT NULL)
        )
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_merge_node_run" ON "merge_decision" ("node_run_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "orchestration_intervention" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "run_id" uuid NOT NULL REFERENCES "orchestration_run"("id"),
        "node_run_id" uuid NULL REFERENCES "orchestration_node_run"("id"),
        "action" varchar(16) NOT NULL,
        "actor_user_id" int NOT NULL,
        "actor_employee_id" uuid NULL,
        "from_employee_id" uuid NULL,
        "to_employee_id" uuid NULL,
        "reason" text NOT NULL CHECK (length(btrim("reason")) > 0),
        "idempotency_key" varchar(256) NOT NULL,
        "before_state" varchar(16) NOT NULL,
        "after_state" varchar(16) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_orch_intervention_action" CHECK ("action" IN
          ('pause','resume','retry','reassign','takeover','cancel'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_intervention_idem"
        ON "orchestration_intervention" ("idempotency_key")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_orch_intervention_run"
        ON "orchestration_intervention" ("run_id","created_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_orch_intervention_run"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_orch_intervention_idem"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_merge_node_run"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_checkpoint_node"`);
    await queryRunner.query(
      `DROP TABLE IF EXISTS "orchestration_intervention"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "merge_decision"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_checkpoint"`);
  }
}
