import {
  SKIP_REASON_CODES,
  formatSkipSummary,
  normalizeSkipReason,
  observeSkipped,
} from "../skipped-observe.util";

/**
 * P2-4 · 「这一拍为什么跳过」的 reason code 与计数口径（AGENTS §4.4 第 2 级）。
 *
 * 只钉两件事：
 *   ① **reason code 稳定**——已知串归一到闭集，大小写/空白/SCREAMING_SNAKE 折叠，
 *      未知串统一 `unknown` 但原始串不丢（`unknownRawReasons`）；
 *   ② **计数聚合**——`total` 与 `byReason` 恒守恒（Σ=total），且输入顺序不影响输出。
 *
 * 真实 dispatch 一拍（真 PG + 真 Nest）由 dispatch 切片覆盖，本 spec 不替它背书。
 */
const NR1 = "11111111-0000-0000-0000-000000000001";
const NR2 = "11111111-0000-0000-0000-000000000002";

describe("P2-4 skipped-observe · reason code 归一", () => {
  it("闭集本身不含重复且 unknown 在列", () => {
    expect(new Set(SKIP_REASON_CODES).size).toBe(SKIP_REASON_CODES.length);
    expect(SKIP_REASON_CODES).toContain("unknown");
  });

  it("已知 reason 原样返回（含大小写/空白归一）", () => {
    expect(normalizeSkipReason("budget_required")).toBe("budget_required");
    expect(normalizeSkipReason("  Budget_Required  ")).toBe("budget_required");
    expect(normalizeSkipReason("idempotent_running")).toBe(
      "idempotent_running",
    );
  });

  it("分隔符/大小写变体折叠到同一 code（不产生第二套词表）", () => {
    for (const raw of [
      "lease_required",
      "LEASE REQUIRED",
      "lease.required",
      " lease-required ",
    ]) {
      expect(normalizeSkipReason(raw)).toBe("lease_required");
    }
  });

  it("带前缀的错误码不猜语义：ORCH_BUDGET_REQUIRED ⇒ unknown（原串留在 unknownRawReasons）", () => {
    // 刻意不做前缀剥离：写者本来就有 SKIPPED_ERROR_REASONS 这张映射表，
    // util 再猜一次等于造第二套词表。前缀码要归到 budget_required，由写者给。
    expect(normalizeSkipReason("ORCH_BUDGET_REQUIRED")).toBe("unknown");
    const observation = observeSkipped([
      { nodeRunId: NR1, reason: "ORCH_BUDGET_REQUIRED" },
    ]);
    expect(observation.byReason.unknown).toBe(1);
    expect(observation.unknownRawReasons).toEqual({ ORCH_BUDGET_REQUIRED: 1 });
  });

  it("未知 / 空白 / 非字符串一律 unknown", () => {
    for (const raw of [
      "boom_unit_unstarted",
      "",
      "   ",
      null,
      undefined,
      42,
      {},
    ]) {
      expect(normalizeSkipReason(raw)).toBe("unknown");
    }
  });
});

describe("P2-4 skipped-observe · 计数聚合", () => {
  const items = [
    { nodeRunId: NR1, reason: "budget_required" },
    { nodeRunId: NR2, reason: "budget_required" },
    { nodeRunId: "nr-3", reason: "employee_missing" },
    { nodeRunId: "nr-4", reason: "boom_weird" },
  ];

  it("total / byReason 守恒：Σ byReason = total，且每个 code 恒在", () => {
    const observation = observeSkipped(items);
    expect(observation.total).toBe(4);
    const sum = SKIP_REASON_CODES.reduce(
      (acc, code) => acc + observation.byReason[code],
      0,
    );
    expect(sum).toBe(observation.total);
    expect(observation.byReason.budget_required).toBe(2);
    expect(observation.byReason.employee_missing).toBe(1);
    expect(observation.byReason.unknown).toBe(1);
    // 没出现的 code 是 0，不是 undefined（读侧不必判空）
    expect(observation.byReason.lease_required).toBe(0);
    expect(observation.byReason.validation_failed).toBe(0);
  });

  it("orderedReasons 按闭集固定序、只列 >0 的项", () => {
    const observation = observeSkipped(items);
    expect(observation.orderedReasons).toEqual([
      ["employee_missing", 1],
      ["budget_required", 2],
      ["unknown", 1],
    ]);
  });

  it("未知原始串按次数保留（键排序），nodeRunId 与 reason 归类正交", () => {
    const observation = observeSkipped(items);
    expect(observation.unknownRawReasons).toEqual({ boom_weird: 1 });
    expect(observation.nodeRunIds).toEqual([NR1, NR2, "nr-3", "nr-4"]);
  });

  it("输入顺序颠倒 ⇒ 输出全等（跨拍可比）", () => {
    expect(observeSkipped([...items].reverse())).toEqual(observeSkipped(items));
  });

  it("空拍 / null ⇒ total=0、各码为 0、nodeRunIds 空", () => {
    for (const empty of [[], null, undefined]) {
      const observation = observeSkipped(empty);
      expect(observation.total).toBe(0);
      expect(observation.orderedReasons).toEqual([]);
      expect(observation.nodeRunIds).toEqual([]);
      expect(observation.byReason.budget_required).toBe(0);
    }
  });

  it("缺 reason 的条目归 unknown 并记 (missing)，不静默丢弃", () => {
    const observation = observeSkipped([{ nodeRunId: NR1 }]);
    expect(observation.total).toBe(1);
    expect(observation.byReason.unknown).toBe(1);
    expect(observation.unknownRawReasons).toEqual({ "(missing)": 1 });
  });
});

describe("P2-4 skipped-observe · 稳定摘要", () => {
  it("同一观测恒同串，且 reason 顺序与闭集一致", () => {
    const observation = observeSkipped([
      { nodeRunId: NR1, reason: "budget_required" },
      { nodeRunId: NR2, reason: "employee_missing" },
      { nodeRunId: "nr-3", reason: "boom_weird" },
    ]);
    const summary = formatSkipSummary(observation);
    expect(summary).toBe(
      "skipped=3 employee_missing=1,budget_required=1,unknown=1 unknown=boom_weird:1",
    );
    expect(formatSkipSummary(observation)).toBe(summary);
  });

  it("空拍也返回可无条件打印的一行", () => {
    expect(formatSkipSummary(observeSkipped([]))).toBe("skipped=0");
  });
});
