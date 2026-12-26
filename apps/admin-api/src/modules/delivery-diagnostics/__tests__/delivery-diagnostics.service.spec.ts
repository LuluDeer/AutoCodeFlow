import "reflect-metadata";
import type { ModuleRef } from "@nestjs/core";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../audit/audit.service";
import { OutboundEventDispatcher } from "../../event-subscriptions/outbound-event-dispatcher.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  DELIVERY_DIAGNOSTICS_REPLAY_AUDIT_ACTION,
  MAX_REPLAY_BATCH_SIZE,
} from "../delivery-diagnostics.constants";
import { DeliveryDiagnosticsController } from "../delivery-diagnostics.controller";
import {
  classifyDeliveryError,
  classifyEndpointHealth,
  extractHttpStatusCode,
  sanitizeEndpointUrl,
  sanitizePayloadPreview,
} from "../delivery-diagnostics.sanitize";
import {
  DeliveryDiagnosticsService,
  type ReplayDispatcherLike,
} from "../delivery-diagnostics.service";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "ops-admin",
  email: "ops@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const NOW = new Date("2026-12-26T12:00:00.000Z");

describe("delivery-diagnostics sanitization & classification", () => {
  it("scrubs webhook credentials from URLs while preserving host and path prefix", () => {
    expect(
      sanitizeEndpointUrl(
        "https://hooks.slack.com/services/T123456/B789012/SuperSecretSlackToken999",
      ),
    ).toBe("https://hooks.slack.com/services/T123456/B789012/***");

    expect(
      sanitizeEndpointUrl(
        "https://oapi.dingtalk.com/robot/send?access_token=abc123secret&sign=xyz999",
      ),
    ).toBe("https://oapi.dingtalk.com/robot/send?access_token=***&sign=***");

    expect(
      sanitizeEndpointUrl(
        "https://open.feishu.cn/open-apis/bot/v2/hook/9f8e7d6c-5b4a-3210-fedc-ba9876543210",
      ),
    ).toBe("https://open.feishu.cn/open-apis/bot/v2/hook/***");

    expect(
      sanitizeEndpointUrl("https://admin:hunter2@hooks.example.com/events"),
    ).toBe("https://[redacted]@hooks.example.com/events");
  });

  it("deeply scrubs secrets, tokens, and nonces from payload previews", () => {
    const preview = sanitizePayloadPreview({
      event: "execution.failed",
      deliveryId: "evt-123",
      secret: "whsec_live_1234567890",
      access_token: "tok_secret_value",
      actionNonce: "nonce-should-not-leak",
      nested: {
        authorization:
          "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig1234567890",
        message:
          "Failed calling https://oapi.dingtalk.com/robot/send?access_token=leak123 with Bearer sk-test-secret-1234567890abcdef",
        tokenCount: 42,
      },
    });

    expect(preview).not.toBeNull();
    expect(preview?.secret).toBe("[REDACTED]");
    expect(preview?.access_token).toBe("[REDACTED]");
    expect(preview?.actionNonce).toBe("[REDACTED]");
    const nested = preview?.nested as Record<string, unknown>;
    expect(nested.authorization).toBe("[REDACTED]");
    expect(nested.tokenCount).toBe(42);
    expect(String(nested.message)).not.toContain("leak123");
    expect(String(nested.message)).not.toContain("sk-test-secret");
  });

  it("extracts HTTP status codes and classifies root-cause error categories", () => {
    expect(extractHttpStatusCode("Request failed with status code 429")).toBe(
      429,
    );
    expect(extractHttpStatusCode("HTTP 502 Bad Gateway")).toBe(502);
    expect(classifyDeliveryError(429, "Too Many Requests")).toBe("rate_limit");
    expect(
      classifyDeliveryError(null, "CERT_HAS_EXPIRED: certificate has expired"),
    ).toBe("tls_error");
    expect(classifyDeliveryError(null, "timeout of 10000ms exceeded")).toBe(
      "timeout",
    );
    expect(classifyDeliveryError(401, "Unauthorized")).toBe("auth_error");
    expect(classifyDeliveryError(null, "delivery blocked by SSRF guard")).toBe(
      "ssrf_blocked",
    );
  });

  it("classifies endpoint health scorecards into healthy / degraded / failing", () => {
    expect(
      classifyEndpointHealth({
        deliveredInWindow: 100,
        failedInWindow: 0,
        deadLetterCount: 0,
        consecutiveFailures: 0,
        successRate: 100,
        lastErrorCategory: null,
      }).status,
    ).toBe("healthy");

    const degraded = classifyEndpointHealth({
      deliveredInWindow: 92,
      failedInWindow: 2,
      deadLetterCount: 1,
      consecutiveFailures: 1,
      successRate: 97.87,
      lastErrorCategory: "timeout",
    });
    expect(degraded.status).toBe("degraded");
    expect(degraded.recommendedAction).toBe("degraded");

    const failing = classifyEndpointHealth({
      deliveredInWindow: 1,
      failedInWindow: 5,
      deadLetterCount: 5,
      consecutiveFailures: 4,
      successRate: 16.67,
      lastErrorCategory: "tls_error",
    });
    expect(failing.status).toBe("failing");
    expect(failing.recommendedAction).toBe("failing");
    expect(failing.recommendation).toContain("TLS");
  });
});

describe("DeliveryDiagnosticsService", () => {
  function createMockHarness(
    queryImpl: (sql: string, params?: unknown[]) => Promise<unknown[]>,
    dispatcher: ReplayDispatcherLike | null = null,
  ) {
    const query = jest.fn(queryImpl);
    const dataSource = { query } as unknown as DataSource;
    const moduleRef = {
      get: jest.fn((token: unknown) =>
        token === OutboundEventDispatcher ? dispatcher : null,
      ),
    } as unknown as ModuleRef;
    const auditLog = jest.fn().mockResolvedValue(undefined);
    const auditService = { log: auditLog } as unknown as AuditService;
    const service = new DeliveryDiagnosticsService(
      dataSource,
      moduleRef,
      auditService,
    );
    return { service, query, auditLog };
  }

  it("aggregates summary metrics across all sources and handles per-source degradation gracefully", async () => {
    const { service } = createMockHarness(async (sql) => {
      if (
        sql.includes('FROM "event_outbox"') &&
        sql.includes("dispatchedInWindow")
      ) {
        return [
          {
            dispatchedInWindow: 40,
            deadLetteredInWindow: 2,
            pendingTotal: 3,
            retryingTotal: 1,
            latencySamples: 40,
            latencyP50: 120.5,
            latencyP95: 480.2,
          },
        ];
      }
      if (sql.includes('FROM "event_outbox_dead_letters"')) {
        return [
          {
            total: 2,
            inWindow: 2,
            oldestAt: "2026-12-26T08:00:00.000Z",
          },
        ];
      }
      if (
        sql.includes('FROM "event_subscription_dead_letters"') &&
        !sql.includes("INNER JOIN")
      ) {
        return [
          {
            total: 5,
            inWindow: 3,
            oldestAt: "2026-12-26T06:00:00.000Z",
          },
        ];
      }
      if (sql.includes('INNER JOIN "event_subscription_dead_letters"')) {
        return [
          {
            subscriptionId: "sub-1",
            url: "https://hooks.slack.com/services/T1/B2/SecretToken999",
            consecutiveFailures: 4,
            lastFailureAt: "2026-12-26T11:50:00.000Z",
            lastFailureError: "Request failed with status code 429",
            failureCount: 3,
            latestDlError: "Request failed with status code 429",
            latestDlAt: "2026-12-26T11:50:00.000Z",
          },
        ];
      }
      if (sql.includes('FROM "a2a_callback_deliveries"')) {
        // Simulate missing or errored optional table to verify fail-safe degraded flag
        throw new Error('relation "a2a_callback_deliveries" does not exist');
      }
      if (
        sql.includes('FROM "approval_im_cards"') &&
        sql.includes("succeededInWindow")
      ) {
        return [{ succeededInWindow: 10, failedInWindow: 1 }];
      }
      if (
        sql.includes('FROM "approval_im_cards"') &&
        sql.includes("GROUP BY")
      ) {
        return [
          {
            channel: "feishu",
            failureCount: 1,
            lastError: "IM card delivery failed",
            lastFailureAt: "2026-12-26T11:30:00.000Z",
          },
        ];
      }
      if (sql.includes('FROM "audit_logs"')) {
        return [
          {
            id: 101,
            resource: "notification_fanout",
            resourceId: null,
            detail: {
              title: "Task failed",
              level: "error",
              channels: ["dingtalk"],
              results: { dingtalk: "failed" },
              failures: ["dingtalk: timeout of 10000ms exceeded"],
            },
            createdAt: "2026-12-26T11:45:00.000Z",
          },
        ];
      }
      return [];
    });

    const summary = await service.getSummary(24, NOW);

    expect(summary.degraded).toBe(true);
    expect(summary.degradedSources).toEqual(["a2a_callback"]);
    expect(summary.totals.succeeded).toBe(50); // 40 outbox + 10 approval_im
    expect(summary.totals.failed).toBe(5); // max(3,2) + 1 notification + 1 im
    expect(summary.totals.successRate).toBe(90.91);
    expect(summary.totals.inFlightPending).toBe(3);
    expect(summary.totals.inFlightRetrying).toBe(1);
    expect(summary.latencyMs.basis).toBe("outbox_only");
    expect(summary.latencyMs.p50).toBe(120.5);
    expect(summary.latencyMs.p95).toBe(480.2);
    expect(summary.deadLetterBacklog.total).toBe(7); // 5 sub + 2 outbox
    expect(summary.deadLetterBacklog.oldestDeadLetterAt).toBe(
      "2026-12-26T06:00:00.000Z",
    );
    expect(summary.topFailingEndpoints[0]).toMatchObject({
      source: "event_subscription",
      channel: "slack",
      endpoint: "https://hooks.slack.com/services/T1/B2/***",
      failureCount: 3,
      lastStatusCode: 429,
    });
  });

  it("lists, filters, paginates failures with scrubbed payload previews", async () => {
    const { service } = createMockHarness(async (sql) => {
      if (sql.includes('FROM "event_subscription_dead_letters"')) {
        return [
          {
            id: "11111111-1111-4111-8111-111111111111",
            subscriptionId: "sub-1",
            eventType: "execution.failed",
            payload: {
              event: "execution.failed",
              apiKey: "acf_secret_token_value",
              data: { taskId: "task-1" },
            },
            error: "Request failed with status code 429",
            attempts: 5,
            createdAt: "2026-12-26T11:55:00.000Z",
            url: "https://hooks.slack.com/services/T1/B2/SecretABC",
            subExists: true,
          },
        ];
      }
      if (sql.includes('FROM "a2a_callback_deliveries"')) {
        return [
          {
            id: "22222222-2222-4222-8222-222222222222",
            callbackId: "cb-1",
            taskId: "task-2",
            event: "failed",
            payloadJson: { taskId: "task-2", token: "should-be-redacted" },
            status: "dead",
            attemptCount: 4,
            lastStatusCode: 503,
            lastError: "HTTP 503 Service Unavailable",
            lastDurationMs: 850,
            failedAt: "2026-12-26T11:50:00.000Z",
            callbackUrl: "https://partner.example.com/a2a?token=supersecret",
          },
        ];
      }
      return [];
    });

    const allRes = await service.listFailures(
      { windowHours: 24, page: 1, pageSize: 10 },
      NOW,
    );
    expect(allRes.total).toBe(2);
    expect(allRes.items[0].id).toBe("11111111-1111-4111-8111-111111111111");
    expect(allRes.items[0].replayable).toBe(true);
    expect(allRes.items[0].endpoint).toBe(
      "https://hooks.slack.com/services/T1/B2/***",
    );
    expect(allRes.items[0].payloadPreview?.apiKey).toBe("[REDACTED]");
    expect(allRes.items[1].endpoint).toBe(
      "https://partner.example.com/a2a?token=[REDACTED]",
    );
    expect(allRes.items[1].payloadPreview?.token).toBe("[REDACTED]");

    const filtered = await service.listFailures(
      { windowHours: 24, statusCode: 429 },
      NOW,
    );
    expect(filtered.total).toBe(1);
    expect(filtered.items[0].statusCode).toBe(429);
    expect(filtered.items[0].errorCategory).toBe("rate_limit");
  });

  it("builds per-destination endpoint health scorecards sorted failing-first", async () => {
    const { service } = createMockHarness(async (sql) => {
      if (sql.includes('FROM "event_subscriptions"')) {
        return [
          {
            id: "sub-healthy",
            url: "https://ok.example.com/webhook",
            enabled: true,
            eventTypes: ["execution.completed"],
            consecutiveFailures: 0,
            lastFailureAt: null,
            lastFailureError: null,
            deadLetterCount: 0,
            failedInWindow: 0,
            lastDeadLetterAt: null,
            latestDlError: null,
          },
          {
            id: "sub-failing",
            url: "https://broken.example.com/webhook?secret=raw123",
            enabled: true,
            eventTypes: ["execution.failed"],
            consecutiveFailures: 5,
            lastFailureAt: "2026-12-26T11:58:00.000Z",
            lastFailureError: "CERT_HAS_EXPIRED: certificate has expired",
            deadLetterCount: 6,
            failedInWindow: 5,
            lastDeadLetterAt: "2026-12-26T11:58:00.000Z",
            latestDlError: "CERT_HAS_EXPIRED: certificate has expired",
          },
        ];
      }
      if (sql.includes('FROM "event_outbox"') && sql.includes("GROUP BY")) {
        return [
          { eventType: "execution.completed", deliveredInWindow: 25 },
          { eventType: "execution.failed", deliveredInWindow: 1 },
        ];
      }
      return [];
    });

    const res = await service.listEndpoints(
      { source: "event_subscription", windowHours: 24 },
      NOW,
    );

    expect(res.summary).toEqual({
      total: 2,
      healthy: 1,
      degraded: 0,
      failing: 1,
    });
    expect(res.items[0]).toMatchObject({
      targetId: "sub-failing",
      endpoint: "https://broken.example.com/webhook?secret=[REDACTED]",
      status: "failing",
      recommendedAction: "failing",
      consecutiveFailures: 5,
      lastErrorCategory: "tls_error",
    });
    expect(res.items[1]).toMatchObject({
      targetId: "sub-healthy",
      status: "healthy",
      recommendedAction: "healthy",
      successRate: 100,
    });
  });

  it("supports dryRun replay preview without touching secret column or calling dispatcher", async () => {
    const replayDeadLetter = jest.fn();
    const { service, query, auditLog } = createMockHarness(
      async (sql) => {
        // Ensure dryRun NEVER selects the signing secret column
        expect(sql).not.toContain('s."secret"');
        return [
          {
            id: "11111111-1111-4111-8111-111111111111",
            subscriptionId: "sub-1",
            eventType: "execution.failed",
            payload: { event: "execution.failed", secret: "must-scrub" },
            error: "HTTP 503",
            attempts: 4,
            createdAt: "2026-12-26T11:00:00.000Z",
            subId: "sub-1",
            subUserId: 1,
            subEventTypes: ["execution.failed"],
            subFilter: null,
            subUrl: "https://hooks.example.com/hook?token=abc123",
            subEnabled: false,
            subConsecutiveFailures: 4,
            subLastFailureAt: "2026-12-26T11:00:00.000Z",
            subLastFailureError: "HTTP 503",
            subCreatedAt: "2026-12-20T00:00:00.000Z",
            subUpdatedAt: "2026-12-26T11:00:00.000Z",
          },
        ];
      },
      { replayDeadLetter },
    );

    const res = await service.replayDeliveries(
      {
        deliveryIds: [
          "11111111-1111-4111-8111-111111111111",
          "99999999-9999-4999-8999-999999999999",
        ],
        dryRun: true,
        reason: "pre-flight check",
      },
      ADMIN_USER,
    );

    expect(query).toHaveBeenCalledTimes(1);
    expect(replayDeadLetter).not.toHaveBeenCalled();
    expect(res.dryRun).toBe(true);
    expect(res.requested).toBe(2);
    expect(res.attempted).toBe(0);
    expect(res.notFound).toBe(1);
    expect(res.results[0]).toMatchObject({
      deliveryId: "11111111-1111-4111-8111-111111111111",
      status: "would_replay",
      endpoint: "https://hooks.example.com/hook?token=[REDACTED]",
      warnings: ["subscription_disabled"],
    });
    expect(res.results[0].payloadPreview?.secret).toBe("[REDACTED]");
    expect(res.results[1].status).toBe("not_found");
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: DELIVERY_DIAGNOSTICS_REPLAY_AUDIT_ACTION,
        userId: ADMIN_USER.id,
        detail: expect.objectContaining({
          dryRun: true,
          requested: 2,
          notFound: 1,
        }),
      }),
    );
  });

  it("delegates live batch replay to OutboundEventDispatcher, enforces 50-item cap, and writes audit log", async () => {
    const replayDeadLetter = jest
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({
        ok: false,
        error: "HTTP 502 Bad Gateway at https://api.example.com?token=leak999",
      });

    const { service, auditLog } = createMockHarness(
      async () => [
        {
          id: "11111111-1111-4111-8111-111111111111",
          subscriptionId: "sub-1",
          eventType: "execution.failed",
          payload: { event: "execution.failed", data: { id: 1 } },
          error: "HTTP 502",
          attempts: 3,
          createdAt: "2026-12-26T11:00:00.000Z",
          subId: "sub-1",
          subUserId: 1,
          subEventTypes: ["execution.failed"],
          subFilter: null,
          subUrl: "https://api.example.com/events?key=mysecret",
          subSecret: "hmac-signing-secret-plaintext",
          subEnabled: true,
          subConsecutiveFailures: 3,
          subLastFailureAt: "2026-12-26T11:00:00.000Z",
          subLastFailureError: "HTTP 502",
          subCreatedAt: "2026-12-20T00:00:00.000Z",
          subUpdatedAt: "2026-12-26T11:00:00.000Z",
        },
        {
          id: "22222222-2222-4222-8222-222222222222",
          subscriptionId: "sub-1",
          eventType: "execution.failed",
          payload: { event: "execution.failed", data: { id: 2 } },
          error: "HTTP 502",
          attempts: 3,
          createdAt: "2026-12-26T11:05:00.000Z",
          subId: "sub-1",
          subUserId: 1,
          subEventTypes: ["execution.failed"],
          subFilter: null,
          subUrl: "https://api.example.com/events?key=mysecret",
          subSecret: "hmac-signing-secret-plaintext",
          subEnabled: true,
          subConsecutiveFailures: 3,
          subLastFailureAt: "2026-12-26T11:05:00.000Z",
          subLastFailureError: "HTTP 502",
          subCreatedAt: "2026-12-20T00:00:00.000Z",
          subUpdatedAt: "2026-12-26T11:05:00.000Z",
        },
      ],
      { replayDeadLetter },
    );

    const res = await service.replayDeliveries(
      {
        deliveryIds: [
          "11111111-1111-4111-8111-111111111111",
          "22222222-2222-4222-8222-222222222222",
          "11111111-1111-4111-8111-111111111111", // duplicate deduplicated
        ],
        dryRun: false,
        reason: "upstream recovered",
      },
      ADMIN_USER,
    );

    expect(replayDeadLetter).toHaveBeenCalledTimes(2);
    expect(res.requested).toBe(2);
    expect(res.attempted).toBe(2);
    expect(res.succeeded).toBe(1);
    expect(res.failed).toBe(1);
    expect(res.results[0].status).toBe("replayed");
    expect(res.results[1].status).toBe("failed");
    expect(res.results[1].error).not.toContain("leak999");
    expect(JSON.stringify(res)).not.toContain("hmac-signing-secret-plaintext");
    expect(auditLog).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(auditLog.mock.calls[0])).not.toContain(
      "hmac-signing-secret-plaintext",
    );

    // Enforce 50-item batch cap at service layer
    const oversized = Array.from(
      { length: MAX_REPLAY_BATCH_SIZE + 1 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    await expect(
      service.replayDeliveries({ deliveryIds: oversized }, ADMIN_USER),
    ).rejects.toThrow();
  });
});

describe("DeliveryDiagnosticsController auth metadata hygiene", () => {
  it("gates the controller with @Roles(UserRole.ADMIN) and never coexists with @WriteGuard", () => {
    const classRoles = Reflect.getMetadata(
      ROLES_KEY,
      DeliveryDiagnosticsController,
    ) as UserRole[] | undefined;
    expect(classRoles).toEqual([UserRole.ADMIN]);

    const proto = DeliveryDiagnosticsController.prototype;
    for (const method of [
      "getSummary",
      "listFailures",
      "listEndpoints",
      "replay",
    ] as const) {
      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, proto[method]),
      ).toBeUndefined();
    }
  });
});
