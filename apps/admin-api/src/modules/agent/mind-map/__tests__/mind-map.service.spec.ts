/**
 * Wave 20（w20-mind-map）· AgentMindMapService 单测（内存替身，不连 PG/Redis）。
 *
 * 钉住：getGraph 读面形状；applyOps 的读→纯函数→事务落库全链路；
 * 会话归属越权（非本人与不存在同形 404）；非法 ops 零落库；状态流转；reset。
 */
import "reflect-metadata";
import type { Repository } from "typeorm";
import { AppError } from "../../../../common/errors/app-error";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { AgentMindMapEdge } from "../entities/agent-mind-map-edge.entity";
import { AgentMindMapNode } from "../entities/agent-mind-map-node.entity";
import { AgentMindMapService } from "../mind-map.service";
import { MIND_MAP_GOAL_NODE_KEY } from "../mind-map.util";

const SID = "11111111-1111-4111-8111-111111111111";

const alice: AuthUser = {
  id: 1,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};
const bob: AuthUser = {
  ...alice,
  id: 2,
  username: "bob",
  email: "bob@example.com",
};
const admin: AuthUser = {
  ...alice,
  id: 3,
  username: "root",
  role: UserRole.ADMIN,
};

function matches(
  row: Record<string, unknown>,
  where: Record<string, unknown> = {},
): boolean {
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

function createHarness(createdBy: string | null = "user:alice") {
  const nodeRows: AgentMindMapNode[] = [];
  const edgeRows: AgentMindMapEdge[] = [];
  let seq = 0;
  let transactions = 0;

  const manager = {
    transaction: async <T>(run: (em: unknown) => Promise<T>): Promise<T> => {
      transactions += 1;
      return run(em);
    },
  };

  const nodeRepo: Record<string, unknown> = {
    manager,
    find: async (options: { where?: Record<string, unknown> } = {}) =>
      nodeRows
        .filter((row) => matches(row as never, options.where))
        .map((row) => ({ ...row })),
    upsert: async (rows: Array<Partial<AgentMindMapNode>>) => {
      for (const row of rows) {
        const index = nodeRows.findIndex(
          (existing) =>
            existing.sessionId === row.sessionId &&
            existing.nodeKey === row.nodeKey,
        );
        if (index >= 0) {
          nodeRows[index] = { ...nodeRows[index], ...row } as AgentMindMapNode;
        } else {
          nodeRows.push({
            id: `node-${++seq}`,
            createdAt: new Date("2026-12-25T00:00:00Z"),
            updatedAt: new Date("2026-12-25T00:00:00Z"),
            ...row,
          } as AgentMindMapNode);
        }
      }
    },
    delete: async (criteria: Record<string, unknown>) => {
      const before = nodeRows.length;
      for (let i = nodeRows.length - 1; i >= 0; i -= 1) {
        if (matches(nodeRows[i] as never, criteria)) nodeRows.splice(i, 1);
      }
      return { affected: before - nodeRows.length };
    },
  };

  const edgeRepo: Record<string, unknown> = {
    manager,
    find: async (options: { where?: Record<string, unknown> } = {}) =>
      edgeRows
        .filter((row) => matches(row as never, options.where))
        .map((row) => ({ ...row })),
    insert: async (row: Partial<AgentMindMapEdge>) => {
      edgeRows.push({
        id: `edge-${++seq}`,
        createdAt: new Date("2026-12-25T00:00:00Z"),
        ...row,
      } as AgentMindMapEdge);
    },
    delete: async (criteria: Record<string, unknown>) => {
      const before = edgeRows.length;
      for (let i = edgeRows.length - 1; i >= 0; i -= 1) {
        if (matches(edgeRows[i] as never, criteria)) edgeRows.splice(i, 1);
      }
      return { affected: before - edgeRows.length };
    },
  };

  const em = {
    getRepository: (entity: unknown) =>
      entity === AgentMindMapNode ? nodeRepo : edgeRepo,
  };

  const requireById = jest.fn(async (id: string) => {
    if (id !== SID) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId: id });
    }
    return { id: SID, createdBy };
  });

  const service = new AgentMindMapService(
    nodeRepo as unknown as Repository<AgentMindMapNode>,
    edgeRepo as unknown as Repository<AgentMindMapEdge>,
    { requireById } as unknown as AgentSessionService,
  );

  return {
    service,
    nodeRows,
    edgeRows,
    requireById,
    transactions: () => transactions,
  };
}

describe("AgentMindMapService · getGraph", () => {
  it("空会话返回 { goal: null, nodes: [], edges: [] }，并做会话归属校验", async () => {
    const { service, requireById } = createHarness();
    await expect(service.getGraph(SID, alice)).resolves.toEqual({
      goal: null,
      nodes: [],
      edges: [],
    });
    expect(requireById).toHaveBeenCalledWith(SID);
  });

  it("越权：USER 访问他人会话与不存在的会话同形 404（AGENT_SESSION_NOT_FOUND）", async () => {
    const { service } = createHarness("user:alice");
    await expect(service.getGraph(SID, bob)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    await expect(
      service.getGraph("missing-session", alice),
    ).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
  });

  it("ADMIN 可访问任意会话（全量）", async () => {
    const { service } = createHarness("user:alice");
    await expect(service.getGraph(SID, admin)).resolves.toEqual({
      goal: null,
      nodes: [],
      edges: [],
    });
  });

  it("createdBy 为空的历史会话：USER 不可达（fail-closed）", async () => {
    const { service } = createHarness(null);
    await expect(service.getGraph(SID, alice)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
  });
});

describe("AgentMindMapService · applyOps", () => {
  it("全链路：set_goal + add_node + link + update_status，返回最新图并落库", async () => {
    const { service, nodeRows, edgeRows } = createHarness();
    const graph = await service.applyOps(
      SID,
      [
        { op: "set_goal", text: "查清登录失败根因" },
        { op: "add_node", nodeKey: "n1", title: "假设一", body: "可能是缓存" },
        { op: "add_node", nodeKey: "n2", title: "验证", parentKey: "n1" },
        { op: "link", fromKey: "n1", toKey: "n2", rel: "supports" },
        { op: "update_status", nodeKey: "n1", status: "verified" },
      ],
      alice,
    );
    expect(graph.goal).toBe("查清登录失败根因");
    expect(graph.nodes.map((node) => node.nodeKey)).toEqual(["n1", "n2"]);
    expect(graph.nodes[0].status).toBe("verified");
    expect(graph.edges).toEqual([
      { fromKey: "n1", toKey: "n2", rel: "supports" },
    ]);
    // goal 走保留节点 __goal__ 的 body 落库，不出现在 nodes 列表
    const goalRow = nodeRows.find(
      (row) => row.nodeKey === MIND_MAP_GOAL_NODE_KEY,
    );
    expect(goalRow?.body).toBe("查清登录失败根因");
    expect(goalRow?.kind).toBe("goal");
    expect(nodeRows.some((row) => row.nodeKey === "n1")).toBe(true);
    expect(edgeRows).toHaveLength(1);
  });

  it("再次 applyOps 读到了上一轮状态（update_status 流转 open → solved）", async () => {
    const { service } = createHarness();
    await service.applyOps(
      SID,
      [{ op: "add_node", nodeKey: "n1", title: "假设" }],
      alice,
    );
    const graph = await service.applyOps(
      SID,
      [{ op: "update_status", nodeKey: "n1", status: "solved" }],
      alice,
    );
    expect(graph.nodes[0].status).toBe("solved");
  });

  it("非法 ops（link 指向不存在的节点）抛 MIND_MAP_INVALID_OPS，且事务内抛错、零落库", async () => {
    const { service, nodeRows, edgeRows, transactions } = createHarness();
    await expect(
      service.applyOps(
        SID,
        [
          { op: "add_node", nodeKey: "n1", title: "x" },
          { op: "link", fromKey: "n1", toKey: "ghost" },
        ],
        alice,
      ),
    ).rejects.toMatchObject({ errorCode: "MIND_MAP_INVALID_OPS" });
    expect(nodeRows).toHaveLength(0);
    expect(edgeRows).toHaveLength(0);
    expect(transactions()).toBe(1);
  });

  it("形状非法的 ops 在进事务前就被 validateOps 拒绝（事务计数不变）", async () => {
    const { service, nodeRows, transactions } = createHarness();
    await expect(
      service.applyOps(SID, [{ op: "bogus" }], alice),
    ).rejects.toMatchObject({ errorCode: "MIND_MAP_INVALID_OPS" });
    expect(nodeRows).toHaveLength(0);
    expect(transactions()).toBe(0);
  });

  it("重复 nodeKey 拒绝；原图不变", async () => {
    const { service } = createHarness();
    await service.applyOps(
      SID,
      [{ op: "add_node", nodeKey: "n1", title: "一" }],
      alice,
    );
    await expect(
      service.applyOps(
        SID,
        [{ op: "add_node", nodeKey: "n1", title: "二" }],
        alice,
      ),
    ).rejects.toMatchObject({ errorCode: "MIND_MAP_INVALID_OPS" });
    const graph = await service.getGraph(SID, alice);
    expect(graph.nodes).toHaveLength(1);
    expect(graph.nodes[0].title).toBe("一");
  });

  it("link 成环拒绝（MIND_MAP_CYCLE_DETECTED）且不落边", async () => {
    const { service } = createHarness();
    await service.applyOps(
      SID,
      [
        { op: "add_node", nodeKey: "a", title: "a" },
        { op: "add_node", nodeKey: "b", title: "b" },
        { op: "link", fromKey: "a", toKey: "b" },
      ],
      alice,
    );
    await expect(
      service.applyOps(SID, [{ op: "link", fromKey: "b", toKey: "a" }], alice),
    ).rejects.toMatchObject({ errorCode: "MIND_MAP_CYCLE_DETECTED" });
    const graph = await service.getGraph(SID, alice);
    expect(graph.edges).toHaveLength(1);
  });

  it("越权：USER 对他人会话 applyOps 被拒（AGENT_SESSION_NOT_FOUND），且不产生写入", async () => {
    const { service, nodeRows, requireById } = createHarness("user:alice");
    await expect(
      service.applyOps(SID, [{ op: "set_goal", text: "越权" }], bob),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    expect(nodeRows).toHaveLength(0);
    expect(requireById).toHaveBeenCalledWith(SID);
  });

  it("reset 清空该会话的节点、连线和目标", async () => {
    const { service, nodeRows, edgeRows } = createHarness();
    await service.applyOps(
      SID,
      [
        { op: "set_goal", text: "目标" },
        { op: "add_node", nodeKey: "n1", title: "x" },
        { op: "add_node", nodeKey: "n2", title: "y" },
        { op: "link", fromKey: "n1", toKey: "n2" },
      ],
      alice,
    );
    await expect(service.reset(SID, alice)).resolves.toEqual({
      goal: null,
      nodes: [],
      edges: [],
    });
    expect(nodeRows).toHaveLength(0);
    expect(edgeRows).toHaveLength(0);
    await expect(service.getGraph(SID, alice)).resolves.toEqual({
      goal: null,
      nodes: [],
      edges: [],
    });
  });
});
