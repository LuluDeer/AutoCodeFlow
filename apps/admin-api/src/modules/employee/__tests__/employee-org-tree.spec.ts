import {
  MAX_ORG_DEPTH,
  OrgTreeRuleError,
  assertNoCycle,
  buildOrgTree,
  depthOf,
  directReportCount,
} from "../org-tree.util";

/**
 * P3-A 纯函数单测：组织树构建 / 直接下级计数 / 环检测 / 深度 ≤3。
 * 不连库、不 mock 仓储——`org-tree.util.ts` 只接受内存数据与 lookup 回调。
 */

const nodes = [
  {
    id: "boss",
    name: "Boss",
    title: "总经理",
    grade: "L2" as const,
    status: "published",
    managerId: null,
  },
  {
    id: "lead",
    name: "Lead",
    title: null,
    grade: "L2" as const,
    status: "published",
    managerId: "boss",
  },
  {
    id: "alice",
    name: "Alice",
    title: null,
    grade: "L1" as const,
    status: "draft",
    managerId: "lead",
  },
  {
    id: "zed",
    name: "Zed",
    title: null,
    grade: "L1" as const,
    status: "draft",
    managerId: null,
  },
];

describe("org-tree.util · buildOrgTree", () => {
  it("构建扁平 nodes + roots：grade DESC, name ASC 稳定排序", () => {
    const tree = buildOrgTree(nodes);

    expect(tree.nodes.map((n) => n.id)).toEqual([
      "boss",
      "lead",
      "alice",
      "zed",
    ]);
    expect(tree.roots).toEqual(["boss", "zed"]);
    expect(tree.nodes[0]).toMatchObject({
      id: "boss",
      name: "Boss",
      title: "总经理",
      grade: "L2",
      directReportCount: 1,
    });
  });

  it("directReportCount：只数直接下级，不含孙辈", () => {
    expect(directReportCount(nodes, "boss")).toBe(1);
    expect(directReportCount(nodes, "lead")).toBe(1);
    expect(directReportCount(nodes, "alice")).toBe(0);
  });

  it("managerId 指向不存在的行时按根展示，节点不消失", () => {
    const tree = buildOrgTree([
      {
        id: "orphan",
        name: "Orphan",
        title: null,
        grade: "L1",
        status: "draft",
        managerId: "missing",
      },
    ]);
    expect(tree.roots).toEqual(["orphan"]);
    expect(tree.nodes).toHaveLength(1);
  });

  it("脏数据环（A↔B）仍至少有一个根，节点不从组织树消失", () => {
    const tree = buildOrgTree([
      {
        id: "a",
        name: "A",
        title: null,
        grade: "L2",
        status: "published",
        managerId: "b",
      },
      {
        id: "b",
        name: "B",
        title: null,
        grade: "L2",
        status: "published",
        managerId: "a",
      },
    ]);
    expect(tree.nodes).toHaveLength(2);
    expect(tree.roots.length).toBeGreaterThan(0);
  });
});

describe("org-tree.util · assertNoCycle", () => {
  it("自环：managerId === selfId → EMPLOYEE_MANAGER_CYCLE", () => {
    expect(() => assertNoCycle("a", "a", () => null)).toThrow(OrgTreeRuleError);
    try {
      assertNoCycle("a", "a", () => null);
    } catch (err) {
      expect((err as OrgTreeRuleError).code).toBe("EMPLOYEE_MANAGER_CYCLE");
    }
  });

  it("间接环：A→B→A → EMPLOYEE_MANAGER_CYCLE", () => {
    const managers: Record<string, string | null> = { b: "a", a: "b" };
    expect(() => assertNoCycle("a", "b", (id) => managers[id] ?? null)).toThrow(
      OrgTreeRuleError,
    );
  });

  it("脏数据环（不含 self）也会被重复节点检测拦住", () => {
    const managers: Record<string, string | null> = { c: "b", b: "c" };
    expect(() => assertNoCycle("a", "b", (id) => managers[id] ?? null)).toThrow(
      OrgTreeRuleError,
    );
  });

  it("超长链触发最大步数上限（fail-closed 按环处理）", () => {
    const managers = new Map<string, string | null>();
    for (let i = 0; i < 100; i += 1) {
      managers.set(`n${i}`, i === 99 ? null : `n${i + 1}`);
    }
    expect(() =>
      assertNoCycle("self", "n0", (id) => managers.get(id) ?? null, 10),
    ).toThrow(OrgTreeRuleError);
  });

  it("无环链不抛错", () => {
    const managers: Record<string, string | null> = { b: "a", a: null };
    expect(() =>
      assertNoCycle("self", "b", (id) => managers[id] ?? null),
    ).not.toThrow();
  });
});

describe("org-tree.util · depthOf", () => {
  it("depth 含自己：1 层、2 层、3 层均合法", () => {
    expect(depthOf("a", null, () => null)).toBe(1);
    expect(depthOf("a", "b", () => null)).toBe(2);
    const managers: Record<string, string | null> = { b: "c", c: null };
    expect(depthOf("a", "b", (id) => managers[id] ?? null)).toBe(3);
  });

  it("第 4 层 → EMPLOYEE_ORG_DEPTH_EXCEEDED", () => {
    const managers: Record<string, string | null> = {
      b: "c",
      c: "d",
      d: null,
    };
    try {
      depthOf("a", "b", (id) => managers[id] ?? null);
      throw new Error("expected depth violation");
    } catch (err) {
      expect(err).toBeInstanceOf(OrgTreeRuleError);
      expect((err as OrgTreeRuleError).code).toBe(
        "EMPLOYEE_ORG_DEPTH_EXCEEDED",
      );
    }
    expect(MAX_ORG_DEPTH).toBe(3);
  });

  it("深度判定途中遇环先抛 EMPLOYEE_MANAGER_CYCLE（规则 4 先于规则 5）", () => {
    const managers: Record<string, string | null> = { b: "a", a: "b" };
    try {
      depthOf("a", "b", (id) => managers[id] ?? null);
      throw new Error("expected cycle violation");
    } catch (err) {
      expect((err as OrgTreeRuleError).code).toBe("EMPLOYEE_MANAGER_CYCLE");
    }
  });
});
