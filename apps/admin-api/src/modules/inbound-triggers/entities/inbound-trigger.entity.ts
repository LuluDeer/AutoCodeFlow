import { Exclude } from "class-transformer";
import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type {
  InboundTriggerMatchRule,
  InboundTriggerSessionStrategy,
  InboundTriggerSourceType,
  InboundTriggerTargetKind,
} from "../inbound-trigger.types";

/**
 * W45-6（F6）：`agent_inbound_triggers` 实体（迁移 `1790000000394-AddInboundTriggers`）。
 *
 * 物理列使用 snake_case，TS 属性使用 camelCase；索引仅在迁移 DDL 中声明，
 * 实体不挂 `@Index`（与全仓 `index-drift` 守卫口径一致）。
 * `secretEncrypted` 遵循三腿凭据防线：`select: false` + `@Exclude()` + DTO 掩码，
 * 仅验签窄路径通过 QueryBuilder `.addSelect("trigger.secretEncrypted")` 显式读取。
 */
@Entity("agent_inbound_triggers")
export class InboundTrigger {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "project_id", type: "uuid", nullable: true })
  projectId: string | null;

  @Column({ name: "name", type: "varchar", length: 120 })
  name: string;

  @Column({ name: "source_type", type: "varchar", length: 32 })
  sourceType: InboundTriggerSourceType;

  @Column({ name: "secret_encrypted", type: "text", select: false })
  @Exclude()
  secretEncrypted: string;

  @Column({
    name: "match_rules",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  matchRules: InboundTriggerMatchRule[];

  @Column({
    name: "dedup_key_path",
    type: "varchar",
    length: 160,
    nullable: true,
  })
  dedupKeyPath: string | null;

  @Column({ name: "coalesce_window_sec", type: "integer", default: 60 })
  coalesceWindowSec: number;

  @Column({ name: "target_kind", type: "varchar", length: 24 })
  targetKind: InboundTriggerTargetKind;

  @Column({ name: "target_id", type: "uuid" })
  targetId: string;

  @Column({
    name: "session_strategy",
    type: "varchar",
    length: 32,
    default: "isolated",
  })
  sessionStrategy: InboundTriggerSessionStrategy;

  @Column({ name: "prompt_template", type: "text" })
  promptTemplate: string;

  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  /** 对齐全仓 `users.id` integer 主键（TS `number`）。 */
  @Column({ name: "created_by", type: "integer" })
  createdBy: number;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
