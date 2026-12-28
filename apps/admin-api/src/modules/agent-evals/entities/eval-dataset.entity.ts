import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 评测集可见范围封闭枚举（与迁移 CHECK 约束、DTO 白名单同口径）。 */
export const EVAL_DATASET_SCOPES = ["private", "team"] as const;
export type EvalDatasetScope = (typeof EVAL_DATASET_SCOPES)[number];

/**
 * 数字员工评测集（`eval_datasets`，迁移 1790000000307）。
 *
 * 一行 = 一个评测集。`scope='team'` 对所有登录用户可见/可读；
 * `scope='private'` 仅创建者与管理员可见。写操作（改 / 删 / 用例维护 /
 * 发起运行）限创建者或管理员。
 *
 * 列名逐字 camelCase（与迁移 DDL 一致，本仓唯一落库约定）。
 */
@Entity("eval_datasets")
@Index("uq_eval_datasets_name", ["name"], { unique: true })
@Index("idx_eval_datasets_created_by", ["createdByUserId"])
export class EvalDataset {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 160 })
  name: string;

  @Column({ type: "text", nullable: true })
  description: string | null;

  @Column({ type: "varchar", length: 16, default: "team" })
  scope: EvalDatasetScope;

  @Column({ type: "varchar", length: 64 })
  createdByUserId: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
