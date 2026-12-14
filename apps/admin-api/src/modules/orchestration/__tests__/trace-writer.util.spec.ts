import {
  keyNames,
  traceSpanId,
  writeGraphEndIfComplete,
  writeTraceSpan,
} from "../trace-writer.util";

/**
 * trace 写面单测（验收第 2 级：内存替身）。
 *
 * 覆盖 span_id 稳定性/限长、payload 键名脱敏、ON CONFLICT 幂等语义与
 * graph.end 收束判定；真实唯一约束与并发由 trace-writer.real-pg.spec.ts 覆盖。
 */

const RUN = "11111111-1111-4111-8111-111111111111";
const RUN_B = "99999999-9999-4999-8999-999999999999";
const NODE_RUN = "22222222-2222-4222-8222-222222222222";

function makeManager(rows: unknown[] = []) {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  return {
    calls,
    manager: {
      async query(sql: string, params?: unknown[]) {
        calls.push({ sql, params });
        return rows;
      },
    },
    inserts() {
      return calls.filter((call) =>
        call.sql.includes('INSERT INTO "orchestration_trace_span"'),
      );
    },
  };
}

describe("traceSpanId", () => {
  it("同输入同 id、带 kind 前缀、长度不超 varchar(64)", () => {
    const first = traceSpanId("graph.start", RUN, NODE_RUN, 1);
    const again = traceSpanId("graph.start", RUN, NODE_RUN, 1);
    expect(first).toBe(again);
    expect(first.startsWith("graph.start:")).toBe(true);
    expect(first.length).toBeLessThanOrEqual(64);
    expect(first).toContain(RUN.slice(0, 8));
  });

  it("kind / run / nodeRun / seq 任一不同即不同 id（跨 run 不串）", () => {
    const base = traceSpanId("fork", RUN, NODE_RUN, 1);
    expect(traceSpanId("join", RUN, NODE_RUN, 1)).not.toBe(base);
    expect(traceSpanId("fork", RUN_B, NODE_RUN, 1)).not.toBe(base);
    expect(traceSpanId("fork", RUN, RUN_B, 1)).not.toBe(base);
    expect(traceSpanId("fork", RUN, NODE_RUN, 2)).not.toBe(base);
  });

  it("nodeRunId 为 null 时仍稳定（graph.end 只由 run 决定）", () => {
    expect(traceSpanId("graph.end", RUN, null, 1)).toBe(
      traceSpanId("graph.end", RUN, undefined, 1),
    );
  });
});

describe("keyNames", () => {
  it("只回键名，值（含嵌套与数组元素里的值）一律不出现在结果里", () => {
    const value = {
      secretToken: "S3CR3T",
      nested: { privateMemory: "M3M0RY", depth2: { answer: "A" } },
      list: [{ toolId: "t-1" }, { other: "o" }],
      scalar: 42,
      nothing: null,
    };
    const keys = keyNames(value);
    expect(keys).toEqual([
      "answer",
      "depth2",
      "list",
      "nested",
      "nothing",
      "other",
      "privateMemory",
      "scalar",
      "secretToken",
      "toolId",
    ]);
    expect(JSON.stringify(keys)).not.toContain("S3CR3T");
    expect(JSON.stringify(keys)).not.toContain("M3M0RY");
  });

  it("非对象输入回空数组；自引用结构不炸", () => {
    expect(keyNames(null)).toEqual([]);
    expect(keyNames("text")).toEqual([]);
    expect(keyNames([1, 2, 3])).toEqual([]);
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(keyNames(cyclic)).toEqual(["a", "self"]);
  });
});

describe("writeTraceSpan", () => {
  it("用 ON CONFLICT (trace_id,span_id) DO NOTHING 落库，payload 序列化成 JSON 文本", async () => {
    const h = makeManager([]);
    await writeTraceSpan(h.manager, {
      traceId: "trace-1",
      spanId: traceSpanId("graph.start", RUN, NODE_RUN, 1),
      kind: "graph.start",
      runId: RUN,
      payload: { contextKeys: ["a"], graphVersion: 1 },
    });
    expect(h.calls).toHaveLength(1);
    const [call] = h.calls;
    expect(call.sql).toContain('INSERT INTO "orchestration_trace_span"');
    expect(call.sql).toContain('ON CONFLICT ("trace_id","span_id") DO NOTHING');
    expect(call.params).toHaveLength(20);
    expect(call.params?.[1]).toBe("trace-1");
    expect(call.params?.[15]).toBe("graph.start");
    expect(JSON.parse(String(call.params?.[16]))).toEqual({
      contextKeys: ["a"],
      graphVersion: 1,
    });
    expect(call.params?.[4]).toBe(RUN);
  });

  it("缺省可选列一律 null（不写 undefined 进 SQL 参数）", async () => {
    const h = makeManager([]);
    await writeTraceSpan(h.manager, {
      traceId: "trace-1",
      spanId: traceSpanId("graph.end", RUN, null, 1),
      kind: "graph.end",
      runId: RUN,
      payload: {},
    });
    const params = h.calls[0].params ?? [];
    for (const index of [3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17]) {
      expect(params[index]).toBeNull();
    }
    expect(params[0]).toEqual(expect.any(String));
    expect(params[18]).toBeInstanceOf(Date);
  });
});

describe("writeGraphEndIfComplete", () => {
  it("run 没有任何 node_run：零写入", async () => {
    const h = makeManager([]);
    const written = await writeGraphEndIfComplete(h.manager, {
      traceId: "trace-1",
      runId: RUN,
    });
    expect(written).toBe(false);
    expect(h.inserts()).toHaveLength(0);
  });

  it("仍有非终态 node_run：零写入", async () => {
    const h = makeManager([{ state: "succeeded" }, { state: "running" }]);
    const written = await writeGraphEndIfComplete(h.manager, {
      traceId: "trace-1",
      runId: RUN,
    });
    expect(written).toBe(false);
    expect(h.inserts()).toHaveLength(0);
  });

  it("全部终态：写一行 graph.end，payload 只记计数与状态集合", async () => {
    const h = makeManager([
      { state: "succeeded" },
      { state: "failed" },
      { state: "cancelled" },
    ]);
    const written = await writeGraphEndIfComplete(h.manager, {
      traceId: "trace-1",
      runId: RUN,
    });
    expect(written).toBe(true);
    const inserts = h.inserts();
    expect(inserts).toHaveLength(1);
    expect(inserts[0].params?.[15]).toBe("graph.end");
    expect(JSON.parse(String(inserts[0].params?.[16]))).toEqual({
      nodeRunCount: 3,
      terminalStates: ["cancelled", "failed", "succeeded"],
    });
  });

  it("blocked / escalated 也算终态（fail-closed 升级后 run 应能收束）", async () => {
    const h = makeManager([{ state: "blocked" }, { state: "escalated" }]);
    expect(
      await writeGraphEndIfComplete(h.manager, {
        traceId: "trace-1",
        runId: RUN,
      }),
    ).toBe(true);
  });
});
