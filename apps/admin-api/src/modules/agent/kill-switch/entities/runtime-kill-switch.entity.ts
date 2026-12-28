import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 停机闸作用域：global = 全量停机；project = 只停某个项目。 */
export const RUNTIME_KILL_SWITCH_SCOPES = ["global", "project"] as const;
export type RuntimeKillSwitchScope =
  (typeof RUNTIME_KILL_SWITCH_SCOPES)[number];

/**
 * Wave 19（w19-kill-switch）：Agent 全局紧急停机闸 `runtime_kill_switches`。
 *
 * 一行 = 一个作用域的闸状态（写入永远是 upsert，不保留历史版本；每次变更的
 * 操作者/原因/时间写在行上，完整操作链走 audit_logs）。
 *
 * ⚠️ `scopeId` 对 global 行必须归一为**空串**而不是 NULL：PG 的唯一约束认为
 * 多个 NULL 互不相等，(scope, scopeId) 唯一约束就拦不住重复的 global 行。
 * 迁移里用 CHECK 把这条口径也钉住。project 行才允许非空 scopeId。
 */
@Entity("runtime_kill_switches")
@Index("uq_runtime_kill_switches_scope_scope_id", ["scope", "scopeId"], {
  unique: true,
})
@Index("idx_runtime_kill_switches_scope", ["scope"])
export class RuntimeKillSwitch {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "varchar", length: 16 })
  scope: RuntimeKillSwitchScope;

  @Column({ type: "varchar", length: 128, nullable: true })
  scopeId: string | null;

  @Column({ type: "boolean", default: false })
  paused: boolean;

  @Column({ type: "text" })
  reason: string;

  @Column({ type: "varchar", length: 128 })
  by: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
