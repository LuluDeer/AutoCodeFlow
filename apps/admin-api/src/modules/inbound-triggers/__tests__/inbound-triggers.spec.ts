import {
  BadRequestException,
  PayloadTooLargeException,
  UnauthorizedException,
} from "@nestjs/common";
import { HTTP_CODE_METADATA, METHOD_METADATA } from "@nestjs/common/constants";
import { createHmac, randomUUID } from "crypto";
import type { Repository } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import {
  WRITE_GUARD_KEY,
  type WriteGuardMetadata,
} from "../../../common/decorators/write-guard.decorator";
import { UserRole } from "../../users/entities/user.entity";
import type { InboundTriggerDelivery } from "../entities/inbound-trigger-delivery.entity";
import type { InboundTrigger } from "../entities/inbound-trigger.entity";
import {
  evaluateMatchRules,
  getSafePathValue,
  renderTriggerPrompt,
  validateRegexPattern,
  verifyAndExtractInboundEvent,
} from "../inbound-trigger-adapters";
import {
  INBOUND_TRIGGER_MAX_PAYLOAD_BYTES,
  type InboundTriggerDispatchContext,
} from "../inbound-trigger.types";
import { InboundTriggersController } from "../inbound-triggers.controller";
import { InboundTriggersService } from "../inbound-triggers.service";

function signHmac(rawBody: Buffer, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

function makeInMemoryRepos() {
  const triggers = new Map<string, InboundTrigger>();
  const deliveries: InboundTriggerDelivery[] = [];

  const triggerRepo = {
    create: jest.fn((data: Partial<InboundTrigger>) => ({
      id: data.id ?? randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    })),
    save: jest.fn(async (entity: InboundTrigger) => {
      const saved = {
        ...entity,
        id: entity.id || randomUUID(),
        createdAt: entity.createdAt ?? new Date(),
        updatedAt: new Date(),
      } as InboundTrigger;
      triggers.set(saved.id, saved);
      return saved;
    }),
    findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
      const row = triggers.get(where.id);
      if (!row) return null;
      // 模拟 select: false 不返回 secretEncrypted
      const clone = { ...row } as Partial<InboundTrigger>;
      delete clone.secretEncrypted;
      return clone as InboundTrigger;
    }),
    exists: jest.fn(async ({ where }: { where: { id: string } }) =>
      triggers.has(where.id),
    ),
    update: jest.fn(
      async (criteria: { id: string }, partial: Partial<InboundTrigger>) => {
        const existing = triggers.get(criteria.id);
        if (existing) {
          triggers.set(criteria.id, {
            ...existing,
            ...partial,
            updatedAt: new Date(),
          });
        }
        return { affected: existing ? 1 : 0 };
      },
    ),
    delete: jest.fn(async ({ id }: { id: string }) => {
      const existed = triggers.delete(id);
      return { affected: existed ? 1 : 0 };
    }),
    createQueryBuilder: jest.fn(() => {
      let filterId: string | undefined;
      let includeSecret = false;
      const qb = {
        addSelect: jest.fn((field: string) => {
          if (field.includes("secretEncrypted")) includeSecret = true;
          return qb;
        }),
        where: jest.fn((_sql: string, params: Record<string, unknown>) => {
          if (typeof params.id === "string") filterId = params.id;
          return qb;
        }),
        andWhere: jest.fn(() => qb),
        orderBy: jest.fn(() => qb),
        skip: jest.fn(() => qb),
        take: jest.fn(() => qb),
        getOne: jest.fn(async () => {
          if (!filterId) return null;
          const row = triggers.get(filterId);
          if (!row) return null;
          if (includeSecret) return { ...row };
          const clone = { ...row } as Partial<InboundTrigger>;
          delete clone.secretEncrypted;
          return clone as InboundTrigger;
        }),
        getManyAndCount: jest.fn(async () => {
          const all = [...triggers.values()];
          return [all, all.length] as const;
        }),
      };
      return qb;
    }),
  };

  const deliveryRepo = {
    create: jest.fn((data: Partial<InboundTriggerDelivery>) => ({
      id: randomUUID(),
      receivedAt: new Date(),
      ...data,
    })),
    save: jest.fn(async (entity: InboundTriggerDelivery) => {
      const saved = {
        ...entity,
        id: entity.id || randomUUID(),
        receivedAt: entity.receivedAt ?? new Date(),
      } as InboundTriggerDelivery;
      deliveries.push(saved);
      return saved;
    }),
    update: jest.fn(
      async (
        criteria: { id: string },
        partial: Partial<InboundTriggerDelivery>,
      ) => {
        const target = deliveries.find((d) => d.id === criteria.id);
        if (target) Object.assign(target, partial);
        return { affected: target ? 1 : 0 };
      },
    ),
    createQueryBuilder: jest.fn(() => {
      let triggerId: string | undefined;
      let deliveryId: string | undefined;
      let dedupKey: string | undefined;
      let cutoff: Date | undefined;
      let statuses: string[] | undefined;
      let excludeDup = false;
      let requireSession = false;
      let orderDir: "ASC" | "DESC" = "DESC";

      const qb = {
        where: jest.fn((sql: string, params: Record<string, unknown>) => {
          if (
            sql.includes("triggerId") &&
            typeof params.triggerId === "string"
          ) {
            triggerId = params.triggerId;
          }
          return qb;
        }),
        andWhere: jest.fn((sql: string, params?: Record<string, unknown>) => {
          if (sql.includes("deliveryId") && params?.deliveryId) {
            deliveryId = String(params.deliveryId);
          }
          if (sql.includes("dedupKey") && params?.dedupKey) {
            dedupKey = String(params.dedupKey);
          }
          if (
            sql.includes("receivedAt >= :cutoff") &&
            params?.cutoff instanceof Date
          ) {
            cutoff = params.cutoff;
          }
          if (sql.includes("status IN") && Array.isArray(params?.statuses)) {
            statuses = params.statuses as string[];
          }
          if (sql.includes("status <> :dupStatus")) {
            excludeDup = true;
          }
          if (sql.includes("sessionId IS NOT NULL")) {
            requireSession = true;
          }
          return qb;
        }),
        orderBy: jest.fn((_col: string, dir: "ASC" | "DESC") => {
          orderDir = dir;
          return qb;
        }),
        skip: jest.fn(() => qb),
        take: jest.fn(() => qb),
        limit: jest.fn(() => qb),
        getOne: jest.fn(async () => {
          const filtered = deliveries
            .filter((d) => !triggerId || d.triggerId === triggerId)
            .filter((d) => !deliveryId || d.deliveryId === deliveryId)
            .filter((d) => !dedupKey || d.dedupKey === dedupKey)
            .filter((d) => !cutoff || d.receivedAt >= cutoff)
            .filter((d) => !statuses || statuses.includes(d.status))
            .filter((d) => !excludeDup || d.status !== "deduplicated")
            .filter((d) => !requireSession || d.sessionId !== null)
            .sort((a, b) =>
              orderDir === "ASC"
                ? a.receivedAt.getTime() - b.receivedAt.getTime()
                : b.receivedAt.getTime() - a.receivedAt.getTime(),
            );
          return filtered[0] ?? null;
        }),
        getManyAndCount: jest.fn(async () => {
          const filtered = deliveries.filter(
            (d) => !triggerId || d.triggerId === triggerId,
          );
          return [filtered, filtered.length] as const;
        }),
      };
      return qb;
    }),
  };

  return {
    triggers,
    deliveries,
    triggerRepo: triggerRepo as unknown as Repository<InboundTrigger>,
    deliveryRepo: deliveryRepo as unknown as Repository<InboundTriggerDelivery>,
  };
}

describe("Inbound Triggers — adapters, rules & templates", () => {
  const secret = "acfit_test_secret_1234567890abcdef";

  it("verifies github HMAC-SHA256 signature and reads X-GitHub-Delivery", () => {
    const payload = {
      action: "completed",
      repository: { full_name: "org/app" },
    };
    const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
    const res = verifyAndExtractInboundEvent("github", {
      rawBody,
      headers: {
        "x-hub-signature-256": signHmac(rawBody, secret),
        "x-github-delivery": "gh-deliv-001",
        "x-github-event": "workflow_run",
      },
      payload,
      secret,
    });
    expect(res.verified).toBe(true);
    expect(res.deliveryId).toBe("gh-deliv-001");
    expect(res.eventType).toBe("workflow_run");

    const tampered = verifyAndExtractInboundEvent("github", {
      rawBody: Buffer.from('{"action":"tampered"}', "utf8"),
      headers: { "x-hub-signature-256": signHmac(rawBody, secret) },
      payload,
      secret,
    });
    expect(tampered.verified).toBe(false);
  });

  it("verifies gitlab X-Gitlab-Token constant-time and reads X-Gitlab-Event-UUID", () => {
    const res = verifyAndExtractInboundEvent("gitlab", {
      headers: {
        "x-gitlab-token": secret,
        "x-gitlab-event-uuid": "gl-uuid-42",
      },
      payload: { object_kind: "pipeline" },
      secret,
    });
    expect(res.verified).toBe(true);
    expect(res.deliveryId).toBe("gl-uuid-42");

    const bad = verifyAndExtractInboundEvent("gitlab", {
      headers: { "x-gitlab-token": "wrong" },
      payload: {},
      secret,
    });
    expect(bad.verified).toBe(false);
  });

  it("verifies alertmanager via X-ACF-Signature or Bearer and extracts default dedupKey", () => {
    const payload = {
      status: "firing",
      groupKey: '{}:{alertname="HighErrorRate"}',
      commonLabels: { alertname: "HighErrorRate", severity: "critical" },
    };
    const rawBody = Buffer.from(JSON.stringify(payload), "utf8");

    const hmacOk = verifyAndExtractInboundEvent("alertmanager", {
      rawBody,
      headers: { "x-acf-signature": signHmac(rawBody, secret) },
      payload,
      secret,
    });
    expect(hmacOk.verified).toBe(true);
    expect(hmacOk.defaultDedupKey).toBe('{}:{alertname="HighErrorRate"}');

    const bearerOk = verifyAndExtractInboundEvent("alertmanager", {
      headers: { authorization: `Bearer ${secret}` },
      payload: {
        status: "firing",
        commonLabels: { alertname: "PodCrashLoop" },
      },
      secret,
    });
    expect(bearerOk.verified).toBe(true);
    expect(bearerOk.defaultDedupKey).toBe("PodCrashLoop");
  });

  it("verifies hmac_generic X-ACF-Signature and X-ACF-Delivery-Id", () => {
    const rawBody = Buffer.from('{"event":"deploy.failed"}', "utf8");
    const res = verifyAndExtractInboundEvent("hmac_generic", {
      rawBody,
      headers: {
        "x-acf-signature": signHmac(rawBody, secret),
        "x-acf-delivery-id": "acf-deliv-99",
      },
      payload: { event: "deploy.failed" },
      secret,
    });
    expect(res.verified).toBe(true);
    expect(res.deliveryId).toBe("acf-deliv-99");
  });

  it("evaluates match rules safely and blocks prototype pollution + ReDoS", () => {
    const payload = {
      status: "firing",
      commonLabels: { severity: "critical", env: "prod-cn-east" },
      tags: ["sre", "payments"],
    };
    const evalOk = evaluateMatchRules(payload, [
      { path: "status", op: "eq", value: "firing" },
      { path: "commonLabels.env", op: "contains", value: "prod" },
      { path: "tags", op: "contains", value: "payments" },
      {
        path: "commonLabels.severity",
        op: "regex",
        value: "^(critical|high)$",
      },
      { path: "commonLabels.env", op: "exists" },
    ]);
    expect(evalOk.matched).toBe(true);

    // 原型链访问必须返回 undefined
    expect(getSafePathValue(payload, "__proto__.polluted")).toBeUndefined();
    expect(getSafePathValue(payload, "constructor.prototype")).toBeUndefined();
    expect(getSafePathValue(payload, "toString")).toBeUndefined();

    // 嵌套量词 ReDoS 必须被拒绝
    expect(validateRegexPattern("(a+)+$")).not.toBeNull();
  });

  it("renders prompt templates single-pass with prototype protection", () => {
    const rendered = renderTriggerPrompt(
      "Alert {{payload.commonLabels.alertname}} from {{payload.alerts[0].labels.service}} proto={{payload.__proto__}}",
      {
        commonLabels: { alertname: "{{payload.injected}}" },
        alerts: [{ labels: { service: "billing-api" } }],
        injected: "MUST_NOT_EXPAND",
      },
    );
    expect(rendered).toBe("Alert {{payload.injected}} from billing-api proto=");
  });
});

describe("InboundTriggersService — ingest pipeline", () => {
  it("supports create, secret rotation, dedup, filtering, storm coalescing, and reuse_active_steer dispatch", async () => {
    const { triggerRepo, deliveryRepo } = makeInMemoryRepos();
    const service = new InboundTriggersService(triggerRepo, deliveryRepo);

    const created = await service.create(
      {
        name: "Alertmanager Prod Critical",
        sourceType: "alertmanager",
        matchRules: [
          { path: "commonLabels.severity", op: "eq", value: "critical" },
        ],
        coalesceWindowSec: 60,
        targetKind: "employee",
        targetId: randomUUID(),
        sessionStrategy: "reuse_active_steer",
        promptTemplate:
          "排查告警 {{payload.commonLabels.alertname}}（{{payload.status}}）",
      },
      7,
    );

    expect(created.signingSecret.startsWith("acfit_")).toBe(true);
    expect(created.secretMasked).toBe("acfit_********");
    expect(created.createdBy).toBe(7);

    // 1. 错误密钥 -> 401
    await expect(
      service.ingest(created.id, {
        headers: { authorization: "Bearer wrong-secret" },
        payload: { status: "firing" },
      }),
    ).rejects.toThrow(UnauthorizedException);

    // 2. 不匹配规则 -> filtered
    const filtered = await service.ingest(created.id, {
      headers: {
        authorization: `Bearer ${created.signingSecret}`,
        "x-acf-delivery-id": "deliv-info-1",
      },
      payload: {
        status: "firing",
        commonLabels: { alertname: "DiskInfo", severity: "info" },
      },
    });
    expect(filtered.status).toBe("filtered");
    expect(filtered.filtered).toBe(true);

    // 3. 未挂载派发器 -> accepted
    const accepted = await service.ingest(created.id, {
      headers: {
        authorization: `Bearer ${created.signingSecret}`,
        "x-acf-delivery-id": "deliv-crit-1",
      },
      payload: {
        status: "firing",
        groupKey: "grp:db-cpu",
        commonLabels: { alertname: "DbHighCpu", severity: "critical" },
      },
    });
    expect(accepted.status).toBe("accepted");
    expect(accepted.dedupKey).toBe("grp:db-cpu");

    // 4. 同 deliveryId 重投 -> deduplicated
    const dup = await service.ingest(created.id, {
      headers: {
        authorization: `Bearer ${created.signingSecret}`,
        "x-acf-delivery-id": "deliv-crit-1",
      },
      payload: {
        status: "firing",
        groupKey: "grp:db-cpu",
        commonLabels: { alertname: "DbHighCpu", severity: "critical" },
      },
    });
    expect(dup.status).toBe("deduplicated");
    expect(dup.deduplicated).toBe(true);

    // 5. 同 dedupKey 新 deliveryId 在窗口内 -> coalesced（抑制风暴）
    const coalesced = await service.ingest(created.id, {
      headers: {
        authorization: `Bearer ${created.signingSecret}`,
        "x-acf-delivery-id": "deliv-crit-2",
      },
      payload: {
        status: "firing",
        groupKey: "grp:db-cpu",
        commonLabels: { alertname: "DbHighCpu", severity: "critical" },
      },
    });
    expect(coalesced.status).toBe("coalesced");
    expect(coalesced.coalesced).toBe(true);

    // 6. 挂载派发器 + 关闭合并窗口测试 reuse_active_steer 线索传递
    await service.update(created.id, { coalesceWindowSec: 0 });
    const receivedContexts: InboundTriggerDispatchContext[] = [];
    const sessionA = randomUUID();
    service.setDispatchPort({
      dispatch: async (ctx) => {
        receivedContexts.push(ctx);
        return {
          sessionId: ctx.activeSessionIdHint ?? sessionA,
          steered: Boolean(ctx.activeSessionIdHint),
        };
      },
    });

    const firstDispatched = await service.ingest(created.id, {
      headers: {
        authorization: `Bearer ${created.signingSecret}`,
        "x-acf-delivery-id": "deliv-crit-3",
      },
      payload: {
        status: "firing",
        groupKey: "grp:redis-oom",
        commonLabels: { alertname: "RedisOOM", severity: "critical" },
      },
    });
    expect(firstDispatched.status).toBe("dispatched");
    expect(firstDispatched.sessionId).toBe(sessionA);
    expect(firstDispatched.steered).toBe(false);
    expect(receivedContexts[0].renderedPrompt).toBe(
      "排查告警 RedisOOM（firing）",
    );

    const steered = await service.ingest(created.id, {
      headers: {
        authorization: `Bearer ${created.signingSecret}`,
        "x-acf-delivery-id": "deliv-crit-4",
      },
      payload: {
        status: "firing",
        groupKey: "grp:redis-oom",
        commonLabels: { alertname: "RedisOOM", severity: "critical" },
      },
    });
    expect(steered.status).toBe("dispatched");
    expect(steered.sessionId).toBe(sessionA);
    expect(steered.steered).toBe(true);
    expect(receivedContexts[1].activeSessionIdHint).toBe(sessionA);

    // 7. 轮换密钥后旧密钥立即失效
    const rotated = await service.rotateSecret(created.id);
    expect(rotated.signingSecret).not.toBe(created.signingSecret);
    await expect(
      service.ingest(created.id, {
        headers: { authorization: `Bearer ${created.signingSecret}` },
        payload: { status: "firing" },
      }),
    ).rejects.toThrow(UnauthorizedException);

    // 8. 非法原型链规则在配置期拦截
    await expect(
      service.update(created.id, {
        matchRules: [{ path: "__proto__.x", op: "exists" }],
      }),
    ).rejects.toThrow(BadRequestException);

    // 9. 试跑规则匹配与模板渲染（不产生任何投递流水）
    const beforeTestCount = (await service.listDeliveries(created.id)).total;
    const dryRun = await service.testTrigger(created.id, {
      payload: {
        status: "firing",
        commonLabels: { alertname: "DryRunAlert", severity: "critical" },
      },
    });
    expect(dryRun.matched).toBe(true);
    expect(dryRun.extractedDedupKey).toBe("DryRunAlert");
    expect(dryRun.renderedPrompt).toBe("排查告警 DryRunAlert（firing）");
    expect((await service.listDeliveries(created.id)).total).toBe(
      beforeTestCount,
    );
  });
});

describe("InboundTriggersController — authz metadata & payload guard", () => {
  it("declares @Roles(ADMIN) without @WriteGuard on admin routes and @Public + @WriteGuard(public) + 202 on ingest", () => {
    const proto = InboundTriggersController.prototype as unknown as Record<
      string,
      object
    >;

    for (const methodName of [
      "list",
      "create",
      "findOne",
      "update",
      "remove",
      "rotateSecret",
      "listDeliveries",
      "test",
    ]) {
      const handler = proto[methodName];
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBeDefined();
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([UserRole.ADMIN]);
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
      expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toBeUndefined();
    }

    const ingestHandler = proto.ingest;
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, ingestHandler)).toBe(true);
    expect(Reflect.getMetadata(ROLES_KEY, ingestHandler)).toBeUndefined();
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, ingestHandler)).toBe(202);
    const guard = Reflect.getMetadata(
      WRITE_GUARD_KEY,
      ingestHandler,
    ) as WriteGuardMetadata;
    expect(guard?.scope).toBe("public");
    expect(guard?.reason?.trim().length).toBeGreaterThan(10);
  });

  it("rejects oversized ingest payloads with 413 PayloadTooLargeException", async () => {
    const ingestSpy = jest.fn();
    const controller = new InboundTriggersController({
      ingest: ingestSpy,
    } as unknown as InboundTriggersService);

    await expect(
      controller.ingest(
        randomUUID(),
        String(INBOUND_TRIGGER_MAX_PAYLOAD_BYTES + 1),
        {},
      ),
    ).rejects.toThrow(PayloadTooLargeException);
    expect(ingestSpy).not.toHaveBeenCalled();
  });
});
