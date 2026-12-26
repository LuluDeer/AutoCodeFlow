import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

/** 竞技场盲测与并排对比的固定通道标识（2..4 路）。 */
export const ARENA_LANE_KEYS = ["A", "B", "C", "D"] as const;
export type ArenaLaneKey = (typeof ARENA_LANE_KEYS)[number];

/** 单条落盘通道元数据（存于 `agent_arena_runs.lanes_json`）。 */
export interface AgentArenaLaneRecord {
  laneKey: ArenaLaneKey;
  /** 规范化模型标识（优先 `provider/model`，回退调用方传入的引用）。 */
  modelRef: string;
  /** 调用方最初传入的模型或别名引用（如 `fast`、`openai/gpt-4o-mini`）。 */
  requestedModelRef?: string;
  providerId: string | null;
  model: string | null;
  alias?: string | null;
  status: "ok" | "error";
  latencyMs: number;
  ttftMs?: number | null;
  costMicroUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

/**
 * FEAT-ARENA-BLIND-ELO：多模型并行对比竞技场运行记录表（`agent_arena_runs`）。
 *
 * 索引全部由迁移 `1790000000420-AddAgentArenaVotes` 声明，实体不加 `@Index`。
 */
@Entity("agent_arena_runs")
export class AgentArenaRun {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 发起本次对比的用户 ID（对齐 `users.id`，integer）。 */
  @Column({ name: "user_id", type: "integer" })
  userId: number;

  /** 可选只读关联的 Agent 会话 ID（uuid）。 */
  @Column({ name: "session_id", type: "uuid", nullable: true })
  sessionId: string | null;

  /** 是否启用盲测对比模式。 */
  @Column({ name: "blind_mode", type: "boolean", default: false })
  blindMode: boolean;

  /** 经 RuntimeSecretScrubber 脱敏后的提示词摘要（最长 300 字符）。 */
  @Column({
    name: "prompt_preview",
    type: "varchar",
    length: 300,
    default: "",
  })
  promptPreview: string;

  /** 按展示顺序（A/B/C/D）排列的通道真实身份与性能成本快照。 */
  @Column({
    name: "lanes_json",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  lanesJson: AgentArenaLaneRecord[];

  /** 揭晓模型真实身份的时间（盲测投票/主动揭晓时写入；非盲测创建即写入）。 */
  @Column({ name: "revealed_at", type: "timestamptz", nullable: true })
  revealedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
