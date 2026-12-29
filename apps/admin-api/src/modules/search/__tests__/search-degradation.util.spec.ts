import {
  buildFacetedDegradation,
  classifyFacetedDegradation,
  FACETED_DEGRADATION_REASONS,
  FACETED_DEGRADATION_REPAIRS,
  FACETED_DEGRADATION_SEVERITIES,
} from "../search-degradation.util";

describe("search-degradation.util（R80-U1 降级结构化）", () => {
  it("超时类错误（message / code）归为 timeout + warning + retry", () => {
    const fromMessage = classifyFacetedDegradation(
      new Error("simulated pg timeout"),
    );
    expect(fromMessage).toEqual({
      reason: "timeout",
      severity: "warning",
      repair: "retry",
    });

    const fromCode = classifyFacetedDegradation({
      code: "ETIMEDOUT",
      message: "x",
    });
    expect(fromCode.reason).toBe("timeout");
    expect(fromCode.severity).toBe("warning");

    const stmtTimeout = classifyFacetedDegradation(
      new Error("canceling statement due to statement timeout"),
    );
    expect(stmtTimeout.reason).toBe("timeout");
  });

  it("其它源查询失败归为 source_query_failed + degraded + retry", () => {
    expect(
      classifyFacetedDegradation(new Error("relation does not exist")),
    ).toEqual({
      reason: "source_query_failed",
      severity: "degraded",
      repair: "retry",
    });
    expect(classifyFacetedDegradation(null)).toEqual({
      reason: "source_query_failed",
      severity: "degraded",
      repair: "retry",
    });
  });

  it("buildFacetedDegradation 带上 kind，且三个枚举表互不混入未知值", () => {
    const d = buildFacetedDegradation("kb", new Error("boom"));
    expect(d.kind).toBe("kb");
    expect(FACETED_DEGRADATION_REASONS).toContain(d.reason);
    expect(FACETED_DEGRADATION_SEVERITIES).toContain(d.severity);
    expect(FACETED_DEGRADATION_REPAIRS).toContain(d.repair);
  });
});
