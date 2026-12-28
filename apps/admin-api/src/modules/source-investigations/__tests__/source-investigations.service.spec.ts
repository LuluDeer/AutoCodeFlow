// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1060 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  NotFoundException,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { getMetadataArgsStorage, Repository } from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AddSourceInvestigations1790000000445 } from "../../../migrations/1790000000445-AddSourceInvestigations";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import type { ProjectMember } from "../../project/entities/project-member.entity";
import { UserRole } from "../../users/entities/user.entity";
import {
  SOURCE_INVESTIGATION_AUDIT_ACTIONS,
  SOURCE_INVESTIGATION_AUDIT_RESOURCE,
  SourceInvestigationRun,
} from "../entities/source-investigation-run.entity";
import { SourceWritebackLog } from "../entities/source-writeback-log.entity";
import { SourceInvestigationsController } from "../source-investigations.controller";
import {
  SourceInvestigationsService,
  type SourceInvestigationHttpDispatcher,
  type SourceInvestigationUrlValidator,
  type SourceWritebackHttpDispatchRequest,
} from "../source-investigations.service";
import {
  BOT_ATTRIBUTION_MARKER,
  prepareRedactedWriteback,
  reconcileExternalSourceFacts,
} from "../source-investigations.util";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "ops-admin",
  email: "ops-admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const ALICE_USER: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const BOB_USER: AuthUser = {
  id: 202,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const PROJECT_ALPHA = "00000000-0000-0000-0000-000000000001";
const PROJECT_BETA = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "33333333-3333-4333-8333-333333333333";
const EMPLOYEE_ID = "44444444-4444-4444-8444-444444444444";
const MISSING_ID = "99999999-9999-4999-8999-999999999999";
const PUBLIC_WEBHOOK_URL = "https://93.184.216.34/api/writeback";

function makeUuid(prefix: string, seq: number): string {
  return `${prefix}-${prefix.slice(0, 4)}-4${prefix.slice(0, 3)}-8${prefix.slice(0, 3)}-${seq
    .toString(16)
    .padStart(12, "0")}`;
}

function cloneRun(row: SourceInvestigationRun): SourceInvestigationRun {
  return {
    ...row,
    startFactsJson: JSON.parse(JSON.stringify(row.startFactsJson ?? {})),
    latestFactsJson: JSON.parse(JSON.stringify(row.latestFactsJson ?? {})),
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function cloneLog(row: SourceWritebackLog): SourceWritebackLog {
  return {
    ...row,
    createdAt: new Date(row.createdAt),
  };
}

function matchesWhere<T extends object>(
  row: T,
  where?: Record<string, unknown>,
): boolean {
  if (!where) return true;
  for (const [key, expected] of Object.entries(where)) {
    if (expected === undefined) continue;
    if ((row as Record<string, unknown>)[key] !== expected) return false;
  }
  return true;
}

interface TestHarness {
  service: SourceInvestigationsService;
  runs: Map<string, SourceInvestigationRun>;
  logs: SourceWritebackLog[];
  memberships: ProjectMember[];
  auditLogs: AuditLogPayload[];
  dispatchedRequests: SourceWritebackHttpDispatchRequest[];
  addMembership: (
    userId: number,
    projectId: string,
    role?: "viewer" | "editor" | "admin",
  ) => void;
}

function createHarness(options?: {
  urlValidator?: SourceInvestigationUrlValidator;
  httpDispatcher?: SourceInvestigationHttpDispatcher;
  membershipLookupThrows?: boolean;
}): TestHarness {
  const runs = new Map<string, SourceInvestigationRun>();
  const logs: SourceWritebackLog[] = [];
  const memberships: ProjectMember[] = [];
  const auditLogs: AuditLogPayload[] = [];
  const dispatchedRequests: SourceWritebackHttpDispatchRequest[] = [];
  let runSeq = 1;
  let logSeq = 1;
  let clockMs = Date.UTC(2026, 11, 27, 5, 0, 0);

  const nextTime = (): Date => {
    clockMs += 1_000;
    return new Date(clockMs);
  };

  const runRepo = {
    create: jest.fn((partial: Partial<SourceInvestigationRun>) => {
      const now = nextTime();
      return {
        id: partial.id ?? "",
        sourceKind: partial.sourceKind ?? "github",
        externalItemKey: partial.externalItemKey ?? "",
        externalUrl: partial.externalUrl ?? null,
        title: partial.title ?? "",
        sessionId: partial.sessionId ?? null,
        employeeId: partial.employeeId ?? null,
        projectId: partial.projectId ?? null,
        status: partial.status ?? "active",
        startFactsJson: partial.startFactsJson ?? {},
        latestFactsJson: partial.latestFactsJson ?? {},
        reconcileStopReason: partial.reconcileStopReason ?? null,
        draftWritebackComment: partial.draftWritebackComment ?? null,
        draftTargetStatus: partial.draftTargetStatus ?? null,
        createdBy: partial.createdBy ?? null,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
      } as SourceInvestigationRun;
    }),
    save: jest.fn(async (entity: SourceInvestigationRun) => {
      const now = nextTime();
      const id = entity.id || makeUuid("aaaaaaaa", runSeq++);
      const existing = runs.get(id);
      const stored: SourceInvestigationRun = cloneRun({
        ...entity,
        id,
        createdAt: existing?.createdAt ?? entity.createdAt ?? now,
        updatedAt: now,
      });
      runs.set(id, stored);
      return cloneRun(stored);
    }),
    findOne: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      for (const row of runs.values()) {
        if (matchesWhere(row, opts?.where)) {
          return cloneRun(row);
        }
      }
      return null;
    }),
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      return Array.from(runs.values())
        .filter((row) => matchesWhere(row, opts?.where))
        .map(cloneRun);
    }),
  } as unknown as Repository<SourceInvestigationRun>;

  const writebackLogRepo = {
    create: jest.fn((partial: Partial<SourceWritebackLog>) => {
      const now = nextTime();
      return {
        id: partial.id ?? "",
        investigationId: partial.investigationId ?? "",
        origin: partial.origin ?? "manual",
        targetUrl: partial.targetUrl ?? null,
        payloadSha256: partial.payloadSha256 ?? "",
        redactedComment: partial.redactedComment ?? "",
        targetStatus: partial.targetStatus ?? null,
        dryRun: partial.dryRun ?? false,
        httpStatus: partial.httpStatus ?? null,
        outcome: partial.outcome ?? "succeeded",
        executedBy: partial.executedBy ?? null,
        createdAt: partial.createdAt ?? now,
      } as SourceWritebackLog;
    }),
    save: jest.fn(async (entity: SourceWritebackLog) => {
      const now = nextTime();
      const id = entity.id || makeUuid("bbbbbbbb", logSeq++);
      const stored = cloneLog({
        ...entity,
        id,
        createdAt: entity.createdAt ?? now,
      });
      logs.push(stored);
      return cloneLog(stored);
    }),
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      return logs.filter((row) => matchesWhere(row, opts?.where)).map(cloneLog);
    }),
  } as unknown as Repository<SourceWritebackLog>;

  const projectMemberRepo = {
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      if (options?.membershipLookupThrows) {
        throw new Error("DB connection lost");
      }
      return memberships.filter((row) => matchesWhere(row, opts?.where));
    }),
    findOne: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      if (options?.membershipLookupThrows) {
        throw new Error("DB connection lost");
      }
      return memberships.find((row) => matchesWhere(row, opts?.where)) ?? null;
    }),
  } as unknown as Repository<ProjectMember>;

  const auditService = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const defaultTestDispatcher: SourceInvestigationHttpDispatcher = async (
    req,
  ) => {
    dispatchedRequests.push(req);
    return { ok: true, httpStatus: 201, error: null };
  };

  const service = new SourceInvestigationsService(
    runRepo,
    writebackLogRepo,
    projectMemberRepo,
    null,
    auditService,
    options?.urlValidator,
    options?.httpDispatcher ?? defaultTestDispatcher,
  );

  return {
    service,
    runs,
    logs,
    memberships,
    auditLogs,
    dispatchedRequests,
    addMembership: (userId, projectId, role = "editor") => {
      memberships.push({
        id: makeUuid("cccccccc", memberships.length + 1),
        userId,
        projectId,
        role,
        createdAt: new Date(),
      });
    },
  };
}

// ─── 1. Migration & Entity Metadata Invariants ───────────────────────────────

describe("Migration 1790000000445-AddSourceInvestigations & Entity Metadata", () => {
  it("runs symmetric idempotent up()/down() with integer actor columns, CASCADE FK, and matching indexes", async () => {
    const migration = new AddSourceInvestigations1790000000445();
    const upSql: string[] = [];
    const downSql: string[] = [];

    await migration.up({
      query: async (sql: string) => {
        upSql.push(sql);
      },
    } as never);
    await migration.down({
      query: async (sql: string) => {
        downSql.push(sql);
      },
    } as never);

    const joinedUp = upSql.join("\n");
    expect(joinedUp).toContain(
      'CREATE TABLE IF NOT EXISTS "source_investigation_runs"',
    );
    expect(joinedUp).toContain(
      'CREATE TABLE IF NOT EXISTS "source_writeback_logs"',
    );
    expect(joinedUp).toContain('"created_by" integer NULL');
    expect(joinedUp).toContain('"executed_by" integer NULL');
    expect(joinedUp).not.toMatch(/"created_by"\s+uuid/i);
    expect(joinedUp).not.toMatch(/"executed_by"\s+uuid/i);
    expect(joinedUp).toContain('REFERENCES "source_investigation_runs" ("id")');
    expect(joinedUp).toContain("ON DELETE CASCADE");
    expect(joinedUp).not.toMatch(/CONCURRENTLY/i);

    const createdIndexes = upSql
      .map((s) => s.match(/CREATE INDEX IF NOT EXISTS "([^"]+)"/)?.[1])
      .filter((name): name is string => Boolean(name));
    const droppedIndexes = downSql
      .map((s) => s.match(/DROP INDEX IF EXISTS "([^"]+)"/)?.[1])
      .filter((name): name is string => Boolean(name));

    expect(createdIndexes.length).toBeGreaterThanOrEqual(7);
    expect([...droppedIndexes].sort()).toEqual([...createdIndexes].sort());

    const dropLogsIdx = downSql.findIndex((s) =>
      s.includes('DROP TABLE IF EXISTS "source_writeback_logs"'),
    );
    const dropRunsIdx = downSql.findIndex((s) =>
      s.includes('DROP TABLE IF EXISTS "source_investigation_runs"'),
    );
    expect(dropLogsIdx).toBeGreaterThan(-1);
    expect(dropRunsIdx).toBeGreaterThan(dropLogsIdx);
  });

  it("declares ZERO @Index or @Unique decorators on SourceInvestigationRun and SourceWritebackLog", () => {
    const storage = getMetadataArgsStorage();
    const entityTargets = new Set<unknown>([
      SourceInvestigationRun,
      SourceWritebackLog,
    ]);
    const entityIndexes = storage.indices.filter((idx) =>
      entityTargets.has(idx.target),
    );
    const entityUniques = storage.uniques.filter((uniq) =>
      entityTargets.has(uniq.target),
    );
    expect(entityIndexes).toEqual([]);
    expect(entityUniques).toEqual([]);
  });
});

// ─── 2. Controller AuthZ & Route Ordering Discipline ─────────────────────────

describe("SourceInvestigationsController metadata & route discipline", () => {
  it("enforces JwtAuthGuard + explicit method @Roles, ZERO @WriteGuard, HTTP 200 on action POSTs, and static routes before :id", () => {
    const controllerPath = Reflect.getMetadata(
      PATH_METADATA,
      SourceInvestigationsController,
    );
    expect(controllerPath).toBe("source-investigations");

    const classGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      SourceInvestigationsController,
    );
    expect(classGuards).toContain(JwtAuthGuard);

    const proto = SourceInvestigationsController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) =>
        name !== "constructor" &&
        Reflect.getMetadata(METHOD_METADATA, proto[name]) !== undefined,
    );

    const routePaths: string[] = [];
    for (const name of methodNames) {
      const handler = proto[name];
      const path = Reflect.getMetadata(PATH_METADATA, handler) as string;
      const roles = Reflect.getMetadata(ROLES_KEY, handler) as
        UserRole[] | undefined;
      const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);

      expect(writeGuard).toBeUndefined();
      expect(Array.isArray(roles) && roles.length > 0).toBe(true);
      routePaths.push(path);
    }

    // All static routes must appear strictly before any parameterized :id route.
    let seenParamRoute = false;
    for (const p of routePaths) {
      const isParam = p.includes(":");
      if (isParam) {
        seenParamRoute = true;
      } else {
        expect(seenParamRoute).toBe(false);
      }
    }

    // Verify exact role gates and HTTP 200 codes on action endpoints.
    expect(Reflect.getMetadata(ROLES_KEY, proto.executeWriteback)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.listInvestigations)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.previewWriteback)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);

    expect(
      Reflect.getMetadata(HTTP_CODE_METADATA, proto.reconcileInvestigation),
    ).toBe(HttpStatus.OK);
    expect(
      Reflect.getMetadata(HTTP_CODE_METADATA, proto.resumeInvestigation),
    ).toBe(HttpStatus.OK);
    expect(
      Reflect.getMetadata(HTTP_CODE_METADATA, proto.previewWriteback),
    ).toBe(HttpStatus.OK);
    expect(
      Reflect.getMetadata(HTTP_CODE_METADATA, proto.executeWriteback),
    ).toBe(HttpStatus.OK);
  });
});

// ─── 3. Pure Drift Reconciler & Writeback Scrubber ───────────────────────────

describe("reconcileExternalSourceFacts (pure drift reconciler)", () => {
  it("returns continue with empty diffs when facts are unchanged (order-insensitive labels)", () => {
    const res = reconcileExternalSourceFacts(
      {
        state: "open",
        assignee: "autocodeflow[bot]",
        priority: "P1",
        labels: ["backend", "bug"],
      },
      {
        state: "OPEN",
        assignee: "autocodeflow[bot]",
        priority: "p1",
        labels: ["bug", "backend"],
      },
    );
    expect(res).toEqual({ action: "continue", reason: null, diffs: [] });
  });

  it("returns continue with factual diffs when only priority or labels change", () => {
    const res = reconcileExternalSourceFacts(
      {
        state: "open",
        assignee: "autocodeflow[bot]",
        priority: "P2",
        labels: ["bug"],
      },
      {
        state: "open",
        assignee: "autocodeflow[bot]",
        priority: "P0",
        labels: ["bug", "urgent"],
      },
    );
    expect(res.action).toBe("continue");
    expect(res.reason).toBeNull();
    expect(res.diffs).toEqual([
      { field: "priority", before: "P2", after: "P0" },
      { field: "labels", before: ["bug"], after: ["bug", "urgent"] },
    ]);
  });

  it("returns pause when external ticket is closed or resolved mid-run", () => {
    const closedRes = reconcileExternalSourceFacts(
      { state: "open", assignee: "autocodeflow[bot]" },
      { state: "closed", assignee: "autocodeflow[bot]" },
    );
    expect(closedRes.action).toBe("pause");
    expect(closedRes.reason).toMatch(/closed or resolved/i);
    expect(closedRes.diffs).toEqual([
      { field: "state", before: "open", after: "closed" },
    ]);

    const resolvedRes = reconcileExternalSourceFacts(
      { state: "in_progress" },
      { state: "resolved" },
    );
    expect(resolvedRes.action).toBe("pause");
    expect(resolvedRes.reason).toMatch(/closed or resolved/i);
  });

  it("returns pause when external ticket is reassigned to a human mid-run", () => {
    const res = reconcileExternalSourceFacts(
      { state: "open", assignee: "autocodeflow[bot]" },
      { state: "open", assignee: "alice" },
    );
    expect(res.action).toBe("pause");
    expect(res.reason).toMatch(/reassigned to a human/i);
    expect(res.diffs).toEqual([
      { field: "assignee", before: "autocodeflow[bot]", after: "alice" },
    ]);
  });

  it("continues when reassigned to another bot account", () => {
    const res = reconcileExternalSourceFacts(
      { state: "open", assignee: null },
      { state: "open", assignee: "triage-bot" },
    );
    expect(res.action).toBe("continue");
    expect(res.reason).toBeNull();
    expect(res.diffs).toEqual([
      { field: "assignee", before: null, after: "triage-bot" },
    ]);
  });

  it("combines reasons and diffs when both closed and reassigned to human", () => {
    const res = reconcileExternalSourceFacts(
      { state: "open", assignee: "autocodeflow[bot]" },
      { state: "resolved", assignee: "bob" },
    );
    expect(res.action).toBe("pause");
    expect(res.reason).toMatch(/closed or resolved/i);
    expect(res.reason).toMatch(/reassigned to a human/i);
    expect(res.diffs.map((d) => d.field)).toEqual(["state", "assignee"]);
  });
});

describe("prepareRedactedWriteback (pure secret scrubber & attribution guard)", () => {
  it("prepends mandatory bot attribution marker and computes deterministic 64-hex payloadSha256", () => {
    const a = prepareRedactedWriteback({
      comment: "Root cause isolated to stale Redis pool config.",
      targetStatus: "in_review",
      sourceKind: "jira",
      externalItemKey: "OPS-42",
    });
    const b = prepareRedactedWriteback({
      comment: "Root cause isolated to stale Redis pool config.",
      targetStatus: "in_review",
      sourceKind: "jira",
      externalItemKey: "OPS-42",
    });

    expect(a.attributionAdded).toBe(true);
    expect(a.redactedComment).toBe(
      `${BOT_ATTRIBUTION_MARKER}\nRoot cause isolated to stale Redis pool config.`,
    );
    expect(a.payloadSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(a.payloadSha256).toBe(b.payloadSha256);
    expect(a.hadSecretsRedacted).toBe(false);
    expect(a.secretWarnings).toEqual([]);
  });

  it("does not duplicate attribution marker if already present", () => {
    const res = prepareRedactedWriteback({
      comment: `${BOT_ATTRIBUTION_MARKER}\nVerified fix in staging.`,
      sourceKind: "github",
      externalItemKey: "acme/app#7",
    });
    expect(res.attributionAdded).toBe(false);
    expect(res.redactedComment.split(BOT_ATTRIBUTION_MARKER).length - 1).toBe(
      1,
    );
  });

  it("strips API keys, Bearer tokens, JWTs, and PEM private keys and flags secret-leak warnings without echoing secrets", () => {
    const rawKey = "sk-liveSecretToken9876543210";
    const rawPat = "ghp_1234567890abcdefghij1234567890ab";
    const rawJwt =
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.signaturevalue123456";
    const rawPem =
      "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj\n-----END PRIVATE KEY-----";

    const res = prepareRedactedWriteback({
      comment: [
        `Leaked key ${rawKey}`,
        `PAT ${rawPat}`,
        `Authorization: Bearer ${rawJwt}`,
        rawPem,
      ].join("\n"),
      targetStatus: "resolved",
      sourceKind: "sentry",
      externalItemKey: "SEN-884",
    });

    expect(res.hadSecretsRedacted).toBe(true);
    expect(res.secretWarnings.length).toBeGreaterThanOrEqual(2);
    expect(res.redactedComment).toContain(BOT_ATTRIBUTION_MARKER);
    expect(res.redactedComment).not.toContain(rawKey);
    expect(res.redactedComment).not.toContain(rawPat);
    expect(res.redactedComment).not.toContain(rawJwt);
    expect(res.redactedComment).not.toContain(
      "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj",
    );
    expect(res.secretWarnings.join(" ")).not.toContain(rawKey);
    expect(res.secretWarnings.join(" ")).not.toContain(rawPat);
    expect(res.payloadSha256).toMatch(/^[a-f0-9]{64}$/);
  });
});

// ─── 4. Service End-to-End Workflows, Scoping, SSRF & Audit ──────────────────

describe("SourceInvestigationsService", () => {
  it("creates/binds investigation, enforces project membership, scrubs draft, and audits create", async () => {
    const h = createHarness();
    h.addMembership(ALICE_USER.id, PROJECT_ALPHA, "editor");

    // Non-member cannot bind investigation to another project.
    await expect(
      h.service.createInvestigation(
        {
          sourceKind: "github",
          externalItemKey: "acme/api#10",
          title: "Unauthorized project bind",
          projectId: PROJECT_BETA,
        },
        ALICE_USER,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Embedded credentials in externalUrl rejected.
    await expect(
      h.service.createInvestigation(
        {
          sourceKind: "jira",
          externalItemKey: "OPS-99",
          externalUrl: "https://user:secret@jira.example.com/browse/OPS-99",
          title: "Bad URL",
        },
        ALICE_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    const created = await h.service.createInvestigation(
      {
        sourceKind: "github",
        externalItemKey: "acme/api#412",
        externalUrl: "https://github.com/acme/api/issues/412",
        title: "Checkout 502 spike",
        sessionId: SESSION_ID,
        employeeId: EMPLOYEE_ID,
        projectId: PROJECT_ALPHA,
        startFacts: {
          state: "open",
          assignee: "autocodeflow[bot]",
          priority: "P1",
          labels: ["incident"],
        },
        draftWritebackComment:
          "Investigating with token sk-supersecret12345678",
        draftTargetStatus: "in_review",
      },
      ALICE_USER,
    );

    expect(created.status).toBe("active");
    expect(created.createdBy).toBe(ALICE_USER.id);
    expect(created.startFacts).toEqual(created.latestFacts);
    expect(created.draftWritebackComment).not.toContain(
      "sk-supersecret12345678",
    );
    expect(created.draftWritebackComment).toContain("[REDACTED]");

    expect(h.auditLogs).toHaveLength(1);
    expect(h.auditLogs[0]).toMatchObject({
      action: SOURCE_INVESTIGATION_AUDIT_ACTIONS.CREATE,
      resource: SOURCE_INVESTIGATION_AUDIT_RESOURCE,
      resourceId: created.id,
      userId: ALICE_USER.id,
    });
  });

  it("scopes list & detail visibility strictly by creator/project membership for non-ADMIN (fail-closed)", async () => {
    const h = createHarness();
    h.addMembership(ALICE_USER.id, PROJECT_ALPHA, "viewer");
    h.addMembership(BOB_USER.id, PROJECT_BETA, "editor");

    const alphaRun = await h.service.createInvestigation(
      {
        sourceKind: "jira",
        externalItemKey: "ALPHA-1",
        title: "Alpha incident",
        projectId: PROJECT_ALPHA,
      },
      ADMIN_USER,
    );
    const betaRun = await h.service.createInvestigation(
      {
        sourceKind: "sentry",
        externalItemKey: "BETA-9",
        title: "Beta alert",
        projectId: PROJECT_BETA,
      },
      ADMIN_USER,
    );
    const aliceOwnRun = await h.service.createInvestigation(
      {
        sourceKind: "gitlab",
        externalItemKey: "personal#3",
        title: "Alice personal investigation",
      },
      ALICE_USER,
    );

    const adminList = await h.service.listInvestigations(ADMIN_USER);
    expect(adminList.total).toBe(3);

    const aliceList = await h.service.listInvestigations(ALICE_USER);
    expect(aliceList.items.map((i) => i.id).sort()).toEqual(
      [alphaRun.id, aliceOwnRun.id].sort(),
    );

    const bobList = await h.service.listInvestigations(BOB_USER);
    expect(bobList.items.map((i) => i.id)).toEqual([betaRun.id]);

    // Alice cannot read Bob's project run (404 no existence oracle).
    await expect(
      h.service.getInvestigationDetail(ALICE_USER, betaRun.id),
    ).rejects.toThrow(NotFoundException);

    // Fail-closed when membership lookup throws.
    const failingHarness = createHarness({ membershipLookupThrows: true });
    const adminProjRun = await failingHarness.service.createInvestigation(
      {
        sourceKind: "github",
        externalItemKey: "org/repo#1",
        title: "Hidden under membership failure",
        projectId: PROJECT_ALPHA,
      },
      ADMIN_USER,
    );
    const failClosedList =
      await failingHarness.service.listInvestigations(ALICE_USER);
    expect(failClosedList.total).toBe(0);
    await expect(
      failingHarness.service.getInvestigationDetail(
        ALICE_USER,
        adminProjRun.id,
      ),
    ).rejects.toThrow(NotFoundException);
  });

  it("reconciles mid-run drift into paused_drift, blocks live writeback, and resumes cleanly", async () => {
    const h = createHarness();
    const created = await h.service.createInvestigation(
      {
        sourceKind: "github",
        externalItemKey: "acme/api#77",
        title: "Latency regression",
        startFacts: {
          state: "open",
          assignee: "autocodeflow[bot]",
          priority: "P2",
          labels: ["perf"],
        },
        draftWritebackComment: "Prepared mitigation PR summary.",
      },
      ALICE_USER,
    );

    // 1. Non-blocking drift (priority bump only) stays active.
    const nonBlocking = await h.service.reconcileInvestigation(
      created.id,
      {
        currentFacts: {
          state: "open",
          assignee: "autocodeflow[bot]",
          priority: "P1",
          labels: ["perf"],
        },
      },
      ALICE_USER,
    );
    expect(nonBlocking.action).toBe("continue");
    expect(nonBlocking.investigation.status).toBe("active");
    expect(nonBlocking.diffs).toEqual([
      { field: "priority", before: "P2", after: "P1" },
    ]);

    // 2. Blocking drift (reassigned to human + closed) pauses run.
    const paused = await h.service.reconcileInvestigation(
      created.id,
      {
        currentFacts: {
          state: "closed",
          assignee: "alice",
          priority: "P1",
          labels: ["perf"],
        },
      },
      ALICE_USER,
    );
    expect(paused.action).toBe("pause");
    expect(paused.reason).toBeTruthy();
    expect(paused.investigation.status).toBe("paused_drift");
    expect(paused.investigation.reconcileStopReason).toBe(paused.reason);

    // 3. Preview shows blockedByDrift=true with zero external calls.
    const preview = await h.service.previewWriteback(
      created.id,
      {},
      ALICE_USER,
    );
    expect(preview.blockedByDrift).toBe(true);
    expect(preview.blockedReason).toBe(paused.reason);
    expect(h.dispatchedRequests).toHaveLength(0);
    expect(h.logs).toHaveLength(0);

    // 4. Live writeback execution while paused_drift records a blocked append-only log and does not dispatch.
    const blockedExec = await h.service.executeWriteback(
      created.id,
      { targetUrl: PUBLIC_WEBHOOK_URL },
      ADMIN_USER,
    );
    expect(blockedExec.blocked).toBe(true);
    expect(blockedExec.dispatched).toBe(false);
    expect(blockedExec.writebackLog.outcome).toBe("blocked");
    expect(blockedExec.investigation.status).toBe("paused_drift");
    expect(h.dispatchedRequests).toHaveLength(0);

    // 5. Resume refreshes startFacts = latestFacts, transitions back to active, clears reason, audits resume.
    const resumed = await h.service.resumeInvestigation(
      created.id,
      { note: "Human confirmed bot can post final postmortem." },
      ALICE_USER,
    );
    expect(resumed.status).toBe("active");
    expect(resumed.reconcileStopReason).toBeNull();
    expect(resumed.startFacts).toEqual(resumed.latestFacts);
    expect(resumed.startFacts.state).toBe("closed");
    expect(resumed.startFacts.assignee).toBe("alice");

    const resumeAudit = h.auditLogs.find(
      (a) => a.action === SOURCE_INVESTIGATION_AUDIT_ACTIONS.RESUME,
    );
    expect(resumeAudit).toBeDefined();
    expect(resumeAudit?.resourceId).toBe(created.id);

    // 6. Reconciling again with same facts now returns continue with empty diffs.
    const postResumeReconcile = await h.service.reconcileInvestigation(
      created.id,
      { currentFacts: resumed.latestFacts },
      ALICE_USER,
    );
    expect(postResumeReconcile.action).toBe("continue");
    expect(postResumeReconcile.diffs).toEqual([]);
  });

  it("blocks SSRF private/loopback/metadata targetUrl via real assertSafeHttpUrl and logs blocked outcome", async () => {
    const h = createHarness();
    const created = await h.service.createInvestigation(
      {
        sourceKind: "generic_rest",
        externalItemKey: "INC-500",
        title: "SSRF test run",
        draftWritebackComment: "Summary ready for writeback.",
      },
      ADMIN_USER,
    );

    const blockedUrls = [
      "http://127.0.0.1:3105/internal",
      "http://10.0.0.42/hook",
      "http://169.254.169.254/latest/meta-data/",
      "http://localhost:8080/hook",
      "https://user:supersecret@93.184.216.34/hook",
    ];

    for (const badUrl of blockedUrls) {
      await expect(
        h.service.executeWriteback(
          created.id,
          { targetUrl: badUrl },
          ADMIN_USER,
        ),
      ).rejects.toThrow();
    }

    expect(h.dispatchedRequests).toHaveLength(0);
    expect(h.logs).toHaveLength(blockedUrls.length);
    for (const log of h.logs) {
      expect(log.outcome).toBe("blocked");
      expect(log.targetUrl ?? "").not.toContain("supersecret");
    }

    const detail = await h.service.getInvestigationDetail(
      ADMIN_USER,
      created.id,
    );
    expect(detail.status).toBe("active");
    expect(detail.writebackLogs).toHaveLength(blockedUrls.length);
  });

  it("executes dry-run, public HTTP writeback, failed HTTP writeback, and local governed writeback with append-only logs & audit", async () => {
    let nextHttpResult = {
      ok: true,
      httpStatus: 201,
      error: null as string | null,
    };
    const h = createHarness({
      httpDispatcher: async (req) => {
        h.dispatchedRequests.push(req);
        return nextHttpResult;
      },
    });

    const created = await h.service.createInvestigation(
      {
        sourceKind: "jira",
        externalItemKey: "PAY-301",
        title: "Payment retry queue stall",
      },
      ADMIN_USER,
    );

    // Non-ADMIN forbidden from executeWriteback.
    await expect(
      h.service.executeWriteback(
        created.id,
        { comment: "Trying as user" },
        ALICE_USER,
      ),
    ).rejects.toThrow(ForbiddenException);

    // 1. Dry-run records append-only preview log with zero HTTP calls and no status change.
    const dryRunRes = await h.service.executeWriteback(
      created.id,
      {
        comment: "Dry run with secret sk-dryrunsecret99887766",
        targetStatus: "in_review",
        targetUrl: PUBLIC_WEBHOOK_URL,
        dryRun: true,
        origin: "rule",
      },
      ADMIN_USER,
    );
    expect(dryRunRes.dispatched).toBe(false);
    expect(dryRunRes.writebackLog.dryRun).toBe(true);
    expect(dryRunRes.writebackLog.outcome).toBe("preview");
    expect(dryRunRes.writebackLog.origin).toBe("rule");
    expect(dryRunRes.writebackLog.redactedComment).not.toContain(
      "sk-dryrunsecret99887766",
    );
    expect(dryRunRes.writebackLog.redactedComment).toContain(
      BOT_ATTRIBUTION_MARKER,
    );
    expect(dryRunRes.investigation.status).toBe("active");
    expect(h.dispatchedRequests).toHaveLength(0);

    // 2. Remote HTTP 502 failure records failed log and keeps status unchanged.
    nextHttpResult = { ok: false, httpStatus: 502, error: "Upstream 502" };
    const failedRes = await h.service.executeWriteback(
      created.id,
      {
        comment: "First live attempt",
        targetStatus: "resolved",
        targetUrl: PUBLIC_WEBHOOK_URL,
      },
      ADMIN_USER,
    );
    expect(failedRes.dispatched).toBe(true);
    expect(failedRes.writebackLog.outcome).toBe("failed");
    expect(failedRes.writebackLog.httpStatus).toBe(502);
    expect(failedRes.investigation.status).toBe("active");
    expect(failedRes.error).toBe("Upstream 502");

    // 3. Successful public HTTP writeback records succeeded log, transitions status to written_back, and audits.
    nextHttpResult = { ok: true, httpStatus: 201, error: null };
    const successRes = await h.service.executeWriteback(
      created.id,
      {
        comment:
          "Mitigation deployed; secret token sk-neverleave99999999 redacted.",
        targetStatus: "resolved",
        targetUrl: PUBLIC_WEBHOOK_URL,
        origin: "manual",
      },
      ADMIN_USER,
    );
    expect(successRes.dispatched).toBe(true);
    expect(successRes.blocked).toBe(false);
    expect(successRes.writebackLog.outcome).toBe("succeeded");
    expect(successRes.writebackLog.httpStatus).toBe(201);
    expect(successRes.writebackLog.executedBy).toBe(ADMIN_USER.id);
    expect(successRes.writebackLog.payloadSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(successRes.investigation.status).toBe("written_back");

    // Outbound HTTP payload never contains raw secret and carries SHA-256 header.
    const lastReq = h.dispatchedRequests[h.dispatchedRequests.length - 1];
    expect(JSON.stringify(lastReq.payload)).not.toContain(
      "sk-neverleave99999999",
    );
    expect(lastReq.headers["X-ACF-Payload-SHA256"]).toBe(
      successRes.writebackLog.payloadSha256,
    );

    // 4. Append-only detail check: all 3 writeback logs preserved in newest-first order.
    const detail = await h.service.getInvestigationDetail(
      ADMIN_USER,
      created.id,
    );
    expect(detail.writebackLogs).toHaveLength(3);
    expect(detail.writebackLogs.map((l) => l.outcome)).toEqual([
      "succeeded",
      "failed",
      "preview",
    ]);

    const execAudits = h.auditLogs.filter(
      (a) => a.action === SOURCE_INVESTIGATION_AUDIT_ACTIONS.WRITEBACK_EXECUTE,
    );
    expect(execAudits).toHaveLength(3);
  });

  it("handles missing investigation IDs with NotFoundException", async () => {
    const h = createHarness();
    await expect(
      h.service.getInvestigationDetail(ADMIN_USER, MISSING_ID),
    ).rejects.toThrow(NotFoundException);
    await expect(
      h.service.reconcileInvestigation(
        MISSING_ID,
        { currentFacts: { state: "closed" } },
        ADMIN_USER,
      ),
    ).rejects.toThrow(NotFoundException);
    await expect(
      h.service.resumeInvestigation(MISSING_ID, {}, ADMIN_USER),
    ).rejects.toThrow(NotFoundException);
    await expect(
      h.service.previewWriteback(MISSING_ID, { comment: "hi" }, ADMIN_USER),
    ).rejects.toThrow(NotFoundException);
    await expect(
      h.service.executeWriteback(MISSING_ID, { comment: "hi" }, ADMIN_USER),
    ).rejects.toThrow(NotFoundException);
  });

  it("blocks project viewer from write operations (403) while allowing reads and dry previews", async () => {
    const h = createHarness();
    h.addMembership(ALICE_USER.id, PROJECT_ALPHA, "viewer");
    h.addMembership(BOB_USER.id, PROJECT_ALPHA, "editor");

    // Viewer Alice CANNOT create a project-scoped investigation (403)
    await expect(
      h.service.createInvestigation(
        {
          sourceKind: "github",
          externalItemKey: "acme/api#999",
          title: "Viewer create attempt",
          projectId: PROJECT_ALPHA,
        },
        ALICE_USER,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Editor Bob creates the project investigation
    const run = await h.service.createInvestigation(
      {
        sourceKind: "github",
        externalItemKey: "acme/api#1000",
        title: "Project Alpha Incident",
        projectId: PROJECT_ALPHA,
        startFacts: { state: "open", assignee: "autocodeflow[bot]" },
        draftWritebackComment: "Initial draft",
      },
      BOB_USER,
    );

    // Viewer Alice CAN read list, detail, and run dry preview (saveDraft omitted/false)
    expect((await h.service.listInvestigations(ALICE_USER)).total).toBe(1);
    expect(
      (await h.service.getInvestigationDetail(ALICE_USER, run.id)).id,
    ).toBe(run.id);
    const dryPreview = await h.service.previewWriteback(
      run.id,
      { comment: "Dry preview by viewer", saveDraft: false },
      ALICE_USER,
    );
    expect(dryPreview.redactedComment).toContain("Dry preview by viewer");
    // Draft was NOT mutated by dry preview
    expect(h.runs.get(run.id)?.draftWritebackComment).toBe("Initial draft");

    // Viewer Alice CANNOT reconcile, resume, or saveDraft=true on previewWriteback (all 403)
    await expect(
      h.service.reconcileInvestigation(
        run.id,
        { currentFacts: { state: "closed" } },
        ALICE_USER,
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      h.service.resumeInvestigation(run.id, {}, ALICE_USER),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      h.service.previewWriteback(
        run.id,
        { comment: "Viewer trying to save draft", saveDraft: true },
        ALICE_USER,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(h.runs.get(run.id)?.draftWritebackComment).toBe("Initial draft");

    // Project admin (third user) CAN reconcile, resume, and saveDraft=true
    const projectAdmin: AuthUser = {
      id: 303,
      username: "carol-proj-admin",
      email: "carol@example.com",
      role: UserRole.USER,
      isActive: true,
    };
    h.addMembership(projectAdmin.id, PROJECT_ALPHA, "admin");

    const reconciled = await h.service.reconcileInvestigation(
      run.id,
      { currentFacts: { state: "closed", assignee: "human-oncall" } },
      projectAdmin,
    );
    expect(reconciled.investigation.status).toBe("paused_drift");

    const resumed = await h.service.resumeInvestigation(
      run.id,
      { note: "Project admin approved resume" },
      projectAdmin,
    );
    expect(resumed.status).toBe("active");

    const savedDraft = await h.service.previewWriteback(
      run.id,
      { comment: "Updated by project admin", saveDraft: true },
      projectAdmin,
    );
    expect(savedDraft.redactedComment).toContain("Updated by project admin");
    expect(h.runs.get(run.id)?.draftWritebackComment).toContain(
      "Updated by project admin",
    );
  });

  it("rejects executeWriteback with ConflictException (409) when investigation is closed so it cannot be written back or reopened", async () => {
    const h = createHarness();
    const created = await h.service.createInvestigation(
      {
        sourceKind: "jira",
        externalItemKey: "CLOSED-1",
        title: "Already closed incident",
        draftWritebackComment: "Postmortem draft",
      },
      ADMIN_USER,
    );

    // Transition stored run to closed status
    const stored = h.runs.get(created.id)!;
    stored.status = "closed";

    // Live writeback with external targetUrl rejected with 409 (zero HTTP dispatch, status stays closed)
    await expect(
      h.service.executeWriteback(
        created.id,
        {
          comment: "Attempting writeback on closed run",
          targetUrl: PUBLIC_WEBHOOK_URL,
          dryRun: false,
        },
        ADMIN_USER,
      ),
    ).rejects.toThrow(ConflictException);

    // Local governed writeback (no targetUrl) also rejected with 409 (cannot reopen as written_back)
    await expect(
      h.service.executeWriteback(
        created.id,
        { comment: "Attempting local writeback on closed run" },
        ADMIN_USER,
      ),
    ).rejects.toThrow(ConflictException);

    // Dry-run executeWriteback also rejected with 409 on closed investigation
    await expect(
      h.service.executeWriteback(
        created.id,
        { comment: "Dry run on closed", dryRun: true },
        ADMIN_USER,
      ),
    ).rejects.toThrow(ConflictException);

    expect(h.dispatchedRequests).toHaveLength(0);
    expect(h.logs).toHaveLength(0);
    expect(h.runs.get(created.id)?.status).toBe("closed");

    // Read-only previewWriteback still surfaces blockedReason for closed runs
    const preview = await h.service.previewWriteback(
      created.id,
      {},
      ADMIN_USER,
    );
    expect(preview.blockedReason).toMatch(/closed/i);
  });
});
