import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

import {
  DELIVERABLE_SOURCES,
  type DeliverableSource,
} from "../deliverables.util";

/**
 * Wave 21（w21-deliverables）：`agent_turn_deliverables` 的 TypeORM 投影
 * （迁移 1790000000354）。
 *
 * 一行 = 某一轮里被声明（source=declared，present 工具）或被判定发生变更
 * （source=changed，工作区变更摘要）的一个交付文件。
 *   · `path` 是规范化后的路径（斜杠分隔；规范化规则见 deliverables.util.ts）；
 *   · `display` 是给人看的短标签，可空；
 *   · `added` / `deleted` 是增删行数（二进制或超大文件为 0）；
 *   · `binary` 标出二进制文件；
 *   · `beforeHash` / `afterHash` 只存前后内容哈希（不存全文，diff 不可编造）。
 *
 * 唯一键 (sessionId, turnSeq, path, source) 保证同一轮同一路径同一来源只落一行；
 * 普通索引 (sessionId, turnSeq) 供按轮次读取。
 */
@Entity("agent_turn_deliverables")
@Index(
  "uq_agent_turn_deliverables_session_turn_path_source",
  ["sessionId", "turnSeq", "path", "source"],
  { unique: true },
)
@Index("idx_agent_turn_deliverables_sessionId_turnSeq", [
  "sessionId",
  "turnSeq",
])
export class AgentTurnDeliverable {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  sessionId: string;

  @Column({ type: "int" })
  turnSeq: number;

  @Column({ type: "varchar", length: 1024 })
  path: string;

  @Column({ type: "varchar", length: 512, nullable: true })
  display: string | null;

  @Column({ type: "int", default: 0 })
  added: number;

  @Column({ type: "int", default: 0 })
  deleted: number;

  @Column({ type: "boolean", default: false })
  binary: boolean;

  @Column({ type: "varchar", length: 16 })
  source: DeliverableSource;

  @Column({ type: "varchar", length: 64, nullable: true })
  beforeHash: string | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  afterHash: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}

export { DELIVERABLE_SOURCES };
