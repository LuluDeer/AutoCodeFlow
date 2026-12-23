import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 投递账本状态机（R40-W2）。 */
export type A2aCallbackDeliveryStatus =
  "pending" | "delivering" | "succeeded" | "dead";

/**
 * A2A 回调投递账本（R40-W2）：`a2a_callback_deliveries`。
 *
 * 一行 = 「某任务某次状态变化 / 一次重投」。调度器按 `(status, nextAttemptAt)`
 * 扫描到期的 `pending` 行；多副本并发靠条件 UPDATE 原子 claim（affected=1 才
 * 允许发请求），避免同一行被双发。
 *
 * ## 载荷纪律
 *
 * `payloadJson` 只放对外快照：taskId、status/event、产物摘要引用、timestamp；
 * 绝不落内部密钥、API Key 明文、完整请求凭证或内部会话细节。
 */
@Entity("a2a_callback_deliveries")
@Index("idx_a2a_callback_deliveries_status_next", ["status", "nextAttemptAt"])
@Index("idx_a2a_callback_deliveries_task", ["taskId"])
export class A2aCallbackDelivery {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** 所属回调配置（`a2a_task_callbacks.id`）。 */
  @Column({ type: "uuid" })
  callbackId: string;

  /** 关联任务句柄（冗余一份，便于按任务查询账本，免 JOIN）。 */
  @Column({ type: "uuid" })
  taskId: string;

  /** 事件名（A2A 终态小写词表，或 `test.ping`）。 */
  @Column({ type: "varchar", length: 32 })
  event: string;

  /** 投递出去的标准 JSON 快照（见载荷纪律）。 */
  @Column({ type: "jsonb" })
  payloadJson: Record<string, unknown>;

  @Column({ type: "varchar", length: 16, default: "pending" })
  status: A2aCallbackDeliveryStatus;

  /** 已尝试次数（每次 claim 成功 +1；成功/死亡不再增长）。 */
  @Column({ type: "int", default: 0 })
  attemptCount: number;

  /** 下一次允许尝试的时间；NULL 表示到期可立即投递。 */
  @Column({ type: "timestamptz", nullable: true })
  nextAttemptAt: Date | null;

  /** 最近一次响应 HTTP 状态码（网络错/超时为 NULL）。 */
  @Column({ type: "int", nullable: true })
  lastStatusCode: number | null;

  /** 最近一次失败原因（截断 500）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  lastError: string | null;

  /** 最近一次投递耗时（毫秒）。 */
  @Column({ type: "int", nullable: true })
  lastDurationMs: number | null;

  /** 成功时间（仅 `succeeded` 非空）。 */
  @Column({ type: "timestamptz", nullable: true })
  succeededAt: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
