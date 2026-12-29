import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from "typeorm";

import type {
  ClosureCheckpoints,
  ClosureKind,
  ClosureState,
  ClosureSubjectType,
  ClosureSummary,
} from "./closure-checkpoint";

/**
 * `closure_operations`（迁移 1790000000459）：受控数据导出/销毁操作账本。
 *
 * 索引/约束只在迁移 DDL 声明（本实体不挂 @Index/@Unique，保持 check-index-drift 静默）。
 * 列名与迁移逐字一致（camelCase 直落 PG，沿用 data-retention 模块既有实体口径）。
 */
@Entity("closure_operations")
export class ClosureOperation {
  @PrimaryColumn({ type: "uuid" })
  id: string;

  @Column({ type: "varchar", length: 16 })
  kind: ClosureKind;

  @Column({ name: "subjectType", type: "varchar", length: 16 })
  subjectType: ClosureSubjectType;

  @Column({ name: "subjectKey", type: "varchar", length: 128 })
  subjectKey: string;

  @Column({ type: "varchar", length: 16, default: "running" })
  state: ClosureState;

  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  checkpoints: ClosureCheckpoints;

  @Column({ name: "backupRef", type: "varchar", length: 256, nullable: true })
  backupRef: string | null;

  @Column({ name: "idempotencyKey", type: "varchar", length: 128 })
  idempotencyKey: string;

  @Column({ type: "jsonb", nullable: true })
  summary: ClosureSummary | null;

  @Column({ type: "integer", default: 1 })
  generation: number;

  @Column({ name: "doneAt", type: "timestamptz", nullable: true })
  doneAt: Date | null;

  @Column({ name: "createdBy", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "createdAt", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updatedAt", type: "timestamptz" })
  updatedAt: Date;
}
