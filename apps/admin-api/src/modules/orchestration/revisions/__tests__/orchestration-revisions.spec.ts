import { NotFoundException, RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { AddOrchestrationGraphRevisions1790000000412 } from "../../../../migrations/1790000000412-AddOrchestrationGraphRevisions";
import { UserRole } from "../../../users/entities/user.entity";
import { OrchestrationEdge } from "../../entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../../entities/orchestration-graph.entity";
import { OrchestrationNodeRun } from "../../entities/orchestration-node-run.entity";
import { OrchestrationNode } from "../../entities/orchestration-node.entity";
import { OrchestrationGraphRevision } from "../entities/orchestration-graph-revision.entity";
import { diffGraphSnapshots } from "../orchestration-graph-diff.util";
import { OrchestrationRevisionsController } from "../orchestration-revisions.controller";
import { OrchestrationRevisionsService } from "../orchestration-revisions.service";

const GRAPH_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_ID = "22222222-2222-4222-8222-222222222222";
const N_PLAN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const N_APPROVE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const N_DEPLOY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const N_EXTRA_RUN = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const N_EXTRA_IDLE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const E_1 = "10000000-0000-4000-8000-000000000001";
const E_2 = "10000000-0000-4000-8000-000000000002";

interface InMemoryState {
  graphs: OrchestrationGraph[];
  nodes: OrchestrationNode[];
  edges: OrchestrationEdge[];
  nodeRuns: Array<{ id: string; nodeId: string }>;
  revisions: OrchestrationGraphRevision[];
  queries: Array<{ sql: string; params?: unknown[] }>;
}

function extractInValues(value: unknown): unknown[] | null {
  if (
    value &&
    typeof value === "object" &&
    "_type" in (value as Record<string, unknown>) &&
    (value as { _type: unknown })._type === "in" &&
    Array.isArray((value as { _value?: unknown })._value)
  ) {
    return (value as { _value: unknown[] })._value;
  }
  return null;
}

function matchesWhere<T extends Record<string, unknown>>(
  row: T,
  where?: Record<string, unknown>,
): boolean {
  if (!where) return true;
  for (const [key, expected] of Object.entries(where)) {
    const inVals = extractInValues(expected);
    if (inVals !== null) {
      if (!inVals.includes(row[key])) return false;
    } else if (row[key] !== expected) {
      return false;
    }
  }
  return true;
}

function createHarness(initial?: Partial<InMemoryState>) {
  const baseDate = new Date("2026-12-26T00:00:00.000Z");
  const state: InMemoryState = {
    graphs: initial?.graphs ?? [
      {
        id: GRAPH_ID,
        name: "release-pipeline",
        version: 1,
        ownerEmployeeId: OWNER_ID,
        spec: { description: "发布编排" },
        inputSchema: { type: "object", required: ["tag"] },
        status: "active",
        dedupeKey: "release-pipeline-v1",
        createdBy: 7,
        createdAt: baseDate,
        updatedAt: baseDate,
      },
    ],
    nodes: initial?.nodes ?? [
      {
        id: N_PLAN,
        graphId: GRAPH_ID,
        nodeKey: "plan",
        nodeType: "employee_node",
        joinPolicy: null,
        config: { label: "方案评审", employeeId: OWNER_ID },
        slaMs: 120_000,
        maxAttempts: 2,
        createdAt: new Date("2026-12-26T00:00:01.000Z"),
      },
      {
        id: N_APPROVE,
        graphId: GRAPH_ID,
        nodeKey: "approve",
        nodeType: "human_approval",
        joinPolicy: null,
        config: { label: "人工审批" },
        slaMs: 300_000,
        maxAttempts: 1,
        createdAt: new Date("2026-12-26T00:00:02.000Z"),
      },
      {
        id: N_DEPLOY,
        graphId: GRAPH_ID,
        nodeKey: "deploy",
        nodeType: "script",
        joinPolicy: null,
        config: { label: "执行发布", script: "deploy.sh" },
        slaMs: 60_000,
        maxAttempts: 1,
        createdAt: new Date("2026-12-26T00:00:03.000Z"),
      },
    ],
    edges: initial?.edges ?? [
      {
        id: E_1,
        graphId: GRAPH_ID,
        fromNodeId: N_PLAN,
        toNodeId: N_APPROVE,
        branchKey: null,
        condition: { ok: true },
        inputMapping: { planSummary: "result.summary" },
        createdAt: new Date("2026-12-26T00:00:04.000Z"),
      },
      {
        id: E_2,
        graphId: GRAPH_ID,
        fromNodeId: N_APPROVE,
        toNodeId: N_DEPLOY,
        branchKey: "approved",
        condition: { verdict: "allow" },
        inputMapping: { releaseTag: "$run.tag" },
        createdAt: new Date("2026-12-26T00:00:05.000Z"),
      },
    ],
    nodeRuns: initial?.nodeRuns ?? [],
    revisions: initial?.revisions ?? [],
    queries: [],
  };

  function collectionOf(entity: unknown): Array<Record<string, unknown>> {
    if (entity === OrchestrationGraph)
      return state.graphs as unknown as Array<Record<string, unknown>>;
    if (entity === OrchestrationNode)
      return state.nodes as unknown as Array<Record<string, unknown>>;
    if (entity === OrchestrationEdge)
      return state.edges as unknown as Array<Record<string, unknown>>;
    if (entity === OrchestrationNodeRun)
      return state.nodeRuns as unknown as Array<Record<string, unknown>>;
    if (entity === OrchestrationGraphRevision)
      return state.revisions as unknown as Array<Record<string, unknown>>;
    throw new Error(`Unexpected entity: ${String(entity)}`);
  }

  function makeRepo(entity: unknown) {
    return {
      findOne: jest.fn(
        async (opts?: {
          where?: Record<string, unknown>;
          order?: Record<string, "ASC" | "DESC">;
        }) => {
          const rows = collectionOf(entity).filter((row) =>
            matchesWhere(row, opts?.where),
          );
          if (opts?.order) {
            const entries = Object.entries(opts.order);
            rows.sort((a, b) => {
              for (const [field, dir] of entries) {
                const av = a[field];
                const bv = b[field];
                if (av === bv) continue;
                const cmp = Number(av) - Number(bv);
                const diff = Number.isNaN(cmp)
                  ? String(av).localeCompare(String(bv))
                  : cmp;
                if (diff !== 0) return dir === "DESC" ? -diff : diff;
              }
              return 0;
            });
          }
          return rows[0] ? { ...rows[0] } : null;
        },
      ),
      find: jest.fn(
        async (opts?: {
          where?: Record<string, unknown>;
          order?: Record<string, "ASC" | "DESC">;
        }) => {
          const rows = collectionOf(entity)
            .filter((row) => matchesWhere(row, opts?.where))
            .map((row) => ({ ...row }));
          if (opts?.order) {
            const entries = Object.entries(opts.order);
            rows.sort((a, b) => {
              for (const [field, dir] of entries) {
                const av = a[field];
                const bv = b[field];
                if (av === bv) continue;
                const cmp =
                  av instanceof Date && bv instanceof Date
                    ? av.getTime() - bv.getTime()
                    : Number(av) - Number(bv);
                const diff = Number.isNaN(cmp)
                  ? String(av).localeCompare(String(bv))
                  : cmp;
                if (diff !== 0) return dir === "DESC" ? -diff : diff;
              }
              return 0;
            });
          }
          return rows;
        },
      ),
      update: jest.fn(
        async (
          where: Record<string, unknown>,
          patch: Record<string, unknown>,
        ) => {
          const list = collectionOf(entity);
          let affected = 0;
          for (let i = 0; i < list.length; i += 1) {
            if (matchesWhere(list[i], where)) {
              list[i] = { ...list[i], ...patch };
              affected += 1;
            }
          }
          return { affected };
        },
      ),
      delete: jest.fn(async (where: Record<string, unknown>) => {
        const list = collectionOf(entity);
        let affected = 0;
        for (let i = list.length - 1; i >= 0; i -= 1) {
          if (matchesWhere(list[i], where)) {
            list.splice(i, 1);
            affected += 1;
          }
        }
        return { affected };
      }),
    };
  }

  const manager = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      state.queries.push({ sql, params });
      return [];
    }),
    getRepository: jest.fn((entity: unknown) => makeRepo(entity)),
    insert: jest.fn(
      async (entity: unknown, payload: Record<string, unknown>) => {
        const list = collectionOf(entity);
        if (entity === OrchestrationGraphRevision) {
          const dup = list.some(
            (r) =>
              r.graphId === payload.graphId && r.version === payload.version,
          );
          if (dup) {
            const err = new Error("duplicate key") as Error & { code: string };
            err.code = "23505";
            throw err;
          }
        }
        list.push({
          createdAt: new Date(),
          ...payload,
        });
        return { identifiers: [{ id: payload.id }] };
      },
    ),
  };

  const dataSource = {
    getRepository: jest.fn((entity: unknown) => makeRepo(entity)),
    transaction: jest.fn(
      async <T>(work: (em: typeof manager) => Promise<T>): Promise<T> =>
        work(manager),
    ),
  };

  return {
    state,
    dataSource,
    manager,
    service: new OrchestrationRevisionsService(dataSource as never),
  };
}

describe("orchestration-revisions（W49-5-ORCH-BE 快照 / 语义 Diff / 安全回滚）", () => {
  describe("纯语义图 Diff 引擎（diffGraphSnapshots）", () => {
    it("相同快照（含不同 JSON 键插入序）判定为无变更且零风险告警", () => {
      const snapA = {
        graph: {
          name: "g",
          spec: { a: 1, b: 2 },
          inputSchema: { type: "object", required: ["x"] },
        },
        nodes: [
          {
            nodeKey: "n1",
            nodeType: "employee_node",
            joinPolicy: null,
            config: { k2: "v2", k1: "v1" },
            slaMs: 60_000,
            maxAttempts: 2,
          },
        ],
        edges: [],
      };
      const snapB = {
        graph: {
          name: "g",
          spec: { b: 2, a: 1 },
          inputSchema: { required: ["x"], type: "object" },
        },
        nodes: [
          {
            nodeKey: "n1",
            nodeType: "employee_node",
            joinPolicy: null,
            config: { k1: "v1", k2: "v2" },
            slaMs: 60_000,
            maxAttempts: 2,
          },
        ],
        edges: [],
      };

      const diff = diffGraphSnapshots(snapA, snapB);
      expect(diff).toEqual({
        hasChanges: false,
        riskAlerts: [],
        addedNodes: [],
        removedNodes: [],
        modifiedNodes: [],
        addedEdges: [],
        removedEdges: [],
        modifiedEdges: [],
      });
    });

    it("准确识别节点增删改、SLA/inputMapping 变更与中英双语风险分级", () => {
      const v1 = {
        graph: {
          name: "release",
          spec: {},
          inputSchema: { type: "object", required: ["tag"] },
        },
        nodes: [
          {
            nodeKey: "plan",
            nodeType: "employee_node",
            joinPolicy: null,
            config: { label: "规划" },
            slaMs: 120_000,
            maxAttempts: 2,
          },
          {
            nodeKey: "approve",
            nodeType: "human_approval",
            joinPolicy: null,
            config: { label: "人工审批" },
            slaMs: 300_000,
            maxAttempts: 1,
          },
          {
            nodeKey: "deploy",
            nodeType: "script",
            joinPolicy: null,
            config: { label: "部署" },
            slaMs: 60_000,
            maxAttempts: 1,
          },
        ],
        edges: [
          {
            fromNodeKey: "plan",
            toNodeKey: "approve",
            branchKey: null,
            condition: { ok: true },
            inputMapping: { summary: "result.summary" },
          },
          {
            fromNodeKey: "approve",
            toNodeKey: "deploy",
            branchKey: "pass",
            condition: { verdict: "allow" },
            inputMapping: { tag: "$run.tag" },
          },
        ],
      };

      const v2 = {
        graph: {
          name: "release",
          spec: {},
          inputSchema: { type: "object", required: ["tag", "env"] },
        },
        nodes: [
          {
            nodeKey: "plan",
            nodeType: "employee_node",
            joinPolicy: null,
            config: { label: "规划" },
            slaMs: 30_000, // SLA 收紧
            maxAttempts: 3, // 重试调整
          },
          {
            nodeKey: "deploy",
            nodeType: "script",
            joinPolicy: null,
            config: { label: "部署", dryRun: false },
            slaMs: null, // SLA 移除
            maxAttempts: 1,
          },
          {
            nodeKey: "notify",
            nodeType: "script",
            joinPolicy: null,
            config: { label: "通知" },
            slaMs: 10_000,
            maxAttempts: 1,
          },
        ],
        edges: [
          {
            fromNodeKey: "plan",
            toNodeKey: "deploy",
            branchKey: null,
            condition: { ok: true },
            inputMapping: { summary: "result.brief" },
          },
          {
            fromNodeKey: "deploy",
            toNodeKey: "notify",
            branchKey: null,
            condition: {},
            inputMapping: {},
          },
        ],
      };

      const diff = diffGraphSnapshots(v1, v2);
      expect(diff.hasChanges).toBe(true);
      expect(diff.addedNodes.map((n) => n.nodeKey)).toEqual(["notify"]);
      expect(diff.removedNodes.map((n) => n.nodeKey)).toEqual(["approve"]);
      expect(diff.modifiedNodes).toEqual([
        {
          nodeKey: "deploy",
          label: "部署",
          fieldChanges: [
            { field: "slaMs", before: 60_000, after: null },
            {
              field: "config",
              before: { label: "部署" },
              after: { label: "部署", dryRun: false },
            },
          ],
        },
        {
          nodeKey: "plan",
          label: "规划",
          fieldChanges: [
            { field: "slaMs", before: 120_000, after: 30_000 },
            { field: "maxAttempts", before: 2, after: 3 },
          ],
        },
      ]);
      expect(diff.addedEdges.map((e) => e.edgeKey)).toEqual([
        "deploy->notify",
        "plan->deploy",
      ]);
      expect(diff.removedEdges.map((e) => e.edgeKey)).toEqual([
        "approve->deploy[pass]",
        "plan->approve",
      ]);

      const codes = diff.riskAlerts.map((a) => a.code);
      expect(codes).toContain("HUMAN_APPROVAL_REMOVED");
      expect(codes).toContain("SLA_GUARD_REMOVED");
      expect(codes).toContain("SLA_TIGHTENED");
      expect(codes).toContain("INPUT_MAPPING_CHANGED");
      expect(codes).toContain("EDGES_REMOVED");
      expect(codes).toContain("INPUT_SCHEMA_CHANGED");
      expect(codes).toContain("MAX_ATTEMPTS_CHANGED");
      // 严重级别严格按 high -> medium -> low 排序
      const severityRank = { high: 0, medium: 1, low: 2 } as const;
      for (let i = 1; i < diff.riskAlerts.length; i += 1) {
        expect(
          severityRank[diff.riskAlerts[i].severity],
        ).toBeGreaterThanOrEqual(severityRank[diff.riskAlerts[i - 1].severity]);
      }
      for (const alert of diff.riskAlerts) {
        expect(alert.messageZh.length).toBeGreaterThan(0);
        expect(alert.messageEn.length).toBeGreaterThan(0);
      }
    });

    it("同边仅修改 inputMapping 与 condition 时归入 modifiedEdges", () => {
      const from = {
        graph: { name: "g", spec: {}, inputSchema: {} },
        nodes: [
          { nodeKey: "a", nodeType: "script", config: {}, maxAttempts: 1 },
          { nodeKey: "b", nodeType: "script", config: {}, maxAttempts: 1 },
        ],
        edges: [
          {
            fromNodeKey: "a",
            toNodeKey: "b",
            branchKey: "ok",
            condition: { status: "ok" },
            inputMapping: { x: "result.old" },
          },
        ],
      };
      const to = {
        ...from,
        edges: [
          {
            fromNodeKey: "a",
            toNodeKey: "b",
            branchKey: "ok",
            condition: { status: "ok", verified: true },
            inputMapping: { x: "result.new" },
          },
        ],
      };

      const diff = diffGraphSnapshots(from, to);
      expect(diff.hasChanges).toBe(true);
      expect(diff.addedEdges).toEqual([]);
      expect(diff.removedEdges).toEqual([]);
      expect(diff.modifiedEdges).toEqual([
        {
          edgeKey: "a->b[ok]",
          fromNodeKey: "a",
          toNodeKey: "b",
          branchKey: "ok",
          fieldChanges: [
            {
              field: "condition",
              before: { status: "ok" },
              after: { status: "ok", verified: true },
            },
            {
              field: "inputMapping",
              before: { x: "result.old" },
              after: { x: "result.new" },
            },
          ],
        },
      ]);
      const codes = new Set(diff.riskAlerts.map((a) => a.code));
      expect(codes.has("INPUT_MAPPING_CHANGED")).toBe(true);
      expect(codes.has("EDGE_CONDITION_CHANGED")).toBe(true);
    });
  });

  describe("服务闭环（snapshot / list / diff / 安全事务 rollback）", () => {
    it("快照落盘、二次快照自动递增版本号、列表倒序返回与语义 Diff 闭环", async () => {
      const { state, service } = createHarness();

      // 1) v1 首次落盘
      const rev1 = await service.createSnapshot(
        GRAPH_ID,
        { changeNote: "  初始发布拓扑 v1  " },
        42,
      );
      expect(rev1).toMatchObject({
        graphId: GRAPH_ID,
        version: 1,
        changeNote: "初始发布拓扑 v1",
        actorUserId: 42,
        nodeCount: 3,
        edgeCount: 2,
      });
      expect(
        state.queries.some((q) => q.sql.includes("pg_advisory_xact_lock")),
      ).toBe(true);

      // 2) 编辑图（修改 deploy 的 SLA 并新增一个验证节点）后再次快照 -> 自动升级图至 v2
      state.nodes[2].slaMs = 15_000;
      state.nodes.push({
        id: N_EXTRA_IDLE,
        graphId: GRAPH_ID,
        nodeKey: "verify",
        nodeType: "script",
        joinPolicy: null,
        config: { label: "冒烟验证" },
        slaMs: 30_000,
        maxAttempts: 1,
        createdAt: new Date("2026-12-26T00:01:00.000Z"),
      });
      state.edges.push({
        id: "10000000-0000-4000-8000-000000000003",
        graphId: GRAPH_ID,
        fromNodeId: N_DEPLOY,
        toNodeId: N_EXTRA_IDLE,
        branchKey: null,
        condition: {},
        inputMapping: { deploymentId: "result.id" },
        createdAt: new Date("2026-12-26T00:01:01.000Z"),
      });

      const rev2 = await service.createSnapshot(
        GRAPH_ID,
        { changeNote: "新增 verify 节点并收紧 deploy SLA" },
        99,
      );
      expect(rev2).toMatchObject({
        graphId: GRAPH_ID,
        version: 2,
        changeNote: "新增 verify 节点并收紧 deploy SLA",
        actorUserId: 99,
        nodeCount: 4,
        edgeCount: 3,
      });
      expect(state.graphs[0].version).toBe(2);

      // 3) 列表按 version DESC 返回
      const listed = await service.listRevisions(GRAPH_ID);
      expect(listed.graphId).toBe(GRAPH_ID);
      expect(listed.currentVersion).toBe(2);
      expect(listed.items.map((item) => item.version)).toEqual([2, 1]);

      // 4) Diff v1 -> v2 与回滚预览 v2 -> v1
      const forwardDiff = await service.diffRevisions(GRAPH_ID, 1, 2);
      expect(forwardDiff.graphId).toBe(GRAPH_ID);
      expect(forwardDiff.fromVersion).toBe(1);
      expect(forwardDiff.toVersion).toBe(2);
      expect(forwardDiff.hasChanges).toBe(true);
      expect(forwardDiff.addedNodes.map((n) => n.nodeKey)).toEqual(["verify"]);
      expect(forwardDiff.modifiedNodes.map((n) => n.nodeKey)).toEqual([
        "deploy",
      ]);
      expect(forwardDiff.addedEdges.map((e) => e.edgeKey)).toEqual([
        "deploy->verify",
      ]);

      const previewRollback = await service.diffRevisions(GRAPH_ID, 2, 1);
      expect(previewRollback.removedNodes.map((n) => n.nodeKey)).toEqual([
        "verify",
      ]);
    });

    it("rollback 在单事务内单调升级至 version + 1，保住已有节点 UUID 且不删除被运行实例引用的节点", async () => {
      const { state, service } = createHarness();

      // 落盘 v1（plan -> approve -> deploy）
      await service.createSnapshot(GRAPH_ID, { changeNote: "v1" }, 7);

      // v2：移除 approve、修改 deploy SLA、增加两个节点：
      // - canary（被运行中历史实例 node_run 外键引用，不可物理删除）
      // - scratch（无任何运行引用，应安全清理）
      state.edges = state.edges.filter(
        (e) => e.fromNodeId !== N_APPROVE && e.toNodeId !== N_APPROVE,
      );
      state.nodes = state.nodes.filter((n) => n.id !== N_APPROVE);
      const deployNode = state.nodes.find((n) => n.id === N_DEPLOY)!;
      deployNode.slaMs = 10_000;
      state.nodes.push(
        {
          id: N_EXTRA_RUN,
          graphId: GRAPH_ID,
          nodeKey: "canary",
          nodeType: "script",
          joinPolicy: null,
          config: {},
          slaMs: null,
          maxAttempts: 1,
          createdAt: new Date("2026-12-26T00:02:00.000Z"),
        },
        {
          id: N_EXTRA_IDLE,
          graphId: GRAPH_ID,
          nodeKey: "scratch",
          nodeType: "script",
          joinPolicy: null,
          config: {},
          slaMs: null,
          maxAttempts: 1,
          createdAt: new Date("2026-12-26T00:02:01.000Z"),
        },
      );
      state.edges.push({
        id: "10000000-0000-4000-8000-000000000009",
        graphId: GRAPH_ID,
        fromNodeId: N_PLAN,
        toNodeId: N_EXTRA_RUN,
        branchKey: null,
        condition: {},
        inputMapping: {},
        createdAt: new Date("2026-12-26T00:02:02.000Z"),
      });
      // 模拟历史/在途运行实例引用 canary 节点
      state.nodeRuns.push({
        id: "99999999-9999-4999-8999-999999999999",
        nodeId: N_EXTRA_RUN,
      });

      await service.createSnapshot(GRAPH_ID, { changeNote: "v2" }, 7);
      expect(state.graphs[0].version).toBe(2);

      // 一键回滚至 v1
      const rolled = await service.rollbackToVersion(
        GRAPH_ID,
        1,
        { changeNote: "回滚到已验证的 v1" },
        88,
      );

      expect(rolled).toMatchObject({
        graphId: GRAPH_ID,
        previousVersion: 2,
        rolledBackToVersion: 1,
        newVersion: 3,
        restoredNodeCount: 3,
        restoredEdgeCount: 2,
      });
      expect(rolled.revisionId).toBeTruthy();
      expect(state.graphs[0].version).toBe(3);

      // 共有节点 plan / deploy 保持原 UUID 不变，deploy SLA 恢复为 60_000
      const planAfter = state.nodes.find((n) => n.nodeKey === "plan")!;
      const deployAfter = state.nodes.find((n) => n.nodeKey === "deploy")!;
      const approveAfter = state.nodes.find((n) => n.nodeKey === "approve")!;
      expect(planAfter.id).toBe(N_PLAN);
      expect(deployAfter.id).toBe(N_DEPLOY);
      expect(deployAfter.slaMs).toBe(60_000);
      expect(approveAfter.nodeType).toBe("human_approval");

      // 无引用的 scratch 已清理，但被运行实例引用的 canary 保留（零外键破坏）
      expect(state.nodes.some((n) => n.nodeKey === "scratch")).toBe(false);
      expect(state.nodes.some((n) => n.id === N_EXTRA_RUN)).toBe(true);
      // 过期边 plan->canary 已移除，v1 的两条边完整恢复
      expect(state.edges).toHaveLength(2);
      expect(
        state.edges.some(
          (e) => e.fromNodeId === N_PLAN && e.toNodeId === N_EXTRA_RUN,
        ),
      ).toBe(false);

      // v3 快照与 v1 拓扑零差异
      const postDiff = await service.diffRevisions(GRAPH_ID, 1, 3);
      expect(postDiff.hasChanges).toBe(false);
      expect(postDiff.riskAlerts).toEqual([]);
    });

    it("目标快照损坏（含环）时 rollback fail-closed 拒绝且不修改当前图版本", async () => {
      const { state, service } = createHarness({
        revisions: [
          {
            id: "77777777-7777-4777-8777-777777777777",
            graphId: GRAPH_ID,
            version: 1,
            snapshotJson: {
              graph: { name: "cyclic", spec: {}, inputSchema: {} },
              nodes: [
                {
                  nodeKey: "a",
                  nodeType: "script",
                  config: {},
                  maxAttempts: 1,
                },
                {
                  nodeKey: "b",
                  nodeType: "script",
                  config: {},
                  maxAttempts: 1,
                },
              ],
              edges: [
                {
                  fromNodeKey: "a",
                  toNodeKey: "b",
                  condition: {},
                  inputMapping: {},
                },
                {
                  fromNodeKey: "b",
                  toNodeKey: "a",
                  condition: {},
                  inputMapping: {},
                },
              ],
            },
            changeNote: "corrupted",
            actorUserId: 1,
            createdAt: new Date("2026-12-26T00:00:00.000Z"),
          },
        ],
      });

      await expect(
        service.rollbackToVersion(GRAPH_ID, 1, {}, 1),
      ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
      expect(state.graphs[0].version).toBe(1);
    });

    it("图不存在返回 ORCH_GRAPH_NOT_FOUND，修订版本不存在抛出 NotFoundException", async () => {
      const { service } = createHarness();
      const missingGraph = "99999999-9999-4999-8999-999999999999";

      await expect(service.listRevisions(missingGraph)).rejects.toMatchObject({
        errorCode: "ORCH_GRAPH_NOT_FOUND",
      });

      await expect(
        service.diffRevisions(GRAPH_ID, 1, 2),
      ).rejects.toBeInstanceOf(NotFoundException);

      await expect(
        service.rollbackToVersion(GRAPH_ID, 99, {}, 1),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("控制器鉴权元数据与路由契约（仓内铁律校验）", () => {
    it("类级 @UseGuards(JwtAuthGuard) + @Roles(UserRole.ADMIN)，绝不与 @WriteGuard 共存", () => {
      expect(
        Reflect.getMetadata(PATH_METADATA, OrchestrationRevisionsController),
      ).toBe("orchestration-graphs");
      expect(
        Reflect.getMetadata(GUARDS_METADATA, OrchestrationRevisionsController),
      ).toEqual(expect.arrayContaining([JwtAuthGuard]));
      expect(
        Reflect.getOwnMetadata(ROLES_KEY, OrchestrationRevisionsController),
      ).toEqual([UserRole.ADMIN]);
      expect(
        Reflect.getOwnMetadata(
          WRITE_GUARD_KEY,
          OrchestrationRevisionsController,
        ),
      ).toBeUndefined();

      const proto = OrchestrationRevisionsController.prototype;
      const expectedRoutes: Array<[keyof typeof proto, RequestMethod, string]> =
        [
          ["createSnapshot", RequestMethod.POST, ":id/revisions/snapshot"],
          ["listRevisions", RequestMethod.GET, ":id/revisions"],
          ["diffRevisions", RequestMethod.GET, ":id/revisions/diff"],
          ["rollback", RequestMethod.POST, ":id/revisions/:version/rollback"],
        ];

      for (const [methodName, httpMethod, routePath] of expectedRoutes) {
        const handler = proto[methodName];
        expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(httpMethod);
        expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(routePath);
        expect(
          Reflect.getOwnMetadata(WRITE_GUARD_KEY, handler),
        ).toBeUndefined();
      }
    });

    it("控制器正确透传操作人 userId 至服务层", async () => {
      const mockService = {
        createSnapshot: jest.fn(async () => ({ id: "rev-1" })),
        listRevisions: jest.fn(async () => ({ items: [] })),
        diffRevisions: jest.fn(async () => ({ hasChanges: false })),
        rollbackToVersion: jest.fn(async () => ({ newVersion: 2 })),
      };
      const controller = new OrchestrationRevisionsController(
        mockService as never,
      );

      await controller.createSnapshot(
        GRAPH_ID,
        { changeNote: "note" },
        {
          id: 12,
          username: "admin",
          email: "admin@example.com",
          role: UserRole.ADMIN,
          isActive: true,
        },
      );
      expect(mockService.createSnapshot).toHaveBeenCalledWith(
        GRAPH_ID,
        { changeNote: "note" },
        12,
      );

      await controller.rollback(
        GRAPH_ID,
        1,
        { changeNote: "back" },
        {
          type: "apiKey",
          userId: 34,
          keyPrefix: "acf_test",
          apiKeyId: 5,
          scope: "manage" as never,
        },
      );
      expect(mockService.rollbackToVersion).toHaveBeenCalledWith(
        GRAPH_ID,
        1,
        { changeNote: "back" },
        34,
      );
    });
  });

  describe("迁移 1790000000412 幂等与对称性", () => {
    it("up/down 严格对称且全部使用 IF [NOT] EXISTS（零 CONCURRENTLY）", async () => {
      const migration = new AddOrchestrationGraphRevisions1790000000412();
      expect(migration.name).toBe(
        "AddOrchestrationGraphRevisions1790000000412",
      );

      const upSql: string[] = [];
      const downSql: string[] = [];
      await migration.up({
        query: jest.fn(async (sql: string) => {
          upSql.push(sql);
        }),
      } as never);
      await migration.down({
        query: jest.fn(async (sql: string) => {
          downSql.push(sql);
        }),
      } as never);

      expect(upSql.join("\n")).toContain(
        'CREATE TABLE IF NOT EXISTS "orchestration_graph_revisions"',
      );
      expect(upSql.join("\n")).toContain(
        'CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_graph_revisions_graph_version"',
      );
      expect(upSql.join("\n")).not.toContain("CONCURRENTLY");
      expect(downSql).toEqual([
        'DROP INDEX IF EXISTS "uq_orch_graph_revisions_graph_version"',
        'DROP TABLE IF EXISTS "orchestration_graph_revisions"',
      ]);
    });
  });
});
