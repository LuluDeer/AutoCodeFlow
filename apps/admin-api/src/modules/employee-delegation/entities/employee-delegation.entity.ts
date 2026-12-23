import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * R40-S4 内部委派状态机（DB CHECK 同值，迁移 1790000000261）：
 *
 * ```text
 * pending ──accept──▶ accepted ──complete──▶ completed
 *   │                   │
 *   ├──reject──▶ rejected
 *   └──cancel──▶ cancelled
 * ```
 *
 * 精简五态；`returned`（退回）不在第一批开放，`returnReason` 列预留。
 */
export type DelegationStatus =
  "pending" | "accepted" | "completed" | "rejected" | "cancelled";

/** 冻结的委派状态值域（与迁移 CHECK 同值）。 */
export const DELEGATION_STATUSES = [
  "pending",
  "accepted",
  "completed",
  "rejected",
  "cancelled",
] as const satisfies readonly DelegationStatus[];

/**
 * `employee_delegation` 表：租户内 / 平台内员工间的内部委派记录（S6）。
 *
 * 与对外 A2A 协议（`a2a/`）完全解耦：本表只记录「委派方员工 → 接收方员工 +
 * 交接上下文 + 状态留痕」，执行仍落到既有 `work_item`；委派本身不授予新权限。
 *
 * 索引只在迁移 DDL 声明，实体不挂 `@Index`（与 `work-item.entity.ts` 同款取舍，
 * 避免 TypeORM 属性路径名与物理列名双份漂移）。
 */
@Entity("employee_delegations")
export class EmployeeDelegation {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** 委派方员工（事从谁手里交出去）。 */
  @Column({ name: "from_employee_id", type: "uuid" })
  fromEmployeeId: string;

  /** 接收方员工（交给谁跟进）。 */
  @Column({ name: "to_employee_id", type: "uuid" })
  toEmployeeId: string;

  /** 发起人（对该 fromEmployee 持有效 grant 的使用者；ADMIN 亦可）。users.id 为 int。 */
  @Column({ name: "from_user_id", type: "int" })
  fromUserId: number;

  @Column({ name: "title", type: "varchar", length: 200 })
  title: string;

  /** 交接上下文 / 背景说明，必填，上限 4000 字符。 */
  @Column({ name: "handoff_note", type: "text" })
  handoffNote: string;

  /** 期望产出（可空）。 */
  @Column({ name: "expected_outcome", type: "text", nullable: true })
  expectedOutcome: string | null;

  @Column({
    name: "status",
    type: "varchar",
    length: 16,
    default: "pending",
  })
  status: DelegationStatus;

  /** 接受后创建的 `work_item.id`；pending/rejected/cancelled 阶段为 NULL。 */
  @Column({ name: "work_item_id", type: "uuid", nullable: true })
  workItemId: string | null;

  /** 最后一次裁决（accept/reject/complete）的使用者 id。 */
  @Column({ name: "decided_by_user_id", type: "int", nullable: true })
  decidedByUserId: number | null;

  @Column({ name: "decided_at", type: "timestamptz", nullable: true })
  decidedAt: Date | null;

  /** 拒绝原因（status=rejected 时必填）。 */
  @Column({ name: "reject_reason", type: "text", nullable: true })
  rejectReason: string | null;

  /** 退回原因（预留；第一批不开放 returned 态）。 */
  @Column({ name: "return_reason", type: "text", nullable: true })
  returnReason: string | null;

  /** 期望截止时间（可空；透传到接受后创建的 work_item.dueAt）。 */
  @Column({ name: "due_at", type: "timestamptz", nullable: true })
  dueAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;

  /** 乐观锁：每次条件写 version+1，CAS 谓词带旧 version。 */
  @Column({ name: "version", type: "int", default: 1 })
  version: number;
}
