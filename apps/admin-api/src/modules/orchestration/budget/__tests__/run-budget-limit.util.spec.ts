import { SELECT_ACTIVE_RUN_BUDGET_SQL } from "../run-budget-gate.util";
import {
  RUN_BUDGET_RUN_LIMIT_CONFIG_KEY,
  RUN_LIMIT_SOURCE_LABELS,
  parseRunLimitConfigValue,
  resolveRunLimit,
} from "../run-budget-limit.util";

/**
 * P0 · run 级上限来源的解析（纯单测 / 内存替身，第 2 级）。
 *
 * 只证明「来源优先级 + 键值非法 + 缺失可观测」这三条判定；不证明真实 PG 上
 * `period @> now()` 与部分索引的行为——那需要真 PG spec（本片未覆盖）。
 */

const RUN = "11111111-1111-4111-8111-111111111111";

function queryOf(rows: unknown) {
  return jest.fn(async (_sql: string, _params: unknown[]) => rows);
}

function runRow(over: Record<string, unknown> = {}) {
  return {
    amountRu: "10.0000",
    reserved: "2.0000",
    settled: "1.5000",
    ...over,
  };
}

function configOf(value: unknown) {
  return jest.fn(async () => value);
}

describe("resolveRunLimit · 来源优先级（行 > 键 > 缺失）", () => {
  it("① run-scope 分配行存在 ⇒ 用它，且不读配置键（惰性）", async () => {
    const readConfig = configOf("999");
    const deps = { query: queryOf([runRow()]), readConfig };

    const resolution = await resolveRunLimit(deps, { runId: RUN });

    expect(deps.query).toHaveBeenCalledWith(SELECT_ACTIVE_RUN_BUDGET_SQL, [
      RUN,
    ]);
    expect(resolution).toMatchObject({
      source: "run_allocation",
      limitRu: "10.0000",
      // run 级已占用按 reserved + settled 计（与账本条件 UPDATE 同口径）。
      usedRu: "3.5000",
      settledRu: "1.5000",
      limitMissing: false,
      configInvalid: null,
      configRaw: null,
      checkedSources: [RUN_LIMIT_SOURCE_LABELS.allocation],
    });
    expect(readConfig).not.toHaveBeenCalled();
  });

  it("查询语句就是 run-scope 判据：scope='run' + scope_id=<runId> + period 覆盖当前", () => {
    expect(SELECT_ACTIVE_RUN_BUDGET_SQL).toContain("\"scope\" = 'run'");
    expect(SELECT_ACTIVE_RUN_BUDGET_SQL).toContain('"scope_id" = $1::uuid');
    expect(SELECT_ACTIVE_RUN_BUDGET_SQL).toContain('"period" @> now()');
  });

  it("② 分配行缺失 ⇒ 读可选配置键（数字字符串归一到 numeric(18,4)）", async () => {
    const resolution = await resolveRunLimit(
      { query: queryOf([]), readConfig: configOf("40") },
      { runId: RUN },
    );
    expect(resolution).toMatchObject({
      source: "config_key",
      limitRu: "40.0000",
      // 没有 run 账本行 ⇒ 累计占用由调用方按被扣行兜底。
      usedRu: null,
      settledRu: null,
      limitMissing: false,
      checkedSources: [
        RUN_LIMIT_SOURCE_LABELS.allocation,
        RUN_LIMIT_SOURCE_LABELS.configKey,
      ],
    });
    expect(RUN_BUDGET_RUN_LIMIT_CONFIG_KEY).toBe("orchestration.run.budget_ru");
  });

  it("分配行的金额不可解析 ⇒ 继续落到配置键（坏行不吞掉可用来源）", async () => {
    const resolution = await resolveRunLimit(
      {
        query: queryOf([runRow({ amountRu: "not-a-number" })]),
        readConfig: configOf("7.5"),
      },
      { runId: RUN },
    );
    expect(resolution).toMatchObject({
      source: "config_key",
      limitRu: "7.5000",
    });
  });

  it("③ 两个来源都没有 ⇒ fail-open（limitMissing），但来源清单完整", async () => {
    const resolution = await resolveRunLimit(
      { query: queryOf([]), readConfig: configOf(null) },
      { runId: RUN },
    );
    expect(resolution).toEqual({
      source: "none",
      limitRu: null,
      usedRu: null,
      settledRu: null,
      checkedSources: [
        RUN_LIMIT_SOURCE_LABELS.allocation,
        RUN_LIMIT_SOURCE_LABELS.configKey,
      ],
      configInvalid: null,
      configRaw: null,
      limitMissing: true,
    });
  });

  it("空值 / 未装配配置读面 ⇒ 视同没配，不抛", async () => {
    for (const readConfig of [configOf(""), configOf(undefined), undefined]) {
      const resolution = await resolveRunLimit(
        { query: queryOf([]), ...(readConfig ? { readConfig } : {}) },
        { runId: RUN },
      );
      expect(resolution.source).toBe("none");
      expect(resolution.limitMissing).toBe(true);
      expect(resolution.configInvalid).toBeNull();
    }
  });

  it("读面抛错（旧 schema 无 budget_allocation / 缺 key）⇒ 不抛，两者都当缺失", async () => {
    const resolution = await resolveRunLimit(
      {
        query: jest.fn(async () => {
          throw new Error('relation "budget_allocation" does not exist');
        }),
        readConfig: jest.fn(async () => {
          throw new Error("CONFIG_ITEM_NOT_FOUND");
        }),
      },
      { runId: RUN },
    );
    expect(resolution).toMatchObject({ source: "none", limitMissing: true });
    expect(resolution.checkedSources).toHaveLength(2);
  });

  it("驱动元组形状（[rows, affected]）也能取到首行", async () => {
    const resolution = await resolveRunLimit(
      { query: queryOf([[runRow()], 1]) },
      { runId: RUN },
    );
    expect(resolution).toMatchObject({
      source: "run_allocation",
      limitRu: "10.0000",
    });
  });
});

describe("parseRunLimitConfigValue · 键值三态", () => {
  it("合法金额：数字字符串 / number / 前后空白 / 0 都归一成 numeric(18,4)", () => {
    expect(parseRunLimitConfigValue("40")).toEqual({ limitRu: "40.0000" });
    expect(parseRunLimitConfigValue(40)).toEqual({ limitRu: "40.0000" });
    expect(parseRunLimitConfigValue(" 7.5 ")).toEqual({ limitRu: "7.5000" });
    expect(parseRunLimitConfigValue("0")).toEqual({ limitRu: "0.0000" });
  });

  it("没配：null / undefined / 空串 ⇒ null（fail-open，不记 limit_invalid）", () => {
    expect(parseRunLimitConfigValue(null)).toBeNull();
    expect(parseRunLimitConfigValue(undefined)).toBeNull();
    expect(parseRunLimitConfigValue("")).toBeNull();
    expect(parseRunLimitConfigValue("   ")).toBeNull();
  });

  it("配错了：非数字 / 负值 / 科学计数法 / 对象 ⇒ invalid 且点名值", () => {
    expect(parseRunLimitConfigValue("abc")).toEqual({
      invalid: "值不是非负金额（numeric(18,4) 内）：abc",
    });
    // 负值不允许：负数上限会把每一次派生都判死，属配置事故而非额度策略。
    expect(parseRunLimitConfigValue("-5")).toMatchObject({
      invalid: expect.stringContaining("-5"),
    });
    expect(parseRunLimitConfigValue("1e3")).toMatchObject({
      invalid: expect.stringContaining("1e3"),
    });
    expect(parseRunLimitConfigValue({ a: 1 })).toMatchObject({
      invalid: expect.stringContaining("object"),
    });
  });

  it("超长值只留前缀（日志 / span 不被配置垃圾撑爆）", () => {
    const long = "9".repeat(40);
    const parsed = parseRunLimitConfigValue(long);
    expect(parsed && "invalid" in parsed ? parsed.invalid : "").toContain("…");
  });
});
