import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * W20 session-reference slice：跨会话引用（迁移 1790000000350）。
 *
 * 一行 = 「把 `fromSessionId` 的若干步结论，以只读快照的形式引用进
 * `toSessionId`」。快照写入后即冻结：读取侧永远直接用 `snapshotText`，
 * 绝不拿 `messageSeqs` 回源会话重新解释 —— `capturedThroughSeq` 记录的是
 * **源会话当时的进度坐标**（该会话自己生成序列里的 seq），不是目标会话的 seq。
 *
 * 索引命名与迁移 DDL 逐字一致（`scripts/check-index-drift.mjs` 静态比对）。
 */
@Entity("agent_session_references")
@Index("idx_agent_session_references_toSessionId_createdAt", [
  "toSessionId",
  "createdAt",
])
export class AgentSessionReference {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 被引用的源会话 id。 */
  @Column({ type: "uuid" })
  fromSessionId: string;

  /** 被注入的目标会话 id（引用归属于它，列表按它过滤）。 */
  @Column({ type: "uuid" })
  toSessionId: string;

  /** 被引用的源会话步骤序号（升序去重）——来源存证，可回溯到具体步骤。 */
  @Column({ type: "jsonb", default: () => "'[]'" })
  messageSeqs: number[];

  /** 冻结的只读快照正文（≤4000 字，超限带 `…[truncated]`）。 */
  @Column({ type: "text" })
  snapshotText: string;

  /** 快照覆盖到源会话的哪一步（= 被引用 seq 的最大值；空引用为 0）。 */
  @Column({ type: "int" })
  capturedThroughSeq: number;

  /** 创建者（`user:<username>` / `user:<id>`）；内部无主体调用为 null。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  createdBy: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
