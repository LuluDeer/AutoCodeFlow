// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1041 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  RequestMethod,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import type { DataSource } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { AppError } from "../../../../common/errors/app-error";
import { ErrorCode } from "../../../../common/errors/error-codes";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type {
  ApiKeyUser,
  AuthUser,
} from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import {
  extractHandoffJson,
  stripPrototypePollutionKeys,
  validateHandoffContract,
} from "../handoff-contract.util";
import { OrchestrationSwimlaneController } from "../orchestration-swimlane.controller";
import {
  buildSwimlaneModel,
  computeCriticalPath,
  OrchestrationSwimlaneService,
  type EmployeeRow,
  type GraphEdgeRow,
  type GraphNodeRow,
  type InterventionRow,
  type NodeRunRow,
  type RunMetaRow,
  type TraceSpanRow,
} from "../orchestration-swimlane.service";

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const MISSING_RUN_ID = "99999999-9999-4999-8999-999999999999";
const GRAPH_ID = "22222222-2222-4222-8222-222222222222";
const EMP_ARCHITECT_ID = "33333333-3333-4333-8333-333333333333";
const EMP_CODER_ID = "44444444-4444-4444-8444-444444444444";
const EMP_REVIEWER_ID = "55555555-5555-4555-8555-555555555555";

const NODE_PLAN_ID = "a1111111-1111-4111-8111-111111111111";
const NODE_BACKEND_ID = "a2222222-2222-4222-8222-222222222222";
const NODE_FRONTEND_ID = "a3333333-3333-4333-8333-333333333333";
const NODE_REVIEW_ID = "a4444444-4444-4444-8444-444444444444";
const NODE_FALLBACK_ID = "a5555555-5555-4555-8555-555555555555";

const NR_PLAN_ID = "b1111111-1111-4111-8111-111111111111";
const NR_BACKEND_1_ID = "b2222222-2222-4222-8222-222222222222";
const NR_BACKEND_2_ID = "b2222222-2222-4222-8222-222222222223";
const NR_FRONTEND_ID = "b3333333-3333-4333-8333-333333333333";
const NR_REVIEW_ID = "b4444444-4444-4444-8444-444444444444";
const NR_FALLBACK_ID = "b5555555-5555-4555-8555-555555555555";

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

const API_KEY_OUTSIDER: ApiKeyUser = {
  type: "apiKey",
  apiKeyId: 101,
  keyPrefix: "acf_live",
  userId: 99,
  scope: "readonly",
};

const API_KEY_CREATOR: ApiKeyUser = {
  type: "apiKey",
  apiKeyId: 102,
  keyPrefix: "acf_live",
  userId: CREATOR_USER.id,
  scope: "readonly",
};

const T0 = Date.parse("2026-04-12T10:00:00.000Z");
const at = (offsetMs: number): Date => new Date(T0 + offsetMs);

interface HarnessConfig {
  run?: RunMetaRow | null;
  nodeRuns?: NodeRunRow[];
  nodes?: GraphNodeRow[];
  edges?: GraphEdgeRow[];
  spans?: TraceSpanRow[];
  interventions?: InterventionRow[];
  employees?: EmployeeRow[];
  missingTables?: ReadonlySet<string>;
  nodeOwnerUserIds?: ReadonlySet<number>;
  grantUserIds?: ReadonlySet<number>;
}

function makePgUndefinedTableError(table: string): Error & { code: string } {
  return Object.assign(new Error(`relation "${table}" does not exist`), {
    code: "42P01",
  });
}

function makeDefaultRun(): RunMetaRow {
  return {
    id: RUN_ID,
    graph_id: GRAPH_ID,
    graph_version: 2,
    trace_id: "trace-demo-001",
    state: "succeeded",
    context_snapshot: {},
    started_at: at(0),
    finished_at: at(1200),
    created_at: at(-50),
    graph_name: "Release Delivery Pipeline",
    graph_created_by: CREATOR_USER.id,
    graph_owner_employee_id: EMP_ARCHITECT_ID,
  };
}

function makeDefaultNodes(): GraphNodeRow[] {
  return [
    {
      id: NODE_PLAN_ID,
      graph_id: GRAPH_ID,
      node_key: "plan",
      node_type: "employee_node",
      config: { label: "Architecture Plan" },
    },
    {
      id: NODE_BACKEND_ID,
      graph_id: GRAPH_ID,
      node_key: "backend_impl",
      node_type: "employee_node",
      config: {},
    },
    {
      id: NODE_FRONTEND_ID,
      graph_id: GRAPH_ID,
      node_key: "frontend_impl",
      node_type: "agent_run",
      config: { label: "Frontend Builder" },
    },
    {
      id: NODE_REVIEW_ID,
      graph_id: GRAPH_ID,
      node_key: "peer_review",
      node_type: "merge_decision",
      config: {},
    },
    {
      id: NODE_FALLBACK_ID,
      graph_id: GRAPH_ID,
      node_key: "replan_recovery",
      node_type: "employee_node",
      config: {},
    },
  ];
}

function makeDefaultEdges(): GraphEdgeRow[] {
  return [
    {
      id: "e1",
      graph_id: GRAPH_ID,
      from_node_id: NODE_PLAN_ID,
      to_node_id: NODE_BACKEND_ID,
      branch_key: "backend",
      condition: { triggerOn: "succeeded" },
    },
    {
      id: "e2",
      graph_id: GRAPH_ID,
      from_node_id: NODE_PLAN_ID,
      to_node_id: NODE_FRONTEND_ID,
      branch_key: "frontend",
      condition: {},
    },
    {
      id: "e3",
      graph_id: GRAPH_ID,
      from_node_id: NODE_BACKEND_ID,
      to_node_id: NODE_REVIEW_ID,
      branch_key: null,
      condition: { triggerOn: "always" },
    },
    {
      id: "e4",
      graph_id: GRAPH_ID,
      from_node_id: NODE_FRONTEND_ID,
      to_node_id: NODE_REVIEW_ID,
      branch_key: null,
      condition: { triggerOn: "succeeded" },
    },
    {
      id: "e5",
      graph_id: GRAPH_ID,
      from_node_id: NODE_BACKEND_ID,
      to_node_id: NODE_FALLBACK_ID,
      branch_key: "on_err",
      condition: { triggerOn: "failed" },
    },
  ];
}

function makeDefaultNodeRuns(): NodeRunRow[] {
  return [
    {
      id: NR_PLAN_ID,
      run_id: RUN_ID,
      node_id: NODE_PLAN_ID,
      state: "succeeded",
      attempt: 1,
      assigned_employee_id: EMP_ARCHITECT_ID,
      owner_user_id: NODE_OWNER_USER.id,
      input_snapshot: {},
      result: { ok: true },
      started_at: at(0),
      finished_at: at(150),
    },
    {
      id: NR_BACKEND_1_ID,
      run_id: RUN_ID,
      node_id: NODE_BACKEND_ID,
      state: "failed",
      attempt: 1,
      assigned_employee_id: EMP_CODER_ID,
      owner_user_id: null,
      input_snapshot: {},
      result: {
        errorSummary:
          "Upstream failed with Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U for alice.chen@corp.example.com",
      },
      started_at: at(150),
      finished_at: at(450),
    },
    {
      id: NR_BACKEND_2_ID,
      run_id: RUN_ID,
      node_id: NODE_BACKEND_ID,
      state: "succeeded",
      attempt: 2,
      assigned_employee_id: EMP_CODER_ID,
      owner_user_id: null,
      input_snapshot: {},
      result: { ok: true },
      started_at: at(460),
      finished_at: at(960),
    },
    {
      id: NR_FRONTEND_ID,
      run_id: RUN_ID,
      node_id: NODE_FRONTEND_ID,
      state: "succeeded",
      attempt: 1,
      assigned_employee_id: null,
      owner_user_id: null,
      input_snapshot: {},
      result: { ok: true },
      started_at: at(150),
      finished_at: at(350),
    },
    {
      id: NR_FALLBACK_ID,
      run_id: RUN_ID,
      node_id: NODE_FALLBACK_ID,
      state: "succeeded",
      attempt: 1,
      assigned_employee_id: EMP_ARCHITECT_ID,
      owner_user_id: null,
      input_snapshot: {
        failureContext: {
          triggeredBy: "on_failure",
          failedNodeKey: "backend_impl",
          failedNodeRunId: NR_BACKEND_1_ID,
        },
      },
      result: { patched: true },
      started_at: at(455),
      finished_at: at(555),
    },
    {
      id: NR_REVIEW_ID,
      run_id: RUN_ID,
      node_id: NODE_REVIEW_ID,
      state: "succeeded",
      attempt: 1,
      assigned_employee_id: EMP_REVIEWER_ID,
      owner_user_id: null,
      input_snapshot: {},
      result: { verdict: "approve" },
      started_at: at(970),
      finished_at: at(1170),
    },
  ];
}

function makeDefaultSpans(): TraceSpanRow[] {
  return [
    {
      id: "s1",
      run_id: RUN_ID,
      node_run_id: null,
      employee_id: null,
      kind: "graph.start",
      payload: { label: "Pipeline launched" },
      started_at: at(0),
      ended_at: at(5),
    },
    {
      id: "s2",
      run_id: RUN_ID,
      node_run_id: NR_PLAN_ID,
      employee_id: EMP_ARCHITECT_ID,
      kind: "fork",
      payload: { summary: "Split into backend & frontend" },
      started_at: at(150),
      ended_at: at(152),
    },
    {
      id: "s3",
      run_id: RUN_ID,
      node_run_id: NR_REVIEW_ID,
      employee_id: EMP_REVIEWER_ID,
      kind: "join",
      payload: { summary: "All upstream branches merged" },
      started_at: at(965),
      ended_at: at(970),
    },
    {
      id: "s4",
      run_id: RUN_ID,
      node_run_id: null,
      employee_id: null,
      kind: "graph.end",
      payload: { label: "Pipeline succeeded" },
      started_at: at(1200),
      ended_at: at(1200),
    },
  ];
}

function makeDefaultEmployees(): EmployeeRow[] {
  return [
    { id: EMP_ARCHITECT_ID, name: "Architect Ada", title: "Lead Architect" },
    { id: EMP_CODER_ID, name: "Coder Ken", title: "Backend Engineer" },
    { id: EMP_REVIEWER_ID, name: "Reviewer Lin", title: "QA Lead" },
  ];
}

function createHarness(config: HarnessConfig = {}) {
  const run = config.run === undefined ? makeDefaultRun() : config.run;
  const nodeRuns = config.nodeRuns ?? makeDefaultNodeRuns();
  const nodes = config.nodes ?? makeDefaultNodes();
  const edges = config.edges ?? makeDefaultEdges();
  const spans = config.spans ?? makeDefaultSpans();
  const interventions = config.interventions ?? [];
  const employees = config.employees ?? makeDefaultEmployees();
  const missingTables = config.missingTables ?? new Set<string>();
  const nodeOwnerUserIds =
    config.nodeOwnerUserIds ?? new Set<number>([NODE_OWNER_USER.id]);
  const grantUserIds = config.grantUserIds ?? new Set<number>([GRANT_USER.id]);

  const dataSource = {
    async query(sql: string, params: unknown[] = []): Promise<unknown[]> {
      if (sql.includes('FROM "orchestration_run"')) {
        const targetId = params[0];
        if (!run || targetId !== run.id) return [];
        return [run];
      }

      if (sql.includes('LEFT JOIN "employee_node"')) {
        if (missingTables.has("employee_node")) {
          throw makePgUndefinedTableError("employee_node");
        }
        const userId = Number(params[1]);
        return nodeOwnerUserIds.has(userId) ? [{ allowed: 1 }] : [];
      }

      if (
        sql.includes('FROM "orchestration_node_run" nr') &&
        sql.includes('nr."owner_user_id" = $2')
      ) {
        const userId = Number(params[1]);
        return nodeOwnerUserIds.has(userId) ? [{ allowed: 1 }] : [];
      }

      if (sql.includes('FROM "employee_grant"')) {
        if (missingTables.has("employee_grant")) {
          throw makePgUndefinedTableError("employee_grant");
        }
        if (
          sql.includes('JOIN "employee_node"') &&
          missingTables.has("employee_node")
        ) {
          throw makePgUndefinedTableError("employee_node");
        }
        const userId = Number(params[1]);
        return grantUserIds.has(userId) ? [{ allowed: 1 }] : [];
      }

      if (sql.includes('FROM "orchestration_node_run"')) {
        if (missingTables.has("orchestration_node_run")) {
          throw makePgUndefinedTableError("orchestration_node_run");
        }
        return nodeRuns;
      }

      if (sql.includes('FROM "orchestration_node"')) {
        if (missingTables.has("orchestration_node")) {
          throw makePgUndefinedTableError("orchestration_node");
        }
        return nodes;
      }

      if (sql.includes('FROM "orchestration_edge"')) {
        if (missingTables.has("orchestration_edge")) {
          throw makePgUndefinedTableError("orchestration_edge");
        }
        return edges;
      }

      if (sql.includes('FROM "orchestration_trace_span"')) {
        if (missingTables.has("orchestration_trace_span")) {
          throw makePgUndefinedTableError("orchestration_trace_span");
        }
        return spans;
      }

      if (sql.includes('FROM "orchestration_intervention"')) {
        if (missingTables.has("orchestration_intervention")) {
          throw makePgUndefinedTableError("orchestration_intervention");
        }
        return interventions;
      }

      if (sql.includes('FROM "employee"')) {
        if (missingTables.has("employee")) {
          throw makePgUndefinedTableError("employee");
        }
        const ids = Array.isArray(params[0]) ? (params[0] as string[]) : [];
        return employees.filter((e) => ids.includes(e.id));
      }

      return [];
    },
  } as unknown as DataSource;

  const service = new OrchestrationSwimlaneService(dataSource);
  const controller = new OrchestrationSwimlaneController(service);
  return { service, controller, dataSource };
}

describe("OrchestrationSwimlane — Critical Path & Swimlane Read Model", () => {
  it("computes real longest-path critical path on a diamond DAG", () => {
    const result = computeCriticalPath(
      [
        {
          nodeRunId: "nr-plan",
          nodeId: "n-plan",
          nodeKey: "plan",
          attempt: 1,
          startOffsetMs: 0,
          durationMs: 100,
        },
        {
          nodeRunId: "nr-slow",
          nodeId: "n-slow",
          nodeKey: "worker_slow",
          attempt: 1,
          startOffsetMs: 100,
          durationMs: 500,
        },
        {
          nodeRunId: "nr-fast",
          nodeId: "n-fast",
          nodeKey: "worker_fast",
          attempt: 1,
          startOffsetMs: 100,
          durationMs: 180,
        },
        {
          nodeRunId: "nr-merge",
          nodeId: "n-merge",
          nodeKey: "merge",
          attempt: 1,
          startOffsetMs: 600,
          durationMs: 150,
        },
      ],
      [
        { fromNodeId: "n-plan", toNodeId: "n-slow" },
        { fromNodeId: "n-plan", toNodeId: "n-fast" },
        { fromNodeId: "n-slow", toNodeId: "n-merge" },
        { fromNodeId: "n-fast", toNodeId: "n-merge" },
      ],
    );

    expect(result.criticalPathDurationMs).toBe(750);
    expect(result.criticalPathNodeRunIds).toEqual([
      "nr-plan",
      "nr-slow",
      "nr-merge",
    ]);
    expect(result.criticalSet.has("nr-fast")).toBe(false);
  });

  it("defends against cyclic graph edges without infinite loops", () => {
    const result = computeCriticalPath(
      [
        {
          nodeRunId: "nr-a",
          nodeId: "n-a",
          nodeKey: "a",
          attempt: 1,
          startOffsetMs: 0,
          durationMs: 200,
        },
        {
          nodeRunId: "nr-b",
          nodeId: "n-b",
          nodeKey: "b",
          attempt: 1,
          startOffsetMs: 200,
          durationMs: 300,
        },
      ],
      [
        { fromNodeId: "n-a", toNodeId: "n-b" },
        { fromNodeId: "n-b", toNodeId: "n-a" },
      ],
    );

    expect(result.criticalPathDurationMs).toBe(500);
    expect(result.criticalPathNodeRunIds).toEqual(["nr-a", "nr-b"]);
  });

  it("aggregates summary, lanes, bar offsets, handoff arrows, milestones, and critical-path highlights", async () => {
    const { service } = createHarness();
    const swimlane = await service.getSwimlane(RUN_ID, ADMIN_USER);

    expect(swimlane.summary).toEqual({
      runId: RUN_ID,
      graphId: GRAPH_ID,
      status: "succeeded",
      totalDurationMs: 1200,
      nodeRunCount: 6,
      failedCount: 1,
      replanCount: 1,
      // plan (150) -> backend#1 (300) -> backend#2 (500) -> peer_review (200) = 1150ms
      criticalPathDurationMs: 1150,
    });

    // 4 lanes: Architect Ada (plan + replan_recovery), Coder Ken (backend_impl x2),
    // node:frontend_impl (unassigned), Reviewer Lin (peer_review)
    expect(swimlane.lanes.map((l) => l.laneId)).toEqual([
      `employee:${EMP_ARCHITECT_ID}`,
      `employee:${EMP_CODER_ID}`,
      "node:frontend_impl",
      `employee:${EMP_REVIEWER_ID}`,
    ]);

    const architectLane = swimlane.lanes.find(
      (l) => l.laneId === `employee:${EMP_ARCHITECT_ID}`,
    )!;
    expect(architectLane.label).toBe("Architect Ada");
    expect(architectLane.nodeType).toBe("employee_node");
    expect(architectLane.bars).toHaveLength(2);
    expect(architectLane.bars[0]).toMatchObject({
      nodeRunId: NR_PLAN_ID,
      nodeKey: "plan",
      attempt: 1,
      state: "succeeded",
      startOffsetMs: 0,
      durationMs: 150,
      isCriticalPath: true,
      errorPreview: null,
    });

    const coderLane = swimlane.lanes.find(
      (l) => l.laneId === `employee:${EMP_CODER_ID}`,
    )!;
    expect(coderLane.bars[0]).toMatchObject({
      nodeRunId: NR_BACKEND_1_ID,
      attempt: 1,
      state: "failed",
      startOffsetMs: 150,
      durationMs: 300,
      isCriticalPath: true,
    });
    // Error preview must scrub JWT & email PII
    expect(coderLane.bars[0].errorPreview).not.toContain("eyJhbGci");
    expect(coderLane.bars[0].errorPreview).not.toContain(
      "alice.chen@corp.example.com",
    );
    expect(coderLane.bars[0].errorPreview).toContain("[REDACTED]");
    expect(coderLane.bars[0].errorPreview).toContain("[REDACTED_EMAIL]");

    const frontendLane = swimlane.lanes.find(
      (l) => l.laneId === "node:frontend_impl",
    )!;
    expect(frontendLane.label).toBe("Frontend Builder");
    expect(frontendLane.bars[0]).toMatchObject({
      nodeRunId: NR_FRONTEND_ID,
      startOffsetMs: 150,
      durationMs: 200,
      isCriticalPath: false,
    });

    // Handoff arrows preserve triggerOn ('succeeded' | 'failed' | 'always') and branchKey
    expect(swimlane.handoffArrows).toEqual([
      {
        fromNodeKey: "backend_impl",
        toNodeKey: "peer_review",
        triggerOn: "always",
        branchKey: null,
      },
      {
        fromNodeKey: "backend_impl",
        toNodeKey: "replan_recovery",
        triggerOn: "failed",
        branchKey: "on_err",
      },
      {
        fromNodeKey: "frontend_impl",
        toNodeKey: "peer_review",
        triggerOn: "succeeded",
        branchKey: null,
      },
      {
        fromNodeKey: "plan",
        toNodeKey: "backend_impl",
        triggerOn: "succeeded",
        branchKey: "backend",
      },
      {
        fromNodeKey: "plan",
        toNodeKey: "frontend_impl",
        triggerOn: "succeeded",
        branchKey: "frontend",
      },
    ]);

    // Milestones include trace spans + replan wave
    expect(swimlane.milestones.map((m) => m.kind)).toEqual([
      "graph.start",
      "fork",
      "replan",
      "join",
      "graph.end",
    ]);
    expect(swimlane.milestones[2]).toMatchObject({
      offsetMs: 455,
      kind: "replan",
    });
  });

  it("fails open cleanly when optional tables (trace spans, interventions, employee, employee_node) are missing (42P01)", async () => {
    const { service } = createHarness({
      missingTables: new Set([
        "orchestration_trace_span",
        "orchestration_intervention",
        "employee",
        "employee_node",
        "employee_grant",
      ]),
    });

    // NODE_OWNER_USER still gets access via orchestration_node_run.owner_user_id fallback
    const swimlane = await service.getSwimlane(RUN_ID, NODE_OWNER_USER);
    expect(swimlane.summary.runId).toBe(RUN_ID);
    expect(swimlane.lanes.length).toBeGreaterThan(0);
    // Synthetic graph.start & graph.end milestones still emitted when trace spans missing
    expect(swimlane.milestones.some((m) => m.kind === "graph.start")).toBe(
      true,
    );
    expect(swimlane.milestones.some((m) => m.kind === "graph.end")).toBe(true);
  });

  it("handles empty runs with zero node runs deterministically", () => {
    const model = buildSwimlaneModel({
      run: {
        ...makeDefaultRun(),
        state: "created",
        started_at: null,
        finished_at: null,
      },
      nodeRuns: [],
      nodes: [],
      edges: [],
      spans: [],
      nowMs: T0,
    });

    expect(model.summary).toEqual({
      runId: RUN_ID,
      graphId: GRAPH_ID,
      status: "created",
      totalDurationMs: 0,
      nodeRunCount: 0,
      failedCount: 0,
      replanCount: 0,
      criticalPathDurationMs: 0,
    });
    expect(model.lanes).toEqual([]);
    expect(model.handoffArrows).toEqual([]);
    expect(model.milestones).toEqual([]);
  });
});

describe("OrchestrationSwimlane — Redacted Markdown Replay Dossier", () => {
  it("generates structured Markdown dossier and scrubs all secrets and PII", async () => {
    const secretJwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLTQifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const secretOpenAi = "sk-proj-1234567890abcdefghijklmnop";
    const secretGithub = "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234567890";
    const secretDbUrl =
      "postgres://ops_user:UltraSecretPass99!@db.internal:5432/prod";
    const secretPem =
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA1234567890abcdef\n-----END RSA PRIVATE KEY-----";
    const piiEmail = "security.lead@acme-corp.io";
    const piiPhoneCn = "13812345678";
    const piiIp = "10.42.19.88";

    const interventions: InterventionRow[] = [
      {
        id: "iv-1",
        run_id: RUN_ID,
        node_run_id: NR_BACKEND_1_ID,
        action: "retry",
        actor_user_id: 1,
        reason: `Manual retry by ${piiEmail} (${piiPhoneCn}) from ${piiIp}; rotated key ${secretOpenAi} and ${secretGithub} and db ${secretDbUrl}`,
        before_state: "failed",
        after_state: "queued",
        created_at: at(458),
      },
    ];

    const nodeRuns = makeDefaultNodeRuns().map((nr) =>
      nr.id === NR_BACKEND_1_ID
        ? {
            ...nr,
            result: {
              errorSummary: `Auth error Bearer ${secretJwt} api_key=my_secret_value_12345 ${secretPem}`,
            },
          }
        : nr,
    );

    const { service } = createHarness({
      nodeRuns,
      interventions,
    });

    const dossier = await service.getReplayDossier(RUN_ID, ADMIN_USER);

    expect(dossier.runId).toBe(RUN_ID);
    expect(dossier.filename).toBe(`orchestration-replay-${RUN_ID}.md`);
    expect(dossier.scrubbed).toBe(true);
    expect(Number.isNaN(Date.parse(dossier.generatedAt))).toBe(false);

    // Required post-mortem sections present
    expect(dossier.markdown).toContain("## Run KPIs");
    expect(dossier.markdown).toContain("## Critical Path");
    expect(dossier.markdown).toContain(
      "## Chronological Lane-by-Lane Execution & Handoffs",
    );
    expect(dossier.markdown).toContain("## Errors & Interventions");
    expect(dossier.markdown).toContain(RUN_ID);
    expect(dossier.markdown).toContain(GRAPH_ID);

    // Zero credential or PII leakage
    expect(dossier.markdown).not.toContain(secretJwt);
    expect(dossier.markdown).not.toContain(secretOpenAi);
    expect(dossier.markdown).not.toContain(secretGithub);
    expect(dossier.markdown).not.toContain("UltraSecretPass99!");
    expect(dossier.markdown).not.toContain("my_secret_value_12345");
    expect(dossier.markdown).not.toContain("MIIEpAIBAAKCAQEA1234567890abcdef");
    expect(dossier.markdown).not.toContain(piiEmail);
    expect(dossier.markdown).not.toContain(piiPhoneCn);
    expect(dossier.markdown).not.toContain(piiIp);

    expect(dossier.markdown).toContain("[REDACTED");
  });
});

describe("Typed Handoff Contract Extractor & Validator", () => {
  const reviewContract = {
    type: "object",
    required: ["verdict", "score", "summary", "tags"],
    properties: {
      verdict: {
        type: "string",
        enum: ["approve", "request_changes", "escalate"],
      },
      score: { type: "number", minimum: 0, maximum: 100 },
      summary: { type: "string", minLength: 10 },
      tags: {
        type: "array",
        maxItems: 3,
        items: { type: "string", minLength: 2 },
      },
      retryCount: { type: "integer", minimum: 0, maximum: 5 },
      meta: {
        type: "object",
        required: ["reviewer"],
        properties: {
          reviewer: { type: "string", minLength: 3 },
        },
      },
    },
  };

  it("extracts JSON via all passes: direct object, raw JSON string, fenced ```json block, and balanced brace slice", () => {
    const validObj = {
      verdict: "approve",
      score: 95,
      summary: "All tests and security checks passed cleanly.",
      tags: ["api", "verified"],
    };

    // Pass 1: direct object
    const p1 = extractHandoffJson(validObj);
    expect(p1.ok).toBe(true);
    expect(p1.strategy).toBe("direct_object");
    expect(p1.value).toEqual(validObj);

    // Pass 2: direct JSON string
    const p2 = extractHandoffJson(JSON.stringify(validObj));
    expect(p2.ok).toBe(true);
    expect(p2.strategy).toBe("direct_json_string");
    expect(p2.value).toEqual(validObj);

    // Pass 3: fenced ```json block
    const fenced = [
      "Here is the structured handoff summary:",
      "```json",
      JSON.stringify(validObj, null, 2),
      "```",
      "Proceeding to next stage.",
    ].join("\n");
    const p3 = extractHandoffJson(fenced);
    expect(p3.ok).toBe(true);
    expect(p3.strategy).toBe("fenced_json_block");
    expect(p3.value).toEqual(validObj);

    // Pass 4: prose-wrapped balanced `{...}` slice with stray brace prefix and braces inside string values
    const prose =
      'Notice {unquoted prefix} followed by actual output: {"verdict":"approve","score":88,"summary":"Handles {braces} and \\"quotes\\" safely.","tags":["ok"]} trailing text.';
    const p4 = extractHandoffJson(prose);
    expect(p4.ok).toBe(true);
    expect(p4.strategy).toBe("balanced_brace_slice");
    expect(p4.value).toEqual({
      verdict: "approve",
      score: 88,
      summary: 'Handles {braces} and "quotes" safely.',
      tags: ["ok"],
    });
  });

  it("strips prototype-pollution keys (__proto__, constructor, prototype) across direct objects and JSON strings", () => {
    const rawMaliciousJson =
      '```json\n{"verdict":"approve","score":90,"summary":"Clean review output.","tags":["sec"],"__proto__":{"polluted":true},"constructor":{"prototype":{"admin":true}},"nested":{"prototype":{"evil":1},"ok":true}}\n```';

    const validated = validateHandoffContract(rawMaliciousJson, reviewContract);
    expect(validated.valid).toBe(true);
    expect(validated.normalizedPayload).not.toBeNull();

    const payload = validated.normalizedPayload!;
    expect(Object.prototype.hasOwnProperty.call(payload, "__proto__")).toBe(
      false,
    );
    expect(Object.prototype.hasOwnProperty.call(payload, "constructor")).toBe(
      false,
    );
    expect(Object.prototype.hasOwnProperty.call(payload, "prototype")).toBe(
      false,
    );
    const nested = payload.nested as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(nested, "prototype")).toBe(
      false,
    );
    expect(nested.ok).toBe(true);

    // Verify Object.prototype itself was never polluted
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).admin).toBeUndefined();

    // Direct object with own __proto__ / constructor / prototype keys
    const crafted = Object.create(null) as Record<string, unknown>;
    crafted.safe = "value";
    Object.defineProperty(crafted, "__proto__", {
      value: { hacked: true },
      enumerable: true,
    });
    Object.defineProperty(crafted, "constructor", {
      value: { prototype: { hacked: true } },
      enumerable: true,
    });
    Object.defineProperty(crafted, "prototype", {
      value: { hacked: true },
      enumerable: true,
    });
    const stripped = stripPrototypePollutionKeys(crafted);
    expect(Object.keys(stripped)).toEqual(["safe"]);
    expect(({} as Record<string, unknown>).hacked).toBeUndefined();
  });

  it("reports precise violation paths and codes for schema constraint failures", () => {
    const badPayload = {
      verdict: "ship_it_now",
      score: 150,
      summary: "short",
      tags: ["a", "bb", "cc", "dd"],
      retryCount: 1.5,
      meta: {},
    };

    const result = validateHandoffContract(badPayload, reviewContract);
    expect(result.valid).toBe(false);
    expect(result.normalizedPayload).toEqual(badPayload);

    const byPathAndCode = result.violations.map((v) => `${v.path}:${v.code}`);
    expect(byPathAndCode).toContain("$.verdict:ENUM_MISMATCH");
    expect(byPathAndCode).toContain("$.score:MAXIMUM_VIOLATION");
    expect(byPathAndCode).toContain("$.summary:MIN_LENGTH_VIOLATION");
    expect(byPathAndCode).toContain("$.tags:MAX_ITEMS_VIOLATION");
    expect(byPathAndCode).toContain("$.tags[0]:MIN_LENGTH_VIOLATION");
    expect(byPathAndCode).toContain("$.retryCount:TYPE_MISMATCH");
    expect(byPathAndCode).toContain("$.meta.reviewer:REQUIRED_MISSING");
  });

  it("reports REQUIRED_MISSING, MINIMUM_VIOLATION, EXTRACTION_FAILED, and INVALID_CONTRACT", () => {
    const missingRequired = validateHandoffContract(
      { score: -5 },
      reviewContract,
    );
    expect(missingRequired.valid).toBe(false);
    expect(
      missingRequired.violations.map((v) => `${v.path}:${v.code}`),
    ).toEqual(
      expect.arrayContaining([
        "$.verdict:REQUIRED_MISSING",
        "$.summary:REQUIRED_MISSING",
        "$.tags:REQUIRED_MISSING",
        "$.score:MINIMUM_VIOLATION",
      ]),
    );

    const unparseable = validateHandoffContract(
      "Plain text without any JSON object",
      reviewContract,
    );
    expect(unparseable.valid).toBe(false);
    expect(unparseable.normalizedPayload).toBeNull();
    expect(unparseable.violations).toEqual([
      expect.objectContaining({ path: "$", code: "EXTRACTION_FAILED" }),
    ]);

    const badContract = validateHandoffContract(
      { ok: true },
      null as unknown as Record<string, unknown>,
    );
    expect(badContract.valid).toBe(false);
    expect(badContract.violations).toEqual([
      expect.objectContaining({ path: "$", code: "INVALID_CONTRACT" }),
    ]);
  });
});

async function expectAppErrorCode(
  promise: Promise<unknown>,
  expectedCode: ErrorCode,
  expectedExceptionClass: new (...args: never[]) => unknown,
): Promise<void> {
  try {
    await promise;
    throw new Error(`Expected AppError(${expectedCode}), but resolved`);
  } catch (err) {
    expect(err).toBeInstanceOf(expectedExceptionClass);
    expect((err as AppError).errorCode).toBe(expectedCode);
  }
}

describe("OrchestrationSwimlane — Access Control & Controller Metadata", () => {
  it("throws 404 ORCH_RUN_NOT_FOUND for nonexistent runs and 400 INVALID_VALUE_FORMAT for bad UUIDs", async () => {
    const { service } = createHarness();

    await expectAppErrorCode(
      service.getSwimlane(MISSING_RUN_ID, ADMIN_USER),
      ErrorCode.ORCH_RUN_NOT_FOUND,
      NotFoundException,
    );

    await expectAppErrorCode(
      service.getReplayDossier("not-a-uuid", ADMIN_USER),
      ErrorCode.INVALID_VALUE_FORMAT,
      BadRequestException,
    );

    await expectAppErrorCode(
      service.validateHandoffDryRun(
        MISSING_RUN_ID,
        { ok: true },
        { type: "object" },
        ADMIN_USER,
      ),
      ErrorCode.ORCH_RUN_NOT_FOUND,
      NotFoundException,
    );
  });

  it("enforces fail-closed 403 visibility while permitting ADMIN, graph creator, node owner, and active employee grant holder", async () => {
    const { service } = createHarness();

    await expect(service.getSwimlane(RUN_ID, null)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.getSwimlane(RUN_ID, OUTSIDER_USER)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      service.getReplayDossier(RUN_ID, OUTSIDER_USER),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.validateHandoffDryRun(
        RUN_ID,
        { ok: true },
        { type: "object" },
        API_KEY_OUTSIDER,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Allowed principals (including API key belonging to graph creator)
    for (const allowedUser of [
      ADMIN_USER,
      CREATOR_USER,
      NODE_OWNER_USER,
      GRANT_USER,
      API_KEY_CREATOR,
    ]) {
      const sw = await service.getSwimlane(RUN_ID, allowedUser);
      expect(sw.summary.runId).toBe(RUN_ID);
    }

    // Dry-run endpoint succeeds for authorized caller
    const dryRun = await service.validateHandoffDryRun(
      RUN_ID,
      '```json\n{"status":"ok"}\n```',
      {
        type: "object",
        required: ["status"],
        properties: { status: { type: "string" } },
      },
      CREATOR_USER,
    );
    expect(dryRun.valid).toBe(true);
    expect(dryRun.normalizedPayload).toEqual({ status: "ok" });
  });

  it("wires controller path, JwtAuthGuard, @Roles(ADMIN, USER), and forbids @WriteGuard / @Public", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, OrchestrationSwimlaneController),
    ).toBe("orchestrations/runs/:runId");

    const classGuards = Reflect.getMetadata(
      GUARDS_METADATA,
      OrchestrationSwimlaneController,
    ) as unknown[];
    expect(classGuards).toContain(JwtAuthGuard);
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, OrchestrationSwimlaneController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, OrchestrationSwimlaneController),
    ).toBeUndefined();

    const proto = OrchestrationSwimlaneController.prototype;
    const routes: Array<{
      handler: keyof OrchestrationSwimlaneController;
      path: string;
      method: RequestMethod;
    }> = [
      { handler: "getSwimlane", path: "swimlane", method: RequestMethod.GET },
      {
        handler: "getReplayDossier",
        path: "replay",
        method: RequestMethod.GET,
      },
      {
        handler: "validateHandoff",
        path: "validate-handoff",
        method: RequestMethod.POST,
      },
    ];

    for (const route of routes) {
      const fn = proto[route.handler] as object;
      expect(Reflect.getMetadata(PATH_METADATA, fn)).toBe(route.path);
      expect(Reflect.getMetadata(METHOD_METADATA, fn)).toBe(route.method);
      expect(Reflect.getMetadata(ROLES_KEY, fn)).toEqual([
        UserRole.ADMIN,
        UserRole.USER,
      ]);
      expect(Reflect.getMetadata(WRITE_GUARD_KEY, fn)).toBeUndefined();
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, fn)).toBeUndefined();
    }
  });
});
