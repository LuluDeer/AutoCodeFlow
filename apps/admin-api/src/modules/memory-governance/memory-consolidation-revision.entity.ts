import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

import type { MemoryGovernanceStatus } from "../memory/entities/memory.entity";

/** 记忆整合触发来源：定时巡检或管理员手动运行。 */
export type MemoryConsolidationTriggerMode = "cron" | "manual";

/** 记忆整合操作类型（与 diff 分组键一一对应）。 */
export type MemoryConsolidationOperationAction =
  "merged" | "decayed" | "archived" | "gc";

/** 单条记忆在某次整合操作前/后的紧凑字段快照。 */
export interface MemoryConsolidationSnapshot {
  status: MemoryGovernanceStatus;
  vitality: number;
  supersededById: string | null;
  contentPreview: string;
}

/** 单次整合写操作明细（供审计 Diff 展示与事务回滚消费）。 */
export interface MemoryConsolidationOperation {
  memoryId: string;
  action: MemoryConsolidationOperationAction;
  before: MemoryConsolidationSnapshot;
  after: MemoryConsolidationSnapshot;
  /** 辅助上下文（相似度、保留侧预览、置信度、闲置天数等，非回滚写回字段）。 */
  meta?: {
    similarity?: number;
    confidence?: number;
    idleDays?: number;
    keepId?: string;
    keepContentPreview?: string;
  };
}

/** 修订摘要 JSON 结构（落盘 `summary_json`）。 */
export interface MemoryConsolidationRevisionSummary {
  counts: {
    scanned: number;
    decayed: number;
    archivedLowVitality: number;
    merged: number;
    archivedGc: number;
    archived: number;
    activeBefore: number;
    activeAfter: number;
  };
  config: {
    idleMinutes: number;
    similarityMerge: number;
    decayFactor: number;
    archiveVitality: number;
    maxActiveAtoms: number;
    gcMinConfidence: number;
    gcIdleDays: number;
  };
  startedAt: string;
  finishedAt: string;
  operationCount: number;
}

/**
 * 记忆自动整合版本修订实体（`memory_consolidation_revisions`）。
 *
 * 索引统一由迁移 `1790000000418-AddMemoryConsolidationRevisions` 声明，实体不挂 `@Index`
 * （避免 TypeORM 蛇形物理列名与属性名路径的 index-drift 假漂移）。
 */
@Entity("memory_consolidation_revisions")
export class MemoryConsolidationRevision {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "revision_seq", type: "integer" })
  revisionSeq: number;

  @Column({ name: "trigger_mode", type: "varchar", length: 16 })
  triggerMode: MemoryConsolidationTriggerMode;

  /** 对齐 `users.id`（integer PK）；定时任务触发时为 NULL。 */
  @Column({ name: "actor_user_id", type: "integer", nullable: true })
  actorUserId: number | null;

  @Column({ name: "summary_json", type: "jsonb", default: () => "'{}'::jsonb" })
  summaryJson: MemoryConsolidationRevisionSummary;

  @Column({
    name: "operations_json",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  operationsJson: MemoryConsolidationOperation[];

  @Column({ name: "affected_count", type: "integer", default: 0 })
  affectedCount: number;

  @Column({ name: "rolled_back_at", type: "timestamptz", nullable: true })
  rolledBackAt: Date | null;

  /** 执行回滚的管理员 `users.id`（integer PK）；未回滚时为 NULL。 */
  @Column({ name: "rolled_back_by_user_id", type: "integer", nullable: true })
  rolledBackByUserId: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
