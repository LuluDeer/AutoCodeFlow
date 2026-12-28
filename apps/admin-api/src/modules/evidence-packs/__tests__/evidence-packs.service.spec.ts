import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from "@nestjs/common";
import { DataSource, Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { EvidencePack } from "../entities/evidence-pack.entity";
import { computeSha256Hex } from "../evidence-pack-crypto.util";
import { EvidencePacksService } from "../evidence-packs.service";

const ADMIN_ACTOR: AuthUser = {
  id: 1,
  username: "sec-admin",
  email: "sec-admin@corp.example",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: AuthUser = {
  id: 9,
  username: "alice",
  email: "alice@corp.example",
  role: UserRole.USER,
  isActive: true,
};

const EMPLOYEE_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const PACK_ID = "33333333-3333-4333-8333-333333333333";

function createInMemoryHarness(
  queryHandler: (sql: string, params?: unknown[]) => Promise<unknown[]>,
) {
  const store = new Map<string, EvidencePack>();

  const packRepo = {
    create: jest.fn((partial: Partial<EvidencePack>) => {
      const now = new Date();
      return {
        id: PACK_ID,
        createdAt: now,
        ...partial,
      } as EvidencePack;
    }),
    save: jest.fn(async (entity: EvidencePack) => {
      const saved = { ...entity, id: entity.id || PACK_ID };
      store.set(saved.id, saved);
      return saved;
    }),
    findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
      return store.get(where.id) ?? null;
    }),
    createQueryBuilder: jest.fn(() => {
      let updateFields: Partial<EvidencePack> = {};
      let targetId = "";
      let expectedStatus = "";
      const qb = {
        update: jest.fn().mockReturnThis(),
        set: jest.fn((fields: Partial<EvidencePack>) => {
          updateFields = fields;
          return qb;
        }),
        where: jest.fn(
          (_sql: string, params: { id: string; expectedStatus: string }) => {
            targetId = params.id;
            expectedStatus = params.expectedStatus;
            return qb;
          },
        ),
        execute: jest.fn(async () => {
          const row = store.get(targetId);
          if (!row || row.status !== expectedStatus) {
            return { affected: 0 };
          }
          store.set(targetId, { ...row, ...updateFields });
          return { affected: 1 };
        }),
      };
      return qb;
    }),
  } as unknown as Repository<EvidencePack>;

  const dataSource = {
    query: jest.fn(queryHandler),
  } as unknown as DataSource;

  const service = new EvidencePacksService(packRepo, dataSource);
  return { service, store, packRepo, dataSource };
}

describe("EvidencePacksService", () => {
  it("aggregates, redacts secrets, computes verifiable SHA-256, and exports matching canonical JSON", async () => {
    const { service, store } = createInMemoryHarness(async (sql) => {
      if (sql.includes('FROM "employee"')) {
        return [
          {
            id: EMPLOYEE_ID,
            name: "合规小助",
            title: "财务审核员",
            grade: "L1",
            status: "published",
            project_id: null,
            created_at: new Date("2026-01-01T00:00:00.000Z"),
          },
        ];
      }
      if (sql.includes('FROM "agent_sessions"')) {
        return [
          {
            id: SESSION_ID,
            kind: "employee_run",
            status: "succeeded",
            title: "账单对账 Bearer sk-live-secret9999999999999999",
            createdBy: "user:alice",
            triggerSource: "cron",
            summary: "已完成对账 password=supersecretvalue123",
            errorMessage: null,
            totalSteps: 4,
            totalTokensIn: 1200,
            totalTokensOut: 300,
            totalToolCalls: 2,
            startedAt: new Date("2026-02-10T08:00:00.000Z"),
            finishedAt: new Date("2026-02-10T08:01:00.000Z"),
            createdAt: new Date("2026-02-10T08:00:00.000Z"),
          },
        ];
      }
      if (sql.includes('FROM "agent_turn_deliverables"')) {
        return [
          {
            id: "44444444-4444-4444-8444-444444444444",
            sessionId: SESSION_ID,
            employeeId: EMPLOYEE_ID,
            turnSeq: 2,
            path: "reports/q1-reconcile.csv",
            display: "Q1 对账表",
            source: "declared",
            added: 42,
            deleted: 0,
            binary: false,
            beforeHash: null,
            afterHash: "a".repeat(64),
            createdAt: new Date("2026-02-10T08:00:30.000Z"),
          },
        ];
      }
      if (sql.includes('FROM "agent_approvals"')) {
        return [
          {
            id: "55555555-5555-4555-8555-555555555555",
            approvalKey: "apr-test-001",
            sessionId: SESSION_ID,
            toolName: "deploy_release",
            reason: "上线审批",
            status: "consumed",
            scope: "once",
            decidedBy: "sec-admin",
            decidedAt: new Date("2026-02-10T08:00:20.000Z"),
            consumedAt: new Date("2026-02-10T08:00:25.000Z"),
            createdAt: new Date("2026-02-10T08:00:10.000Z"),
          },
        ];
      }
      if (sql.includes('FROM "audit_logs"')) {
        return [
          {
            id: 101,
            userId: 1,
            username: "sec-admin",
            action: "approval.grant",
            resource: "agent_session",
            resourceId: SESSION_ID,
            detail: { apiKey: "sk-proj-secret-123456", note: "approved" },
            ip: "10.20.30.40",
            result: "success",
            rowHash: "b".repeat(64),
            createdAt: new Date("2026-02-10T08:00:20.000Z"),
          },
        ];
      }
      if (sql.includes('FROM "agent_steps"')) {
        return [
          {
            provider: "openai",
            model: "gpt-4o",
            steps: 4,
            pricedSteps: 4,
            tokensIn: 1200,
            tokensOut: 300,
            costMicroUsd: "15000",
          },
        ];
      }
      return [];
    });

    const created = await service.createPack(
      {
        title: "Q1 合规证据包",
        scopeType: "employee",
        scopeId: EMPLOYEE_ID,
        periodStart: "2026-01-01T00:00:00.000Z",
        periodEnd: "2026-03-31T23:59:59.999Z",
        retentionDays: 90,
      },
      ADMIN_ACTOR,
    );

    expect(created.status).toBe("ready");
    expect(created.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(created.summaryCounts).toEqual({
      sessions: 1,
      deliverables: 1,
      approvals: 1,
      auditEvents: 1,
    });
    expect(created.bundleJson.sectionHealth.sessions).toBe("ok");
    expect(created.bundleJson.costSummary.stepCostUsd).toBeCloseTo(0.015, 6);

    // Secrets & PII must be redacted in both bundleJson and markdownSummary
    const jsonText = JSON.stringify(created.bundleJson);
    expect(jsonText).not.toContain("sk-live-secret9999999999999999");
    expect(jsonText).not.toContain("supersecretvalue123");
    expect(jsonText).not.toContain("sk-proj-secret-123456");
    expect(jsonText).not.toContain("10.20.30.40");
    expect(created.bundleJson.auditEvents[0].ipMasked).toBe("10.20.*.*");
    expect(created.bundleJson.auditEvents[0].detail?.apiKey).toBe("[REDACTED]");
    expect(created.markdownSummary).toContain(created.sha256);
    expect(created.markdownSummary).not.toContain("supersecretvalue123");

    // Download JSON bytes must hash to exact stored SHA-256
    const jsonDownload = await service.downloadPack(created.id, "json");
    expect(computeSha256Hex(jsonDownload.content)).toBe(created.sha256);

    // Simulate PostgreSQL jsonb key reordering: verifyIntegrity must still pass
    const stored = store.get(created.id)!;
    const reorderedKeys = Object.fromEntries(
      Object.entries(stored.bundleJson).reverse(),
    );
    stored.bundleJson = reorderedKeys as EvidencePack["bundleJson"];
    const verifyOk = await service.verifyIntegrity(created.id);
    expect(verifyOk.verified).toBe(true);
    expect(verifyOk.sha256Match).toBe(true);
    expect(verifyOk.sizeMatch).toBe(true);

    // Tampering with a single field must immediately fail verifyIntegrity and block sealPack
    stored.bundleJson = {
      ...stored.bundleJson,
      title: "TAMPERED TITLE",
    };
    const verifyBad = await service.verifyIntegrity(created.id);
    expect(verifyBad.verified).toBe(false);
    expect(verifyBad.sha256Match).toBe(false);
    await expect(service.sealPack(created.id, ADMIN_ACTOR, {})).rejects.toThrow(
      ConflictException,
    );
  });

  it("degrades gracefully when sub-table queries fail without crashing pack creation", async () => {
    const { service } = createInMemoryHarness(async (sql) => {
      if (sql.includes('FROM "agent_sessions"')) {
        return [
          {
            id: SESSION_ID,
            kind: "chat",
            status: "succeeded",
            title: "常规会话",
            createdBy: "user:alice",
            triggerSource: "user:9",
            summary: "ok",
            errorMessage: null,
            totalSteps: 3,
            totalTokensIn: 500,
            totalTokensOut: 100,
            totalToolCalls: 1,
            startedAt: null,
            finishedAt: null,
            createdAt: new Date("2026-02-01T00:00:00.000Z"),
          },
        ];
      }
      if (sql.includes('FROM "audit_logs"')) {
        throw new Error('relation "audit_logs" does not exist');
      }
      if (sql.includes('FROM "agent_steps"')) {
        throw new Error('column "costMicroUsd" does not exist');
      }
      return [];
    });

    const pack = await service.createPack(
      {
        title: "用户交接降级演练包",
        scopeType: "user",
        scopeId: "9",
        periodStart: "2026-01-01T00:00:00.000Z",
        periodEnd: "2026-03-01T00:00:00.000Z",
      },
      ADMIN_ACTOR,
    );

    expect(pack.status).toBe("ready");
    expect(pack.bundleJson.sectionHealth.sessions).toBe("ok");
    expect(pack.bundleJson.sectionHealth.auditEvents).toBe("degraded");
    expect(pack.bundleJson.sectionHealth.costSummary).toBe("degraded");
    expect(pack.bundleJson.degradedSections.length).toBeGreaterThanOrEqual(2);
    // Cost summary falls back to session tokens when agent_steps fails
    expect(pack.bundleJson.costSummary.totalTokensIn).toBe(500);
    expect(pack.bundleJson.costSummary.totalTokensOut).toBe(100);
    expect(pack.markdownSummary).toContain("降级提示");
  });

  it("enforces sealing immutability, retention floor, and admin-only access", async () => {
    const { service, store } = createInMemoryHarness(async () => []);

    await expect(
      service.createPack(
        {
          title: "非法权限测试",
          scopeType: "employee",
          scopeId: EMPLOYEE_ID,
          periodStart: "2026-01-01T00:00:00.000Z",
          periodEnd: "2026-01-02T00:00:00.000Z",
        },
        REGULAR_USER,
      ),
    ).rejects.toThrow(ForbiddenException);

    const created = await service.createPack(
      {
        title: "待封存证据包",
        scopeType: "employee",
        scopeId: EMPLOYEE_ID,
        periodStart: "2026-01-01T00:00:00.000Z",
        periodEnd: "2026-02-01T00:00:00.000Z",
        retentionDays: 100,
      },
      ADMIN_ACTOR,
    );

    // Cannot shorten retention while sealing
    await expect(
      service.sealPack(created.id, ADMIN_ACTOR, { retentionDays: 30 }),
    ).rejects.toThrow(BadRequestException);

    const sealed = await service.sealPack(created.id, ADMIN_ACTOR, {
      retentionDays: 365,
    });
    expect(sealed.status).toBe("sealed");
    expect(sealed.sealedAt).not.toBeNull();
    expect(sealed.sealedBy).toBe("1");

    // Second seal must fail with 409
    await expect(service.sealPack(created.id, ADMIN_ACTOR, {})).rejects.toThrow(
      ConflictException,
    );

    // Sealed pack cannot be deleted before retentionUntil
    const row = store.get(created.id)!;
    expect(() => service.assertDeletable(row, new Date())).toThrow(
      ConflictException,
    );
    // Allowed after retentionUntil elapses
    const afterRetention = new Date(row.retentionUntil!.getTime() + 1000);
    expect(() => service.assertDeletable(row, afterRetention)).not.toThrow();
  });
});
