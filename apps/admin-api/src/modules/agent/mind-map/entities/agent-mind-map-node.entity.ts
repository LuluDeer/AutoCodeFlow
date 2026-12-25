import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

import type { MindMapStatus } from "../mind-map.util";

/**
 * Wave 20（w20-mind-map）：会话探索图节点 `agent_mind_map_nodes`。
 *
 * 一行 = 某会话探索图里的一个节点：
 *  - `nodeKey` 是会话内唯一键（模型给出的稳定短标识），唯一约束
 *    (sessionId, nodeKey) 让「重复加同一节点」在库层也立不住；
 *  - `parentKey` 指向同会话的父节点键（可空，仅层级提示；刻意不建外键——
 *    节点会被整体重写，外键只会把写入顺序变成隐性约束）；
 *  - `status` ∈ open | verified | solved | refuted（迁移 351 的 CHECK 同值域）。
 *
 * ⚠ 探索目标（`set_goal`）也落在本表：保留节点键 `__goal__`（见
 * `mind-map.util.ts` 的 `MIND_MAP_GOAL_NODE_KEY`）。读面把它单独提成
 * `goal` 字段，既不出现在节点列表里，也不计入 200 条节点上限——这样
 * 「目标」不需要第三张表，也不需要往会话表加列。
 *
 * 表中没有令牌、密钥类列。
 */
@Entity("agent_mind_map_nodes")
@Index("uq_agent_mind_map_nodes_session_nodeKey", ["sessionId", "nodeKey"], {
  unique: true,
})
@Index("idx_agent_mind_map_nodes_sessionId", ["sessionId"])
export class AgentMindMapNode {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 归属会话 id（agent_sessions.id）。 */
  @Column({ type: "uuid" })
  sessionId: string;

  /** 会话内的稳定节点键（字母、数字与 _ . : -，1..64 位）。 */
  @Column({ type: "varchar", length: 64 })
  nodeKey: string;

  @Column({ type: "varchar", length: 200 })
  title: string;

  @Column({ type: "text", nullable: true })
  body: string | null;

  /** 节点类型（自由文本，如 hypothesis / fact），不设枚举。 */
  @Column({ type: "varchar", length: 32, nullable: true })
  kind: string | null;

  @Column({ type: "varchar", length: 16, default: "open" })
  status: MindMapStatus;

  @Column({ type: "varchar", length: 64, nullable: true })
  parentKey: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
