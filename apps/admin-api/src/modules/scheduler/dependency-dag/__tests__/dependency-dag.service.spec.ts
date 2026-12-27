// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 965 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  HttpStatus,
  NotFoundException,
  RequestMethod,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { DataSource } from "typeorm";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { DependencyDagController } from "../dependency-dag.controller";
import { DependencyDagService } from "../dependency-dag.service";
import {
  DependencyDagGraphQueryDto,
  SimulateBlastRadiusDto,
} from "../dto/dependency-dag.dto";
import {
  DependencyGraph,
  DependencyGraphNode,
  analyzeDependencyGraph,
  detectDependencyCycles,
  detectOrphansAndBottlenecks,
  matchesTopicPattern,
  simulateNodeBlastRadius,
} from "../dependency-dag.util";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@autocodeflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: AuthUser = {
  id: 42,
  username: "alice",
  email: "alice@autocodeflow.local",
  role: UserRole.USER,
  isActive: true,
};

const PROJ_A = "11111111-1111-4111-8111-111111111111";
const PROJ_B = "22222222-2222-4222-8222-222222222222";
const TASK_1 = "aaaa0001-0000-4000-8000-000000000001";
const TASK_2 = "aaaa0002-0000-4000-8000-000000000002";
const TASK_3 = "aaaa0003-0000-4000-8000-000000000003";
const TRIG_1 = "bbbb0001-0000-4000-8000-000000000001";
const SUB_1 = "cccc0001-0000-4000-8000-000000000001";
const BRIEF_1 = "dddd0001-0000-4000-8000-000000000001";
const ORCH_1 = "eeee0001-0000-4000-8000-000000000001";
const EMP_1 = "f0000001-0000-4000-8000-000000000001";
const EXEC_1 = "e1110001-0000-4000-8000-000000000001";
const EXEC_2 = "e1110002-0000-4000-8000-000000000002";
const CRED_1 = "c0000001-0000-4000-8000-000000000001";

function node(
  id: string,
  kind: DependencyGraphNode["kind"],
  status = "active",
  label = id,
  meta: Record<string, unknown> = {},
): DependencyGraphNode {
  return { id, kind, label, status, projectId: null, meta };
}

function makePgError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

describe("DependencyDag — Tarjan SCC cycles, orphans/SPOFs, cascading blast-radius & SQL scoping", () => {
  // ── 1. Tarjan SCC Cycle Detection ─────────────────────────────────────────

  describe("detectDependencyCycles (Tarjan SCC)", () => {
    it("returns zero cycles for an acyclic DAG", () => {
      const graph: DependencyGraph = {
        nodes: [
          node("trigger:1", "trigger", "enabled"),
          node("task:1", "task", "active"),
          node("task:2", "task", "active"),
          node("task:3", "task", "active"),
          node("exec:1", "executor", "online"),
        ],
        edges: [
          { fromId: "trigger:1", toId: "task:1", relation: "triggers" },
          { fromId: "task:1", toId: "task:2", relation: "chains_to" },
          { fromId: "task:1", toId: "task:3", relation: "chains_to" },
          { fromId: "task:2", toId: "task:3", relation: "chains_to" },
          { fromId: "task:1", toId: "exec:1", relation: "executes_on" },
        ],
      };

      expect(detectDependencyCycles(graph)).toEqual([]);
    });

    it("detects a single-node self-loop with exact closed path [A, A]", () => {
      const graph: DependencyGraph = {
        nodes: [node("task:self", "task", "active", "Self-Chaining Task")],
        edges: [
          { fromId: "task:self", toId: "task:self", relation: "chains_to" },
        ],
      };

      const cycles = detectDependencyCycles(graph);
      expect(cycles).toHaveLength(1);
      expect(cycles[0]).toMatchObject({
        cycleId: "cycle-1",
        isSelfLoop: true,
        length: 1,
        nodeIds: ["task:self", "task:self"],
        nodeLabels: ["Self-Chaining Task", "Self-Chaining Task"],
        sccNodeIds: ["task:self"],
        relations: ["chains_to"],
        severity: "critical",
      });
    });

    it("detects a 2-node feedback cycle (task <-> topic_sub)", () => {
      const graph: DependencyGraph = {
        nodes: [
          node("task:a", "task", "active", "Emit Alert Task"),
          node("topic_sub:b", "topic_sub", "enabled", "Alert Subscription"),
        ],
        edges: [
          { fromId: "task:a", toId: "topic_sub:b", relation: "publishes_to" },
          { fromId: "topic_sub:b", toId: "task:a", relation: "triggers" },
        ],
      };

      const cycles = detectDependencyCycles(graph);
      expect(cycles).toHaveLength(1);
      expect(cycles[0].isSelfLoop).toBe(false);
      expect(cycles[0].length).toBe(2);
      expect(cycles[0].sccNodeIds).toEqual(["task:a", "topic_sub:b"]);
      expect(cycles[0].nodeIds).toEqual(["task:a", "topic_sub:b", "task:a"]);
      expect(cycles[0].relations).toEqual(["publishes_to", "triggers"]);
      expect(cycles[0].severity).toBe("critical");
    });

    it("detects a 3-node cycle across task -> topic_sub -> task -> task", () => {
      const graph: DependencyGraph = {
        nodes: [
          node("task:1", "task", "active", "Task One"),
          node("topic_sub:1", "topic_sub", "enabled", "Sub One"),
          node("task:2", "task", "active", "Task Two"),
          node("task:leaf", "task", "active", "Downstream Leaf"),
        ],
        edges: [
          { fromId: "task:1", toId: "topic_sub:1", relation: "publishes_to" },
          { fromId: "topic_sub:1", toId: "task:2", relation: "triggers" },
          { fromId: "task:2", toId: "task:1", relation: "chains_to" },
          { fromId: "task:2", toId: "task:leaf", relation: "chains_to" },
        ],
      };

      const cycles = detectDependencyCycles(graph);
      expect(cycles).toHaveLength(1);
      expect(cycles[0].length).toBe(3);
      expect(cycles[0].sccNodeIds).toEqual(["task:1", "task:2", "topic_sub:1"]);
      expect(cycles[0].nodeIds).toEqual([
        "task:1",
        "topic_sub:1",
        "task:2",
        "task:1",
      ]);
      expect(cycles[0].relations).toEqual([
        "publishes_to",
        "triggers",
        "chains_to",
      ]);
    });

    it("finds multiple disjoint cycles deterministically regardless of input ordering", () => {
      const nodes: DependencyGraphNode[] = [
        node("task:p1", "task", "paused", "Paused 1"),
        node("task:p2", "task", "paused", "Paused 2"),
        node("task:a1", "task", "active", "Active 1"),
        node("task:a2", "task", "active", "Active 2"),
        node("task:a3", "task", "active", "Active 3"),
        node("task:s", "task", "active", "Self"),
      ];
      const edges: DependencyGraph["edges"] = [
        { fromId: "task:p1", toId: "task:p2", relation: "chains_to" },
        { fromId: "task:p2", toId: "task:p1", relation: "chains_to" },
        { fromId: "task:a1", toId: "task:a2", relation: "chains_to" },
        { fromId: "task:a2", toId: "task:a3", relation: "chains_to" },
        { fromId: "task:a3", toId: "task:a1", relation: "chains_to" },
        { fromId: "task:s", toId: "task:s", relation: "chains_to" },
      ];

      const forward = detectDependencyCycles({ nodes, edges });
      const reversed = detectDependencyCycles({
        nodes: [...nodes].reverse(),
        edges: [...edges].reverse(),
      });

      expect(forward).toHaveLength(3);
      expect(reversed).toEqual(forward);
      // Critical cycles rank ahead of high (paused-only) cycles; larger SCC ahead of self-loop
      expect(forward[0].severity).toBe("critical");
      expect(forward[0].length).toBe(3);
      expect(forward[1].severity).toBe("critical");
      expect(forward[1].isSelfLoop).toBe(true);
      expect(forward[2].severity).toBe("high");
      expect(forward[2].length).toBe(2);
    });
  });

  // ── 2. Orphan, Dead-Trigger & SPOF Detection ──────────────────────────────

  describe("detectOrphansAndBottlenecks (orphans, dead triggers & SPOF ranking)", () => {
    it("detects disabled triggers, missing/inactive targets, offline/missing executors, missing deps, and unhealthy credentials", () => {
      const graph: DependencyGraph = {
        nodes: [
          node("trigger:disabled", "trigger", "disabled", "Disabled Hook"),
          node("trigger:dangling", "trigger", "enabled", "Dangling Hook", {
            targetKind: "task",
            missingTargetId: "task:gone",
          }),
          node("topic_sub:paused-target", "topic_sub", "enabled", "Sub Paused"),
          node("task:paused", "task", "paused", "Paused Target Task"),
          node("task:offline-exec", "task", "active", "Task on Offline Exec"),
          node("task:missing-exec", "task", "active", "Task on Missing Exec", {
            missingExecutorId: "executor:deleted",
            missingDependencyIds: ["task:upstream-gone"],
          }),
          node("task:bad-cred", "task", "active", "Task Using Revoked Cred"),
          node("executor:off", "executor", "offline", "Offline Node"),
          node("credential:revoked", "credential", "revoked", "Old API Key"),
        ],
        edges: [
          {
            fromId: "topic_sub:paused-target",
            toId: "task:paused",
            relation: "triggers",
          },
          {
            fromId: "task:offline-exec",
            toId: "executor:off",
            relation: "executes_on",
          },
          {
            fromId: "task:bad-cred",
            toId: "credential:revoked",
            relation: "uses_credential",
          },
        ],
      };

      const { orphans } = detectOrphansAndBottlenecks(graph);
      const reasons = new Set(orphans.map((o) => `${o.nodeId}:${o.reason}`));

      expect(reasons.has("trigger:disabled:disabled_trigger")).toBe(true);
      expect(reasons.has("trigger:dangling:missing_target")).toBe(true);
      expect(reasons.has("topic_sub:paused-target:inactive_target")).toBe(true);
      expect(reasons.has("task:offline-exec:offline_executor")).toBe(true);
      expect(reasons.has("task:missing-exec:missing_executor")).toBe(true);
      expect(reasons.has("task:missing-exec:missing_dependency")).toBe(true);
      expect(reasons.has("task:bad-cred:unhealthy_credential")).toBe(true);

      // Highest severity items (critical) are sorted first
      expect(orphans[0].severity).toBe("critical");
    });

    it("ranks SPOFs by downstream fan-out >= 3 and excludes nodes below threshold", () => {
      const graph: DependencyGraph = {
        nodes: [
          node("executor:heavy", "executor", "online", "Heavy Executor"),
          node("executor:light", "executor", "online", "Light Executor"),
          node("credential:shared", "credential", "active", "Shared API Key"),
          node("trigger:cascade", "trigger", "enabled", "Root Alert Trigger"),
          node("task:1", "task", "active"),
          node("task:2", "task", "active"),
          node("task:3", "task", "active"),
          node("task:4", "task", "active"),
          node("task:5", "task", "active"),
          node("task:6", "task", "active"),
          node("orch:1", "orchestration", "active"),
        ],
        edges: [
          // credential:shared -> 5 direct consumers (task 1..4 + orch:1)
          {
            fromId: "task:1",
            toId: "credential:shared",
            relation: "uses_credential",
          },
          {
            fromId: "task:2",
            toId: "credential:shared",
            relation: "uses_credential",
          },
          {
            fromId: "task:3",
            toId: "credential:shared",
            relation: "uses_credential",
          },
          {
            fromId: "task:4",
            toId: "credential:shared",
            relation: "uses_credential",
          },
          {
            fromId: "orch:1",
            toId: "credential:shared",
            relation: "uses_credential",
          },

          // executor:heavy -> 3 direct tasks (task 1..3) + task:3 chains to task:5 (total 4)
          { fromId: "task:1", toId: "executor:heavy", relation: "executes_on" },
          { fromId: "task:2", toId: "executor:heavy", relation: "executes_on" },
          { fromId: "task:3", toId: "executor:heavy", relation: "executes_on" },
          { fromId: "task:3", toId: "task:5", relation: "chains_to" },

          // executor:light -> only 2 tasks (task:5, task:6) -> NOT SPOF (< 3)
          { fromId: "task:5", toId: "executor:light", relation: "executes_on" },
          { fromId: "task:6", toId: "executor:light", relation: "executes_on" },

          // trigger:cascade -> task:4 -> task:5 -> task:6 (3 downstream automation nodes -> SPOF!)
          { fromId: "trigger:cascade", toId: "task:4", relation: "triggers" },
          { fromId: "task:4", toId: "task:5", relation: "chains_to" },
          { fromId: "task:5", toId: "task:6", relation: "chains_to" },
        ],
      };

      const { spofs } = detectOrphansAndBottlenecks(graph);
      const spofIds = spofs.map((s) => s.nodeId);

      expect(spofIds).not.toContain("executor:light");
      expect(spofIds).toEqual([
        "credential:shared",
        "executor:heavy",
        "trigger:cascade",
      ]);

      // credential:shared impacts task:1..4, orch:1, plus cascading task:5, task:6 = 7
      expect(spofs[0].directFanOut).toBe(5);
      expect(spofs[0].transitiveDownstreamCount).toBe(7);
      expect(spofs[0].severity).toBe("high");

      // executor:heavy impacts task:1..3 directly + task:5, task:6 transitively = 5
      expect(spofs[1].directFanOut).toBe(3);
      expect(spofs[1].transitiveDownstreamCount).toBe(5);

      // trigger:cascade impacts task:4 -> task:5 -> task:6 = 3
      expect(spofs[2].directFanOut).toBe(1);
      expect(spofs[2].transitiveDownstreamCount).toBe(3);
      expect(spofs[2].severity).toBe("medium");
    });

    it("marks an offline executor with >= 3 downstream tasks as critical SPOF", () => {
      const graph: DependencyGraph = {
        nodes: [
          node("executor:dead", "executor", "offline", "Down Executor"),
          node("task:1", "task", "active"),
          node("task:2", "task", "active"),
          node("task:3", "task", "active"),
        ],
        edges: [
          { fromId: "task:1", toId: "executor:dead", relation: "executes_on" },
          { fromId: "task:2", toId: "executor:dead", relation: "executes_on" },
          { fromId: "task:3", toId: "executor:dead", relation: "executes_on" },
        ],
      };

      const { spofs } = detectOrphansAndBottlenecks(graph);
      expect(spofs).toHaveLength(1);
      expect(spofs[0].severity).toBe("critical");
    });
  });

  // ── 3. Cascading Blast-Radius Simulator ───────────────────────────────────

  describe("simulateNodeBlastRadius (depth, reverse bindings, tree, severity & mitigations)", () => {
    it("propagates executor failure through executes_on into multi-hop chains_to & publishes_to", () => {
      const graph: DependencyGraph = {
        nodes: [
          node("executor:1", "executor", "online", "Primary Worker", {
            entityId: EXEC_1,
          }),
          node("task:1", "task", "active", "Extract"),
          node("task:2", "task", "active", "Transform"),
          node("topic_sub:1", "topic_sub", "enabled", "Notify Sub"),
          node("task:3", "task", "active", "Load"),
          node("orch:1", "orchestration", "active", "Downstream Orch"),
        ],
        edges: [
          { fromId: "task:1", toId: "executor:1", relation: "executes_on" },
          { fromId: "task:1", toId: "task:2", relation: "chains_to" },
          { fromId: "task:2", toId: "topic_sub:1", relation: "publishes_to" },
          { fromId: "topic_sub:1", toId: "task:3", relation: "triggers" },
          { fromId: "task:3", toId: "orch:1", relation: "invokes_sop" },
        ],
      };

      // Lookup by raw entityId UUID fallback works seamlessly
      const full = simulateNodeBlastRadius(graph, EXEC_1, 6);
      expect(full).not.toBeNull();
      expect(full!.targetNode.id).toBe("executor:1");
      expect(full!.directImpactedCount).toBe(1);
      expect(full!.transitiveImpactedCount).toBe(4);
      expect(full!.totalImpactedCount).toBe(5);
      expect(full!.reachedDepth).toBe(5);
      expect(full!.truncatedByMaxDepth).toBe(false);
      expect(full!.severity).toBe("critical"); // infra target with >= 4 active impacted
      expect(full!.impactedCountByKind).toEqual({
        task: 3,
        trigger: 0,
        topic_sub: 1,
        briefing: 0,
        orchestration: 1,
        executor: 0,
        credential: 0,
      });
      expect(full!.directImpacted[0]).toMatchObject({
        nodeId: "task:1",
        depth: 1,
        impactType: "direct",
        viaRelation: "executes_on",
        path: ["executor:1", "task:1"],
      });
      expect(full!.impactTree.nodeId).toBe("executor:1");
      expect(full!.impactTree.children[0].nodeId).toBe("task:1");
      expect(full!.impactTree.children[0].children[0].nodeId).toBe("task:2");
      expect(full!.mitigationChecklist.length).toBeGreaterThanOrEqual(3);
      expect(full!.mitigationChecklist[0].order).toBe(1);
      expect(full!.mitigationChecklist[0].priority).toBe("p0");

      // Respects maxDepth truncation and appends truncation mitigation guidance
      const shallow = simulateNodeBlastRadius(graph, "executor:1", 2);
      expect(shallow!.totalImpactedCount).toBe(2);
      expect(shallow!.reachedDepth).toBe(2);
      expect(shallow!.truncatedByMaxDepth).toBe(true);
      expect(
        shallow!.mitigationChecklist.some((s) => s.action.includes("maxDepth")),
      ).toBe(true);
    });

    it("computes low, medium, high, and critical severity tiers accurately and handles cycles safely", () => {
      // Isolated node -> low
      const isolated = simulateNodeBlastRadius(
        { nodes: [node("task:alone", "task", "active")], edges: [] },
        "task:alone",
      );
      expect(isolated!.severity).toBe("low");
      expect(isolated!.totalImpactedCount).toBe(0);

      // 1 direct impacted -> medium
      const medium = simulateNodeBlastRadius(
        {
          nodes: [
            node("task:a", "task", "active"),
            node("task:b", "task", "active"),
          ],
          edges: [{ fromId: "task:a", toId: "task:b", relation: "chains_to" }],
        },
        "task:a",
      );
      expect(medium!.severity).toBe("medium");

      // Cyclic 4-node loop -> terminates cleanly, reaches depth 3 -> high
      const cyclic = simulateNodeBlastRadius(
        {
          nodes: [
            node("task:1", "task", "active"),
            node("task:2", "task", "active"),
            node("task:3", "task", "active"),
            node("task:4", "task", "active"),
          ],
          edges: [
            { fromId: "task:1", toId: "task:2", relation: "chains_to" },
            { fromId: "task:2", toId: "task:3", relation: "chains_to" },
            { fromId: "task:3", toId: "task:4", relation: "chains_to" },
            { fromId: "task:4", toId: "task:1", relation: "chains_to" },
          ],
        },
        "task:1",
      );
      expect(cyclic!.totalImpactedCount).toBe(3);
      expect(cyclic!.reachedDepth).toBe(3);
      expect(cyclic!.severity).toBe("high");
    });

    it("returns null when targetNodeId does not exist", () => {
      const res = simulateNodeBlastRadius(
        { nodes: [node("task:1", "task", "active")], edges: [] },
        "task:missing",
      );
      expect(res).toBeNull();
    });
  });

  describe("matchesTopicPattern & analyzeDependencyGraph", () => {
    it("matches exact, single-segment *, and multi-segment **/# topic patterns", () => {
      expect(matchesTopicPattern("ops.alert.critical", "ops.alert.*")).toBe(
        true,
      );
      expect(matchesTopicPattern("ops.alert.cpu.high", "ops.alert.*")).toBe(
        false,
      );
      expect(matchesTopicPattern("ops.alert.cpu.high", "ops.**")).toBe(true);
      expect(matchesTopicPattern("briefing.cost_anomaly", "briefing.#")).toBe(
        true,
      );
      expect(matchesTopicPattern("ops.alert", "billing.alert")).toBe(false);
    });

    it("computes bounded 0..100 healthScore in stats", () => {
      const healthy = analyzeDependencyGraph({
        nodes: [node("task:1", "task", "active")],
        edges: [],
      });
      expect(healthy.stats.healthScore).toBe(100);
      expect(healthy.stats.totalNodes).toBe(1);
    });
  });

  // ── 4. Service SQL Scoping, Secret Hygiene & 42P01 Fail-Open ──────────────

  describe("DependencyDagService (live SQL synthesis, role scoping & 42P01 fail-open)", () => {
    it("synthesizes unified fleet graph for ADMIN without ever querying secret columns", async () => {
      const executedSql: Array<{ sql: string; params: unknown[] }> = [];

      const queryMock = jest.fn(async (sql: string, params: unknown[]) => {
        executedSql.push({ sql, params });

        if (sql.includes('FROM "tasks"')) {
          return [
            {
              id: TASK_1,
              name: "Collect Metrics",
              status: "active",
              triggerType: "cron",
              cronExpression: "0 * * * *",
              fixedRate: null,
              dependencies: null,
              runOnUpstreamFailure: false,
              executorId: EXEC_1,
              executorGroup: null,
              executorAppName: null,
              projectId: PROJ_A,
              ownerUserId: 1,
              params: { publishTopic: "ops.alert.cpu", credentialId: CRED_1 },
            },
            {
              id: TASK_2,
              name: "Auto Remediate",
              status: "active",
              triggerType: "api",
              cronExpression: null,
              fixedRate: null,
              dependencies: { upstream: TASK_1 },
              runOnUpstreamFailure: false,
              executorId: EXEC_1,
              executorGroup: null,
              executorAppName: null,
              projectId: PROJ_A,
              ownerUserId: 1,
              params: null,
            },
            {
              id: TASK_3,
              name: "Offline Runner Job",
              status: "active",
              triggerType: "cron",
              cronExpression: "*/5 * * * *",
              fixedRate: null,
              dependencies: { prev: TASK_2 },
              runOnUpstreamFailure: false,
              executorId: EXEC_2,
              executorGroup: null,
              executorAppName: null,
              projectId: PROJ_A,
              ownerUserId: 1,
              params: null,
            },
          ];
        }

        if (sql.includes('FROM "agent_inbound_triggers"')) {
          return [
            {
              id: TRIG_1,
              project_id: PROJ_A,
              name: "Alertmanager Webhook",
              source_type: "alertmanager",
              target_kind: "task",
              target_id: TASK_1,
              session_strategy: "isolated",
              enabled: true,
              created_by: 1,
            },
          ];
        }

        if (sql.includes('FROM "agent_topic_subscriptions"')) {
          return [
            {
              id: SUB_1,
              name: "CPU Alert Loop Sub",
              project_id: PROJ_A,
              topic_pattern: "ops.alert.*",
              target_kind: "task",
              target_id: TASK_1, // forms cycle: task:1 -> topic_sub:1 -> task:1
              session_strategy: "new",
              max_cascade_depth: 3,
              cooldown_sec: 60,
              enabled: true,
              match_count: 12,
              created_by: 1,
            },
          ];
        }

        if (sql.includes('FROM "briefing_schedules"')) {
          return [
            {
              id: BRIEF_1,
              name: "Daily Ops Briefing",
              digest_kind: "ops_briefing",
              enabled: true,
              cron_expr: "0 9 * * *",
              timezone: "Asia/Shanghai",
              window_hours: 24,
              project_id: PROJ_A,
              delivery_channel: "inbox",
              last_status: "sent",
              created_by: 1,
            },
          ];
        }

        if (sql.includes('FROM "employee"')) {
          return [
            {
              id: EMP_1,
              name: "SRE On-Call",
              project_id: PROJ_A,
              status: "published",
            },
          ];
        }

        if (sql.includes('FROM "orchestration_graph"')) {
          return [
            {
              id: ORCH_1,
              name: "Incident Triage DAG",
              version: 2,
              owner_employee_id: EMP_1,
              spec: {},
              status: "active",
              created_by: 1,
            },
          ];
        }

        if (sql.includes('FROM "orchestration_node"')) {
          return [
            {
              id: "10000001-0000-4000-8000-000000000001",
              graph_id: ORCH_1,
              node_key: "step_collect",
              node_type: "script",
              config: { taskId: TASK_1, executorId: EXEC_1 },
            },
          ];
        }

        if (sql.includes('FROM "executors"')) {
          return [
            {
              id: EXEC_1,
              appName: "worker-prod",
              address: "10.0.0.10:8080",
              status: "online",
              offlineReason: null,
              dispatchMode: "push",
              groupName: "prod",
              runningTaskCount: 1,
              maxConcurrentTasks: 10,
              projectId: PROJ_A,
            },
            {
              id: EXEC_2,
              appName: "worker-edge",
              address: "10.0.0.11:8080",
              status: "offline",
              offlineReason: "stale_timeout",
              dispatchMode: "pull",
              groupName: "edge",
              runningTaskCount: 0,
              maxConcurrentTasks: 4,
              projectId: PROJ_A,
            },
          ];
        }

        if (sql.includes('FROM "user_credentials"')) {
          return [
            {
              id: CRED_1,
              userId: 1,
              providerKey: "pagerduty",
              label: "prod-api",
              kind: "api_key",
              expiresAt: null,
              refreshState: "ok",
              revokedAt: null,
            },
          ];
        }

        if (sql.includes('FROM "employee_env_bindings"')) {
          return [
            {
              employee_id: EMP_1,
              env_key: "PD_TOKEN",
              credential_id: CRED_1,
              enabled: true,
            },
          ];
        }

        if (sql.includes('FROM "credential_grants"')) {
          return [];
        }

        return [];
      });

      const service = new DependencyDagService({
        query: queryMock,
      } as unknown as DataSource);

      const res = await service.getGraph(
        ADMIN_USER,
        undefined,
        new Date("2026-12-27T04:00:00.000Z"),
      );

      expect(res.degradedSources).toEqual([]);
      expect(res.generatedAt).toBe("2026-12-27T04:00:00.000Z");

      // All 7 node kinds populated
      expect(res.stats.nodeCountByKind).toEqual({
        task: 3,
        trigger: 1,
        topic_sub: 1,
        briefing: 1,
        orchestration: 1,
        executor: 2,
        credential: 1,
      });

      // Cycle detected: task:TASK_1 --publishes_to--> topic_sub:SUB_1 --triggers--> task:TASK_1
      expect(res.cycles).toHaveLength(1);
      expect(res.cycles[0].sccNodeIds).toEqual([
        `task:${TASK_1}`,
        `topic_sub:${SUB_1}`,
      ]);

      // Offline executor finding detected on TASK_3 -> EXEC_2
      expect(
        res.orphans.some(
          (o) =>
            o.nodeId === `task:${TASK_3}` && o.reason === "offline_executor",
        ),
      ).toBe(true);

      // SPOF detected on EXEC_1 (direct: task:1, task:2, orch:1 = 3; transitive includes topic_sub:1 & task:3)
      expect(res.spofs.some((s) => s.nodeId === `executor:${EXEC_1}`)).toBe(
        true,
      );

      // Credential hygiene: NEVER query any secret/token/encrypted column in SQL
      const allSqlText = executedSql.map((e) => e.sql).join("\n");
      expect(allSqlText).not.toMatch(
        /secret_encrypted|payloadEnc|webhookSecret|tokenHash|delivery_target|"secrets"/i,
      );
      // ADMIN does not query project_members
      expect(allSqlText).not.toContain('FROM "project_members"');
    });

    it("enforces USER role scoping across project memberships, owned resources, and own credentials only", async () => {
      const executedSql: Array<{ sql: string; params: unknown[] }> = [];

      const queryMock = jest.fn(async (sql: string, params: unknown[]) => {
        executedSql.push({ sql, params });
        if (sql.includes('FROM "project_members"')) {
          return [{ projectId: PROJ_A }];
        }
        return [];
      });

      const service = new DependencyDagService({
        query: queryMock,
      } as unknown as DataSource);

      await service.getGraph(REGULAR_USER, { projectId: PROJ_A });

      const pmCall = executedSql.find((e) =>
        e.sql.includes('FROM "project_members"'),
      );
      expect(pmCall).toBeDefined();
      expect(pmCall!.params[0]).toBe(REGULAR_USER.id);

      const tasksCall = executedSql.find((e) => e.sql.includes('FROM "tasks"'));
      expect(tasksCall!.sql).toContain('t."ownerUserId" =');
      expect(tasksCall!.params).toContain(REGULAR_USER.id);
      expect(tasksCall!.params).toContain(PROJ_A);

      const triggersCall = executedSql.find((e) =>
        e.sql.includes('FROM "agent_inbound_triggers"'),
      );
      expect(triggersCall!.sql).toContain('it."created_by" =');
      expect(triggersCall!.params).toContain(REGULAR_USER.id);

      const credsCall = executedSql.find((e) =>
        e.sql.includes('FROM "user_credentials"'),
      );
      expect(credsCall!.sql).toContain('c."userId" = $1');
      expect(credsCall!.params[0]).toBe(REGULAR_USER.id);

      // Now test requesting a project the USER is NOT a member of (PROJ_B):
      // executors query should be skipped completely (no pinned executors, not a project member)
      executedSql.length = 0;
      await service.getGraph(REGULAR_USER, { projectId: PROJ_B });
      const execCallUnauthorizedProj = executedSql.find((e) =>
        e.sql.includes('FROM "executors"'),
      );
      expect(execCallUnauthorizedProj).toBeUndefined();
    });

    it("fails open per source table on PostgreSQL 42P01 and populates degradedSources[]", async () => {
      const queryMock = jest.fn(async (sql: string) => {
        if (sql.includes('FROM "agent_inbound_triggers"')) {
          throw makePgError(
            "42P01",
            'relation "agent_inbound_triggers" does not exist',
          );
        }
        if (sql.includes('FROM "briefing_schedules"')) {
          throw makePgError(
            "42P01",
            'relation "briefing_schedules" does not exist',
          );
        }
        if (sql.includes('FROM "orchestration_graph"')) {
          throw makePgError(
            "42P01",
            'relation "orchestration_graph" does not exist',
          );
        }
        if (sql.includes('FROM "tasks"')) {
          return [
            {
              id: TASK_1,
              name: "Surviving Task",
              status: "active",
              triggerType: "cron",
              cronExpression: "0 * * * *",
              fixedRate: null,
              dependencies: null,
              runOnUpstreamFailure: false,
              executorId: null,
              executorGroup: null,
              executorAppName: null,
              projectId: PROJ_A,
              ownerUserId: 1,
              params: null,
            },
          ];
        }
        return [];
      });

      const service = new DependencyDagService({
        query: queryMock,
      } as unknown as DataSource);

      const res = await service.getGraph(ADMIN_USER);

      expect(res.degradedSources).toEqual([
        "agent_inbound_triggers",
        "briefing_schedules",
        "orchestration_graph",
      ]);
      expect(res.nodes).toHaveLength(1);
      expect(res.nodes[0].id).toBe(`task:${TASK_1}`);
    });

    it("propagates unexpected non-42P01 database errors instead of swallowing them", async () => {
      const queryMock = jest.fn(async () => {
        throw makePgError(
          "57P01",
          "terminating connection due to admin command",
        );
      });

      const service = new DependencyDagService({
        query: queryMock,
      } as unknown as DataSource);

      await expect(service.getGraph(ADMIN_USER)).rejects.toThrow(
        "terminating connection",
      );
    });

    it("supports inline dry-run graph in simulateBlastRadius without touching DataSource", async () => {
      const queryMock = jest.fn();
      const service = new DependencyDagService({
        query: queryMock,
      } as unknown as DataSource);

      const result = await service.simulateBlastRadius(REGULAR_USER, {
        targetNodeId: "cred-1",
        maxDepth: 4,
        graph: {
          nodes: [
            {
              id: "cred-1",
              kind: "credential",
              label: "Prod Key",
              status: "active",
            },
            {
              id: "task-1",
              kind: "task",
              label: "Billing Sync",
              status: "active",
            },
            {
              id: "task-2",
              kind: "task",
              label: "Invoice Dispatch",
              status: "active",
            },
          ],
          edges: [
            { fromId: "task-1", toId: "cred-1", relation: "uses_credential" },
            { fromId: "task-1", toId: "task-2", relation: "chains_to" },
          ],
        },
      });

      expect(queryMock).not.toHaveBeenCalled();
      expect(result.targetNode.id).toBe("cred-1");
      expect(result.directImpactedCount).toBe(1);
      expect(result.transitiveImpactedCount).toBe(1);
      expect(result.totalImpactedCount).toBe(2);
      expect(result.degradedSources).toEqual([]);
    });

    it("throws NotFoundException / BadRequestException / UnauthorizedException on invalid inputs", async () => {
      const queryMock = jest.fn(async () => []);
      const service = new DependencyDagService({
        query: queryMock,
      } as unknown as DataSource);

      await expect(service.getGraph(undefined)).rejects.toThrow(
        UnauthorizedException,
      );
      await expect(
        service.getGraph(ADMIN_USER, { projectId: "not-a-uuid" }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.simulateBlastRadius(undefined, { targetNodeId: "task:1" }),
      ).rejects.toThrow(UnauthorizedException);
      await expect(
        service.simulateBlastRadius(ADMIN_USER, { targetNodeId: "   " }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.simulateBlastRadius(ADMIN_USER, {
          targetNodeId: "task:1",
          maxDepth: 99,
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.simulateBlastRadius(ADMIN_USER, {
          targetNodeId: "task:nonexistent",
          graph: { nodes: [], edges: [] },
        }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ── 5. Controller Authz Metadata & HTTP Contract ──────────────────────────

  describe("DependencyDagController authz metadata & route contract", () => {
    it("declares JwtAuthGuard + Roles(ADMIN, USER), NO WriteGuard, and static routes with HTTP 200 on POST blast-radius", () => {
      const controllerPath = Reflect.getMetadata(
        PATH_METADATA,
        DependencyDagController,
      );
      expect(controllerPath).toBe("scheduler/dependency-dag");

      const classGuards = Reflect.getMetadata(
        GUARDS_METADATA,
        DependencyDagController,
      );
      expect(classGuards).toContain(JwtAuthGuard);

      const classRoles = Reflect.getMetadata(
        ROLES_KEY,
        DependencyDagController,
      );
      expect(classRoles).toEqual([UserRole.ADMIN, UserRole.USER]);

      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, DependencyDagController),
      ).toBeUndefined();

      const getGraphHandler = DependencyDagController.prototype.getGraph;
      expect(Reflect.getMetadata(PATH_METADATA, getGraphHandler)).toBe("graph");
      expect(Reflect.getMetadata(METHOD_METADATA, getGraphHandler)).toBe(
        RequestMethod.GET,
      );
      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, getGraphHandler),
      ).toBeUndefined();

      const blastHandler =
        DependencyDagController.prototype.simulateBlastRadius;
      expect(Reflect.getMetadata(PATH_METADATA, blastHandler)).toBe(
        "blast-radius",
      );
      expect(Reflect.getMetadata(METHOD_METADATA, blastHandler)).toBe(
        RequestMethod.POST,
      );
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, blastHandler)).toBe(
        HttpStatus.OK,
      );
      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, blastHandler),
      ).toBeUndefined();
    });

    it("accepts DEFAULT_PROJECT_ID (00000000-0000-0000-0000-000000000001) in ValidationPipe and rejects non-UUID strings with 400", async () => {
      const DEFAULT_PROJECT_ID = "00000000-0000-0000-0000-000000000001";
      const pipe = new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      });

      const validGraphQuery = (await pipe.transform(
        { projectId: DEFAULT_PROJECT_ID },
        { type: "query", metatype: DependencyDagGraphQueryDto },
      )) as DependencyDagGraphQueryDto;
      expect(validGraphQuery.projectId).toBe(DEFAULT_PROJECT_ID);

      const validBlastDto = (await pipe.transform(
        {
          targetNodeId: `task:${TASK_1}`,
          projectId: DEFAULT_PROJECT_ID,
        },
        { type: "body", metatype: SimulateBlastRadiusDto },
      )) as SimulateBlastRadiusDto;
      expect(validBlastDto.projectId).toBe(DEFAULT_PROJECT_ID);

      await expect(
        pipe.transform(
          { projectId: "not-a-uuid" },
          { type: "query", metatype: DependencyDagGraphQueryDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          {
            targetNodeId: `task:${TASK_1}`,
            projectId: "not-a-uuid",
          },
          { type: "body", metatype: SimulateBlastRadiusDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
