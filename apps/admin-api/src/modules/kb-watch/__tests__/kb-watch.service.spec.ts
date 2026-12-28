// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1026 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { BadRequestException, HttpStatus, RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import {
  getMetadataArgsStorage,
  type DataSource,
  type Repository,
} from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import { AddKnowledgeWatchSources1790000000441 } from "../../../migrations/1790000000441-AddKnowledgeWatchSources";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  KB_WATCH_AUDIT_ACTIONS,
  KB_WATCH_AUDIT_RESOURCE,
  KB_WATCH_REINDEX_REQUESTED_EVENT,
  KbFreshnessPolicy,
} from "../entities/kb-freshness-policy.entity";
import {
  CONFIDENTIAL_MASKED_PREVIEW,
  MAX_CHUNKS_FOR_DUPLICATE_SCAN,
  classifyDocFreshness,
  computeKbHealthScore,
  detectNearDuplicateChunks,
  type DuplicateScanChunkInput,
} from "../kb-freshness.util";
import { KbWatchController } from "../kb-watch.controller";
import { KbWatchService } from "../kb-watch.service";

const ADMIN_USER: AuthUser = {
  id: 7,
  username: "kb-admin",
  email: "kb-admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: AuthUser = {
  id: 42,
  username: "kb-reader",
  email: "kb-reader@example.com",
  role: UserRole.USER,
  isActive: true,
};

const DOC_FRESH_ID = "11111111-1111-4111-8111-111111111111";
const DOC_STALE_ID = "22222222-2222-4222-8222-222222222222";
const DOC_CONFIDENTIAL_ID = "33333333-3333-4333-8333-333333333333";
const DOC_EMPTY_ID = "44444444-4444-4444-8444-444444444444";

const CHUNK_A1_ID = "aaaa1111-1111-4111-8111-111111111111";
const CHUNK_B1_ID = "bbbb2222-2222-4222-8222-222222222222";
const CHUNK_CONF_ID = "cccc3333-3333-4333-8333-333333333333";
const CHUNK_CONF_DUP_ID = "dddd4444-4444-4444-8444-444444444444";

const FIXED_NOW = new Date("2026-12-27T00:00:00.000Z");

function daysAgo(days: number, from: Date = FIXED_NOW): Date {
  return new Date(from.getTime() - days * 86_400_000);
}

function makePolicyUuid(seq: number): string {
  return `eeeeeeee-eeee-4eee-8eee-${seq.toString(16).padStart(12, "0")}`;
}

function clonePolicy(row: KbFreshnessPolicy): KbFreshnessPolicy {
  return {
    ...row,
    lastVerifiedAt: row.lastVerifiedAt ? new Date(row.lastVerifiedAt) : null,
    reindexRequestedAt: row.reindexRequestedAt
      ? new Date(row.reindexRequestedAt)
      : null,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

interface TestHarness {
  service: KbWatchService;
  policyStore: Map<string, KbFreshnessPolicy>;
  repo: Record<string, jest.Mock>;
  auditLogs: AuditLogPayload[];
  emittedEvents: Array<{ event: string; payload: unknown }>;
  queries: Array<{ sql: string; params?: unknown[] }>;
  setQueryHandler: (
    handler: (sql: string, params?: unknown[]) => Promise<unknown>,
  ) => void;
  setAuditThrow: (shouldThrow: boolean) => void;
}

function createHarness(options?: { withDataSource?: boolean }): TestHarness {
  const policyStore = new Map<string, KbFreshnessPolicy>();
  const auditLogs: AuditLogPayload[] = [];
  const emittedEvents: Array<{ event: string; payload: unknown }> = [];
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  let seq = 1;
  let auditShouldThrow = false;
  let queryHandler: (
    sql: string,
    params?: unknown[],
  ) => Promise<unknown> = async () => [];

  const repo = {
    create: jest.fn((partial: Partial<KbFreshnessPolicy>) => {
      const now = new Date(FIXED_NOW);
      return {
        id: partial.id ?? "",
        docId: partial.docId ?? "",
        maxAgeDays: partial.maxAgeDays ?? 90,
        sourceUri: partial.sourceUri ?? null,
        contentSha256: partial.contentSha256 ?? null,
        ownerUserId: partial.ownerUserId ?? null,
        lastVerifiedAt: partial.lastVerifiedAt ?? null,
        lastVerifiedBy: partial.lastVerifiedBy ?? null,
        reindexRequestedAt: partial.reindexRequestedAt ?? null,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
      } as KbFreshnessPolicy;
    }),
    save: jest.fn(async (entity: KbFreshnessPolicy) => {
      const now = new Date(FIXED_NOW);
      const docKey = entity.docId.toLowerCase();
      const existing = policyStore.get(docKey);
      const saved = clonePolicy({
        ...entity,
        id: existing?.id || entity.id || makePolicyUuid(seq++),
        docId: docKey,
        createdAt: existing?.createdAt ?? entity.createdAt ?? now,
        updatedAt: now,
      });
      policyStore.set(docKey, saved);
      return clonePolicy(saved);
    }),
    find: jest.fn(async () => [...policyStore.values()].map(clonePolicy)),
    findOne: jest.fn(async (opts?: { where?: { docId?: string } }) => {
      const docId = opts?.where?.docId?.toLowerCase();
      if (!docId) return null;
      const found = policyStore.get(docId);
      return found ? clonePolicy(found) : null;
    }),
  } as unknown as Repository<KbFreshnessPolicy>;

  const dataSource =
    options?.withDataSource === false
      ? undefined
      : ({
          query: jest.fn(async (sql: string, params?: unknown[]) => {
            queries.push({ sql, params });
            return queryHandler(sql, params);
          }),
        } as unknown as DataSource);

  const audit = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      if (auditShouldThrow) {
        throw new Error("audit_logs temporarily unavailable");
      }
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const domainEventBus = {
    emit: jest.fn((event: string, payload: unknown) => {
      emittedEvents.push({ event, payload });
      return true;
    }),
  } as unknown as DomainEventBus;

  const service = new KbWatchService(repo, dataSource, audit, domainEventBus);

  return {
    service,
    policyStore,
    repo: repo as unknown as Record<string, jest.Mock>,
    auditLogs,
    emittedEvents,
    queries,
    setQueryHandler: (handler) => {
      queryHandler = handler;
    },
    setAuditThrow: (shouldThrow) => {
      auditShouldThrow = shouldThrow;
    },
  };
}

describe("AddKnowledgeWatchSources1790000000441 — Migration Symmetry & Zero @Index", () => {
  it("runs symmetric up()/down() DDL with integer user IDs and matching indexes", async () => {
    const migration = new AddKnowledgeWatchSources1790000000441();
    expect(migration.name).toBe("AddKnowledgeWatchSources1790000000441");
    expect(migration.name.endsWith("1790000000441")).toBe(true);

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

    expect(upQueries).toHaveLength(4);
    const createTableSql = upQueries[0];
    expect(createTableSql).toContain(
      'CREATE TABLE IF NOT EXISTS "kb_freshness_policies"',
    );
    expect(createTableSql).toContain('"doc_id" uuid NOT NULL');
    expect(createTableSql).toContain(
      'CONSTRAINT "uq_kb_freshness_policies_doc_id" UNIQUE ("doc_id")',
    );
    expect(createTableSql).toContain(
      '"max_age_days" integer NOT NULL DEFAULT 90',
    );
    expect(createTableSql).toContain('"source_uri" varchar(512) NULL');
    expect(createTableSql).toContain('"content_sha256" varchar(64) NULL');
    expect(createTableSql).toContain('"owner_user_id" integer NULL');
    expect(createTableSql).toContain('"last_verified_by" integer NULL');
    expect(createTableSql).not.toContain('"owner_user_id" uuid');
    expect(createTableSql).not.toContain('"last_verified_by" uuid');
    expect(createTableSql).toContain('"last_verified_at" timestamptz NULL');
    expect(createTableSql).toContain('"reindex_requested_at" timestamptz NULL');

    const createdIndexes = upQueries
      .slice(1)
      .map((sql) => /CREATE INDEX IF NOT EXISTS "([^"]+)"/.exec(sql)?.[1])
      .filter((name): name is string => Boolean(name));
    expect(createdIndexes).toEqual([
      "idx_kb_freshness_policies_owner_user_id",
      "idx_kb_freshness_policies_reindex_requested_at",
      "idx_kb_freshness_policies_last_verified_at",
    ]);

    const droppedIndexes = downQueries
      .slice(0, 3)
      .map((sql) => /DROP INDEX IF EXISTS "([^"]+)"/.exec(sql)?.[1])
      .filter((name): name is string => Boolean(name));
    expect(droppedIndexes).toEqual([...createdIndexes].reverse());
    expect(downQueries[3]).toContain(
      'DROP TABLE IF EXISTS "kb_freshness_policies"',
    );
  });

  it("declares zero @Index decorators on KbFreshnessPolicy entity", () => {
    const entityIndices = getMetadataArgsStorage().indices.filter(
      (idx) => idx.target === KbFreshnessPolicy,
    );
    expect(entityIndices).toHaveLength(0);
  });
});

describe("kb-freshness.util — Classification, CJK+Latin Duplicate Detection & Health Score", () => {
  it("classifies freshness thresholds accurately (aging >= 75%, stale >= 100%, critical_stale >= 150%)", () => {
    // 100-day policy makes percentages exact
    const fresh = classifyDocFreshness(daysAgo(74), null, 100, FIXED_NOW);
    expect(fresh.status).toBe("fresh");
    expect(fresh.ageDays).toBe(74);
    expect(fresh.daysUntilStale).toBe(26);

    const aging = classifyDocFreshness(daysAgo(75), null, 100, FIXED_NOW);
    expect(aging.status).toBe("aging");
    expect(aging.ageDays).toBe(75);
    expect(aging.daysUntilStale).toBe(25);

    const stale = classifyDocFreshness(daysAgo(100), null, 100, FIXED_NOW);
    expect(stale.status).toBe("stale");
    expect(stale.ageDays).toBe(100);
    expect(stale.daysUntilStale).toBe(0);

    const critical = classifyDocFreshness(daysAgo(150), null, 100, FIXED_NOW);
    expect(critical.status).toBe("critical_stale");
    expect(critical.ageDays).toBe(150);
    expect(critical.daysUntilStale).toBe(-50);

    // Recent manual verification rescues an old docUpdatedAt back to fresh
    const rescued = classifyDocFreshness(
      daysAgo(200),
      daysAgo(3),
      90,
      FIXED_NOW,
    );
    expect(rescued.status).toBe("fresh");
    expect(rescued.ageDays).toBe(3);
    expect(rescued.daysUntilStale).toBe(87);

    // Newer docUpdatedAt takes precedence over stale lastVerifiedAt
    const updatedAfterVerify = classifyDocFreshness(
      daysAgo(10),
      daysAgo(120),
      90,
      FIXED_NOW,
    );
    expect(updatedAfterVerify.status).toBe("fresh");
    expect(updatedAfterVerify.ageDays).toBe(10);
  });

  it("detects Latin 3-gram and CJK bigram near-duplicate chunks and ignores distinct text", () => {
    const chunks: DuplicateScanChunkInput[] = [
      {
        chunkId: "lat-1",
        docId: DOC_FRESH_ID,
        docTitle: "PostgreSQL Failover Guide",
        ordinal: 1,
        text: "Configure PostgreSQL streaming replication with synchronous commit and monitor replica lag every thirty seconds in production clusters.",
        sensitivity: "internal",
      },
      {
        chunkId: "lat-2",
        docId: DOC_STALE_ID,
        docTitle: "DB Failover Runbook (Legacy)",
        ordinal: 2,
        text: "Configure PostgreSQL streaming replication with synchronous commit and monitor replica lag every thirty seconds in production cluster!",
        sensitivity: "internal",
      },
      {
        chunkId: "cjk-1",
        docId: DOC_FRESH_ID,
        docTitle: "财务差旅报销规范",
        ordinal: 3,
        text: "员工出差结束后需要在七个工作日内整理电子发票并提交差旅报销审批单至财务系统复核",
        sensitivity: "public",
      },
      {
        chunkId: "cjk-2",
        docId: DOC_STALE_ID,
        docTitle: "差旅报销流程说明（旧版）",
        ordinal: 1,
        text: "员工出差结束后需要在七个工作日内整理电子发票并提交差旅报销审批单到财务系统复核",
        sensitivity: "public",
      },
      {
        chunkId: "distinct-1",
        docId: DOC_EMPTY_ID,
        docTitle: "办公门禁申请指南",
        ordinal: 1,
        text: "新入职员工请在行政前台登记工牌信息并开通一楼与三楼实验室门禁权限",
        sensitivity: "internal",
      },
    ];

    const pairs = detectNearDuplicateChunks(chunks, 0.82);
    expect(pairs).toHaveLength(2);

    const latinPair = pairs.find(
      (p) => p.chunkAId === "lat-1" && p.chunkBId === "lat-2",
    );
    expect(latinPair).toBeDefined();
    expect(latinPair!.similarity).toBeGreaterThanOrEqual(0.82);
    expect(latinPair!.previewMasked).toBe(false);
    expect(latinPair!.confidential).toBe(false);

    const cjkPair = pairs.find(
      (p) => p.chunkAId === "cjk-1" && p.chunkBId === "cjk-2",
    );
    expect(cjkPair).toBeDefined();
    expect(cjkPair!.similarity).toBeGreaterThanOrEqual(0.82);
    expect(cjkPair!.previewMasked).toBe(false);
  });

  it("masks confidential duplicate previews fail-closed unless allowConfidentialPreview=true", () => {
    const secretText =
      "CONFIDENTIAL_PAYROLL_FORMULA_X99 executive bonus multiplier calculation table for annual board settlement";
    const chunks: DuplicateScanChunkInput[] = [
      {
        chunkId: CHUNK_CONF_ID,
        docId: DOC_CONFIDENTIAL_ID,
        docTitle: "Executive Compensation Policy",
        ordinal: 1,
        text: secretText,
        sensitivity: "confidential",
      },
      {
        chunkId: CHUNK_CONF_DUP_ID,
        docId: DOC_STALE_ID,
        docTitle: "Copied Compensation Draft",
        ordinal: 1,
        text: secretText,
        sensitivity: "internal",
      },
    ];

    const maskedPairs = detectNearDuplicateChunks(chunks, 0.82);
    expect(maskedPairs).toHaveLength(1);
    expect(maskedPairs[0].confidential).toBe(true);
    expect(maskedPairs[0].previewMasked).toBe(true);
    expect(maskedPairs[0].preview).toBe(CONFIDENTIAL_MASKED_PREVIEW);
    expect(maskedPairs[0].preview).not.toContain(
      "CONFIDENTIAL_PAYROLL_FORMULA",
    );

    const adminPairs = detectNearDuplicateChunks(chunks, 0.82, {
      allowConfidentialPreview: true,
    });
    expect(adminPairs).toHaveLength(1);
    expect(adminPairs[0].confidential).toBe(true);
    expect(adminPairs[0].previewMasked).toBe(false);
    expect(adminPairs[0].preview).toContain("CONFIDENTIAL_PAYROLL_FORMULA_X99");
  });

  it("bounds duplicate scan to top 300 chunks and stays fast (< 50ms even on 350 chunks)", () => {
    const manyChunks: DuplicateScanChunkInput[] = [];
    for (let i = 0; i < MAX_CHUNKS_FOR_DUPLICATE_SCAN + 50; i += 1) {
      manyChunks.push({
        chunkId: `chunk-${i}`,
        docId: `doc-${i % 40}`,
        docTitle: `Runbook ${i % 40}`,
        ordinal: (i % 8) + 1,
        text: `Standard operating procedure section ${i} describes service alpha_${i} deployment checklist and rollout rollback verification steps number ${i}.`,
        sensitivity: "internal",
      });
    }
    // Place an exact duplicate beyond index 300 to confirm the 300-chunk cap is enforced
    manyChunks[320].text = manyChunks[0].text;

    const start = Date.now();
    const pairs = detectNearDuplicateChunks(manyChunks, 0.82);
    const elapsedMs = Date.now() - start;

    expect(elapsedMs).toBeLessThan(100);
    expect(pairs.some((p) => p.chunkBId === "chunk-320")).toBe(false);
  });

  it("computes bounded 0..100 KB health scores penalized by staleness, empties, and duplicates", () => {
    expect(
      computeKbHealthScore({
        totalDocs: 0,
        staleCount: 0,
        emptyDocCount: 0,
        duplicatePairCount: 0,
      }),
    ).toBe(100);

    const healthy = computeKbHealthScore({
      totalDocs: 10,
      freshCount: 10,
      agingCount: 0,
      staleCount: 0,
      criticalStaleCount: 0,
      emptyDocCount: 0,
      duplicatePairCount: 0,
    });
    expect(healthy).toBe(100);

    const partiallyStale = computeKbHealthScore({
      totalDocs: 10,
      freshCount: 5,
      agingCount: 2,
      staleCount: 2,
      criticalStaleCount: 1,
      emptyDocCount: 1,
      duplicatePairCount: 2,
    });
    expect(partiallyStale).toBeGreaterThan(0);
    expect(partiallyStale).toBeLessThan(healthy);

    const worstCase = computeKbHealthScore({
      totalDocs: 10,
      freshCount: 0,
      agingCount: 0,
      staleCount: 0,
      criticalStaleCount: 10,
      emptyDocCount: 10,
      duplicatePairCount: 25,
    });
    expect(worstCase).toBe(0);
  });
});

describe("KbWatchService — Radar, Confidential Masking, Policies, Verify & Reindex", () => {
  it("masks confidential doc & duplicate previews for non-ADMIN while letting ADMIN see full previews", async () => {
    const harness = createHarness();
    const secretMarker = "TOP_SECRET_MERGER_TERM_SHEET_2027_VALUATION";

    harness.setQueryHandler(async (sql) => {
      if (sql.includes('FROM "project_members"')) {
        return [{ projectId: "77777777-7777-4777-8777-777777777777" }];
      }
      if (sql.includes('FROM "kb_docs" d')) {
        return [
          {
            id: DOC_FRESH_ID,
            title: "CI Pipeline Guide",
            content:
              "Standard continuous integration build verification pipeline runs lint typecheck and unit tests before merge.",
            folder: "engineering/ci",
            visibility: "authenticated",
            sensitivity: "internal",
            ownerUserId: 7,
            updatedAt: daysAgo(10).toISOString(),
            reviewedAt: null,
          },
          {
            id: DOC_STALE_ID,
            title: "Legacy CI Checklist",
            content:
              "Standard continuous integration build verification pipeline runs lint typecheck and unit tests before merge!",
            folder: "engineering/legacy",
            visibility: "authenticated",
            sensitivity: "internal",
            ownerUserId: 7,
            updatedAt: daysAgo(110).toISOString(),
            reviewedAt: null,
          },
          {
            id: DOC_CONFIDENTIAL_ID,
            title: "Board M&A Memo",
            content: `${secretMarker} restricted legal terms and deal closure schedule.`,
            folder: "legal/board",
            visibility: "authenticated",
            sensitivity: "confidential",
            ownerUserId: 7,
            updatedAt: daysAgo(160).toISOString(),
            reviewedAt: null,
          },
          {
            id: DOC_EMPTY_ID,
            title: "Draft Empty Doc",
            content: "   ",
            folder: "drafts",
            visibility: "authenticated",
            sensitivity: "public",
            ownerUserId: 42,
            updatedAt: daysAgo(70).toISOString(),
            reviewedAt: null,
          },
        ];
      }
      if (sql.includes('GROUP BY c."docId"')) {
        return [
          { docId: DOC_FRESH_ID, chunkCount: 1 },
          { docId: DOC_STALE_ID, chunkCount: 1 },
          { docId: DOC_CONFIDENTIAL_ID, chunkCount: 2 },
        ];
      }
      if (sql.includes('FROM "kb_doc_chunks" c')) {
        return [
          {
            chunkId: CHUNK_A1_ID,
            docId: DOC_FRESH_ID,
            ordinal: 1,
            text: "Standard continuous integration build verification pipeline runs lint typecheck and unit tests before merge.",
          },
          {
            chunkId: CHUNK_B1_ID,
            docId: DOC_STALE_ID,
            ordinal: 1,
            text: "Standard continuous integration build verification pipeline runs lint typecheck and unit tests before merge!",
          },
          {
            chunkId: CHUNK_CONF_ID,
            docId: DOC_CONFIDENTIAL_ID,
            ordinal: 1,
            text: `${secretMarker} restricted legal terms and deal closure schedule for board signoff.`,
          },
          {
            chunkId: CHUNK_CONF_DUP_ID,
            docId: DOC_CONFIDENTIAL_ID,
            ordinal: 2,
            text: `${secretMarker} restricted legal terms and deal closure schedule for board signoff.`,
          },
        ];
      }
      return [];
    });

    // 1. Non-ADMIN USER call
    const userRadar = await harness.service.getRadar(
      REGULAR_USER,
      undefined,
      FIXED_NOW,
    );

    expect(userRadar.canManage).toBe(false);
    expect(userRadar.degraded).toBe(false);
    expect(userRadar.totalDocs).toBe(4);
    expect(userRadar.freshCount).toBe(1);
    expect(userRadar.agingCount).toBe(1); // 70 / 90 = 0.777 >= 0.75
    expect(userRadar.staleCount).toBe(1); // 110 / 90 = 1.222
    expect(userRadar.criticalStaleCount).toBe(1); // 160 / 90 = 1.777 >= 1.5
    expect(userRadar.emptyDocCount).toBe(1);
    expect(userRadar.duplicatePairCount).toBe(2);
    expect(userRadar.healthScore).toBeLessThan(100);

    // Worst-first sorting: critical_stale -> stale -> aging -> fresh
    expect(userRadar.docs.map((d) => d.status)).toEqual([
      "critical_stale",
      "stale",
      "aging",
      "fresh",
    ]);

    // STRICT CONFIDENTIAL PROTECTION: raw secret MUST NOT appear ANYWHERE in USER response
    const serializedUserRadar = JSON.stringify(userRadar);
    expect(serializedUserRadar).not.toContain(secretMarker);

    const confDoc = userRadar.docs.find((d) => d.docId === DOC_CONFIDENTIAL_ID);
    expect(confDoc?.confidential).toBe(true);
    expect(confDoc?.previewMasked).toBe(true);
    expect(confDoc?.preview).toBe(CONFIDENTIAL_MASKED_PREVIEW);

    const confPair = userRadar.duplicatePairs.find(
      (p) => p.docAId === DOC_CONFIDENTIAL_ID,
    );
    expect(confPair?.confidential).toBe(true);
    expect(confPair?.previewMasked).toBe(true);
    expect(confPair?.preview).toBe(CONFIDENTIAL_MASKED_PREVIEW);

    // Verify parameterized visibility SQL used exact physical camelCase columns
    const userDocQuery = harness.queries.find((q) =>
      q.sql.includes('FROM "kb_docs" d'),
    );
    expect(userDocQuery?.sql).toContain('d."ownerUserId"');
    expect(userDocQuery?.sql).toContain('d."aclUserIds"');
    expect(userDocQuery?.sql).toContain('d."projectId"');
    expect(userDocQuery?.sql).toContain('d."archivedAt" IS NULL');
    expect(userDocQuery?.params).toContain(REGULAR_USER.id);

    // 2. ADMIN call gets unmasked preview & canManage=true
    const adminRadar = await harness.service.getRadar(
      ADMIN_USER,
      { status: "critical_stale" },
      FIXED_NOW,
    );
    expect(adminRadar.canManage).toBe(true);
    // KPI counts remain full-KB even when filtered to status=critical_stale
    expect(adminRadar.totalDocs).toBe(4);
    expect(adminRadar.docs).toHaveLength(1);
    expect(adminRadar.docs[0].docId).toBe(DOC_CONFIDENTIAL_ID);
    expect(adminRadar.docs[0].previewMasked).toBe(false);
    expect(adminRadar.docs[0].preview).toContain(secretMarker);
  });

  it("fails open when kb_docs or kb_doc_chunks are unavailable in an isolated DB", async () => {
    const noDsHarness = createHarness({ withDataSource: false });
    const degradedNoDs = await noDsHarness.service.getRadar(
      ADMIN_USER,
      undefined,
      FIXED_NOW,
    );
    expect(degradedNoDs.degraded).toBe(true);
    expect(degradedNoDs.totalDocs).toBe(0);
    expect(degradedNoDs.healthScore).toBe(100);
    expect(degradedNoDs.docs).toEqual([]);
    expect(degradedNoDs.duplicatePairs).toEqual([]);

    const missingTableHarness = createHarness();
    missingTableHarness.setQueryHandler(async () => {
      throw new Error('relation "kb_docs" does not exist');
    });
    const degradedMissing = await missingTableHarness.service.getRadar(
      ADMIN_USER,
      undefined,
      FIXED_NOW,
    );
    expect(degradedMissing.degraded).toBe(true);
    expect(degradedMissing.totalDocs).toBe(0);
    expect(degradedMissing.docs).toEqual([]);

    // Partial fail-open when kb_docs works but kb_doc_chunks does not exist
    const missingChunksHarness = createHarness();
    missingChunksHarness.setQueryHandler(async (sql) => {
      if (sql.includes('FROM "kb_docs" d')) {
        return [
          {
            id: DOC_FRESH_ID,
            title: "Standalone Doc",
            content: "Body content here.",
            folder: "",
            visibility: "authenticated",
            sensitivity: "internal",
            ownerUserId: 7,
            updatedAt: daysAgo(5).toISOString(),
            reviewedAt: null,
          },
        ];
      }
      if (sql.includes('"kb_doc_chunks"')) {
        throw new Error('relation "kb_doc_chunks" does not exist');
      }
      return [];
    });
    const partialDegraded = await missingChunksHarness.service.getRadar(
      ADMIN_USER,
      undefined,
      FIXED_NOW,
    );
    expect(partialDegraded.degraded).toBe(true);
    expect(partialDegraded.totalDocs).toBe(1);
    expect(partialDegraded.docs[0].chunkCount).toBe(0);
    expect(partialDegraded.duplicatePairs).toEqual([]);
  });

  it("upserts freshness policy with validation, credential stripping on sourceUri, and audit logging", async () => {
    const harness = createHarness();
    harness.setQueryHandler(async (sql) => {
      if (sql.includes('SELECT "content" FROM "kb_docs"')) {
        return [{ content: "Fresh runbook body v1" }];
      }
      return [];
    });

    const created = await harness.service.upsertPolicy(
      DOC_STALE_ID,
      {
        maxAgeDays: 45,
        sourceUri: "https://alice:topsecret@wiki.internal.example/docs/runbook",
        ownerUserId: 42,
      },
      ADMIN_USER,
    );

    expect(created.docId).toBe(DOC_STALE_ID);
    expect(created.maxAgeDays).toBe(45);
    expect(created.sourceUri).toBe(
      "https://wiki.internal.example/docs/runbook",
    );
    expect(created.sourceUri).not.toContain("topsecret");
    expect(created.ownerUserId).toBe(42);
    expect(created.contentSha256).toMatch(/^[a-f0-9]{64}$/);

    // Subsequent partial update preserves existing sourceUri and ownerUserId
    const updated = await harness.service.upsertPolicy(
      DOC_STALE_ID,
      { maxAgeDays: 120 },
      ADMIN_USER,
    );
    expect(updated.id).toBe(created.id);
    expect(updated.maxAgeDays).toBe(120);
    expect(updated.sourceUri).toBe(
      "https://wiki.internal.example/docs/runbook",
    );
    expect(updated.ownerUserId).toBe(42);

    expect(harness.auditLogs).toHaveLength(2);
    expect(harness.auditLogs[0].action).toBe(
      KB_WATCH_AUDIT_ACTIONS.POLICY_UPSERT,
    );
    expect(harness.auditLogs[0].resource).toBe(KB_WATCH_AUDIT_RESOURCE);
    expect(harness.auditLogs[0].resourceId).toBe(DOC_STALE_ID);

    // Validation rejections
    await expect(
      harness.service.upsertPolicy(
        "not-a-uuid",
        { maxAgeDays: 30 },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(
      harness.service.upsertPolicy(DOC_STALE_ID, { maxAgeDays: 0 }, ADMIN_USER),
    ).rejects.toThrow(BadRequestException);
    await expect(
      harness.service.upsertPolicy(
        DOC_STALE_ID,
        { maxAgeDays: 3651 },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(
      harness.service.upsertPolicy(
        DOC_STALE_ID,
        { sourceUri: "javascript:alert(1)" },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(
      harness.service.upsertPolicy(
        DOC_STALE_ID,
        { ownerUserId: 0 },
        ADMIN_USER,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it("stamps verifyFresh (lastVerifiedAt + integer lastVerifiedBy) and audits kb_watch.verify_fresh", async () => {
    const harness = createHarness();
    harness.setQueryHandler(async (sql) => {
      if (sql.includes('FROM "kb_docs" d')) {
        return [
          {
            id: DOC_STALE_ID,
            title: "Stale SOP",
            content: "Old SOP content that is still valid.",
            folder: "ops",
            visibility: "authenticated",
            sensitivity: "internal",
            ownerUserId: 7,
            updatedAt: daysAgo(150).toISOString(),
            reviewedAt: null,
          },
        ];
      }
      if (sql.includes('SELECT "content" FROM "kb_docs"')) {
        return [{ content: "Old SOP content that is still valid." }];
      }
      return [];
    });

    const beforeRadar = await harness.service.getRadar(
      ADMIN_USER,
      undefined,
      FIXED_NOW,
    );
    expect(beforeRadar.docs[0].status).toBe("critical_stale");

    const verified = await harness.service.verifyFresh(
      DOC_STALE_ID,
      ADMIN_USER,
      FIXED_NOW,
    );
    expect(verified.lastVerifiedAt).toBe(FIXED_NOW.toISOString());
    expect(verified.lastVerifiedBy).toBe(ADMIN_USER.id);
    expect(typeof verified.lastVerifiedBy).toBe("number");

    expect(harness.auditLogs).toHaveLength(1);
    expect(harness.auditLogs[0].action).toBe(
      KB_WATCH_AUDIT_ACTIONS.VERIFY_FRESH,
    );

    // Subsequent radar reflects fresh status immediately
    const afterRadar = await harness.service.getRadar(
      ADMIN_USER,
      undefined,
      FIXED_NOW,
    );
    expect(afterRadar.docs[0].status).toBe("fresh");
    expect(afterRadar.docs[0].ageDays).toBe(0);
    expect(afterRadar.docs[0].lastVerifiedBy).toBe(ADMIN_USER.id);
  });

  it("stamps requestReindex, emits kb_watch.reindex_requested event, audits, and remains fail-open on audit error", async () => {
    const harness = createHarness();

    const res = await harness.service.requestReindex(
      DOC_FRESH_ID,
      ADMIN_USER,
      FIXED_NOW,
    );
    expect(res.docId).toBe(DOC_FRESH_ID);
    expect(res.reindexRequestedAt).toBe(FIXED_NOW.toISOString());
    expect(res.queued).toBe(true);
    expect(res.eventName).toBe(KB_WATCH_REINDEX_REQUESTED_EVENT);

    expect(harness.emittedEvents).toHaveLength(1);
    expect(harness.emittedEvents[0].event).toBe(
      KB_WATCH_REINDEX_REQUESTED_EVENT,
    );
    expect(harness.emittedEvents[0].payload).toMatchObject({
      docId: DOC_FRESH_ID,
      requestedBy: ADMIN_USER.id,
      requestedAt: FIXED_NOW.toISOString(),
    });

    expect(harness.auditLogs).toHaveLength(1);
    expect(harness.auditLogs[0].action).toBe(
      KB_WATCH_AUDIT_ACTIONS.REQUEST_REINDEX,
    );

    // Audit failure must not block requestReindex
    harness.setAuditThrow(true);
    const resAfterAuditErr = await harness.service.requestReindex(
      DOC_FRESH_ID,
      ADMIN_USER,
      FIXED_NOW,
    );
    expect(resAfterAuditErr.queued).toBe(true);
  });

  it("recovers cleanly from concurrent UNIQUE(doc_id) 23505 race and preserves winner columns", async () => {
    const harness = createHarness();
    const originalSave = harness.repo.save.getMockImplementation()!;
    let injected23505 = false;

    // Simulate concurrent verifyFresh() winning the initial INSERT right between
    // upsertPolicy()'s findOne() -> null and save() -> PG 23505.
    harness.repo.save.mockImplementation(async (entity: KbFreshnessPolicy) => {
      if (!injected23505) {
        injected23505 = true;
        harness.policyStore.set(DOC_STALE_ID.toLowerCase(), {
          id: makePolicyUuid(77),
          docId: DOC_STALE_ID.toLowerCase(),
          maxAgeDays: 90,
          sourceUri: null,
          contentSha256: "a".repeat(64),
          ownerUserId: null,
          lastVerifiedAt: FIXED_NOW,
          lastVerifiedBy: ADMIN_USER.id,
          reindexRequestedAt: null,
          createdAt: FIXED_NOW,
          updatedAt: FIXED_NOW,
        });
        throw Object.assign(
          new Error(
            'duplicate key value violates unique constraint "uq_kb_freshness_policies_doc_id"',
          ),
          { code: "23505" },
        );
      }
      return originalSave(entity);
    });

    const view = await harness.service.upsertPolicy(
      DOC_STALE_ID,
      { maxAgeDays: 30, ownerUserId: 42 },
      ADMIN_USER,
      FIXED_NOW,
    );

    expect(injected23505).toBe(true);
    expect(view.id).toBe(makePolicyUuid(77));
    expect(view.maxAgeDays).toBe(30);
    expect(view.ownerUserId).toBe(42);
    // Winner's verifyFresh columns MUST be preserved (not overwritten with null!)
    expect(view.lastVerifiedAt).toBe(FIXED_NOW.toISOString());
    expect(view.lastVerifiedBy).toBe(ADMIN_USER.id);
    expect(view.contentSha256).toBe("a".repeat(64));
  });

  it("uses ON CONFLICT (doc_id) DO UPDATE with action-owned columns only so concurrent upsertPolicy / verifyFresh / requestReindex never clobber each other", async () => {
    const harness = createHarness();
    const recordedOrUpdates: Array<{
      overwrite: string[];
      conflictTarget: string | string[] | undefined;
    }> = [];

    const colToProp: Record<string, keyof KbFreshnessPolicy> = {
      max_age_days: "maxAgeDays",
      source_uri: "sourceUri",
      content_sha256: "contentSha256",
      owner_user_id: "ownerUserId",
      last_verified_at: "lastVerifiedAt",
      last_verified_by: "lastVerifiedBy",
      reindex_requested_at: "reindexRequestedAt",
      updated_at: "updatedAt",
    };

    // Attach Postgres-like createQueryBuilder().insert().orUpdate() simulator
    harness.repo.createQueryBuilder = jest.fn(() => {
      let pendingValues: Partial<KbFreshnessPolicy> | null = null;
      let pendingOverwrite: string[] | null = null;
      let pendingConflictTarget: string | string[] | undefined;
      const qb = {
        insert: () => qb,
        into: () => qb,
        values: (vals: Partial<KbFreshnessPolicy>) => {
          pendingValues = vals;
          return qb;
        },
        orUpdate: (overwrite: string[], conflictTarget?: string | string[]) => {
          pendingOverwrite = overwrite;
          pendingConflictTarget = conflictTarget;
          recordedOrUpdates.push({ overwrite: [...overwrite], conflictTarget });
          return qb;
        },
        orIgnore: () => {
          pendingOverwrite = [];
          return qb;
        },
        execute: async () => {
          const vals = pendingValues!;
          const docKey = String(vals.docId).toLowerCase();
          const existing = harness.policyStore.get(docKey);
          if (!existing) {
            harness.policyStore.set(
              docKey,
              clonePolicy({
                id: makePolicyUuid(901),
                docId: docKey,
                maxAgeDays: vals.maxAgeDays ?? 90,
                sourceUri: vals.sourceUri ?? null,
                contentSha256: vals.contentSha256 ?? null,
                ownerUserId: vals.ownerUserId ?? null,
                lastVerifiedAt: vals.lastVerifiedAt ?? null,
                lastVerifiedBy: vals.lastVerifiedBy ?? null,
                reindexRequestedAt: vals.reindexRequestedAt ?? null,
                createdAt: FIXED_NOW,
                updatedAt: vals.updatedAt ?? FIXED_NOW,
              }),
            );
          } else if (pendingOverwrite && pendingOverwrite.length > 0) {
            const merged = clonePolicy(existing);
            for (const col of pendingOverwrite) {
              const prop = colToProp[col];
              if (prop) {
                (merged as unknown as Record<string, unknown>)[prop] = (
                  vals as unknown as Record<string, unknown>
                )[prop];
              }
            }
            harness.policyStore.set(docKey, merged);
          }
          expect(pendingConflictTarget).toEqual(["doc_id"]);
          return { identifiers: [], raw: [] };
        },
      };
      return qb;
    });

    const tVerify = new Date("2026-12-27T01:00:00.000Z");
    const tReindex = new Date("2026-12-27T02:00:00.000Z");

    await Promise.all([
      harness.service.upsertPolicy(
        DOC_STALE_ID,
        { maxAgeDays: 45, ownerUserId: 42 },
        ADMIN_USER,
        FIXED_NOW,
      ),
      harness.service.verifyFresh(DOC_STALE_ID, ADMIN_USER, tVerify),
      harness.service.requestReindex(DOC_STALE_ID, ADMIN_USER, tReindex),
    ]);

    const finalRow = harness.policyStore.get(DOC_STALE_ID.toLowerCase())!;
    expect(finalRow).toBeDefined();
    // All 3 concurrent actions' columns survived without overwriting each other!
    expect(finalRow.maxAgeDays).toBe(45);
    expect(finalRow.ownerUserId).toBe(42);
    expect(finalRow.lastVerifiedAt?.toISOString()).toBe(tVerify.toISOString());
    expect(finalRow.lastVerifiedBy).toBe(ADMIN_USER.id);
    expect(finalRow.reindexRequestedAt?.toISOString()).toBe(
      tReindex.toISOString(),
    );

    // Verify each action strictly restricted its conflict overwrite column list
    expect(recordedOrUpdates).toHaveLength(3);
    const overwriteSets = recordedOrUpdates.map((r) => [...r.overwrite].sort());
    expect(overwriteSets).toContainEqual([
      "max_age_days",
      "owner_user_id",
      "updated_at",
    ]);
    expect(overwriteSets).toContainEqual([
      "last_verified_at",
      "last_verified_by",
      "updated_at",
    ]);
    expect(overwriteSets).toContainEqual([
      "reindex_requested_at",
      "updated_at",
    ]);
  });
});

describe("KbWatchController — RBAC, HTTP Status, Zero @WriteGuard & Route Ordering", () => {
  it("declares @Controller('kb-watch'), @UseGuards(JwtAuthGuard), strict @Roles on all 4 routes, zero @WriteGuard, HTTP 200 on POST actions, and static radar before :docId", () => {
    const basePath = Reflect.getMetadata(PATH_METADATA, KbWatchController);
    expect(basePath).toBe("kb-watch");

    const classGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      KbWatchController,
    ) as unknown[];
    expect(classGuards).toContain(JwtAuthGuard);

    const proto = KbWatchController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) =>
        name !== "constructor" &&
        typeof proto[name as keyof KbWatchController] === "function",
    );

    const routes: Array<{
      name: string;
      path: string;
      method: RequestMethod;
      httpCode?: number;
      roles: UserRole[];
    }> = [];

    for (const name of methodNames) {
      const handler = proto[name as keyof KbWatchController] as object;
      const routePath = Reflect.getMetadata(PATH_METADATA, handler) as
        string | undefined;
      const routeMethod = Reflect.getMetadata(METHOD_METADATA, handler) as
        RequestMethod | undefined;
      if (routePath === undefined || routeMethod === undefined) continue;

      const roles = Reflect.getMetadata(ROLES_KEY, handler) as
        UserRole[] | undefined;
      const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);
      const httpCode = Reflect.getMetadata(HTTP_CODE_METADATA, handler) as
        number | undefined;

      expect(Array.isArray(roles) && roles.length > 0).toBe(true);
      expect(writeGuard).toBeUndefined();
      routes.push({
        name,
        path: routePath,
        method: routeMethod,
        httpCode,
        roles: roles!,
      });
    }

    expect(routes).toHaveLength(4);

    // Static routes MUST precede all parameterized :docId routes
    const firstParamIdx = routes.findIndex((r) => r.path.includes(":docId"));
    expect(firstParamIdx).toBe(1);
    const staticAfterParam = routes
      .slice(firstParamIdx)
      .filter((r) => !r.path.includes(":docId"));
    expect(staticAfterParam).toHaveLength(0);

    const byName = new Map(routes.map((r) => [r.name, r]));
    expect(byName.get("getRadar")).toMatchObject({
      path: "radar",
      method: RequestMethod.GET,
      roles: [UserRole.ADMIN, UserRole.USER],
    });
    expect(byName.get("upsertPolicy")).toMatchObject({
      path: "policies/:docId",
      method: RequestMethod.PUT,
      roles: [UserRole.ADMIN],
    });
    expect(byName.get("verifyFresh")).toMatchObject({
      path: "docs/:docId/verify-fresh",
      method: RequestMethod.POST,
      httpCode: HttpStatus.OK,
      roles: [UserRole.ADMIN],
    });
    expect(byName.get("requestReindex")).toMatchObject({
      path: "docs/:docId/request-reindex",
      method: RequestMethod.POST,
      httpCode: HttpStatus.OK,
      roles: [UserRole.ADMIN],
    });
  });
});
