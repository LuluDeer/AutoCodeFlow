import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 维护窗口策略模式：
 * - `freeze_block`：阻断计划触发（高优先级）；
 * - `require_approval`：标记运行需审批/覆盖放行（中优先级）；
 * - `advisory`：仅提示告警，不阻断（低优先级）。
 */
export enum MaintenanceWindowMode {
  FREEZE_BLOCK = "freeze_block",
  REQUIRE_APPROVAL = "require_approval",
  ADVISORY = "advisory",
}

/**
 * 维护窗口排程形态：
 * - `one_time`：一次性时间区间 `[startsAt, endsAt)`；
 * - `recurring`：周期性 5 字段 Cron + 持续时长 `durationMinutes`（按 `timezone` 评估）。
 */
export enum MaintenanceWindowScheduleType {
  ONE_TIME = "one_time",
  RECURRING = "recurring",
}

export const MAINTENANCE_WINDOW_MODES: readonly MaintenanceWindowMode[] = [
  MaintenanceWindowMode.FREEZE_BLOCK,
  MaintenanceWindowMode.REQUIRE_APPROVAL,
  MaintenanceWindowMode.ADVISORY,
] as const;

export const MAINTENANCE_WINDOW_SCHEDULE_TYPES: readonly MaintenanceWindowScheduleType[] =
  [
    MaintenanceWindowScheduleType.ONE_TIME,
    MaintenanceWindowScheduleType.RECURRING,
  ] as const;

/**
 * 企业级维护窗口与发布冻结日历实体（表 `maintenance_windows`，迁移 `1790000000414`）。
 *
 * 约定：
 * - 所有索引与 CHECK 约束均仅在迁移 DDL 声明，实体不挂 `@Index`（对齐 `check-index-drift` 守卫）；
 * - 物理列名 snake_case，TS 属性 camelCase；`project_id = NULL` 代表全局窗口；
 * - `task_tags = []` 代表不限标签（命中作用域内全部任务），非空数组按 OR 交集匹配。
 */
@Entity("maintenance_windows")
export class MaintenanceWindow {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "name", type: "varchar", length: 200 })
  name: string;

  @Column({ name: "description", type: "text", nullable: true })
  description: string | null;

  @Column({
    name: "mode",
    type: "varchar",
    length: 32,
    default: MaintenanceWindowMode.FREEZE_BLOCK,
  })
  mode: MaintenanceWindowMode;

  @Column({
    name: "schedule_type",
    type: "varchar",
    length: 16,
    default: MaintenanceWindowScheduleType.ONE_TIME,
  })
  scheduleType: MaintenanceWindowScheduleType;

  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  @Column({ name: "timezone", type: "varchar", length: 64, default: "UTC" })
  timezone: string;

  @Column({ name: "starts_at", type: "timestamptz", nullable: true })
  startsAt: Date | null;

  @Column({ name: "ends_at", type: "timestamptz", nullable: true })
  endsAt: Date | null;

  @Column({ name: "cron_expr", type: "varchar", length: 100, nullable: true })
  cronExpr: string | null;

  @Column({ name: "duration_minutes", type: "integer", nullable: true })
  durationMinutes: number | null;

  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  @Column({ name: "task_tags", type: "jsonb", default: () => "'[]'::jsonb" })
  taskTags: string[];

  @Column({
    name: "allow_emergency_override",
    type: "boolean",
    default: false,
  })
  allowEmergencyOverride: boolean;

  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @Column({ name: "updated_by", type: "integer", nullable: true })
  updatedBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
