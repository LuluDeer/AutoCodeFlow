import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import { LlmGatewayRoutingVariant as Variant } from "../entities/llm-gateway-routing-variant.entity";
import { resolveAliasChain } from "../llm-gateway-alias";
import type { LlmGatewayAliasService as Aliases } from "../llm-gateway-alias.service";
import { LlmGatewayRoutingVariantsService as Service } from "../llm-gateway-routing-variants.service";

type Dependencies = ConstructorParameters<typeof Service>;
type Entry = Pick<Variant, "alias" | "model" | "weight" | "enabled">;
const date = new Date("2026-02-01T00:00:00Z");
const aliases = {
  fast: { providerId: "p", model: "base" },
  alt: { providerId: "q", model: "v2" },
};

function setup(models: string[] = [], transactional = true) {
  const timestamps = { createdAt: date, updatedAt: date };
  const row = (v: Entry): Variant => ({ ...v, id: v.model, ...timestamps });
  let rows = models.map((model) =>
    row({ alias: "fast", model, weight: 100, enabled: true }),
  );
  const find = jest.fn(async () => rows);
  const remove = (where: Pick<Entry, "alias">) => {
    rows = rows.filter((r) => r.alias !== where.alias);
  };
  const tx = {
    delete: jest.fn((_: typeof Variant, where: Pick<Entry, "alias">) =>
      remove(where),
    ),
    insert: jest.fn((_: typeof Variant, data: Entry[]) => {
      rows.push(...data.map(row));
    }),
  };
  const transaction = jest.fn((work: (manager: typeof tx) => Promise<void>) =>
    work(tx),
  );
  const repo = {
    find,
    manager: transactional ? { transaction } : undefined,
    delete: remove,
    create: row,
    save: (value: Variant) => rows.push(value),
  };
  const query = jest.fn<Promise<unknown>, [string, unknown[]]>();
  const resolve = jest.fn(async (name: string) =>
    resolveAliasChain(aliases, name),
  );
  const aliasService: Pick<Aliases, "resolve" | "getAliasesView"> = {
    resolve,
    getAliasesView: async () => aliases,
  };
  const log = jest.fn<Promise<void>, [AuditLogPayload]>();
  const audit: Pick<AuditService, "log"> = { log };
  const service = new Service(
    repo as unknown as Dependencies[0],
    { query } as unknown as Dependencies[1],
    aliasService as Aliases,
    transactional ? (audit as AuditService) : null,
  );
  return { service, transaction, tx, find, query, resolve, log };
}

describe("LlmGatewayRoutingVariantsService", () => {
  it.each([
    ["q/family/model", "q", "family/model"],
    ["alt", "q", "v2"],
    ["plain", "p", "plain"],
  ])(
    "变体 %s 解析后保留原请求别名与选中标识",
    async (variant, providerId, model) => {
      const { service, resolve } = setup([variant]);
      await expect(service.resolveRequest("fast", 1, null)).resolves.toEqual({
        aliasKey: "fast",
        providerId,
        model,
        routingVariant: variant,
        routingReason: "single",
      });
      if (variant.includes("/")) expect(resolve).toHaveBeenCalledTimes(1);
    },
  );

  it("二次解析失败沿用原供应商，变体表故障则直接走原别名", async () => {
    const { service, resolve, find } = setup(["alt"]);
    const base = { ...aliases.fast, aliasKey: "fast" };
    resolve
      .mockResolvedValueOnce(base)
      .mockRejectedValueOnce(new Error("cycle"));
    await expect(service.resolveRequest("fast", 1, null)).resolves.toEqual({
      ...base,
      model: "alt",
      routingVariant: "alt",
      routingReason: "single",
    });
    find.mockRejectedValueOnce(new Error("offline"));
    await expect(service.resolveRequest("fast", 1, null)).resolves.toEqual({
      ...base,
      routingVariant: null,
      routingReason: "single",
    });
  });

  it.each([" ", "a".repeat(129), "toString"])(
    "拒绝非法或未配置别名 %s，不改库",
    async (alias) => {
      const { service, transaction } = setup();
      await expect(service.replaceVariants(alias, [])).rejects.toMatchObject({
        errorCode: "MODEL_ROUTING_ALIAS_NOT_FOUND",
      });
      expect(transaction).not.toHaveBeenCalled();
    },
  );

  it("按别名整组替换，审计失败仍返回新配置；清空时不插入空行", async () => {
    const { service, tx, log } = setup(["old"]);
    const actor = { userId: 7, username: "admin", ip: "127.0.0.1" };
    const variant = { model: "new", weight: 75, enabled: true };
    log.mockRejectedValueOnce(new Error("offline"));
    const result = await service.replaceVariants(
      " fast ",
      [{ model: " new ", weight: 75, extra: "omit" }],
      actor,
    );
    expect(tx.delete).toHaveBeenCalledWith(Variant, { alias: "fast" });
    expect(tx.insert).toHaveBeenCalledWith(Variant, [
      { alias: "fast", ...variant },
    ]);
    expect(log).toHaveBeenCalledWith({
      ...actor,
      action: "llm_gateway.routing_variants_upsert",
      resource: "llm_gateway_routing_variant",
      resourceId: "fast",
      detail: { alias: "fast", totalWeight: 75, variants: [variant] },
    });
    const iso = date.toISOString();
    const saved = { ...variant, alias: "fast", id: "new" };
    expect(result).toEqual({
      alias: "fast",
      totalWeight: 75,
      variants: [{ ...saved, createdAt: iso, updatedAt: iso }],
    });
    await expect(service.replaceVariants("fast", [])).resolves.toEqual({
      alias: "fast",
      totalWeight: 0,
      variants: [],
    });
    expect(tx.insert).toHaveBeenCalledTimes(1);
  });

  it("无事务管理器时逐条保存，回读保留禁用项", async () => {
    const { service } = setup(["old"], false);
    const variants = [
      { model: "a", weight: 10, enabled: false },
      { model: "b", weight: 90, enabled: true },
    ];
    await service.replaceVariants("fast", variants);
    await expect(service.getVariants(" fast ")).resolves.toMatchObject({
      alias: "fast",
      totalWeight: 100,
      variants,
    });
  });

  it("事务失败向上传递，不留成功审计", async () => {
    const { service, transaction, log } = setup();
    const error = new Error("commit failed");
    transaction.mockRejectedValueOnce(error);
    await expect(service.replaceVariants("fast", [])).rejects.toBe(error);
    expect(log).not.toHaveBeenCalled();
  });

  it("按别名统计转换数值并四舍五入，已调用项不重复、未调用项补零", async () => {
    const { service, query } = setup(["a", "b"]);
    const usage = {
      promptTokens: "4",
      completionTokens: "7",
      costMicroUsd: "150",
    };
    const counts = { variant: "a", calls: "3", errors: "2" };
    query.mockResolvedValueOnce([
      { ...counts, ...usage, lastCalledAt: date, avgLatencyMs: "20" },
    ]);
    await expect(service.getStats(" fast ")).resolves.toEqual([
      {
        variant: "a",
        calls: 3,
        errors: 2,
        errorRate: 0.6667,
        lastCalledAt: date.toISOString(),
        avgLatencyMs: 20,
        promptTokens: 4,
        completionTokens: 7,
        costMicroUsd: 150,
      },
      {
        variant: "b",
        calls: 0,
        errors: 0,
        errorRate: 0,
        lastCalledAt: null,
        avgLatencyMs: 0,
        promptTokens: 0,
        completionTokens: 0,
        costMicroUsd: 0,
      },
    ]);
    expect(query).toHaveBeenCalledWith(expect.any(String), ["fast"]);
  });

  it("全局统计不补配置，缺失计数不产生 NaN", async () => {
    const { service, query, find } = setup();
    query.mockResolvedValueOnce([{ variant: "old", lastCalledAt: null }]);
    await expect(service.getStats(" ")).resolves.toMatchObject([
      { variant: "old", calls: 0, errors: 0, errorRate: 0, lastCalledAt: null },
    ]);
    expect(query).toHaveBeenCalledWith(expect.any(String), [null]);
    expect(find).not.toHaveBeenCalled();
  });

  it("PERF-04：readRecentLatencyMetrics 30s TTL 缓存 + in-flight 合流，失败不污染缓存", async () => {
    let now = 1_700_000_000_000;
    const nowSpy = jest.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const { service, query } = setup(["a"]);
      let resolveFirst!: (rows: unknown[]) => void;
      query.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      );

      // 1. 并发 4 次冷启动请求合流为 1 次 DB 扫描
      const inflight = [
        service.readRecentLatencyMetrics(),
        service.readRecentLatencyMetrics(),
        service.readRecentLatencyMetrics(),
        service.readRecentLatencyMetrics(),
      ];
      resolveFirst([
        {
          variant: "openai/gpt-4o-mini",
          modelResolved: "gpt-4o-mini",
          calls: 10,
          errors: 1,
          avgOkLatencyMs: 240,
          avgLatencyMs: 260,
        },
      ]);
      const results = await Promise.all(inflight);
      expect(query).toHaveBeenCalledTimes(1);
      for (const m of results) {
        expect(m.get("openai/gpt-4o-mini")).toMatchObject({
          calls: 10,
          errors: 1,
          avgLatencyMs: 240,
        });
      }

      // 2. 30s 内再次读取直接命中缓存，不打库
      now += 15_000;
      await service.readRecentLatencyMetrics();
      expect(query).toHaveBeenCalledTimes(1);

      // 3. 超过 30s 后过期；若本次查库失败则 fail-open 且不污染缓存，下次立即重查
      now += 15_001;
      query.mockRejectedValueOnce(new Error("db timeout"));
      const fallback = await service.readRecentLatencyMetrics();
      expect(fallback.size).toBe(0);
      expect(query).toHaveBeenCalledTimes(2);

      query.mockResolvedValueOnce([
        {
          variant: "openai/gpt-4o-mini",
          modelResolved: "gpt-4o-mini",
          calls: 20,
          errors: 0,
          avgOkLatencyMs: 180,
          avgLatencyMs: 180,
        },
      ]);
      const recovered = await service.readRecentLatencyMetrics();
      expect(query).toHaveBeenCalledTimes(3);
      expect(recovered.get("openai/gpt-4o-mini")?.avgLatencyMs).toBe(180);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
