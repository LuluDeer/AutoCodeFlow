import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Outbound webhook reliability outbox, circuit breaker & delivery SLO tables (migration 440).
 *
 * Adds:
 *  - `webhook_outbox_deliveries`: durable outbound webhook outbox rows with payload
 *    SHA-256 integrity hash, retry attempt accounting, latency/HTTP status tracking,
 *    dead-letter & circuit-open status, and masked signing-secret metadata (never raw secret);
 *  - `webhook_endpoint_circuits`: per-endpoint circuit breaker state (`closed|open|half_open`),
 *    consecutive failure counter, cooldown window, and masked signing-secret metadata.
 *
 * Schema invariants:
 *  - `created_by` is `integer` (strictly aligned with `users.id`, NEVER `uuid`);
 *  - All indexes are declared exclusively in this migration DDL (entities MUST NOT
 *    declare `@Index` or `@Unique`);
 *  - `up()` and `down()` are strictly symmetric and idempotent (`IF [NOT] EXISTS`,
 *    no `CONCURRENTLY`).
 */
export class AddWebhookOutboxAndDeliverySlo1790000000440 implements MigrationInterface {
  name = "AddWebhookOutboxAndDeliverySlo1790000000440";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "webhook_outbox_deliveries" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "endpoint_key" varchar(160) NOT NULL,
        "target_url" varchar(512) NOT NULL,
        "event_type" varchar(120) NOT NULL,
        "payload_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "payload_sha256" varchar(64) NOT NULL,
        "status" varchar(24) NOT NULL DEFAULT 'pending',
        "attempt_count" integer NOT NULL DEFAULT 0,
        "max_attempts" integer NOT NULL DEFAULT 5,
        "next_attempt_at" timestamptz NULL,
        "last_http_status" integer NULL,
        "last_latency_ms" integer NULL,
        "last_error" text NULL,
        "has_signing_secret" boolean NOT NULL DEFAULT false,
        "signing_secret_prefix" varchar(24) NULL,
        "created_by" integer NULL,
        "delivered_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_webhook_outbox_endpoint_key_nonempty"
          CHECK (char_length(btrim("endpoint_key")) >= 1),
        CONSTRAINT "chk_webhook_outbox_target_url_nonempty"
          CHECK (char_length(btrim("target_url")) >= 1),
        CONSTRAINT "chk_webhook_outbox_event_type_nonempty"
          CHECK (char_length(btrim("event_type")) >= 1),
        CONSTRAINT "chk_webhook_outbox_payload_obj"
          CHECK (jsonb_typeof("payload_json") = 'object'),
        CONSTRAINT "chk_webhook_outbox_payload_sha256_len"
          CHECK (char_length("payload_sha256") = 64),
        CONSTRAINT "chk_webhook_outbox_status"
          CHECK ("status" IN ('pending', 'delivered', 'retrying', 'dead_letter', 'circuit_open')),
        CONSTRAINT "chk_webhook_outbox_attempt_count_nonneg"
          CHECK ("attempt_count" >= 0),
        CONSTRAINT "chk_webhook_outbox_max_attempts_range"
          CHECK ("max_attempts" >= 1 AND "max_attempts" <= 50),
        CONSTRAINT "chk_webhook_outbox_last_latency_nonneg"
          CHECK ("last_latency_ms" IS NULL OR "last_latency_ms" >= 0),
        CONSTRAINT "chk_webhook_outbox_created_by_pos"
          CHECK ("created_by" IS NULL OR "created_by" > 0)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_webhook_outbox_deliveries_status_next_attempt"
        ON "webhook_outbox_deliveries" ("status", "next_attempt_at" ASC)
        WHERE "status" IN ('pending', 'retrying', 'circuit_open')
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_webhook_outbox_deliveries_endpoint_created"
        ON "webhook_outbox_deliveries" ("endpoint_key", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_webhook_outbox_deliveries_event_created"
        ON "webhook_outbox_deliveries" ("event_type", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_webhook_outbox_deliveries_created_at"
        ON "webhook_outbox_deliveries" ("created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "webhook_endpoint_circuits" (
        "endpoint_key" varchar(160) PRIMARY KEY,
        "target_url" varchar(512) NOT NULL,
        "state" varchar(24) NOT NULL DEFAULT 'closed',
        "consecutive_failures" integer NOT NULL DEFAULT 0,
        "failure_threshold" integer NOT NULL DEFAULT 5,
        "opened_at" timestamptz NULL,
        "cooldown_until" timestamptz NULL,
        "last_error" text NULL,
        "has_signing_secret" boolean NOT NULL DEFAULT false,
        "signing_secret_prefix" varchar(24) NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "chk_webhook_endpoint_circuits_key_nonempty"
          CHECK (char_length(btrim("endpoint_key")) >= 1),
        CONSTRAINT "chk_webhook_endpoint_circuits_url_nonempty"
          CHECK (char_length(btrim("target_url")) >= 1),
        CONSTRAINT "chk_webhook_endpoint_circuits_state"
          CHECK ("state" IN ('closed', 'open', 'half_open')),
        CONSTRAINT "chk_webhook_endpoint_circuits_failures_nonneg"
          CHECK ("consecutive_failures" >= 0),
        CONSTRAINT "chk_webhook_endpoint_circuits_threshold_range"
          CHECK ("failure_threshold" >= 1 AND "failure_threshold" <= 100)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_webhook_endpoint_circuits_state_cooldown"
        ON "webhook_endpoint_circuits" ("state", "cooldown_until" ASC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_webhook_endpoint_circuits_updated_at"
        ON "webhook_endpoint_circuits" ("updated_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_webhook_endpoint_circuits_updated_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_webhook_endpoint_circuits_state_cooldown"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "webhook_endpoint_circuits"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_webhook_outbox_deliveries_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_webhook_outbox_deliveries_event_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_webhook_outbox_deliveries_endpoint_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_webhook_outbox_deliveries_status_next_attempt"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "webhook_outbox_deliveries"`);
  }
}
