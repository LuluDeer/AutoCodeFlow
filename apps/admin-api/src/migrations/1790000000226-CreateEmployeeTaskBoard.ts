import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R358 切片 A · 工作事实看板 v1（契约 `docs/plan/employee-task-board-v1.md`
 * §2.1 A-1）：建 `employee_task_board`。
 *
 * ## 为什么是独立表
 *
 * 工作事实是「员工 × 实体（entityType + entityId）」的结构化快照（客户/订单/
 * 工单……），生命周期与 `memory` 完全不同：事实不进私人/团队记忆，也不参与
 * 记忆的敏感度与升格审批；同时它是可并发编辑的乐观锁实体（version），不宜
 * 塞进员工的 JSON 字段（会丢掉行级条件写与唯一约束）。故独立建表，以
 * `UNIQUE (employee_id, entity_type, entity_id)` 作为业务键。
 *
 * ## 约束口径
 *
 *  · `state` 必须是 JSON object（`jsonb_typeof(state) = 'object'`；数组/标量
 *    在 DB 层也拒绝，服务层先给出 400 稳定码）；
 *  · `octet_length(state::text) <= 65536`：64 KiB 上限按**落库文本**计，服务层
 *    以同一上限前置校验；
 *  · `updated_by_thread` / `updated_by_user_id` 可空：v1 只写 user；后续 MCP /
 *    agent 写路径可补 thread。FK 均 `ON DELETE SET NULL`——审计归属信息消失
 *    时事实本身仍保留；
 *  · `employee_id` FK `ON DELETE CASCADE`：员工删除即清空其工作事实。
 *
 * ## 索引口径
 *
 * `(employee_id, updated_at DESC, id DESC)` 与列表路由的
 * `WHERE employee_id = ? ORDER BY updated_at DESC, id DESC` 逐字对齐；唯一约束
 * 已覆盖 `(employee_id, entity_type, entity_id)` 等值查找，不另建单列索引。
 *
 * ## 幂等与回滚
 *
 * up 全部 `IF NOT EXISTS`；down 逆序 DROP INDEX → DROP TABLE，可重复 revert。
 */
export class CreateEmployeeTaskBoard1790000000226 implements MigrationInterface {
  name = "CreateEmployeeTaskBoard1790000000226";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "employee_task_board" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
        "entity_type" varchar(64) NOT NULL,
        "entity_id" varchar(128) NOT NULL,
        "state" jsonb NOT NULL,
        "version" int NOT NULL DEFAULT 1,
        "updated_by_thread" uuid NULL REFERENCES "agent_thread"("id") ON DELETE SET NULL,
        "updated_by_user_id" int NULL REFERENCES "users"("id") ON DELETE SET NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_employee_task_board_entity"
          UNIQUE ("employee_id", "entity_type", "entity_id"),
        CONSTRAINT "chk_employee_task_board_state_object"
          CHECK (jsonb_typeof("state") = 'object'),
        CONSTRAINT "chk_employee_task_board_state_size"
          CHECK (octet_length("state"::text) <= 65536)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_employee_task_board_employee_updated"
        ON "employee_task_board" ("employee_id", "updated_at" DESC, "id" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_employee_task_board_employee_updated"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_task_board"`);
  }
}
