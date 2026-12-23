import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/** 委派动作枚举：propose（发起）/ accept / reject / complete / cancel。 */
export type DelegationEventAction =
  "propose" | "accept" | "reject" | "complete" | "cancel";

/**
 * `employee_delegation_events` 表：append-only 委派时间线（只 INSERT，不 UPDATE/DELETE）。
 *
 * 每行记录一次状态迁移：动作、裁决人、迁移前后状态、附带说明。详情接口取最近 50 条，
 * 按时间正序渲染 Timeline。事件跟随委派单生命周期（FK CASCADE），不单独做 append-only
 * 触发器——与本仓其它业务事件表同口径（append-only 强约束只挂在审计 `audit_logs`）。
 */
@Entity("employee_delegation_events")
export class EmployeeDelegationEvent {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "delegation_id", type: "uuid" })
  delegationId: string;

  /** 动作执行人（users.id 为 int；机器主体不开放委派面，故恒为真人 id）。 */
  @Column({ name: "actor_user_id", type: "int", nullable: true })
  actorUserId: number | null;

  @Column({ name: "action", type: "varchar", length: 16 })
  action: DelegationEventAction;

  @Column({ name: "from_status", type: "varchar", length: 16, nullable: true })
  fromStatus: string | null;

  @Column({ name: "to_status", type: "varchar", length: 16, nullable: true })
  toStatus: string | null;

  /** 动作附带说明（拒绝原因 / 完成说明等）。 */
  @Column({ name: "note", type: "text", nullable: true })
  note: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
