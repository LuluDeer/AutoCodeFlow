import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type {
  ToolPermissionBehavior,
  ToolPermissionScopeType,
} from "../tool-permission.util";

/**
 * Wave 21（w21-tool-permission）：统一工具权限规则（迁移 1790000000353）。
 *
 * 一行 = 一条按作用域匹配的工具权限规则：
 *  - scopeType=global 时 scopeId 必须为空（全体生效）；
 *    scopeType=project / employee 时 scopeId 必填（同 scopeId 才匹配）。
 *  - toolPattern 支持 `*` 通配（如 deploy_*）；ruleContent 为可空的内容约束。
 *  - behavior=allow|ask|deny；priority 越大同作用域越先；enabled=false 不生效。
 *
 * 索引名 / 列序与迁移 DDL 逐字一致（check-index-drift 静态比对）。
 */
@Entity("agent_tool_permission_rules")
@Index("idx_agent_tool_permission_rules_scope", [
  "scopeType",
  "scopeId",
  "enabled",
])
@Index("idx_agent_tool_permission_rules_pattern", ["toolPattern"])
export class AgentToolPermissionRule {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 作用域类型：global / project / employee。 */
  @Column({ type: "varchar", length: 16 })
  scopeType: ToolPermissionScopeType;

  /** 作用域编号：project / employee 的归属 id；global 为 null。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  scopeId: string | null;

  /** 工具名通配模式，支持 `*`（如 deploy_*）。 */
  @Column({ type: "varchar", length: 200 })
  toolPattern: string;

  /** 可空的内容约束；null = 不限定调用内容。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  ruleContent: string | null;

  /** 命中后的行为：allow / ask / deny。 */
  @Column({ type: "varchar", length: 8 })
  behavior: ToolPermissionBehavior;

  /** 同作用域下越大越先。 */
  @Column({ type: "int", default: 0 })
  priority: number;

  /** false = 该规则不生效。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 创建者（`user:<username>` 或 `user:<id>`）；内部无主体调用为 null。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  createdBy: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
