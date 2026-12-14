import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** `work_item.source`（迁移 1790000000233 的 `chk_work_item_source`）。 */
export type WorkItemSource = "human" | "trigger" | "parent" | "peer";

/**
 * `work_item.state`（`chk_work_item_state`）。
 *
 * 状态机见 `../work-item-state-machine.ts`；DB CHECK 只负责值域，
 * 迁移合法性必须走服务层显式映射。
 */
export type WorkItemState =
  | "created"
  | "assigned"
  | "running"
  | "blocked"
  | "escalated"
  | "done"
  | "failed"
  | "cancelled";

/**
 * `work_item` 表：数字员工的工作项（P2-A）。
 *
 * `business_object_id` 必填——纯内部工作也要建一条 `object_type=internal`
 * 的对象记录，保证 ACL 只有一处事实源。`dedupe_key` 非空时按
 * `(employee_id, dedupe_key)` 部分唯一索引幂等。
 *
 * 索引只在迁移 1790000000233 的 DDL 声明，实体不挂 `@Index`——与
 * `employee-clone.entity.ts` 同款取舍。
 */
@Entity("work_item")
export class WorkItem {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  @Column({ name: "clone_id", type: "uuid", nullable: true })
  cloneId: string | null;

  @Column({ name: "business_object_id", type: "uuid" })
  businessObjectId: string;

  @Column({ name: "parent_work_item_id", type: "uuid", nullable: true })
  parentWorkItemId: string | null;

  @Column({ name: "employee_version_id", type: "uuid", nullable: true })
  employeeVersionId: string | null;

  @Column({ name: "budget_reservation_id", type: "uuid", nullable: true })
  budgetReservationId: string | null;

  @Column({
    name: "policy_version",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  policyVersion: string | null;

  @Column({ name: "source", type: "varchar", length: 16, default: "human" })
  source: WorkItemSource;

  @Column({ name: "state", type: "varchar", length: 16, default: "created" })
  state: WorkItemState;

  @Column({
    name: "acceptance_criteria",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  acceptanceCriteria: Record<string, unknown>;

  @Column({ name: "priority", type: "int", default: 0 })
  priority: number;

  @Column({ name: "dedupe_key", type: "varchar", length: 255, nullable: true })
  dedupeKey: string | null;

  @Column({ name: "due_at", type: "timestamptz", nullable: true })
  dueAt: Date | null;

  @Column({ name: "sla_at", type: "timestamptz", nullable: true })
  slaAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
