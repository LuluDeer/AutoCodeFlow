import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * Wave 20（w20-session-worktree）：会话隔离工作树 `agent_session_worktrees`。
 *
 * 一行 = 某个会话在某个仓库上开的一个工作树。state 是软删标记：
 * active → removed 只改状态不删行（保留可审计历史）；同一会话同一时刻
 * 至多一条 active（部分唯一索引 uq_agent_session_worktrees_active_session
 * 兜并发双建）。表中没有令牌、密钥类列。
 */
export const AGENT_SESSION_WORKTREE_STATES = ["active", "removed"] as const;
export type AgentSessionWorktreeState =
  (typeof AGENT_SESSION_WORKTREE_STATES)[number];

@Entity("agent_session_worktrees")
@Index("idx_agent_session_worktrees_sessionId", ["sessionId"])
@Index("idx_agent_session_worktrees_sessionId_state", ["sessionId", "state"])
@Index("uq_agent_session_worktrees_active_session", ["sessionId"], {
  unique: true,
  where: `"state" = 'active'`,
})
export class AgentSessionWorktree {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 归属会话 id（agent_sessions.id）。 */
  @Column({ type: "uuid" })
  sessionId: string;

  /** 主仓库根目录（绝对路径）。 */
  @Column({ type: "varchar", length: 1024 })
  repoPath: string;

  /** 派生的工作树目录（必须位于 repoPath 的 .agents/worktrees 下）。 */
  @Column({ type: "varchar", length: 1024 })
  worktreePath: string;

  /** 该工作树独占的分支：agent-session/<会话前 8 位>。 */
  @Column({ type: "varchar", length: 255 })
  branch: string;

  /** 调用方显式给出的基线提交（可空）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  baseCommit: string | null;

  @Column({ type: "varchar", length: 16, default: "active" })
  state: AgentSessionWorktreeState;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
