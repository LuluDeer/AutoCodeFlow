import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from "typeorm";

import type { InboundTriggerDeliveryStatus } from "../inbound-trigger.types";

/**
 * W45-6（F6）：`agent_inbound_trigger_deliveries` 实体（迁移 `1790000000394-AddInboundTriggers`）。
 *
 * 记录每一次通过验签的入站投递及其最终处置结果：
 *  - `accepted`：通过验签/规则/去噪且未挂载外部派发端口，已落盘等待接线
 *  - `dispatched`：已成功派发至数字员工（新建或 Steer 活跃会话）或任务
 *  - `deduplicated`：命中 `(trigger_id, delivery_id)` 投递幂等去重
 *  - `coalesced`：命中 `coalesce_window_sec` 内同 `(trigger_id, dedup_key)` 告警风暴合并
 *  - `filtered`：未通过 `match_rules` 过滤
 *  - `failed`：外部派发端口执行失败（失败详情截断记入 `error_message`）
 */
@Entity("agent_inbound_trigger_deliveries")
export class InboundTriggerDelivery {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "trigger_id", type: "uuid" })
  triggerId: string;

  @Column({
    name: "delivery_id",
    type: "varchar",
    length: 128,
    nullable: true,
  })
  deliveryId: string | null;

  @Column({
    name: "dedup_key",
    type: "varchar",
    length: 200,
    nullable: true,
  })
  dedupKey: string | null;

  @Column({ name: "status", type: "varchar", length: 24 })
  status: InboundTriggerDeliveryStatus;

  @Column({
    name: "payload_summary",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  payloadSummary: Record<string, unknown>;

  @Column({
    name: "raw_payload_redacted",
    type: "jsonb",
    nullable: true,
  })
  rawPayloadRedacted?: unknown | null;

  @Column({
    name: "headers_redacted",
    type: "jsonb",
    nullable: true,
  })
  headersRedacted?: Record<string, string> | null;

  @Column({
    name: "signature_verified",
    type: "boolean",
    nullable: true,
  })
  signatureVerified?: boolean | null;

  @Column({ name: "session_id", type: "uuid", nullable: true })
  sessionId: string | null;

  @Column({
    name: "error_message",
    type: "varchar",
    length: 500,
    nullable: true,
  })
  errorMessage: string | null;

  @CreateDateColumn({ name: "received_at", type: "timestamptz" })
  receivedAt: Date;
}
