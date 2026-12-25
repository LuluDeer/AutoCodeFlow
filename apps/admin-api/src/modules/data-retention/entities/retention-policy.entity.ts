import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * `retention_policies`：每个受管数据类一行（迁移 322）。
 *
 * 索引声明与迁移 DDL 中的 `CONSTRAINT "uq_retention_policies_dataClass"`
 * 名称 / 表 / 列序 / 唯一性逐字一致。
 */
@Entity("retention_policies")
@Index("uq_retention_policies_dataClass", ["dataClass"], { unique: true })
export class RetentionPolicy {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 64 })
  dataClass: string;

  @Column({ type: "int" })
  retentionDays: number;

  @Column({ name: "maxBytes", type: "bigint", nullable: true })
  maxBytes: string | null;

  @Column({
    name: "truncateColumns",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  truncateColumns: string[];

  @Column({ type: "boolean", default: true })
  enabled: boolean;

  @CreateDateColumn({ name: "createdAt", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updatedAt", type: "timestamptz" })
  updatedAt: Date;
}
