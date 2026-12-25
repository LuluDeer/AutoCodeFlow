/**
 * Wave 20（w20-mind-map）· mind-map.util 纯函数单测（不连库）。
 *
 * 钉住：validateOps 的未知 op / 非法 status 拒绝；重复 nodeKey / 上限 / 成环
 * 在 applyMindMapOps 的拒绝；返回新状态（不可变）；状态流转。
 */
import {
  applyMindMapOps,
  detectCycle,
  MIND_MAP_LIMITS,
  validateOps,
  type MindMapState,
} from "../mind-map.util";

const emptyState = (): MindMapState => ({ goal: null, nodes: [], edges: [] });

function expectMindMapError(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeDefined();
  expect((caught as { errorCode?: string }).errorCode).toBe(code);
}

function stateWithNodes(count: number): MindMapState {
  return {
    goal: null,
    nodes: Array.from({ length: count }, (_, index) => ({
      nodeKey: `n${index}`,
      title: `节点${index}`,
      body: null,
      kind: null,
      status: "open" as const,
      parentKey: null,
    })),
    edges: [],
  };
}

describe("mind-map.util · validateOps", () => {
  it("接受四种 op 并补齐默认值（status=open、rel=relates、body/kind/parentKey=null）", () => {
    const ops = validateOps([
      { op: "set_goal", text: " 查清登录失败根因 " },
      { op: "add_node", nodeKey: "n1", title: " 假设一 " },
      { op: "link", fromKey: "n1", toKey: "n2" },
      { op: "update_status", nodeKey: "n1", status: "verified" },
    ]);
    expect(ops).toEqual([
      { op: "set_goal", text: "查清登录失败根因" },
      {
        op: "add_node",
        nodeKey: "n1",
        title: "假设一",
        body: null,
        kind: null,
        parentKey: null,
        status: "open",
      },
      { op: "link", fromKey: "n1", toKey: "n2", rel: "relates" },
      { op: "update_status", nodeKey: "n1", status: "verified" },
    ]);
  });

  it("未知 op 拒绝（MIND_MAP_INVALID_OPS）", () => {
    expectMindMapError(
      () => validateOps([{ op: "explode", nodeKey: "n1" }]),
      "MIND_MAP_INVALID_OPS",
    );
    expectMindMapError(() => validateOps([{}]), "MIND_MAP_INVALID_OPS");
  });

  it("非法 status 拒绝", () => {
    expectMindMapError(
      () =>
        validateOps([{ op: "update_status", nodeKey: "n1", status: "done" }]),
      "MIND_MAP_INVALID_OPS",
    );
    expectMindMapError(
      () =>
        validateOps([
          { op: "add_node", nodeKey: "n1", title: "x", status: "ok" },
        ]),
      "MIND_MAP_INVALID_OPS",
    );
  });

  it("ops 必须是 1..100 条的非空数组", () => {
    expectMindMapError(() => validateOps(null), "MIND_MAP_INVALID_OPS");
    expectMindMapError(() => validateOps([]), "MIND_MAP_INVALID_OPS");
    expectMindMapError(
      () =>
        validateOps(
          Array.from({ length: MIND_MAP_LIMITS.maxOps + 1 }, () => ({
            op: "set_goal",
            text: "x",
          })),
        ),
      "MIND_MAP_INVALID_OPS",
    );
  });

  it("title 200 / body 2000 上限，超限拒绝", () => {
    expectMindMapError(
      () =>
        validateOps([
          {
            op: "add_node",
            nodeKey: "n1",
            title: "x".repeat(MIND_MAP_LIMITS.maxTitleLength + 1),
          },
        ]),
      "MIND_MAP_INVALID_OPS",
    );
    expectMindMapError(
      () =>
        validateOps([
          {
            op: "add_node",
            nodeKey: "n1",
            title: "t",
            body: "x".repeat(MIND_MAP_LIMITS.maxBodyLength + 1),
          },
        ]),
      "MIND_MAP_INVALID_OPS",
    );
    // 边界值本身合法
    expect(() =>
      validateOps([
        {
          op: "add_node",
          nodeKey: "n1",
          title: "x".repeat(MIND_MAP_LIMITS.maxTitleLength),
          body: "x".repeat(MIND_MAP_LIMITS.maxBodyLength),
        },
      ]),
    ).not.toThrow();
  });

  it("nodeKey 超 64 位、含空格或使用保留键 __goal__ 拒绝", () => {
    expectMindMapError(
      () =>
        validateOps([{ op: "add_node", nodeKey: "k".repeat(65), title: "t" }]),
      "MIND_MAP_INVALID_OPS",
    );
    expectMindMapError(
      () => validateOps([{ op: "add_node", nodeKey: "有 空格", title: "t" }]),
      "MIND_MAP_INVALID_OPS",
    );
    expectMindMapError(
      () => validateOps([{ op: "add_node", nodeKey: "__goal__", title: "t" }]),
      "MIND_MAP_INVALID_OPS",
    );
  });

  it("link 自指拒绝", () => {
    expectMindMapError(
      () => validateOps([{ op: "link", fromKey: "n1", toKey: "n1" }]),
      "MIND_MAP_INVALID_OPS",
    );
  });
});

describe("mind-map.util · detectCycle", () => {
  it("无环图返回 null", () => {
    expect(detectCycle([])).toBeNull();
    expect(
      detectCycle([
        { fromKey: "a", toKey: "b", rel: "relates" },
        { fromKey: "b", toKey: "c", rel: "relates" },
        { fromKey: "a", toKey: "c", rel: "relates" },
      ]),
    ).toBeNull();
  });

  it("三节点环返回环路径（首尾相同）", () => {
    expect(
      detectCycle([
        { fromKey: "a", toKey: "b", rel: "relates" },
        { fromKey: "b", toKey: "c", rel: "relates" },
        { fromKey: "c", toKey: "a", rel: "relates" },
      ]),
    ).toEqual(["a", "b", "c", "a"]);
  });

  it("自环也判成环", () => {
    expect(detectCycle([{ fromKey: "a", toKey: "a", rel: "relates" }])).toEqual(
      ["a", "a"],
    );
  });
});

describe("mind-map.util · applyMindMapOps", () => {
  it("返回全新状态：不修改入参（不可变）", () => {
    const state: MindMapState = {
      goal: "旧目标",
      nodes: [
        {
          nodeKey: "n1",
          title: "节点一",
          body: null,
          kind: null,
          status: "open",
          parentKey: null,
        },
      ],
      edges: [],
    };
    const snapshot = JSON.stringify(state);
    const next = applyMindMapOps(state, [
      { op: "set_goal", text: "新目标" },
      { op: "add_node", nodeKey: "n2", title: "节点二", parentKey: "n1" },
      { op: "link", fromKey: "n1", toKey: "n2" },
      { op: "update_status", nodeKey: "n1", status: "verified" },
    ]);
    expect(JSON.stringify(state)).toBe(snapshot);
    expect(next).not.toBe(state);
    expect(next.nodes).not.toBe(state.nodes);
    expect(next.edges).not.toBe(state.edges);
    expect(next.nodes).toHaveLength(2);
  });

  it("set_goal + add_node + link + update_status 全链路（不改原 state）", () => {
    const state = emptyState();
    const before = JSON.stringify(state);
    const next = applyMindMapOps(state, [
      { op: "set_goal", text: "查清登录失败根因" },
      { op: "add_node", nodeKey: "n1", title: "假设一", body: "可能是缓存" },
      { op: "add_node", nodeKey: "n2", title: "验证", parentKey: "n1" },
      { op: "link", fromKey: "n1", toKey: "n2", rel: "supports" },
      { op: "update_status", nodeKey: "n1", status: "verified" },
    ]);
    expect(JSON.stringify(state)).toBe(before);
    expect(next).not.toBe(state);
    expect(next.goal).toBe("查清登录失败根因");
    expect(next.nodes.map((n) => n.nodeKey)).toEqual(["n1", "n2"]);
    expect(next.nodes[0].status).toBe("verified");
    expect(next.nodes[1].parentKey).toBe("n1");
    expect(next.edges).toEqual([
      { fromKey: "n1", toKey: "n2", rel: "supports" },
    ]);
  });

  it("重复 nodeKey 拒绝（含同批前面刚加的）", () => {
    const state = stateWithNodes(1);
    expectMindMapError(
      () =>
        applyMindMapOps(state, [
          { op: "add_node", nodeKey: "n0", title: "重复" },
        ]),
      "MIND_MAP_INVALID_OPS",
    );
    expectMindMapError(
      () =>
        applyMindMapOps(emptyState(), [
          { op: "add_node", nodeKey: "n1", title: "一" },
          { op: "add_node", nodeKey: "n1", title: "二" },
        ]),
      "MIND_MAP_INVALID_OPS",
    );
  });

  it("link / update_status 指向不存在的节点拒绝", () => {
    expectMindMapError(
      () =>
        applyMindMapOps(stateWithNodes(1), [
          { op: "link", fromKey: "n0", toKey: "missing" },
        ]),
      "MIND_MAP_INVALID_OPS",
    );
    expectMindMapError(
      () =>
        applyMindMapOps(stateWithNodes(1), [
          { op: "update_status", nodeKey: "missing", status: "verified" },
        ]),
      "MIND_MAP_INVALID_OPS",
    );
  });

  it("link 成环拒绝（MIND_MAP_CYCLE_DETECTED），且不返回半套状态", () => {
    const state: MindMapState = {
      goal: null,
      nodes: [
        {
          nodeKey: "a",
          title: "a",
          body: null,
          kind: null,
          status: "open",
          parentKey: null,
        },
        {
          nodeKey: "b",
          title: "b",
          body: null,
          kind: null,
          status: "open",
          parentKey: null,
        },
      ],
      edges: [{ fromKey: "a", toKey: "b", rel: "relates" }],
    };
    expectMindMapError(
      () => applyMindMapOps(state, [{ op: "link", fromKey: "b", toKey: "a" }]),
      "MIND_MAP_CYCLE_DETECTED",
    );
    expect(state.edges).toHaveLength(1);
  });

  it("重复连线（同 from/to/rel）幂等跳过，不增加边", () => {
    const state = stateWithNodes(2);
    const one = applyMindMapOps(state, [
      { op: "link", fromKey: "n0", toKey: "n1", rel: "relates" },
    ]);
    const again = applyMindMapOps(one, [
      { op: "link", fromKey: "n0", toKey: "n1", rel: "relates" },
    ]);
    expect(again.edges).toHaveLength(1);
  });

  it("节点上限 200：满 200 再 add 拒绝（MIND_MAP_LIMIT_EXCEEDED）", () => {
    const state = stateWithNodes(MIND_MAP_LIMITS.maxNodes);
    expectMindMapError(
      () =>
        applyMindMapOps(state, [
          { op: "add_node", nodeKey: "extra", title: "多一个" },
        ]),
      "MIND_MAP_LIMIT_EXCEEDED",
    );
  });

  it("连线上限 400：满 400 再加边拒绝（MIND_MAP_LIMIT_EXCEEDED）", () => {
    const edges = Array.from(
      { length: MIND_MAP_LIMITS.maxEdges },
      (_, index) => ({
        fromKey: "n0",
        toKey: "n1",
        rel: `r${index}`,
      }),
    );
    const state: MindMapState = { ...stateWithNodes(2), edges };
    expectMindMapError(
      () =>
        applyMindMapOps(state, [
          { op: "link", fromKey: "n0", toKey: "n1", rel: "new-rel" },
        ]),
      "MIND_MAP_LIMIT_EXCEEDED",
    );
  });

  it("状态流转：open → verified → solved → refuted 逐次生效", () => {
    let state = applyMindMapOps(emptyState(), [
      { op: "add_node", nodeKey: "n1", title: "节点" },
    ]);
    expect(state.nodes[0].status).toBe("open");
    for (const status of ["verified", "solved", "refuted"] as const) {
      state = applyMindMapOps(state, [
        { op: "update_status", nodeKey: "n1", status },
      ]);
      expect(state.nodes[0].status).toBe(status);
    }
  });

  it("set_goal 可覆盖为新的目标文本", () => {
    const first = applyMindMapOps(emptyState(), [
      { op: "set_goal", text: "旧目标" },
    ]);
    const second = applyMindMapOps(first, [{ op: "set_goal", text: "新目标" }]);
    expect(second.goal).toBe("新目标");
  });

  it("parentKey 指向不存在的节点拒绝", () => {
    expectMindMapError(
      () =>
        applyMindMapOps(emptyState(), [
          { op: "add_node", nodeKey: "n1", title: "x", parentKey: "ghost" },
        ]),
      "MIND_MAP_INVALID_OPS",
    );
  });
});
