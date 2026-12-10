import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 数字员工 Phase 1 · 求值审计表（R284-A 切片 3a）：按 plan §3.2 / ADR-047 §3.5 建
 * `audit_action`。一行 = 一次「员工能力 × 使用者」求值决策，回答审计三元组
 * `(employee_id, principal_id, capability_id)` 与「被哪一层、哪条规则挡住」。
 *
 * ## 字段口径
 *
 * - `id bigserial`：append-only 审计行，写入量与 `audit_logs` 不同表；主键只做行标识，
 *   不参与业务引用。
 * - `employee_id uuid NOT NULL REFERENCES employee(id) ON DELETE CASCADE`：员工删除时
 *   其求值审计随行清理（与 `employee_grant` 同语义）。
 * - `principal_id varchar(64) NOT NULL`：主体快照，**原样存** `user:<id>` /
 *   `system:schedule`。不设 FK：principal 可能是系统主体（无 users 行），且审计要保留
 *   「当时是谁」，用户删除不应带走审计事实。
 * - `capability_id varchar(128) NOT NULL`：能力 key（`Capability.key` 稳定可读，不存 uuid）。
 * - `node_id uuid NULL REFERENCES node(id) ON DELETE SET NULL` /
 *   `thread_id uuid NULL REFERENCES agent_thread(id) ON DELETE SET NULL`：设备/会话锚点；
 *   节点或会话被删除时审计保留主体与能力事实，只把桥接列置空。
 * - `args_hash varchar(64) NOT NULL`：`sha256(stableKey(args ?? {}))` 十六进制摘要，
 *   **不存参数原值**（D-27：参数可能含敏感数据；对账依赖确定性摘要）。
 * - `decision varchar(16) NOT NULL CHECK (allow/ask/deny)`：与 `Decision` 同值域。
 * - `reason_code varchar(64) NULL`：allow 为 NULL；deny/ask 必填（由服务层保证，
 *   DB 不强制——history 语义上 allow 无 reason 是合法形态）。
 * - `result_status varchar(16) NULL CHECK (success/failure/rejected)`：执行结果回填槽位，
 *   求值当下为 NULL（决策先于执行）。
 * - `approval_id uuid NULL`：ask 分支的审批单桥接列。**刻意不建 FK**：审批单归属
 *   approval 域，Phase 1 尚未接审批流；先留可空列，避免现在绑定一个还会演进的引用。
 * - `created_at timestamptz NOT NULL DEFAULT now()`：决策落库时间。
 *
 * ## 索引（只在迁移 DDL 声明，实体不挂 `@Index`）
 *
 * 三条读路径均按「维度列 + created_at DESC」倒查：
 *   `(employee_id, created_at DESC)` / `(principal_id, created_at DESC)` /
 *   `(capability_id, created_at DESC)`。
 * 列序=等值在前、排序在后；实体 `audit-action.entity.ts` 不声明 `@Index`（与
 * `employee.entity.ts` 同款 index-drift 取舍）。
 *
 * ## 幂等与回滚
 *
 * up：`CREATE TABLE IF NOT EXISTS` + `CREATE INDEX IF NOT EXISTS` ×3；
 * down：按索引逆序 `DROP INDEX IF EXISTS` ×3 → `DROP TABLE IF EXISTS "audit_action"`，
 * 可重复 revert（down 不会触碰 `employee` / `node` / `agent_thread` 其他表）。
 */
export class CreateAuditAction1790000000212 implements MigrationInterface {
  name = "CreateAuditAction1790000000212";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "audit_action" (
        "id" bigserial PRIMARY KEY,
        "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
        "principal_id" varchar(64) NOT NULL,
        "capability_id" varchar(128) NOT NULL,
        "node_id" uuid NULL REFERENCES "node"("id") ON DELETE SET NULL,
        "thread_id" uuid NULL REFERENCES "agent_thread"("id") ON DELETE SET NULL,
        "args_hash" varchar(64) NOT NULL,
        "decision" varchar(16) NOT NULL,
        "reason_code" varchar(64) NULL,
        "result_status" varchar(16) NULL,
        "approval_id" uuid NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_audit_action_decision"
          CHECK ("decision" IN ('allow', 'ask', 'deny')),
        CONSTRAINT "chk_audit_action_result_status"
          CHECK ("result_status" IS NULL OR "result_status" IN ('success', 'failure', 'rejected'))
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_audit_action_employee_created_at"
        ON "audit_action" ("employee_id", "created_at" DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_audit_action_principal_created_at"
        ON "audit_action" ("principal_id", "created_at" DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_audit_action_capability_created_at"
        ON "audit_action" ("capability_id", "created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 与 up 逆序：先拆索引，再拆表（索引随表级联删除，但显式 DROP 保证可重复 revert）。
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_audit_action_capability_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_audit_action_principal_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_audit_action_employee_created_at"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "audit_action"`);
  }
}
