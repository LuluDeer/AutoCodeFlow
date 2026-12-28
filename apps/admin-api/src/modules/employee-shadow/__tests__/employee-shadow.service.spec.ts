// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 928 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { GUARDS_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import type {
  DataSource,
  EntityManager,
  QueryRunner,
  Repository,
} from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AddEmployeeShadowCampaigns1790000000433 } from "../../../migrations/1790000000433-AddEmployeeShadowCampaigns";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import type { EmployeeVersion } from "../../employee/entities/employee-version.entity";
import type { Employee } from "../../employee/entities/employee.entity";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeShadowController } from "../employee-shadow.controller";
import { EmployeeShadowService } from "../employee-shadow.service";
import {
  DEFAULT_SHADOW_CAMPAIGN_SOURCES,
  EmployeeShadowCampaign,
} from "../entities/employee-shadow-campaign.entity";
import { EmployeeShadowComparison } from "../entities/employee-shadow-comparison.entity";
import {
  computeShadowDivergence,
  evaluatePromoteReadiness,
} from "../shadow-diff.util";

const EMP_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_EMP_ID = "22222222-2222-4222-8222-222222222222";
const PROD_VER_ID = "aaaa0000-0000-4000-8000-000000000001";
const CAND_VER_ID = "aaaa0000-0000-4000-8000-000000000002";

const ADMIN_USER: AuthUser = {
  id: 42,
  username: "alice-admin",
  email: "alice@autoflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const GRANTED_USER: AuthUser = {
  id: 77,
  username: "bob-granted",
  email: "bob@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

const UNGRANTED_USER: AuthUser = {
  id: 99,
  username: "eve-ungranted",
  email: "eve@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

function makeUuid(seq: number): string {
  const hex = seq.toString(16).padStart(12, "0");
  return `33333333-3333-4333-8333-${hex}`;
}

function createHarness(options?: {
  activeGrants?: Array<{ employeeId: string; userId: number }>;
  omitDataSource?: boolean;
}) {
  let idSeq = 1;
  const campaigns: EmployeeShadowCampaign[] = [];
  const comparisons: EmployeeShadowComparison[] = [];
  const auditLogs: AuditLogPayload[] = [];
  const executedQueries: Array<{ sql: string; params: unknown[] }> = [];
  const txEvents: Array<{
    event: string;
    lockMode?: string;
    campaignId?: string;
  }> = [];
  const activeGrants = options?.activeGrants ?? [
    { employeeId: EMP_ID, userId: GRANTED_USER.id },
  ];

  const employees: Array<Pick<Employee, "id">> = [{ id: EMP_ID }];
  const versions: Array<Pick<EmployeeVersion, "id" | "employeeId">> = [
    { id: PROD_VER_ID, employeeId: EMP_ID },
    { id: CAND_VER_ID, employeeId: EMP_ID },
  ];

  const matchesWhere = <T extends Record<string, unknown>>(
    row: T,
    where?: Record<string, unknown>,
  ): boolean => {
    if (!where) return true;
    return Object.entries(where).every(([k, v]) =>
      v === undefined ? true : row[k] === v,
    );
  };

  const campaignRepo = {
    create: jest.fn((partial: Partial<EmployeeShadowCampaign>) => {
      const now = new Date();
      return {
        id: makeUuid(idSeq++),
        status: "active",
        sampleRate: 1,
        sources: [...DEFAULT_SHADOW_CAMPAIGN_SOURCES],
        maxShadowRuns: 50,
        interceptMutatingTools: true,
        expiresAt: null,
        createdBy: null,
        createdAt: now,
        updatedAt: now,
        ...partial,
      } as EmployeeShadowCampaign;
    }),
    save: jest.fn(async (entity: EmployeeShadowCampaign) => {
      const idx = campaigns.findIndex((c) => c.id === entity.id);
      if (idx >= 0) {
        campaigns[idx] = { ...entity, updatedAt: new Date() };
        return campaigns[idx];
      }
      campaigns.push(entity);
      return entity;
    }),
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      const found = campaigns.find((row) =>
        matchesWhere(row as unknown as Record<string, unknown>, opts.where),
      );
      return found ? { ...found } : null;
    }),
    findAndCount: jest.fn(
      async (opts: {
        where?: Record<string, unknown>;
        skip?: number;
        take?: number;
      }) => {
        const matched = campaigns
          .filter((row) =>
            matchesWhere(row as unknown as Record<string, unknown>, opts.where),
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        const start = opts.skip ?? 0;
        const end = opts.take !== undefined ? start + opts.take : undefined;
        return [matched.slice(start, end), matched.length] as const;
      },
    ),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        partial: Partial<EmployeeShadowCampaign>,
      ) => {
        let affected = 0;
        for (let i = 0; i < campaigns.length; i += 1) {
          if (
            matchesWhere(
              campaigns[i] as unknown as Record<string, unknown>,
              criteria,
            )
          ) {
            campaigns[i] = {
              ...campaigns[i],
              ...partial,
              updatedAt: new Date(),
            };
            affected += 1;
          }
        }
        return { affected };
      },
    ),
  } as unknown as Repository<EmployeeShadowCampaign>;

  const comparisonRepo = {
    create: jest.fn((partial: Partial<EmployeeShadowComparison>) => {
      return {
        id: makeUuid(idSeq++),
        prodSessionId: null,
        shadowSessionId: null,
        prodToolCalls: [],
        shadowIntendedToolCalls: [],
        divergenceScore: 0,
        divergenceSummary: {
          addedTools: [],
          removedTools: [],
          argDiffCount: 0,
          mutatingInterceptedCount: 0,
          latencyDeltaMs: 0,
          costDeltaMicroUsd: 0,
          prodToolCount: 0,
          shadowToolCount: 0,
        },
        verdict: "pending",
        reviewerNote: null,
        reviewedBy: null,
        createdAt: new Date(),
        ...partial,
      } as EmployeeShadowComparison;
    }),
    save: jest.fn(async (entity: EmployeeShadowComparison) => {
      const idx = comparisons.findIndex((c) => c.id === entity.id);
      if (idx >= 0) {
        comparisons[idx] = { ...entity };
        return comparisons[idx];
      }
      comparisons.push(entity);
      return entity;
    }),
    find: jest.fn(async (opts: { where?: Record<string, unknown> }) => {
      return comparisons
        .filter((row) =>
          matchesWhere(row as unknown as Record<string, unknown>, opts.where),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((row) => ({ ...row }));
    }),
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      const found = comparisons.find((row) =>
        matchesWhere(row as unknown as Record<string, unknown>, opts.where),
      );
      return found ? { ...found } : null;
    }),
    count: jest.fn(async (opts: { where?: Record<string, unknown> }) => {
      return comparisons.filter((row) =>
        matchesWhere(row as unknown as Record<string, unknown>, opts.where),
      ).length;
    }),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        partial: Partial<EmployeeShadowComparison>,
      ) => {
        let affected = 0;
        for (let i = 0; i < comparisons.length; i += 1) {
          if (
            matchesWhere(
              comparisons[i] as unknown as Record<string, unknown>,
              criteria,
            )
          ) {
            comparisons[i] = {
              ...comparisons[i],
              ...partial,
            };
            affected += 1;
          }
        }
        return { affected };
      },
    ),
  } as unknown as Repository<EmployeeShadowComparison>;

  const employeeRepo = {
    findOne: jest.fn(async (opts: { where: { id: string } }) => {
      return employees.find((e) => e.id === opts.where.id) ?? null;
    }),
  } as unknown as Repository<Employee>;

  const versionRepo = {
    findOne: jest.fn(
      async (opts: { where: { id: string; employeeId: string } }) => {
        return (
          versions.find(
            (v) =>
              v.id === opts.where.id && v.employeeId === opts.where.employeeId,
          ) ?? null
        );
      },
    ),
  } as unknown as Repository<EmployeeVersion>;

  const audit = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const txCampaignRepo = {
    ...campaignRepo,
    createQueryBuilder: jest.fn(() => {
      let lockMode: string | undefined;
      let whereParams: Record<string, unknown> = {};
      const qb = {
        setLock(mode: string) {
          lockMode = mode;
          return qb;
        },
        where(_clause: string, params: Record<string, unknown>) {
          whereParams = params;
          return qb;
        },
        async getOne(): Promise<EmployeeShadowCampaign | null> {
          const cid = String(whereParams.campaignId ?? "");
          const eid = String(whereParams.employeeId ?? "");
          txEvents.push({ event: "lock_campaign", lockMode, campaignId: cid });
          const found = campaigns.find(
            (c) => c.id === cid && c.employeeId === eid,
          );
          return found ? { ...found } : null;
        },
      };
      return qb;
    }),
  } as unknown as Repository<EmployeeShadowCampaign>;

  const txManager = {
    getRepository(entity: unknown) {
      if (entity === EmployeeShadowCampaign) return txCampaignRepo;
      if (entity === EmployeeShadowComparison) return comparisonRepo;
      throw new Error(`Unexpected entity requested in tx: ${String(entity)}`);
    },
  } as unknown as EntityManager;

  const dataSource = options?.omitDataSource
    ? null
    : ({
        query: jest.fn(async (sql: string, params: unknown[] = []) => {
          executedQueries.push({ sql, params });
          if (sql.includes('FROM "employee_grant"')) {
            const [eid, uid] = params;
            const hit = activeGrants.find(
              (g) => g.employeeId === eid && g.userId === Number(uid),
            );
            return hit ? [{ id: "grant-1" }] : [];
          }
          return [];
        }),
        transaction: jest.fn(
          async <T>(cb: (manager: EntityManager) => Promise<T>): Promise<T> => {
            txEvents.push({ event: "tx_begin" });
            try {
              const res = await cb(txManager);
              txEvents.push({ event: "tx_commit" });
              return res;
            } catch (err) {
              txEvents.push({ event: "tx_rollback" });
              throw err;
            }
          },
        ),
      } as unknown as DataSource);

  const service = new EmployeeShadowService(
    campaignRepo,
    comparisonRepo,
    employeeRepo,
    versionRepo,
    audit,
    dataSource,
  );

  return {
    service,
    campaigns,
    comparisons,
    auditLogs,
    campaignRepo,
    comparisonRepo,
    audit,
    dataSource,
    executedQueries,
    txEvents,
  };
}

describe("AddEmployeeShadowCampaigns1790000000433 migration", () => {
  it("executes idempotent symmetric up() and down() DDL with integer user refs", async () => {
    const migration = new AddEmployeeShadowCampaigns1790000000433();
    const upQueries: string[] = [];
    const downQueries: string[] = [];

    const upRunner = {
      query: jest.fn(async (sql: string) => {
        upQueries.push(sql);
      }),
    } as unknown as QueryRunner;
    const downRunner = {
      query: jest.fn(async (sql: string) => {
        downQueries.push(sql);
      }),
    } as unknown as QueryRunner;

    await migration.up(upRunner);
    await migration.down(downRunner);

    const upText = upQueries.join("\n");
    const downText = downQueries.join("\n");

    expect(upText).toContain(
      'CREATE TABLE IF NOT EXISTS "employee_shadow_campaigns"',
    );
    expect(upText).toContain(
      'CREATE TABLE IF NOT EXISTS "employee_shadow_comparisons"',
    );
    expect(upText).toContain('"created_by" integer NULL');
    expect(upText).toContain('"reviewed_by" integer NULL');
    expect(upText).toContain("ON DELETE CASCADE");
    expect(upText).not.toMatch(/CONCURRENTLY/i);

    expect(downText).toContain(
      'DROP TABLE IF EXISTS "employee_shadow_comparisons"',
    );
    expect(downText).toContain(
      'DROP TABLE IF EXISTS "employee_shadow_campaigns"',
    );
    expect(downQueries.length).toBe(upQueries.length);
  });
});

describe("computeShadowDivergence (deterministic divergence scorer)", () => {
  it("returns 0 divergence for empty or identical tool call sequences with exact deltas", () => {
    const empty = computeShadowDivergence([], []);
    expect(empty.divergenceScore).toBe(0);
    expect(empty.divergenceSummary).toEqual({
      addedTools: [],
      removedTools: [],
      argDiffCount: 0,
      mutatingInterceptedCount: 0,
      latencyDeltaMs: 0,
      costDeltaMicroUsd: 0,
      prodToolCount: 0,
      shadowToolCount: 0,
    });

    const identical = computeShadowDivergence(
      [
        {
          toolName: "read_logs",
          argsSummary: "service=billing limit=50",
          mutating: false,
          latencyMs: 120,
          costMicroUsd: 400,
        },
      ],
      [
        {
          toolName: "read_logs",
          argsSummary: "service=billing   limit=50",
          mutating: false,
          latencyMs: 95,
          costMicroUsd: 320,
        },
      ],
    );
    expect(identical.divergenceScore).toBe(0);
    expect(identical.divergenceSummary.addedTools).toEqual([]);
    expect(identical.divergenceSummary.removedTools).toEqual([]);
    expect(identical.divergenceSummary.argDiffCount).toBe(0);
    expect(identical.divergenceSummary.mutatingInterceptedCount).toBe(0);
    expect(identical.divergenceSummary.latencyDeltaMs).toBe(-25);
    expect(identical.divergenceSummary.costDeltaMicroUsd).toBe(-80);
  });

  it("computes addedTools, removedTools, argDiffCount, mutatingInterceptedCount and bounded score", () => {
    const diff = computeShadowDivergence(
      [
        {
          toolName: "fetch_alert",
          argsSummary: "id=10",
          latencyMs: 100,
          costMicroUsd: 200,
        },
        {
          toolName: "legacy_notify",
          argsSummary: "room=ops",
          mutating: true,
          latencyMs: 50,
          costMicroUsd: 100,
        },
      ],
      [
        {
          toolName: "fetch_alert",
          argsSummary: "id=10 expand=true",
          latencyMs: 130,
          costMicroUsd: 250,
        },
        {
          toolName: "create_ticket",
          argsSummary: "sev=p2",
          mutating: true,
          latencyMs: 80,
          costMicroUsd: 150,
        },
        {
          toolName: "restart_pod",
          argsSummary: "pod=web-1",
          mutating: true,
          latencyMs: 60,
          costMicroUsd: 120,
        },
      ],
    );

    expect(diff.divergenceSummary.addedTools).toEqual([
      "create_ticket",
      "restart_pod",
    ]);
    expect(diff.divergenceSummary.removedTools).toEqual(["legacy_notify"]);
    expect(diff.divergenceSummary.argDiffCount).toBe(1);
    expect(diff.divergenceSummary.mutatingInterceptedCount).toBe(2);
    expect(diff.divergenceSummary.latencyDeltaMs).toBe(120);
    expect(diff.divergenceSummary.costDeltaMicroUsd).toBe(220);
    expect(diff.divergenceScore).toBeGreaterThanOrEqual(0.5);
    expect(diff.divergenceScore).toBeLessThanOrEqual(1);
  });

  it("scores read-only arg drift below 0.5 and mutating arg drift at or above 0.5", () => {
    const readOnlyDrift = computeShadowDivergence(
      [{ toolName: "search_kb", argsSummary: "q=alpha", mutating: false }],
      [{ toolName: "search_kb", argsSummary: "q=beta", mutating: false }],
    );
    expect(readOnlyDrift.divergenceSummary.argDiffCount).toBe(1);
    expect(readOnlyDrift.divergenceScore).toBeGreaterThan(0);
    expect(readOnlyDrift.divergenceScore).toBeLessThan(0.5);

    const mutatingDrift = computeShadowDivergence(
      [
        {
          toolName: "scale_deployment",
          argsSummary: "replicas=2",
          mutating: true,
        },
      ],
      [
        {
          toolName: "scale_deployment",
          argsSummary: "replicas=10",
          mutating: true,
        },
      ],
    );
    expect(mutatingDrift.divergenceSummary.argDiffCount).toBe(1);
    expect(mutatingDrift.divergenceSummary.mutatingInterceptedCount).toBe(1);
    expect(mutatingDrift.divergenceScore).toBeGreaterThanOrEqual(0.5);
  });

  it("respects interceptMutatingTools=false and bounds disjoint tools at 1.0", () => {
    const disjoint = computeShadowDivergence(
      [{ toolName: "read_metrics" }],
      [{ toolName: "drain_node", mutating: true }],
      { interceptMutatingTools: false },
    );
    expect(disjoint.divergenceSummary.mutatingInterceptedCount).toBe(0);
    expect(disjoint.divergenceScore).toBe(1);
  });
});

describe("EmployeeShadowService", () => {
  it("creates, lists, and updates shadow campaigns with validation and audit logs", async () => {
    const { service, auditLogs } = createHarness();

    await expect(
      service.createCampaign(
        EMP_ID,
        {
          name: "invalid-same-version",
          prodVersionId: PROD_VER_ID,
          candidateVersionId: PROD_VER_ID,
        },
        ADMIN_USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.createCampaign(
        OTHER_EMP_ID,
        {
          name: "missing-employee",
          prodVersionId: PROD_VER_ID,
          candidateVersionId: CAND_VER_ID,
        },
        ADMIN_USER,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    const created = await service.createCampaign(
      EMP_ID,
      {
        name: "v2-canary-onboarding",
        prodVersionId: PROD_VER_ID,
        candidateVersionId: CAND_VER_ID,
        sampleRate: 0.5,
        maxShadowRuns: 25,
      },
      ADMIN_USER,
    );

    expect(created.status).toBe("active");
    expect(created.sampleRate).toBe(0.5);
    expect(created.maxShadowRuns).toBe(25);
    expect(created.sources).toEqual([...DEFAULT_SHADOW_CAMPAIGN_SOURCES]);
    expect(created.interceptMutatingTools).toBe(true);
    expect(created.createdBy).toBe(ADMIN_USER.id);
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0].action).toBe("employee_shadow.campaign.create");
    expect(auditLogs[0].userId).toBe(ADMIN_USER.id);

    const list = await service.listCampaigns(EMP_ID, {}, ADMIN_USER);
    expect(list.total).toBe(1);
    expect(list.items[0].id).toBe(created.id);

    const paused = await service.updateCampaign(
      EMP_ID,
      created.id,
      { status: "paused", sampleRate: 0.25 },
      ADMIN_USER,
    );
    expect(paused.status).toBe("paused");
    expect(paused.sampleRate).toBe(0.25);
    expect(auditLogs).toHaveLength(2);
    expect(auditLogs[1].action).toBe("employee_shadow.campaign.update");

    await expect(
      service.updateCampaign(EMP_ID, created.id, {}, ADMIN_USER),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("enforces maxShadowRuns cap, scrubs secrets, and aggregates comparison summary", async () => {
    const { service } = createHarness();
    const campaign = await service.createCampaign(
      EMP_ID,
      {
        name: "capped-campaign",
        prodVersionId: PROD_VER_ID,
        candidateVersionId: CAND_VER_ID,
        maxShadowRuns: 2,
      },
      ADMIN_USER,
    );

    const sample1 = await service.recordComparison(EMP_ID, campaign.id, {
      sourceEventRef: "trigger:evt-1 Bearer sk-secret-token-abcdef1234567890",
      prodToolCalls: [
        {
          toolName: "http_get",
          argsSummary: "Authorization: Bearer super_secret_token_99999999",
          latencyMs: 100,
          costMicroUsd: 500,
        },
      ],
      shadowIntendedToolCalls: [
        {
          toolName: "http_get",
          argsSummary: "Authorization: Bearer super_secret_token_99999999",
          latencyMs: 90,
          costMicroUsd: 450,
        },
      ],
    });

    expect(sample1.sourceEventRef).not.toContain(
      "sk-secret-token-abcdef1234567890",
    );
    expect(sample1.prodToolCalls[0].argsSummary).not.toContain(
      "super_secret_token_99999999",
    );
    expect(sample1.divergenceScore).toBe(0);
    expect(sample1.verdict).toBe("pending");

    await service.recordComparison(EMP_ID, campaign.id, {
      sourceEventRef: "trigger:evt-2",
      prodToolCalls: [{ toolName: "read_kb", argsSummary: "doc=1" }],
      shadowIntendedToolCalls: [
        { toolName: "read_kb", argsSummary: "doc=1" },
        { toolName: "send_slack", argsSummary: "msg=hi", mutating: true },
      ],
    });

    // 3rd sample exceeds maxShadowRuns = 2
    await expect(
      service.recordComparison(EMP_ID, campaign.id, {
        sourceEventRef: "trigger:evt-3",
        prodToolCalls: [],
        shadowIntendedToolCalls: [],
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    const comparisonList = await service.listComparisons(
      EMP_ID,
      campaign.id,
      {},
      ADMIN_USER,
    );
    expect(comparisonList.summary.total).toBe(2);
    expect(comparisonList.summary.pending).toBe(2);
    expect(comparisonList.summary.readyToPromote).toBe(false);
    expect(comparisonList.items).toHaveLength(2);
  });

  it("tracks verdicts and blocks promote-check on zero, regressed, or unreviewed high-divergence samples", async () => {
    const { service, auditLogs } = createHarness();
    const campaign = await service.createCampaign(
      EMP_ID,
      {
        name: "promotion-gate-campaign",
        prodVersionId: PROD_VER_ID,
        candidateVersionId: CAND_VER_ID,
        maxShadowRuns: 10,
      },
      ADMIN_USER,
    );

    // 1. Zero comparisons -> blocked
    const zeroCheck = await service.promoteCheck(
      EMP_ID,
      campaign.id,
      { confirmPromote: true },
      ADMIN_USER,
    );
    expect(zeroCheck.ready).toBe(false);
    expect(zeroCheck.promoted).toBe(false);
    expect(zeroCheck.blockers.length).toBeGreaterThan(0);

    // 2. High-divergence (>= 0.5) pending sample -> blocked
    const highDiffSample = await service.recordComparison(EMP_ID, campaign.id, {
      sourceEventRef: "duty:patrol-1",
      prodToolCalls: [{ toolName: "read_status" }],
      shadowIntendedToolCalls: [
        { toolName: "restart_service", mutating: true },
      ],
    });
    expect(highDiffSample.divergenceScore).toBeGreaterThanOrEqual(0.5);

    const unreviewedCheck = await service.promoteCheck(
      EMP_ID,
      campaign.id,
      { confirmPromote: true },
      ADMIN_USER,
    );
    expect(unreviewedCheck.ready).toBe(false);
    expect(unreviewedCheck.promoted).toBe(false);
    expect(
      unreviewedCheck.blockers.some((b) => b.includes("high-divergence")),
    ).toBe(true);

    // 3. Marking sample regressed -> still blocked even with confirmPromote: true
    const regressed = await service.setComparisonVerdict(
      EMP_ID,
      campaign.id,
      highDiffSample.id,
      {
        verdict: "regressed",
        reviewerNote: "unexpected restart; token=sk-secret-abcd1234567890",
      },
      ADMIN_USER,
    );
    expect(regressed.verdict).toBe("regressed");
    expect(regressed.reviewedBy).toBe(ADMIN_USER.id);
    expect(regressed.reviewerNote).not.toContain("sk-secret-abcd1234567890");
    expect(
      auditLogs.some((l) => l.action === "employee_shadow.comparison.verdict"),
    ).toBe(true);

    const regressedCheck = await service.promoteCheck(
      EMP_ID,
      campaign.id,
      { confirmPromote: true },
      ADMIN_USER,
    );
    expect(regressedCheck.ready).toBe(false);
    expect(regressedCheck.promoted).toBe(false);
    expect(regressedCheck.blockers.some((b) => b.includes("regressed"))).toBe(
      true,
    );
    expect(
      auditLogs.some((l) => l.action === "employee_shadow.campaign.promote"),
    ).toBe(false);

    // 4. Re-reviewing as 'better' -> dry-run ready, then confirmPromote marks promoted
    await service.setComparisonVerdict(
      EMP_ID,
      campaign.id,
      highDiffSample.id,
      { verdict: "better", reviewerNote: "proactive mitigation verified" },
      ADMIN_USER,
    );

    const dryRun = await service.promoteCheck(
      EMP_ID,
      campaign.id,
      { confirmPromote: false },
      ADMIN_USER,
    );
    expect(dryRun.ready).toBe(true);
    expect(dryRun.promoted).toBe(false);
    expect(dryRun.campaign.status).toBe("active");

    const promoted = await service.promoteCheck(
      EMP_ID,
      campaign.id,
      { confirmPromote: true },
      ADMIN_USER,
    );
    expect(promoted.ready).toBe(true);
    expect(promoted.promoted).toBe(true);
    expect(promoted.campaign.status).toBe("promoted");
    expect(
      auditLogs.some((l) => l.action === "employee_shadow.campaign.promote"),
    ).toBe(true);

    // 5. Terminal promoted campaign cannot be mutated via PATCH or verdict
    await expect(
      service.updateCampaign(
        EMP_ID,
        campaign.id,
        { status: "paused" },
        ADMIN_USER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("evaluatePromoteReadiness handles aborted campaigns cleanly", () => {
    const res = evaluatePromoteReadiness("aborted", [
      { verdict: "equivalent", divergenceScore: 0 },
    ]);
    expect(res.ready).toBe(false);
    expect(res.blockers.some((b) => b.includes("aborted"))).toBe(true);
  });

  it("enforces active employee_grant RBAC for non-ADMIN on listCampaigns and listComparisons (403 vs 200)", async () => {
    const { service, executedQueries } = createHarness({
      activeGrants: [{ employeeId: EMP_ID, userId: GRANTED_USER.id }],
    });

    const campaign = await service.createCampaign(
      EMP_ID,
      {
        name: "rbac-shadow-campaign",
        prodVersionId: PROD_VER_ID,
        candidateVersionId: CAND_VER_ID,
      },
      ADMIN_USER,
    );

    // Non-ADMIN without active grant -> 403 ForbiddenException on both GET endpoints
    await expect(
      service.listCampaigns(EMP_ID, {}, UNGRANTED_USER),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.listComparisons(EMP_ID, campaign.id, {}, UNGRANTED_USER),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Missing user -> fail-closed 403 ForbiddenException
    await expect(service.listCampaigns(EMP_ID, {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    // Non-ADMIN with active grant -> 200 OK on both GET endpoints
    const grantedList = await service.listCampaigns(EMP_ID, {}, GRANTED_USER);
    expect(grantedList.total).toBe(1);
    const grantedComparisons = await service.listComparisons(
      EMP_ID,
      campaign.id,
      {},
      GRANTED_USER,
    );
    expect(grantedComparisons.campaign.id).toBe(campaign.id);

    // Verify parameterized employee_grant query enforces principal_kind/status/expiry_at
    const grantQuery = executedQueries.find((q) =>
      q.sql.includes('FROM "employee_grant"'),
    );
    expect(grantQuery).toBeDefined();
    expect(grantQuery!.sql).toContain(`"employee_id" = $1`);
    expect(grantQuery!.sql).toContain(`"user_id" = $2`);
    expect(grantQuery!.sql).toContain(`"principal_kind" = 'user'`);
    expect(grantQuery!.sql).toContain(`"status" = 'active'`);
    expect(grantQuery!.sql).toContain(
      `("expiry_at" IS NULL OR "expiry_at" > NOW())`,
    );

    // Fail-closed 403 when DataSource is omitted for non-ADMIN
    const noDs = createHarness({ omitDataSource: true });
    await expect(
      noDs.service.listCampaigns(EMP_ID, {}, GRANTED_USER),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("wraps recordComparison and confirmPromote promoteCheck in dataSource.transaction with pessimistic_write campaign row lock", async () => {
    const { service, txEvents, dataSource } = createHarness();
    const campaign = await service.createCampaign(
      EMP_ID,
      {
        name: "tx-locked-campaign",
        prodVersionId: PROD_VER_ID,
        candidateVersionId: CAND_VER_ID,
        maxShadowRuns: 1,
      },
      ADMIN_USER,
    );

    txEvents.length = 0;

    // 1. recordComparison acquires tx + pessimistic_write lock on campaign row before count/save
    const sample = await service.recordComparison(EMP_ID, campaign.id, {
      sourceEventRef: "tx:evt-1",
      prodToolCalls: [{ toolName: "read_metrics" }],
      shadowIntendedToolCalls: [{ toolName: "read_metrics" }],
    });
    expect(txEvents).toEqual([
      { event: "tx_begin" },
      {
        event: "lock_campaign",
        lockMode: "pessimistic_write",
        campaignId: campaign.id,
      },
      { event: "tx_commit" },
    ]);

    // 2. Exceeding maxShadowRuns inside locked tx rolls back cleanly with ConflictException
    txEvents.length = 0;
    await expect(
      service.recordComparison(EMP_ID, campaign.id, {
        sourceEventRef: "tx:evt-2",
        prodToolCalls: [],
        shadowIntendedToolCalls: [],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(txEvents).toEqual([
      { event: "tx_begin" },
      {
        event: "lock_campaign",
        lockMode: "pessimistic_write",
        campaignId: campaign.id,
      },
      { event: "tx_rollback" },
    ]);

    // Mark sample equivalent so campaign is ready to promote
    await service.setComparisonVerdict(
      EMP_ID,
      campaign.id,
      sample.id,
      { verdict: "equivalent" },
      ADMIN_USER,
    );

    // 3. Dry-run promoteCheck (confirmPromote: false) does NOT open a write transaction
    txEvents.length = 0;
    const dryRes = await service.promoteCheck(
      EMP_ID,
      campaign.id,
      { confirmPromote: false },
      ADMIN_USER,
    );
    expect(dryRes.ready).toBe(true);
    expect(dryRes.promoted).toBe(false);
    expect(txEvents).toEqual([]);

    // 4. confirmPromote: true acquires tx + pessimistic_write lock before evaluating readiness and promoting
    const promoteRes = await service.promoteCheck(
      EMP_ID,
      campaign.id,
      { confirmPromote: true },
      ADMIN_USER,
    );
    expect(promoteRes.promoted).toBe(true);
    expect(promoteRes.campaign.status).toBe("promoted");
    expect(txEvents).toEqual([
      { event: "tx_begin" },
      {
        event: "lock_campaign",
        lockMode: "pessimistic_write",
        campaignId: campaign.id,
      },
      { event: "tx_commit" },
    ]);
    expect(
      (dataSource!.transaction as jest.Mock).mock.calls.length,
    ).toBeGreaterThanOrEqual(4);
  });
});

describe("EmployeeShadowController RBAC & route hygiene", () => {
  it("uses JwtAuthGuard, strict @Roles on every handler, zero @WriteGuard, and collection routes first", () => {
    expect(Reflect.getMetadata(PATH_METADATA, EmployeeShadowController)).toBe(
      "employees/:employeeId/shadow-campaigns",
    );

    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      EmployeeShadowController,
    ) as unknown[];
    expect(guards).toContain(JwtAuthGuard);

    const proto = EmployeeShadowController.prototype;
    const expectedRoles: Record<string, UserRole[]> = {
      listCampaigns: [UserRole.ADMIN, UserRole.USER],
      createCampaign: [UserRole.ADMIN],
      updateCampaign: [UserRole.ADMIN],
      listComparisons: [UserRole.ADMIN, UserRole.USER],
      recordComparison: [UserRole.ADMIN],
      setComparisonVerdict: [UserRole.ADMIN],
      promoteCheck: [UserRole.ADMIN],
    };

    const methodOrder = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== "constructor",
    );
    expect(methodOrder.indexOf("listCampaigns")).toBeLessThan(
      methodOrder.indexOf("updateCampaign"),
    );
    expect(methodOrder.indexOf("createCampaign")).toBeLessThan(
      methodOrder.indexOf("updateCampaign"),
    );

    for (const [method, roles] of Object.entries(expectedRoles)) {
      const handler = proto[method as keyof EmployeeShadowController];
      const declaredRoles = Reflect.getMetadata(ROLES_KEY, handler);
      const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);
      expect(declaredRoles).toEqual(roles);
      expect(writeGuard).toBeUndefined();
    }
  });
});
