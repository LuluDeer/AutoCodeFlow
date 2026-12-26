import { CostAttributionService } from "../cost-attribution.service";
import {
  CostAttributionSnapshotService,
  periodMonthWindow,
  previousPeriodMonth,
} from "../cost-attribution-snapshot.service";
import {
  loadModelPriceRows,
  lookupModelPrice,
} from "../cost-attribution.pricing";

/**
 * 轻量单测（内存 DataSource 替身，AGENTS §4.4 第 2 级）：
 * 验证 D-1（真实部门维度 + 多项目 1/N 等分）、D-2（Agent 步骤成本并排对账）、
 * D-3（点时定价 + amountIsLowerBound + 月度冻结快照与 Leader 门禁）及 CSV 转义。
 */
function makeDataSource(
  opts: {
    missingTables?: string[];
    priceRows?: Record<string, unknown>[];
    logs?: Record<string, unknown>[];
    users?: Record<string, unknown>[];
    members?: Record<string, unknown>[];
    projects?: Record<string, unknown>[];
    agentStepRows?: Record<string, unknown>[];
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
        return (
          opts.logs ?? [
            {
              apiKeyId: 1,
              modelResolved: "m-priced",
              promptTokens: 1_000_000,
              completionTokens: 500_000,
              createdAt: "2026-12-15T10:00:00Z",
            },
            {
              apiKeyId: 2,
              modelResolved: "m-unpriced",
              promptTokens: 200,
              completionTokens: 100,
              createdAt: "2026-12-15T11:00:00Z",
            },
          ]
        );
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
        return (
          opts.users ?? [
            { id: 7, username: "alice", department: " 平台工程部 " },
            { id: 8, username: "bob", department: null },
          ]
        );
      }
      if (sql.includes('FROM "projects"')) {
        failIfMissing("projects");
        return (
          opts.projects ?? [
            { id: "p-1", name: "Atlas" },
            { id: "p-2", name: "Beacon" },
            { id: "p-3", name: "Comet" },
          ]
        );
      }
      if (sql.includes('FROM "project_members"')) {
        failIfMissing("project_members");
        return opts.members ?? [{ projectId: "p-1", userId: 7 }];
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
              effectiveFrom: "2026-12-01T00:00:00Z",
            },
          ]
        );
      }
      if (sql.includes('FROM "agent_steps"')) {
        failIfMissing("agent_steps");
        return opts.agentStepRows ?? [];
      }
      if (sql.includes('FROM "system_configs"')) return [];
      return [];
    },
  );
  return { query } as unknown as import("typeorm").DataSource;
}

describe("CostAttributionService", () => {
  it("按项目/部门/员工归因，bigint 算价且暴露 amountIsLowerBound", async () => {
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
      amountIsLowerBound: true,
    });

    // D-1：team 按 users.department 归因（trim 归一化，缺失落 team:unassigned / 未分组）
    const byTeam = await svc.aggregate({ groupBy: "team" });
    expect(byTeam.items).toEqual([
      expect.objectContaining({
        key: "team:平台工程部",
        label: "平台工程部",
        costMicroUsd: "6000000",
        calls: 1,
      }),
      expect.objectContaining({
        key: "team:unassigned",
        label: "未分组",
        costMicroUsd: "0",
        calls: 1,
        unpricedCalls: 1,
      }),
    ]);

    const byEmployee = await svc.aggregate({ groupBy: "employee" });
    expect(byEmployee.items.map((i) => i.label).sort()).toEqual([
      "alice",
      "bob",
    ]);
  });

  it("D-1：用户属于 N > 1 个项目时按 1/N 等额拆分成本与 token（总量守恒）", async () => {
    const ds = makeDataSource({
      logs: [
        {
          apiKeyId: 1,
          modelResolved: "m-priced",
          promptTokens: 1_000,
          completionTokens: 100,
          createdAt: "2026-12-15T10:00:00Z",
        },
      ],
      members: [
        { projectId: "p-1", userId: 7 },
        { projectId: "p-2", userId: 7 },
        { projectId: "p-3", userId: 7 },
      ],
      priceRows: [
        {
          model: "m-priced",
          inputMicroUsdPer1k: 1_000,
          outputMicroUsdPer1k: 1_000,
          effectiveFrom: "2026-12-01T00:00:00Z",
        },
      ],
    });
    // 单次调用成本 = 1000 + 100 = 1100 microUsd；拆给 3 个项目 → 367, 367, 366（总和 1100）
    const svc = new CostAttributionService(ds);
    const res = await svc.aggregate({ groupBy: "project" });
    expect(res.total).toBe(3);
    const byKey = new Map(res.items.map((i) => [i.key, i]));
    expect(byKey.get("p-1")?.costMicroUsd).toBe("367");
    expect(byKey.get("p-2")?.costMicroUsd).toBe("367");
    expect(byKey.get("p-3")?.costMicroUsd).toBe("366");
    expect(byKey.get("p-1")?.promptTokens).toBe(334);
    expect(byKey.get("p-2")?.promptTokens).toBe(333);
    expect(byKey.get("p-3")?.promptTokens).toBe(333);
    expect(res.summary).toEqual({
      totalCostMicroUsd: "1100",
      totalCalls: 1,
      unpricedCalls: 0,
      unpricedCoverage: 0,
      amountIsLowerBound: false,
    });
  });

  it("D-2：source=both 并排返回 Agent 步骤成本与对账差额；agent_steps 缺失时 fail-open 为 0", async () => {
    const ds = makeDataSource({
      agentStepRows: [
        {
          costMicroUsd: "4500000",
          tokensIn: 800_000,
          tokensOut: 400_000,
          createdBy: "user:alice",
          scopeJson: { projectId: "p-1" },
          contextJson: null,
        },
        {
          costMicroUsd: "500000",
          tokensIn: 100_000,
          tokensOut: 50_000,
          createdBy: "user:bob",
          scopeJson: { projectId: "p-2" },
          contextJson: null,
        },
      ],
    });
    const svc = new CostAttributionService(ds);
    const both = await svc.aggregate({ groupBy: "project", source: "both" });
    expect(both.total).toBe(2);
    const p1 = both.items.find((i) => i.key === "p-1");
    expect(p1).toMatchObject({
      costMicroUsd: "6000000",
      agentStepCostMicroUsd: "4500000",
      agentStepCostUsd: 4.5,
      reconciliationDeltaMicroUsd: "1500000",
      reconciliationDeltaUsd: 1.5,
      agentStepCount: 1,
    });
    const p2 = both.items.find((i) => i.key === "p-2");
    expect(p2).toMatchObject({
      costMicroUsd: "0",
      agentStepCostMicroUsd: "500000",
      agentStepCostUsd: 0.5,
      reconciliationDeltaMicroUsd: "-500000",
      reconciliationDeltaUsd: -0.5,
    });
    expect(both.summary).toMatchObject({
      totalCostMicroUsd: "6000000",
      totalAgentStepCostMicroUsd: "5000000",
      agentStepCostUsd: 5,
      reconciliationDeltaMicroUsd: "1000000",
      reconciliationDeltaUsd: 1,
      amountIsLowerBound: true,
    });

    // fail-open：agent_steps 不存在时仍正常返回，步骤成本归 0
    const degraded = await new CostAttributionService(
      makeDataSource({ missingTables: ["agent_steps"] }),
    ).aggregate({ groupBy: "project", source: "both" });
    expect(degraded.summary.totalAgentStepCostMicroUsd).toBe("0");
    expect(degraded.summary.reconciliationDeltaMicroUsd).toBe("6000000");
  });

  it("D-3：点时定价按调用 createdAt 选 effectiveFrom <= at 最新价，早于全部版本回落最旧价", async () => {
    const book = loadModelPriceRows([
      {
        provider: "openai",
        model: "gpt-4o",
        inputMicroUsdPer1k: 5_000,
        outputMicroUsdPer1k: 15_000,
        effectiveFrom: "2026-06-01T00:00:00Z",
      },
      {
        provider: "openai",
        model: "gpt-4o",
        inputMicroUsdPer1k: 2_500,
        outputMicroUsdPer1k: 10_000,
        effectiveFrom: "2026-01-01T00:00:00Z",
      },
    ]);

    // 缺省 at → 最新单价（5_000）
    expect(lookupModelPrice(book, "openai/gpt-4o")?.inputMicroUsdPer1k).toBe(
      5_000n,
    );
    // 2026-03-15 → 命中 2026-01-01 版本（2_500）
    expect(
      lookupModelPrice(book, "openai/gpt-4o", new Date("2026-03-15T00:00:00Z"))
        ?.inputMicroUsdPer1k,
    ).toBe(2_500n);
    // 2026-07-01 → 命中 2026-06-01 版本（5_000）
    expect(
      lookupModelPrice(book, "openai/gpt-4o", new Date("2026-07-01T00:00:00Z"))
        ?.inputMicroUsdPer1k,
    ).toBe(5_000n);
    // 2025-11-01（早于全部单价）→ 回落最旧版本（2_500）
    expect(
      lookupModelPrice(book, "openai/gpt-4o", new Date("2025-11-01T00:00:00Z"))
        ?.inputMicroUsdPer1k,
    ).toBe(2_500n);

    // 端到端集成到 CostAttributionService：同模型两条不同时间调用按各自生效单价计费
    const ds = makeDataSource({
      logs: [
        {
          apiKeyId: 1,
          modelResolved: "openai/gpt-4o",
          promptTokens: 1_000,
          completionTokens: 0,
          createdAt: "2026-03-15T00:00:00Z",
        },
        {
          apiKeyId: 1,
          modelResolved: "openai/gpt-4o",
          promptTokens: 1_000,
          completionTokens: 0,
          createdAt: "2026-07-01T00:00:00Z",
        },
      ],
      priceRows: [
        {
          provider: "openai",
          model: "gpt-4o",
          inputMicroUsdPer1k: 5_000,
          outputMicroUsdPer1k: 15_000,
          effectiveFrom: "2026-06-01T00:00:00Z",
        },
        {
          provider: "openai",
          model: "gpt-4o",
          inputMicroUsdPer1k: 2_500,
          outputMicroUsdPer1k: 10_000,
          effectiveFrom: "2026-01-01T00:00:00Z",
        },
      ],
    });
    const res = await new CostAttributionService(ds).aggregate({
      groupBy: "employee",
      from: "2026-01-01",
      to: "2026-12-31",
    });
    expect(res.summary.totalCostMicroUsd).toBe("7500");
    expect(res.summary.amountIsLowerBound).toBe(false);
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
    expect(result.summary.amountIsLowerBound).toBe(true);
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
    expect(result.summary.amountIsLowerBound).toBe(false);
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

  describe("PERF-01 查询与内存优化", () => {
    it("team / employee 维度跳过 projects / project_members / tasks；project 维度 tasks 用 DISTINCT 且无序行仍确定性等分", async () => {
      const dsTeam = makeDataSource();
      const queryTeam = dsTeam.query as unknown as jest.Mock;
      await new CostAttributionService(dsTeam).aggregate({ groupBy: "team" });
      const teamSqls = queryTeam.mock.calls.map(([s]: [string]) => s);
      expect(teamSqls.some((s) => s.includes('FROM "projects"'))).toBe(false);
      expect(teamSqls.some((s) => s.includes('FROM "project_members"'))).toBe(
        false,
      );
      expect(teamSqls.some((s) => s.includes('FROM "tasks"'))).toBe(false);

      const dsEmp = makeDataSource();
      const queryEmp = dsEmp.query as unknown as jest.Mock;
      await new CostAttributionService(dsEmp).aggregate({
        groupBy: "employee",
      });
      const empSqls = queryEmp.mock.calls.map(([s]: [string]) => s);
      expect(empSqls.some((s) => s.includes('FROM "projects"'))).toBe(false);
      expect(empSqls.some((s) => s.includes('FROM "project_members"'))).toBe(
        false,
      );
      expect(empSqls.some((s) => s.includes('FROM "tasks"'))).toBe(false);

      // project 维度：tasks 使用 SELECT DISTINCT 且不带 ORDER BY，内存确定性排序保证余数分配稳定
      const queryProj = jest.fn(async (sql: string): Promise<unknown> => {
        if (sql.includes('FROM "llm_gateway_call_logs"')) {
          return [
            {
              apiKeyId: 1,
              modelResolved: "m-priced",
              promptTokens: 1_000,
              completionTokens: 100,
              createdAt: "2026-12-15T10:00:00Z",
            },
          ];
        }
        if (sql.includes('FROM "api_keys"')) return [{ id: 1, userId: 7 }];
        if (sql.includes('FROM "users"')) return [{ id: 7, username: "alice" }];
        if (sql.includes('FROM "projects"')) {
          return [
            { id: "p-1", name: "Atlas" },
            { id: "p-2", name: "Beacon" },
            { id: "p-3", name: "Comet" },
          ];
        }
        if (sql.includes('FROM "project_members"')) return [];
        if (sql.includes('FROM "tasks"')) {
          // 刻意乱序返回，验证内存排序后的确定性余数分配
          return [
            { ownerUserId: 7, projectId: "p-3" },
            { ownerUserId: 7, projectId: "p-1" },
            { ownerUserId: 7, projectId: "p-2" },
          ];
        }
        if (sql.includes('FROM "model_prices"')) {
          return [
            {
              model: "m-priced",
              inputMicroUsdPer1k: 1_000,
              outputMicroUsdPer1k: 1_000,
              effectiveFrom: "2026-12-01T00:00:00Z",
            },
          ];
        }
        return [];
      });
      const res = await new CostAttributionService({
        query: queryProj,
      } as unknown as import("typeorm").DataSource).aggregate({
        groupBy: "project",
      });
      const tasksSql = queryProj.mock.calls
        .map(([s]: [string]) => s)
        .find((s) => s.includes('FROM "tasks"'));
      expect(tasksSql).toContain('SELECT DISTINCT "ownerUserId", "projectId"');
      expect(tasksSql).not.toContain("ORDER BY");
      const byKey = new Map(res.items.map((i) => [i.key, i]));
      expect(byKey.get("p-1")?.costMicroUsd).toBe("367");
      expect(byKey.get("p-2")?.costMicroUsd).toBe("367");
      expect(byKey.get("p-3")?.costMicroUsd).toBe("366");
    });

    it("source=both 时 agent_steps 与 llm_gateway_call_logs 并行执行", async () => {
      let agentStepsStarted = false;
      let logsStartedBeforeStepsSettled = false;
      let releaseSteps!: () => void;
      const stepsGate = new Promise<void>((resolve) => {
        releaseSteps = resolve;
      });

      const query = jest.fn(async (sql: string): Promise<unknown> => {
        if (sql.includes('FROM "agent_steps"')) {
          agentStepsStarted = true;
          await stepsGate;
          return [
            {
              costMicroUsd: "3000",
              tokensIn: 500,
              tokensOut: 100,
              stepCount: 2,
              createdBy: "user:alice",
            },
          ];
        }
        if (sql.includes('FROM "llm_gateway_call_logs"')) {
          // 此时 agent_steps 尚未 resolve，证明两条主查询真正并行而非串行等待
          logsStartedBeforeStepsSettled = agentStepsStarted;
          releaseSteps();
          return [
            {
              apiKeyId: 1,
              callCount: 1,
              pricedCalls: 1,
              unpricedCalls: 0,
              promptTokens: 1_000,
              completionTokens: 200,
              cachedInputTokens: 0,
              cacheWriteTokens: 0,
              costMicroUsd: "5000",
              cacheSavingsMicroUsd: "0",
            },
          ];
        }
        if (sql.includes('FROM "api_keys"')) return [{ id: 1, userId: 7 }];
        if (sql.includes('FROM "users"')) {
          return [{ id: 7, username: "alice", department: "平台" }];
        }
        if (sql.includes('FROM "model_prices"')) {
          return [
            {
              model: "m-priced",
              inputMicroUsdPer1k: 1_000,
              outputMicroUsdPer1k: 1_000,
              effectiveFrom: "2026-12-01T00:00:00Z",
            },
          ];
        }
        return [];
      });

      const res = await new CostAttributionService({
        query,
      } as unknown as import("typeorm").DataSource).aggregate({
        groupBy: "team",
        source: "both",
        from: "2026-12-01",
        to: "2026-12-31",
      });

      expect(logsStartedBeforeStepsSettled).toBe(true);
      expect(res.summary).toMatchObject({
        totalCostMicroUsd: "5000",
        totalAgentStepCostMicroUsd: "3000",
        reconciliationDeltaMicroUsd: "2000",
      });
      expect(res.items[0]).toMatchObject({
        key: "team:平台",
        calls: 1,
        costMicroUsd: "5000",
        agentStepCostMicroUsd: "3000",
        agentStepCount: 2,
      });
    });

    it("无阶梯价走 SQL 聚合路径（含多时间切片与大额 bigint/缓存节省）；存在窗内阶梯价自动切换有界分批流式路径", async () => {
      // 1) 无阶梯价 + 窗内存在 2 个单价版本 → 走多切片 SQL 聚合路径
      const multiSliceQuery = jest.fn(
        async (sql: string, _params?: unknown[]): Promise<unknown> => {
          if (sql.includes('FROM "llm_gateway_call_logs"')) {
            return [
              {
                apiKeyId: 1,
                callCount: 2,
                pricedCalls: 2,
                unpricedCalls: 0,
                promptTokens: 100_000,
                completionTokens: 2_000,
                cachedInputTokens: 80_000,
                cacheWriteTokens: 0,
                costMicroUsd: "9200000000000114000",
                cacheSavingsMicroUsd: "216000",
              },
            ];
          }
          if (sql.includes('FROM "api_keys"')) return [{ id: 1, userId: 7 }];
          if (sql.includes('FROM "users"'))
            return [{ id: 7, username: "alice" }];
          if (sql.includes('FROM "model_prices"')) {
            return [
              {
                provider: "openai",
                model: "gpt-4o",
                inputMicroUsdPer1k: 5_000,
                outputMicroUsdPer1k: 15_000,
                effectiveFrom: "2026-06-01T00:00:00Z",
              },
              {
                provider: "openai",
                model: "gpt-4o",
                inputMicroUsdPer1k: 2_500,
                outputMicroUsdPer1k: 10_000,
                effectiveFrom: "2026-01-01T00:00:00Z",
              },
            ];
          }
          return [];
        },
      );
      const aggRes = await new CostAttributionService({
        query: multiSliceQuery,
      } as unknown as import("typeorm").DataSource).aggregate({
        groupBy: "employee",
        from: "2026-01-01",
        to: "2026-12-31",
      });
      const logCall = multiSliceQuery.mock.calls.find(([s]) =>
        s.includes('FROM "llm_gateway_call_logs"'),
      );
      expect(logCall?.[0]).toContain('GROUP BY "apiKeyId"');
      expect(logCall?.[0]).toContain("slices(slice_idx, from_ts, to_ts");
      expect(aggRes.summary).toEqual({
        totalCostMicroUsd: "9200000000000114000",
        totalCalls: 2,
        unpricedCalls: 0,
        unpricedCoverage: 0,
        amountIsLowerBound: false,
        cachedInputTokens: 80_000,
        cacheHitRate: 0.8,
        cacheSavingsMicroUsd: "216000",
      });

      // 2) 窗内生效价格含 tieredPricing → 自动回落有界分批逐行路径并精确算阶梯价
      const tieredQuery = jest.fn(async (sql: string): Promise<unknown> => {
        if (sql.includes('FROM "llm_gateway_call_logs"')) {
          return [
            {
              id: "log-1",
              apiKeyId: 1,
              modelResolved: "anthropic/claude-sonnet",
              promptTokens: 150_000,
              completionTokens: 1_000,
              cachedInputTokens: 0,
              cacheWriteTokens: 0,
              createdAt: "2026-12-15T10:00:00Z",
            },
          ];
        }
        if (sql.includes('FROM "api_keys"')) return [{ id: 1, userId: 7 }];
        if (sql.includes('FROM "users"')) return [{ id: 7, username: "alice" }];
        if (sql.includes('FROM "model_prices"')) {
          return [
            {
              provider: "anthropic",
              model: "claude-sonnet",
              inputMicroUsdPer1k: 3_000,
              outputMicroUsdPer1k: 15_000,
              tieredPricing: [
                {
                  minInputTokens: 128_000,
                  inputMicroUsdPer1k: 6_000,
                  outputMicroUsdPer1k: 22_500,
                },
              ],
              effectiveFrom: "2026-12-01T00:00:00Z",
            },
          ];
        }
        return [];
      });
      const tieredRes = await new CostAttributionService({
        query: tieredQuery,
      } as unknown as import("typeorm").DataSource).aggregate({
        groupBy: "employee",
        from: "2026-12-01",
        to: "2026-12-31",
      });
      const tieredLogSql = tieredQuery.mock.calls
        .map(([s]: [string]) => s)
        .find((s) => s.includes('FROM "llm_gateway_call_logs"'));
      expect(tieredLogSql).not.toContain('GROUP BY "apiKeyId"');
      expect(tieredLogSql).toContain("LIMIT $4");
      expect(tieredLogSql).not.toContain("reasoningTokens");
      // 150k >= 128k 命中二档：150*6000 + 1*22500 = 922_500
      expect(tieredRes.summary.totalCostMicroUsd).toBe("922500");
    });
  });
});

describe("CostAttributionSnapshotService", () => {
  it("账期辅助函数正确处理跨年与闰年月末", () => {
    expect(previousPeriodMonth(new Date("2026-01-01T03:00:00Z"))).toBe(
      "2025-12",
    );
    expect(previousPeriodMonth(new Date("2026-12-01T03:00:00Z"))).toBe(
      "2026-11",
    );
    expect(periodMonthWindow("2024-02")).toEqual({
      from: "2024-02-01T00:00:00.000Z",
      to: "2024-02-29T23:59:59.999Z",
    });
  });

  it("generateForMonth 写入三维度快照；非 Leader 跳过定时任务", async () => {
    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('INSERT INTO "cost_attribution_snapshots"')) {
        return [
          {
            id: `snap-${params?.[1]}`,
            periodMonth: params?.[0],
            groupBy: params?.[1],
            payload: JSON.parse(String(params?.[2])),
            amountIsLowerBound: params?.[3],
            createdAt: "2026-12-01T03:00:00.000Z",
          },
        ];
      }
      return [];
    });
    const ds = { query } as unknown as import("typeorm").DataSource;
    const attribution = new CostAttributionService(makeDataSource());

    // 非 Leader：handleMonthlySnapshot 直接跳过，不写库
    const nonLeaderGate = {
      isLeader: false,
    } as unknown as import("../../../common/leader-gate/leader-gate.service").LeaderGateService;
    const followerSvc = new CostAttributionSnapshotService(
      ds,
      attribution,
      nonLeaderGate,
    );
    await followerSvc.handleMonthlySnapshot();
    expect(query).not.toHaveBeenCalled();

    // 手工触发：生成 project / team / employee 三份快照
    const snaps = await followerSvc.generateForMonth("2026-12");
    expect(snaps.map((s) => s.groupBy)).toEqual([
      "project",
      "team",
      "employee",
    ]);
    expect(snaps.every((s) => s.amountIsLowerBound === true)).toBe(true);

    // 非法账期抛 400
    await expect(followerSvc.generateForMonth("2026-13")).rejects.toMatchObject(
      {
        status: 400,
        response: { errorCode: "COST_ATTRIBUTION_INVALID_RANGE" },
      },
    );
  });
});
