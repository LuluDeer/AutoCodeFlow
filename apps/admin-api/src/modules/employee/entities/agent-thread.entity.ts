import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from "typeorm";

/** `agent_thread.status` 值域（迁移 1790000000211 的 `chk_thread_status`）。 */
export type AgentThreadStatus = "active" | "idle" | "closed";

/**
 * `agent_thread.principal_kind` 值域（迁移 1790000000217 的
 * `chk_thread_user_by_principal`）。
 *
 * - `user`：登录用户发起的会话锚点 ⇒ `user_id` 必填；
 * - `system`：无人值守（`employee_run` 等）系统主体 ⇒ `user_id` 必须为 NULL。
 */
export type AgentThreadPrincipalKind = "user" | "system";

/**
 * `agent_thread` 表：数字员工会话锚点（ADR-047 §2.3，Phase 1 切片 3b-1）。
 *
 * 一行 = 某员工 × 某使用者的一个会话，创建时锁定 `employee_version_id`
 * （该会话后续求值都按锁定版本的能力集 E，不随员工发布新版本漂移）。
 *
 * ## 索引只在迁移，实体不挂 `@Index`
 *
 * 与 `employee.entity.ts` / `audit-action.entity.ts` 同款取舍：TypeORM 的
 * `@Index` 写属性路径、迁移 DDL 用物理列名，两套命名同时声明会给
 * index-drift 守卫制造假漂移。`agent_thread` 的三条索引
 * （`idx_thread_employee_user` / `idx_thread_user` / `idx_thread_status`）由
 * 迁移 1790000000211 声明；本切片（213）只加两列，不新增索引。
 *
 * ## 会话级 S（切片 3b-1 新增）
 *
 * - `sessionCapabilities`：元素是 `Capability.key`。空数组 = 会话未授予能力
 *   （fail-closed，不是「不额外限制」）。
 * - `sessionResourceScope`：`global` / `project:<id>` / `resource:<type>:<id>`；
 *   NULL/空串 = 未声明额外资源限制。
 */
@Entity("agent_thread")
export class AgentThread {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  /**
   * 主体判别（迁移 1790000000217）：`user` = 登录用户线程（`userId` 必填）；
   * `system` = 系统主体线程（`userId` 为 NULL，如 `employee_run`）。
   * 与 `userId` 的可空性由 DB CHECK `chk_thread_user_by_principal` 双向约束。
   */
  @Column({
    name: "principal_kind",
    type: "varchar",
    length: 16,
    default: "user",
  })
  principalKind: AgentThreadPrincipalKind;

  /**
   * `users.id`（integer，迁移 211 §一 类型校正 C-1）。
   *
   * 可空：**仅** `principalKind='system'` 时为 NULL（迁移 217 放宽；CHECK 保证
   * user 线程不会写成 NULL）。
   */
  @Column({ name: "user_id", type: "int", nullable: true })
  userId: number | null;

  /** 创建会话时锁定的员工版本（`employee_version.id`，ON DELETE RESTRICT）。 */
  @Column({ name: "employee_version_id", type: "uuid" })
  employeeVersionId: string;

  /**
   * 会话归属的分身（`employee_clone.id`，迁移 1790000000231）。
   *
   * 存量行 NULL（不 backfill）；新会话由 `EmployeeThreadService.createForSession`
   * 写入，且 `user_id` 必须等于 `employee_clone.owner_user_id`（服务层校验）。
   */
  @Column({ name: "clone_id", type: "uuid", nullable: true })
  cloneId: string | null;

  @Column({ name: "node_id", type: "uuid", nullable: true })
  nodeId: string | null;

  @Column({ name: "session_id", type: "uuid", nullable: true })
  sessionId: string | null;

  @Column({
    name: "status",
    type: "varchar",
    length: 16,
    default: "active",
  })
  status: AgentThreadStatus;

  @Column({ name: "context_summary", type: "text", nullable: true })
  contextSummary: string | null;

  @Column({ name: "started_at", type: "timestamptz", default: () => "now()" })
  startedAt: Date;

  @Column({
    name: "last_active_at",
    type: "timestamptz",
    default: () => "now()",
  })
  lastActiveAt: Date;

  @Column({ name: "closed_at", type: "timestamptz", nullable: true })
  closedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;

  /** 会话级授予 S（`Capability.key` 数组）；空数组 = 无授予（fail-closed）。 */
  @Column({
    name: "session_capabilities",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  sessionCapabilities: string[];

  /** `global` / `project:<id>` / `resource:<type>:<id>`；NULL = 未声明限制。 */
  @Column({
    name: "session_resource_scope",
    type: "varchar",
    length: 256,
    nullable: true,
  })
  sessionResourceScope: string | null;
}
