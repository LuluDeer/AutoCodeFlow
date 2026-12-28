import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

export const WEBHOOK_DELIVERY_STATUSES = [
  "pending",
  "delivered",
  "retrying",
  "dead_letter",
  "circuit_open",
] as const;

export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

export const WEBHOOK_REPLAYABLE_STATUSES = [
  "dead_letter",
  "circuit_open",
] as const;

export type WebhookReplayableStatus =
  (typeof WEBHOOK_REPLAYABLE_STATUSES)[number];

export const WEBHOOK_OUTBOX_DELIVERY_AUDIT_RESOURCE =
  "webhook_outbox_delivery" as const;

export const WEBHOOK_OUTBOX_AUDIT_ACTIONS = {
  ENQUEUE: "webhook_outbox.enqueue",
  REPLAY: "webhook_outbox.replay",
  BULK_REPLAY: "webhook_outbox.bulk_replay",
  CIRCUIT_RESET: "webhook_outbox.circuit_reset",
} as const;

/**
 * Outbound webhook reliability outbox delivery entity (`webhook_outbox_deliveries`).
 *
 * Indexes are declared exclusively in migration
 * `1790000000440-AddWebhookOutboxAndDeliverySlo.ts` — ZERO `@Index` decorators here.
 * Raw signing secrets are NEVER persisted on this entity; only `hasSigningSecret`
 * and masked `signingSecretPrefix` are recorded.
 */
@Entity("webhook_outbox_deliveries")
export class WebhookOutboxDelivery {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ name: "endpoint_key", type: "varchar", length: 160 })
  endpointKey: string;

  @Column({ name: "target_url", type: "varchar", length: 512 })
  targetUrl: string;

  @Column({ name: "event_type", type: "varchar", length: 120 })
  eventType: string;

  @Column({
    name: "payload_json",
    type: "jsonb",
    default: () => "'{}'::jsonb",
  })
  payloadJson: Record<string, unknown>;

  @Column({ name: "payload_sha256", type: "varchar", length: 64 })
  payloadSha256: string;

  @Column({
    name: "status",
    type: "varchar",
    length: 24,
    default: "pending",
  })
  status: WebhookDeliveryStatus;

  @Column({ name: "attempt_count", type: "integer", default: 0 })
  attemptCount: number;

  @Column({ name: "max_attempts", type: "integer", default: 5 })
  maxAttempts: number;

  @Column({ name: "next_attempt_at", type: "timestamptz", nullable: true })
  nextAttemptAt: Date | null;

  @Column({ name: "last_http_status", type: "integer", nullable: true })
  lastHttpStatus: number | null;

  @Column({ name: "last_latency_ms", type: "integer", nullable: true })
  lastLatencyMs: number | null;

  @Column({ name: "last_error", type: "text", nullable: true })
  lastError: string | null;

  @Column({ name: "has_signing_secret", type: "boolean", default: false })
  hasSigningSecret: boolean;

  @Column({
    name: "signing_secret_prefix",
    type: "varchar",
    length: 24,
    nullable: true,
  })
  signingSecretPrefix: string | null;

  /** Matches `users.id` (integer primary key, NEVER uuid). */
  @Column({ name: "created_by", type: "integer", nullable: true })
  createdBy: number | null;

  @Column({ name: "delivered_at", type: "timestamptz", nullable: true })
  deliveredAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
