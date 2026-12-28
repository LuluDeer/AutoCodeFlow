import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/**
 * Wave 19（w19-auto-resume）：`agent_session_resume_markers` 实体（迁移 344）。
 *
 * 一行 = 一个「已开始但尚未结算的 turn」的恢复标记：
 *  - `markTurnStart` 在 turn 开始时写行（同 (sessionId, turn) 唯一）；
 *  - `settle(sessionId)` 在 turn 正常结束时置 `settledAt` → 不再被扫描；
 *  - `scan` 只捞 `settledAt IS NULL AND resumedAt IS NULL` 且已过 settle
 *    窗口的行，条件写认领（affected>0）后才调用 `sendMessageAndResume`。
 */
@Entity("agent_session_resume_markers")
@Index("uq_agent_session_resume_markers_session_turn", ["sessionId", "turn"], {
  unique: true,
})
@Index("idx_agent_session_resume_markers_settled_at", ["settledAt"])
// PERF-05（迁移 1790000000411）：未结算未认领恢复候选按 startedAt 升序扫描。
@Index("idx_agent_session_resume_markers_pending_started", ["startedAt"], {
  where: '"settledAt" IS NULL AND "resumedAt" IS NULL',
})
export class AgentSessionResumeMarker {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "uuid" })
  sessionId: string;

  /** 会话内的 turn 序号（从 1 起的业务编号，不由本表生成）。 */
  @Column({ type: "int" })
  turn: number;

  /** 开启该 turn 时的会话标题快照（供恢复卡片展示）。 */
  @Column({ type: "varchar", length: 255, nullable: true })
  title: string | null;

  /** turn 开始时刻；scan 的 settle 窗口基准。 */
  @Column({ type: "timestamptz" })
  startedAt: Date;

  /** 正常结算时刻（turn 已结束 / 人工 dismiss）；NULL = 未结算候选。 */
  @Column({ type: "timestamptz", nullable: true })
  settledAt: Date | null;

  /** 最近一次自动续跑认领的时刻；条件写 CAS 的防重复闸。 */
  @Column({ type: "timestamptz", nullable: true })
  resumedAt: Date | null;

  /** 已自动续跑次数（每次条件写 +1；默认 0）。 */
  @Column({ type: "int", default: 0 })
  resumeCount: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
