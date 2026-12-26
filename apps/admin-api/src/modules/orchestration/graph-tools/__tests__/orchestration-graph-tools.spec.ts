import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../../users/entities/user.entity";
import { OrchestrationGraphToolsController } from "../orchestration-graph-tools.controller";
import { OrchestrationGraphToolsService } from "../orchestration-graph-tools.service";
import {
  GRAPH_EXPORT_SCHEMA_VERSION,
  validateOrchestrationGraphDraft,
} from "../orchestration-graph-validator.util";

const GRAPH_ID = "11111111-1111-1111-1111-111111111111";
const OWNER_ID = "22222222-2222-2222-2222-222222222222";
const N1 = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const N2 = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

describe("orchestration-graph-tools（MA-F2 干跑校验 + GitOps 导出）", () => {
  it("合法 DAG 通过校验并返回稳定拓扑序", () => {
    const result = validateOrchestrationGraphDraft({
      name: "multi-employee-review",
      inputSchema: { type: "object", properties: { repo: { type: "string" } } },
      nodes: [
        { nodeKey: "research", nodeType: "employee_node" },
        { nodeKey: "review", nodeType: "employee_node", joinPolicy: "all" },
        {
          nodeKey: "approve",
          nodeType: "human_approval",
          slaMs: 60_000,
          maxAttempts: 2,
        },
      ],
      edges: [
        {
          fromNodeKey: "research",
          toNodeKey: "review",
          condition: { ok: true },
          inputMapping: { brief: "summary", repo: "$run.repo" },
        },
        {
          fromNodeKey: "review",
          toNodeKey: "approve",
          inputMapping: { findings: "result.findings" },
        },
      ],
    });

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.summary).toEqual({
      nodeCount: 3,
      edgeCount: 2,
      rootNodeKeys: ["research"],
      topologicalOrder: ["research", "review", "approve"],
      hasCycle: false,
    });
  });

  it("拦截非法节点类型、悬空引用、自环、有向环与原型污染映射表达式", () => {
    const result = validateOrchestrationGraphDraft({
      nodes: [
        { nodeKey: "a", nodeType: "employee_node" },
        { nodeKey: "b", nodeType: "unknown_type" },
        { nodeKey: "c", nodeType: "script", joinPolicy: "all", maxAttempts: 9 },
      ],
      edges: [
        {
          fromNodeKey: "a",
          toNodeKey: "b",
          inputMapping: { "__proto__.x": "summary" },
        },
        { fromNodeKey: "b", toNodeKey: "a" },
        { fromNodeKey: "a", toNodeKey: "a" },
        { fromNodeKey: "a", toNodeKey: "missing_node" },
      ],
    });

    expect(result.valid).toBe(false);
    const codes = new Set(result.errors.map((e) => e.code));
    expect(codes.has("INVALID_NODE_TYPE")).toBe(true);
    expect(codes.has("INVALID_JOIN_POLICY")).toBe(true);
    expect(codes.has("INVALID_MAX_ATTEMPTS")).toBe(true);
    expect(codes.has("INVALID_INPUT_MAPPING")).toBe(true);
    expect(codes.has("SELF_LOOP_EDGE")).toBe(true);
    expect(codes.has("DANGLING_EDGE_REFERENCE")).toBe(true);
    expect(codes.has("GRAPH_CYCLE_DETECTED")).toBe(true);
    expect(result.summary.hasCycle).toBe(true);
    expect(result.summary.topologicalOrder).toEqual([]);
  });

  it("exportGraph 导出声明式 GitOps JSON 且可直接回传 validateGraph 校验通过", async () => {
    const graphRow = {
      id: GRAPH_ID,
      name: "release-pipeline",
      version: 2,
      ownerEmployeeId: OWNER_ID,
      status: "active" as const,
      dedupeKey: "release-v2",
      spec: { description: "发布编排" },
      inputSchema: { type: "object", required: ["tag"] },
    };
    const nodeRows = [
      {
        id: N2,
        graphId: GRAPH_ID,
        nodeKey: "deploy",
        nodeType: "script",
        joinPolicy: null,
        config: {},
        slaMs: null,
        maxAttempts: 1,
      },
      {
        id: N1,
        graphId: GRAPH_ID,
        nodeKey: "audit",
        nodeType: "employee_node",
        joinPolicy: null,
        config: {},
        slaMs: 30_000,
        maxAttempts: 2,
      },
    ];
    const edgeRows = [
      {
        id: "edge-1",
        graphId: GRAPH_ID,
        fromNodeId: N1,
        toNodeId: N2,
        branchKey: "pass",
        condition: { verdict: "allow" },
        inputMapping: { summary: "result.summary" },
      },
    ];

    const dataSource = {
      getRepository: jest.fn((entity: { name: string }) => {
        if (entity.name === "OrchestrationGraph") {
          return { findOne: jest.fn(async () => graphRow) };
        }
        if (entity.name === "OrchestrationNode") {
          return { find: jest.fn(async () => nodeRows) };
        }
        if (entity.name === "OrchestrationEdge") {
          return { find: jest.fn(async () => edgeRows) };
        }
        throw new Error(`unexpected ${entity.name}`);
      }),
    };

    const service = new OrchestrationGraphToolsService(dataSource as never);
    const exported = await service.exportGraph(GRAPH_ID);

    expect(exported.schemaVersion).toBe(GRAPH_EXPORT_SCHEMA_VERSION);
    expect(exported.graph.inputSchema).toEqual({
      type: "object",
      required: ["tag"],
    });
    expect(exported.nodes.map((n) => n.nodeKey)).toEqual(["audit", "deploy"]);
    expect(exported.edges).toEqual([
      {
        fromNodeKey: "audit",
        toNodeKey: "deploy",
        branchKey: "pass",
        condition: { verdict: "allow" },
        inputMapping: { summary: "result.summary" },
      },
    ]);

    const roundTrip = service.validateGraph({
      name: exported.graph.name,
      version: exported.graph.version,
      spec: exported.graph.spec,
      inputSchema: exported.graph.inputSchema,
      nodes: exported.nodes,
      edges: exported.edges,
    });
    expect(roundTrip.valid).toBe(true);
    expect(roundTrip.summary.topologicalOrder).toEqual(["audit", "deploy"]);
  });

  it("exportGraph 图不存在抛出 404 ORCH_GRAPH_NOT_FOUND", async () => {
    const dataSource = {
      getRepository: jest.fn(() => ({ findOne: jest.fn(async () => null) })),
    };
    const service = new OrchestrationGraphToolsService(dataSource as never);
    await expect(service.exportGraph(GRAPH_ID)).rejects.toMatchObject({
      errorCode: "ORCH_GRAPH_NOT_FOUND",
    });
  });

  it("控制器鉴权元数据符合仓内铁律（@Roles 与 @WriteGuard 不共存）", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, OrchestrationGraphToolsController),
    ).toBe("orchestration-graphs");
    expect(
      Reflect.getMetadata(GUARDS_METADATA, OrchestrationGraphToolsController),
    ).toEqual(expect.arrayContaining([JwtAuthGuard]));

    const validateHandler =
      OrchestrationGraphToolsController.prototype.validate;
    expect(Reflect.getMetadata(METHOD_METADATA, validateHandler)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(PATH_METADATA, validateHandler)).toBe(
      "validate",
    );
    expect(Reflect.getOwnMetadata(ROLES_KEY, validateHandler)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(
      Reflect.getOwnMetadata(WRITE_GUARD_KEY, validateHandler),
    ).toBeUndefined();

    const exportHandler =
      OrchestrationGraphToolsController.prototype.exportGraph;
    expect(Reflect.getMetadata(METHOD_METADATA, exportHandler)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(PATH_METADATA, exportHandler)).toBe(
      ":id/export",
    );
    expect(Reflect.getOwnMetadata(ROLES_KEY, exportHandler)).toBeUndefined();
  });
});
