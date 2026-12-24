import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W3-5：值班表成员（有序子表）。
 *
 * `position` 从 0 起、表内唯一；`userId` 为内部用户 id（users.id）。
 * 不建硬外键：成员行随值班表删除级联清理（服务层），用户删除后历史事实保留可查。
 */
@Entity("oncall_members")
@Index("uq_oncall_members_schedule_user", ["scheduleId", "userId"], {
  unique: true,
})
@Index("uq_oncall_members_schedule_position", ["scheduleId", "position"], {
  unique: true,
})
export class OncallMember {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 所属值班表 id。 */
  @Column({ type: "uuid" })
  scheduleId: string;

  /** 内部用户 id（users.id）。 */
  @Column({ type: "int" })
  userId: number;

  /** 轮换位次（0 起，表内唯一）。 */
  @Column({ type: "integer" })
  position: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
