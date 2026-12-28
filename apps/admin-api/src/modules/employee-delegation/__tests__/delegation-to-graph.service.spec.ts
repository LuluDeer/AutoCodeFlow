import { DataSource, FindOperator } from "typeorm";

import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../audit/audit.service";
import { OrchestrationEdge } from "../../orchestration/entities/orchestration-edge.entity";
import { OrchestrationGraph } from "../../orchestration/entities/orchestration-graph.entity";
import { OrchestrationNode } from "../../orchestration/entities/orchestration-node.entity";
import { UserRole } from "../../users/entities/user.entity";
import { DelegationToGraphService } from "../delegation-to-graph.service";
import { EmployeeDelegation } from "../entities/employee-delegation.entity";

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@test.local",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@test.local",
  role: UserRole.USER,
  isActive: true,
};
const OUTSIDER: AuthUser = {
  id: 99,
  username: "outsider",
  email: "out@test.local",
  role: UserRole.USER,
  isActive: true,
};

const EMP_A = { id: "11111111-1111-4111-8111-111111111111", name: "产品经理A" };
const EMP_B = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "研发工程师B",
};
const EMP_C = { id: "33333333-3333-4333-8333-333333333333", name: "测试专家C" };
const EMP_D = { id: "44444444-4444-4444-8444-444444444444", name: "安全审计D" };

function matchField(whereVal: unknown, rowVal: unknown): boolean {
  if (whereVal instanceof FindOperator) {
    if (whereVal.type === "in") {
      return (whereVal.value as unknown[]).includes(rowVal);
    }
    if (whereVal.type === "isNull") {
      return rowVal === null || rowVal === undefined;
    }
    if (whereVal.type === "equal") {
      return rowVal === whereVal.value;
    }
    return false;
  }
  return rowVal === whereVal;
}

function matchWhere(where: any, row: any): boolean {
  if (Array.isArray(where)) {
    return where.some((branch) => matchWhere(branch, row));
  }
  if (!where || typeof where !== "object") return true;
  return Object.entries(where).every(([k, v]) =>
    v === undefined ? true : matchField(v, row[k]),
  );
}

function makeDelegation(
  overrides: Partial<EmployeeDelegation> & {
    id: string;
    fromEmployeeId: string;
    toEmployeeId: string;
  },
): EmployeeDelegation {
  const now = new Date("2026-12-26T10:00:00.000Z");
  return Object.assign(new EmployeeDelegation(), {
    fromUserId: ALICE.id,
    rootId: overrides.id,
    depth: 1,
    parentDelegationId: null,
    title: "委派任务",
    handoffNote: "请按要求完成并交接",
    expectedOutcome: null,
    status: "completed",
    workItemId: null,
    decidedByUserId: null,
    decidedAt: null,
    rejectReason: null,
    returnReason: null,
    dueAt: null,
    dispatchStatus: "pending_dispatch",
    orchestrationRunId: null,
    nodeRunId: null,
    dispatchedAt: null,
    dispatchLastError: null,
    deliverableIds: [],
    structuredContext: {},
    sourceSessionId: null,
    savedGraphId: null,
    createdAt: now,
    updatedAt: now,
    version: 1,
    ...overrides,
  });
}

function createHarness(initialDelegations: EmployeeDelegation[]) {
  const delegations = [...initialDelegations];
  const employees = [EMP_A, EMP_B, EMP_C, EMP_D];
  const grants = [
    {
      employeeId: EMP_A.id,
      userId: ALICE.id,
      principalKind: "user",
      status: "active",
      expiryAt: null as Date | null,
    },
  ];
  const graphs: any[] = [];
  const nodes: any[] = [];
  const edges: any[] = [];

  const delegationRepo: any = {
    findOne: async ({ where }: any) =>
      delegations.find((d) => matchWhere(where, d)) ?? null,
    find: async ({ where }: any) =>
      delegations.filter((d) => matchWhere(where, d)),
    update: async (criteria: any, partial: any) => {
      let affected = 0;
      for (const row of delegations) {
        if (matchWhere(criteria, row)) {
          const { version, ...rest } = partial;
          Object.assign(row, rest);
          if (typeof version === "function") row.version += 1;
          row.updatedAt = new Date();
          affected += 1;
        }
      }
      return { affected };
    },
  };

  const employeeRepo: any = {
    find: async ({ where }: any) =>
      employees.filter((e) => matchWhere(where, e)),
  };

  const grantRepo: any = {
    find: async ({ where }: any) => grants.filter((g) => matchWhere(where, g)),
  };

  const graphRepo: any = {
    findOne: async ({ where }: any) =>
      graphs.find((g) => matchWhere(where, g)) ?? null,
  };
  const nodeRepo: any = {
    find: async ({ where }: any) => nodes.filter((n) => matchWhere(where, n)),
  };
  const edgeRepo: any = {
    find: async ({ where }: any) => edges.filter((e) => matchWhere(where, e)),
  };

  const manager: any = {
    getRepository: (entity: unknown) => {
      if (entity === OrchestrationGraph) return graphRepo;
      if (entity === OrchestrationNode) return nodeRepo;
      if (entity === OrchestrationEdge) return edgeRepo;
      if (entity === EmployeeDelegation) return delegationRepo;
      throw new Error(`unexpected entity: ${String(entity)}`);
    },
    insert: async (entity: unknown, payload: any) => {
      const items = Array.isArray(payload) ? payload : [payload];
      if (entity === OrchestrationGraph) graphs.push(...items);
      else if (entity === OrchestrationNode) nodes.push(...items);
      else if (entity === OrchestrationEdge) edges.push(...items);
      else throw new Error(`unexpected insert entity: ${String(entity)}`);
      return { identifiers: items.map((i) => ({ id: i.id })) };
    },
    update: async (entity: unknown, criteria: any, partial: any) => {
      if (entity === EmployeeDelegation) {
        return delegationRepo.update(criteria, partial);
      }
      throw new Error(`unexpected update entity: ${String(entity)}`);
    },
  };

  const dataSource = {
    transaction: async <T>(fn: (m: any) => Promise<T>) => fn(manager),
  } as unknown as DataSource;

  const audit = {
    log: jest.fn(async () => undefined),
  } as unknown as AuditService;

  const service = new DelegationToGraphService(
    delegationRepo,
    employeeRepo,
    grantRepo,
    dataSource,
    audit,
  );

  return { service, delegations, graphs, nodes, edges, audit };
}

describe("DelegationToGraphService (W46-6)", () => {
  const ROOT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const CHILD_1_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const CHILD_2_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

  it("previews an A -> B -> C chain as 3 employee nodes and 2 handoff edges", async () => {
    const d1 = makeDelegation({
      id: ROOT_ID,
      rootId: ROOT_ID,
      depth: 1,
      fromEmployeeId: EMP_A.id,
      toEmployeeId: EMP_B.id,
      title: "需求拆解与接口实现",
      handoffNote: "请完成订单导出接口并输出接口文档",
      expectedOutcome: "可运行 PR 与 OpenAPI 片段",
      deliverableIds: ["deliv-1"],
      structuredContext: { module: "orders", priority: "P1" },
    });
    const d2 = makeDelegation({
      id: CHILD_1_ID,
      rootId: ROOT_ID,
      parentDelegationId: ROOT_ID,
      depth: 2,
      fromEmployeeId: EMP_B.id,
      toEmployeeId: EMP_C.id,
      title: "集成回归测试",
      handoffNote: "基于导出接口补齐边界用例与压测报告",
      expectedOutcome: "回归通过报告",
      deliverableIds: ["deliv-2"],
      structuredContext: { env: "staging" },
      createdAt: new Date("2026-12-26T10:05:00.000Z"),
    });

    const { service } = createHarness([d1, d2]);
    const preview = await service.previewChainAsGraph(ROOT_ID, ALICE);

    expect(preview.rootDelegationId).toBe(ROOT_ID);
    expect(preview.ownerEmployeeId).toBe(EMP_A.id);
    expect(preview.savedGraphId).toBeNull();
    expect(preview.nodeCount).toBe(3);
    expect(preview.edgeCount).toBe(2);
    expect(preview.nodes.map((n) => n.employeeId)).toEqual([
      EMP_A.id,
      EMP_B.id,
      EMP_C.id,
    ]);
    expect(preview.nodes.every((n) => n.nodeType === "employee_node")).toBe(
      true,
    );
    expect(preview.nodes.every((n) => n.kind === "employee")).toBe(true);
    expect(preview.nodes[1].promptTemplate).toContain("请完成订单导出接口");
    expect(preview.nodes[2].promptTemplate).toContain("{{upstream.output}}");
    expect(preview.edges[0].fromNodeKey).toBe(preview.nodes[0].nodeKey);
    expect(preview.edges[0].toNodeKey).toBe(preview.nodes[1].nodeKey);
    expect(preview.edges[0].deliverableIds).toEqual(["deliv-1"]);
    expect(preview.edges[1].fromNodeKey).toBe(preview.nodes[1].nodeKey);
    expect(preview.edges[1].toNodeKey).toBe(preview.nodes[2].nodeKey);
    expect(preview.edges[1].handoffSummary).toContain("集成回归测试");
  });

  it("keeps return-trip chains (A -> B -> A) strictly acyclic and handles fan-out", async () => {
    const d1 = makeDelegation({
      id: ROOT_ID,
      rootId: ROOT_ID,
      depth: 1,
      fromEmployeeId: EMP_A.id,
      toEmployeeId: EMP_B.id,
      title: "初版实现",
    });
    const d2 = makeDelegation({
      id: CHILD_1_ID,
      rootId: ROOT_ID,
      parentDelegationId: ROOT_ID,
      depth: 2,
      fromEmployeeId: EMP_B.id,
      toEmployeeId: EMP_A.id,
      title: "回传验收",
    });
    const d3 = makeDelegation({
      id: CHILD_2_ID,
      rootId: ROOT_ID,
      parentDelegationId: ROOT_ID,
      depth: 2,
      fromEmployeeId: EMP_B.id,
      toEmployeeId: EMP_D.id,
      title: "安全复核",
    });

    const { service } = createHarness([d1, d2, d3]);
    const preview = await service.previewChainAsGraph(ROOT_ID, ADMIN);

    expect(preview.nodeCount).toBe(4);
    expect(preview.edgeCount).toBe(3);
    const uniqueNodeKeys = new Set(preview.nodes.map((n) => n.nodeKey));
    expect(uniqueNodeKeys.size).toBe(4);
    // 所有边均严格从低序号指向高序号，保证无环 DAG
    const orderByKey = new Map(
      preview.nodes.map((n) => [n.nodeKey, n.stepOrder]),
    );
    for (const edge of preview.edges) {
      expect(orderByKey.get(edge.fromNodeKey)!).toBeLessThan(
        orderByKey.get(edge.toNodeKey)!,
      );
    }
  });

  it("returns 404 when chain is missing and 403 for unauthorized viewer", async () => {
    const d1 = makeDelegation({
      id: ROOT_ID,
      fromEmployeeId: EMP_A.id,
      toEmployeeId: EMP_B.id,
    });
    const { service } = createHarness([d1]);

    await expect(
      service.previewChainAsGraph(
        "99999999-9999-4999-8999-999999999999",
        ALICE,
      ),
    ).rejects.toMatchObject({ errorCode: ErrorCode.DELEGATION_NOT_FOUND });

    await expect(
      service.previewChainAsGraph(ROOT_ID, OUTSIDER),
    ).rejects.toMatchObject({ errorCode: ErrorCode.DELEGATION_FORBIDDEN });
  });

  it("saves chain into orchestration tables atomically, writes back saved_graph_id, and stays idempotent", async () => {
    const d1 = makeDelegation({
      id: ROOT_ID,
      rootId: ROOT_ID,
      depth: 1,
      fromEmployeeId: EMP_A.id,
      toEmployeeId: EMP_B.id,
      title: "需求交付链",
      handoffNote: "实现核心服务",
    });
    const d2 = makeDelegation({
      id: CHILD_1_ID,
      rootId: ROOT_ID,
      parentDelegationId: ROOT_ID,
      depth: 2,
      fromEmployeeId: EMP_B.id,
      toEmployeeId: EMP_C.id,
      title: "验收发布",
      handoffNote: "执行上线前检查",
    });

    const { service, delegations, graphs, nodes, edges } = createHarness([
      d1,
      d2,
    ]);

    const first = await service.saveChainAsGraph(
      ROOT_ID,
      { name: "标准发版流水线", description: "来自实战跑通的委派链" },
      ALICE,
    );
    expect(first.alreadySaved).toBe(false);
    expect(first.name).toBe("标准发版流水线");
    expect(first.nodeCount).toBe(3);
    expect(first.edgeCount).toBe(2);
    expect(graphs).toHaveLength(1);
    expect(nodes).toHaveLength(3);
    expect(edges).toHaveLength(2);
    expect(delegations[0].savedGraphId).toBe(first.graphId);
    expect(delegations[0].version).toBe(2);

    // 重复调用幂等返回既有图，不新增记录
    const second = await service.saveChainAsGraph(
      ROOT_ID,
      { name: "不应覆盖原名" },
      ALICE,
    );
    expect(second.alreadySaved).toBe(true);
    expect(second.graphId).toBe(first.graphId);
    expect(second.name).toBe("标准发版流水线");
    expect(graphs).toHaveLength(1);
    expect(nodes).toHaveLength(3);
    expect(edges).toHaveLength(2);
  });

  it("attaches deliverables and structured context with validation and version CAS", async () => {
    const d1 = makeDelegation({
      id: ROOT_ID,
      fromEmployeeId: EMP_A.id,
      toEmployeeId: EMP_B.id,
      status: "accepted",
    });
    const rejected = makeDelegation({
      id: CHILD_1_ID,
      fromEmployeeId: EMP_A.id,
      toEmployeeId: EMP_B.id,
      status: "rejected",
    });

    const { service, delegations } = createHarness([d1, rejected]);
    const sessionUuid = "55555555-5555-4555-8555-555555555555";

    const updated = await service.attachHandoffDeliverables(
      ROOT_ID,
      {
        deliverableIds: [" deliv-1 ", "deliv-2", "deliv-1", ""],
        structuredContext: { ticket: "ACF-46", checklist: ["unit", "e2e"] },
        sourceSessionId: sessionUuid,
      },
      ALICE,
    );

    expect(updated.delegationId).toBe(ROOT_ID);
    expect(updated.deliverableIds).toEqual(["deliv-1", "deliv-2"]);
    expect(updated.structuredContext).toEqual({
      ticket: "ACF-46",
      checklist: ["unit", "e2e"],
    });
    expect(updated.sourceSessionId).toBe(sessionUuid);
    expect(delegations[0].version).toBe(2);

    await expect(
      service.attachHandoffDeliverables(
        ROOT_ID,
        { deliverableIds: ["x"] },
        OUTSIDER,
      ),
    ).rejects.toMatchObject({ errorCode: ErrorCode.DELEGATION_FORBIDDEN });

    await expect(
      service.attachHandoffDeliverables(
        CHILD_1_ID,
        { deliverableIds: ["x"] },
        ALICE,
      ),
    ).rejects.toMatchObject({ errorCode: ErrorCode.DELEGATION_INVALID_STATE });

    await expect(
      service.attachHandoffDeliverables(ROOT_ID, {}, ALICE),
    ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });
  });
});
