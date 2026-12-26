/**
 * W43-C 切片：预算 / 网关上限拒绝归一参数装配单测。
 *
 * 覆盖：两层对外同形（`layer` 闸层枚举 + `scopeId`），既有键保留，
 * 可选 reason / 网关数字字段按需携带。
 */
import {
  BUDGET_REJECTION_LAYERS,
  employeeBudgetRejectionParams,
  gatewayCapRejectionParams,
} from "../budget-rejection";

describe("employeeBudgetRejectionParams", () => {
  it("装配员工预算账本归一形状：layer=employee_budget + scope / scopeId / 额度", () => {
    const params = employeeBudgetRejectionParams({
      scope: "run",
      scopeId: "run-1",
      availableRu: "0.5000",
      requestedRu: "1.0000",
      reason: "exceeded",
    });
    expect(params).toEqual({
      layer: "employee_budget",
      scope: "run",
      scopeId: "run-1",
      availableRu: "0.5000",
      requestedRu: "1.0000",
      reason: "exceeded",
    });
    expect(BUDGET_REJECTION_LAYERS).toContain(params.layer);
  });

  it("reason 缺省不进参数；额度可传 number", () => {
    const params = employeeBudgetRejectionParams({
      scope: "employee",
      scopeId: "emp-1",
      availableRu: 0,
      requestedRu: 0,
    });
    expect(params).toEqual({
      layer: "employee_budget",
      scope: "employee",
      scopeId: "emp-1",
      availableRu: 0,
      requestedRu: 0,
    });
    expect(params).not.toHaveProperty("reason");
  });
});

describe("gatewayCapRejectionParams", () => {
  it("装配网关 Key 上限归一形状：layer=gateway_cap + scopeId + 周期 / 数字", () => {
    const params = gatewayCapRejectionParams({
      scopeId: "key-9",
      period: "2026-12-26",
      capMicroUsd: 1_000_000,
      spendMicroUsd: 999_000,
      estimateMicroUsd: 2_000,
      reason: "projected_over_cap",
    });
    expect(params).toEqual({
      layer: "gateway_cap",
      scopeId: "key-9",
      period: "2026-12-26",
      capMicroUsd: 1_000_000,
      spendMicroUsd: 999_000,
      estimateMicroUsd: 2_000,
      reason: "projected_over_cap",
    });
    expect(BUDGET_REJECTION_LAYERS).toContain(params.layer);
  });

  it("只传 scopeId 时其余字段省略", () => {
    const params = gatewayCapRejectionParams({ scopeId: "key-3" });
    expect(params).toEqual({ layer: "gateway_cap", scopeId: "key-3" });
  });
});
