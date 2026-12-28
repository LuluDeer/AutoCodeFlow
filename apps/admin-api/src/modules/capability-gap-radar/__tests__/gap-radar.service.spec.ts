import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import { GapRadarQueryDto, PromoteGapMemoryDto } from "../dto/gap-radar.dto";
import { CapabilityGapRadarController } from "../gap-radar.controller";
import {
  CapabilityGapRadarService,
  buildGapRadarReport,
  computeHealthScore,
  computeP95Ms,
  normalizeWindowDays,
} from "../gap-radar.service";
import {
  GAP_RADAR_AUDIT_ACTION_PROMOTE,
  type ApprovalFrictionRow,
  type CatalogCapabilityRow,
  type EmployeeRadarRow,
  type MemorySignalRow,
  type ToolCallSignalRow,
} from "../gap-radar.types";

const EMP_A = "11111111-1111-4111-8111-111111111111";
const EMP_B = "22222222-2222-4222-8222-222222222222";
const MEM_1 = "33333333-3333-4333-8333-333333333333";
const MEM_2 = "44444444-4444-4444-8444-444444444444";
const MEM_OTHER = "55555555-5555-4555-8555-555555555555";
const SOP_ID = "66666666-6666-4666-8666-666666666666";
const VER_1 = "77777777-7777-4777-8777-777777777777";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "ops-admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: AuthUser = {
  id: 9,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const FIXED_NOW = new Date("2026-12-26T12:00:00.000Z");

interface MockDbConfig {
  employee?: EmployeeRadarRow | null;
  grantExists?: boolean;
  grantError?: Error;
  boundCapabilities?: string[];
  boundCapabilitiesError?: Error;
  toolCalls?: ToolCallSignalRow[];
  toolCallsError?: Error;
  approvals?: ApprovalFrictionRow[];
  approvalsError?: Error;
  memories?: MemorySignalRow[];
  memoriesError?: Error;
  memoryById?: Record<string, MemorySignalRow>;
  catalogCapabilities?: CatalogCapabilityRow[];
  catalogCapabilitiesError?: Error;
  existingSlugs?: Set<string>;
  insertSopError?: Error;
}

function makePgMissingTableError(table: string): Error & { code: string } {
  const err = new Error(`relation "${table}" does not exist`) as Error & {
    code: string;
  };
  err.code = "42P01";
  return err;
}

function createMockHarness(cfg: MockDbConfig = {}) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const insertedSops: Array<{
    slug: string;
    title: string;
    frontMatterJson: Record<string, unknown>;
    bodyMarkdown: string;
    createdBy: string;
  }> = [];

  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });

      if (sql.includes('FROM "employee"') && !sql.includes("employee_")) {
        if (cfg.employee === null) return [];
        return [
          cfg.employee ?? {
            id: EMP_A,
            name: "Ops Analyst",
            status: "published",
            currentVersionId: VER_1,
          },
        ];
      }

      if (sql.includes('FROM "employee_grant"')) {
        if (cfg.grantError) throw cfg.grantError;
        return cfg.grantExists ? [{ id: "grant-1" }] : [];
      }

      if (sql.includes('FROM "employee_version"')) {
        if (cfg.boundCapabilitiesError) throw cfg.boundCapabilitiesError;
        return [{ capabilitySet: cfg.boundCapabilities ?? [] }];
      }

      if (sql.includes('FROM "agent_tool_calls"')) {
        if (cfg.toolCallsError) throw cfg.toolCallsError;
        return cfg.toolCalls ?? [];
      }

      if (sql.includes('FROM "agent_approvals"')) {
        if (cfg.approvalsError) throw cfg.approvalsError;
        return cfg.approvals ?? [];
      }

      if (sql.includes('FROM "capabilities"')) {
        if (cfg.catalogCapabilitiesError) throw cfg.catalogCapabilitiesError;
        return cfg.catalogCapabilities ?? [];
      }

      if (sql.includes('FROM "memory"') && sql.includes('WHERE "id" = $1')) {
        const memId = String(params[0]);
        const hit = cfg.memoryById?.[memId];
        return hit ? [hit] : [];
      }

      if (sql.includes('FROM "memory"')) {
        if (cfg.memoriesError) throw cfg.memoriesError;
        return cfg.memories ?? [];
      }

      if (sql.includes('SELECT 1 FROM "sops"')) {
        const slug = String(params[0]);
        return cfg.existingSlugs?.has(slug) ? [{ "?column?": 1 }] : [];
      }

      if (sql.includes('INSERT INTO "sops"')) {
        if (cfg.insertSopError) throw cfg.insertSopError;
        const [slug, title, fmRaw, bodyMarkdown, createdBy] = params as [
          string,
          string,
          string,
          string,
          string,
        ];
        insertedSops.push({
          slug,
          title,
          frontMatterJson: JSON.parse(fmRaw) as Record<string, unknown>,
          bodyMarkdown,
          createdBy,
        });
        return [{ id: SOP_ID, slug, title, status: "draft" }];
      }

      return [];
    }),
  } as unknown as DataSource;

  const auditLog = jest.fn(async () => undefined);
  const audit = { log: auditLog } as unknown as AuditService;

  const service = new CapabilityGapRadarService(dataSource, audit);
  return { service, dataSource, auditLog, queries, insertedSops };
}

describe("CapabilityGapRadar pure scoring & clustering", () => {
  it("computes deterministic health score with clamping [0, 100]", () => {
    expect(computeHealthScore({ p0Count: 0, p1Count: 0, p2Count: 0 })).toBe(
      100,
    );
    expect(computeHealthScore({ p0Count: 0, p1Count: 0, p2Count: 1 })).toBe(96);
    expect(computeHealthScore({ p0Count: 0, p1Count: 1, p2Count: 0 })).toBe(90);
    expect(computeHealthScore({ p0Count: 1, p1Count: 0, p2Count: 0 })).toBe(78);
    expect(computeHealthScore({ p0Count: 1, p1Count: 2, p2Count: 3 })).toBe(
      100 - 22 - 20 - 12,
    );
    expect(computeHealthScore({ p0Count: 10, p1Count: 5, p2Count: 5 })).toBe(0);
  });

  it("computes nearest-rank P95 latency and clamps windowDays into 1..90", () => {
    expect(computeP95Ms([])).toBeNull();
    expect(computeP95Ms([12_500])).toBe(12_500);
    const samples = Array.from({ length: 20 }, (_, i) => (i + 1) * 1000);
    // 95th percentile of 20 sorted values (1000..20000) => 19th item = 19000
    expect(computeP95Ms(samples)).toBe(19_000);

    expect(normalizeWindowDays(undefined)).toBe(14);
    expect(normalizeWindowDays(0)).toBe(1);
    expect(normalizeWindowDays(-7)).toBe(1);
    expect(normalizeWindowDays(150)).toBe(90);
    expect(normalizeWindowDays(30.9)).toBe(30);
  });

  it("clusters all 4 signals: friction gaps, error/latency bottlenecks, memory candidates, and health summary", () => {
    const toolCalls: ToolCallSignalRow[] = [
      // Tool 1: repeated denied calls for unbound catalog capability `notify.send`
      ...Array.from({ length: 5 }, (_, idx) => ({
        toolName: "notify.send",
        tier: "write",
        status: "denied",
        errorMessage: `UNMAPPED_TOOL: capability not granted Bearer sk-live-secret99887766554433221100 #${idx}`,
        durationMs: 120,
        createdAt: "2026-12-25T10:00:00.000Z",
      })),
      // Tool 2: slow & flaky tool hitting both error_bottleneck (failRate=0.5) and latency_bottleneck (p95=14500ms)
      {
        toolName: "jira_query_issues",
        tier: "read",
        status: "error",
        errorMessage: "Invalid argument schema: missing required param jql",
        durationMs: 14_500,
        createdAt: "2026-12-26T09:00:00.000Z",
      },
      {
        toolName: "jira_query_issues",
        tier: "read",
        status: "error",
        errorMessage: "Invalid argument schema: missing required param jql",
        durationMs: 11_200,
        createdAt: "2026-12-26T08:00:00.000Z",
      },
      {
        toolName: "jira_query_issues",
        tier: "read",
        status: "ok",
        errorMessage: null,
        durationMs: 900,
        createdAt: "2026-12-26T07:00:00.000Z",
      },
      {
        toolName: "jira_query_issues",
        tier: "read",
        status: "ok",
        errorMessage: null,
        durationMs: 850,
        createdAt: "2026-12-26T06:00:00.000Z",
      },
      // Tool 3: healthy tool -> should produce no gaps
      {
        toolName: "get_task_status",
        tier: "read",
        status: "ok",
        errorMessage: null,
        durationMs: 95,
        createdAt: "2026-12-26T05:00:00.000Z",
      },
    ];

    const approvals: ApprovalFrictionRow[] = [
      // Tool 4: repeated approval timeouts -> approval_friction
      {
        toolName: "deploy_release",
        status: "expired",
        reason:
          "Waiting on release manager approval for token=ghp_1234567890abcdefghijklmnop",
        createdAt: "2026-12-26T04:00:00.000Z",
      },
      {
        toolName: "deploy_release",
        status: "expired",
        reason: "Approval SLA exceeded",
        createdAt: "2026-12-25T04:00:00.000Z",
      },
      {
        toolName: "deploy_release",
        status: "denied",
        reason: "Rejected outside maintenance window",
        createdAt: "2026-12-24T04:00:00.000Z",
      },
    ];

    const memories: MemorySignalRow[] = [
      {
        id: MEM_1,
        employeeId: EMP_A,
        scope: "role",
        kind: "experience",
        outcome: "success",
        content:
          "Before retrying failed webhook deliveries, verify HTTP 429 Retry-After headers and rotate API_KEY=sk-proj-secret1234567890abcdef.",
        sensitivity: "internal",
        tags: "webhook,retry,ops",
        importance: 0.9,
        status: "active",
        accessCount: 8,
        vitality: 0.95,
        sourceType: "work_item",
        sourceId: "wi-1",
        updatedAt: "2026-12-26T01:00:00.000Z",
      },
      // Must be filtered out: archived
      {
        id: MEM_2,
        employeeId: EMP_A,
        scope: "role",
        kind: "experience",
        outcome: "success",
        content: "Old archived playbook that should never appear as candidate.",
        sensitivity: "internal",
        tags: "old",
        importance: 0.95,
        status: "archived",
        accessCount: 15,
        vitality: 1,
        sourceType: null,
        sourceId: null,
        updatedAt: "2026-12-26T01:00:00.000Z",
      },
      // Must be filtered out: private scope
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        employeeId: EMP_A,
        scope: "private",
        kind: "fact",
        outcome: null,
        content:
          "Private user preference that must stay isolated from shared SOPs.",
        sensitivity: "internal",
        tags: null,
        importance: 0.95,
        status: "active",
        accessCount: 12,
        vitality: 1,
        sourceType: null,
        sourceId: null,
        updatedAt: "2026-12-26T01:00:00.000Z",
      },
      // Must be filtered out: belongs to another employee
      {
        id: MEM_OTHER,
        employeeId: EMP_B,
        scope: "team",
        kind: "experience",
        outcome: "success",
        content:
          "Another employee's proven procedure that must not leak across employees.",
        sensitivity: "internal",
        tags: "team",
        importance: 0.95,
        status: "active",
        accessCount: 12,
        vitality: 1,
        sourceType: null,
        sourceId: null,
        updatedAt: "2026-12-26T01:00:00.000Z",
      },
    ];

    const catalogCapabilities: CatalogCapabilityRow[] = [
      {
        key: "notify.send",
        kind: "skill",
        label: "Notification Sender",
        description: "Send controlled notifications",
      },
      {
        key: "jira",
        kind: "mcp",
        label: "Jira MCP",
        description: "Query Jira issues",
      },
    ];

    const report = buildGapRadarReport({
      employeeId: EMP_A,
      employeeName: "Ops Analyst",
      windowDays: 14,
      toolCalls,
      approvals,
      memories,
      boundCapabilities: new Set<string>(),
      catalogCapabilities,
      signals: {
        toolCallsAvailable: true,
        approvalsAvailable: true,
        memoriesAvailable: true,
        capabilitiesAvailable: true,
      },
      now: FIXED_NOW,
    });

    expect(report.employeeId).toBe(EMP_A);
    expect(report.windowDays).toBe(14);
    expect(report.generatedAt).toBe(FIXED_NOW.toISOString());

    // Signal 1: notify.send tool_friction -> recommends binding catalog capability
    const notifyFriction = report.gaps.find(
      (g) => g.toolName === "notify.send" && g.category === "tool_friction",
    );
    expect(notifyFriction).toBeDefined();
    expect(notifyFriction?.severity).toBe("p1");
    expect(notifyFriction?.count).toBe(5);
    expect(notifyFriction?.recommendation.action).toBe(
      "bind_catalog_capability",
    );
    expect(notifyFriction?.recommendation.suggestedCapabilityKey).toBe(
      "notify.send",
    );
    // Secret scrubbed in sampleError
    expect(notifyFriction?.sampleError).not.toContain(
      "sk-live-secret99887766554433221100",
    );
    expect(notifyFriction?.sampleError).toContain("[REDACTED]");

    // Signal 1: deploy_release approval_friction -> recommends approval policy review & scrubs token
    const deployApproval = report.gaps.find(
      (g) =>
        g.toolName === "deploy_release" && g.category === "approval_friction",
    );
    expect(deployApproval).toBeDefined();
    expect(deployApproval?.count).toBe(3);
    expect(deployApproval?.approvalExpiredCount).toBe(2);
    expect(deployApproval?.approvalDeniedCount).toBe(1);
    expect(deployApproval?.recommendation.action).toBe(
      "review_approval_policy",
    );
    expect(deployApproval?.sampleError).not.toContain(
      "ghp_1234567890abcdefghijklmnop",
    );
    expect(deployApproval?.sampleError).toContain("[REDACTED]");

    // Signal 2: jira_query_issues triggers BOTH error_bottleneck (failRate=0.5) and latency_bottleneck (p95=14500ms)
    const jiraError = report.gaps.find(
      (g) =>
        g.toolName === "jira_query_issues" && g.category === "error_bottleneck",
    );
    const jiraLatency = report.gaps.find(
      (g) =>
        g.toolName === "jira_query_issues" &&
        g.category === "latency_bottleneck",
    );
    expect(jiraError).toBeDefined();
    expect(jiraError?.failRate).toBe(0.5);
    expect(jiraError?.recommendation.action).toBe("fix_tool_schema");
    expect(jiraLatency).toBeDefined();
    expect(jiraLatency?.p95Ms).toBe(14_500);
    expect(jiraLatency?.recommendation.action).toBe("optimize_tool_latency");

    // Healthy tool produces zero gaps
    expect(report.gaps.some((g) => g.toolName === "get_task_status")).toBe(
      false,
    );

    // Signal 3: Only MEM_1 survives filtering, and its secret is scrubbed in excerpt
    expect(report.promotionCandidates).toHaveLength(1);
    expect(report.promotionCandidates[0].memoryId).toBe(MEM_1);
    expect(report.promotionCandidates[0].confidenceScore).toBeGreaterThan(0.8);
    expect(report.promotionCandidates[0].excerpt).not.toContain(
      "sk-proj-secret1234567890abcdef",
    );
    expect(report.promotionCandidates[0].excerpt).toContain("[REDACTED]");

    // Signal 4: Health summary counts match gaps[] exactly
    expect(report.gapCount).toBe(report.gaps.length);
    expect(report.p0Count + report.p1Count + report.p2Count).toBe(
      report.gapCount,
    );
    expect(report.healthScore).toBe(
      computeHealthScore({
        p0Count: report.p0Count,
        p1Count: report.p1Count,
        p2Count: report.p2Count,
      }),
    );
  });
});

describe("CapabilityGapRadarService integration logic", () => {
  it("fails open per optional signal when telemetry tables do not exist (42P01)", async () => {
    const { service } = createMockHarness({
      toolCallsError: makePgMissingTableError("agent_tool_calls"),
      approvalsError: makePgMissingTableError("agent_approvals"),
      memoriesError: makePgMissingTableError("memory"),
      catalogCapabilitiesError: makePgMissingTableError("capabilities"),
      boundCapabilitiesError: makePgMissingTableError("employee_version"),
    });

    const report = await service.getEmployeeGapRadar(EMP_A, 30, ADMIN_USER);
    expect(report.employeeId).toBe(EMP_A);
    expect(report.windowDays).toBe(30);
    expect(report.healthScore).toBe(100);
    expect(report.gapCount).toBe(0);
    expect(report.gaps).toEqual([]);
    expect(report.promotionCandidates).toEqual([]);
    expect(report.signals).toEqual({
      toolCallsAvailable: false,
      approvalsAvailable: false,
      memoriesAvailable: false,
      capabilitiesAvailable: false,
    });
  });

  it("enforces employee existence (404) and non-admin user grant access (403 fail-closed)", async () => {
    const missing = createMockHarness({ employee: null });
    await expect(
      missing.service.getEmployeeGapRadar(EMP_A, 14, ADMIN_USER),
    ).rejects.toMatchObject({
      errorCode: "CAPABILITY_GAP_RADAR_EMPLOYEE_NOT_FOUND",
    });

    const denied = createMockHarness({ grantExists: false });
    await expect(
      denied.service.getEmployeeGapRadar(EMP_A, 14, REGULAR_USER),
    ).rejects.toMatchObject({
      errorCode: "CAPABILITY_GAP_RADAR_EMPLOYEE_FORBIDDEN",
    });

    const grantTableMissing = createMockHarness({
      grantError: makePgMissingTableError("employee_grant"),
    });
    await expect(
      grantTableMissing.service.getEmployeeGapRadar(EMP_A, 14, REGULAR_USER),
    ).rejects.toMatchObject({
      errorCode: "CAPABILITY_GAP_RADAR_EMPLOYEE_FORBIDDEN",
    });

    const granted = createMockHarness({ grantExists: true });
    const report = await granted.service.getEmployeeGapRadar(
      EMP_A,
      7,
      REGULAR_USER,
    );
    expect(report.employeeId).toBe(EMP_A);
    expect(report.windowDays).toBe(7);
  });

  it("supports dryRun preview (default true) with secret scrubbing and zero DB/audit side effects", async () => {
    const memoryRow: MemorySignalRow = {
      id: MEM_1,
      employeeId: EMP_A,
      scope: "role",
      kind: "experience",
      outcome: "success",
      content:
        "1. Fetch health endpoint with Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U\n2. Check postgres://admin:supersecretpw@db.internal:5432/app connectivity.",
      sensitivity: "internal",
      tags: "http,incident",
      importance: 0.88,
      status: "active",
      accessCount: 6,
      vitality: 0.92,
      sourceType: "work_item",
      sourceId: "wi-99",
      updatedAt: "2026-12-26T00:00:00.000Z",
    };

    const { service, insertedSops, auditLog } = createMockHarness({
      memoryById: { [MEM_1]: memoryRow },
    });

    const preview = await service.promoteMemoryToSopDraft(
      EMP_A,
      {
        memoryId: MEM_1,
        targetKind: "sop_draft",
        title: "Webhook Incident Triage (token=sk-live-abcdef1234567890abcdef)",
      },
      ADMIN_USER,
    );

    expect(preview.dryRun).toBe(true);
    expect(preview.created).toBe(false);
    expect(preview.sopId).toBeNull();
    expect(preview.audited).toBe(false);
    expect(preview.status).toBe("draft");
    expect(preview.frontMatter.sourceMemoryId).toBe(MEM_1);
    expect(preview.frontMatter.promotedFromEmployeeId).toBe(EMP_A);
    expect(preview.markdown).toContain(`sourceMemoryId: "${MEM_1}"`);
    expect(preview.markdown).toContain(`promotedFromEmployeeId: "${EMP_A}"`);
    // All secrets scrubbed in title and markdown
    expect(preview.title).not.toContain("sk-live-abcdef1234567890abcdef");
    expect(preview.markdown).not.toContain("supersecretpw");
    expect(preview.markdown).not.toContain(
      "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    );
    expect(preview.markdown).toContain("[REDACTED");

    expect(insertedSops).toHaveLength(0);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it("inserts a draft Sop with unique slug and writes AuditService.log when dryRun=false", async () => {
    const memoryRow: MemorySignalRow = {
      id: MEM_1,
      employeeId: EMP_A,
      scope: "team",
      kind: "experience",
      outcome: "success",
      content:
        "Run kubectl rollout status and verify HTTP 200 health probe before closing release ticket.",
      sensitivity: "internal",
      tags: "release,http",
      importance: 0.9,
      status: "active",
      accessCount: 9,
      vitality: 1,
      sourceType: "work_item",
      sourceId: "wi-100",
      updatedAt: "2026-12-26T00:00:00.000Z",
    };

    const existingSlugs = new Set<string>([
      "craft-ops-analyst-release-probe-sop",
    ]);
    const { service, insertedSops, auditLog } = createMockHarness({
      memoryById: { [MEM_1]: memoryRow },
      existingSlugs,
    });

    const result = await service.promoteMemoryToSopDraft(
      EMP_A,
      {
        memoryId: MEM_1,
        targetKind: "sop_draft",
        title: "Release Probe SOP",
        dryRun: false,
      },
      ADMIN_USER,
    );

    expect(result.dryRun).toBe(false);
    expect(result.created).toBe(true);
    expect(result.sopId).toBe(SOP_ID);
    expect(result.audited).toBe(true);
    expect(result.slug).not.toBe("craft-ops-analyst-release-probe-sop");
    expect(result.slug).toMatch(
      /^craft-ops-analyst-release-probe-sop-33333333$/,
    );

    expect(insertedSops).toHaveLength(1);
    expect(insertedSops[0].createdBy).toBe("user:1");
    expect(insertedSops[0].frontMatterJson).toMatchObject({
      sourceMemoryId: MEM_1,
      promotedFromEmployeeId: EMP_A,
    });
    expect(insertedSops[0].bodyMarkdown).toContain(
      `sourceMemoryId: "${MEM_1}"`,
    );
    expect(insertedSops[0].bodyMarkdown).toContain(
      `promotedFromEmployeeId: "${EMP_A}"`,
    );

    expect(auditLog).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 1,
        username: "ops-admin",
        action: GAP_RADAR_AUDIT_ACTION_PROMOTE,
        resource: "sop",
        resourceId: SOP_ID,
        detail: expect.objectContaining({
          employeeId: EMP_A,
          memoryId: MEM_1,
          targetKind: "sop_draft",
          dryRun: false,
          sopId: SOP_ID,
        }),
      }),
    );
  });

  it("rejects cross-employee memory ownership (403) and ineligible memories (400) with zero writes", async () => {
    const otherEmployeeMemory: MemorySignalRow = {
      id: MEM_OTHER,
      employeeId: EMP_B,
      scope: "role",
      kind: "experience",
      outcome: "success",
      content: "Owned by employee B, not employee A.",
      sensitivity: "internal",
      tags: null,
      importance: 0.9,
      status: "active",
      accessCount: 5,
      vitality: 1,
      sourceType: null,
      sourceId: null,
      updatedAt: "2026-12-26T00:00:00.000Z",
    };

    const archivedMemory: MemorySignalRow = {
      ...otherEmployeeMemory,
      id: MEM_2,
      employeeId: EMP_A,
      status: "archived",
    };

    const privateMemory: MemorySignalRow = {
      ...otherEmployeeMemory,
      id: "88888888-8888-4888-8888-888888888888",
      employeeId: EMP_A,
      scope: "private",
    };

    const sensitiveMemory: MemorySignalRow = {
      ...otherEmployeeMemory,
      id: "99999999-9999-4999-8999-999999999999",
      employeeId: EMP_A,
      sensitivity: "sensitive",
    };

    const { service, insertedSops, auditLog } = createMockHarness({
      memoryById: {
        [MEM_OTHER]: otherEmployeeMemory,
        [MEM_2]: archivedMemory,
        [privateMemory.id]: privateMemory,
        [sensitiveMemory.id]: sensitiveMemory,
      },
    });

    await expect(
      service.promoteMemoryToSopDraft(
        EMP_A,
        { memoryId: MEM_OTHER, targetKind: "sop_draft", dryRun: false },
        ADMIN_USER,
      ),
    ).rejects.toMatchObject({
      errorCode: "CAPABILITY_GAP_RADAR_MEMORY_OWNERSHIP_MISMATCH",
    });

    await expect(
      service.promoteMemoryToSopDraft(
        EMP_A,
        { memoryId: MEM_2, targetKind: "sop_draft", dryRun: false },
        ADMIN_USER,
      ),
    ).rejects.toMatchObject({
      errorCode: "CAPABILITY_GAP_RADAR_MEMORY_NOT_ELIGIBLE",
    });

    await expect(
      service.promoteMemoryToSopDraft(
        EMP_A,
        { memoryId: privateMemory.id, targetKind: "sop_draft", dryRun: false },
        ADMIN_USER,
      ),
    ).rejects.toMatchObject({
      errorCode: "CAPABILITY_GAP_RADAR_MEMORY_NOT_ELIGIBLE",
    });

    await expect(
      service.promoteMemoryToSopDraft(
        EMP_A,
        {
          memoryId: sensitiveMemory.id,
          targetKind: "sop_draft",
          dryRun: false,
        },
        ADMIN_USER,
      ),
    ).rejects.toMatchObject({
      errorCode: "CAPABILITY_GAP_RADAR_MEMORY_NOT_ELIGIBLE",
    });

    await expect(
      service.promoteMemoryToSopDraft(
        EMP_A,
        {
          memoryId: "00000000-0000-4000-8000-000000000099",
          targetKind: "sop_draft",
          dryRun: false,
        },
        ADMIN_USER,
      ),
    ).rejects.toMatchObject({
      errorCode: "CAPABILITY_GAP_RADAR_MEMORY_NOT_FOUND",
    });

    expect(insertedSops).toHaveLength(0);
    expect(auditLog).not.toHaveBeenCalled();
  });
});

describe("CapabilityGapRadarController authz & DTO contracts", () => {
  it("attaches JwtAuthGuard, strict @Roles per route, and zero @WriteGuard decorators", () => {
    const classGuards = Reflect.getMetadata(
      "__guards__",
      CapabilityGapRadarController,
    ) as unknown[];
    expect(classGuards).toContain(JwtAuthGuard);

    const getHandler =
      CapabilityGapRadarController.prototype.getEmployeeGapRadar;
    const postHandler = CapabilityGapRadarController.prototype.promoteMemory;

    expect(Reflect.getMetadata(ROLES_KEY, getHandler)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, postHandler)).toEqual([
      UserRole.ADMIN,
    ]);

    // Strict auth matrix rule: never combine @Roles with @WriteGuard
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, CapabilityGapRadarController),
    ).toBeUndefined();
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, getHandler)).toBeUndefined();
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, postHandler)).toBeUndefined();
  });

  it("validates GapRadarQueryDto windowDays bounds and PromoteMemoryDto fields", async () => {
    const validQuery = plainToInstance(GapRadarQueryDto, { windowDays: "30" });
    expect(await validate(validQuery)).toHaveLength(0);

    const invalidQuery = plainToInstance(GapRadarQueryDto, {
      windowDays: "120",
    });
    expect((await validate(invalidQuery)).length).toBeGreaterThan(0);

    const validPromote = plainToInstance(PromoteGapMemoryDto, {
      memoryId: MEM_1,
      targetKind: "sop_draft",
      title: "Safe Title",
      dryRun: false,
    });
    expect(await validate(validPromote)).toHaveLength(0);

    const invalidPromote = plainToInstance(PromoteGapMemoryDto, {
      memoryId: "not-a-uuid",
      targetKind: "invalid_kind",
      title: "x".repeat(161),
    });
    const errors = await validate(invalidPromote);
    expect(errors.map((e) => e.property).sort()).toEqual([
      "memoryId",
      "targetKind",
      "title",
    ]);
  });
});
