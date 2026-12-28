import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 法律保留主体类型（与迁移 CHECK 逐字一致；列是 varchar，非 PG enum）。 */
export const LEGAL_HOLD_SUBJECT_TYPES = [
  "data_class",
  "user",
  "task",
  "employee",
] as const;

export type LegalHoldSubjectType = (typeof LEGAL_HOLD_SUBJECT_TYPES)[number];

/** 法律保留状态（与迁移 CHECK 逐字一致）。 */
export const LEGAL_HOLD_STATUSES = ["active", "released"] as const;

export type LegalHoldStatus = (typeof LEGAL_HOLD_STATUSES)[number];

/**
 * `legal_holds`：诉讼 / 合规保全单（迁移 323）。
 *
 * 索引声明与迁移 DDL 的 `idx_legal_holds_status_subject` 逐字一致。
 */
@Entity("legal_holds")
@Index("idx_legal_holds_status_subject", ["status", "subjectType", "subjectId"])
export class LegalHold {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "subjectType", type: "varchar", length: 32 })
  subjectType: LegalHoldSubjectType;

  @Column({ name: "subjectId", type: "varchar", length: 128 })
  subjectId: string;

  @Column({ type: "text" })
  reason: string;

  @Column({ type: "varchar", length: 16, default: "active" })
  status: LegalHoldStatus;

  @Column({ name: "createdByUserId", type: "varchar", length: 64 })
  createdByUserId: string;

  @Column({ name: "releasedAt", type: "timestamptz", nullable: true })
  releasedAt: Date | null;

  @CreateDateColumn({ name: "createdAt", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updatedAt", type: "timestamptz" })
  updatedAt: Date;
}
