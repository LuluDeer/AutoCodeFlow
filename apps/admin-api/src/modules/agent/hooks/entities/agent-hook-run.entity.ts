import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

import type { HookDecision, HookEvent, HookRunStatus } from "../hook.util";

/**
 * Wave 21（w21-hooks）：Agent Hook 执行账本。
 *
 * 每执行一个命中 Hook 记一行（未命中 / 已禁用的 Hook 不记）。
 * hookId 不建外键：删 Hook 配置后账本仍要保留可审计。
 * sessionId 是可选筛选列（`getRuns(limit, session?)` 用），不是必填上下文。
 */
@Entity("agent_hook_runs")
@Index("idx_agent_hook_runs_hookId", ["hookId"])
@Index("idx_agent_hook_runs_createdAt", ["createdAt"])
@Index("idx_agent_hook_runs_sessionId", ["sessionId"])
export class AgentHookRun {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  hookId: string;

  @Column({ type: "varchar", length: 32 })
  event: HookEvent;

  @Column({ type: "varchar", length: 16, nullable: true })
  decision: HookDecision | null;

  @Column({ type: "varchar", length: 16 })
  status: HookRunStatus;

  @Column({ type: "int" })
  durationMs: number;

  @Column({ type: "text", nullable: true })
  error: string | null;

  @Column({ type: "varchar", length: 128, nullable: true })
  sessionId: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
