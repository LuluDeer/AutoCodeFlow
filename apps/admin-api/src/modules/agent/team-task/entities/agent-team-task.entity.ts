import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * Wave 19（w19-team-task）：多 Agent 共享任务板 `agent_team_tasks`。
 *
 * 一行 = 某棵 root session 任务板上的一个任务（Team Task DAG 节点）。
 * `blockedBy` 是同一 root 下的前置任务 id 数组；认领要求所有 blocker 均已
 * completed。`writeScopes` 是**纯建议性**的路径前缀（不是锁）：只用于回传
 * writeScopeWarnings，从不阻断认领。
 *
 * `revision` 是 CAS（compare-and-set）值：每次状态变更 revision+1，所有
 * mutation 的 WHERE 都带旧 revision（见 team-task.service.ts）。
 */
export const AGENT_TEAM_TASK_STATUSES = [
  "pending",
  "in_progress",
  "completed",
  "deleted",
] as const;
export type AgentTeamTaskStatus = (typeof AGENT_TEAM_TASK_STATUSES)[number];

/** 每个 rootSession 的非 deleted 任务上限。 */
export const AGENT_TEAM_TASK_MAX_PER_ROOT = 256;

@Entity("agent_team_tasks")
@Index("idx_agent_team_tasks_root_status", ["rootSessionId", "status"])
export class AgentTeamTask {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 任务板归属的根会话 id。 */
  @Column({ type: "uuid" })
  rootSessionId: string;

  @Column({ type: "varchar", length: 200 })
  subject: string;

  @Column({ type: "text", nullable: true })
  description: string | null;

  @Column({ type: "varchar", length: 16, default: "pending" })
  status: AgentTeamTaskStatus;

  /** 认领该任务的 session id（in_progress 时必有；pending 时为 null）。 */
  @Column({ type: "uuid", nullable: true })
  ownerSessionId: string | null;

  /** 前置任务 id 数组（uuid）；所有依赖 completed 后才可认领。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  blockedBy: string[];

  /** 建议性写作用域（路径前缀），仅用于重叠告警，不是锁。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  writeScopes: string[];

  /** 乐观锁版本：每次成功变更 +1，条件写 WHERE 必须带 expectedRevision。 */
  @Column({ type: "int", default: 1 })
  revision: number;

  @Column({ type: "varchar", length: 64, nullable: true })
  createdBy: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
