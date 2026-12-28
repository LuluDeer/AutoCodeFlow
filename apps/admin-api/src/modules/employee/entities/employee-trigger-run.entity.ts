import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

/** 触发来源：cron 定时扫描 / 手动 run-now / 事件触发（预留）。 */
export type TriggerRunSource = "cron" | "manual" | "event";

/** 单次触发尝试的终态：running=已发起未收口；succeeded/skipped/failed 为终态。 */
export type TriggerRunStatus = "running" | "succeeded" | "failed" | "skipped";

/**
 * R40-S2：员工触发器的**逐次触发尝试**运行记录（值守运行留痕）。
 *
 * 一行 = 一次 `EmployeeTriggerService` / 手动 run-now 的触发尝试（含被前置条件
 * 跳过的那几次）。与 `orchestration_node_run`（DAG 节点执行）、`agent_sessions`
 * （会话本身）都是不同口径：本表只回答「这条值守任务上次几点被尝试、结果如何、
 * 为什么跳过/失败」。
 *
 * 列名 camelCase（同 `agent_sessions` 口径），与迁移 1790000000259 的 DDL 逐字一致。
 */
@Entity("employee_trigger_runs")
@Index("idx_employee_trigger_runs_trigger_created", ["triggerId", "createdAt"])
@Index("idx_employee_trigger_runs_employee_status", ["employeeId", "status"])
export class EmployeeTriggerRun {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 所属触发器（`employee_trigger.id`）。 */
  @Column({ type: "uuid" })
  triggerId: string;

  /** 所属员工（冗余落列，便于按员工聚合，免 join 触发器表）。 */
  @Column({ type: "uuid" })
  employeeId: string;

  /** 触发来源：`cron` | `manual` | `event`。 */
  @Column({ type: "varchar", length: 16 })
  triggerSource: TriggerRunSource;

  /** 终态：`running` | `succeeded` | `failed` | `skipped`。 */
  @Column({ type: "varchar", length: 16 })
  status: TriggerRunStatus;

  /** 跳过原因（员工/版本非 published、无有效能力等）；非跳过行为 NULL。 */
  @Column({ type: "varchar", length: 200, nullable: true })
  skipReason: string | null;

  /** 尝试开始时刻。 */
  @Column({ type: "timestamptz" })
  startedAt: Date;

  /** 收口时刻；`running` 行为 NULL。 */
  @Column({ type: "timestamptz", nullable: true })
  endedAt: Date | null;

  /** 耗时（毫秒）；未收口行为 NULL。 */
  @Column({ type: "int", nullable: true })
  durationMs: number | null;

  /**
   * 执行关联引用：现有 `EmployeeRunService.execute` 返回的真实关联字段为
   * `sessionId`（employee_run 会话）；落这里便于从运行记录反查会话。无关联行为 NULL。
   */
  @Column({ type: "varchar", length: 128, nullable: true })
  resultRef: string | null;

  /** 失败摘要（截断脱敏，不存堆栈、不含密钥）；成功/跳过行为 NULL。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  errorSummary: string | null;

  /** 本次产出摘要文本（截断前 500 字）；无文本时 NULL。 */
  @Column({ type: "text", nullable: true })
  summaryText: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;
}
