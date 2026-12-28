import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import {
  SESSION_GOAL_PHASES,
  type SessionGoalPhase,
} from "../session-goal.util";

export const AGENT_SESSION_GOAL_PHASES = SESSION_GOAL_PHASES;
export type AgentSessionGoalPhase = SessionGoalPhase;

/**
 * Wave 21（w21-session-goal）：会话级目标 `agent_session_goals`。
 *
 * 一行 = 一个会话当前唯一的 same-session goal（sessionId 唯一索引
 * uq_agent_session_goals_sessionId 兜并发双建）：
 *  - phase ∈ active | paused | blocked | complete（CHECK 同值域）；
 *  - blockedReason 只在 blocked 阶段有值（恢复 active 时清空）；
 *  - maxGoalRounds 是轮次预算，roundsStarted 只由 admitRound 的
 *    条件写递增（不信任调用方传入的读数）；
 *  - revision 是 CAS 版本：每次接受的变更 +1，所有 mutation 的 WHERE
 *    都带旧 revision（见 session-goal.service.ts）。
 *
 * 表中没有令牌、密钥类列。索引命名与迁移 DDL 逐字一致（check-index-drift 静态比对）。
 */
@Entity("agent_session_goals")
@Index("uq_agent_session_goals_sessionId", ["sessionId"], { unique: true })
export class AgentSessionGoal {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 归属会话 id（agent_sessions.id），一会话至多一条目标。 */
  @Column({ type: "uuid" })
  sessionId: string;

  /** 目标说明 / 验收标准。 */
  @Column({ type: "text" })
  objective: string;

  @Column({ type: "varchar", length: 16, default: "active" })
  phase: AgentSessionGoalPhase;

  /** 仅 blocked 阶段非空；resume（blocked→active）时清空。 */
  @Column({ type: "text", nullable: true })
  blockedReason: string | null;

  /** 允许 admit 的轮次上限，默认 10。 */
  @Column({ type: "int", default: 10 })
  maxGoalRounds: number;

  /** 已准入的轮次数（只由 admitRound 原子递增）。 */
  @Column({ type: "int", default: 0 })
  roundsStarted: number;

  /** 乐观锁版本：每次接受的变更 +1（ADR-026）。 */
  @Column({ type: "int", default: 1 })
  revision: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
