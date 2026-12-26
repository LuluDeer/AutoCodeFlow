/**
 * W40-6 / X-23：写入时的查价口（AgentStepCostService）语义单测。
 *
 * 钉住五件事（都是「错一个就会静默错账」的判据）：
 *   ① 有单价 ⇒ 按 `ceil(tokens * 单价 / 1000)` 算出微美元整数；
 *   ② 复合键未命中 ⇒ 回落 `model` 单列（与 W16-2 同序）；
 *   ③ 无单价 ⇒ **null**（不是 0）——「不知道多少钱」与「不花钱」是两种事实；
 *   ④ 查价抛错 ⇒ 仍然 null 且**不外抛**（记账是旁路，不能打断步骤写入）；
 *   ⑤ 命中后 60 秒内同键复用缓存（长会话每步一次查价会成为新热路径）。
 *
 * 验收级别：单测 / 内存替身（假 DataSource 只返回固定行）。真 PG 上的
 * `model_prices` 读取与 bigint 字符串形态由迁移全量跑 + 既有真实 PG 用例覆盖，
 * 本文件不证明「库里真的这么返回」。
 */
import { AgentStepCostService } from "../agent-step-cost.service";

type Any = Record<string, any>;

const PRICE_SQL_HINT = 'FROM "model_prices"';

function makeService(
  handler: (sql: string, params: unknown[]) => Promise<unknown>,
): { svc: AgentStepCostService; query: jest.Mock } {
  const query = jest.fn(async (sql: string, params: unknown[]) =>
    handler(sql, params),
  );
  const svc = new AgentStepCostService({ query } as never);
  return { svc, query };
}

/** 只按「是否带 provider 谓词」分辨两条 SQL。 */
const isProviderQuery = (sql: string): boolean =>
  sql.includes(PRICE_SQL_HINT) && sql.includes('"provider" = $1');

describe("AgentStepCostService · 写入时查价（W40-6）", () => {
  it("有单价：ceil(tokens × 单价 / 1000) 逐方向取整后相加（微美元整数）", async () => {
    const { svc } = makeService(async () => [
      { inputMicroUsdPer1k: "2000", outputMicroUsdPer1k: "8000" },
    ]);
    // 1500 × 2000 / 1000 = 3000；500 × 8000 / 1000 = 4000
    await expect(
      svc.resolve({
        provider: "qwen",
        model: "qwen-vl-max",
        tokensIn: 1500,
        tokensOut: 500,
      }),
    ).resolves.toBe(7000);
  });

  it("向上取整（不是向下）：1 token × 1500 单价 = 2 微美元", async () => {
    const { svc } = makeService(async () => [
      { inputMicroUsdPer1k: "1500", outputMicroUsdPer1k: "1500" },
    ]);
    await expect(
      svc.resolve({
        provider: "p",
        model: "m",
        tokensIn: 1,
        tokensOut: 1,
      }),
    ).resolves.toBe(4);
    // 反证：向下取整会得到 0 —— 那正是「有 token 却没有成本」的假账。
  });

  it("复合键未命中 ⇒ 回落 model 单列（两条查询，结果取第二条）", async () => {
    const { svc, query } = makeService(async (sql) =>
      isProviderQuery(sql)
        ? []
        : [{ inputMicroUsdPer1k: "1000", outputMicroUsdPer1k: "1000" }],
    );
    await expect(
      svc.resolve({
        provider: "unknown-provider",
        model: "shared-model",
        tokensIn: 1000,
        tokensOut: 0,
      }),
    ).resolves.toBe(1000);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("无单价（两条查询都空）⇒ null，不是 0", async () => {
    const { svc } = makeService(async () => []);
    const out = await svc.resolve({
      provider: "qwen",
      model: "unpriced-model",
      tokensIn: 900,
      tokensOut: 900,
    });
    expect(out).toBeNull();
    expect(out).not.toBe(0);
  });

  it("model 缺失 ⇒ 直接 null 且零查询（没有模型就没有可查的价）", async () => {
    const { svc, query } = makeService(async () => []);
    await expect(
      svc.resolve({
        provider: "qwen",
        model: "   ",
        tokensIn: 1,
        tokensOut: 1,
      }),
    ).resolves.toBeNull();
    expect(query).not.toHaveBeenCalled();
  });

  it("查价抛错 ⇒ null 且不外抛（记账失败不得打断步骤写入）", async () => {
    const { svc } = makeService(async () => {
      throw Object.assign(new Error('relation "model_prices" does not exist'), {
        code: "42P01",
      });
    });
    const warn = jest
      .spyOn((svc as Any).logger, "warn")
      .mockImplementation(() => undefined);

    await expect(
      svc.resolve({
        provider: "qwen",
        model: "qwen-vl-max",
        tokensIn: 10,
        tokensOut: 10,
      }),
    ).resolves.toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    // 报错文本带 model 与原始 message（可归因），但不该是「静默」。
    expect(String(warn.mock.calls[0][0])).toContain("qwen-vl-max");
    expect(String(warn.mock.calls[0][0])).toContain("model_prices");
    warn.mockRestore();
  });

  it("单价非法（非数字）⇒ 视为查无此价 ⇒ null", async () => {
    const { svc } = makeService(async () => [
      { inputMicroUsdPer1k: "abc", outputMicroUsdPer1k: "8000" },
    ]);
    await expect(
      svc.resolve({
        provider: "qwen",
        model: "qwen-vl-max",
        tokensIn: 10,
        tokensOut: 10,
      }),
    ).resolves.toBeNull();
  });

  it("命中后复用缓存：同 (provider, model) 连续两次只查一次库", async () => {
    const { svc, query } = makeService(async () => [
      { inputMicroUsdPer1k: "1000", outputMicroUsdPer1k: "0" },
    ]);
    const input = {
      provider: "qwen",
      model: "qwen-vl-max",
      tokensIn: 1000,
      tokensOut: 0,
    };
    await svc.resolve(input);
    await svc.resolve(input);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("换 model 立刻重新查价（缓存键含 model，不是「一次查价用到进程结束」）", async () => {
    const { svc, query } = makeService(async () => [
      { inputMicroUsdPer1k: "1000", outputMicroUsdPer1k: "0" },
    ]);
    await svc.resolve({
      provider: "qwen",
      model: "model-a",
      tokensIn: 1000,
      tokensOut: 0,
    });
    await svc.resolve({
      provider: "qwen",
      model: "model-b",
      tokensIn: 1000,
      tokensOut: 0,
    });
    expect(query).toHaveBeenCalledTimes(2);
  });
});
