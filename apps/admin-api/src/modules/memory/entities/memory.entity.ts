import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
} from "typeorm";

/**
 * 记忆域（ADR-047 §2.4）：role / team / private / task 四域封闭值域。
 * Phase 1 只落 private 域读写，其余域本轮不开放写入口。
 */
export type MemoryScope = "role" | "team" | "private" | "task";

/** 敏感级（与迁移 `chk_memory_sensitivity` 同值域）。 */
export type MemorySensitivity = "public" | "internal" | "sensitive";

/**
 * `memory` 表：员工 × 使用者四域记忆（Phase 1 仅 private 域接线）。
 *
 * 字段以迁移 `1790000000211-AddDigitalEmployeePhase1Tables` 与 ADR-047 §2.4 为准；
 * 索引**只在迁移 DDL 声明**（`idx_memory_private_owner` 等）。实体不挂 `@Index`：
 * TypeORM 的 `@Index` 写属性路径、DDL 用物理列名，两套命名同时声明会给
 * index-drift 守卫制造假漂移（employee.entity.ts 同款取舍）。
 *
 * 隔离纪律（D-41）：
 *  - private 行必须带 `owner_user_id`，且 `team_id` / `thread_id` 必须为空
 *    （DB 的 `chk_memory_owner_by_scope` 兜底）；
 *  - 读写路径永远以 `(employee_id, owner_user_id, scope='private')` 作为 SQL
 *    前置谓词（先过滤后召回），不允许先按员工召回再在内存里过滤。
 */
@Entity("memory")
export class Memory {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  @Column({ name: "scope", type: "varchar", length: 16 })
  scope: MemoryScope;

  /** `users.id` 是 integer（ADR-047 §6 C-1），不是 uuid。 */
  @Column({ name: "owner_user_id", type: "int", nullable: true })
  ownerUserId: number | null;

  @Column({ name: "team_id", type: "uuid", nullable: true })
  teamId: string | null;

  @Column({ name: "thread_id", type: "uuid", nullable: true })
  threadId: string | null;

  @Column({ name: "content", type: "text" })
  content: string;

  @Column({
    name: "sensitivity",
    type: "varchar",
    length: 16,
    default: "internal",
  })
  sensitivity: MemorySensitivity;

  @Column({ name: "source_thread_id", type: "uuid", nullable: true })
  sourceThreadId: string | null;

  /** 升格来源（private → team 审批流，Phase 2 才启用写路径）。 */
  @Column({ name: "promoted_from", type: "uuid", nullable: true })
  promotedFrom: string | null;

  @Column({ name: "ttl_at", type: "timestamptz", nullable: true })
  ttlAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
