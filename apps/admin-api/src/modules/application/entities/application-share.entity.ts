import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from "typeorm";

export type ApplicationShareRole = "viewer" | "editor";

/**
 * 应用成员分享（迁移 1790000000453）。
 *
 * 表列全为 snake_case，索引/唯一约束/FK 全在迁移 DDL 声明——本实体刻意不写
 * `@Index` / `@Unique`（`check-index-drift` 守卫要求实体命名索引 ⊆ 迁移 DDL）。
 */
@Entity("application_shares")
export class ApplicationShare {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "application_id", type: "uuid" })
  applicationId: string;

  @Column({ name: "user_id", type: "integer" })
  userId: number;

  @Column({ name: "role", type: "varchar", length: 16 })
  role: ApplicationShareRole;

  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
