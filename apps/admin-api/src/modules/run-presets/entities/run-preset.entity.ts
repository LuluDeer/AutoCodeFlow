import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import type { PresetParamSchema } from "../param-schema.util";

/** 目标类型封闭枚举（数组 as const）。 */
export const PRESET_TARGET_KINDS = ["sop", "task_template"] as const;
export type PresetTargetKind = (typeof PRESET_TARGET_KINDS)[number];

/** 可见性封闭枚举：private 仅属主；team 团队共享（可读可跑，改删仍仅属主 / 管理员）。 */
export const PRESET_VISIBILITIES = ["private", "team"] as const;
export type PresetVisibility = (typeof PRESET_VISIBILITIES)[number];

/**
 * `run_presets` 表：SOP / 任务模板的参数化表单预设 + 团队共享运行预设。
 *
 * 一条预设绑定一个目标（SOP 或任务模板），保存一份参数模式（`paramsSchema`）
 * 与一份已填默认值（`values`）；运行时按模式校验取值，渲染占位符后走既有
 * SOP 指派 / 模板实例化公开服务生成真实任务或工单。
 */
@Entity("run_presets")
@Index("idx_run_presets_visibility_target", ["visibility", "targetKind"])
@Index("idx_run_presets_ownerUser", ["ownerUserId"])
export class RunPreset {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 128 })
  name: string;

  @Column({ type: "varchar", length: 500, nullable: true })
  description: string | null;

  /** `sop` | `task_template`。 */
  @Column({ type: "varchar", length: 20 })
  targetKind: PresetTargetKind;

  /** 目标 SOP 或任务模板主键（uuid）。 */
  @Column({ type: "uuid" })
  targetId: string;

  /** 参数模式数组（结构合法性由 `validatePresetSchema` 守门）。 */
  @Column({ type: "jsonb" })
  paramsSchema: PresetParamSchema[];

  /** 已填默认值（规范化对象，键与 paramsSchema.name 对齐）。 */
  @Column({ type: "jsonb" })
  values: Record<string, unknown>;

  /** `private` | `team`，缺省 private。 */
  @Column({ type: "varchar", length: 16, default: "private" })
  visibility: PresetVisibility;

  /** 属主用户 id（users.id）。 */
  @Column({ type: "integer" })
  ownerUserId: number;

  /** 创建者属主键，`user:<id>`（审计与排障用）。 */
  @Column({ type: "varchar", length: 128 })
  createdBy: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
