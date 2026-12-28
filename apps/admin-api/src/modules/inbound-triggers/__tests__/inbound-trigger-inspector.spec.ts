import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { randomUUID } from "crypto";
import { EventEmitter } from "events";
import type { Request, Response } from "express";
import type { DataSource, QueryRunner, Repository } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { SKIP_TIMEOUT_KEY } from "../../../common/decorators/skip-timeout.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { ExtendInboundTriggerDeliveryReplay1790000000413 } from "../../../migrations/1790000000413-ExtendInboundTriggerDeliveryReplay";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  InboundTriggerLiveStreamQueryDto,
  ReplayInboundTriggerDeliveryDto,
} from "../dto/inbound-trigger-inspector.dto";
import type { InboundTriggerDelivery } from "../entities/inbound-trigger-delivery.entity";
import type { InboundTrigger } from "../entities/inbound-trigger.entity";
import { InboundTriggerInspectorController } from "../inbound-trigger-inspector.controller";
import {
  InboundTriggerLiveService,
  REDACTED_VALUE,
  redactHeaders,
  redactPayload,
} from "../inbound-trigger-live.service";
import {
  INBOUND_TRIGGER_SECRET_PREFIX,
  type InboundTriggerDispatchContext,
  type InboundTriggerDispatchPort,
} from "../inbound-trigger.types";

interface StoredDeliveryRow {
  id: string;
  trigger_id: string;
  delivery_id: string | null;
  dedup_key: string | null;
  status: string;
  payload_summary: Record<string, unknown>;
  raw_payload_redacted: unknown | null;
  headers_redacted: Record<string, string> | null;
  signature_verified: boolean | null;
  replayed_from_delivery_id: string | null;
  session_id: string | null;
  error_message: string | null;
  received_at: Date;
}

function makeTrigger(overrides: Partial<InboundTrigger> = {}): InboundTrigger {
  const now = new Date();
  return {
    id: overrides.id ?? randomUUID(),
    projectId: null,
    name: "GitHub PR Watcher",
    sourceType: "github",
    secretEncrypted: `${INBOUND_TRIGGER_SECRET_PREFIX}${"a1b2c3d4".repeat(8)}`,
    matchRules: [{ path: "action", op: "eq", value: "opened" }],
    dedupKeyPath: "pull_request.number",
    coalesceWindowSec: 60,
    targetKind: "employee",
    targetId: randomUUID(),
    sessionStrategy: "isolated",
    promptTemplate:
      "Review PR #{{payload.pull_request.number}} in {{payload.repository.full_name}}",
    enabled: true,
    createdBy: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeInMemoryHarness(
  initialTriggers: InboundTrigger[] = [],
  initialDeliveries: StoredDeliveryRow[] = [],
) {
  const triggers = new Map<string, InboundTrigger>(
    initialTriggers.map((t) => [t.id, t]),
  );
  const deliveries: StoredDeliveryRow[] = [...initialDeliveries];
  const auditLogs: AuditLogPayload[] = [];
  const sqlCalls: Array<{ sql: string; params: unknown[] }> = [];

  const triggerRepo = {
    findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
      const row = triggers.get(where.id);
      return row ? { ...row } : null;
    }),
  } as unknown as Repository<InboundTrigger>;

  const deliveryRepo = {
    findOne: jest.fn(
      async ({ where }: { where: { id: string; triggerId: string } }) => {
        const hit = deliveries.find(
          (d) => d.id === where.id && d.trigger_id === where.triggerId,
        );
        if (!hit) return null;
        return {
          id: hit.id,
          triggerId: hit.trigger_id,
          deliveryId: hit.delivery_id,
          dedupKey: hit.dedup_key,
          status: hit.status,
          payloadSummary: hit.payload_summary,
          sessionId: hit.session_id,
          errorMessage: hit.error_message,
          receivedAt: hit.received_at,
        };
      },
    ),
    createQueryBuilder: jest.fn(() => {
      let filterTriggerId: string | undefined;
      let filterDedupKey: string | undefined;
      let filterCutoff: Date | undefined;
      let filterStatuses: string[] | undefined;
      let requireSession = false;

      const qb = {
        where: jest.fn((_sql: string, params?: Record<string, unknown>) => {
          if (typeof params?.triggerId === "string") {
            filterTriggerId = params.triggerId;
          }
          return qb;
        }),
        andWhere: jest.fn((sql: string, params?: Record<string, unknown>) => {
          if (sql.includes("sessionId IS NOT NULL")) requireSession = true;
          if (typeof params?.dedupKey === "string") {
            filterDedupKey = params.dedupKey;
          }
          if (params?.cutoff instanceof Date) {
            filterCutoff = params.cutoff;
          }
          if (Array.isArray(params?.statuses)) {
            filterStatuses = params.statuses as string[];
          }
          return qb;
        }),
        orderBy: jest.fn(() => qb),
        limit: jest.fn(() => qb),
        getOne: jest.fn(async () => {
          const matched = deliveries
            .filter((row) => {
              if (filterTriggerId && row.trigger_id !== filterTriggerId) {
                return false;
              }
              if (filterDedupKey && row.dedup_key !== filterDedupKey) {
                return false;
              }
              if (requireSession && !row.session_id) return false;
              if (filterCutoff && row.received_at < filterCutoff) return false;
              if (filterStatuses && !filterStatuses.includes(row.status)) {
                return false;
              }
              return true;
            })
            .sort((a, b) => b.received_at.getTime() - a.received_at.getTime());

          const first = matched[0];
          if (!first) return null;
          return {
            id: first.id,
            triggerId: first.trigger_id,
            deliveryId: first.delivery_id,
            dedupKey: first.dedup_key,
            status: first.status,
            payloadSummary: first.payload_summary,
            sessionId: first.session_id,
            errorMessage: first.error_message,
            receivedAt: first.received_at,
          };
        }),
      };
      return qb;
    }),
  } as unknown as Repository<InboundTriggerDelivery>;

  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      sqlCalls.push({ sql, params });
      const normalized = sql.trim().toUpperCase();
      if (normalized.startsWith("SELECT")) {
        const [deliveryId, triggerId] = params as [string, string];
        const hit = deliveries.find(
          (d) => d.id === deliveryId && d.trigger_id === triggerId,
        );
        return hit ? [{ ...hit }] : [];
      }
      if (normalized.startsWith("INSERT")) {
        const [
          triggerId,
          deliveryId,
          dedupKey,
          status,
          payloadSummaryJson,
          rawPayloadJson,
          headersJson,
          signatureVerified,
          replayedFromDeliveryId,
          sessionId,
          errorMessage,
        ] = params as [
          string,
          string | null,
          string | null,
          string,
          string,
          string | null,
          string | null,
          boolean | null,
          string | null,
          string | null,
          string | null,
        ];
        const row: StoredDeliveryRow = {
          id: randomUUID(),
          trigger_id: triggerId,
          delivery_id: deliveryId,
          dedup_key: dedupKey,
          status,
          payload_summary: JSON.parse(payloadSummaryJson) as Record<
            string,
            unknown
          >,
          raw_payload_redacted: rawPayloadJson
            ? JSON.parse(rawPayloadJson)
            : null,
          headers_redacted: headersJson
            ? (JSON.parse(headersJson) as Record<string, string>)
            : null,
          signature_verified: signatureVerified,
          replayed_from_delivery_id: replayedFromDeliveryId,
          session_id: sessionId,
          error_message: errorMessage,
          received_at: new Date(),
        };
        deliveries.push(row);
        return [{ ...row }];
      }
      if (normalized.startsWith("UPDATE")) {
        const [id, status, sessionId, errorMessage] = params as [
          string,
          string,
          string | null,
          string | null,
        ];
        const hit = deliveries.find((d) => d.id === id);
        if (hit) {
          hit.status = status;
          hit.session_id = sessionId;
          hit.error_message = errorMessage;
        }
        return [];
      }
      return [];
    }),
  } as unknown as DataSource;

  const auditService = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const service = new InboundTriggerLiveService(
    triggerRepo,
    deliveryRepo,
    dataSource,
    auditService,
  );

  return {
    service,
    deliveries,
    auditLogs,
    sqlCalls,
    auditService,
  };
}

function makeMockSseContext() {
  const reqEmitter = new EventEmitter();
  const resEmitter = new EventEmitter();
  const headers = new Map<string, string>();
  const chunks: string[] = [];
  let flushCount = 0;
  let ended = false;

  const req = Object.assign(reqEmitter, {
    destroyed: false,
    ip: "127.0.0.1",
  }) as unknown as Request;

  const res = Object.assign(resEmitter, {
    get writableEnded() {
      return ended;
    },
    get destroyed() {
      return ended;
    },
    setHeader: jest.fn((name: string, value: string) => {
      headers.set(name.toLowerCase(), value);
    }),
    flushHeaders: jest.fn(),
    write: jest.fn((chunk: string) => {
      chunks.push(chunk);
      return true;
    }),
    flush: jest.fn(() => {
      flushCount += 1;
    }),
    end: jest.fn(() => {
      ended = true;
    }),
  }) as unknown as Response;

  return {
    req,
    res,
    headers,
    chunks,
    getFlushCount: () => flushCount,
    disconnect: () => {
      reqEmitter.emit("close");
    },
  };
}

describe("ExtendInboundTriggerDeliveryReplay1790000000413 migration", () => {
  it("up() 与 down() 幂等增删 4 个扩展列且不破坏旧约束", async () => {
    const migration = new ExtendInboundTriggerDeliveryReplay1790000000413();
    expect(migration.name).toBe(
      "ExtendInboundTriggerDeliveryReplay1790000000413",
    );

    const upSqls: string[] = [];
    const downSqls: string[] = [];
    const upRunner = {
      query: jest.fn(async (sql: string) => {
        upSqls.push(sql);
      }),
    } as unknown as QueryRunner;
    const downRunner = {
      query: jest.fn(async (sql: string) => {
        downSqls.push(sql);
      }),
    } as unknown as QueryRunner;

    await migration.up(upRunner);
    await migration.down(downRunner);

    const upCombined = upSqls.join("\n");
    expect(upCombined).toContain(
      'ADD COLUMN IF NOT EXISTS "raw_payload_redacted" jsonb NULL',
    );
    expect(upCombined).toContain(
      'ADD COLUMN IF NOT EXISTS "headers_redacted" jsonb NULL',
    );
    expect(upCombined).toContain(
      'ADD COLUMN IF NOT EXISTS "signature_verified" boolean NULL',
    );
    expect(upCombined).toContain(
      'ADD COLUMN IF NOT EXISTS "replayed_from_delivery_id" uuid NULL',
    );
    expect(upCombined).not.toContain("CONCURRENTLY");

    const downCombined = downSqls.join("\n");
    expect(downCombined).toContain(
      'DROP COLUMN IF EXISTS "replayed_from_delivery_id"',
    );
    expect(downCombined).toContain(
      'DROP COLUMN IF EXISTS "signature_verified"',
    );
    expect(downCombined).toContain('DROP COLUMN IF EXISTS "headers_redacted"');
    expect(downCombined).toContain(
      'DROP COLUMN IF EXISTS "raw_payload_redacted"',
    );
    expect(downCombined).not.toContain("DROP TABLE");
    expect(downCombined).not.toContain("DROP CONSTRAINT");
  });
});

describe("InboundTriggerLiveService & InboundTriggerInspectorController", () => {
  const servicesToDestroy: InboundTriggerLiveService[] = [];

  afterEach(() => {
    while (servicesToDestroy.length > 0) {
      servicesToDestroy.pop()?.onModuleDestroy();
    }
  });

  describe("脱敏工具（redactHeaders / redactPayload）", () => {
    it("严格掩码签名/授权/Cookie 等敏感头与内联密钥，保留安全元数据头", () => {
      const result = redactHeaders({
        Authorization: "Bearer super-secret-jwt-token-value",
        "X-Hub-Signature-256":
          "sha256=abcdef0123456789abcdef0123456789abcdef01",
        "X-Gitlab-Token": "acfit_deadbeef1234567890",
        Cookie: "sid=secret_cookie",
        "X-GitHub-Event": "pull_request",
        "X-Custom-Note": "uses acfit_1234567890abcdef inline",
      });

      expect(result).toEqual({
        authorization: REDACTED_VALUE,
        "x-hub-signature-256": REDACTED_VALUE,
        "x-gitlab-token": REDACTED_VALUE,
        cookie: REDACTED_VALUE,
        "x-github-event": "pull_request",
        "x-custom-note": `uses ${REDACTED_VALUE} inline`,
      });
    });

    it("深度脱敏嵌套敏感字段、内联凭据与原型链保留键，安全处理循环引用", () => {
      const payload: Record<string, unknown> = {
        action: "opened",
        webhookSecret: "acfit_abcdef1234567890",
        nested: {
          apiKey: "sk-1234567890abcdef123456",
          note: "Authorization: Bearer my_secret_token_999",
          ok: 42,
        },
      };
      payload.self = payload;

      const redacted = redactPayload(payload) as Record<string, unknown>;
      expect(redacted.action).toBe("opened");
      expect(redacted.webhookSecret).toBe(REDACTED_VALUE);
      expect(redacted.self).toBe("[CIRCULAR]");
      const nested = redacted.nested as Record<string, unknown>;
      expect(nested.apiKey).toBe(REDACTED_VALUE);
      expect(nested.note).toBe(`Authorization: Bearer ${REDACTED_VALUE}`);
      expect(nested.ok).toBe(42);
      expect(JSON.stringify(redacted)).not.toContain("acfit_");
      expect(JSON.stringify(redacted)).not.toContain("my_secret_token_999");
    });
  });

  describe("有界观察者总线、过滤与心跳保活", () => {
    it("强制 maxListeners 上限，超限抛 503 且退订后释放名额", () => {
      const { service } = makeInMemoryHarness();
      servicesToDestroy.push(service);
      service.configureLiveStream({ maxListeners: 2 });

      const sub1 = service.subscribe({}, jest.fn());
      const sub2 = service.subscribe({}, jest.fn());
      expect(service.getActiveSubscriberCount()).toBe(2);

      expect(() => service.subscribe({}, jest.fn())).toThrow(
        ServiceUnavailableException,
      );

      sub1.unsubscribe();
      sub1.unsubscribe(); // 幂等退订
      expect(service.getActiveSubscriberCount()).toBe(1);

      const sub3 = service.subscribe({}, jest.fn());
      expect(service.getActiveSubscriberCount()).toBe(2);
      sub2.unsubscribe();
      sub3.unsubscribe();
      expect(service.getActiveSubscriberCount()).toBe(0);
    });

    it("按 triggerId/sourceType/status 过滤脱敏事件并隔离单个异常订阅者", () => {
      const { service } = makeInMemoryHarness();
      servicesToDestroy.push(service);

      const triggerA = randomUUID();
      const triggerB = randomUUID();
      const receivedA: unknown[] = [];

      const brokenSub = service.subscribe({}, () => {
        throw new Error("subscriber boom");
      });
      const subA = service.subscribe(
        { triggerId: triggerA, sourceType: "github", status: "dispatched" },
        (evt) => receivedA.push(evt),
      );

      service.publishDeliveryEvent({
        deliveryRecordId: randomUUID(),
        triggerId: triggerB,
        sourceType: "github",
        status: "dispatched",
        rawPayload: { secret: "should-not-leak" },
      });

      const published = service.publishDeliveryEvent({
        deliveryRecordId: randomUUID(),
        triggerId: triggerA,
        triggerName: "PR Bot",
        sourceType: "github",
        status: "dispatched",
        rawPayload: { action: "opened", apiToken: "ghp_1234567890abcdef1234" },
        headers: {
          "x-hub-signature-256":
            "sha256=1111222233334444555566667777888899990000",
          "x-github-event": "pull_request",
        },
      });

      expect(receivedA).toHaveLength(1);
      expect(published.rawPayloadRedacted).toEqual({
        action: "opened",
        apiToken: REDACTED_VALUE,
      });
      expect(published.headersRedacted).toEqual({
        "x-hub-signature-256": REDACTED_VALUE,
        "x-github-event": "pull_request",
      });
      expect(subA.getBacklog(10)).toHaveLength(1);

      brokenSub.unsubscribe();
      subA.unsubscribe();
    });

    it("空闲心跳周期触发并在 stop() 后彻底停止", async () => {
      const { service } = makeInMemoryHarness();
      servicesToDestroy.push(service);
      service.configureLiveStream({ heartbeatIntervalMs: 50 });

      const beats: Array<{ ts: string; activeSubscribers: number }> = [];
      const hb = service.startHeartbeat((payload) => beats.push(payload), 50);

      // CI 高负载下 50ms 定时器的实际触发会漂移，轮询等待至少 2 拍（上限 1s），
      // 而不是固定睡 130ms 后断言——保住「周期触发 + stop 后停止」的契约。
      const deadline = Date.now() + 1000;
      while (beats.length < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      hb.stop();
      const countAfterStop = beats.length;
      expect(countAfterStop).toBeGreaterThanOrEqual(2);

      await new Promise((r) => setTimeout(r, 90));
      expect(beats.length).toBe(countAfterStop);
    });
  });

  describe("replayDelivery(triggerId, deliveryId, actor)", () => {
    it("优先从 raw_payload_redacted 重放、写入关联新投递行、派发、发布实时事件并写审计日志", async () => {
      const trigger = makeTrigger();
      const sourceDeliveryId = randomUUID();
      const initialRow: StoredDeliveryRow = {
        id: sourceDeliveryId,
        trigger_id: trigger.id,
        delivery_id: "gh-delivery-001",
        dedup_key: "42",
        status: "failed",
        payload_summary: { sourceType: "github", eventType: "pull_request" },
        raw_payload_redacted: {
          action: "opened",
          pull_request: { number: 42, title: "Fix auth" },
          repository: { full_name: "acme/core" },
          token: "ghp_1234567890abcdef1234",
        },
        headers_redacted: {
          "x-github-event": "pull_request",
          "x-hub-signature-256":
            "sha256=abcdef1234567890abcdef1234567890abcdef12",
        },
        signature_verified: true,
        replayed_from_delivery_id: null,
        session_id: null,
        error_message: "transient timeout",
        received_at: new Date(Date.now() - 60_000),
      };

      const { service, deliveries, auditLogs } = makeInMemoryHarness(
        [trigger],
        [initialRow],
      );
      servicesToDestroy.push(service);

      const dispatchedContexts: InboundTriggerDispatchContext[] = [];
      const dispatchedSessionId = randomUUID();
      const mockPort: InboundTriggerDispatchPort = {
        dispatch: jest.fn(async (ctx) => {
          dispatchedContexts.push(ctx);
          return { sessionId: dispatchedSessionId, steered: false };
        }),
      };
      service.setDispatchPort(mockPort);

      const liveEvents: unknown[] = [];
      const sub = service.subscribe({ triggerId: trigger.id }, (evt) =>
        liveEvents.push(evt),
      );

      const res = await service.replayDelivery(
        trigger.id,
        sourceDeliveryId,
        { id: 9, username: "ops_admin", ip: "10.0.0.8" },
        { reason: "retry after upstream recovered" },
      );

      expect(res.replayedFromDeliveryId).toBe(sourceDeliveryId);
      expect(res.deliveryRecordId).not.toBe(sourceDeliveryId);
      expect(res.deliveryId).toMatch(/^replay:/);
      expect(res.deliveryId).not.toBe("gh-delivery-001");
      expect(res.payloadSource).toBe("raw_payload_redacted");
      expect(res.status).toBe("dispatched");
      expect(res.signatureVerified).toBeNull();
      expect(res.sessionId).toBe(dispatchedSessionId);
      expect(res.renderedPrompt).toBe("Review PR #42 in acme/core");
      expect(res.headersRedacted).toEqual({
        "x-github-event": "pull_request",
        "x-hub-signature-256": REDACTED_VALUE,
      });
      expect(JSON.stringify(res.rawPayloadRedacted)).not.toContain("ghp_");

      // 数据库中已追加关联新投递行
      expect(deliveries).toHaveLength(2);
      const inserted = deliveries[1];
      expect(inserted.id).toBe(res.deliveryRecordId);
      expect(inserted.replayed_from_delivery_id).toBe(sourceDeliveryId);
      expect(inserted.status).toBe("dispatched");
      expect(inserted.session_id).toBe(dispatchedSessionId);

      // 派发上下文携带了渲染后的提示词与管理员 ID
      expect(dispatchedContexts).toHaveLength(1);
      expect(dispatchedContexts[0].createdBy).toBe(9);
      expect(dispatchedContexts[0].deliveryRecordId).toBe(res.deliveryRecordId);

      // 实时流收到脱敏 replay 事件
      expect(liveEvents).toHaveLength(1);

      // 审计留痕
      expect(auditLogs).toHaveLength(1);
      expect(auditLogs[0]).toMatchObject({
        userId: 9,
        username: "ops_admin",
        action: "inbound_trigger.delivery.replay",
        resource: "inbound_trigger",
        resourceId: trigger.id,
        ip: "10.0.0.8",
        result: "success",
      });
      expect(auditLogs[0].detail).toMatchObject({
        sourceDeliveryId,
        replayedDeliveryId: res.deliveryRecordId,
        payloadSource: "raw_payload_redacted",
        status: "dispatched",
        reason: "retry after upstream recovered",
      });

      sub.unsubscribe();
    });

    it("当 raw_payload_redacted 为 null 时回退使用 payload_summary 重放", async () => {
      const trigger = makeTrigger({
        matchRules: [{ path: "repository", op: "eq", value: "acme/core" }],
        dedupKeyPath: "repository",
        promptTemplate: "Fallback replay for {{payload.repository}}",
      });
      const sourceId = randomUUID();
      const initialRow: StoredDeliveryRow = {
        id: sourceId,
        trigger_id: trigger.id,
        delivery_id: "legacy-delivery-1",
        dedup_key: "acme/core",
        status: "accepted",
        payload_summary: {
          sourceType: "github",
          eventType: "push",
          repository: "acme/core",
        },
        raw_payload_redacted: null,
        headers_redacted: null,
        signature_verified: true,
        replayed_from_delivery_id: null,
        session_id: null,
        error_message: null,
        received_at: new Date(),
      };

      const { service, deliveries, auditLogs } = makeInMemoryHarness(
        [trigger],
        [initialRow],
      );
      servicesToDestroy.push(service);

      const res = await service.replayDelivery(trigger.id, sourceId, {
        id: 1,
        username: "admin",
      });

      expect(res.payloadSource).toBe("payload_summary");
      expect(res.status).toBe("accepted");
      expect(res.renderedPrompt).toBe("Fallback replay for acme/core");
      expect(res.replayedFromDeliveryId).toBe(sourceId);
      expect(deliveries).toHaveLength(2);
      expect(deliveries[1].replayed_from_delivery_id).toBe(sourceId);
      expect(auditLogs).toHaveLength(1);
    });

    it("派发失败时标记 failed、截断脱敏错误信息并记录 failure 审计", async () => {
      const trigger = makeTrigger({ matchRules: [] });
      const sourceId = randomUUID();
      const { service, auditLogs } = makeInMemoryHarness(
        [trigger],
        [
          {
            id: sourceId,
            trigger_id: trigger.id,
            delivery_id: "del-err",
            dedup_key: null,
            status: "failed",
            payload_summary: { sourceType: "github" },
            raw_payload_redacted: { action: "opened" },
            headers_redacted: null,
            signature_verified: true,
            replayed_from_delivery_id: null,
            session_id: null,
            error_message: null,
            received_at: new Date(),
          },
        ],
      );
      servicesToDestroy.push(service);
      service.setDispatchPort({
        dispatch: jest.fn(async () => {
          throw new Error("downstream rejected Bearer secret_token_xyz123");
        }),
      });

      const res = await service.replayDelivery(trigger.id, sourceId, {
        id: 3,
        username: "admin",
      });

      expect(res.status).toBe("failed");
      expect(res.errorMessage).toContain(`Bearer ${REDACTED_VALUE}`);
      expect(res.errorMessage).not.toContain("secret_token_xyz123");
      expect(auditLogs[0].result).toBe("failure");
    });

    it("拒绝已停用触发器、跨触发器投递 ID 与无载荷源投递", async () => {
      const disabledTrigger = makeTrigger({ enabled: false });
      const enabledTrigger = makeTrigger({ enabled: true });
      const otherTriggerId = randomUUID();
      const emptyDeliveryId = randomUUID();
      const foreignDeliveryId = randomUUID();

      const { service } = makeInMemoryHarness(
        [disabledTrigger, enabledTrigger],
        [
          {
            id: emptyDeliveryId,
            trigger_id: enabledTrigger.id,
            delivery_id: null,
            dedup_key: null,
            status: "failed",
            payload_summary: {},
            raw_payload_redacted: null,
            headers_redacted: null,
            signature_verified: null,
            replayed_from_delivery_id: null,
            session_id: null,
            error_message: null,
            received_at: new Date(),
          },
          {
            id: foreignDeliveryId,
            trigger_id: otherTriggerId,
            delivery_id: null,
            dedup_key: null,
            status: "dispatched",
            payload_summary: { sourceType: "github" },
            raw_payload_redacted: { ok: true },
            headers_redacted: null,
            signature_verified: true,
            replayed_from_delivery_id: null,
            session_id: null,
            error_message: null,
            received_at: new Date(),
          },
        ],
      );
      servicesToDestroy.push(service);

      const actor = { id: 1, username: "admin" };
      await expect(
        service.replayDelivery(randomUUID(), emptyDeliveryId, actor),
      ).rejects.toThrow(NotFoundException);

      await expect(
        service.replayDelivery(disabledTrigger.id, emptyDeliveryId, actor),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.replayDelivery(enabledTrigger.id, foreignDeliveryId, actor),
      ).rejects.toThrow(NotFoundException);

      await expect(
        service.replayDelivery(enabledTrigger.id, emptyDeliveryId, actor),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("InboundTriggerInspectorController 安全元数据与 SSE 流端到端行为", () => {
    it("控制器满足 JwtAuthGuard + Roles(ADMIN) 且不混用 @WriteGuard / @Public，SSE 豁免超时", () => {
      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        InboundTriggerInspectorController,
      ) as unknown[];
      expect(guards).toContain(JwtAuthGuard);

      const roles = Reflect.getMetadata(
        ROLES_KEY,
        InboundTriggerInspectorController,
      ) as UserRole[];
      expect(roles).toEqual([UserRole.ADMIN]);

      expect(
        Reflect.getMetadata(IS_PUBLIC_KEY, InboundTriggerInspectorController),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, InboundTriggerInspectorController),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(
          WRITE_GUARD_KEY,
          InboundTriggerInspectorController.prototype.replayDelivery,
        ),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(
          SKIP_TIMEOUT_KEY,
          InboundTriggerInspectorController.prototype.liveStream,
        ),
      ).toBe(true);
    });

    it("liveStream 写出 SSE 响应头、connected/delivery/heartbeat 帧并在断连后释放订阅槽位", async () => {
      const { service } = makeInMemoryHarness();
      servicesToDestroy.push(service);
      service.configureLiveStream({ heartbeatIntervalMs: 50 });

      const controller = new InboundTriggerInspectorController(service);
      const sse = makeMockSseContext();
      const targetTriggerId = randomUUID();

      const streamPromise = controller.liveStream(
        { triggerId: targetTriggerId },
        sse.req,
        sse.res,
      );

      expect(sse.headers.get("content-type")).toBe(
        "text/event-stream; charset=utf-8",
      );
      expect(sse.headers.get("x-accel-buffering")).toBe("no");
      expect(service.getActiveSubscriberCount()).toBe(1);

      service.publishDeliveryEvent({
        deliveryRecordId: randomUUID(),
        triggerId: targetTriggerId,
        sourceType: "alertmanager",
        status: "dispatched",
        rawPayload: { status: "firing", secret: "acfit_secret1234567890" },
      });

      await new Promise((r) => setTimeout(r, 80));
      sse.disconnect();
      await streamPromise;

      const output = sse.chunks.join("");
      expect(output).toContain("event: connected\n");
      expect(output).toContain("event: delivery\n");
      expect(output).toContain("event: heartbeat\n");
      expect(output).not.toContain("acfit_secret1234567890");
      expect(sse.getFlushCount()).toBeGreaterThan(0);
      expect(service.getActiveSubscriberCount()).toBe(0);
    });

    it("订阅满额时 liveStream 在写 SSE 头之前直接抛出 503", async () => {
      const { service } = makeInMemoryHarness();
      servicesToDestroy.push(service);
      service.configureLiveStream({ maxListeners: 1 });

      const sub = service.subscribe({}, jest.fn());
      const controller = new InboundTriggerInspectorController(service);
      const sse = makeMockSseContext();

      await expect(controller.liveStream({}, sse.req, sse.res)).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(sse.headers.size).toBe(0);
      expect(sse.chunks).toHaveLength(0);

      sub.unsubscribe();
    });

    it("DTO 校验兼容 SSE ticket 查询参数与合法重放体", async () => {
      const validQuery = plainToInstance(InboundTriggerLiveStreamQueryDto, {
        triggerId: randomUUID(),
        sourceType: "github",
        status: "failed",
        replayRecent: "10",
        ticket: "eyJhbGciOiJIUzI1NiJ9.test.sig",
      });
      expect(
        await validate(validQuery, {
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      ).toHaveLength(0);

      const validReplayBody = plainToInstance(ReplayInboundTriggerDeliveryDto, {
        reason: "manual retry",
        bypassMatchRules: false,
        bypassCoalesce: true,
      });
      expect(
        await validate(validReplayBody, {
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      ).toHaveLength(0);
    });
  });
});
