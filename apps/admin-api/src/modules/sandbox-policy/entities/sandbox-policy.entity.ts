import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type {
  SandboxMode,
  SandboxNetworkMode,
  SandboxScopeType,
} from "../sandbox-policy.types";

/**
 * `sandbox_policies` 表：全局 / 项目 / 数字员工 / 能力粒度的沙箱姿态策略。
 *
 * 索引仅在迁移 `1790000000397-AddSandboxPoliciesAndAudit.ts` 声明，实体不挂 `@Index`，
 * 避免 snake_case 物理列与 camelCase 属性触发 index-drift 假漂移。
 */
@Entity("sandbox_policies")
export class SandboxPolicy {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "scope_type", type: "varchar", length: 24 })
  scopeType: SandboxScopeType;

  @Column({ name: "scope_id", type: "uuid", nullable: true })
  scopeId: string | null;

  @Column({ name: "name", type: "varchar", length: 120 })
  name: string;

  @Column({
    name: "mode",
    type: "varchar",
    length: 24,
    default: "workspace_only",
  })
  mode: SandboxMode;

  @Column({
    name: "fail_closed_when_unavailable",
    type: "boolean",
    default: true,
  })
  failClosedWhenUnavailable: boolean;

  @Column({
    name: "allowed_read_paths",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  allowedReadPaths: string[];

  @Column({
    name: "allowed_write_paths",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  allowedWritePaths: string[];

  @Column({
    name: "denied_commands",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  deniedCommands: string[];

  @Column({
    name: "network_mode",
    type: "varchar",
    length: 24,
    default: "none",
  })
  networkMode: SandboxNetworkMode;

  @Column({
    name: "allowed_hosts",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  allowedHosts: string[];

  @Column({ name: "max_memory_mb", type: "integer", nullable: true })
  maxMemoryMb: number | null;

  @Column({ name: "max_cpu_seconds", type: "integer", nullable: true })
  maxCpuSeconds: number | null;

  @Column({ name: "enabled", type: "boolean", default: true })
  enabled: boolean;

  /** 最近更新者 `users.id`（integer）。 */
  @Column({ name: "updated_by", type: "integer", nullable: true })
  updatedBy: number | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
