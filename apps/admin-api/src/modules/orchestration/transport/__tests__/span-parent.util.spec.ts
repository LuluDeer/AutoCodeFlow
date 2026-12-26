import {
  nodeEndSpanId,
  nodeStartSpanId,
  normalizeAttempt,
  resolveNodeStartParent,
} from "../span-parent.util";
import type { UpstreamNodeRunFact } from "../span-parent.util";

/**
 * P1-5 · 跨节点因果口径（AGENTS §4.4 第 2 级：纯函数单测）。
 *
 * 只钉三件事：
 *   ① **确定性**——同一输入恒同输出，输入顺序/重复行不进结果（否则重放会出现
 *      两种因果）；
 *   ② **多前驱主因**——主因取稳定排序第一条，其余一并进 extras；
 *   ③ **无前驱回落**——根节点回落 graph.start，两者都没有才 null。
 *
 * 真实的 node.start 行落库路径（dispatch start 事务）由 dispatch 切片覆盖，
 * 本 spec 不替它背书。
 */
const SELF = "aaaaaaaa-0000-0000-0000-000000000001";
const GRAPH_START = "graph.start:aaaaaaaa:0123456789abcdef01234567";

function fact(
  nodeId: string,
  nodeRunId: string,
  attempt: number | string = 1,
  endSpanId?: string | null,
): UpstreamNodeRunFact {
  return {
    nodeId,
    nodeRunId,
    attempt,
    ...(endSpanId === undefined ? {} : { endSpanId }),
  };
}

describe("P1-5 span-parent · span id 口径", () => {
  it('node.start / node.end 成对，attempt 归一（"2" / 2.0 同值，0 / 负数 / NaN → 1）', () => {
    expect(nodeStartSpanId(SELF, 1)).toBe(`node.start:${SELF}:1`);
    expect(nodeStartSpanId(SELF, "2")).toBe(`node.start:${SELF}:2`);
    expect(nodeStartSpanId(SELF, 2.0)).toBe(nodeStartSpanId(SELF, "2"));
    expect(nodeEndSpanId(SELF, 3)).toBe(`node.end:${SELF}:3`);
    for (const bad of [
      0,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "",
      null,
      undefined,
    ]) {
      expect(normalizeAttempt(bad)).toBe(1);
    }
    expect(normalizeAttempt("7")).toBe(7);
  });
});

describe("P1-5 span-parent · 无前驱回落 graph.start", () => {
  it("上游为空数组 / null / undefined 时回落 graph.start", () => {
    for (const upstream of [[], null, undefined]) {
      const result = resolveNodeStartParent({
        nodeRunId: SELF,
        attempt: 1,
        upstreamNodeRuns: upstream,
        graphStartSpanId: GRAPH_START,
      });
      expect(result.parentSpanId).toBe(GRAPH_START);
      expect(result.extras.causalSource).toBe("graph_start");
      expect(result.extras.upstreamCount).toBe(0);
      expect(result.extras.primaryUpstreamNodeRunId).toBeNull();
      expect(result.extras.upstreamSpanIds).toEqual([]);
    }
  });

  it("graph.start 也没有 ⇒ parentSpanId=null、causalSource=none（不编造父节点）", () => {
    const result = resolveNodeStartParent({
      nodeRunId: SELF,
      attempt: 1,
      upstreamNodeRuns: [],
      graphStartSpanId: null,
    });
    expect(result.parentSpanId).toBeNull();
    expect(result.extras.causalSource).toBe("none");
  });

  it("只有自引用 ⇒ 等同无前驱（自引用会造环，必须剔除）", () => {
    const result = resolveNodeStartParent({
      nodeRunId: SELF,
      attempt: 1,
      upstreamNodeRuns: [fact("node-self", SELF, 1)],
      graphStartSpanId: GRAPH_START,
    });
    expect(result.parentSpanId).toBe(GRAPH_START);
    expect(result.extras.droppedSelf).toBe(1);
    expect(result.extras.upstreamCount).toBe(0);
  });
});

describe("P1-5 span-parent · 多前驱：主因 + 其余", () => {
  const upstream = [
    fact("node-c", "rrrrrrrr-0000-0000-0000-000000000003", 1),
    fact("node-a", "rrrrrrrr-0000-0000-0000-000000000001", 2),
    fact("node-b", "rrrrrrrr-0000-0000-0000-000000000002", 1),
  ];

  it("主因 = 稳定排序第一条（nodeId 升序），其余按同一序进 extras", () => {
    const result = resolveNodeStartParent({
      nodeRunId: SELF,
      attempt: 1,
      upstreamNodeRuns: upstream,
      graphStartSpanId: GRAPH_START,
    });
    // node-a 的 nodeId 最小；其 node.end 用**上游自己的 attempt**（2）派生。
    expect(result.parentSpanId).toBe(
      "node.end:rrrrrrrr-0000-0000-0000-000000000001:2",
    );
    expect(result.extras.causalSource).toBe("upstream_node_end");
    expect(result.extras.primaryUpstreamNodeRunId).toBe(
      "rrrrrrrr-0000-0000-0000-000000000001",
    );
    expect(result.extras.upstreamNodeRunIds).toEqual([
      "rrrrrrrr-0000-0000-0000-000000000001",
      "rrrrrrrr-0000-0000-0000-000000000002",
      "rrrrrrrr-0000-0000-0000-000000000003",
    ]);
    expect(result.extras.upstreamSpanIds).toEqual([
      "node.end:rrrrrrrr-0000-0000-0000-000000000001:2",
      "node.end:rrrrrrrr-0000-0000-0000-000000000002:1",
      "node.end:rrrrrrrr-0000-0000-0000-000000000003:1",
    ]);
    expect(result.extras.upstreamCount).toBe(3);
  });

  it("显式 endSpanId 优先于派生（上游收尾口径由写者给）", () => {
    const result = resolveNodeStartParent({
      nodeRunId: SELF,
      attempt: 1,
      upstreamNodeRuns: [fact("node-a", "r-1", 1, "node.end:custom:9")],
      graphStartSpanId: GRAPH_START,
    });
    expect(result.parentSpanId).toBe("node.end:custom:9");
  });

  it("同一 nodeRunId 的多行（join 扇出）只留 attempt 最小的一条", () => {
    const result = resolveNodeStartParent({
      nodeRunId: SELF,
      attempt: 1,
      upstreamNodeRuns: [fact("node-a", "r-1", 3), fact("node-a", "r-1", 2)],
      graphStartSpanId: GRAPH_START,
    });
    expect(result.extras.upstreamCount).toBe(1);
    expect(result.parentSpanId).toBe("node.end:r-1:2");
  });
});

describe("P1-5 span-parent · 确定性（重放不出现两种因果）", () => {
  const upstream = [
    fact("node-c", "r-3", 1),
    fact("node-a", "r-1", 1),
    fact("node-b", "r-2", 1),
  ];

  it("同一输入两次调用结果全等", () => {
    const input = {
      nodeRunId: SELF,
      attempt: 1,
      upstreamNodeRuns: upstream,
      graphStartSpanId: GRAPH_START,
    };
    expect(resolveNodeStartParent(input)).toEqual(
      resolveNodeStartParent(input),
    );
  });

  it("输入顺序颠倒/重复不改变主因与 extras 顺序", () => {
    const forward = resolveNodeStartParent({
      nodeRunId: SELF,
      attempt: 1,
      upstreamNodeRuns: upstream,
      graphStartSpanId: GRAPH_START,
    });
    const reversed = resolveNodeStartParent({
      nodeRunId: SELF,
      attempt: 1,
      upstreamNodeRuns: [...upstream].reverse(),
      graphStartSpanId: GRAPH_START,
    });
    const duplicated = resolveNodeStartParent({
      nodeRunId: SELF,
      attempt: 1,
      upstreamNodeRuns: [...upstream, ...upstream],
      graphStartSpanId: GRAPH_START,
    });
    expect(reversed).toEqual(forward);
    expect(duplicated).toEqual(forward);
  });

  it("脏行（缺 nodeId / 非对象）剔除并计数，不影响主因", () => {
    const result = resolveNodeStartParent({
      nodeRunId: SELF,
      attempt: 1,
      upstreamNodeRuns: [
        fact("node-a", "r-1", 1),
        { nodeId: "", nodeRunId: "r-9", attempt: 1 },
        null,
        undefined,
      ] as never,
      graphStartSpanId: GRAPH_START,
    });
    expect(result.extras.upstreamCount).toBe(1);
    expect(result.extras.droppedInvalid).toBe(3);
    expect(result.parentSpanId).toBe("node.end:r-1:1");
  });
});
