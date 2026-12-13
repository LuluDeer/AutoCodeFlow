import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
} from "typeorm";

/**
 * `employee_clone.status` 值域（迁移 1790000000231 的
 * `chk_employee_clone_status`）。
 *
 * 状态机（docs/plan/digital-employee-org-model-v1.md §4.4）：
 * `provisioning ──授权就绪──▶ active ──暂停──▶ paused ──恢复──▶ active`
 * `active/paused ──管理员回收/员工归档──▶ revoked（不可恢复）`
 */
export type EmployeeCloneStatus =
  "provisioning" | "active" | "paused" | "revoked";

/** 三色授权矩阵的档位（越靠后越紧：绿=自主 / 黄=报备 / 红=人批）。 */
export type EmployeeCloneAutonomyTier = "green" | "yellow" | "red";

/** 分身自主权单条规则：`{ action, tier }`。 */
export interface EmployeeCloneAutonomyRule {
  action: string;
  tier: EmployeeCloneAutonomyTier;
}

/**
 * `employee_clone.autonomy_policy` 的持久化形状：
 * `{ "version": 1, "rules": [{ "action": "notify.send", "tier": "yellow" }] }`。
 *
 * 空对象 / 空规则 = 完全继承员工版本 `approval_policy` 的默认档位（只能更紧，
 * 不能凭空新增动作或放宽档位；校验见 `EmployeeCloneService.updateAutonomy`）。
 */
export interface EmployeeCloneAutonomyPolicy {
  version?: number;
  rules?: EmployeeCloneAutonomyRule[];
}

/**
 * `employee_clone` 表：员工在「一个业务人员」上的受权代表（P1 S1）。
 *
 * 一行 = 员工 × 使用者；`(employee_id, owner_user_id)` 唯一。创建时锁定员工
 * 当前 published 版本（`employee_version_id`），后续员工发版不影响已建分身，
 * 新工作项在下一个分身/工作项生效。
 *
 * `agent_thread.clone_id` 表达会话归属，本表不落 `primary_thread_id`，避免
 * `employee_clone ↔ agent_thread` 循环外键。
 *
 * 索引只在迁移 DDL 声明，实体不挂 `@Index`——与 `employee.entity.ts` /
 * `agent-thread.entity.ts` 同款取舍：TypeORM 的 `@Index` 写属性路径、DDL 用
 * 物理列名，两套命名同时声明会给 index-drift 守卫制造假漂移。
 */
@Entity("employee_clone")
export class EmployeeClone {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  /** 创建时锁定的员工版本（`employee_version.id`，ON DELETE RESTRICT）。 */
  @Column({ name: "employee_version_id", type: "uuid" })
  employeeVersionId: string;

  /** `users.id`（integer）；一个员工 × 一个业务人员只有一条分身。 */
  @Column({ name: "owner_user_id", type: "int" })
  ownerUserId: number;

  /** 该分身的授权来源（`employee_grant.id`）；授权尚未落库时可为 NULL。 */
  @Column({ name: "grant_id", type: "uuid", nullable: true })
  grantId: string | null;

  /** 三色自主权（只能比员工版本 approval_policy 更紧）；空对象 = 继承。 */
  @Column({
    name: "autonomy_policy",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  autonomyPolicy: EmployeeCloneAutonomyPolicy;

  @Column({
    name: "status",
    type: "varchar",
    length: 16,
    default: "provisioning",
  })
  status: EmployeeCloneStatus;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  /** 最近一次开会话的时间；从未活跃过为 NULL。 */
  @Column({ name: "last_active_at", type: "timestamptz", nullable: true })
  lastActiveAt: Date | null;
}
