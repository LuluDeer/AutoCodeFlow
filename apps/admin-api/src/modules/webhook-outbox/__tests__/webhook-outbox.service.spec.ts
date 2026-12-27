import {
  BadRequestException,
  HttpStatus,
  NotFoundException,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { FindOperator, getMetadataArgsStorage, Repository } from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AddWebhookOutboxAndDeliverySlo1790000000440 } from "../../../migrations/1790000000440-AddWebhookOutboxAndDeliverySlo";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  WEBHOOK_ENDPOINT_CIRCUIT_AUDIT_RESOURCE,
  WebhookEndpointCircuit,
} from "../entities/webhook-endpoint-circuit.entity";
import {
  WEBHOOK_OUTBOX_AUDIT_ACTIONS,
  WEBHOOK_OUTBOX_DELIVERY_AUDIT_RESOURCE,
  WebhookOutboxDelivery,
} from "../entities/webhook-outbox-delivery.entity";
import { WebhookOutboxController } from "../webhook-outbox.controller";
import {
  WebhookOutboxService,
  type WebhookOutboxUrlValidator,
} from "../webhook-outbox.service";
import {
  WEBHOOK_MAX_BULK_REPLAY_LIMIT,
  WEBHOOK_SLO_TARGET_PCT,
  computeDeliverySlo,
  computePayloadSha256,
  computeRetryBackoffMs,
  maskSigningSecret,
  signWebhookPayload,
  verifyWebhookSignature,
} from "../webhook-outbox.util";

const ADMIN_USER: AuthUser = {
  id: 42,
  username: "ops-admin",
  email: "ops-admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const PUBLIC_WEBHOOK_URL = "https://93.184.216.34/webhooks/autocodeflow";
const MISSING_DELIVERY_ID = "99999999-9999-4999-8999-999999999999";

function makeUuid(seq: number): string {
  return `bbbbbbbb-bbbb-4bbb-8bbb-${seq.toString(16).padStart(12, "0")}`;
}

function cloneDelivery(row: WebhookOutboxDelivery): WebhookOutboxDelivery {
  return {
    ...row,
    payloadJson: JSON.parse(JSON.stringify(row.payloadJson ?? {})),
    nextAttemptAt: row.nextAttemptAt ? new Date(row.nextAttemptAt) : null,
    deliveredAt: row.deliveredAt ? new Date(row.deliveredAt) : null,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function cloneCircuit(row: WebhookEndpointCircuit): WebhookEndpointCircuit {
  return {
    ...row,
    openedAt: row.openedAt ? new Date(row.openedAt) : null,
    cooldownUntil: row.cooldownUntil ? new Date(row.cooldownUntil) : null,
    updatedAt: new Date(row.updatedAt),
  };
}

function matchesWhere<T extends object>(
  row: T,
  where?: Record<string, unknown>,
): boolean {
  if (!where) return true;
  for (const [key, expected] of Object.entries(where)) {
    if (expected === undefined) continue;
    const actual = (row as Record<string, unknown>)[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "moreThanOrEqual") {
        const threshold = expected.value;
        if (actual instanceof Date && threshold instanceof Date) {
          if (actual.getTime() < threshold.getTime()) return false;
          continue;
        }
        if (Number(actual) < Number(threshold)) return false;
        continue;
      }
    }
    if (actual !== expected) return false;
  }
  return true;
}

interface TestHarness {
  service: WebhookOutboxService;
  deliveries: Map<string, WebhookOutboxDelivery>;
  circuits: Map<string, WebhookEndpointCircuit>;
  auditLogs: AuditLogPayload[];
}

function createHarness(options?: {
  urlValidator?: WebhookOutboxUrlValidator;
}): TestHarness {
  const deliveries = new Map<string, WebhookOutboxDelivery>();
  const circuits = new Map<string, WebhookEndpointCircuit>();
  const auditLogs: AuditLogPayload[] = [];
  let seq = 1;

  const sortDeliveries = (
    rows: WebhookOutboxDelivery[],
    order?: { createdAt?: "ASC" | "DESC" },
  ): WebhookOutboxDelivery[] => {
    const dir = order?.createdAt === "ASC" ? 1 : -1;
    return rows.sort((a, b) => {
      const diff = (a.createdAt.getTime() - b.createdAt.getTime()) * dir;
      if (diff !== 0) return diff;
      return a.id.localeCompare(b.id) * dir;
    });
  };

  const deliveryRepo = {
    create: jest.fn((partial: Partial<WebhookOutboxDelivery>) => {
      const now = new Date();
      return {
        id: partial.id ?? "",
        endpointKey: partial.endpointKey ?? "",
        targetUrl: partial.targetUrl ?? "",
        eventType: partial.eventType ?? "",
        payloadJson: partial.payloadJson ?? {},
        payloadSha256: partial.payloadSha256 ?? "",
        status: partial.status ?? "pending",
        attemptCount: partial.attemptCount ?? 0,
        maxAttempts: partial.maxAttempts ?? 5,
        nextAttemptAt: partial.nextAttemptAt ?? null,
        lastHttpStatus: partial.lastHttpStatus ?? null,
        lastLatencyMs: partial.lastLatencyMs ?? null,
        lastError: partial.lastError ?? null,
        hasSigningSecret: partial.hasSigningSecret ?? false,
        signingSecretPrefix: partial.signingSecretPrefix ?? null,
        createdBy: partial.createdBy ?? null,
        deliveredAt: partial.deliveredAt ?? null,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
      } as WebhookOutboxDelivery;
    }),
    save: jest.fn(async (entity: WebhookOutboxDelivery) => {
      const now = new Date();
      const id = entity.id || makeUuid(seq++);
      const existing = deliveries.get(id);
      const saved = cloneDelivery({
        ...entity,
        id,
        createdAt: existing?.createdAt ?? entity.createdAt ?? now,
        updatedAt: entity.updatedAt ?? now,
      });
      deliveries.set(id, saved);
      return cloneDelivery(saved);
    }),
    findOne: jest.fn(async (opts: { where?: Record<string, unknown> }) => {
      for (const row of deliveries.values()) {
        if (matchesWhere(row, opts?.where)) return cloneDelivery(row);
      }
      return null;
    }),
    find: jest.fn(
      async (opts?: {
        where?: Record<string, unknown>;
        order?: { createdAt?: "ASC" | "DESC" };
        take?: number;
      }) => {
        const filtered = sortDeliveries(
          [...deliveries.values()].filter((r) => matchesWhere(r, opts?.where)),
          opts?.order,
        );
        const sliced =
          typeof opts?.take === "number"
            ? filtered.slice(0, opts.take)
            : filtered;
        return sliced.map(cloneDelivery);
      },
    ),
    findAndCount: jest.fn(
      async (opts?: {
        where?: Record<string, unknown>;
        order?: { createdAt?: "ASC" | "DESC" };
        take?: number;
      }) => {
        const filtered = sortDeliveries(
          [...deliveries.values()].filter((r) => matchesWhere(r, opts?.where)),
          opts?.order,
        );
        const sliced =
          typeof opts?.take === "number"
            ? filtered.slice(0, opts.take)
            : filtered;
        return [sliced.map(cloneDelivery), filtered.length] as const;
      },
    ),
  } as unknown as Repository<WebhookOutboxDelivery>;

  const circuitRepo = {
    create: jest.fn((partial: Partial<WebhookEndpointCircuit>) => {
      const now = new Date();
      return {
        endpointKey: partial.endpointKey ?? "",
        targetUrl: partial.targetUrl ?? "",
        state: partial.state ?? "closed",
        consecutiveFailures: partial.consecutiveFailures ?? 0,
        failureThreshold: partial.failureThreshold ?? 5,
        openedAt: partial.openedAt ?? null,
        cooldownUntil: partial.cooldownUntil ?? null,
        lastError: partial.lastError ?? null,
        hasSigningSecret: partial.hasSigningSecret ?? false,
        signingSecretPrefix: partial.signingSecretPrefix ?? null,
        updatedAt: partial.updatedAt ?? now,
      } as WebhookEndpointCircuit;
    }),
    save: jest.fn(async (entity: WebhookEndpointCircuit) => {
      const now = new Date();
      const saved = cloneCircuit({
        ...entity,
        updatedAt: entity.updatedAt ?? now,
      });
      circuits.set(saved.endpointKey, saved);
      return cloneCircuit(saved);
    }),
    findOne: jest.fn(async (opts: { where?: Record<string, unknown> }) => {
      for (const row of circuits.values()) {
        if (matchesWhere(row, opts?.where)) return cloneCircuit(row);
      }
      return null;
    }),
    find: jest.fn(async () => {
      return [...circuits.values()]
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
        .map(cloneCircuit);
    }),
  } as unknown as Repository<WebhookEndpointCircuit>;

  const audit = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const service = new WebhookOutboxService(
    deliveryRepo,
    circuitRepo,
    null,
    audit,
    options?.urlValidator,
  );

  return { service, deliveries, circuits, auditLogs };
}

describe("AddWebhookOutboxAndDeliverySlo1790000000440 — Migration Symmetry & Zero @Index", () => {
  it("runs symmetric up() and down() DDL with integer created_by, both tables, and matching reverse-dropped indexes", async () => {
    const migration = new AddWebhookOutboxAndDeliverySlo1790000000440();
    const upQueries: string[] = [];
    const downQueries: string[] = [];

    await migration.up({
      query: jest.fn(async (sql: string) => {
        upQueries.push(sql);
      }),
    } as never);
    await migration.down({
      query: jest.fn(async (sql: string) => {
        downQueries.push(sql);
      }),
    } as never);

    expect(upQueries).toHaveLength(8);
    expect(downQueries).toHaveLength(8);
    for (const sql of [...upQueries, ...downQueries]) {
      expect(sql).not.toMatch(/CONCURRENTLY/i);
    }

    const deliveryTableSql = upQueries[0];
    expect(deliveryTableSql).toContain(
      'CREATE TABLE IF NOT EXISTS "webhook_outbox_deliveries"',
    );
    expect(deliveryTableSql).toContain('"created_by" integer NULL');
    expect(deliveryTableSql).not.toContain('"created_by" uuid');
    expect(deliveryTableSql).toContain('"payload_sha256" varchar(64) NOT NULL');
    expect(deliveryTableSql).toContain(
      "'pending', 'delivered', 'retrying', 'dead_letter', 'circuit_open'",
    );

    const circuitTableSql = upQueries[5];
    expect(circuitTableSql).toContain(
      'CREATE TABLE IF NOT EXISTS "webhook_endpoint_circuits"',
    );
    expect(circuitTableSql).toContain(
      '"endpoint_key" varchar(160) PRIMARY KEY',
    );
    expect(circuitTableSql).toContain("'closed', 'open', 'half_open'");

    const createdIndexes = upQueries
      .map((sql) => /CREATE INDEX IF NOT EXISTS "([^"]+)"/.exec(sql)?.[1])
      .filter((name): name is string => Boolean(name));
    expect(createdIndexes).toEqual([
      "idx_webhook_outbox_deliveries_status_next_attempt",
      "idx_webhook_outbox_deliveries_endpoint_created",
      "idx_webhook_outbox_deliveries_event_created",
      "idx_webhook_outbox_deliveries_created_at",
      "idx_webhook_endpoint_circuits_state_cooldown",
      "idx_webhook_endpoint_circuits_updated_at",
    ]);

    const droppedIndexes = downQueries
      .map((sql) => /DROP INDEX IF EXISTS "([^"]+)"/.exec(sql)?.[1])
      .filter((name): name is string => Boolean(name));
    expect(droppedIndexes).toEqual([...createdIndexes].reverse());

    const droppedTables = downQueries
      .map((sql) => /DROP TABLE IF EXISTS "([^"]+)"/.exec(sql)?.[1])
      .filter((name): name is string => Boolean(name));
    expect(droppedTables).toEqual([
      "webhook_endpoint_circuits",
      "webhook_outbox_deliveries",
    ]);
  });

  it("declares zero @Index and zero @Unique decorators on both TypeORM entities", () => {
    const storage = getMetadataArgsStorage();
    const deliveryIndices = storage.indices.filter(
      (idx) => idx.target === WebhookOutboxDelivery,
    );
    const circuitIndices = storage.indices.filter(
      (idx) => idx.target === WebhookEndpointCircuit,
    );
    const deliveryUniques = storage.uniques.filter(
      (u) => u.target === WebhookOutboxDelivery,
    );
    const circuitUniques = storage.uniques.filter(
      (u) => u.target === WebhookEndpointCircuit,
    );

    expect(deliveryIndices).toHaveLength(0);
    expect(circuitIndices).toHaveLength(0);
    expect(deliveryUniques).toHaveLength(0);
    expect(circuitUniques).toHaveLength(0);
  });
});

describe("webhook-outbox.util — HMAC Signing, Backoff Math & Delivery SLO", () => {
  it("produces deterministic sha256=<hex> HMAC signatures and verifies in constant time", () => {
    const secret = "whsec_live_super_secret_signing_key_999";
    const ts = 1_766_800_000;
    const deliveryId = "11111111-1111-4111-8111-111111111111";
    const body = JSON.stringify({ event: "deployment.completed", id: "dep-1" });

    const sig1 = signWebhookPayload(secret, ts, deliveryId, body);
    const sig2 = signWebhookPayload(secret, String(ts), deliveryId, body);
    expect(sig1).toBe(sig2);
    expect(sig1).toMatch(/^sha256=[0-9a-f]{64}$/);

    // Valid (including uppercase hex normalization)
    expect(verifyWebhookSignature(secret, ts, deliveryId, body, sig1)).toBe(
      true,
    );
    expect(
      verifyWebhookSignature(secret, ts, deliveryId, body, sig1.toUpperCase()),
    ).toBe(true);

    // Invalid secret, tampered body, tampered deliveryId, tampered timestamp
    expect(
      verifyWebhookSignature("wrong_secret", ts, deliveryId, body, sig1),
    ).toBe(false);
    expect(
      verifyWebhookSignature(secret, ts, deliveryId, `${body} `, sig1),
    ).toBe(false);
    expect(
      verifyWebhookSignature(
        secret,
        ts,
        "22222222-2222-4222-8222-222222222222",
        body,
        sig1,
      ),
    ).toBe(false);
    expect(verifyWebhookSignature(secret, ts + 1, deliveryId, body, sig1)).toBe(
      false,
    );

    // Malformed / wrong-length headers must return false cleanly (no throw)
    expect(
      verifyWebhookSignature(secret, ts, deliveryId, body, "sha256=short"),
    ).toBe(false);
    expect(
      verifyWebhookSignature(secret, ts, deliveryId, body, sig1.slice(7)),
    ).toBe(false);
    expect(verifyWebhookSignature("", ts, deliveryId, body, sig1)).toBe(false);

    // Replay skew guard
    expect(
      verifyWebhookSignature(secret, ts, deliveryId, body, sig1, {
        nowSec: ts + 120,
        maxSkewSec: 300,
      }),
    ).toBe(true);
    expect(
      verifyWebhookSignature(secret, ts, deliveryId, body, sig1, {
        nowSec: ts + 600,
        maxSkewSec: 300,
      }),
    ).toBe(false);
  });

  it("computes deterministic exponential retry backoff with bounded jitter", () => {
    const a1 = computeRetryBackoffMs(1, 5_000, 300_000, "delivery-a");
    const a1Again = computeRetryBackoffMs(1, 5_000, 300_000, "delivery-a");
    const a2 = computeRetryBackoffMs(2, 5_000, 300_000, "delivery-a");
    const a3 = computeRetryBackoffMs(3, 5_000, 300_000, "delivery-a");
    const a4 = computeRetryBackoffMs(4, 5_000, 300_000, "delivery-a");
    const a8 = computeRetryBackoffMs(8, 5_000, 300_000, "delivery-a");

    // Deterministic
    expect(a1).toBe(a1Again);

    // Exponential progression & bounds
    expect(a1).toBeGreaterThanOrEqual(5_000);
    expect(a1).toBeLessThanOrEqual(6_250);
    expect(a2).toBeGreaterThanOrEqual(10_000);
    expect(a2).toBeLessThanOrEqual(12_500);
    expect(a3).toBeGreaterThanOrEqual(20_000);
    expect(a3).toBeLessThanOrEqual(25_000);
    expect(a4).toBeGreaterThanOrEqual(40_000);
    expect(a4).toBeLessThanOrEqual(50_000);
    expect(a2).toBeGreaterThan(a1);
    expect(a3).toBeGreaterThan(a2);
    expect(a4).toBeGreaterThan(a3);

    // Capped at maxMs with bounded cap spread
    expect(a8).toBeGreaterThanOrEqual(240_000);
    expect(a8).toBeLessThanOrEqual(300_000);

    // Different seeds spread jitter across multiple deliveries
    const samples = new Set<number>();
    for (let i = 0; i < 16; i += 1) {
      samples.add(computeRetryBackoffMs(2, 5_000, 300_000, `seed-${i}`));
    }
    expect(samples.size).toBeGreaterThan(5);
  });

  it("computes Delivery SLO P50/P95 latencies, DLQ depth, and 99.0% breach threshold accurately", () => {
    const empty = computeDeliverySlo([], 24);
    expect(empty).toEqual({
      windowHours: 24,
      total: 0,
      delivered: 0,
      failedOrDlq: 0,
      pending: 0,
      retrying: 0,
      circuitOpen: 0,
      successRatePct: 100,
      p50LatencyMs: null,
      p95LatencyMs: null,
      dlqDepth: 0,
      sloTargetPct: WEBHOOK_SLO_TARGET_PCT,
      sloBreached: false,
    });

    // Pending-only rows should not falsely breach SLO before first attempt
    const pendingOnly = computeDeliverySlo([{ status: "pending" }], 24);
    expect(pendingOnly.successRatePct).toBe(100);
    expect(pendingOnly.sloBreached).toBe(false);

    // 99 delivered (latencies 10..990 step 10) + 1 dead_letter (latency 1500) => 99.0%, NOT breached
    const healthyRows = [
      ...Array.from({ length: 99 }, (_, i) => ({
        status: "delivered" as const,
        lastLatencyMs: (99 - i) * 10, // unsorted intentionally
      })),
      { status: "dead_letter" as const, lastLatencyMs: 1_500 },
    ];
    const healthySlo = computeDeliverySlo(healthyRows, 168);
    expect(healthySlo.windowHours).toBe(168);
    expect(healthySlo.total).toBe(100);
    expect(healthySlo.delivered).toBe(99);
    expect(healthySlo.failedOrDlq).toBe(1);
    expect(healthySlo.dlqDepth).toBe(1);
    expect(healthySlo.successRatePct).toBe(99);
    expect(healthySlo.sloTargetPct).toBe(99.0);
    expect(healthySlo.sloBreached).toBe(false);
    expect(healthySlo.p50LatencyMs).toBe(500);
    expect(healthySlo.p95LatencyMs).toBe(950);

    // 98 delivered + 1 dead_letter + 1 circuit_open => 98.0%, BREACHED
    const breachedRows = [
      ...Array.from({ length: 98 }, (_, i) => ({
        status: "delivered" as const,
        lastLatencyMs: (i + 1) * 5,
      })),
      { status: "dead_letter" as const, lastLatencyMs: 800 },
      { status: "circuit_open" as const, lastLatencyMs: null },
    ];
    const breachedSlo = computeDeliverySlo(breachedRows, 24);
    expect(breachedSlo.delivered).toBe(98);
    expect(breachedSlo.failedOrDlq).toBe(2);
    expect(breachedSlo.dlqDepth).toBe(1);
    expect(breachedSlo.circuitOpen).toBe(1);
    expect(breachedSlo.successRatePct).toBe(98);
    expect(breachedSlo.sloBreached).toBe(true);
    expect(breachedSlo.p50LatencyMs).toBe(250);
    expect(breachedSlo.p95LatencyMs).toBe(475);
  });

  it("masks signing secrets safely and computes order-independent canonical payloadSha256", () => {
    expect(maskSigningSecret(undefined)).toEqual({
      hasSigningSecret: false,
      signingSecretPrefix: null,
    });
    expect(maskSigningSecret("ab")).toEqual({
      hasSigningSecret: true,
      signingSecretPrefix: "***",
    });
    expect(maskSigningSecret("whsec_live_1234567890abcdef")).toEqual({
      hasSigningSecret: true,
      signingSecretPrefix: "whsec_li***",
    });

    const h1 = computePayloadSha256({ b: 2, a: { z: 9, m: 1 } });
    const h2 = computePayloadSha256({ a: { m: 1, z: 9 }, b: 2 });
    expect(h1.sha256).toBe(h2.sha256);
    expect(h1.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("WebhookOutboxService — SSRF Rejection, Secret Hygiene, Circuit Breaker & Replay", () => {
  it("rejects private, loopback, metadata, non-HTTP, and credential-embedded URLs via real assertSafeHttpUrl", async () => {
    const { service, deliveries } = createHarness();
    const blockedUrls = [
      "http://127.0.0.1:8080/hook",
      "http://localhost:3000/hook",
      "http://[::1]:8080/hook",
      "http://10.0.0.12/internal",
      "http://172.16.0.4/internal",
      "http://192.168.1.55/internal",
      "http://169.254.169.254/latest/meta-data/",
      "file:///etc/passwd",
      "ftp://93.184.216.34/hook",
      "https://admin:hunter2@93.184.216.34/hook",
    ];

    for (const targetUrl of blockedUrls) {
      await expect(
        service.enqueueDelivery(
          {
            endpointKey: "ssrf.test",
            targetUrl,
            eventType: "execution.failed",
            payload: { ok: true },
          },
          ADMIN_USER,
        ),
      ).rejects.toThrow();
    }

    expect(deliveries.size).toBe(0);
  });

  it("enqueues SSRF-safe URL, computes payloadSha256, scrubs secrets from GET views & audit logs, and records integer createdBy", async () => {
    const { service, auditLogs } = createHarness();
    const rawSecret = "whsec_live_NEVER_EXPOSE_THIS_RAW_SECRET_12345";
    const rawUrlToken = "super_secret_query_token_xyz";
    const now = new Date("2026-12-27T04:00:00.000Z");

    const enqueued = await service.enqueueDelivery(
      {
        endpointKey: "ops.pagerduty",
        targetUrl: `${PUBLIC_WEBHOOK_URL}?token=${rawUrlToken}&env=prod`,
        eventType: "deployment.completed",
        payload: {
          deploymentId: "dep-42",
          authorization: "Bearer top_secret_bearer_token",
          nested: { apiKey: "sk-live-secret-9999", region: "us-east-1" },
        },
        signingSecret: rawSecret,
      },
      ADMIN_USER,
      now,
    );

    expect(enqueued.delivery.status).toBe("pending");
    expect(enqueued.enqueuedAsCircuitOpen).toBe(false);
    expect(enqueued.circuitState).toBe("closed");
    expect(enqueued.delivery.createdBy).toBe(42);
    expect(enqueued.delivery.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(enqueued.delivery.hasSigningSecret).toBe(true);
    expect(enqueued.delivery.signingSecretPrefix).toBe("whsec_li***");
    expect(enqueued.delivery.targetUrl).toMatch(/token=(\*\*\*|\[REDACTED\])/);
    expect(enqueued.delivery.targetUrl).not.toContain(rawUrlToken);
    expect(enqueued.delivery.payloadPreview).toEqual({
      deploymentId: "dep-42",
      authorization: "[REDACTED]",
      nested: { apiKey: "[REDACTED]", region: "us-east-1" },
    });

    const list = await service.listDeliveries({
      endpointKey: "ops.pagerduty",
      limit: 20,
    });
    const slo = await service.getDeliverySlo({ windowHours: 24 }, now);

    // Zero raw secret / query token / bearer leaks across ALL responses & audits
    const serialized = JSON.stringify({ enqueued, list, slo, auditLogs });
    expect(serialized).not.toContain(rawSecret);
    expect(serialized).not.toContain(rawUrlToken);
    expect(serialized).not.toContain("top_secret_bearer_token");
    expect(serialized).not.toContain("sk-live-secret-9999");

    // Audit recorded with exact action
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]).toMatchObject({
      userId: 42,
      username: "ops-admin",
      action: WEBHOOK_OUTBOX_AUDIT_ACTIONS.ENQUEUE,
      resource: WEBHOOK_OUTBOX_DELIVERY_AUDIT_RESOURCE,
      resourceId: enqueued.delivery.id,
    });
  });

  it("handles circuit breaker trip -> circuit_open enqueue -> half_open after cooldown -> probe fail/success -> manual reset", async () => {
    const { service, auditLogs } = createHarness();
    const t0 = new Date("2026-12-27T04:00:00.000Z");

    const d1 = await service.enqueueDelivery(
      {
        endpointKey: "billing.sync",
        targetUrl: PUBLIC_WEBHOOK_URL,
        eventType: "invoice.paid",
        payload: { invoiceId: "inv-1" },
        maxAttempts: 5,
        failureThreshold: 2,
      },
      ADMIN_USER,
      t0,
    );

    // 1st failure -> retrying, circuit still closed (1/2)
    const r1 = await service.recordDeliveryAttemptOutcome(
      d1.delivery.id,
      {
        success: false,
        httpStatus: 503,
        latencyMs: 320,
        error: "503 Service Unavailable",
        cooldownMs: 60_000,
      },
      new Date(t0.getTime() + 1_000),
    );
    expect(r1.delivery.status).toBe("retrying");
    expect(r1.delivery.attemptCount).toBe(1);
    expect(r1.delivery.nextAttemptAt).not.toBeNull();
    expect(r1.circuit.state).toBe("closed");
    expect(r1.circuit.consecutiveFailures).toBe(1);

    // 2nd failure -> hits threshold (2/2), trips circuit OPEN and marks delivery circuit_open
    const tTrip = new Date(t0.getTime() + 10_000);
    const r2 = await service.recordDeliveryAttemptOutcome(
      d1.delivery.id,
      {
        success: false,
        httpStatus: 502,
        latencyMs: 410,
        error: "502 Bad Gateway",
        cooldownMs: 60_000,
      },
      tTrip,
    );
    expect(r2.circuit.state).toBe("open");
    expect(r2.circuit.effectiveState).toBe("open");
    expect(r2.circuit.consecutiveFailures).toBe(2);
    expect(r2.circuit.cooldownUntil).toBe(
      new Date(tTrip.getTime() + 60_000).toISOString(),
    );
    expect(r2.delivery.status).toBe("circuit_open");

    // Enqueue during active cooldown -> enqueued directly as circuit_open
    const tDuringCooldown = new Date(tTrip.getTime() + 20_000);
    const d2 = await service.enqueueDelivery(
      {
        endpointKey: "billing.sync",
        targetUrl: PUBLIC_WEBHOOK_URL,
        eventType: "invoice.paid",
        payload: { invoiceId: "inv-2" },
      },
      ADMIN_USER,
      tDuringCooldown,
    );
    expect(d2.enqueuedAsCircuitOpen).toBe(true);
    expect(d2.circuitState).toBe("open");
    expect(d2.delivery.status).toBe("circuit_open");

    // SLO view during cooldown reports 1 open breaker
    const sloOpen = await service.getDeliverySlo(
      { windowHours: 24 },
      tDuringCooldown,
    );
    expect(sloOpen.openBreakersCount).toBe(1);
    expect(sloOpen.halfOpenBreakersCount).toBe(0);
    expect(sloOpen.circuits[0].cooldownRemainingMs).toBe(40_000);

    // After cooldown expires -> effectiveState becomes half_open
    const tAfterCooldown = new Date(tTrip.getTime() + 65_000);
    const sloHalfOpen = await service.getDeliverySlo(
      { windowHours: 24 },
      tAfterCooldown,
    );
    expect(sloHalfOpen.openBreakersCount).toBe(0);
    expect(sloHalfOpen.halfOpenBreakersCount).toBe(1);
    expect(sloHalfOpen.circuits[0].effectiveState).toBe("half_open");

    // Enqueue after cooldown -> transitions persisted circuit to half_open and enqueues pending probe
    const d3 = await service.enqueueDelivery(
      {
        endpointKey: "billing.sync",
        targetUrl: PUBLIC_WEBHOOK_URL,
        eventType: "invoice.paid",
        payload: { invoiceId: "inv-3" },
      },
      ADMIN_USER,
      tAfterCooldown,
    );
    expect(d3.circuitState).toBe("half_open");
    expect(d3.enqueuedAsCircuitOpen).toBe(false);
    expect(d3.delivery.status).toBe("pending");

    // Probe failure while half_open immediately re-opens circuit
    const tProbeFail = new Date(tAfterCooldown.getTime() + 2_000);
    const rProbeFail = await service.recordDeliveryAttemptOutcome(
      d3.delivery.id,
      {
        success: false,
        httpStatus: 500,
        latencyMs: 500,
        error: "500 Internal Server Error",
        cooldownMs: 60_000,
      },
      tProbeFail,
    );
    expect(rProbeFail.circuit.state).toBe("open");
    expect(rProbeFail.circuit.openedAt).toBe(tProbeFail.toISOString());

    // Manual circuit reset closes breaker and audits webhook_outbox.circuit_reset
    const tReset = new Date(tProbeFail.getTime() + 5_000);
    const resetRes = await service.resetCircuit(
      "billing.sync",
      ADMIN_USER,
      tReset,
    );
    expect(resetRes.previousState).toBe("open");
    expect(resetRes.circuit.state).toBe("closed");
    expect(resetRes.circuit.consecutiveFailures).toBe(0);
    expect(resetRes.circuit.openedAt).toBeNull();
    expect(resetRes.circuit.cooldownUntil).toBeNull();
    expect(resetRes.circuit.lastError).toBeNull();

    const resetAudit = auditLogs.find(
      (a) => a.action === WEBHOOK_OUTBOX_AUDIT_ACTIONS.CIRCUIT_RESET,
    );
    expect(resetAudit).toMatchObject({
      action: "webhook_outbox.circuit_reset",
      resource: WEBHOOK_ENDPOINT_CIRCUIT_AUDIT_RESOURCE,
      resourceId: "billing.sync",
    });

    await expect(
      service.resetCircuit("nonexistent.endpoint", ADMIN_USER),
    ).rejects.toBeInstanceOf(NotFoundException);

    // Successful delivery closes/keeps circuit healthy
    const d4 = await service.enqueueDelivery(
      {
        endpointKey: "billing.sync",
        targetUrl: PUBLIC_WEBHOOK_URL,
        eventType: "invoice.paid",
        payload: { invoiceId: "inv-4" },
      },
      ADMIN_USER,
      tReset,
    );
    const rSuccess = await service.recordDeliveryAttemptOutcome(
      d4.delivery.id,
      { success: true, httpStatus: 200, latencyMs: 75 },
      new Date(tReset.getTime() + 1_000),
    );
    expect(rSuccess.delivery.status).toBe("delivered");
    expect(rSuccess.delivery.deliveredAt).not.toBeNull();
    expect(rSuccess.circuit.state).toBe("closed");
  });

  it("supports single replay for dead_letter/circuit_open, rejects non-replayable statuses, and caps bulk replay at 50", async () => {
    const { service, deliveries, auditLogs } = createHarness();
    const t0 = new Date("2026-12-27T05:00:00.000Z");

    // Create a delivered row (not replayable)
    const delivered = await service.enqueueDelivery(
      {
        endpointKey: "ep.alpha",
        targetUrl: PUBLIC_WEBHOOK_URL,
        eventType: "task.done",
        payload: { n: 0 },
      },
      ADMIN_USER,
      t0,
    );
    await service.recordDeliveryAttemptOutcome(
      delivered.delivery.id,
      { success: true, httpStatus: 200, latencyMs: 40 },
      t0,
    );

    await expect(
      service.replayDelivery(delivered.delivery.id, ADMIN_USER, t0),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.replayDelivery(MISSING_DELIVERY_ID, ADMIN_USER, t0),
    ).rejects.toBeInstanceOf(NotFoundException);

    // Deterministic 4xx transitions straight to dead_letter -> single replay re-arms it
    const dlqOne = await service.enqueueDelivery(
      {
        endpointKey: "ep.alpha",
        targetUrl: PUBLIC_WEBHOOK_URL,
        eventType: "task.failed",
        payload: { n: 1 },
      },
      ADMIN_USER,
      t0,
    );
    const failed400 = await service.recordDeliveryAttemptOutcome(
      dlqOne.delivery.id,
      { success: false, httpStatus: 400, latencyMs: 60, error: "Bad schema" },
      t0,
    );
    expect(failed400.delivery.status).toBe("dead_letter");

    const tReplay = new Date(t0.getTime() + 30_000);
    const replayed = await service.replayDelivery(
      dlqOne.delivery.id,
      ADMIN_USER,
      tReplay,
    );
    expect(replayed.previousStatus).toBe("dead_letter");
    expect(replayed.delivery.status).toBe("pending");
    expect(replayed.delivery.attemptCount).toBe(0);
    expect(replayed.delivery.nextAttemptAt).toBe(tReplay.toISOString());
    expect(replayed.delivery.lastError).toBeNull();
    expect(
      auditLogs.some((a) => a.action === WEBHOOK_OUTBOX_AUDIT_ACTIONS.REPLAY),
    ).toBe(true);

    // Seed 55 dead_letter rows on ep.bulk (event_a) + 3 on ep.other (event_b)
    for (let i = 0; i < 55; i += 1) {
      const id = makeUuid(1000 + i);
      const created = new Date(t0.getTime() + i * 1_000);
      deliveries.set(id, {
        id,
        endpointKey: "ep.bulk",
        targetUrl: PUBLIC_WEBHOOK_URL,
        eventType: "event_a",
        payloadJson: { seq: i },
        payloadSha256: "a".repeat(64),
        status: "dead_letter",
        attemptCount: 5,
        maxAttempts: 5,
        nextAttemptAt: null,
        lastHttpStatus: 500,
        lastLatencyMs: 200,
        lastError: "500 Error",
        hasSigningSecret: false,
        signingSecretPrefix: null,
        createdBy: 42,
        deliveredAt: null,
        createdAt: created,
        updatedAt: created,
      });
    }
    for (let i = 0; i < 3; i += 1) {
      const id = makeUuid(2000 + i);
      const created = new Date(t0.getTime() + i * 1_000);
      deliveries.set(id, {
        id,
        endpointKey: "ep.other",
        targetUrl: PUBLIC_WEBHOOK_URL,
        eventType: "event_b",
        payloadJson: { seq: i },
        payloadSha256: "b".repeat(64),
        status: "dead_letter",
        attemptCount: 5,
        maxAttempts: 5,
        nextAttemptAt: null,
        lastHttpStatus: 500,
        lastLatencyMs: 200,
        lastError: "500 Error",
        hasSigningSecret: false,
        signingSecretPrefix: null,
        createdBy: 42,
        deliveredAt: null,
        createdAt: created,
        updatedAt: created,
      });
    }

    const tBulk = new Date(t0.getTime() + 120_000);
    const bulkRes = await service.bulkReplayDeliveries(
      { endpointKey: "ep.bulk", eventType: "event_a" },
      ADMIN_USER,
      tBulk,
    );
    expect(bulkRes.maxBatchLimit).toBe(WEBHOOK_MAX_BULK_REPLAY_LIMIT);
    expect(bulkRes.replayedCount).toBe(50);
    expect(bulkRes.replayedIds).toHaveLength(50);

    // 5 dead_letter rows remain on ep.bulk, and all 3 on ep.other untouched
    const remainingBulkDlq = await service.listDeliveries({
      endpointKey: "ep.bulk",
      status: "dead_letter",
      limit: 50,
    });
    expect(remainingBulkDlq.total).toBe(5);
    const untouchedOtherDlq = await service.listDeliveries({
      endpointKey: "ep.other",
      status: "dead_letter",
      limit: 50,
    });
    expect(untouchedOtherDlq.total).toBe(3);

    const bulkAudit = auditLogs.find(
      (a) => a.action === WEBHOOK_OUTBOX_AUDIT_ACTIONS.BULK_REPLAY,
    );
    expect(bulkAudit).toMatchObject({
      action: "webhook_outbox.bulk_replay",
      resource: WEBHOOK_OUTBOX_DELIVERY_AUDIT_RESOURCE,
      resourceId: "ep.bulk",
    });
  });
});

describe("WebhookOutboxController — Route Ordering, HTTP Codes & AuthZ Metadata", () => {
  it("declares @Controller('webhook-outbox'), @UseGuards(JwtAuthGuard), strict @Roles, zero @WriteGuard, HTTP 200 on action endpoints, and static routes strictly before parameterized routes", () => {
    const basePath = Reflect.getMetadata(
      PATH_METADATA,
      WebhookOutboxController,
    );
    expect(basePath).toBe("webhook-outbox");

    const classGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      WebhookOutboxController,
    ) as unknown[];
    expect(classGuards).toContain(JwtAuthGuard);

    const proto = WebhookOutboxController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) =>
        name !== "constructor" &&
        typeof proto[name as keyof WebhookOutboxController] === "function",
    );

    const routes: Array<{
      name: string;
      path: string;
      roles: UserRole[];
      httpCode?: number;
    }> = [];

    for (const name of methodNames) {
      const handler = proto[name as keyof WebhookOutboxController] as object;
      const routePath = Reflect.getMetadata(PATH_METADATA, handler) as
        string | undefined;
      const routeMethod = Reflect.getMetadata(METHOD_METADATA, handler);
      if (routePath === undefined || routeMethod === undefined) continue;

      const roles = Reflect.getMetadata(ROLES_KEY, handler) as
        UserRole[] | undefined;
      const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);
      const httpCode = Reflect.getMetadata(HTTP_CODE_METADATA, handler) as
        number | undefined;

      expect(Array.isArray(roles) && roles.length > 0).toBe(true);
      expect(writeGuard).toBeUndefined();
      routes.push({ name, path: routePath, roles: roles!, httpCode });
    }

    expect(routes).toHaveLength(6);

    // Every static route MUST precede parameterized (:id / :endpointKey) routes
    const firstParamIdx = routes.findIndex((r) => r.path.includes(":"));
    expect(firstParamIdx).toBe(4);
    const staticAfterParam = routes
      .slice(firstParamIdx)
      .filter((r) => !r.path.includes(":"));
    expect(staticAfterParam).toHaveLength(0);

    // Explicit check: deliveries/bulk-replay MUST precede deliveries/:id/replay
    const bulkIdx = routes.findIndex(
      (r) => r.path === "deliveries/bulk-replay",
    );
    const singleReplayIdx = routes.findIndex(
      (r) => r.path === "deliveries/:id/replay",
    );
    expect(bulkIdx).toBeGreaterThanOrEqual(0);
    expect(singleReplayIdx).toBeGreaterThan(bulkIdx);

    const roleMap = new Map(routes.map((r) => [r.name, r.roles]));
    expect(roleMap.get("getSlo")).toEqual([UserRole.ADMIN, UserRole.USER]);
    expect(roleMap.get("listDeliveries")).toEqual([UserRole.ADMIN]);
    expect(roleMap.get("enqueueDelivery")).toEqual([UserRole.ADMIN]);
    expect(roleMap.get("bulkReplayDeliveries")).toEqual([UserRole.ADMIN]);
    expect(roleMap.get("replayDelivery")).toEqual([UserRole.ADMIN]);
    expect(roleMap.get("resetCircuit")).toEqual([UserRole.ADMIN]);

    // Explicit HTTP 200 on replay / bulk-replay / circuit reset
    const codeMap = new Map(routes.map((r) => [r.name, r.httpCode]));
    expect(codeMap.get("bulkReplayDeliveries")).toBe(HttpStatus.OK);
    expect(codeMap.get("replayDelivery")).toBe(HttpStatus.OK);
    expect(codeMap.get("resetCircuit")).toBe(HttpStatus.OK);
  });
});
