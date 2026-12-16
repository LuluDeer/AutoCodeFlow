import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 跨 run trace span（`docs/PLAN-CLAIMS.md` 迁移时间戳分配表 246 预留项，P4-A / ADR-052）。
 *
 * `orchestration_trace_span` 与 ADR-048 的 correlation_id 对齐：一条业务请求
 * 一条可查时间线；span 词表固定十类，(trace_id, span_id) 唯一。payload 只写
 * 脱敏结构化事实，不改 principal_id 语义。全部为新建表，零回填，
 * 不 ALTER 任何既有表。
 *
 * up/down 全部 IF [NOT] EXISTS，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateOrchestrationTraceSpan1790000000246 implements MigrationInterface {
  name = "CreateOrchestrationTraceSpan1790000000246";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "orchestration_trace_span" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "trace_id" varchar(128) NOT NULL,
        "span_id" varchar(64) NOT NULL,
        "parent_span_id" varchar(64) NULL,
        "run_id" uuid NULL REFERENCES "orchestration_run"("id"),
        "node_run_id" uuid NULL,
        "agent_run_id" uuid NULL,
        "session_id" uuid NULL,
        "work_item_id" uuid NULL,
        "employee_id" uuid NULL,
        "clone_id" uuid NULL,
        "principal_id" int NULL,
        "brain_version" varchar(64) NULL,
        "manager_employee_id" uuid NULL,
        "human_owner_user_id" int NULL,
        "kind" varchar(32) NOT NULL,
        "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "correlation_id" uuid NULL,
        "started_at" timestamptz NOT NULL DEFAULT now(),
        "ended_at" timestamptz NULL,
        CONSTRAINT "chk_trace_kind" CHECK ("kind" IN
          ('graph.start','fork','node.start','tool.call','checkpoint.write',
           'decision','join','intervention','node.end','graph.end')),
        CONSTRAINT "chk_trace_payload" CHECK (jsonb_typeof("payload") = 'object'),
        CONSTRAINT "uq_trace_span" UNIQUE ("trace_id","span_id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_trace_time"
        ON "orchestration_trace_span" ("trace_id","started_at","id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_trace_run"
        ON "orchestration_trace_span" ("run_id","started_at")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_trace_correlation"
        ON "orchestration_trace_span" ("correlation_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_trace_correlation"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_trace_run"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_trace_time"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "orchestration_trace_span"`);
  }
}
