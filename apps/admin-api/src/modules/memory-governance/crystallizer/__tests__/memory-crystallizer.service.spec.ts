import "reflect-metadata";

import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type {
  ApiKeyUser,
  AuthUser,
} from "../../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import {
  ArchiveStaleMemoriesDto,
  MemoryRadarQueryDto,
  PreviewSopFromMemoryDto,
} from "../dto/memory-crystallizer.dto";
import { MemoryCrystallizerController } from "../memory-crystallizer.controller";
import { MemoryCrystallizerService } from "../memory-crystallizer.service";
import {
  AUDIT_ACTION_ARCHIVE_STALE,
  MAX_ARCHIVE_BATCH_SIZE,
  MAX_CONTRADICTIONS,
  type MemoryIntelligenceItem,
} from "../memory-crystallizer.types";
import {
  buildDeterministicSopSlug,
  clusterEpisodicMemories,
  crystallizeEpisodesIntoSopDraft,
  detectMemoryContradictions,
  scoreMemoryDecay,
} from "../memory-crystallizer.util";

const EMP_A = "00000000-0000-0000-0000-000000000001";
const EMP_B = "00000000-0000-0000-0000-000000000002";
const FIXED_NOW = new Date("2026-12-27T00:00:00.000Z");

function makeUuid(n: number): string {
  return `aaaaaaaa-0000-0000-0000-${String(n).padStart(12, "0")}`;
}

function daysAgoIso(days: number, base: Date = FIXED_NOW): string {
  return new Date(base.getTime() - days * 86_400_000).toISOString();
}

function makeMemoryItem(
  overrides: Partial<MemoryIntelligenceItem> & { id: string },
): MemoryIntelligenceItem {
  return {
    employeeId: EMP_A,
    employeeName: "OpsSRE",
    scope: "team",
    ownerUserId: null,
    kind: "fact",
    content: "Default operational memory content for testing.",
    outcome: null,
    tags: null,
    sensitivity: "internal",
    importance: 0.5,
    vitality: 1,
    accessCount: 0,
    lastAccessedAt: null,
    ttlAt: null,
    status: "active",
    createdAt: daysAgoIso(10),
    updatedAt: daysAgoIso(10),
    ...overrides,
  };
}

function makeAuthUser(role: UserRole, id = 101): AuthUser {
  return {
    id,
    username: role === UserRole.ADMIN ? "admin" : `user_${id}`,
    email: `${role}@example.test`,
    role,
    isActive: true,
  };
}

describe("memory-crystallizer.util (pure intelligence engine)", () => {
  describe("scoreMemoryDecay", () => {
    it("classifies fresh, aging, and stale_candidate with importance & access reinforcement", () => {
      const items: MemoryIntelligenceItem[] = [
        makeMemoryItem({
          id: makeUuid(1),
          content:
            "Fresh deployment rule with Bearer super-secret-token-value-123456789",
          importance: 0.8,
          accessCount: 4,
          lastAccessedAt: daysAgoIso(2),
          updatedAt: daysAgoIso(2),
        }),
        makeMemoryItem({
          id: makeUuid(2),
          content: "Aging middleware cache policy",
          importance: 0.5,
          accessCount: 0,
          lastAccessedAt: daysAgoIso(45),
          updatedAt: daysAgoIso(45),
        }),
        makeMemoryItem({
          id: makeUuid(3),
          content: "Ancient forgotten fact with low importance",
          importance: 0.3,
          accessCount: 0,
          lastAccessedAt: null,
          updatedAt: daysAgoIso(120),
          createdAt: daysAgoIso(140),
        }),
        makeMemoryItem({
          id: makeUuid(4),
          content: "Old but critical high-access runbook rule",
          importance: 0.95,
          accessCount: 20,
          lastAccessedAt: daysAgoIso(90),
          updatedAt: daysAgoIso(90),
        }),
        makeMemoryItem({
          id: makeUuid(5),
          scope: "task",
          content: "Short-lived task memory past TTL",
          importance: 0.9,
          accessCount: 5,
          lastAccessedAt: daysAgoIso(1),
          updatedAt: daysAgoIso(1),
          ttlAt: daysAgoIso(0.5),
        }),
      ];

      const res = scoreMemoryDecay(items, {
        now: FIXED_NOW,
        halfLifeDays: 45,
        staleThreshold: 0.25,
      });

      expect(res.distribution.total).toBe(5);
      expect(res.distribution.fresh).toBe(1);
      expect(res.distribution.aging).toBe(2);
      expect(res.distribution.staleCandidate).toBe(2);
      expect(res.staleCandidates.map((s) => s.memoryId)).toEqual(
        expect.arrayContaining([makeUuid(3), makeUuid(5)]),
      );

      const byId = new Map(res.items.map((i) => [i.memoryId, i]));
      expect(byId.get(makeUuid(1))?.tier).toBe("fresh");
      expect(byId.get(makeUuid(1))?.contentPreview).not.toContain(
        "super-secret-token-value",
      );
      expect(byId.get(makeUuid(1))?.contentPreview).toContain("[REDACTED]");

      expect(byId.get(makeUuid(2))?.tier).toBe("aging");
      // High importance + frequent access retains aging instead of stale at 90d
      expect(byId.get(makeUuid(4))?.tier).toBe("aging");
      expect(byId.get(makeUuid(4))!.retentionScore).toBeGreaterThan(
        byId.get(makeUuid(3))!.retentionScore,
      );
      expect(byId.get(makeUuid(5))?.tier).toBe("stale_candidate");
      expect(byId.get(makeUuid(5))?.decayReasons).toContain("ttl_expired");
    });

    it("handles empty input deterministically", () => {
      const res = scoreMemoryDecay([], { now: FIXED_NOW });
      expect(res.distribution.total).toBe(0);
      expect(res.distribution.avgRetentionScore).toBe(0);
      expect(res.items).toEqual([]);
      expect(res.staleCandidates).toEqual([]);
    });
  });

  describe("detectMemoryContradictions", () => {
    it("detects English and CJK opposing polarity conflicts while masking negations", () => {
      const items: MemoryIntelligenceItem[] = [
        makeMemoryItem({
          id: makeUuid(10),
          content:
            "Always enable strict webhook TLS certificate verification in production.",
          importance: 0.85,
        }),
        makeMemoryItem({
          id: makeUuid(11),
          content:
            "Do not enable strict webhook TLS certificate verification in production.",
          importance: 0.8,
        }),
        makeMemoryItem({
          id: makeUuid(12),
          content: "允许在生产环境开启自动扩容任务以应对高峰流量。",
          importance: 0.75,
        }),
        makeMemoryItem({
          id: makeUuid(13),
          content: "禁止在生产环境开启自动扩容任务以防止成本失控。",
          importance: 0.9,
        }),
        // Unrelated topic with opposite cue -> must NOT conflict
        makeMemoryItem({
          id: makeUuid(14),
          content: "Never share cafeteria lunch menu outside headquarters.",
          importance: 0.3,
        }),
      ];

      const pairs = detectMemoryContradictions(items);
      expect(pairs.length).toBe(2);

      const enPair = pairs.find(
        (p) =>
          p.memoryA.memoryId === makeUuid(10) &&
          p.memoryB.memoryId === makeUuid(11),
      );
      expect(enPair).toBeDefined();
      expect(enPair?.conflictType).toBe("polarity_conflict");
      expect(enPair?.severity).toBe("high");

      const cjkPair = pairs.find(
        (p) =>
          p.memoryA.memoryId === makeUuid(12) &&
          p.memoryB.memoryId === makeUuid(13),
      );
      expect(cjkPair).toBeDefined();
      expect(cjkPair?.conflictType).toBe("polarity_conflict");
      expect(cjkPair?.evidence.positiveCue).toBeTruthy();
      expect(cjkPair?.evidence.negativeCue).toBeTruthy();
    });

    it("detects port, endpoint, and duration conflicts while treating equal duration units as non-conflicting", () => {
      const items: MemoryIntelligenceItem[] = [
        makeMemoryItem({
          id: makeUuid(20),
          content: "Production PostgreSQL primary database port is 5432.",
        }),
        makeMemoryItem({
          id: makeUuid(21),
          content: "Production PostgreSQL primary database port is 5433.",
        }),
        makeMemoryItem({
          id: makeUuid(22),
          content:
            "Billing settlement webhook endpoint is https://billing-v1.internal/hooks",
        }),
        makeMemoryItem({
          id: makeUuid(23),
          content:
            "Billing settlement webhook endpoint is https://billing-v2.internal/hooks",
        }),
        makeMemoryItem({
          id: makeUuid(24),
          content: "Gateway upstream request timeout is 30s for health probe.",
        }),
        makeMemoryItem({
          id: makeUuid(25),
          content:
            "Gateway upstream request timeout is 30 seconds for health probe.",
        }),
        makeMemoryItem({
          id: makeUuid(26),
          content: "Search indexer batch retry timeout is 10s.",
        }),
        makeMemoryItem({
          id: makeUuid(27),
          content: "Search indexer batch retry timeout is 90s.",
        }),
      ];

      const pairs = detectMemoryContradictions(items);

      const portConflict = pairs.find(
        (p) =>
          p.memoryA.memoryId === makeUuid(20) &&
          p.memoryB.memoryId === makeUuid(21),
      );
      expect(portConflict?.conflictType).toBe("value_conflict");
      expect(portConflict?.evidence.slot).toBe("port");
      expect(portConflict?.evidence.valueA).toBe("5432");
      expect(portConflict?.evidence.valueB).toBe("5433");

      const endpointConflict = pairs.find(
        (p) =>
          p.memoryA.memoryId === makeUuid(22) &&
          p.memoryB.memoryId === makeUuid(23),
      );
      expect(endpointConflict?.conflictType).toBe("value_conflict");
      expect(endpointConflict?.evidence.slot).toBe("endpoint");

      // 30s vs 30 seconds MUST NOT produce a false conflict
      const equalDurationPair = pairs.find(
        (p) =>
          p.memoryA.memoryId === makeUuid(24) &&
          p.memoryB.memoryId === makeUuid(25),
      );
      expect(equalDurationPair).toBeUndefined();

      const timeoutConflict = pairs.find(
        (p) =>
          p.memoryA.memoryId === makeUuid(26) &&
          p.memoryB.memoryId === makeUuid(27),
      );
      expect(timeoutConflict?.conflictType).toBe("value_conflict");
      expect(timeoutConflict?.evidence.slot).toBe("duration");
    });

    it("enforces hard bounds: <= 30 contradictions and top-150 scan cap", () => {
      const items: MemoryIntelligenceItem[] = [];
      for (let i = 0; i < 200; i += 1) {
        items.push(
          makeMemoryItem({
            id: makeUuid(1000 + i),
            content:
              i % 2 === 0
                ? "Always enable distributed redis cache warm-up before traffic cutover."
                : "Never enable distributed redis cache warm-up before traffic cutover.",
            updatedAt: daysAgoIso(i),
          }),
        );
      }

      const pairs = detectMemoryContradictions(items);
      expect(pairs.length).toBeLessThanOrEqual(MAX_CONTRADICTIONS);
      expect(pairs.length).toBe(MAX_CONTRADICTIONS);
      // Items past index 149 (older updatedAt) must never appear
      for (const p of pairs) {
        const numA = Number(p.memoryA.memoryId.slice(-4));
        const numB = Number(p.memoryB.memoryId.slice(-4));
        expect(numA).toBeLessThan(1150);
        expect(numB).toBeLessThan(1150);
      }
    });
  });

  describe("clusterEpisodicMemories & crystallizeEpisodesIntoSopDraft", () => {
    it("clusters recurring incidents, scrubs secrets, and produces deterministic contentSha256", () => {
      const ep1 = makeMemoryItem({
        id: makeUuid(301),
        kind: "episode",
        outcome: "failed",
        tags: "redis,pool-exhaustion,incident",
        importance: 0.8,
        content:
          "Inspect redis connection pool metrics and tail worker logs. Auth header Bearer sk-live-secret-token-999999999999999999 failed during burst.",
        createdAt: daysAgoIso(8),
        updatedAt: daysAgoIso(8),
      });
      const ep2 = makeMemoryItem({
        id: makeUuid(302),
        kind: "episode",
        outcome: "succeeded",
        tags: "redis,pool-exhaustion",
        importance: 0.9,
        content:
          "Inspect redis connection pool metrics -> Flush idle connections and restart worker pool -> Confirm healthcheck recovers green with postgres://admin:TopSecret99@db.local:5432/app",
        createdAt: daysAgoIso(3),
        updatedAt: daysAgoIso(3),
      });
      const ep3 = makeMemoryItem({
        id: makeUuid(303),
        kind: "experience",
        outcome: "succeeded",
        tags: "redis,pool-exhaustion",
        importance: 0.85,
        content:
          "Add pool saturation alert at 80% threshold to prevent future redis pool exhaustion.",
        createdAt: daysAgoIso(1),
        updatedAt: daysAgoIso(1),
      });

      const clusters = clusterEpisodicMemories([ep1, ep2, ep3]);
      expect(clusters.length).toBe(1);
      expect(clusters[0].memoryIds).toEqual([
        makeUuid(301),
        makeUuid(302),
        makeUuid(303),
      ]);
      expect(clusters[0].succeededCount).toBe(2);
      expect(clusters[0].failedCount).toBe(1);
      expect(clusters[0].suggestedSlug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

      const draftA = crystallizeEpisodesIntoSopDraft([ep1, ep2, ep3], {
        employeeName: "OpsSRE",
        now: FIXED_NOW,
      });
      // Reversed order must yield identical contentSha256
      const draftB = crystallizeEpisodesIntoSopDraft([ep3, ep1, ep2], {
        employeeName: "OpsSRE",
        now: new Date("2026-12-28T12:00:00.000Z"),
      });

      expect(draftA.contentSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(draftA.contentSha256).toBe(draftB.contentSha256);
      expect(draftA.suggestedSlug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(draftA.sourceMemoryIds).toEqual([
        makeUuid(301),
        makeUuid(302),
        makeUuid(303),
      ]);
      expect(draftA.steps.length).toBeGreaterThanOrEqual(3);
      expect(draftA.steps[0].phase).toBe("diagnose");
      expect(draftA.confidencePct).toBeGreaterThanOrEqual(50);
      expect(draftA.dryRunOnly).toBe(true);

      // Verify zero credential leakage anywhere in the draft
      const serialized = JSON.stringify(draftA);
      expect(serialized).not.toContain("sk-live-secret-token");
      expect(serialized).not.toContain("TopSecret99");
      expect(serialized).toContain("[REDACTED]");
    });

    it("generates valid ASCII SOP slug even for CJK-only titles", () => {
      const slug = buildDeterministicSopSlug(
        "生产数据库连接池耗尽应急处置流程",
        "seed-1",
      );
      expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(slug.length).toBeLessThanOrEqual(64);
    });
  });
});

describe("MemoryCrystallizerService (RBAC, D-41, 42P01, dryRun & audit)", () => {
  function makeMockService(queryImpl: jest.Mock) {
    const dataSource = { query: queryImpl } as unknown as DataSource;
    const auditLog = jest.fn().mockResolvedValue(undefined);
    const audit = { log: auditLog } as unknown as AuditService;
    const service = new MemoryCrystallizerService(dataSource, audit);
    return { service, queryImpl, auditLog };
  }

  it("blocks non-ADMIN GET /radar?employeeId=... when active employee_grant is missing (403)", async () => {
    const queryMock = jest.fn().mockResolvedValue([]);
    const { service } = makeMockService(queryMock);
    const user = makeAuthUser(UserRole.USER, 42);

    await expect(
      service.getRadar({ employeeId: EMP_A }, user, FIXED_NOW),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(queryMock).toHaveBeenCalledTimes(1);
    expect(String(queryMock.mock.calls[0][0])).toContain('"employee_grant"');
    expect(queryMock.mock.calls[0][1]).toEqual([EMP_A, 42]);
  });

  it("enforces SQL-level active employee_grant + D-41 private isolation for non-ADMIN reads", async () => {
    const queryMock = jest
      .fn()
      // 1st call: memory SELECT with D-41 + employee_grant EXISTS predicate
      .mockResolvedValueOnce([
        {
          id: makeUuid(1),
          employeeId: EMP_A,
          scope: "private",
          ownerUserId: 42,
          kind: "fact",
          content: "My own private note",
          importance: 0.6,
          vitality: 1,
          accessCount: 1,
          lastAccessedAt: daysAgoIso(5),
          status: "active",
          createdAt: daysAgoIso(10),
          updatedAt: daysAgoIso(5),
        },
      ])
      // 2nd call: employee name lookup
      .mockResolvedValueOnce([{ id: EMP_A, name: "OpsSRE" }]);

    const { service } = makeMockService(queryMock);
    const user = makeAuthUser(UserRole.USER, 42);

    const radar = await service.getRadar({}, user, FIXED_NOW);
    expect(radar.degraded).toBe(false);
    expect(radar.scannedCount).toBe(1);
    expect(radar.scoredItems[0].employeeName).toBe("OpsSRE");

    const memSql = String(queryMock.mock.calls[0][0]);
    expect(memSql).toContain(
      `(m."scope" <> 'private' OR m."owner_user_id" = $1)`,
    );
    expect(memSql).toContain('FROM "employee_grant" g');
    expect(memSql).toContain(`g."principal_kind" = 'user'`);
    expect(memSql).toContain(`g."status" = 'active'`);
    expect(memSql).toContain(`g."expiry_at" IS NULL OR g."expiry_at" > now()`);
    expect(queryMock.mock.calls[0][1]).toEqual([42, 100]);
  });

  it("fails open gracefully on PostgreSQL 42P01 in getRadar", async () => {
    const err42p01 = Object.assign(
      new Error('relation "memory" does not exist'),
      {
        code: "42P01",
      },
    );
    const queryMock = jest.fn().mockRejectedValueOnce(err42p01);
    const { service } = makeMockService(queryMock);
    const admin = makeAuthUser(UserRole.ADMIN, 1);

    const radar = await service.getRadar({}, admin, FIXED_NOW);
    expect(radar.degraded).toBe(true);
    expect(radar.scannedCount).toBe(0);
    expect(radar.distribution.total).toBe(0);
    expect(radar.staleCandidates).toEqual([]);
    expect(radar.contradictions).toEqual([]);
    expect(radar.episodicClusters).toEqual([]);
  });

  it("previewSop enforces zero DB writes and non-ADMIN read visibility", async () => {
    const queryMock = jest
      .fn()
      // Active grant check for EMP_A
      .mockResolvedValueOnce([{ "?column?": 1 }])
      // Visible memories SELECT
      .mockResolvedValueOnce([
        {
          id: makeUuid(50),
          employeeId: EMP_A,
          scope: "team",
          ownerUserId: null,
          kind: "episode",
          outcome: "succeeded",
          tags: "nginx,502",
          content:
            "Check nginx upstream socket -> Reload upstream pool -> Verify 200 OK.",
          importance: 0.8,
          vitality: 1,
          accessCount: 2,
          lastAccessedAt: daysAgoIso(2),
          status: "active",
          createdAt: daysAgoIso(5),
          updatedAt: daysAgoIso(2),
        },
      ])
      // Employee names SELECT
      .mockResolvedValueOnce([{ id: EMP_A, name: "WebOps" }]);

    const { service, auditLog } = makeMockService(queryMock);
    const user = makeAuthUser(UserRole.USER, 42);

    const draft = await service.previewSop(
      {
        employeeId: EMP_A,
        memoryIds: [makeUuid(50)],
        titleHint: "Nginx 502 Recovery",
      },
      user,
      FIXED_NOW,
    );

    expect(draft.dryRunOnly).toBe(true);
    expect(draft.title).toBe("Nginx 502 Recovery");
    expect(draft.contentSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(draft.sourceMemoryIds).toEqual([makeUuid(50)]);
    expect(auditLog).not.toHaveBeenCalled();

    // Every single SQL executed must be a read-only SELECT
    for (const [sql] of queryMock.mock.calls) {
      expect(String(sql).trim().toUpperCase().startsWith("SELECT")).toBe(true);
    }
  });

  it("previewSop returns 403 when non-ADMIN requests inaccessible memoryIds", async () => {
    const queryMock = jest.fn().mockResolvedValueOnce([]);
    const { service } = makeMockService(queryMock);
    const user = makeAuthUser(UserRole.USER, 42);

    await expect(
      service.previewSop({ memoryIds: [makeUuid(999)] }, user, FIXED_NOW),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("previewSop returns 404 when ADMIN requests non-existent memoryIds", async () => {
    const queryMock = jest.fn().mockResolvedValueOnce([]);
    const { service } = makeMockService(queryMock);
    const admin = makeAuthUser(UserRole.ADMIN, 1);

    await expect(
      service.previewSop({ memoryIds: [makeUuid(999)] }, admin, FIXED_NOW),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("archiveStale rejects non-ADMIN and API key callers (defense-in-depth)", async () => {
    const queryMock = jest.fn();
    const { service } = makeMockService(queryMock);

    await expect(
      service.archiveStale({}, makeAuthUser(UserRole.USER, 42), FIXED_NOW),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const apiKeyCaller: ApiKeyUser = {
      type: "apiKey",
      userId: 1,
      keyPrefix: "acf_test",
      apiKeyId: 9,
      scope: "manage",
    };
    await expect(
      service.archiveStale({}, apiKeyCaller, FIXED_NOW),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(queryMock).not.toHaveBeenCalled();
  });

  it("archiveStale defaults to dryRun=true with zero UPDATE queries and zero audit writes", async () => {
    const staleId = makeUuid(701);
    const freshId = makeUuid(702);
    const archivedId = makeUuid(703);
    const missingId = makeUuid(704);

    const queryMock = jest.fn().mockResolvedValueOnce([
      {
        id: staleId,
        employeeId: EMP_A,
        scope: "team",
        kind: "fact",
        content: "Old stale memory",
        importance: 0.3,
        vitality: 0.6,
        accessCount: 0,
        lastAccessedAt: null,
        status: "active",
        createdAt: daysAgoIso(140),
        updatedAt: daysAgoIso(120),
      },
      {
        id: freshId,
        employeeId: EMP_A,
        scope: "team",
        kind: "fact",
        content: "Very fresh memory",
        importance: 0.9,
        vitality: 1,
        accessCount: 5,
        lastAccessedAt: daysAgoIso(1),
        status: "active",
        createdAt: daysAgoIso(2),
        updatedAt: daysAgoIso(1),
      },
      {
        id: archivedId,
        employeeId: EMP_A,
        scope: "team",
        kind: "fact",
        content: "Already archived memory",
        importance: 0.2,
        vitality: 0.4,
        accessCount: 0,
        lastAccessedAt: null,
        status: "archived",
        createdAt: daysAgoIso(200),
        updatedAt: daysAgoIso(180),
      },
    ]);

    const { service, auditLog } = makeMockService(queryMock);
    const admin = makeAuthUser(UserRole.ADMIN, 1);

    const res = await service.archiveStale(
      { memoryIds: [staleId, freshId, archivedId, missingId] },
      admin,
      FIXED_NOW,
    );

    expect(res.dryRun).toBe(true);
    expect(res.eligibleCount).toBe(1);
    expect(res.archivedCount).toBe(0);
    expect(res.audited).toBe(false);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      memoryId: staleId,
      status: "would_archive",
    });
    expect(res.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ memoryId: missingId, reason: "not_found" }),
        expect.objectContaining({ memoryId: archivedId, reason: "not_active" }),
        expect.objectContaining({ memoryId: freshId, reason: "not_stale" }),
      ]),
    );
    expect(queryMock).toHaveBeenCalledTimes(1);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it("archiveStale with dryRun=false updates via parameterized SQL, handles PG [rows, count], and audits", async () => {
    const stale1 = makeUuid(801);
    const stale2 = makeUuid(802);

    const queryMock = jest
      .fn()
      // SELECT requested rows
      .mockResolvedValueOnce([
        {
          id: stale1,
          employeeId: EMP_A,
          scope: "team",
          kind: "fact",
          content: "Stale item 1",
          importance: 0.25,
          vitality: 0.5,
          accessCount: 0,
          lastAccessedAt: null,
          status: "active",
          createdAt: daysAgoIso(150),
          updatedAt: daysAgoIso(130),
        },
        {
          id: stale2,
          employeeId: EMP_A,
          scope: "team",
          kind: "fact",
          content: "Stale item 2",
          importance: 0.2,
          vitality: 0.4,
          accessCount: 0,
          lastAccessedAt: null,
          status: "active",
          createdAt: daysAgoIso(160),
          updatedAt: daysAgoIso(140),
        },
      ])
      // UPDATE ... RETURNING "id" in TypeORM PG [rows, affectedCount] tuple shape (simulate race on stale2)
      .mockResolvedValueOnce([[{ id: stale1 }], 1]);

    const { service, auditLog } = makeMockService(queryMock);
    const admin = makeAuthUser(UserRole.ADMIN, 1);

    const res = await service.archiveStale(
      {
        dryRun: false,
        employeeId: EMP_A,
        memoryIds: [stale1, stale2],
        reason: "Cleanup old notes with Bearer secret-token-abcdef1234567890",
      },
      admin,
      FIXED_NOW,
    );

    expect(res.dryRun).toBe(false);
    expect(res.eligibleCount).toBe(2);
    expect(res.archivedCount).toBe(1);
    expect(res.audited).toBe(true);
    expect(res.items).toEqual([
      expect.objectContaining({ memoryId: stale1, status: "archived" }),
    ]);
    expect(res.skipped).toEqual([
      expect.objectContaining({ memoryId: stale2, reason: "race_conflict" }),
    ]);

    const updateCall = queryMock.mock.calls[1];
    expect(String(updateCall[0])).toContain('UPDATE "memory"');
    expect(String(updateCall[0])).toContain(`SET "status" = 'archived'`);
    expect(String(updateCall[0])).toContain(`WHERE "id" = ANY($1::uuid[])`);
    expect(String(updateCall[0])).toContain(`AND "status" = 'active'`);
    expect(updateCall[1]).toEqual([[stale2, stale1]]);

    expect(auditLog).toHaveBeenCalledTimes(1);
    const auditPayload = auditLog.mock.calls[0][0];
    expect(auditPayload.action).toBe(AUDIT_ACTION_ARCHIVE_STALE);
    expect(auditPayload.resource).toBe("memory");
    expect(auditPayload.detail.archivedCount).toBe(1);
    expect(auditPayload.detail.archivedMemoryIds).toEqual([stale1]);
    expect(String(auditPayload.detail.reason)).not.toContain(
      "secret-token-abcdef",
    );
    expect(String(auditPayload.detail.reason)).toContain("[REDACTED]");
  });

  it("archiveStale rejects batches exceeding MAX_ARCHIVE_BATCH_SIZE (50)", async () => {
    const queryMock = jest.fn();
    const { service } = makeMockService(queryMock);
    const admin = makeAuthUser(UserRole.ADMIN, 1);
    const ids = Array.from({ length: MAX_ARCHIVE_BATCH_SIZE + 1 }, (_, i) =>
      makeUuid(2000 + i),
    );

    await expect(
      service.archiveStale({ memoryIds: ids, dryRun: true }, admin, FIXED_NOW),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(queryMock).not.toHaveBeenCalled();
  });
});

describe("MemoryCrystallizerController authz & DTO validation", () => {
  it("declares JwtAuthGuard + per-route @Roles without @WriteGuard", () => {
    const classGuards = Reflect.getMetadata(
      "__guards__",
      MemoryCrystallizerController,
    );
    expect(classGuards).toContain(JwtAuthGuard);

    const classWriteGuard = Reflect.getMetadata(
      WRITE_GUARD_KEY,
      MemoryCrystallizerController,
    );
    expect(classWriteGuard).toBeUndefined();

    const radarRoles = Reflect.getMetadata(
      ROLES_KEY,
      MemoryCrystallizerController.prototype.getRadar,
    );
    const previewRoles = Reflect.getMetadata(
      ROLES_KEY,
      MemoryCrystallizerController.prototype.previewSop,
    );
    const archiveRoles = Reflect.getMetadata(
      ROLES_KEY,
      MemoryCrystallizerController.prototype.archiveStale,
    );

    expect(radarRoles).toEqual([UserRole.ADMIN, UserRole.USER]);
    expect(previewRoles).toEqual([UserRole.ADMIN, UserRole.USER]);
    expect(archiveRoles).toEqual([UserRole.ADMIN]);

    for (const method of ["getRadar", "previewSop", "archiveStale"] as const) {
      expect(
        Reflect.getMetadata(
          WRITE_GUARD_KEY,
          MemoryCrystallizerController.prototype[method],
        ),
      ).toBeUndefined();
    }
  });

  it("validates DTOs with @IsUuidShape (accepting v0 UUIDs) and enforces caps", async () => {
    const validRadar = plainToInstance(MemoryRadarQueryDto, {
      employeeId: EMP_A,
      halfLifeDays: "45",
      staleThreshold: "0.25",
      limit: "100",
    });
    expect(await validate(validRadar)).toHaveLength(0);

    const invalidRadar = plainToInstance(MemoryRadarQueryDto, {
      employeeId: "not-a-uuid",
      limit: 500,
    });
    expect((await validate(invalidRadar)).length).toBeGreaterThanOrEqual(2);

    const validPreview = plainToInstance(PreviewSopFromMemoryDto, {
      employeeId: EMP_B,
      memoryIds: [makeUuid(1), makeUuid(2)],
    });
    expect(await validate(validPreview)).toHaveLength(0);

    const oversizedArchive = plainToInstance(ArchiveStaleMemoriesDto, {
      memoryIds: Array.from({ length: 51 }, (_, i) => makeUuid(i + 1)),
    });
    expect((await validate(oversizedArchive)).length).toBeGreaterThan(0);
  });
});
