import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * A2A 任务句柄表 `a2a_task`（`docs/PLAN-CLAIMS.md` 迁移时间戳分配表 249，
 * R38 P0-1 入站委派契约）。
 *
 * ## 这张表只做映射，不做引擎
 *
 * 一行 = 「外部 taskId → 既有内部事实」。派发、重试、审计**全部**沿用既有实现
 * （`EmployeeDeskService.startSession` / `agent_session` / `AgentEventStreamService`
 * / `work_item` 冻结状态机 / `AuditService`）——ADR-050 红线。故这里没有
 * `state` 列：对外状态由 `work_item.state` + `agent_session.status` 派生。
 *
 * ## 幂等（§5.3「同幂等键不得产生两条任务」）
 *
 * `uq_a2a_task_caller_idempotency (caller_api_key_id, idempotency_key)` 是
 * **DB 层判据**：并发重复受理由它仲裁，23505 后回读胜者。前缀带
 * `caller_api_key_id` 的理由是不同集成方各自发号，不该互相撞键
 * （与 `uq_work_item_employee_dedupe` 的「按作用域」口径一致）。
 *
 * ## 外键口径
 *
 * `employee_id` / `work_item_id` 用 `RESTRICT`（与 `work_item.business_object_id`
 * 同款）：句柄是外部承诺的引用，底层行被删会造成「外部句柄悬空」——宁可在删员工时
 * 被拦住，也不静默丢外部可观测性。会话/线程列允许为空（派发前、或派发失败）。
 *
 * 幂等：全部 `IF [NOT] EXISTS`，可重复执行；down 逆序先拆索引再拆表。
 */
export class CreateA2aTask1790000000249 implements MigrationInterface {
  name = "CreateA2aTask1790000000249";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "a2a_task" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "caller_api_key_id" int NOT NULL,
        "idempotency_key" varchar(200) NOT NULL,
        "request_fingerprint" varchar(64) NOT NULL,
        "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE RESTRICT,
        "work_item_id" uuid NOT NULL REFERENCES "work_item"("id") ON DELETE RESTRICT,
        "agent_session_id" uuid NULL,
        "agent_thread_id" uuid NULL,
        "correlation_id" uuid NOT NULL,
        "title" varchar(200) NULL,
        "sla_at" timestamptz NULL,
        "failure_code" varchar(96) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_a2a_task_idempotency_key" CHECK (length("idempotency_key") > 0),
        CONSTRAINT "chk_a2a_task_fingerprint" CHECK (length("request_fingerprint") = 64)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_a2a_task_caller_idempotency"
        ON "a2a_task" ("caller_api_key_id","idempotency_key")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_a2a_task_work_item"
        ON "a2a_task" ("work_item_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_a2a_task_correlation"
        ON "a2a_task" ("correlation_id","created_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_a2a_task_correlation"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_a2a_task_work_item"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_a2a_task_caller_idempotency"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "a2a_task"`);
  }
}
