import {
  assertDelegationDepth,
  assertNoChainCycle,
  computeDelegationChain,
  DelegationChainRuleError,
  delegationPairKey,
  MAX_DELEGATION_DEPTH,
  MAX_DELEGATION_WALK_STEPS,
  type DelegationChainNode,
} from "../delegation-chain.util";

/**
 * 委派链纯函数单测（第 2 级：无仓储、无 PG）。
 *
 * 钉的是「链路判据」，与 `loop-guard.spec.ts` 钉的「速率判据」互补：
 *  - root / depth 的派生与回落；
 *  - 深度上限（含脏数据的非整数 / 0 深度 fail-closed）；
 *  - 父指针成环的环检测与步数兜底；
 *  - `(rootId, from, to)` 判重键的作用域、方向性与规范化。
 *
 * 真实 PG 的 CHECK (`depth BETWEEN 1 AND 8`) / 自引用外键属第 3 级，另行验收。
 */

/** 造一个链节点：默认自成链根、层级 1、pending。 */
const node = (
  id: string,
  overrides: Partial<DelegationChainNode> = {},
): DelegationChainNode => ({
  id,
  parentDelegationId: null,
  rootId: id,
  depth: 1,
  status: "pending",
  ...overrides,
});

/** id → 父指针的内存链图（纯函数只从这里读 `loadParentId`，不碰仓储）。 */
function chainOf(...nodes: DelegationChainNode[]) {
  const map = new Map(nodes.map((n) => [n.id, n]));
  return {
    map,
    load: (id: string): string | null =>
      map.get(id)?.parentDelegationId ?? null,
  };
}

describe("delegation-chain.util · 层级上限", () => {
  it("MAX_DELEGATION_DEPTH 为 3（含链根）", () => {
    expect(MAX_DELEGATION_DEPTH).toBe(3);
  });

  it("assertDelegationDepth：1..3 通过并原样返回", () => {
    expect(assertDelegationDepth(1)).toBe(1);
    expect(assertDelegationDepth(2)).toBe(2);
    expect(assertDelegationDepth(3)).toBe(3);
  });

  it("assertDelegationDepth：0 / 4 / 负数 / 非整数一律抛 DEPTH_EXCEEDED", () => {
    for (const bad of [0, 4, -1, 1.5, Number.NaN]) {
      expect(() => assertDelegationDepth(bad)).toThrow(
        DelegationChainRuleError,
      );
      try {
        assertDelegationDepth(bad);
      } catch (err) {
        expect((err as DelegationChainRuleError).code).toBe(
          "DELEGATION_CHAIN_DEPTH_EXCEEDED",
        );
      }
    }
  });

  it("assertDelegationDepth 可放宽到 DB CHECK 的 8（外层栅栏先于业务上限）", () => {
    expect(assertDelegationDepth(8, 8)).toBe(8);
    expect(() => assertDelegationDepth(9, 8)).toThrow(DelegationChainRuleError);
  });
});

describe("delegation-chain.util · computeDelegationChain", () => {
  it("没有父单 → 自成一链：root 回落自身、depth=1", () => {
    expect(computeDelegationChain("new-1", null)).toEqual({
      rootId: "new-1",
      depth: 1,
    });
  });

  it("有父单 → 继承链根、层级 +1", () => {
    const parent = node("p-1", { rootId: "root-1", depth: 1 });
    expect(computeDelegationChain("new-1", parent)).toEqual({
      rootId: "root-1",
      depth: 2,
    });
  });

  it("按父链逐层派生：depth 1→2→3 都合法，第 4 层拒绝", () => {
    const root = node("root-1");
    const second = node("d-2", {
      parentDelegationId: root.id,
      rootId: root.id,
      depth: 2,
    });
    const third = node("d-3", {
      parentDelegationId: second.id,
      rootId: root.id,
      depth: 3,
    });
    expect(computeDelegationChain("n2", root).depth).toBe(2);
    expect(computeDelegationChain("n3", second).depth).toBe(3);
    expect(() => computeDelegationChain("n4", third)).toThrow(
      DelegationChainRuleError,
    );
  });

  it("父行 rootId 为空（迁移回填前/脏数据）→ 以父行自身为根，不产出 null root", () => {
    const parent = node("p-1", { rootId: null, depth: 2 });
    expect(computeDelegationChain("new-1", parent)).toEqual({
      rootId: "p-1",
      depth: 3,
    });
  });

  it("父行已 cancelled → 链位置照父行算（取消不切链，行为确定）", () => {
    const parent = node("p-1", {
      rootId: "root-1",
      depth: 2,
      status: "cancelled",
    });
    expect(computeDelegationChain("new-1", parent)).toEqual({
      rootId: "root-1",
      depth: 3,
    });
  });

  it("父行 depth 脏（0 / 非整数）→ fail-closed 抛 DEPTH_EXCEEDED", () => {
    for (const bad of [0, 1.5, Number.NaN]) {
      const parent = node("p-1", { rootId: "root-1", depth: bad });
      expect(() => computeDelegationChain("new-1", parent)).toThrow(
        DelegationChainRuleError,
      );
    }
  });

  it("祖先父指针成环 → 抛 DELEGATION_CHAIN_CYCLE（不被其余校验抢先）", () => {
    // a → b → c → a（脏数据自身的环）
    const a = node("a", { parentDelegationId: "c", rootId: "a", depth: 2 });
    const b = node("b", { parentDelegationId: "a", rootId: "a", depth: 3 });
    const c = node("c", { parentDelegationId: "b", rootId: "a", depth: 4 });
    const { load } = chainOf(a, b, c);
    try {
      computeDelegationChain("new-1", a, load);
      throw new Error("应当抛环");
    } catch (err) {
      expect((err as DelegationChainRuleError).code).toBe(
        "DELEGATION_CHAIN_CYCLE",
      );
    }
  });

  it("环与超深同时存在时先报环（规则顺序：环先于层级）", () => {
    const a = node("a", { parentDelegationId: "b", rootId: "a", depth: 3 });
    const b = node("b", { parentDelegationId: "a", rootId: "a", depth: 3 });
    const { load } = chainOf(a, b);
    try {
      computeDelegationChain("new-1", a, load);
      throw new Error("应当抛环");
    } catch (err) {
      expect((err as DelegationChainRuleError).code).toBe(
        "DELEGATION_CHAIN_CYCLE",
      );
    }
  });
});

describe("delegation-chain.util · assertNoChainCycle", () => {
  it("干净链路不抛", () => {
    const root = node("root-1");
    const mid = node("d-2", { parentDelegationId: root.id, depth: 2 });
    const { load } = chainOf(root, mid);
    expect(() => assertNoChainCycle("new-1", mid.id, load)).not.toThrow();
  });

  it("父指针指回自身（self）→ 抛环", () => {
    expect(() => assertNoChainCycle("self-1", "self-1", () => null)).toThrow(
      DelegationChainRuleError,
    );
  });

  it("重复节点（脏数据环）→ 抛环", () => {
    const { load } = chainOf(
      node("a", { parentDelegationId: "b" }),
      node("b", { parentDelegationId: "a" }),
    );
    expect(() => assertNoChainCycle("new-1", "a", load)).toThrow(
      DelegationChainRuleError,
    );
  });

  it("超过步数上限未走完 → 按环 fail-closed", () => {
    // 一条 5 跳的干净链，maxSteps=2 时被截断判定为环。
    const { load } = chainOf(
      node("n1", { parentDelegationId: "n2" }),
      node("n2", { parentDelegationId: "n3" }),
      node("n3", { parentDelegationId: "n4" }),
      node("n4", { parentDelegationId: null }),
    );
    expect(() => assertNoChainCycle("new-1", "n1", load)).not.toThrow();
    expect(() => assertNoChainCycle("new-1", "n1", load, 2)).toThrow(
      DelegationChainRuleError,
    );
    expect(MAX_DELEGATION_WALK_STEPS).toBeGreaterThan(MAX_DELEGATION_DEPTH);
  });
});

describe("delegation-chain.util · delegationPairKey", () => {
  it("同一 (root, from, to) → 同一把键", () => {
    expect(delegationPairKey("root-1", "emp-a", "emp-b")).toBe(
      delegationPairKey("root-1", "emp-a", "emp-b"),
    );
  });

  it("保序：A→B 与 B→A 是两把不同的键（合法往返不被误杀）", () => {
    expect(delegationPairKey("root-1", "emp-a", "emp-b")).not.toBe(
      delegationPairKey("root-1", "emp-b", "emp-a"),
    );
  });

  it("链作用域：同一对在不同链里是两把键（跨链合法重复不被挡住）", () => {
    expect(delegationPairKey("root-1", "emp-a", "emp-b")).not.toBe(
      delegationPairKey("root-2", "emp-a", "emp-b"),
    );
  });

  it("规范化：NFKC + 去首尾空白 + 小写后同键", () => {
    expect(delegationPairKey(" ROOT-1 ", " Emp-A", "ＥＭＰ-Ｂ ")).toBe(
      delegationPairKey("root-1", "emp-a", "emp-b"),
    );
  });

  it("键带 delegation 命名空间，不与 loop-guard 的 pairKey 混用", () => {
    expect(delegationPairKey("root-1", "emp-a", "emp-b")).toMatch(
      /^delegation:["[]/,
    );
  });
});
