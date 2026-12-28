import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/** 竞技场成对投票允许的裁决结果。 */
export const ARENA_VOTE_OUTCOMES = [
  "A",
  "B",
  "C",
  "D",
  "tie",
  "both_bad",
] as const;
export type ArenaVoteWinnerLane = (typeof ARENA_VOTE_OUTCOMES)[number];

/**
 * FEAT-ARENA-BLIND-ELO：多模型竞技场成对投票表（`agent_arena_votes`）。
 *
 * 唯一索引 `(arena_run_id, user_id)` 与查询索引全部由迁移
 * `1790000000420-AddAgentArenaVotes` 声明，实体不加 `@Index`。
 */
@Entity("agent_arena_votes")
export class AgentArenaVote {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 关联的竞技场运行 ID（对齐 `agent_arena_runs.id`）。 */
  @Column({ name: "arena_run_id", type: "uuid" })
  arenaRunId: string;

  /** 投票用户 ID（对齐 `users.id`，integer）。 */
  @Column({ name: "user_id", type: "integer" })
  userId: number;

  /** 胜出通道标识或平局/双差结果。 */
  @Column({ name: "winner_lane", type: "varchar", length: 16 })
  winnerLane: ArenaVoteWinnerLane;

  /** 胜出通道对应的规范化模型标识（`tie` / `both_bad` 时为 null）。 */
  @Column({
    name: "winner_model_ref",
    type: "varchar",
    length: 160,
    nullable: true,
  })
  winnerModelRef: string | null;

  /**
   * 落败通道的模型标识列表；当 `winnerLane` 为 `tie` 或 `both_bad` 时，
   * 保存全部参评模型标识以支撑确定性成对 Elo 重放。
   */
  @Column({
    name: "loser_model_refs_json",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  loserModelRefsJson: string[];

  /** 可选企业任务场景标签（如 `sql`、`ops_triage`、`sop`、`code`、`summary`）。 */
  @Column({ name: "task_tag", type: "varchar", length: 64, nullable: true })
  taskTag: string | null;

  /** 可选脱敏评审备注（最长 500 字符）。 */
  @Column({ name: "note", type: "varchar", length: 500, nullable: true })
  note: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
