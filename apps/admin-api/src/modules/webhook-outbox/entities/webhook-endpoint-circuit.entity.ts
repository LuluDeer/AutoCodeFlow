import { Column, Entity, PrimaryColumn, UpdateDateColumn } from "typeorm";

export const WEBHOOK_CIRCUIT_STATES = ["closed", "open", "half_open"] as const;

export type WebhookCircuitState = (typeof WEBHOOK_CIRCUIT_STATES)[number];

export const WEBHOOK_ENDPOINT_CIRCUIT_AUDIT_RESOURCE =
  "webhook_endpoint_circuit" as const;

/**
 * Per-endpoint outbound webhook circuit breaker entity (`webhook_endpoint_circuits`).
 *
 * Indexes are declared exclusively in migration
 * `1790000000440-AddWebhookOutboxAndDeliverySlo.ts` — ZERO `@Index` decorators here.
 * Raw signing secrets are NEVER persisted on this entity; only `hasSigningSecret`
 * and masked `signingSecretPrefix` are recorded.
 */
@Entity("webhook_endpoint_circuits")
export class WebhookEndpointCircuit {
  @PrimaryColumn({ name: "endpoint_key", type: "varchar", length: 160 })
  endpointKey: string;

  @Column({ name: "target_url", type: "varchar", length: 512 })
  targetUrl: string;

  @Column({
    name: "state",
    type: "varchar",
    length: 24,
    default: "closed",
  })
  state: WebhookCircuitState;

  @Column({ name: "consecutive_failures", type: "integer", default: 0 })
  consecutiveFailures: number;

  @Column({ name: "failure_threshold", type: "integer", default: 5 })
  failureThreshold: number;

  @Column({ name: "opened_at", type: "timestamptz", nullable: true })
  openedAt: Date | null;

  @Column({ name: "cooldown_until", type: "timestamptz", nullable: true })
  cooldownUntil: Date | null;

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

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
