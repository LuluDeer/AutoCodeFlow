import { Column, Entity, Index, PrimaryGeneratedColumn } from "typeorm";

/**
 * Wave 20（w20-session-query）：跨会话消息全文检索文档表 `agent_session_search_docs`。
 *
 * 一行 = 某个会话的某一步（`agent_steps.seq`）的**有界文本副本**。为什么不直接
 * 检索 `agent_steps`：steps 表是被读回重建 messages 的权威源（长文本、增长无上界），
 * 检索需要的是「命中片段 + 稳定排序」，两者读面不同；独立表让检索面可以单独收紧。
 *
 * 唯一约束 `(sessionId, seq)`：`syncSession` 以它为冲突目标做覆盖写，重复同步幂等。
 * 索引 `(sessionId, createdAt)`：按会话回看时间线。
 */
@Entity("agent_session_search_docs")
@Index("uq_agent_session_search_docs_sessionId_seq", ["sessionId", "seq"], {
  unique: true,
})
@Index("idx_agent_session_search_docs_sessionId_createdAt", [
  "sessionId",
  "createdAt",
])
export class AgentSessionSearchDoc {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 所属会话（级联删除：会话没了检索文档一并清理）。 */
  @Column({ type: "uuid" })
  sessionId: string;

  /** 会话内步骤序号（与 `agent_steps.seq` 同值，从 1 起）。 */
  @Column({ type: "int" })
  seq: number;

  /** 消息角色（system / user / assistant / tool 之一）。 */
  @Column({ type: "varchar", length: 32 })
  role: string;

  /** 该步请求的首个工具名（无工具调用为 null）。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  toolName: string | null;

  /** 可检索正文（trim 后有界，见 `SESSION_QUERY_MAX_DOC_TEXT_CHARS`）。 */
  @Column({ type: "text" })
  text: string;

  /** 步骤创建时间（与 `agent_steps.createdAt` 同值，决定检索排序）。 */
  @Column({ type: "timestamptz" })
  createdAt: Date;

  @Column({ type: "timestamptz" })
  updatedAt: Date;
}
