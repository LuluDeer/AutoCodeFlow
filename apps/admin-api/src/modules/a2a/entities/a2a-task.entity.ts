import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * A2A 任务句柄（R38 · P0-1）：`a2a_task`。
 *
 * ## 它是什么，不是什么
 *
 * 是**映射行**：外部 `taskId` ↔ 既有内部事实（`work_item` / `agent_session` /
 * `agent_thread` / `correlation_id`）。不是第四套状态机、不是派发器、不是重试
 * 队列——ADR-050 的红线就是「不得新建第二套派发/重试/审计引擎」。故这里**没有**
 * `state` 列：对外状态由 `a2a-state.util.ts` 从 `work_item.state` +
 * `agent_session.status` 派生（读时算，不在两处各存一份会漂移的结论）。
 *
 * ## 幂等落点
 *
 * `uq_a2a_task_caller_idempotency (caller_api_key_id, idempotency_key)`：
 * 同一凭据 + 同一幂等键在 DB 层就只可能有一行。并发窗口由该唯一索引仲裁，
 * 23505 后回读胜者（与 `work_items.dedupe_key` / `orchestration_run.idempotency_key`
 * 完全同款做法）。加 `caller_api_key_id` 前缀的理由：不同集成方独立发号，
 * 不该互相撞键。
 *
 * `request_fingerprint` 是「同键不同体」判据（§5.5 `IDEMPOTENCY_CONFLICT`）：
 * 同键 + 同指纹 ⇒ 幂等重放（零新增行）；同键 + 不同指纹 ⇒ 409。
 */
@Entity("a2a_task")
export class A2aTask {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** 发起方 API Key 行 id（`api_keys.id`，int）——归因与幂等作用域。 */
  @Column({ name: "caller_api_key_id", type: "int" })
  callerApiKeyId: number;

  /** 幂等键（调用方给）。 */
  @Column({ name: "idempotency_key", type: "varchar", length: 200 })
  idempotencyKey: string;

  /** 语义指纹（`fingerprintA2aCreate` 的 sha256 hex）。 */
  @Column({ name: "request_fingerprint", type: "varchar", length: 64 })
  requestFingerprint: string;

  /** 目标员工（`employee.id`）。 */
  @Column({ name: "employee_id", type: "uuid" })
  employeeId: string;

  /** 底层工作项（`work_item.id`）——状态机与 SLA 的事实源。 */
  @Column({ name: "work_item_id", type: "uuid" })
  workItemId: string;

  /** 承载执行的 agent 会话（`agent_session.id`）；派发未完成时为 null。 */
  @Column({ name: "agent_session_id", type: "uuid", nullable: true })
  agentSessionId: string | null;

  /** 会话锚点线程（`agent_thread.id`）。 */
  @Column({ name: "agent_thread_id", type: "uuid", nullable: true })
  agentThreadId: string | null;

  /**
   * 触发谱系 id（ADR-048 的 `correlation_id` 口径）。
   *
   * 一次外部委派 = 一条新谱系的起点；后续内部派工沿用同一 id 就能把
   * 「哪个外部系统派下来的活」串起来（§P0-1「复用触发谱系」）。
   */
  @Column({ name: "correlation_id", type: "uuid" })
  correlationId: string;

  /** 会话标题（截断自 objective，仅供内部看板展示；不作为对外字段）。 */
  @Column({ name: "title", type: "varchar", length: 200, nullable: true })
  title: string | null;

  /** 任务级 SLA（`work_item.sla_at` 的快照，便于句柄读不 JOIN）。 */
  @Column({ name: "sla_at", type: "timestamptz", nullable: true })
  slaAt: Date | null;

  /**
   * 派发阶段失败原因（机器可读短码，如 `dispatch_failed:EMPLOYEE_GRANT_MISSING`）。
   *
   * 一旦非空，派生状态恒为 `failed`——**不重试**：重试必须由调用方以新幂等键
   * 发起（否则同一个键会来回产出互相矛盾的结果）。
   */
  @Column({ name: "failure_code", type: "varchar", length: 96, nullable: true })
  failureCode: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
