import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * W3-5：值班表（轮换）。
 *
 * 实体属性名 = 库列名（camelCase 直落 PG，与 approval-center 域实体同款约定）；
 * DDL 事实源 = 迁移 `1790000000276-CreateOncallAndAlertRoutes`。
 * 成员有序列表见 `oncall_members` 子表；临时覆盖见 `oncall_overrides`。
 */
@Entity("oncall_schedules")
@Index("idx_oncall_schedules_enabled", ["enabled"])
export class OncallSchedule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 值班表可读名称（≤100 字）。 */
  @Column({ type: "varchar", length: 100 })
  name: string;

  /** IANA 时区标识，默认 `Asia/Shanghai`（展示与排障用；槽位划分按锚点 instant）。 */
  @Column({ type: "varchar", length: 64, default: "Asia/Shanghai" })
  timezone: string;

  /** 轮换周期：`daily` / `weekly`。 */
  @Column({ type: "varchar", length: 16, default: "daily" })
  rotationPeriod: string;

  /** 轮换锚点起始时刻（instant）。 */
  @Column({ type: "timestamptz" })
  anchorAt: Date;

  /** 是否启用；停用表不参与当前值班解析与告警路由。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
