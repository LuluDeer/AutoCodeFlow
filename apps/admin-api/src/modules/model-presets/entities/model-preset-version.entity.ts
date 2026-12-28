import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

import type { ModelPresetSnapshot } from "../model-presets.types";

/**
 * `model_preset_versions` 不可变版本快照实体
 * （迁移 `1790000000425-AddModelPresetsAndRbac`）。
 *
 * 每条记录在预设创建、更新或版本恢复时写入一次且永不就地覆盖；
 * 全部索引均由迁移 DDL 声明，实体不挂 `@Index`。
 */
@Entity("model_preset_versions")
export class ModelPresetVersion {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "preset_id", type: "uuid" })
  presetId: string;

  @Column({ name: "version", type: "integer" })
  version: number;

  @Column({ name: "snapshot_json", type: "jsonb" })
  snapshotJson: ModelPresetSnapshot;

  @Column({
    name: "commit_message",
    type: "varchar",
    length: 300,
    nullable: true,
  })
  commitMessage: string | null;

  @Column({ name: "author_user_id", type: "integer", nullable: true })
  authorUserId: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
