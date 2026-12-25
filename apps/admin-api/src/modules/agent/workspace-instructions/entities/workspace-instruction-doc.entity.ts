import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * Wave 21（w21-workspace-instructions）：工作区指令文件 `workspace_instruction_docs`。
 *
 * 一行 = 某个作用域（user | project）下的一份指令文件：
 *  - `scopeType` 是 user | project 闭集（迁移层 CHECK 同值域）；
 *  - `scopeId`：user 为用户名或用户编号，project 为项目编号；
 *  - `(scopeType, scopeId, path)` 唯一，重复保存走 upsert；
 *  - `contentHash` 是 content 的 sha256 小写 hex，内容变更即变；
 *  - `enabled` 为 false 的文档不参与 resolve；
 *  - `updatedBy` 记录最近一次写入者的用户名（可空）。
 *
 * 表中没有令牌、密钥类列。
 */
export const WORKSPACE_INSTRUCTION_SCOPE_TYPES = ["user", "project"] as const;
export type WorkspaceInstructionScopeType =
  (typeof WORKSPACE_INSTRUCTION_SCOPE_TYPES)[number];

@Entity("workspace_instruction_docs")
@Index(
  "uq_workspace_instruction_docs_scope_path",
  ["scopeType", "scopeId", "path"],
  { unique: true },
)
@Index("idx_workspace_instruction_docs_scope_enabled", [
  "scopeType",
  "scopeId",
  "enabled",
])
export class WorkspaceInstructionDoc {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 作用域类型：user（用户级）或 project（项目级）。 */
  @Column({ type: "varchar", length: 16 })
  scopeType: WorkspaceInstructionScopeType;

  /** 作用域编号：用户名/用户编号或项目编号。 */
  @Column({ type: "varchar", length: 128 })
  scopeId: string;

  /** 指令文件路径（同一作用域内唯一）。 */
  @Column({ type: "varchar", length: 512 })
  path: string;

  /** 指令正文。 */
  @Column({ type: "text" })
  content: string;

  /** content 的 sha256 小写十六进制摘要。 */
  @Column({ type: "varchar", length: 64 })
  contentHash: string;

  /** 是否启用；停用后不进入解析。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 最近一次写入者的用户名。 */
  @Column({ type: "varchar", length: 128, nullable: true })
  updatedBy: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
