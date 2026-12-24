import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W3-5：值班覆盖窗口（临时换班 / 代管）。
 *
 * 半开区间 `[startsAt, endsAt)`；窗口内覆盖优先于轮换。多条重叠时按落库顺序先到先得。
 */
@Entity("oncall_overrides")
@Index("idx_oncall_overrides_schedule", ["scheduleId"])
@Index("idx_oncall_overrides_window", ["startsAt", "endsAt"])
export class OncallOverride {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 所属值班表 id。 */
  @Column({ type: "uuid" })
  scheduleId: string;

  /** 覆盖值班的内部用户 id（users.id）。 */
  @Column({ type: "int" })
  userId: number;

  /** 覆盖开始时刻（含）。 */
  @Column({ type: "timestamptz" })
  startsAt: Date;

  /** 覆盖结束时刻（不含）。 */
  @Column({ type: "timestamptz" })
  endsAt: Date;

  /** 覆盖原因（可空，排障可读）。 */
  @Column({ type: "varchar", length: 255, nullable: true })
  reason: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
