import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * A2A 任务出站回调配置（R40-W2）：`a2a_task_callbacks`。
 *
 * 每个 A2A 任务至多一份回调配置（`taskId` 唯一索引）：外部调用方在创建任务时
 * 可选订阅 `callbackUrl`，任务进入终态（done / failed / cancelled）时由
 * `a2a-callback.service` 签名 POST 到该地址。
 *
 * ## 红线
 *
 * · `secretCiphertext` 只存密文（`enc:v1:` 信封）；明文 secret 仅在创建/轮换
 *   响应里一次性返回，任何读接口都不回传；
 * · 本表不含第二套派发/重试引擎：投递账本在 `a2a_callback_deliveries`，重试/
 *   退避/抢占由回调服务统一负责（ADR-050 红线在出站方向的落地）；
 * · `events` 是订阅子集（jsonb 字符串数组），缺省为全部对外终态。
 */
@Entity("a2a_task_callbacks")
@Index("uq_a2a_task_callbacks_task_id", ["taskId"], { unique: true })
export class A2aTaskCallback {
  @PrimaryGeneratedColumn("uuid") id: string;

  /** 关联的 A2A 任务句柄（`a2a_task.id`）。 */
  @Column({ type: "uuid" })
  taskId: string;

  /** 回调投递目标地址（http/https，注册与出站前都过 SSRF 闸）。 */
  @Column({ type: "varchar", length: 500 })
  callbackUrl: string;

  /**
   * HMAC 签名密钥密文（`enc:v1:` 信封）；NULL 表示未配置 secret（投递时仍签名，
   * 密钥由平台生成但不落明文——见服务层生成逻辑）。
   */
  @Column({ type: "text", nullable: true })
  secretCiphertext: string | null;

  /** 订阅的事件子集（A2A 终态小写词表：`done` / `failed` / `cancelled`）。 */
  @Column({
    type: "jsonb",
    default: () => `'["done","failed","cancelled"]'`,
  })
  events: string[];

  /** 是否启用；停用配置不参与投递与调度扫描。 */
  @Column({ type: "boolean", default: true })
  enabled: boolean;

  /** 来源外部调用方 API Key 行 id（机器面注册时落；页面管理时为 NULL）。 */
  @Column({ type: "int", nullable: true })
  createdByApiKeyId: number | null;

  /** 页面管理时记录的平台用户 id（机器面注册时为 NULL）。 */
  @Column({ type: "int", nullable: true })
  createdByUserId: number | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt: Date;
}
