import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * Wave 20（w20-mind-map）：会话探索图连线 `agent_mind_map_edges`。
 *
 * 一行 = 两个节点之间的一条有向关系。唯一约束
 * (sessionId, fromKey, toKey, rel) 使「同一条连线重复提交」在库层幂等：
 * 纯函数层也按同一口径跳过重复，不报错。
 *
 * 刻意不存 `id` 之外的节点引用：`fromKey` / `toKey` 是节点键而不是节点
 * 行 id——整张图按会话整体重写，用键引用不需要在重写时重映射 id。
 *
 * 表中没有令牌、密钥类列。
 */
@Entity("agent_mind_map_edges")
@Index(
  "uq_agent_mind_map_edges_session_rel",
  ["sessionId", "fromKey", "toKey", "rel"],
  { unique: true },
)
@Index("idx_agent_mind_map_edges_sessionId", ["sessionId"])
export class AgentMindMapEdge {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 归属会话 id（agent_sessions.id）。 */
  @Column({ type: "uuid" })
  sessionId: string;

  /** 起点节点键（同会话内必须存在）。 */
  @Column({ type: "varchar", length: 64 })
  fromKey: string;

  /** 终点节点键（同会话内必须存在）。 */
  @Column({ type: "varchar", length: 64 })
  toKey: string;

  /** 关系标签（如 explains / refutes / depends），默认 relates。 */
  @Column({ type: "varchar", length: 32, default: "relates" })
  rel: string;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
