/**
 * Wave 32（C16）：每轮交付物**列表读面**的聚合投影单测（纯函数，第 2 级验收）。
 *
 * 覆盖：
 *  ① 多轮：按升序输出、每轮独立计数；
 *  ② 同一轮多条：declared + changed 两行合并成一行，计数相加；
 *  ③ 空：`[]` / `null` / 非数组 ⇒ `{turns: [], truncated: false}`，
 *     **绝不合成一行零计数**（「无记录 ≠ 零产出」）；
 *  ④ 超界截断：超过 maxTurns 只留**最新**的那几轮并置 `truncated: true`；
 *  ⑤ added/deleted 可得性：该轮没有 changed 行 ⇒ `null`（不是 0）；
 *     有 changed 行 ⇒ 只合计 changed 行的增删；
 *  ⑥ 坏行整行丢弃（魔数补齐就是把坏数据说成事实）；
 *  ⑦ recordedAt 取该轮最大值并归一成 RFC3339；非法值 `null`。
 */
import {
  DELIVERABLES_SUMMARY_MAX_TURNS,
  DELIVERABLES_SUMMARY_SCAN_ROWS,
  summarizeDeliverableTurns,
  type DeliverableTurnAggregateRow,
} from "../deliverables-turns.util";

function row(
  over: Partial<DeliverableTurnAggregateRow> = {},
): DeliverableTurnAggregateRow {
  return {
    turnSeq: 1,
    source: "changed",
    count: 1,
    added: 2,
    deleted: 1,
    recordedAt: "2026-12-26T00:00:00.000Z",
    ...over,
  };
}

describe("summarizeDeliverableTurns · 分组口径", () => {
  it("空/非法入参 ⇒ turns: [] 且 truncated: false（不编造零计数行）", () => {
    for (const input of [[], null, undefined, "nope", 42, {}]) {
      const view = summarizeDeliverableTurns(input as never);
      expect(view).toEqual({ turns: [], truncated: false });
      expect(view.turns).toHaveLength(0);
    }
  });

  it("多轮：按 turnSeq 升序输出，每轮各自计数（不跨轮合并）", () => {
    const view = summarizeDeliverableTurns([
      row({ turnSeq: 3, source: "changed", count: 2, added: 5, deleted: 1 }),
      row({ turnSeq: 1, source: "declared", count: 4, added: 0, deleted: 0 }),
      row({ turnSeq: 2, source: "changed", count: 1, added: 9, deleted: 0 }),
    ]);
    expect(view.truncated).toBe(false);
    expect(view.turns.map((turn) => turn.turnSeq)).toEqual([1, 2, 3]);
    expect(view.turns[0]).toMatchObject({
      declaredCount: 4,
      changedCount: 0,
      added: null,
      deleted: null,
    });
    expect(view.turns[1]).toMatchObject({
      declaredCount: 0,
      changedCount: 1,
      added: 9,
      deleted: 0,
    });
    expect(view.turns[2]).toMatchObject({
      declaredCount: 0,
      changedCount: 2,
      added: 5,
      deleted: 1,
    });
  });

  it("同一轮多条：declared + changed 合并成一行，declared 不贡献行数", () => {
    const view = summarizeDeliverableTurns([
      row({ turnSeq: 7, source: "declared", count: 3 }),
      row({ turnSeq: 7, source: "changed", count: 2, added: 11, deleted: 4 }),
    ]);
    expect(view.turns).toHaveLength(1);
    expect(view.turns[0]).toEqual({
      turnSeq: 7,
      declaredCount: 3,
      changedCount: 2,
      added: 11,
      deleted: 4,
      recordedAt: "2026-12-26T00:00:00.000Z",
    });
  });

  it("同一轮同一来源多行（分片结果）也被合计，不产生重复轮次", () => {
    const view = summarizeDeliverableTurns([
      row({ turnSeq: 2, source: "changed", count: 5, added: 10 }),
      row({ turnSeq: 2, source: "changed", count: 5, added: 20 }),
    ]);
    expect(view.turns).toHaveLength(1);
    expect(view.turns[0].changedCount).toBe(10);
    expect(view.turns[0].added).toBe(30);
  });

  it("数字字符串（raw 驱动形态）与 Date 同样接受", () => {
    const view = summarizeDeliverableTurns([
      row({ turnSeq: "5", count: "2", added: "3", deleted: "1" }),
      row({
        turnSeq: 5,
        source: "declared",
        count: 1,
        recordedAt: new Date("2026-12-26T01:00:00.000Z"),
      }),
    ]);
    expect(view.turns[0]).toEqual({
      turnSeq: 5,
      declaredCount: 1,
      changedCount: 2,
      added: 3,
      deleted: 1,
      recordedAt: "2026-12-26T01:00:00.000Z",
    });
  });
});

describe("summarizeDeliverableTurns · added/deleted 的可得性", () => {
  it("该轮没有 changed 行 ⇒ added/deleted 为 null（不是 0）", () => {
    const view = summarizeDeliverableTurns([
      row({ turnSeq: 1, source: "declared", count: 2 }),
    ]);
    expect(view.turns[0].added).toBeNull();
    expect(view.turns[0].deleted).toBeNull();
    expect(view.turns[0].changedCount).toBe(0);
  });

  it("changed 行的行数为 null 时按 0 计（列 NOT NULL DEFAULT 0），但该轮仍是「有变更记录」", () => {
    const view = summarizeDeliverableTurns([
      row({
        turnSeq: 1,
        source: "changed",
        count: 1,
        added: null,
        deleted: null,
      }),
    ]);
    expect(view.turns[0].added).toBe(0);
    expect(view.turns[0].deleted).toBe(0);
    expect(view.turns[0].changedCount).toBe(1);
  });

  it("负行数不可能被放大：负数与非有限值归 0", () => {
    const view = summarizeDeliverableTurns([
      row({
        turnSeq: 1,
        source: "changed",
        count: 1,
        added: -5,
        deleted: "abc",
      }),
    ]);
    expect(view.turns[0].added).toBe(0);
    expect(view.turns[0].deleted).toBe(0);
  });
});

describe("summarizeDeliverableTurns · 有界截断", () => {
  it("超过 maxTurns 只留最新 N 轮并置 truncated: true", () => {
    const rows = Array.from({ length: 5 }, (_, index) =>
      row({ turnSeq: index + 1, source: "changed", count: 1 }),
    );
    const view = summarizeDeliverableTurns(rows, { maxTurns: 3 });
    expect(view.truncated).toBe(true);
    expect(view.turns.map((turn) => turn.turnSeq)).toEqual([3, 4, 5]);
  });

  it("正好等于 maxTurns 不算截断（边界）", () => {
    const rows = Array.from({ length: 3 }, (_, index) =>
      row({ turnSeq: index + 1, source: "changed", count: 1 }),
    );
    const view = summarizeDeliverableTurns(rows, { maxTurns: 3 });
    expect(view.truncated).toBe(false);
    expect(view.turns.map((turn) => turn.turnSeq)).toEqual([1, 2, 3]);
  });

  it("缺省上限 100 轮；扫描行上限 = (100+1)×2 来源", () => {
    expect(DELIVERABLES_SUMMARY_MAX_TURNS).toBe(100);
    expect(DELIVERABLES_SUMMARY_SCAN_ROWS).toBe(202);
    const rows = Array.from({ length: 101 }, (_, index) =>
      row({ turnSeq: index + 1, source: "changed", count: 1 }),
    );
    const view = summarizeDeliverableTurns(rows);
    expect(view.truncated).toBe(true);
    expect(view.turns).toHaveLength(100);
    expect(view.turns[0].turnSeq).toBe(2);
    expect(view.turns[99].turnSeq).toBe(101);
  });

  it("maxTurns 非法时回落缺省上限（不把界变成无界）", () => {
    for (const bad of [0, -1, Number.NaN, 1.5, "x" as never]) {
      const rows = Array.from({ length: 101 }, (_, index) =>
        row({ turnSeq: index + 1, source: "changed", count: 1 }),
      );
      const view = summarizeDeliverableTurns(rows, { maxTurns: bad });
      expect(view.truncated).toBe(true);
      expect(view.turns).toHaveLength(100);
    }
  });
});

describe("summarizeDeliverableTurns · 坏行与时间", () => {
  it("坏行整行丢弃：turnSeq 负数/小数/非数、source 越界、count 非法", () => {
    const view = summarizeDeliverableTurns([
      row({ turnSeq: -1 }),
      row({ turnSeq: 1.5 }),
      row({ turnSeq: "abc" }),
      row({ turnSeq: 2, source: "unknown_source" }),
      row({ turnSeq: 3, count: -2 }),
      row({ turnSeq: 4, source: "declared", count: 1 }),
      null as never,
      "nope" as never,
    ]);
    expect(view.turns).toHaveLength(1);
    expect(view.turns[0]).toMatchObject({
      turnSeq: 4,
      declaredCount: 1,
      added: null,
    });
  });

  it("recordedAt 取该轮最大值并归一成 RFC3339；全非法则 null", () => {
    const view = summarizeDeliverableTurns([
      row({
        turnSeq: 1,
        source: "declared",
        count: 1,
        recordedAt: "2026-12-26T00:00:00Z",
      }),
      row({
        turnSeq: 1,
        source: "changed",
        count: 1,
        recordedAt: "2026-12-26T02:00:00Z",
      }),
      row({
        turnSeq: 2,
        source: "declared",
        count: 1,
        recordedAt: "not-a-date",
      }),
      row({ turnSeq: 3, source: "declared", count: 1, recordedAt: null }),
    ]);
    expect(view.turns[0].recordedAt).toBe("2026-12-26T02:00:00.000Z");
    expect(view.turns[1].recordedAt).toBeNull();
    expect(view.turns[2].recordedAt).toBeNull();
  });

  it("视图不含任何路径/文件名/清单字段（不回全量文件清单）", () => {
    const view = summarizeDeliverableTurns([
      row({ turnSeq: 1, source: "changed", count: 1 }),
    ]);
    expect(Object.keys(view)).toEqual(["turns", "truncated"]);
    expect(Object.keys(view.turns[0]).sort()).toEqual([
      "added",
      "changedCount",
      "declaredCount",
      "deleted",
      "recordedAt",
      "turnSeq",
    ]);
  });
});
