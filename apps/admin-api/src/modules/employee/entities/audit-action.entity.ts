import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
} from "typeorm";

/** 求值决策值域（与 ADR-047 §3.4 / scope-engine `Decision` 同口径）。 */
export type AuditActionDecision = "allow" | "ask" | "deny";

/** 执行结果回填值域（求值当下为 NULL，执行结束后由调用侧回填）。 */
export type AuditActionResultStatus = "success" | "failure" | "rejected";

/**
 * `audit_action` 表：数字员工能力求值审计（Phase 1 切片 3a，ADR-047 §3.5 / plan §3.2）。
 *
 * 一行 = 一次「员工能力 × 使用者」决策，记录审计三元组
 * `(employee_id, principal_id, capability_id)` + `args_hash`（**只存摘要，不存原值**）
 * + decision / reason_code，回答「被哪一层、哪条规则挡住」。
 *
 * 索引（`(employee_id|principal_id|capability_id, created_at DESC)` 三条）只在迁移
 * `1790000000212-CreateAuditAction` 的 DDL 声明，实体不挂 `@Index`——与
 * `employee.entity.ts` 同款取舍：TypeORM 的 `@Index` 列写属性路径、DDL 用物理列名，
 * 两套命名同时声明会给 index-drift 守卫制造假漂移。
 *
 * `principalId` 是主体快照（`user:<id>` / `system:schedule`），不是 FK；`nodeId` /
 * `threadId` 是桥接列（迁移侧 `ON DELETE SET NULL`），`approvalId` 预留审批单桥接。
 */
@Entity("audit_action")
export class AuditAction {
  /** bigserial：写入量独立于 `audit_logs`，主键只作行标识。 */
  @PrimaryGeneratedColumn({ type: "bigint" })
  id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  /** 主体快照（原样存：`user:<id>` / `system:schedule`）。 */
  @Column({ name: "principal_id", type: "varchar", length: 64 })
  principalId: string;

  /** 能力 key（`Capability.key`，稳定可读、跨环境可移植）。 */
  @Column({ name: "capability_id", type: "varchar", length: 128 })
  capabilityId: string;

  @Column({ name: "node_id", type: "uuid", nullable: true })
  nodeId: string | null;

  @Column({ name: "thread_id", type: "uuid", nullable: true })
  threadId: string | null;

  /**
   * P1 S1（迁移 1790000000231）：分身归属。只加列，不改 `principal_id` 语义
   * ——`principal_id` 继续表示人类使用者（`user:<id>` / `system:schedule`），
   * 分身单独放本列。
   */
  @Column({ name: "clone_id", type: "uuid", nullable: true })
  cloneId: string | null;

  /** P1 S1：主脑裁决时锁定的员工版本（P2 写；P1 保持 NULL）。 */
  @Column({
    name: "brain_version",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  brainVersion: string | null;

  /** P1 S1：主管员工（P3 用；P1 写 NULL）。 */
  @Column({ name: "manager_employee_id", type: "uuid", nullable: true })
  managerEmployeeId: string | null;

  /** P1 S1：业务人员 `users.id`（int）；employee_chat 审计行写入。 */
  @Column({ name: "human_owner", type: "int", nullable: true })
  humanOwner: number | null;

  /** `sha256(stableKey(args ?? {}))` 十六进制摘要；参数原值永不落库。 */
  @Column({ name: "args_hash", type: "varchar", length: 64 })
  argsHash: string;

  @Column({ name: "decision", type: "varchar", length: 16 })
  decision: AuditActionDecision;

  @Column({ name: "reason_code", type: "varchar", length: 64, nullable: true })
  reasonCode: string | null;

  @Column({
    name: "result_status",
    type: "varchar",
    length: 16,
    nullable: true,
  })
  resultStatus: AuditActionResultStatus | null;

  @Column({ name: "approval_id", type: "uuid", nullable: true })
  approvalId: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
