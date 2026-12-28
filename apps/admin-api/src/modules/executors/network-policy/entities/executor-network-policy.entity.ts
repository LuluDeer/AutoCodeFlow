import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 策略作用域：`global` 全局默认，`executor` 按执行器覆写。 */
export const EXECUTOR_NETWORK_POLICY_SCOPES = ["global", "executor"] as const;

export type ExecutorNetworkPolicyScope =
  (typeof EXECUTOR_NETWORK_POLICY_SCOPES)[number];

/**
 * `executor_network_policies` 表：执行器出网策略（全局默认 + 按执行器覆写）。
 *
 * 列口径：camelCase 直落 PG（与仓内新表约定一致，属性名 = 物理列名）。
 * 两条部分唯一索引同时在实体与迁移 329 声明（名称 / 表 / 列序 / 唯一性逐字一致，
 * 由 `scripts/check-index-drift.mjs` 静态比对）：
 *  - `global` 仅一行：`("scope") WHERE "scope" = 'global'`；
 *  - `executor` 按执行器唯一：`("scope", "executorId") WHERE "scope" = 'executor'`。
 *
 * `caCert` 为原始 PEM 文本，仅服务层内部用于合并与进程环境物化；所有 API 视图
 * 必须经 `toExecutorNetworkPolicyView` 脱敏，绝不回显完整证书。
 */
@Entity("executor_network_policies")
@Index("uq_executor_network_policies_global", ["scope"], {
  unique: true,
  where: "\"scope\" = 'global'",
})
@Index("uq_executor_network_policies_executor", ["scope", "executorId"], {
  unique: true,
  where: "\"scope\" = 'executor'",
})
export class ExecutorNetworkPolicy {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 16, default: "global" })
  scope: ExecutorNetworkPolicyScope;

  @Column({ name: "executorId", type: "varchar", length: 128, nullable: true })
  executorId: string | null;

  @Column({ name: "proxyUrl", type: "text", nullable: true })
  proxyUrl: string | null;

  @Column({ name: "noProxy", type: "text", nullable: true })
  noProxy: string | null;

  @Column({ name: "caCert", type: "text", nullable: true })
  caCert: string | null;

  @Column({ name: "allowHosts", type: "jsonb", default: () => "'[]'::jsonb" })
  allowHosts: string[];

  @Column({ name: "denyPrivateNetwork", type: "boolean", default: true })
  denyPrivateNetwork: boolean;

  @Column({ type: "boolean", default: true })
  enabled: boolean;

  @Column({ name: "updatedBy", type: "varchar", length: 64, nullable: true })
  updatedBy: string | null;

  @CreateDateColumn({ name: "createdAt", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updatedAt", type: "timestamptz" })
  updatedAt: Date;
}
