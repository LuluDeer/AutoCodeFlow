import {
  BUDGET_SCOPES,
  BUDGET_SCOPE_LEVEL,
  amountRuToNumber,
  amountRuToUnits,
  budgetScopeDepth,
  budgetScopeLevel,
  formatAmountRu,
  isBudgetScope,
  isValidBudgetChildScope,
  parseBudgetPeriod,
} from "../budget.util";

describe("budget.util（P3-C 纯函数）", () => {
  it("scope 词表封闭：employee < clone < work_item < run", () => {
    expect(BUDGET_SCOPES).toEqual(["employee", "clone", "work_item", "run"]);
    expect(BUDGET_SCOPE_LEVEL).toEqual({
      employee: 0,
      clone: 1,
      work_item: 2,
      run: 3,
    });
    expect(budgetScopeLevel("employee")).toBe(0);
    expect(budgetScopeLevel("run")).toBe(3);
    expect(budgetScopeLevel("bogus")).toBeNull();
    expect(budgetScopeDepth("work_item")).toBe(2);
    expect(isBudgetScope("clone")).toBe(true);
    expect(isBudgetScope("CLONE")).toBe(false);
    expect(isBudgetScope(null)).toBe(false);
  });

  it("父子层级：根只允许 employee，非空必须恰好高一级", () => {
    expect(isValidBudgetChildScope(null, "employee")).toBe(true);
    expect(isValidBudgetChildScope(null, "clone")).toBe(false);
    expect(isValidBudgetChildScope(null, "work_item")).toBe(false);
    expect(isValidBudgetChildScope("employee", "clone")).toBe(true);
    expect(isValidBudgetChildScope("clone", "work_item")).toBe(true);
    expect(isValidBudgetChildScope("work_item", "run")).toBe(true);
    expect(isValidBudgetChildScope("employee", "work_item")).toBe(false);
    expect(isValidBudgetChildScope("clone", "run")).toBe(false);
    expect(isValidBudgetChildScope("run", "run")).toBe(false);
  });

  it("amountRu：最多 4 位小数、0～1e12，bigint 单位精确换算", () => {
    expect(amountRuToUnits(0)).toBe(0n);
    expect(amountRuToUnits(10000)).toBe(100_000_000n);
    expect(amountRuToUnits("10000.1234")).toBe(100_001_234n);
    expect(amountRuToUnits("0.0001")).toBe(1n);
    expect(amountRuToUnits(1_000_000_000_000)).toBe(10_000_000_000_000_000n);
    expect(amountRuToUnits("1000000000000.0001")).toBeNull();
    expect(amountRuToUnits("1.00001")).toBeNull();
    expect(amountRuToUnits(-1)).toBeNull();
    expect(amountRuToUnits("-0.1")).toBeNull();
    expect(amountRuToUnits(Number.NaN)).toBeNull();
    expect(amountRuToUnits(Number.POSITIVE_INFINITY)).toBeNull();
    expect(amountRuToUnits("abc")).toBeNull();
    expect(amountRuToUnits(null)).toBeNull();
    expect(amountRuToUnits({})).toBeNull();
    expect(formatAmountRu(100_001_234n)).toBe("10000.1234");
    expect(formatAmountRu(1n)).toBe("0.0001");
    expect(amountRuToNumber(100_001_234n)).toBe(10000.1234);
  });

  it("period：可解析且 start < end（[start, end)）", () => {
    const p = parseBudgetPeriod(
      "2026-12-01T00:00:00.000Z",
      "2027-01-01T00:00:00.000Z",
    );
    expect(p).toEqual({
      periodStart: "2026-12-01T00:00:00.000Z",
      periodEnd: "2027-01-01T00:00:00.000Z",
    });
    expect(
      parseBudgetPeriod(new Date("2026-12-01"), new Date("2027-01-01")),
    ).not.toBeNull();
    expect(
      parseBudgetPeriod("2027-01-01T00:00:00Z", "2026-12-01T00:00:00Z"),
    ).toBeNull();
    expect(
      parseBudgetPeriod("2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z"),
    ).toBeNull();
    expect(parseBudgetPeriod("not-a-date", "2027-01-01T00:00:00Z")).toBeNull();
    expect(parseBudgetPeriod("", "2027-01-01T00:00:00Z")).toBeNull();
  });
});
