import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  Index,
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
 * 治理状态（与迁移 `chk_memory_status` 同值域，W4-8 / W5-2）：
 * - `active`：正常参与召回 / 注入；
 * - `superseded`：已被合并到另一条保留记忆，召回面排除；
 * - `archived`：归档停用，召回面排除，可恢复为 active；
 * - `pending_review`：写入审阅门待审，未通过前不进普通召回面。
 */
export type MemoryGovernanceStatus =
  "active" | "superseded" | "archived" | "pending_review";

/**
 * `memory` 表：员工 × 使用者四域记忆（Phase 1 仅 private 域接线）。
 *
 * 字段以迁移 `1790000000211-AddDigitalEmployeePhase1Tables` 与 ADR-047 §2.4 为准；
 * 存量索引（`idx_memory_private_owner` 等）只在迁移 DDL 声明，实体不挂 `@Index`：
 * TypeORM 的 `@Index` 写属性路径、DDL 用蛇形物理列名，两套命名同时声明会给
 * index-drift 守卫制造假漂移（employee.entity.ts 同款取舍）。
 * W4-8 新增的两条治理索引（`idx_memory_status_importance` /
 * `idx_memory_superseded_by`）列名为 camelCase、属性名即物理列名（无 rename），
 * 实体 `@Index` 与迁移 DDL 逐名逐列一致。
 *
 * 隔离纪律（D-41）：
 *  - private 行必须带 `owner_user_id`，且 `team_id` / `thread_id` 必须为空
 *    （DB 的 `chk_memory_owner_by_scope` 兜底）；
 *  - 读写路径永远以 `(employee_id, owner_user_id, scope='private')` 作为 SQL
 *    前置谓词（先过滤后召回），不允许先按员工召回再在内存里过滤。
 */
@Entity("memory")
@Index("idx_memory_status_importance", ["status", "importance"])
@Index("idx_memory_superseded_by", ["supersededById"])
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

  /** 重要性评分 0..1，缺省 0.5；治理打分与召回同分决胜用。 */
  @Column({ type: "double precision", default: 0.5 })
  importance: number;

  /** 治理状态，缺省 `active`；superseded / archived 不进召回面。 */
  @Column({ type: "varchar", length: 16, default: "active" })
  status: MemoryGovernanceStatus;

  /** 被合并到的保留记忆 id（无外键，仅索引指向，避免自引用迁移顺序坑）。 */
  @Column({ type: "uuid", nullable: true })
  supersededById: string | null;

  /** 上次被访问时间；NULL 时 idle 判定回退 updatedAt / createdAt。 */
  @Column({ name: "lastAccessedAt", type: "timestamptz", nullable: true })
  lastAccessedAt: Date | null;

  /** 累计被访问次数（0 起）；访问热度是合并时的次级排序依据。 */
  @Column({ name: "accessCount", type: "int", default: 0 })
  accessCount: number;

  /** 活力值 0..1，缺省 1；每次 decay 乘 decayFactor，<= archiveVitality 时归档。 */
  @Column({ name: "vitality", type: "double precision", default: 1 })
  vitality: number;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
