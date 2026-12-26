import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { AppError } from "../../../common/errors/app-error";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import { OrchestrationGraphController } from "../orchestration-graph.controller";
import { OrchestrationRunController } from "../orchestration-run.controller";

/**
 * P4-A HTTP 面（验收第 2 级：内存替身）。
 * 钉死两个 controller 的路由表、JwtAuthGuard、写面 ADMIN 角色与方法级透传。
 */

const G = "11111111-1111-1111-1111-111111111111";
const GRAPH = { id: G, nodes: [], edges: [] };
const NODE = { id: "node-1", nodeKey: "e1" };
const EDGE = { id: "edge-1", fromNodeId: "node-1" };
const RUN = { id: "run-1", nodeRuns: [] };
const NODE_RUN = { id: "node-run-1", runId: "run-1", nodeId: "node-1" };
const SPANS: unknown[] = [];
const GRAPH_PAGE = { data: [GRAPH], total: 1, page: 1, pageSize: 20 };
const RUN_PAGE = { data: [RUN], total: 1, page: 1, pageSize: 20 };

function makeService() {
  return {
    createGraph: jest.fn(async () => GRAPH),
    addNode: jest.fn(async () => NODE),
    addEdge: jest.fn(async () => EDGE),
    getGraph: jest.fn(async () => GRAPH),
    listGraphs: jest.fn(async () => GRAPH_PAGE),
    startRun: jest.fn(async () => RUN),
    listRuns: jest.fn(async () => RUN_PAGE),
    getRun: jest.fn(async () => RUN),
    getTrace: jest.fn(async () => SPANS),
    createNodeRun: jest.fn(async () => NODE_RUN),
  };
}

function cleanPath(handler: object): string {
  return String(Reflect.getMetadata(PATH_METADATA, handler) ?? "").replace(
    /^\/+/,
    "",
  );
}

type RouteCase<C> = [
  keyof C,
  RequestMethod,
  string,
  boolean, // 是否要求 ADMIN
];

function assertRoutes<C>(
  controller: new (...args: never[]) => C,
  prefix: string,
  cases: Array<RouteCase<C>>,
): void {
  expect(Reflect.getMetadata(PATH_METADATA, controller)).toBe(prefix);
  expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toEqual(
    expect.arrayContaining([JwtAuthGuard]),
  );
  for (const [name, method, path, adminOnly] of cases) {
    const handler = controller.prototype[name] as object;
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
    expect(cleanPath(handler)).toBe(path);
    expect(Reflect.getOwnMetadata(ROLES_KEY, handler)).toEqual(
      adminOnly ? [UserRole.ADMIN] : undefined,
    );
  }
}

describe("OrchestrationGraphController（P4-A §8 HTTP 面）", () => {
  it("类级 JwtAuthGuard + 两条前缀；写路由 ADMIN、读路由仅 JWT", () => {
    assertRoutes<OrchestrationGraphController>(
      OrchestrationGraphController,
      "orchestration-graphs",
      [
        ["create", RequestMethod.POST, "", true],
        ["addNode", RequestMethod.POST, ":id/nodes", true],
        ["addEdge", RequestMethod.POST, ":id/edges", true],
        ["startRun", RequestMethod.POST, ":id/runs", true],
        ["listGraphs", RequestMethod.GET, "", false],
        ["getGraph", RequestMethod.GET, ":id", false],
      ],
    );
  });

  it("create / addNode / addEdge / startRun / getGraph 透传到 service", async () => {
    const service = makeService();
    const controller = new OrchestrationGraphController(service as never);
    const createDto = {
      name: "g",
      version: 1,
      ownerEmployeeId: G,
      dedupeKey: "k",
    };
    const nodeDto = { nodeKey: "e1", nodeType: "employee_node" as const };
    const edgeDto = { fromNodeId: "a", toNodeId: "b" };
    const runDto = {
      graphVersion: 1,
      rootWorkItemId: G,
      idempotencyKey: "idem-1",
    };
    await expect(controller.create(createDto)).resolves.toBe(GRAPH);
    expect(service.createGraph).toHaveBeenCalledWith(createDto);
    await expect(controller.addNode(G, nodeDto)).resolves.toBe(NODE);
    expect(service.addNode).toHaveBeenCalledWith(G, nodeDto);
    await expect(controller.addEdge(G, edgeDto)).resolves.toBe(EDGE);
    expect(service.addEdge).toHaveBeenCalledWith(G, edgeDto);
    await expect(controller.startRun(G, runDto)).resolves.toBe(RUN);
    expect(service.startRun).toHaveBeenCalledWith(G, runDto);
    await expect(controller.getGraph(G)).resolves.toBe(GRAPH);
    expect(service.getGraph).toHaveBeenCalledWith(G);
  });

  it("listGraphs 透传分页查询并返回裸四键信封", async () => {
    const service = makeService();
    const controller = new OrchestrationGraphController(service as never);
    const query = { page: 2, pageSize: 5 };
    await expect(controller.listGraphs(query)).resolves.toBe(GRAPH_PAGE);
    expect(service.listGraphs).toHaveBeenCalledWith(query);
  });
});

describe("OrchestrationRunController（P4-A §8 读面 + 兼容别名）", () => {
  it("类级 JwtAuthGuard；POST 别名 ADMIN，两条 GET 只 JWT", () => {
    assertRoutes<OrchestrationRunController>(
      OrchestrationRunController,
      "orchestration-runs",
      [
        ["startRunAlias", RequestMethod.POST, "", true],
        ["createNodeRun", RequestMethod.POST, ":id/node-runs", true],
        ["listRuns", RequestMethod.GET, "", false],
        ["getRun", RequestMethod.GET, ":id", false],
        ["getTrace", RequestMethod.GET, ":id/trace", false],
      ],
    );
  });

  it("getRun / getTrace 透传 id；trace 为空数组原样返回", async () => {
    const service = makeService();
    const controller = new OrchestrationRunController(service as never);
    // P1-4：run 详情追加只读 waitingOn/waitingNodes（无 nodeRuns ⇒ null/[]），
    // 既有字段逐字不变。
    await expect(controller.getRun("run-1")).resolves.toEqual({
      ...RUN,
      waitingOn: null,
      waitingNodes: [],
    });
    expect(service.getRun).toHaveBeenCalledWith("run-1");
    await expect(controller.getTrace("run-1")).resolves.toBe(SPANS);
    expect(service.getTrace).toHaveBeenCalledWith("run-1");
  });

  it("createNodeRun 透传 runId + body 到 service（ADMIN 写面）", async () => {
    const service = makeService();
    const controller = new OrchestrationRunController(service as never);
    const dto = { nodeKey: "e2", attempt: 2, idempotencyKey: "idem-node-1" };
    await expect(controller.createNodeRun("run-1", dto)).resolves.toBe(
      NODE_RUN,
    );
    expect(service.createNodeRun).toHaveBeenCalledWith("run-1", dto);
  });

  it("listRuns 透传 graphId + 分页查询", async () => {
    const service = makeService();
    const controller = new OrchestrationRunController(service as never);
    const query = { graphId: G, page: 1, pageSize: 10 };
    await expect(controller.listRuns(query)).resolves.toBe(RUN_PAGE);
    expect(service.listRuns).toHaveBeenCalledWith(query);
  });

  it("POST 别名：body.graphId 有效则透传给同一个 service.startRun", async () => {
    const service = makeService();
    const controller = new OrchestrationRunController(service as never);
    const dto = {
      graphId: G,
      graphVersion: 1,
      rootWorkItemId: G,
      idempotencyKey: "idem-1",
    };
    await expect(controller.startRunAlias(dto)).resolves.toBe(RUN);
    expect(service.startRun).toHaveBeenCalledWith(G, dto);
  });

  it("POST 别名：graphId 缺失或非法形态 → 400 VALIDATION_FAILED", () => {
    const controller = new OrchestrationRunController(makeService() as never);
    const base = {
      graphVersion: 1,
      rootWorkItemId: G,
      idempotencyKey: "idem-1",
    };
    for (const graphId of [undefined, "not-a-uuid", ""]) {
      try {
        controller.startRunAlias({ ...base, graphId });
        throw new Error("expected AppError, but call resolved");
      } catch (err: unknown) {
        // AppError 按状态码把原型挂到 NestJS 内置异常类（app-error.ts），
        // 故 instanceof AppError 恒 false；按 errorCode 字段判别。
        expect(typeof (err as AppError).errorCode).toBe("string");
        expect((err as AppError).errorCode).toBe("VALIDATION_FAILED");
        expect((err as AppError).getStatus()).toBe(400);
      }
    }
  });
});
