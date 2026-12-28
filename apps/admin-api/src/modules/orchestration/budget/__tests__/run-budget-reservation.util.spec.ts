import { ErrorCode } from "../../../../common/errors/error-codes";
import { RUN_BUDGET_REASONS } from "../run-budget-gate.util";
import {
  RUN_LIMIT_SOURCE_LABELS,
  type RunLimitResolution,
} from "../run-budget-limit.util";
import {
  SELECT_RESERVATION_TARGET_SQL,
  isBudgetExhaustedError,
  judgeNodeReservation,
  nodeReservationDeniedError,
  summarizeNodeReservationChecks,
} from "../run-budget-reservation.util";

/**
 * P0 · 「预留点判定」纯单测（内存替身，第 2 级）。
 *
 * 只证明判定与拒绝形状成立：不证明真实 PG 上的并发 / 约束行为——那由
 * join 的真 PG spec 与账本自身的条件 UPDATE 兜底。
 */

const ALLOC = "44444444-4444-4444-8444-444444444444";
const RUN = "11111111-1111-4111-8111-111111111111";

function queryOf(rows: unknown) {
  return jest.fn(async (_sql: string, _params: unknown[]) => rows);
}

function row(over: Record<string, unknown> = {}) {
  return {
    scope: "run",
    scopeId: RUN,
    amountRu: "10.0000",
    reserved: "0.0000",
    settled: "0.0000",
    ...over,
  };
}

describe("judgeNodeReservation（预留前判定）", () => {
  it("allow：reserved + settled + requested 仍在额度内", async () => {
    const deps = {
      query: queryOf([row({ reserved: "2.0000", settled: "1.0000" })]),
    };
    const check = await judgeNodeReservation(deps, {
      allocationId: ALLOC,
      requestedRu: "3.0000",
    });
    expect(deps.query).toHaveBeenCalledWith(SELECT_RESERVATION_TARGET_SQL, [
      ALLOC,
    ]);
    expect(check).toMatchObject({
      allocationId: ALLOC,
      scope: "run",
      scopeId: RUN,
      requestedRu: "3.0000",
      availableRu: "7.0000",
      verdict: "allow",
      reason: RUN_BUDGET_REASONS.withinLimit,
    });
  });

  it("deny：这次真正要预留的金额就是压垮它的那一笔", async () => {
    const check = await judgeNodeReservation(
      { query: queryOf([row({ reserved: "9.0000" })]) },
      { allocationId: ALLOC, requestedRu: "2.0000" },
    );
    expect(check.verdict).toBe("deny");
    expect(check.reason).toBe(RUN_BUDGET_REASONS.exceeded);
    expect(check.availableRu).toBe("1.0000");
  });

  it("settled 计入占用：与账本条件 UPDATE（amount - reserved - settled）同口径", async () => {
    // reserved 单独看是 0，装得下；算上已花掉的 10 就一分都不剩了。
    const check = await judgeNodeReservation(
      { query: queryOf([row({ reserved: "0.0000", settled: "10.0000" })]) },
      { allocationId: ALLOC, requestedRu: "0.0001" },
    );
    expect(check.verdict).toBe("deny");
    expect(check.availableRu).toBe("0.0000");
  });

  it("degrade：settle 逼近上限但本次仍装得下 ⇒ 允许 + 稳定 reason", async () => {
    const check = await judgeNodeReservation(
      { query: queryOf([row({ reserved: "1.0000", settled: "8.0000" })]) },
      { allocationId: ALLOC, requestedRu: "1.0000" },
    );
    expect(check.verdict).toBe("degrade");
    expect(check.reason).toBe(RUN_BUDGET_REASONS.settledNearLimit);
  });

  it("读不到分配行 ⇒ 刻意 fail-open（不凭缺证据收紧）", async () => {
    const check = await judgeNodeReservation(
      { query: queryOf([]) },
      { allocationId: ALLOC, requestedRu: "1.0000" },
    );
    expect(check).toMatchObject({
      scope: null,
      scopeId: null,
      availableRu: null,
      verdict: "allow",
      reason: RUN_BUDGET_REASONS.limitMissing,
    });
  });

  it("拒绝形状复用既有码：409 EMPLOYEE_BUDGET_EXHAUSTED + 稳定 reason + 中文可读文案", async () => {
    const check = await judgeNodeReservation(
      { query: queryOf([row({ reserved: "9.5000" })]) },
      { allocationId: ALLOC, requestedRu: "1.0000" },
    );
    const err = nodeReservationDeniedError(check);
    expect(err.errorCode).toBe(ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED);
    expect(err.getStatus()).toBe(409);
    expect(err.params).toMatchObject({
      layer: "employee_budget",
      scope: "run",
      scopeId: RUN,
      availableRu: "0.5000",
      requestedRu: "1.0000",
      reason: RUN_BUDGET_REASONS.exceeded,
    });
    // 中文兜底文案要能读懂：层 + 可用 + 请求都在里面。
    expect(err.message).toContain("预算层 run");
    expect(err.message).toContain("0.5000");
  });
});

describe("预留判定的记账与归类", () => {
  it("summarize：任一变 degrade ⇒ 整批 degrade，逐子金额留痕", () => {
    const allow = {
      allocationId: ALLOC,
      scope: "run",
      scopeId: RUN,
      requestedRu: "1.0000",
      availableRu: "9.0000",
      verdict: "allow" as const,
      reason: RUN_BUDGET_REASONS.withinLimit,
    };
    const degrade = {
      ...allow,
      requestedRu: "2.0000",
      verdict: "degrade" as const,
      reason: RUN_BUDGET_REASONS.settledNearLimit,
    };
    expect(summarizeNodeReservationChecks(ALLOC, [allow, degrade])).toEqual({
      allocationId: ALLOC,
      verdict: "degrade",
      reason: RUN_BUDGET_REASONS.settledNearLimit,
      checked: 2,
      degraded: 1,
      requestedRu: ["1.0000", "2.0000"],
    });
    expect(summarizeNodeReservationChecks(ALLOC, [allow])).toMatchObject({
      verdict: "allow",
      reason: RUN_BUDGET_REASONS.withinLimit,
      degraded: 0,
    });
  });

  it("isBudgetExhaustedError：只认账本自己给出的预算耗尽码", () => {
    const budgetErr = nodeReservationDeniedError({
      allocationId: ALLOC,
      scope: "run",
      scopeId: RUN,
      requestedRu: "1.0000",
      availableRu: "0.0000",
      verdict: "deny",
      reason: RUN_BUDGET_REASONS.exceeded,
    });
    expect(isBudgetExhaustedError(budgetErr)).toBe(true);
    expect(isBudgetExhaustedError(new Error("boom"))).toBe(false);
    expect(isBudgetExhaustedError(null)).toBe(false);
    expect(
      isBudgetExhaustedError({
        errorCode: ErrorCode.ORCH_FORK_SNAPSHOT_INVALID,
      }),
    ).toBe(false);
  });
});

/** 一次「已解析好的 run 级上限」：默认 run 桶 5 RU、已占 4.5 RU。 */
function runLimitOf(
  over: Partial<RunLimitResolution> = {},
): RunLimitResolution {
  return {
    source: "run_allocation",
    limitRu: "5.0000",
    usedRu: "4.5000",
    settledRu: "0.0000",
    checkedSources: [RUN_LIMIT_SOURCE_LABELS.allocation],
    configInvalid: null,
    configRaw: null,
    limitMissing: false,
    ...over,
  };
}

/** 配置键来源：没有 run 账本行 ⇒ 累计占用由被扣行兜底。 */
function configRunLimitOf(limitRu: string): RunLimitResolution {
  return runLimitOf({
    source: "config_key",
    limitRu,
    usedRu: null,
    settledRu: null,
    checkedSources: [
      RUN_LIMIT_SOURCE_LABELS.allocation,
      RUN_LIMIT_SOURCE_LABELS.configKey,
    ],
  });
}

describe("judgeNodeReservation · run 级上限（两层取更严）", () => {
  it("run 层更紧 ⇒ deny 由 run_limit 判出，错误点名 run + runId", async () => {
    const check = await judgeNodeReservation(
      {
        query: queryOf([
          row({ scope: "work_item", amountRu: "100.0000", reserved: "0.0000" }),
        ]),
      },
      {
        allocationId: ALLOC,
        requestedRu: "1.0000",
        runId: RUN,
        runLimit: runLimitOf(),
      },
    );
    expect(check).toMatchObject({
      verdict: "deny",
      reason: RUN_BUDGET_REASONS.exceeded,
      deniedBy: "run_limit",
      runId: RUN,
      // 两层里更紧的那一个是 run 桶的 0.5 RU。
      availableRu: "0.5000",
    });
    const err = nodeReservationDeniedError(check);
    expect(err.params).toMatchObject({
      layer: "employee_budget",
      scope: "run",
      scopeId: RUN,
      availableRu: "0.5000",
      requestedRu: "1.0000",
      reason: RUN_BUDGET_REASONS.exceeded,
    });
  });

  it("被扣行更紧 ⇒ deny 由 allocation 判出，错误仍指向那一行", async () => {
    const check = await judgeNodeReservation(
      { query: queryOf([row({ amountRu: "1.0000", reserved: "1.0000" })]) },
      {
        allocationId: ALLOC,
        requestedRu: "1.0000",
        runId: RUN,
        runLimit: runLimitOf({ limitRu: "100.0000", usedRu: "0.0000" }),
      },
    );
    expect(check).toMatchObject({ verdict: "deny", deniedBy: "allocation" });
    const err = nodeReservationDeniedError(check);
    expect(err.params).toMatchObject({
      layer: "employee_budget",
      scope: "run",
      scopeId: RUN,
    });
    expect(
      (err.params as { availableRu?: string } | undefined)?.availableRu,
    ).toBe("0.0000");
  });

  it("上限来自配置键：累计占用按被扣行兜底（没有 run 账本行）", async () => {
    const check = await judgeNodeReservation(
      {
        query: queryOf([
          row({ scope: "work_item", amountRu: "100.0000", reserved: "9.0000" }),
        ]),
      },
      {
        allocationId: ALLOC,
        requestedRu: "2.0000",
        runId: RUN,
        runLimit: configRunLimitOf("10.0000"),
      },
    );
    expect(check).toMatchObject({
      verdict: "deny",
      deniedBy: "run_limit",
      availableRu: "1.0000",
      runLimit: { source: "config_key", limitRu: "10.0000" },
    });
  });

  it("degrade 阈值仍按既有 80%：settled 8 / 上限 10（键来源）⇒ degrade", async () => {
    const check = await judgeNodeReservation(
      {
        query: queryOf([
          row({
            scope: "work_item",
            amountRu: "100.0000",
            reserved: "0.0000",
            settled: "8.0000",
          }),
        ]),
      },
      {
        allocationId: ALLOC,
        requestedRu: "0.5000",
        runId: RUN,
        runLimit: configRunLimitOf("10.0000"),
      },
    );
    expect(check).toMatchObject({
      verdict: "degrade",
      reason: RUN_BUDGET_REASONS.settledNearLimit,
      deniedBy: null,
    });
  });

  it("上限缺失 ⇒ 该层不参与判定（不收紧），reason 与被扣行口径一致", async () => {
    const limited = await judgeNodeReservation(
      { query: queryOf([row({ reserved: "1.0000" })]) },
      {
        allocationId: ALLOC,
        requestedRu: "1.0000",
        runId: RUN,
        runLimit: runLimitOf({
          source: "none",
          limitRu: null,
          usedRu: null,
          settledRu: null,
          limitMissing: true,
          checkedSources: [
            RUN_LIMIT_SOURCE_LABELS.allocation,
            RUN_LIMIT_SOURCE_LABELS.configKey,
          ],
        }),
      },
    );
    expect(limited).toMatchObject({
      verdict: "allow",
      reason: RUN_BUDGET_REASONS.withinLimit,
      deniedBy: null,
    });
  });

  it("键值非法 ⇒ allow + reason=limit_invalid（配置写错不判死 run）", async () => {
    const check = await judgeNodeReservation(
      { query: queryOf([]) },
      {
        allocationId: ALLOC,
        requestedRu: "1.0000",
        runId: RUN,
        runLimit: runLimitOf({
          source: "none",
          limitRu: null,
          usedRu: null,
          settledRu: null,
          limitMissing: true,
          configInvalid: "值不是非负金额（numeric(18,4) 内）：abc",
          configRaw: "abc",
        }),
      },
    );
    expect(check).toMatchObject({
      verdict: "allow",
      reason: RUN_BUDGET_REASONS.limitInvalid,
      runLimit: { configRaw: "abc", limitMissing: true },
    });
  });

  it("summary 带上 run 级上限的来源证据（一轮 fork 一条）", () => {
    const base = {
      allocationId: ALLOC,
      runId: RUN,
      scope: "work_item",
      scopeId: ALLOC,
      requestedRu: "1.0000",
      availableRu: "0.5000",
      verdict: "allow" as const,
      reason: RUN_BUDGET_REASONS.withinLimit,
      deniedBy: null,
      runLimit: configRunLimitOf("10.0000"),
    };
    expect(summarizeNodeReservationChecks(ALLOC, [base])).toMatchObject({
      verdict: "allow",
      runLimit: { source: "config_key", limitRu: "10.0000" },
    });
  });
});
