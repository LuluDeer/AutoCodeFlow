import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  PayloadTooLargeException,
  RequestMethod,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { randomUUID } from "node:crypto";
import {
  getMetadataArgsStorage,
  type DataSource,
  type QueryRunner,
  type Repository,
} from "typeorm";

import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { AppError } from "../../../../common/errors/app-error";
import { ErrorCode } from "../../../../common/errors/error-codes";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { AddOrchestrationBlackboard1790000000431 } from "../../../../migrations/1790000000431-AddOrchestrationBlackboard";
import type {
  AuditLogPayload,
  AuditService,
} from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import { BLACKBOARD_VALUE_MAX_BYTES } from "../blackboard-sanitizer.util";
import { OrchestrationBlackboardEntry } from "../entities/orchestration-blackboard-entry.entity";
import { OrchestrationBlackboardController } from "../orchestration-blackboard.controller";
import { OrchestrationBlackboardService } from "../orchestration-blackboard.service";

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const MISSING_RUN_ID = "99999999-9999-4999-8999-999999999999";
const GRAPH_ID = "22222222-2222-4222-8222-222222222222";
const OWNER_EMPLOYEE_ID = "33333333-3333-4333-8333-333333333333";
const REVIEWER_EMPLOYEE_ID = "44444444-4444-4444-8444-444444444444";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@corp.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const CREATOR_USER: AuthUser = {
  id: 42,
  username: "alice",
  email: "alice@corp.local",
  role: UserRole.USER,
  isActive: true,
};

const NODE_OWNER_USER: AuthUser = {
  id: 55,
  username: "bob",
  email: "bob@corp.local",
  role: UserRole.USER,
  isActive: true,
};

const GRANT_USER: AuthUser = {
  id: 77,
  username: "carol",
  email: "carol@corp.local",
  role: UserRole.USER,
  isActive: true,
};

const OUTSIDER_USER: AuthUser = {
  id: 99,
  username: "mallory",
  email: "mallory@corp.local",
  role: UserRole.USER,
  isActive: true,
};

interface InMemoryHarnessOptions {
  simulateConcurrentUpdateRace?: boolean;
  simulateConcurrentInsertRace?: boolean;
}

function createHarness(options: InMemoryHarnessOptions = {}) {
  const entries = new Map<string, OrchestrationBlackboardEntry>();
  const auditLogs: AuditLogPayload[] = [];
  let updateRaceArmed = options.simulateConcurrentUpdateRace === true;
  let insertRaceArmed = options.simulateConcurrentInsertRace === true;

  const entryRepo = {
    create(
      partial: Partial<OrchestrationBlackboardEntry>,
    ): OrchestrationBlackboardEntry {
      const now = new Date();
      return {
        id: partial.id ?? randomUUID(),
        runId: partial.runId ?? RUN_ID,
        entryKey: partial.entryKey ?? "",
        entryKind: partial.entryKind ?? "fact",
        version: partial.version ?? 1,
        valueJson: partial.valueJson ?? {},
        summary: partial.summary ?? null,
        producerNodeKey: partial.producerNodeKey ?? null,
        producerEmployeeId: partial.producerEmployeeId ?? null,
        reviewVerdict: partial.reviewVerdict ?? null,
        confidence: partial.confidence ?? null,
        updatedBy: partial.updatedBy ?? null,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
      };
    },
    async insert(entity: OrchestrationBlackboardEntry) {
      if (insertRaceArmed) {
        insertRaceArmed = false;
        const dup = Object.assign(
          new Error("duplicate key value violates unique constraint"),
          {
            code: "23505",
          },
        );
        throw dup;
      }
      for (const existing of entries.values()) {
        if (
          existing.runId === entity.runId &&
          existing.entryKey === entity.entryKey
        ) {
          const dup = Object.assign(
            new Error("duplicate key value violates unique constraint"),
            {
              code: "23505",
            },
          );
          throw dup;
        }
      }
      entries.set(entity.id, { ...entity });
      return { identifiers: [{ id: entity.id }] };
    },
    async findOne(opts: {
      where: Partial<OrchestrationBlackboardEntry>;
    }): Promise<OrchestrationBlackboardEntry | null> {
      for (const row of entries.values()) {
        const matched = Object.entries(opts.where).every(
          ([k, v]) => (row as unknown as Record<string, unknown>)[k] === v,
        );
        if (matched) return { ...row };
      }
      return null;
    },
    async find(opts: {
      where?: Partial<OrchestrationBlackboardEntry>;
      order?: Record<string, "ASC" | "DESC">;
    }): Promise<OrchestrationBlackboardEntry[]> {
      const list = Array.from(entries.values())
        .filter((row) =>
          Object.entries(opts.where ?? {}).every(
            ([k, v]) => (row as unknown as Record<string, unknown>)[k] === v,
          ),
        )
        .map((row) => ({ ...row }));
      list.sort((a, b) => a.entryKey.localeCompare(b.entryKey));
      return list;
    },
    async update(
      criteria: { id: string; version?: number },
      patch: Partial<OrchestrationBlackboardEntry>,
    ): Promise<{ affected: number }> {
      if (updateRaceArmed) {
        updateRaceArmed = false;
        const current = entries.get(criteria.id);
        if (current) {
          entries.set(criteria.id, {
            ...current,
            version: current.version + 1,
          });
        }
        return { affected: 0 };
      }
      const existing = entries.get(criteria.id);
      if (!existing) return { affected: 0 };
      if (
        criteria.version !== undefined &&
        existing.version !== criteria.version
      ) {
        return { affected: 0 };
      }
      entries.set(criteria.id, {
        ...existing,
        ...patch,
      });
      return { affected: 1 };
    },
    async delete(criteria: { id: string }): Promise<{ affected: number }> {
      const existed = entries.delete(criteria.id);
      return { affected: existed ? 1 : 0 };
    },
  } as unknown as Repository<OrchestrationBlackboardEntry>;

  const dataSource = {
    async query(sql: string, params: unknown[] = []): Promise<unknown[]> {
      if (sql.includes('FROM "orchestration_run"')) {
        const [runId] = params;
        if (runId !== RUN_ID) return [];
        return [
          {
            id: RUN_ID,
            graph_id: GRAPH_ID,
            state: "running",
            graph_created_by: CREATOR_USER.id,
            graph_owner_employee_id: OWNER_EMPLOYEE_ID,
          },
        ];
      }
      if (sql.includes('FROM "employee_grant"')) {
        const [, userId] = params;
        return userId === GRANT_USER.id ? [{ allowed: 1 }] : [];
      }
      if (sql.includes('FROM "orchestration_node_run"')) {
        const [, userId] = params;
        return userId === NODE_OWNER_USER.id ? [{ allowed: 1 }] : [];
      }
      return [];
    },
  } as unknown as DataSource;

  const auditService = {
    async log(payload: AuditLogPayload): Promise<void> {
      auditLogs.push(payload);
    },
  } as unknown as AuditService;

  const service = new OrchestrationBlackboardService(
    entryRepo,
    dataSource,
    auditService,
  );
  const controller = new OrchestrationBlackboardController(service);

  return { service, controller, entries, auditLogs };
}

describe("OrchestrationBlackboardService & Controller", () => {
  describe("Migration 1790000000431 & Entity index hygiene", () => {
    it("declares symmetric up/down DDL with integer updated_by and unique (run_id, entry_key) index", async () => {
      const migration = new AddOrchestrationBlackboard1790000000431();
      const upSql: string[] = [];
      const downSql: string[] = [];
      const runner = (bucket: string[]) =>
        ({
          async query(sql: string) {
            bucket.push(sql);
          },
        }) as unknown as QueryRunner;

      await migration.up(runner(upSql));
      await migration.down(runner(downSql));

      const createTable = upSql[0] ?? "";
      expect(createTable).toContain(
        'CREATE TABLE IF NOT EXISTS "orchestration_blackboard_entries"',
      );
      expect(createTable).toContain('"updated_by" integer NULL');
      expect(createTable).not.toMatch(/"updated_by"\s+uuid/i);
      expect(
        upSql.some(
          (sql) =>
            sql.includes(
              'CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_blackboard_run_key"',
            ) && sql.includes('("run_id", "entry_key")'),
        ),
      ).toBe(true);
      expect(upSql.some((sql) => /CONCURRENTLY/i.test(sql))).toBe(false);

      expect(downSql).toHaveLength(4);
      expect(downSql[0]).toContain(
        'DROP INDEX IF EXISTS "idx_orch_blackboard_run_verdict"',
      );
      expect(downSql[1]).toContain(
        'DROP INDEX IF EXISTS "idx_orch_blackboard_run_kind"',
      );
      expect(downSql[2]).toContain(
        'DROP INDEX IF EXISTS "uq_orch_blackboard_run_key"',
      );
      expect(downSql[3]).toContain(
        'DROP TABLE IF EXISTS "orchestration_blackboard_entries"',
      );
    });

    it("does not attach @Index or @Unique decorators directly on the entity", () => {
      const storage = getMetadataArgsStorage();
      const entityIndexes = storage.indices.filter(
        (idx) => idx.target === OrchestrationBlackboardEntry,
      );
      const entityUniques = storage.uniques.filter(
        (uq) => uq.target === OrchestrationBlackboardEntry,
      );
      expect(entityIndexes).toEqual([]);
      expect(entityUniques).toEqual([]);
    });
  });

  describe("Optimistic concurrency control (expectedVersion)", () => {
    it("supports create with expectedVersion=0, CAS increment, and returns 409 Conflict on mismatch", async () => {
      const { service, auditLogs } = createHarness();

      const v1 = await service.upsertEntry(
        RUN_ID,
        "arch.plan",
        {
          entryKind: "decision",
          valueJson: { strategy: "blue-green", steps: 3 },
          summary: "Initial rollout plan",
          producerNodeKey: "architect",
          producerEmployeeId: OWNER_EMPLOYEE_ID,
          confidence: 0.875,
          expectedVersion: 0,
        },
        CREATOR_USER,
      );
      expect(v1.version).toBe(1);
      expect(v1.updatedBy).toBe(CREATOR_USER.id);
      expect(v1.confidence).toBe(0.875);

      // Concurrent creator asserting expectedVersion=0 gets 409 Conflict.
      await expect(
        service.upsertEntry(
          RUN_ID,
          "arch.plan",
          {
            entryKind: "decision",
            valueJson: { strategy: "canary" },
            expectedVersion: 0,
          },
          ADMIN_USER,
        ),
      ).rejects.toThrow(ConflictException);

      // Valid CAS update with expectedVersion=1 bumps to version 2.
      const v2 = await service.upsertEntry(
        RUN_ID,
        "arch.plan",
        {
          valueJson: { strategy: "canary", steps: 4 },
          summary: "Revised to canary",
          expectedVersion: 1,
        },
        ADMIN_USER,
      );
      expect(v2.version).toBe(2);
      expect(v2.entryKind).toBe("decision");
      expect(v2.updatedBy).toBe(ADMIN_USER.id);

      // Stale agent still passing expectedVersion=1 gets 409 Conflict and does not clobber v2.
      await expect(
        service.upsertEntry(
          RUN_ID,
          "arch.plan",
          {
            valueJson: { strategy: "stale-overwrite" },
            expectedVersion: 1,
          },
          CREATOR_USER,
        ),
      ).rejects.toThrow(ConflictException);

      const persisted = await service.getEntry(RUN_ID, "arch.plan", ADMIN_USER);
      expect(persisted.version).toBe(2);
      expect(persisted.valueJson).toEqual({ strategy: "canary", steps: 4 });
      expect(
        auditLogs.filter((l) => l.action === "orchestration.blackboard.upsert"),
      ).toHaveLength(2);
    });

    it("rejects expectedVersion>=1 when key does not exist yet with 409 Conflict", async () => {
      const { service } = createHarness();

      await expect(
        service.upsertEntry(
          RUN_ID,
          "missing.key",
          { valueJson: { ok: true }, expectedVersion: 1 },
          ADMIN_USER,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it("throws 409 Conflict when conditional update loses a concurrent write race", async () => {
      const { service } = createHarness({ simulateConcurrentUpdateRace: true });

      await service.upsertEntry(
        RUN_ID,
        "shared.fact",
        { valueJson: { count: 1 } },
        ADMIN_USER,
      );

      await expect(
        service.upsertEntry(
          RUN_ID,
          "shared.fact",
          { valueJson: { count: 2 }, expectedVersion: 1 },
          ADMIN_USER,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it("throws 409 Conflict when expectedVersion=0 hits a concurrent unique violation", async () => {
      const { service } = createHarness({ simulateConcurrentInsertRace: true });

      await expect(
        service.upsertEntry(
          RUN_ID,
          "raced.key",
          { valueJson: { ok: true }, expectedVersion: 0 },
          ADMIN_USER,
        ),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe("32 KiB UTF-8 payload cap", () => {
    it("accepts a payload at exactly 32 KiB and rejects > 32 KiB (ASCII and multi-byte UTF-8)", async () => {
      const { service } = createHarness();

      // Exact 32,768-byte JSON: `{"d":"` (6) + 32,760 'a' + `"}` (2) = 32,768 bytes.
      const exactPayload = { d: "a".repeat(BLACKBOARD_VALUE_MAX_BYTES - 8) };
      expect(Buffer.byteLength(JSON.stringify(exactPayload), "utf8")).toBe(
        BLACKBOARD_VALUE_MAX_BYTES,
      );

      const saved = await service.upsertEntry(
        RUN_ID,
        "size.exact",
        { valueJson: exactPayload },
        ADMIN_USER,
      );
      expect(saved.version).toBe(1);

      // 32,769 bytes ASCII -> 413 PayloadTooLargeException.
      const overAscii = { d: "a".repeat(BLACKBOARD_VALUE_MAX_BYTES - 7) };
      await expect(
        service.upsertEntry(
          RUN_ID,
          "size.over.ascii",
          { valueJson: overAscii },
          ADMIN_USER,
        ),
      ).rejects.toThrow(PayloadTooLargeException);

      // Multi-byte UTF-8: 12,000 CJK chars = 36,000 bytes > 32,768 even though char length < 32,768.
      const overUtf8 = { d: "汉".repeat(12_000) };
      expect(overUtf8.d.length).toBeLessThan(BLACKBOARD_VALUE_MAX_BYTES);
      expect(
        Buffer.byteLength(JSON.stringify(overUtf8), "utf8"),
      ).toBeGreaterThan(BLACKBOARD_VALUE_MAX_BYTES);
      await expect(
        service.upsertEntry(
          RUN_ID,
          "size.over.utf8",
          { valueJson: overUtf8 },
          ADMIN_USER,
        ),
      ).rejects.toThrow(PayloadTooLargeException);

      // Non-plain-object array valueJson -> 400 BadRequestException.
      await expect(
        service.upsertEntry(
          RUN_ID,
          "size.invalid",
          {
            valueJson: ["not", "an", "object"] as unknown as Record<
              string,
              unknown
            >,
          },
          ADMIN_USER,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("Secret scrubbing via RuntimeSecretScrubber", () => {
    it("scrubs secrets from valueJson, nested fields, and summary while preserving benign token counts", async () => {
      const { service, auditLogs } = createHarness();
      const dynamicApiKey = "mySuperSecretInternalKey9876";
      const fakeOpenAiKey = "sk-live-abcdef1234567890abcd";
      const fakeBearer =
        "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0MiJ9.sig1234567890";
      const fakeDsn = "postgres://svc:topSecretPass@db.internal:5432/app";

      const saved = await service.upsertEntry(
        RUN_ID,
        "findings.security",
        {
          entryKind: "fact",
          valueJson: {
            apiKey: dynamicApiKey,
            tokenCount: 512,
            nested: {
              header: `Authorization: ${fakeBearer}`,
              dsn: fakeDsn,
              notes: [`Leaked key ${fakeOpenAiKey}`],
            },
          },
          summary: `Checked tokens=512; saw ${dynamicApiKey} and ${fakeOpenAiKey} with ${fakeBearer}`,
          producerNodeKey: "sec-scanner",
        },
        ADMIN_USER,
      );

      expect(saved.valueJson.apiKey).toBe("[REDACTED]");
      expect(saved.valueJson.tokenCount).toBe(512);
      const serialized = JSON.stringify(saved.valueJson);
      expect(serialized).not.toContain(dynamicApiKey);
      expect(serialized).not.toContain(fakeOpenAiKey);
      expect(serialized).not.toContain("eyJhbGciOiJIUzI1NiJ9");
      expect(serialized).not.toContain("topSecretPass");

      expect(saved.summary).toBeTruthy();
      expect(saved.summary).toContain("tokens=512");
      expect(saved.summary).not.toContain(dynamicApiKey);
      expect(saved.summary).not.toContain(fakeOpenAiKey);
      expect(saved.summary).not.toContain("eyJhbGciOiJIUzI1NiJ9");

      // Audit detail also never contains secret values.
      const auditSerialized = JSON.stringify(auditLogs);
      expect(auditSerialized).not.toContain(dynamicApiKey);
      expect(auditSerialized).not.toContain(fakeOpenAiKey);
      expect(auditSerialized).not.toContain("topSecretPass");
    });
  });

  describe("Structured peer-review consensus rollup (summary)", () => {
    it("computes counts by kind, verdict tallies, ordered blockers, and readyForMerge transitions", async () => {
      const { service } = createHarness();

      // 1. Empty blackboard -> not ready for merge.
      const emptySummary = await service.getSummary(RUN_ID, ADMIN_USER);
      expect(emptySummary).toEqual({
        runId: RUN_ID,
        total: 0,
        byKind: {
          fact: 0,
          hypothesis: 0,
          artifact_ref: 0,
          decision: 0,
          review_verdict: 0,
        },
        verdicts: {
          approve: 0,
          request_changes: 0,
          escalate: 0,
        },
        readyForMerge: false,
        blockers: [],
      });

      // 2. Facts & artifacts without any approval -> still not ready.
      await service.upsertEntry(
        RUN_ID,
        "fact.latency",
        {
          entryKind: "fact",
          valueJson: { p99Ms: 140 },
          summary: "p99 latency 140ms",
        },
        CREATOR_USER,
      );
      await service.upsertEntry(
        RUN_ID,
        "artifact.patch",
        { entryKind: "artifact_ref", valueJson: { path: "diff.patch" } },
        CREATOR_USER,
      );
      const noVerdictsSummary = await service.getSummary(RUN_ID, CREATOR_USER);
      expect(noVerdictsSummary.total).toBe(2);
      expect(noVerdictsSummary.byKind.fact).toBe(1);
      expect(noVerdictsSummary.byKind.artifact_ref).toBe(1);
      expect(noVerdictsSummary.readyForMerge).toBe(false);

      // 3. Mixed peer reviews: 1 approve, 1 request_changes, 1 escalate -> blocked, escalate sorted first.
      await service.upsertEntry(
        RUN_ID,
        "review.arch",
        {
          entryKind: "review_verdict",
          reviewVerdict: "approve",
          summary: "Architecture looks clean",
          producerNodeKey: "reviewer-arch",
          producerEmployeeId: OWNER_EMPLOYEE_ID,
        },
        CREATOR_USER,
      );
      await service.upsertEntry(
        RUN_ID,
        "review.tests",
        {
          entryKind: "review_verdict",
          reviewVerdict: "request_changes",
          summary: "Add 409 conflict test case",
          producerNodeKey: "reviewer-qa",
          producerEmployeeId: REVIEWER_EMPLOYEE_ID,
        },
        NODE_OWNER_USER,
      );
      await service.upsertEntry(
        RUN_ID,
        "review.security",
        {
          entryKind: "review_verdict",
          reviewVerdict: "escalate",
          summary: "Needs security sign-off on outbound webhook",
          producerNodeKey: "reviewer-sec",
          producerEmployeeId: REVIEWER_EMPLOYEE_ID,
        },
        ADMIN_USER,
      );

      const blockedSummary = await service.getSummary(RUN_ID, ADMIN_USER);
      expect(blockedSummary.total).toBe(5);
      expect(blockedSummary.byKind).toEqual({
        fact: 1,
        hypothesis: 0,
        artifact_ref: 1,
        decision: 0,
        review_verdict: 3,
      });
      expect(blockedSummary.verdicts).toEqual({
        approve: 1,
        request_changes: 1,
        escalate: 1,
      });
      expect(blockedSummary.readyForMerge).toBe(false);
      expect(
        blockedSummary.blockers.map((b) => [b.entryKey, b.reviewVerdict]),
      ).toEqual([
        ["review.security", "escalate"],
        ["review.tests", "request_changes"],
      ]);

      // 4. Both blockers resolve to approve with expectedVersion=1 -> readyForMerge flips to true.
      await service.upsertEntry(
        RUN_ID,
        "review.tests",
        {
          reviewVerdict: "approve",
          summary: "Tests added",
          expectedVersion: 1,
        },
        NODE_OWNER_USER,
      );
      await service.upsertEntry(
        RUN_ID,
        "review.security",
        {
          reviewVerdict: "approve",
          summary: "Security approved",
          expectedVersion: 1,
        },
        ADMIN_USER,
      );

      const readySummary = await service.getSummary(RUN_ID, CREATOR_USER);
      expect(readySummary.verdicts).toEqual({
        approve: 3,
        request_changes: 0,
        escalate: 0,
      });
      expect(readySummary.blockers).toEqual([]);
      expect(readySummary.readyForMerge).toBe(true);
    });
  });

  describe("Run existence, caller access control, and ADMIN delete audit", () => {
    it("throws ORCH_RUN_NOT_FOUND (404) for unknown runs and 403 for unauthorized callers", async () => {
      const { service } = createHarness();

      try {
        await service.listEntries(MISSING_RUN_ID, {}, ADMIN_USER);
        fail("Expected NotFoundException(ORCH_RUN_NOT_FOUND)");
      } catch (err) {
        expect(err).toBeInstanceOf(NotFoundException);
        expect((err as AppError).errorCode).toBe(ErrorCode.ORCH_RUN_NOT_FOUND);
        expect((err as AppError).getStatus()).toBe(404);
      }

      await expect(
        service.listEntries(RUN_ID, {}, OUTSIDER_USER),
      ).rejects.toThrow(ForbiddenException);
      await expect(service.getSummary(RUN_ID, OUTSIDER_USER)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(
        service.upsertEntry(RUN_ID, "k", { valueJson: {} }, OUTSIDER_USER),
      ).rejects.toThrow(ForbiddenException);
    });

    it("allows employee_grant-only USER to read list/summary (200) but denies PUT /:key writes with 403", async () => {
      const { controller, entries, auditLogs } = createHarness();

      // Seed an entry by the graph creator
      await controller.upsert(
        RUN_ID,
        "review.gate",
        {
          entryKind: "review_verdict",
          reviewVerdict: "request_changes",
          valueJson: { notes: "Pending security sign-off" },
          summary: "Blocked pending review",
        },
        CREATOR_USER,
      );

      // employee_grant-only USER can read list & summary cleanly
      const listRes = await controller.list(RUN_ID, {}, GRANT_USER);
      expect(listRes.total).toBe(1);
      expect(listRes.items[0].entryKey).toBe("review.gate");

      const summaryRes = await controller.summary(RUN_ID, GRANT_USER);
      expect(summaryRes.readyForMerge).toBe(false);
      expect(summaryRes.verdicts.request_changes).toBe(1);

      // employee_grant-only USER MUST be denied (403) when trying to overwrite or forge approval via PUT /:key
      await expect(
        controller.upsert(
          RUN_ID,
          "review.gate",
          {
            entryKind: "review_verdict",
            reviewVerdict: "approve",
            valueJson: { forged: true },
          },
          GRANT_USER,
        ),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        controller.upsert(
          RUN_ID,
          "forged.approval",
          {
            entryKind: "review_verdict",
            reviewVerdict: "approve",
            valueJson: { forged: true },
          },
          GRANT_USER,
        ),
      ).rejects.toThrow(ForbiddenException);

      // Verify state was NOT mutated and no forged audit entry was recorded
      expect(entries.size).toBe(1);
      const afterSummary = await controller.summary(RUN_ID, GRANT_USER);
      expect(afterSummary.readyForMerge).toBe(false);
      expect(afterSummary.verdicts.approve).toBe(0);
      expect(auditLogs.filter((l) => l.userId === GRANT_USER.id)).toHaveLength(
        0,
      );
    });

    it("enforces ADMIN-only delete, returns { deleted: true, key }, and records audit log", async () => {
      const { service, auditLogs } = createHarness();

      await service.upsertEntry(
        RUN_ID,
        "temp.note",
        { valueJson: { draft: true } },
        CREATOR_USER,
      );

      await expect(
        service.deleteEntry(RUN_ID, "temp.note", CREATOR_USER),
      ).rejects.toThrow(ForbiddenException);

      const deleted = await service.deleteEntry(
        RUN_ID,
        "temp.note",
        ADMIN_USER,
      );
      expect(deleted).toEqual({ deleted: true, key: "temp.note" });

      const deleteAudit = auditLogs.find(
        (entry) => entry.action === "orchestration.blackboard.delete",
      );
      expect(deleteAudit).toMatchObject({
        userId: ADMIN_USER.id,
        username: ADMIN_USER.username,
        action: "orchestration.blackboard.delete",
        resource: "orchestration_blackboard",
        resourceId: `${RUN_ID}:temp.note`,
        result: "success",
      });

      await expect(
        service.deleteEntry(RUN_ID, "temp.note", ADMIN_USER),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe("Controller route order and guard/role metadata", () => {
    it("declares static route 'summary' strictly before ':key' routes and uses strict @Roles without @WriteGuard", () => {
      const controllerPath = Reflect.getMetadata(
        PATH_METADATA,
        OrchestrationBlackboardController,
      ) as string;
      expect(controllerPath).toBe("orchestrations/runs/:runId/blackboard");

      const classGuards = Reflect.getMetadata(
        GUARDS_METADATA,
        OrchestrationBlackboardController,
      ) as unknown[];
      expect(classGuards).toContain(JwtAuthGuard);

      const proto =
        OrchestrationBlackboardController.prototype as unknown as Record<
          string,
          unknown
        >;
      const routes: Array<{
        handlerName: string;
        method: RequestMethod;
        path: string;
        roles: UserRole[] | undefined;
        writeGuard: unknown;
        isPublic: unknown;
      }> = [];

      for (const prop of Object.getOwnPropertyNames(proto)) {
        if (prop === "constructor") continue;
        const fn = proto[prop];
        if (typeof fn !== "function") continue;
        const method = Reflect.getMetadata(METHOD_METADATA, fn) as
          RequestMethod | undefined;
        if (method === undefined) continue;
        routes.push({
          handlerName: prop,
          method,
          path: Reflect.getMetadata(PATH_METADATA, fn) as string,
          roles: Reflect.getMetadata(ROLES_KEY, fn) as UserRole[] | undefined,
          writeGuard: Reflect.getMetadata(WRITE_GUARD_KEY, fn),
          isPublic: Reflect.getMetadata(IS_PUBLIC_KEY, fn),
        });
      }

      const summaryIdx = routes.findIndex((r) => r.path === "summary");
      const firstParamIdx = routes.findIndex((r) => r.path.includes(":key"));
      expect(summaryIdx).toBeGreaterThanOrEqual(0);
      expect(firstParamIdx).toBeGreaterThan(summaryIdx);

      // Every route uses strict @Roles and never combines @WriteGuard or @Public.
      expect(routes).toHaveLength(4);
      for (const route of routes) {
        expect(route.roles && route.roles.length > 0).toBe(true);
        expect(route.writeGuard).toBeUndefined();
        expect(route.isPublic).toBeUndefined();
      }

      const byName = Object.fromEntries(routes.map((r) => [r.handlerName, r]));
      expect(byName.list.method).toBe(RequestMethod.GET);
      expect(byName.list.roles).toEqual([UserRole.ADMIN, UserRole.USER]);
      expect(byName.summary.method).toBe(RequestMethod.GET);
      expect(byName.summary.roles).toEqual([UserRole.ADMIN, UserRole.USER]);
      expect(byName.upsert.method).toBe(RequestMethod.PUT);
      expect(byName.upsert.roles).toEqual([UserRole.ADMIN, UserRole.USER]);
      expect(byName.remove.method).toBe(RequestMethod.DELETE);
      expect(byName.remove.roles).toEqual([UserRole.ADMIN]);
    });

    it("delegates list, summary, upsert, and remove through controller cleanly", async () => {
      const { controller } = createHarness();

      const created = await controller.upsert(
        RUN_ID,
        "review.final",
        {
          entryKind: "review_verdict",
          reviewVerdict: "approve",
          valueJson: { checksPassed: true },
          summary: "All checks green",
        },
        CREATOR_USER,
      );
      expect(created.entryKey).toBe("review.final");
      expect(created.version).toBe(1);

      const listRes = await controller.list(
        RUN_ID,
        { entryKind: "review_verdict" },
        CREATOR_USER,
      );
      expect(listRes.runId).toBe(RUN_ID);
      expect(listRes.total).toBe(1);
      expect(listRes.items[0].entryKey).toBe("review.final");

      const summaryRes = await controller.summary(RUN_ID, CREATOR_USER);
      expect(summaryRes.readyForMerge).toBe(true);
      expect(summaryRes.verdicts.approve).toBe(1);

      const delRes = await controller.remove(
        RUN_ID,
        "review.final",
        ADMIN_USER,
      );
      expect(delRes).toEqual({ deleted: true, key: "review.final" });
    });
  });
});
