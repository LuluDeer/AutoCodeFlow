import { Column, Entity, PrimaryGeneratedColumn } from "typeorm";

/** `orchestration_trace_span.kind`（chk_trace_kind）——span 词表闭集。 */
export const TRACE_SPAN_KINDS = [
  "graph.start",
  "fork",
  "node.start",
  "tool.call",
  "checkpoint.write",
  "decision",
  "join",
  "intervention",
  "node.end",
  "graph.end",
] as const;
export type TraceSpanKind = (typeof TRACE_SPAN_KINDS)[number];

/**
 * P4-A · `orchestration_trace_span` 表：跨 run trace span（迁移 1790000000246，任务书 §2.5）。
 *
 * `trace_id` 由入口生成并透传所有子 run；`correlation_id` 继承 ADR-048 执行谱系。
 * `payload` 只写脱敏结构化事实（private 记忆正文/凭据/完整工具参数禁止入表）。
 * 索引/唯一约束只在迁移 DDL 声明，实体不挂 @Index / @Unique（仓库惯例，
 * check-index-drift 校验）。列名 snake_case（DDL 原样），TS 属性 camelCase。
 */
@Entity("orchestration_trace_span")
export class OrchestrationTraceSpan {
  @PrimaryGeneratedColumn("uuid") id: string;

  @Column({ name: "trace_id", type: "varchar", length: 128 }) traceId: string;

  @Column({ name: "span_id", type: "varchar", length: 64 }) spanId: string;

  @Column({
    name: "parent_span_id",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  parentSpanId: string | null;

  @Column({ name: "run_id", type: "uuid", nullable: true }) runId:
    string | null;

  @Column({ name: "node_run_id", type: "uuid", nullable: true })
  nodeRunId: string | null;

  @Column({ name: "agent_run_id", type: "uuid", nullable: true })
  agentRunId: string | null;

  @Column({ name: "session_id", type: "uuid", nullable: true })
  sessionId: string | null;

  @Column({ name: "work_item_id", type: "uuid", nullable: true })
  workItemId: string | null;

  @Column({ name: "employee_id", type: "uuid", nullable: true })
  employeeId: string | null;

  @Column({ name: "clone_id", type: "uuid", nullable: true })
  cloneId: string | null;

  @Column({ name: "principal_id", type: "int", nullable: true })
  principalId: number | null;

  @Column({
    name: "brain_version",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  brainVersion: string | null;

  @Column({ name: "manager_employee_id", type: "uuid", nullable: true })
  managerEmployeeId: string | null;

  @Column({ name: "human_owner_user_id", type: "int", nullable: true })
  humanOwnerUserId: number | null;

  @Column({ type: "varchar", length: 32 }) kind: TraceSpanKind;

  @Column({ type: "jsonb", default: () => "'{}'::jsonb" })
  payload: Record<string, unknown>;

  @Column({ name: "correlation_id", type: "uuid", nullable: true })
  correlationId: string | null;

  @Column({ name: "started_at", type: "timestamptz", default: () => "now()" })
  startedAt: Date;

  @Column({ name: "ended_at", type: "timestamptz", nullable: true })
  endedAt: Date | null;
}
