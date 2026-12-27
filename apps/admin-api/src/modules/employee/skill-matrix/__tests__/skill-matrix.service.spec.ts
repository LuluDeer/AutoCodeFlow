// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1169 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import "reflect-metadata";
import { HttpStatus, NotFoundException } from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { ErrorCode } from "../../../../common/errors/error-codes";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { EmployeeSkillMatrixController } from "../skill-matrix.controller";
import {
  EmployeeSkillMatrixService,
  SKILL_MATRIX_SOURCES,
} from "../skill-matrix.service";
import {
  buildHandoverPlan,
  buildSkillMatrix,
  inferEnvironmentFromText,
  type SkillMatrixCapabilityInput,
  type SkillMatrixEmployeeInput,
  type SkillMatrixEnvBindingInput,
  type SkillMatrixGraphNodeInput,
  type SkillMatrixTriggerInput,
} from "../skill-matrix.util";

const FIXED_NOW = new Date("2026-12-27T04:00:00.000Z");

const EMP_SRE_1 = "11111111-1111-4111-8111-111111111111";
const EMP_SRE_2 = "22222222-2222-4222-8222-222222222222";
const EMP_DBA = "33333333-3333-4333-8333-333333333333";
const EMP_DEV_QA = "44444444-4444-4444-8444-444444444444";
const EMP_DRAFT = "55555555-5555-4555-8555-555555555555";
const EMP_MISSING = "99999999-9999-4999-8999-999999999999";
const PROJ_CORE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const ADMIN_ACTOR: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const USER_ACTOR: AuthUser = {
  id: 42,
  username: "operator",
  email: "operator@example.com",
  role: UserRole.USER,
  isActive: true,
};

function makePg42P01Error(relation: string): Error & { code: string } {
  const err = new Error(`relation "${relation}" does not exist`) as Error & {
    code: string;
  };
  err.code = "42P01";
  return err;
}

describe("skill-matrix.util — pure fleet matrix, SPOF, overlap & handover engine", () => {
  const baseEmployees: SkillMatrixEmployeeInput[] = [
    {
      id: EMP_SRE_1,
      name: "SRE-Alpha",
      title: "Incident Responder",
      grade: "L2",
      status: "published",
      projectId: PROJ_CORE,
      currentVersion: 3,
      capabilities: ["k8s.read", "logs.query", "pager.ack", "runbook.exec"],
      activeGrantCount: 2,
    },
    {
      id: EMP_SRE_2,
      name: "SRE-Beta",
      title: "Incident Responder Backup",
      grade: "L1",
      status: "published",
      projectId: PROJ_CORE,
      currentVersion: 2,
      capabilities: ["k8s.read", "logs.query", "pager.ack", "runbook.exec"],
      activeGrantCount: 1,
    },
    {
      id: EMP_DBA,
      name: "DBA-Core",
      title: "Database Migration Operator",
      grade: "L2",
      status: "published",
      projectId: PROJ_CORE,
      currentVersion: 1,
      capabilities: ["pg.migrate", "pg.backup", "logs.query"],
      activeGrantCount: 1,
    },
    {
      id: EMP_DEV_QA,
      name: "QA-Sandbox",
      title: "Dev Verification Runner",
      grade: "L1",
      status: "published",
      projectId: PROJ_CORE,
      currentVersion: 1,
      capabilities: ["k8s.read", "logs.query", "pager.ack", "runbook.exec"],
      activeGrantCount: 0,
    },
    {
      id: EMP_DRAFT,
      name: "SecOps-Draft",
      title: "Pending Compliance Reviewer",
      grade: "L1",
      status: "draft",
      projectId: PROJ_CORE,
      currentVersion: 1,
      capabilities: ["sec.audit"],
      activeGrantCount: 0,
    },
  ];

  const baseBindings: SkillMatrixEnvBindingInput[] = [
    {
      id: "bind-1",
      employeeId: EMP_SRE_1,
      envKey: "PROD_CLUSTER_ENDPOINT",
      valueKind: "plain_config",
      description: "Production K8s endpoint",
      enabled: true,
    },
    {
      id: "bind-2",
      employeeId: EMP_SRE_1,
      envKey: "STAGING_CLUSTER_ENDPOINT",
      valueKind: "plain_config",
      description: "Staging K8s endpoint",
      enabled: true,
    },
    {
      id: "bind-3",
      employeeId: EMP_SRE_2,
      envKey: "PROD_CLUSTER_ENDPOINT",
      valueKind: "plain_config",
      enabled: true,
    },
    {
      id: "bind-4",
      employeeId: EMP_SRE_2,
      envKey: "STAGING_CLUSTER_ENDPOINT",
      valueKind: "plain_config",
      enabled: true,
    },
    {
      id: "bind-5",
      employeeId: EMP_DBA,
      envKey: "PROD_PG_CREDENTIAL",
      valueKind: "credential_ref",
      credentialId: "cred-pg-1",
      enabled: true,
    },
    {
      id: "bind-6",
      employeeId: EMP_DEV_QA,
      envKey: "DEV_SANDBOX_URL",
      valueKind: "plain_config",
      enabled: true,
    },
  ];

  const baseCapabilities: SkillMatrixCapabilityInput[] = [
    {
      key: "k8s.read",
      label: "Kubernetes Read",
      kind: "mcp",
      visibility: "global",
      enabled: true,
    },
    {
      key: "logs.query",
      label: "Logs Query",
      kind: "skill",
      visibility: "global",
      enabled: true,
    },
    {
      key: "pager.ack",
      label: "Pager Acknowledge",
      kind: "mcp",
      visibility: "project",
      enabled: true,
    },
    {
      key: "runbook.exec",
      label: "Runbook Executor",
      kind: "skill",
      visibility: "project",
      enabled: true,
    },
    {
      key: "pg.migrate",
      label: "Postgres Migration",
      kind: "skill",
      visibility: "global",
      enabled: true,
    },
    {
      key: "pg.backup",
      label: "Postgres Backup",
      kind: "skill",
      visibility: "global",
      enabled: true,
    },
    {
      key: "sec.audit",
      label: "Security Audit",
      kind: "skill",
      visibility: "global",
      enabled: true,
      owner: "sec-team",
    },
    {
      key: "billing.reconcile",
      label: "Billing Reconciliation",
      kind: "skill",
      visibility: "project",
      enabled: true,
    },
    {
      key: "legacy.disabled",
      label: "Disabled Legacy Skill",
      kind: "skill",
      visibility: "private",
      enabled: false,
    },
  ];

  const baseTriggers: SkillMatrixTriggerInput[] = [
    // Prod cron backed ONLY by EMP_DBA (no backup has pg.migrate/pg.backup -> critical SPOF)
    {
      id: "trig-dba-prod",
      kind: "cron_trigger",
      employeeId: EMP_DBA,
      name: "Nightly PG Backup",
      cronExpression: "0 2 * * *",
      timezone: "UTC",
      environment: "prod",
      requiredCapabilities: ["pg.backup"],
      enabled: true,
      recentRunCount: 28,
    },
    // Prod cron backed by EMP_SRE_1 (EMP_SRE_2 is qualified backup -> high SPOF)
    {
      id: "trig-sre-solo",
      kind: "cron_trigger",
      employeeId: EMP_SRE_1,
      name: "Prod SLO Check",
      cronExpression: "*/15 * * * *",
      timezone: "UTC",
      environment: "prod",
      enabled: true,
    },
    // Shared prod cron slot backed by BOTH SRE_1 and SRE_2 (bus factor = 2 -> NOT a SPOF)
    {
      id: "trig-shared-1",
      kind: "cron_trigger",
      employeeId: EMP_SRE_1,
      slotKey: "prod-health-sweep",
      name: "Prod Health Sweep A",
      cronExpression: "*/5 * * * *",
      environment: "prod",
      enabled: true,
    },
    {
      id: "trig-shared-2",
      kind: "cron_trigger",
      employeeId: EMP_SRE_2,
      slotKey: "prod-health-sweep",
      name: "Prod Health Sweep B",
      cronExpression: "*/5 * * * *",
      environment: "prod",
      enabled: true,
    },
    // Dev cron trigger -> NOT a prod schedule SPOF
    {
      id: "trig-dev-only",
      kind: "cron_trigger",
      employeeId: EMP_DEV_QA,
      name: "Dev Smoke Test",
      cronExpression: "0 * * * *",
      environment: "dev",
      enabled: true,
    },
    // Topic subscription backed by ONLY 1 employee -> SPOF
    {
      id: "sub-dba-alert",
      kind: "topic_subscription",
      employeeId: EMP_DBA,
      name: "DB Replication Lag",
      topicPattern: "db.replication.lag.*",
      environment: "prod",
      enabled: true,
      matchCount: 5,
    },
    // Topic subscription backed by 2 active employees -> bus factor = 2 -> NOT a SPOF
    {
      id: "sub-inc-1",
      kind: "topic_subscription",
      employeeId: EMP_SRE_1,
      name: "P1 Incident A",
      topicPattern: "incident.p1.*",
      environment: "prod",
      enabled: true,
    },
    {
      id: "sub-inc-2",
      kind: "topic_subscription",
      employeeId: EMP_SRE_2,
      name: "P1 Incident B",
      topicPattern: "incident.p1.*",
      environment: "prod",
      enabled: true,
    },
  ];

  const baseGraphNodes: SkillMatrixGraphNodeInput[] = [
    // Active orchestration slot pinned solely to EMP_DBA -> critical SPOF
    {
      id: "node-dba-1",
      graphId: "graph-release",
      graphName: "Prod Release Pipeline",
      graphVersion: 3,
      graphStatus: "active",
      graphOwnerEmployeeId: EMP_DBA,
      nodeKey: "schema_migration",
      nodeType: "employee_node",
      employeeId: EMP_DBA,
      environment: "prod",
      requiredCapabilities: ["pg.migrate"],
    },
    // Active orchestration slot with active fallback employee -> bus factor = 2 -> NOT a SPOF
    {
      id: "node-sre-resilient",
      graphId: "graph-release",
      graphName: "Prod Release Pipeline",
      graphVersion: 3,
      graphStatus: "active",
      nodeKey: "post_deploy_verify",
      nodeType: "employee_node",
      employeeId: EMP_SRE_1,
      fallbackEmployeeIds: [EMP_SRE_2],
      environment: "prod",
    },
    // Archived graph node -> ignored
    {
      id: "node-archived",
      graphId: "graph-old",
      graphName: "Retired Flow",
      graphStatus: "archived",
      nodeKey: "legacy_step",
      nodeType: "employee_node",
      employeeId: EMP_DBA,
      environment: "prod",
    },
  ];

  it("constructs active matrix with inferred environments, cells, SPOFs, Jaccard overlaps, and coverage gaps", () => {
    const result = buildSkillMatrix(
      baseEmployees,
      baseBindings,
      baseCapabilities,
      baseTriggers,
      baseGraphNodes,
      { generatedAt: FIXED_NOW.toISOString() },
    );

    // Default view shows published employees (4), excludes draft (1)
    expect(result.employees.map((e) => e.name)).toEqual([
      "DBA-Core",
      "QA-Sandbox",
      "SRE-Alpha",
      "SRE-Beta",
    ]);

    const sre1Row = result.employees.find((e) => e.employeeId === EMP_SRE_1)!;
    const qaRow = result.employees.find((e) => e.employeeId === EMP_DEV_QA)!;
    expect(sre1Row.boundEnvironments).toEqual(["staging", "prod"]);
    expect(qaRow.boundEnvironments).toEqual(["dev"]);

    // SPOFs: trig-dba-prod (critical), sub-dba-alert (critical), node-dba-1 (critical), trig-sre-solo (high)
    // Shared cron slot, shared topic pattern, fallback orchestration node, dev trigger, archived node all excluded!
    expect(result.spofs).toHaveLength(4);
    const spofIds = result.spofs.map((s) => s.resourceId);
    expect(spofIds).toContain("trig-dba-prod");
    expect(spofIds).toContain("sub-dba-alert");
    expect(spofIds).toContain("node-dba-1");
    expect(spofIds).toContain("trig-sre-solo");
    expect(spofIds).not.toContain("trig-shared-1");
    expect(spofIds).not.toContain("trig-dev-only");
    expect(spofIds).not.toContain("sub-inc-1");
    expect(spofIds).not.toContain("node-sre-resilient");
    expect(spofIds).not.toContain("node-archived");

    const dbaCronSpof = result.spofs.find(
      (s) => s.resourceId === "trig-dba-prod",
    )!;
    expect(dbaCronSpof.busFactor).toBe(1);
    expect(dbaCronSpof.severity).toBe("critical");
    expect(dbaCronSpof.qualifiedBackupCount).toBe(0);

    const sreCronSpof = result.spofs.find(
      (s) => s.resourceId === "trig-sre-solo",
    )!;
    expect(sreCronSpof.severity).toBe("high");
    expect(sreCronSpof.qualifiedBackupCount).toBe(1);
    expect(sreCronSpof.recommendedBackupEmployeeIds).toEqual([EMP_SRE_2]);

    // Overlap pairs: SRE-Alpha & SRE-Beta share 100% capabilities + 100% envs (staging, prod) -> 100% Jaccard!
    // QA-Sandbox shares 100% capabilities with SRE-Alpha/Beta BUT has env=["dev"] vs ["staging","prod"]:
    // features union = 4 caps + 3 envs = 7, intersection = 4 caps -> 57.1% (< 80%) -> NOT flagged!
    expect(result.overlapPairs).toHaveLength(1);
    expect(result.overlapPairs[0]).toMatchObject({
      employeeAId: EMP_SRE_1,
      employeeBId: EMP_SRE_2,
      jaccardPct: 100,
      capabilityOverlapPct: 100,
      environmentOverlapPct: 100,
      consolidationCandidate: true,
    });

    // Coverage gaps: sec.audit (global -> high, draftEmployeeCount = 1), billing.reconcile (project -> medium, draft = 0)
    // legacy.disabled is ignored because enabled=false
    expect(result.coverageGaps.map((g) => g.capabilityKey)).toEqual([
      "sec.audit",
      "billing.reconcile",
    ]);
    expect(result.coverageGaps[0]).toMatchObject({
      capabilityKey: "sec.audit",
      severity: "high",
      draftEmployeeCount: 1,
    });
    expect(result.coverageGaps[1]).toMatchObject({
      capabilityKey: "billing.reconcile",
      severity: "medium",
      draftEmployeeCount: 0,
    });

    // Sole capability carrier flag on cells
    const pgMigrateCell = result.cells.find(
      (c) => c.employeeId === EMP_DBA && c.capabilityKey === "pg.migrate",
    )!;
    expect(pgMigrateCell.isSoleCapabilityCarrier).toBe(true);
    expect(pgMigrateCell.hasProd).toBe(true);

    // Summary KPIs
    expect(result.summary).toMatchObject({
      totalEmployees: 5,
      activeEmployees: 4,
      declaredCapabilities: 8,
      coveredCapabilities: 6,
      coverageRatePct: 75,
      spofCount: 4,
      criticalSpofCount: 3,
      overlapPairCount: 1,
      coverageGapCount: 2,
      prodEmployeesCount: 3,
      scopedToGrants: false,
    });
  });

  it("ignores pairs of empty-capability employees to prevent false-positive consolidation alerts", () => {
    const emptyFleet: SkillMatrixEmployeeInput[] = [
      {
        id: EMP_SRE_1,
        name: "Blank-A",
        status: "published",
        capabilities: [],
        environments: ["prod"],
      },
      {
        id: EMP_SRE_2,
        name: "Blank-B",
        status: "published",
        capabilities: [],
        environments: ["prod"],
      },
    ];
    const matrix = buildSkillMatrix(emptyFleet, [], [], [], []);
    expect(matrix.overlapPairs).toEqual([]);
  });

  it("infers dev/staging/prod tokens accurately from env keys and descriptions", () => {
    expect(inferEnvironmentFromText("PROD_DB_URL")).toBe("prod");
    expect(inferEnvironmentFromText("STAGING_API_HOST")).toBe("staging");
    expect(inferEnvironmentFromText("DEV_MOCK_URL")).toBe("dev");
    expect(
      inferEnvironmentFromText("GENERIC_TOKEN", "for production use"),
    ).toBe("prod");
    expect(inferEnvironmentFromText("GITHUB_TOKEN")).toBeNull();
  });

  it("produces blocked handover plan when dependencies have no qualified replacement", () => {
    const dbaEmp = baseEmployees.find((e) => e.id === EMP_DBA)!;
    const candidates = baseEmployees.filter((e) => e.id !== EMP_DBA);
    const bindingsByCand = new Map<string, SkillMatrixEnvBindingInput[]>([
      [EMP_SRE_1, baseBindings.filter((b) => b.employeeId === EMP_SRE_1)],
      [EMP_SRE_2, baseBindings.filter((b) => b.employeeId === EMP_SRE_2)],
      [EMP_DEV_QA, baseBindings.filter((b) => b.employeeId === EMP_DEV_QA)],
    ]);

    const plan = buildHandoverPlan(
      dbaEmp,
      {
        triggers: baseTriggers.filter((t) => t.employeeId === EMP_DBA),
        graphNodes: baseGraphNodes.filter((n) => n.employeeId === EMP_DBA),
        envBindings: baseBindings.filter((b) => b.employeeId === EMP_DBA),
        grants: [
          {
            id: "grant-dba-1",
            employeeId: EMP_DBA,
            principalKind: "user",
            userId: 7,
            capabilitySubset: ["pg.migrate"],
          },
        ],
        ownedGraphs: [
          {
            graphId: "graph-standalone-owner",
            graphName: "Nightly Warehouse ETL",
            graphVersion: 2,
            environment: "prod",
          },
        ],
      },
      candidates,
      {
        action: "archive",
        reason: "Consolidating DB operations",
        includeDraftCandidates: true,
        minOverlapPct: 50,
        candidateBindingsByEmployeeId: bindingsByCand,
        generatedAt: FIXED_NOW.toISOString(),
      },
    );

    expect(plan.dryRun).toBe(true);
    expect(plan.action).toBe("archive");
    expect(plan.reason).toBe("Consolidating DB operations");
    expect(plan.safeToPause).toBe(false);
    expect(plan.readiness).toBe("blocked");

    // 1 cron + 1 topic + 1 node + 1 owned graph + 1 env binding + 1 grant = 6 checklist items
    expect(plan.checklist).toHaveLength(6);
    expect(plan.blockers).toHaveLength(6);
    expect(plan.blockers.map((b) => b.code)).toEqual(
      expect.arrayContaining([
        "NO_QUALIFIED_REPLACEMENT_TRIGGER",
        "NO_QUALIFIED_REPLACEMENT_TOPIC",
        "NO_QUALIFIED_REPLACEMENT_ORCHESTRATION",
        "GRAPH_OWNER_NO_REPLACEMENT",
        "NO_QUALIFIED_REPLACEMENT_ENV_BINDING",
        "NO_QUALIFIED_REPLACEMENT_GRANT",
      ]),
    );

    // Every candidate only shares 1/3 capabilities (logs.query = 33.3%) -> below 50% threshold
    const sreCand = plan.candidates.find((c) => c.employeeId === EMP_SRE_1)!;
    expect(sreCand.capabilityOverlapPct).toBe(33.3);
    expect(sreCand.qualified).toBe(false);
    expect(sreCand.missingCapabilities).toEqual(["pg.backup", "pg.migrate"]);

    // Verify zero secret leakage in env binding metadata
    const envItem = plan.checklist.find((i) => i.category === "env_binding")!;
    expect(envItem.metadata).toEqual({
      envKey: "PROD_PG_CREDENTIAL",
      valueKind: "credential_ref",
      hasCredentialRef: true,
      description: null,
    });
    expect("plainValue" in envItem.metadata).toBe(false);
  });

  it("ranks best replacement candidates and marks safeToPause=true when all items have qualified backups", () => {
    const sre1 = baseEmployees.find((e) => e.id === EMP_SRE_1)!;
    const candidates = baseEmployees.filter((e) => e.id !== EMP_SRE_1);
    const bindingsByCand = new Map<string, SkillMatrixEnvBindingInput[]>([
      [EMP_SRE_2, baseBindings.filter((b) => b.employeeId === EMP_SRE_2)],
      [EMP_DBA, baseBindings.filter((b) => b.employeeId === EMP_DBA)],
      [EMP_DEV_QA, baseBindings.filter((b) => b.employeeId === EMP_DEV_QA)],
    ]);

    const plan = buildHandoverPlan(
      sre1,
      {
        triggers: [baseTriggers[1]], // trig-sre-solo (prod)
        graphNodes: [baseGraphNodes[1]], // node-sre-resilient (prod, fallback=EMP_SRE_2)
        envBindings: [baseBindings[0]], // PROD_CLUSTER_ENDPOINT
        grants: [
          {
            id: "grant-sre-1",
            employeeId: EMP_SRE_1,
            principalKind: "user",
            userId: 12,
            capabilitySubset: ["k8s.read", "logs.query"],
          },
        ],
      },
      candidates,
      {
        action: "pause",
        candidateBindingsByEmployeeId: bindingsByCand,
        candidateLoadByEmployeeId: new Map([[EMP_SRE_2, 2]]),
      },
    );

    expect(plan.safeToPause).toBe(true);
    expect(plan.readiness).toBe("needs_handover");
    expect(plan.blockers).toEqual([]);
    expect(plan.checklist).toHaveLength(4);
    for (const item of plan.checklist) {
      expect(item.hasQualifiedReplacement).toBe(true);
      expect(item.isBlocker).toBe(false);
      expect(item.recommendedReplacementId).toBe(EMP_SRE_2);
      expect(item.recommendedOverlapPct).toBe(100);
    }

    // SRE-Beta (100% cap + 100% env) ranked #1 ahead of QA-Sandbox (100% cap + 0% prod/staging env) and DBA-Core (25% cap)
    expect(plan.candidates[0]).toMatchObject({
      employeeId: EMP_SRE_2,
      capabilityOverlapPct: 100,
      environmentMatchPct: 100,
      compositeScore: 100,
      qualified: true,
    });
  });

  it("marks readiness=safe when target employee has zero active dependencies", () => {
    const plan = buildHandoverPlan(
      baseEmployees[3],
      { triggers: [], graphNodes: [], envBindings: [], grants: [] },
      [baseEmployees[0]],
    );
    expect(plan.safeToPause).toBe(true);
    expect(plan.readiness).toBe("safe");
    expect(plan.checklist).toEqual([]);
    expect(plan.blockers).toEqual([]);
  });
});

describe("EmployeeSkillMatrixService — SQL scoping, 42P01 fail-open & error handling", () => {
  interface MockDbState {
    employees: Record<string, unknown>[];
    versions: Record<string, unknown>[];
    bindings: Record<string, unknown>[];
    capabilities: Record<string, unknown>[];
    triggers: Record<string, unknown>[];
    triggerRuns: Record<string, unknown>[];
    topicSubs: Record<string, unknown>[];
    orchNodes: Record<string, unknown>[];
    ownedGraphs: Record<string, unknown>[];
    grants: Record<string, unknown>[];
    failWith42P01?: ReadonlySet<string>;
  }

  function createMockDataSource(state: MockDbState) {
    const executedSql: string[] = [];

    const query = jest.fn(async (sql: string, params: unknown[] = []) => {
      executedSql.push(sql);
      const fail = state.failWith42P01 ?? new Set<string>();

      if (sql.includes('FROM "employee_grant"')) {
        if (fail.has("employee_grant")) {
          throw makePg42P01Error("employee_grant");
        }
        if (sql.includes("SELECT DISTINCT")) {
          const userId = params[0];
          const matchedIds = Array.from(
            new Set(
              state.grants
                .filter(
                  (g) =>
                    g.userId === userId &&
                    g.principalKind === "user" &&
                    g.status === "active",
                )
                .map((g) => g.employeeId),
            ),
          );
          return matchedIds.map((employeeId) => ({ employeeId }));
        }
        const ids = (params[1] as string[]) ?? [];
        return state.grants.filter((g) => ids.includes(String(g.employeeId)));
      }

      if (sql.includes('FROM "employee"')) {
        if (fail.has("employee")) throw makePg42P01Error("employee");
        if (sql.includes('WHERE e."id" = $1')) {
          const targetId = String(params[0]).toLowerCase();
          return state.employees.filter(
            (e) => String(e.id).toLowerCase() === targetId,
          );
        }
        if (sql.includes('e."id" = ANY($1::uuid[])')) {
          const ids = (params[0] as string[]) ?? [];
          return state.employees.filter((e) => ids.includes(String(e.id)));
        }
        return state.employees;
      }

      if (sql.includes('FROM "employee_version"')) {
        if (fail.has("employee_version")) {
          throw makePg42P01Error("employee_version");
        }
        const ids = (params[0] as string[]) ?? [];
        return state.versions.filter((v) => ids.includes(String(v.employeeId)));
      }

      if (sql.includes('FROM "employee_env_bindings"')) {
        if (fail.has("employee_env_bindings")) {
          throw makePg42P01Error("employee_env_bindings");
        }
        const ids = (params[0] as string[]) ?? [];
        return state.bindings.filter((b) => ids.includes(String(b.employeeId)));
      }

      if (sql.includes('FROM "capabilities"')) {
        if (fail.has("capabilities")) throw makePg42P01Error("capabilities");
        return state.capabilities;
      }

      if (sql.includes('FROM "employee_trigger_runs"')) {
        if (fail.has("employee_trigger_runs")) {
          throw makePg42P01Error("employee_trigger_runs");
        }
        return state.triggerRuns;
      }

      if (sql.includes('FROM "employee_trigger"')) {
        if (fail.has("employee_trigger")) {
          throw makePg42P01Error("employee_trigger");
        }
        const ids = (params[0] as string[]) ?? [];
        return state.triggers.filter((t) => ids.includes(String(t.employeeId)));
      }

      if (sql.includes('FROM "agent_topic_subscriptions"')) {
        if (fail.has("agent_topic_subscriptions")) {
          throw makePg42P01Error("agent_topic_subscriptions");
        }
        const ids = (params[0] as string[]) ?? [];
        return state.topicSubs.filter((s) => ids.includes(String(s.targetId)));
      }

      if (sql.includes('FROM "orchestration_node"')) {
        if (fail.has("orchestration_node")) {
          throw makePg42P01Error("orchestration_node");
        }
        return state.orchNodes;
      }

      if (sql.includes('FROM "orchestration_graph"')) {
        if (fail.has("orchestration_graph")) {
          throw makePg42P01Error("orchestration_graph");
        }
        return state.ownedGraphs.filter((g) => g.ownerEmployeeId === params[0]);
      }

      return [];
    });

    return {
      dataSource: { query } as unknown as DataSource,
      query,
      executedSql,
    };
  }

  function makeFullState(failWith42P01?: ReadonlySet<string>): MockDbState {
    return {
      employees: [
        {
          id: EMP_SRE_1,
          projectId: PROJ_CORE,
          name: "SRE-Alpha",
          title: "Ops Responder",
          grade: "L2",
          currentVersionId: "ver-1",
          status: "published",
        },
        {
          id: EMP_DBA,
          projectId: PROJ_CORE,
          name: "DBA-Core",
          title: "DB Admin",
          grade: "L2",
          currentVersionId: "ver-2",
          status: "published",
        },
      ],
      versions: [
        {
          id: "ver-1",
          employeeId: EMP_SRE_1,
          version: 1,
          capabilitySet: ["k8s.read", "logs.query"],
          status: "published",
        },
        {
          id: "ver-2",
          employeeId: EMP_DBA,
          version: 1,
          capabilitySet: ["pg.migrate", "logs.query"],
          status: "published",
        },
      ],
      bindings: [
        {
          id: "b-1",
          employeeId: EMP_SRE_1,
          envKey: "PROD_K8S_URL",
          valueKind: "plain_config",
          credentialId: null,
          description: "Prod cluster",
          enabled: true,
        },
        {
          id: "b-2",
          employeeId: EMP_DBA,
          envKey: "PROD_PG_SECRET",
          valueKind: "credential_ref",
          credentialId: "cred-1",
          description: "Prod DB cred",
          enabled: true,
        },
      ],
      capabilities: [
        {
          id: "c-1",
          key: "k8s.read",
          kind: "mcp",
          label: "K8s Read",
          visibility: "global",
          enabled: true,
          owner: null,
          backer: null,
        },
        {
          id: "c-2",
          key: "pg.migrate",
          kind: "skill",
          label: "PG Migrate",
          visibility: "global",
          enabled: true,
          owner: null,
          backer: null,
        },
        {
          id: "c-3",
          key: "sec.audit",
          kind: "skill",
          label: "Security Audit",
          visibility: "global",
          enabled: true,
          owner: "sec",
          backer: null,
        },
      ],
      triggers: [
        {
          id: "t-1",
          employeeId: EMP_DBA,
          employeeVersionId: "ver-2",
          kind: "cron",
          cronExpression: "0 3 * * *",
          timezone: "UTC",
          params: { name: "Nightly DB Audit", environment: "prod" },
          enabled: true,
          nextRunAt: "2026-12-28T03:00:00.000Z",
          lastRunAt: "2026-12-27T03:00:00.000Z",
          consecutiveFailures: 0,
        },
      ],
      triggerRuns: [
        {
          triggerId: "t-1",
          employeeId: EMP_DBA,
          runCount: 14,
          lastStartedAt: "2026-12-27T03:00:00.000Z",
        },
      ],
      topicSubs: [
        {
          id: "sub-1",
          name: "PG Alert Listener",
          description: null,
          projectId: PROJ_CORE,
          topicPattern: "db.alert.*",
          targetKind: "employee",
          targetId: EMP_DBA,
          enabled: true,
          lastMatchedAt: null,
          matchCount: 3,
        },
      ],
      orchNodes: [
        {
          id: "node-1",
          graphId: "g-1",
          graphName: "Prod Release",
          graphVersion: 1,
          graphStatus: "active",
          graphOwnerEmployeeId: EMP_DBA,
          nodeKey: "migrate_db",
          nodeType: "employee_node",
          config: {
            employeeId: EMP_DBA,
            environment: "prod",
            requiredCapabilities: ["pg.migrate"],
          },
          slaMs: 60000,
        },
      ],
      ownedGraphs: [
        {
          graphId: "g-1",
          graphName: "Prod Release",
          graphVersion: 1,
          ownerEmployeeId: EMP_DBA,
        },
      ],
      grants: [
        {
          id: "gr-1",
          employeeId: EMP_SRE_1,
          userId: USER_ACTOR.id,
          principalKind: "user",
          principalRef: null,
          capabilitySubset: [],
          expiryAt: null,
          status: "active",
          grantedBy: "admin",
          grantedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
      failWith42P01,
    };
  }

  it("scopes non-ADMIN USER strictly to employees with active employee_grant while ADMIN sees full fleet", async () => {
    const { dataSource, executedSql } = createMockDataSource(makeFullState());
    const service = new EmployeeSkillMatrixService(dataSource);

    const adminView = await service.getSkillMatrix({}, ADMIN_ACTOR, FIXED_NOW);
    expect(adminView.summary.scopedToGrants).toBe(false);
    expect(adminView.employees.map((e) => e.employeeId)).toEqual([
      EMP_DBA,
      EMP_SRE_1,
    ]);
    expect(adminView.spofs).toHaveLength(3);

    // Security check: SQL must NEVER select plain_value from employee_env_bindings
    for (const sql of executedSql) {
      expect(sql.toLowerCase()).not.toContain("plain_value");
    }

    const userView = await service.getSkillMatrix({}, USER_ACTOR, FIXED_NOW);
    expect(userView.summary.scopedToGrants).toBe(true);
    expect(userView.employees.map((e) => e.employeeId)).toEqual([EMP_SRE_1]);
    expect(userView.spofs).toEqual([]);
  });

  it("returns empty scoped fleet when non-ADMIN USER has zero active grants", async () => {
    const state = makeFullState();
    state.grants = [];
    const { dataSource } = createMockDataSource(state);
    const service = new EmployeeSkillMatrixService(dataSource);

    const result = await service.getSkillMatrix({}, USER_ACTOR, FIXED_NOW);
    expect(result.summary.scopedToGrants).toBe(true);
    expect(result.employees).toEqual([]);
    expect(result.cells).toEqual([]);
    expect(result.spofs).toEqual([]);
  });

  it("degrades fail-open on PostgreSQL 42P01 undefined_table errors and reports degradedSources", async () => {
    const missingTables = new Set([
      "employee_env_bindings",
      "employee_trigger_runs",
      "agent_topic_subscriptions",
      "orchestration_node",
    ]);
    const { dataSource } = createMockDataSource(makeFullState(missingTables));
    const service = new EmployeeSkillMatrixService(dataSource);

    const matrix = await service.getSkillMatrix({}, ADMIN_ACTOR, FIXED_NOW);
    expect(matrix.employees).toHaveLength(2);
    expect(matrix.degradedSources).toEqual(
      expect.arrayContaining([
        SKILL_MATRIX_SOURCES.employeeEnvBindings,
        SKILL_MATRIX_SOURCES.employeeTriggerRuns,
        SKILL_MATRIX_SOURCES.agentTopicSubscriptions,
        SKILL_MATRIX_SOURCES.orchestrationNode,
      ]),
    );

    const handover = await service.getHandoverPlan(
      EMP_DBA,
      { action: "pause" },
      FIXED_NOW,
    );
    expect(handover.dryRun).toBe(true);
    expect(handover.degradedSources).toEqual(
      expect.arrayContaining([
        SKILL_MATRIX_SOURCES.employeeEnvBindings,
        SKILL_MATRIX_SOURCES.agentTopicSubscriptions,
        SKILL_MATRIX_SOURCES.orchestrationNode,
      ]),
    );
  });

  it("throws EMPLOYEE_NOT_FOUND for missing or malformed employeeId on handover-plan", async () => {
    const { dataSource } = createMockDataSource(makeFullState());
    const service = new EmployeeSkillMatrixService(dataSource);

    await expect(
      service.getHandoverPlan(EMP_MISSING, {}, FIXED_NOW),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EMPLOYEE_NOT_FOUND,
    });

    await expect(
      service.getHandoverPlan("not-a-uuid", {}, FIXED_NOW),
    ).rejects.toThrow(NotFoundException);
  });

  it("supports spofOnly filter on GET /employees/skill-matrix", async () => {
    const { dataSource } = createMockDataSource(makeFullState());
    const service = new EmployeeSkillMatrixService(dataSource);

    const filtered = await service.getSkillMatrix(
      { spofOnly: true },
      ADMIN_ACTOR,
      FIXED_NOW,
    );
    expect(filtered.employees.map((e) => e.employeeId)).toEqual([EMP_DBA]);
    expect(filtered.employees[0].isSpofOwner).toBe(true);
  });

  it("filters private and admin-only project capabilities for non-ADMIN callers using capability-visibility rules", async () => {
    const state = makeFullState();
    state.capabilities = [
      {
        id: "c-global",
        key: "k8s.read",
        kind: "mcp",
        label: "K8s Read",
        visibility: "global",
        enabled: true,
        createdBy: null,
        owner: null,
        backer: null,
      },
      {
        id: "c-own-priv-id",
        key: "own.private.byid",
        kind: "skill",
        label: "Own Private By ID",
        visibility: "private",
        enabled: true,
        createdBy: `user:${USER_ACTOR.id}|${USER_ACTOR.username}`,
        owner: null,
        backer: null,
      },
      {
        id: "c-own-priv-legacy",
        key: "own.private.legacy",
        kind: "skill",
        label: "Own Private Legacy",
        visibility: "private",
        enabled: true,
        createdBy: null,
        owner: USER_ACTOR.username,
        backer: null,
      },
      {
        id: "c-other-priv",
        key: "other.private.secret",
        kind: "skill",
        label: "Other User Private Cap",
        visibility: "private",
        enabled: true,
        createdBy: "user:999|mallory",
        owner: "user:999|mallory",
        backer: null,
      },
      {
        id: "c-project-only",
        key: "project.restricted.cap",
        kind: "skill",
        label: "Project Scoped Cap",
        visibility: "project",
        enabled: true,
        createdBy: `user:${USER_ACTOR.id}|${USER_ACTOR.username}`,
        owner: null,
        backer: null,
      },
    ];

    const { dataSource, executedSql } = createMockDataSource(state);
    const service = new EmployeeSkillMatrixService(dataSource);

    const userMatrix = await service.getSkillMatrix({}, USER_ACTOR, FIXED_NOW);
    const userColumnKeys = userMatrix.capabilityColumns.map((c) => c.key);
    const userGapKeys = userMatrix.coverageGaps.map((g) => g.capabilityKey);

    expect(userColumnKeys).toContain("k8s.read");
    expect(userColumnKeys).toContain("own.private.byid");
    expect(userColumnKeys).toContain("own.private.legacy");
    expect(userColumnKeys).not.toContain("other.private.secret");
    expect(userColumnKeys).not.toContain("project.restricted.cap");
    expect(userGapKeys).not.toContain("other.private.secret");
    expect(userGapKeys).not.toContain("project.restricted.cap");

    const userCapSql = executedSql.find((sql) =>
      sql.includes('FROM "capabilities"'),
    );
    expect(userCapSql).toBeDefined();
    expect(userCapSql).toContain('c."createdBy"');
    expect(userCapSql).toContain(`c."visibility" = 'global'`);
    expect(userCapSql).toContain(`c."visibility" = 'private'`);

    // ADMIN sees all capabilities including other users' private and project capabilities
    const adminMatrix = await service.getSkillMatrix(
      {},
      ADMIN_ACTOR,
      FIXED_NOW,
    );
    const adminColumnKeys = adminMatrix.capabilityColumns.map((c) => c.key);
    expect(adminColumnKeys).toEqual(
      expect.arrayContaining([
        "k8s.read",
        "own.private.byid",
        "own.private.legacy",
        "other.private.secret",
        "project.restricted.cap",
      ]),
    );
  });

  it("normalizes uppercase UUIDs in getHandoverPlan using targetRow.id so downstream matching does not crash", async () => {
    const EMP_HEX = "aaaa1111-bbbb-4ccc-8ddd-eeeeeeeeffff";
    const state = makeFullState();
    state.employees.push({
      id: EMP_HEX,
      projectId: PROJ_CORE,
      name: "Hex-UUID-Employee",
      title: "Platform Responder",
      grade: "L2",
      currentVersionId: "ver-hex",
      status: "published",
    });
    state.versions.push({
      id: "ver-hex",
      employeeId: EMP_HEX,
      version: 1,
      capabilitySet: ["k8s.read", "logs.query"],
      status: "published",
    });
    state.bindings.push({
      id: "b-hex",
      employeeId: EMP_HEX,
      envKey: "PROD_HEX_ENDPOINT",
      valueKind: "plain_config",
      credentialId: null,
      description: "Hex prod binding",
      enabled: true,
    });
    state.triggers.push({
      id: "t-hex",
      employeeId: EMP_HEX,
      employeeVersionId: "ver-hex",
      kind: "cron",
      cronExpression: "0 4 * * *",
      timezone: "UTC",
      params: { name: "Hex Nightly Check", environment: "prod" },
      enabled: true,
      nextRunAt: "2026-12-28T04:00:00.000Z",
      lastRunAt: "2026-12-27T04:00:00.000Z",
      consecutiveFailures: 0,
    });
    state.ownedGraphs.push({
      graphId: "g-hex",
      graphName: "Hex Graph",
      graphVersion: 1,
      ownerEmployeeId: EMP_HEX,
    });
    state.grants.push({
      id: "gr-hex",
      employeeId: EMP_HEX,
      userId: USER_ACTOR.id,
      principalKind: "user",
      principalRef: null,
      capabilitySubset: ["k8s.read"],
      expiryAt: null,
      status: "active",
      grantedBy: "admin",
      grantedAt: "2026-12-01T00:00:00.000Z",
    });

    const { dataSource } = createMockDataSource(state);
    const service = new EmployeeSkillMatrixService(dataSource);

    const uppercaseId = EMP_HEX.toUpperCase();
    expect(uppercaseId).not.toBe(EMP_HEX);

    const plan = await service.getHandoverPlan(
      uppercaseId,
      { action: "pause" },
      FIXED_NOW,
    );

    expect(plan.targetEmployee.employeeId).toBe(EMP_HEX);
    expect(plan.targetEmployee.name).toBe("Hex-UUID-Employee");
    expect(plan.candidates.some((c) => c.employeeId === EMP_HEX)).toBe(false);
    expect(plan.checklist.map((i) => i.category)).toEqual(
      expect.arrayContaining([
        "cron_trigger",
        "orchestration_slot",
        "env_binding",
        "user_grant",
      ]),
    );
  });
});

describe("EmployeeSkillMatrixController — authz & route metadata hygiene", () => {
  it("declares JwtAuthGuard, class @Roles(ADMIN, USER), POST @Roles(ADMIN) + HTTP 200, and NO @WriteGuard", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, EmployeeSkillMatrixController),
    ).toBe("employees/skill-matrix");

    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      EmployeeSkillMatrixController,
    ) as unknown[];
    expect(guards).toContain(JwtAuthGuard);

    const classRoles = Reflect.getMetadata(
      ROLES_KEY,
      EmployeeSkillMatrixController,
    ) as UserRole[];
    expect(classRoles).toEqual([UserRole.ADMIN, UserRole.USER]);

    const getHandler = EmployeeSkillMatrixController.prototype.getSkillMatrix;
    const postHandler =
      EmployeeSkillMatrixController.prototype.buildHandoverPlan;

    // GET inherits class @Roles(ADMIN, USER) and has no @WriteGuard
    expect(Reflect.getMetadata(ROLES_KEY, getHandler)).toBeUndefined();
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, getHandler)).toBeUndefined();

    // POST overrides @Roles(ADMIN), returns HTTP 200, and has NO @WriteGuard
    expect(Reflect.getMetadata(ROLES_KEY, postHandler)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, postHandler)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, postHandler)).toBeUndefined();
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, EmployeeSkillMatrixController),
    ).toBeUndefined();
  });
});
