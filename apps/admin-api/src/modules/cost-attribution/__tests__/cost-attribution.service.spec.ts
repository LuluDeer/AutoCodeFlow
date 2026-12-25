import { CostAttributionService } from "../cost-attribution.service";

/**
 * 轻量冒烟单测（内存 DataSource 替身）：只验证归因链、定价快照降级、
 * 未计价不编造金额与 CSV 转义；不连真实 PG（属第 2 级验证）。
 */
function makeDataSource(
  opts: {
    missingTables?: string[];
    priceRows?: Record<string, unknown>[];
  } = {},
) {
  const missing = new Set(opts.missingTables ?? []);
  const query = jest.fn(
    async (sql: string, _params?: unknown[]): Promise<unknown> => {
      const failIfMissing = (table: string) => {
        if (missing.has(table))
          throw new Error(`relation "${table}" does not exist`);
      };
      if (sql.includes('FROM "llm_gateway_call_logs"')) {
        return [
          {
            apiKeyId: 1,
            modelResolved: "m-priced",
            promptTokens: 1_000_000,
            completionTokens: 500_000,
          },
          {
            apiKeyId: 2,
            modelResolved: "m-unpriced",
            promptTokens: 200,
            completionTokens: 100,
          },
        ];
      }
      if (sql.includes('FROM "api_keys"')) {
        failIfMissing("api_keys");
        return [
          { id: 1, userId: 7, name: "k1", agentRef: null },
          { id: 2, userId: 8, name: "k2", agentRef: null },
        ];
      }
      if (sql.includes('FROM "users"')) {
        failIfMissing("users");
        return [
          { id: 7, username: "alice" },
          { id: 8, username: "bob" },
        ];
      }
      if (sql.includes('FROM "projects"')) {
        failIfMissing("projects");
        return [{ id: "p-1", name: "Atlas" }];
      }
      if (sql.includes('FROM "project_members"')) {
        failIfMissing("project_members");
        return [{ projectId: "p-1", userId: 7 }];
      }
      if (sql.includes('FROM "tasks"')) {
        failIfMissing("tasks");
        return [{ ownerUserId: 8, projectId: "p-1" }];
      }
      if (sql.includes('FROM "model_prices"')) {
        failIfMissing("model_prices");
        return (
          opts.priceRows ?? [
            {
              model: "m-priced",
              inputMicroUsdPer1k: 3_000,
              outputMicroUsdPer1k: 6_000,
            },
          ]
        );
      }
      if (sql.includes('FROM "system_configs"')) return [];
      return [];
    },
  );
  return { query } as unknown as import("typeorm").DataSource;
}

describe("CostAttributionService", () => {
  it("按既有归属链归因到项目/团队/员工，bigint 算价且未计价记 0", async () => {
    const svc = new CostAttributionService(makeDataSource());
    const result = await svc.aggregate({
      groupBy: "project",
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({
      key: "p-1",
      label: "Atlas",
      calls: 2,
      promptTokens: 1_000_200,
      completionTokens: 500_100,
      costMicroUsd: "6000000",
      pricedCalls: 1,
      unpricedCalls: 1,
    });
    expect(result.summary).toEqual({
      totalCostMicroUsd: "6000000",
      totalCalls: 2,
      unpricedCalls: 1,
      unpricedCoverage: 0.5,
    });

    const byEmployee = await svc.aggregate({ groupBy: "employee" });
    expect(byEmployee.items.map((i) => i.label).sort()).toEqual([
      "alice",
      "bob",
    ]);
  });

  it("api_keys 缺失时安全降级按 apiKeyId 分组，不报错", async () => {
    const svc = new CostAttributionService(
      makeDataSource({ missingTables: ["api_keys"] }),
    );
    const result = await svc.aggregate({ groupBy: "team" });
    expect(result.items.map((i) => i.key).sort()).toEqual([
      "apiKey:1",
      "apiKey:2",
    ]);
    expect(result.summary.unpricedCalls).toBe(1);
  });

  it("model_prices 缺失时从系统配置降级，未命中单价绝不编造金额", async () => {
    const ds = {
      query: jest.fn(async (sql: string): Promise<unknown> => {
        if (sql.includes('FROM "llm_gateway_call_logs"')) {
          return [
            {
              apiKeyId: 1,
              modelResolved: "m-cfg",
              promptTokens: 2_000_000,
              completionTokens: 0,
            },
          ];
        }
        if (sql.includes('FROM "api_keys"')) return [{ id: 1, userId: 7 }];
        if (sql.includes('FROM "project_members"')) return [];
        if (sql.includes('FROM "tasks"')) return [];
        if (sql.includes('FROM "model_prices"'))
          throw new Error("relation does not exist");
        if (sql.includes('FROM "system_configs"')) {
          return [
            {
              key: "cost_attribution.model_prices",
              value: JSON.stringify({
                "m-cfg": {
                  inputMicroUsdPer1k: 1_250,
                  outputMicroUsdPer1k: 0,
                },
              }),
            },
          ];
        }
        return [];
      }),
    } as unknown as import("typeorm").DataSource;
    const result = await new CostAttributionService(ds).aggregate({
      groupBy: "project",
    });
    expect(result.items[0].label).toBe("无项目");
    expect(result.items[0].costMicroUsd).toBe("2500000");
    expect(result.items[0].pricedCalls).toBe(1);
  });

  it("CSV 输出带 UTF-8 BOM 且转义特殊字符，非法 groupBy 抛 400 分片码", async () => {
    const ds = {
      query: jest.fn(async (sql: string): Promise<unknown> => {
        if (sql.includes('FROM "llm_gateway_call_logs"')) {
          return [
            {
              apiKeyId: 1,
              modelResolved: "m-priced",
              promptTokens: 1_000_000,
              completionTokens: 0,
            },
          ];
        }
        if (sql.includes('FROM "api_keys"')) return [{ id: 1, userId: 7 }];
        if (sql.includes('FROM "projects"'))
          return [{ id: "p-1", name: '=HYPERLINK("x"),部门' }];
        if (sql.includes('FROM "project_members"'))
          return [{ projectId: "p-1", userId: 7 }];
        if (sql.includes('FROM "model_prices"')) {
          return [
            {
              model: "m-priced",
              inputMicroUsdPer1k: 1_000,
              outputMicroUsdPer1k: 0,
            },
          ];
        }
        return [];
      }),
    } as unknown as import("typeorm").DataSource;
    const svc = new CostAttributionService(ds);
    const csv = await svc.exportCsv({ groupBy: "project" });
    expect(csv.startsWith("\uFEFFkey,label,calls")).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""x""),部门"`);

    await expect(svc.aggregate({ groupBy: "bogus" })).rejects.toMatchObject({
      status: 400,
      response: { errorCode: "COST_ATTRIBUTION_INVALID_GROUP_BY" },
    });
  });
});
