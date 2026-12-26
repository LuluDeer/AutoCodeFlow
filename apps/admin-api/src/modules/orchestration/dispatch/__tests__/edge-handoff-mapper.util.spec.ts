import {
  buildDownstreamInputSnapshot,
  parseSafeDotPath,
  readSafeDotPath,
  validateInputMapping,
} from "../edge-handoff-mapper.util";

describe("edge-handoff-mapper.util（MA-F2 上下游数据映射器）", () => {
  it("安全点路径取值并默认附带 upstreamResults 汇总", () => {
    const snapshot = buildDownstreamInputSnapshot({
      upstreamResults: [
        {
          nodeId: "node-a",
          nodeKey: "researcher",
          nodeRunId: "nr-a",
          branchKey: "pass",
          result: {
            summary: "发现 2 个高危问题",
            metrics: { score: 92, tags: ["security", "sql"] },
          },
          inputMapping: {
            brief: "summary",
            "review.score": "result.metrics.score",
            firstTag: "$.metrics.tags.0",
            project: "$run.projectId",
            fallbackField: { from: "missing.path", default: "N/A" },
            mode: { literal: "strict" },
          },
        },
      ],
      runContext: { projectId: "proj-42" },
    });

    expect(snapshot.brief).toBe("发现 2 个高危问题");
    expect(snapshot.review).toEqual({ score: 92 });
    expect(snapshot.firstTag).toBe("security");
    expect(snapshot.project).toBe("proj-42");
    expect(snapshot.fallbackField).toBe("N/A");
    expect(snapshot.mode).toBe("strict");
    expect(snapshot.upstreamResults).toEqual({
      researcher: {
        nodeId: "node-a",
        nodeKey: "researcher",
        nodeRunId: "nr-a",
        branchKey: "pass",
        result: {
          summary: "发现 2 个高危问题",
          metrics: { score: 92, tags: ["security", "sql"] },
        },
      },
    });
  });

  it("支持多上游汇合逐边映射与按 nodeKey 跨上游引用", () => {
    const snapshot = buildDownstreamInputSnapshot({
      upstreamResults: [
        {
          nodeId: "n1",
          nodeKey: "analyst",
          nodeRunId: "nr-1",
          result: { summary: "需求拆解完成" },
          inputMapping: { analysisSummary: "summary" },
        },
        {
          nodeId: "n2",
          nodeKey: "auditor",
          nodeRunId: "nr-2",
          result: { verdict: "allow" },
          inputMapping: { auditVerdict: "{{verdict}}" },
        },
      ],
      inputMapping: {
        combinedRef: "upstream.analyst.summary",
      },
    });

    expect(snapshot.analysisSummary).toBe("需求拆解完成");
    expect(snapshot.auditVerdict).toBe("allow");
    expect(snapshot.combinedRef).toBe("需求拆解完成");
    expect(
      Object.keys(snapshot.upstreamResults as Record<string, unknown>),
    ).toEqual(["analyst", "auditor"]);
  });

  it("兼容 Record 形式 upstreamResults 直接调用", () => {
    const snapshot = buildDownstreamInputSnapshot({
      upstreamResults: {
        summary: "ok",
        nested: { count: 3 },
      },
      inputMapping: {
        conclusion: "result.summary",
        total: "nested.count",
      },
    });

    expect(snapshot.conclusion).toBe("ok");
    expect(snapshot.total).toBe(3);
    expect(snapshot.upstreamResults).toEqual({
      summary: "ok",
      nested: { count: 3 },
    });
  });

  it("严防原型污染：拒绝 __proto__ / constructor / prototype 读写与校验", () => {
    expect(parseSafeDotPath("__proto__.polluted")).toBeNull();
    expect(parseSafeDotPath("a.constructor.prototype")).toBeNull();
    expect(readSafeDotPath({ a: 1 }, "toString")).toBeUndefined();
    expect(readSafeDotPath({ a: 1 }, "constructor.name")).toBeUndefined();

    const issues = validateInputMapping({
      "__proto__.isAdmin": "summary",
      safeField: "constructor.prototype.polluted",
      badRule: 123,
    });
    expect(issues).toHaveLength(3);

    const snapshot = buildDownstreamInputSnapshot({
      upstreamResults: [
        { nodeId: "n1", nodeKey: "a", nodeRunId: "r1", result: { x: 1 } },
      ],
      inputMapping: {
        "__proto__.polluted": { literal: true },
        "nested.constructor.x": "x",
        ok: "x",
      },
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(snapshot.ok).toBe(1);
    expect(Object.prototype.hasOwnProperty.call(snapshot, "__proto__")).toBe(
      false,
    );
  });
});
