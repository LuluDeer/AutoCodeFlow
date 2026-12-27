import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type {
  PermissionRuleEffect,
  PermissionRuleScope,
} from "../matcher.util";

/**
 * `agent_permission_rules` 实体（迁移 `1790000000428-AddPermissionRuleSets`）。
 *
 * 物理列使用 snake_case，TS 属性使用 camelCase；全部索引均由迁移 DDL 声明，
 * 实体不挂 `@Index`（避免 `check-index-drift` 误报）。
 */
@Entity("agent_permission_rules")
export class AgentPermissionRule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "name", type: "varchar", length: 120 })
  name: string;

  @Column({ name: "description", type: "text", nullable: true })
  description: string | null;

  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  @Column({ name: "priority", type: "integer", default: 100 })
  priority: number;

  @Column({ name: "scope", type: "varchar", length: 24, default: "global" })
  scope: PermissionRuleScope;

  @Column({ name: "scope_id", type: "uuid", nullable: true })
  scopeId: string | null;

  @Column({ name: "effect", type: "varchar", length: 16 })
  effect: PermissionRuleEffect;

  @Column({ name: "tool_pattern", type: "varchar", length: 160 })
  toolPattern: string;

  @Column({
    name: "command_pattern",
    type: "varchar",
    length: 256,
    nullable: true,
  })
  commandPattern: string | null;

  @Column({ name: "path_prefix", type: "varchar", length: 512, nullable: true })
  pathPrefix: string | null;

  @Column({
    name: "host_pattern",
    type: "varchar",
    length: 256,
    nullable: true,
  })
  hostPattern: string | null;

  @Column({ name: "reason", type: "varchar", length: 300, nullable: true })
  reason: string | null;

  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
