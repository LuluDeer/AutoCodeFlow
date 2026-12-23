import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 记忆域（ADR-047 §2.4）：role / team / private / task 四域封闭值域。
 * Phase 1 只落 private 域读写，其余域本轮不开放写入口。
 */
export type MemoryScope = "role" | "team" | "private" | "task";

/** 敏感级（与迁移 `chk_memory_sensitivity` 同值域）。 */
export type MemorySensitivity = "public" | "internal" | "sensitive";

/**
 * 记忆种类（R40-S3）：
 * - `fact`：既有事实/偏好条目（存量与新增私人记忆的缺省值）；
 * - `episode`：工作项终态自动沉淀的情景记录；
 * - `experience`：人工沉淀的可复用经验条目。
 */
export type MemoryKind = "fact" | "episode" | "experience";

/** 经验 / 情景结果（与迁移 `chk_memory_outcome` 同值域）。 */
export type MemoryOutcome = "succeeded" | "failed" | "cancelled";

/** 记忆来源类型（episode 自动来自工作项；experience 人工补录）。 */
export type MemorySourceType = "work_item" | "goal" | "manual";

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

  /** 记忆种类，缺省 `fact`；存量行由迁移默认值收口，不回填。 */
  @Column({ name: "kind", type: "varchar", length: 16, default: "fact" })
  kind: MemoryKind;

  /** 终态结果（episode / experience 可选）；普通事实记忆恒 NULL。 */
  @Column({ name: "outcome", type: "varchar", length: 16, nullable: true })
  outcome: MemoryOutcome | null;

  /** 来源实体类型（如 `work_item` / `manual`）；无来源引用时 NULL。 */
  @Column({ name: "source_type", type: "varchar", length: 32, nullable: true })
  sourceType: MemorySourceType | null;

  /** 来源实体 id（与 `sourceType` 配对）；episode 幂等去重键的一部分。 */
  @Column({ name: "source_id", type: "varchar", length: 64, nullable: true })
  sourceId: string | null;

  /** 逗号分隔标签（解析口径：trim 后按 `,` 切分、丢弃空串）；不做 JSON。 */
  @Column({ name: "tags", type: "text", nullable: true })
  tags: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
