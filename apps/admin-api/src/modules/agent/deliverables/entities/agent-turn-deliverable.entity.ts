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
 *
 * Wave 38（W38-2）：补 `employeeId` 归属键——交付物此前只能经
 * `agent_thread.employee_id → session_id` 间接推员工，而 `session_id` 可空。
 * 该列可空（非员工会话/存量行 = 不知道），写入时由会话上下文解析，
 * (employeeId, createdAt DESC) 索引供员工产出读面翻页。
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
@Index("idx_agent_turn_deliverables_employeeId_createdAt", [
  "employeeId",
  "createdAt",
])
export class AgentTurnDeliverable {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /**
   * 归属员工（`employee.id`）。
   *
   * NULL = 无法确定（存量行 / 非员工会话 / 会话上下文未写明）。**不得编造**：
   * 读取侧据此区分「这个员工的产出」与「不知道是谁的产出」。
   */
  @Column({ type: "uuid", nullable: true })
  employeeId: string | null;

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
