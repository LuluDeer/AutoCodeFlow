import { BadRequestException, NotFoundException } from "@nestjs/common";
import type { DataSource } from "typeorm";

import { AddBudgetForecastAlerts1790000000399 } from "../../../migrations/1790000000399-AddBudgetForecastAlerts";
import { UserRole } from "../../users/entities/user.entity";
import { BudgetForecastService } from "../budget-forecast.service";
import {
  buildDailySeriesWithForecast,
  computeBurnRateForecast,
  detectSpendSpike,
  matchAlertRuleForPool,
  normalizeThresholdsPct,
} from "../budget-forecast.util";
import { CostAttributionController } from "../cost-attribution.controller";

const RULE_GLOBAL_ID = "11111111-1111-4111-8111-111111111111";
const RULE_KEY_ID = "22222222-2222-4222-8222-222222222222";
const EMP_ID = "33333333-3333-4333-8333-333333333333";
const PROJ_ID = "44444444-4444-4444-8444-444444444444";

describe("budget-forecast.util（W46-3 纯函数引擎）", () => {
  const now = new Date("2026-12-16T00:00:00.000Z");
  const periodStart = new Date("2026-12-01T00:00:00.000Z");
  const periodEnd = new Date("2026-12-31T00:00:00.000Z");

  it("正常燃尽速度判定 ok 并正确估算期末消费与耗尽时间", () => {
    const res = computeBurnRateForecast({
      spent: 300,
      cap: 1000,
      periodStart,
      periodEnd,
      now,
      recentDailySeries: [
        { date: "2026-12-10", spend: 20 },
        { date: "2026-12-11", spend: 20 },
        { date: "2026-12-12", spend: 20 },
        { date: "2026-12-13", spend: 20 },
        { date: "2026-12-14", spend: 20 },
        { date: "2026-12-15", spend: 20 },
        { date: "2026-12-16", spend: 20 },
      ],
    });

    expect(res.utilizationPct).toBe(30);
    expect(res.periodElapsedPct).toBe(50);
    expect(res.burnRatePerDay).toBe(20);
    expect(res.projectedPeriodEndSpend).toBe(600);
    expect(res.riskLevel).toBe("ok");
    expect(res.projectedExhaustionAt).toBe("2027-01-20T00:00:00.000Z");
  });

  it("近 7 天序列缺失时回退周期内平均消费速度，并准确分级 watch / at_risk / over_pace", () => {
    const watch = computeBurnRateForecast({
      spent: 450,
      cap: 1000,
      periodStart,
      periodEnd,
      now,
    });
    expect(watch.burnRatePerDay).toBe(30);
    expect(watch.projectedPeriodEndSpend).toBe(900);
    expect(watch.riskLevel).toBe("watch");

    const atRisk = computeBurnRateForecast({
      spent: 540,
      cap: 1000,
      periodStart,
      periodEnd,
      now,
    });
    expect(atRisk.projectedPeriodEndSpend).toBe(1080);
    expect(atRisk.riskLevel).toBe("at_risk");

    const overPace = computeBurnRateForecast({
      spent: 650,
      cap: 1000,
      periodStart,
      periodEnd,
      now,
    });
    expect(overPace.projectedPeriodEndSpend).toBe(1300);
    expect(overPace.riskLevel).toBe("over_pace");
  });

  it("已超支或无界 total 周期下不产生 NaN/Infinity", () => {
    const exhausted = computeBurnRateForecast({
      spent: 1050,
      cap: 1000,
      periodStart: null,
      periodEnd: null,
      now,
    });
    expect(exhausted.utilizationPct).toBe(105);
    expect(exhausted.projectedExhaustionAt).toBe(now.toISOString());
    expect(exhausted.riskLevel).toBe("over_pace");

    const idle = computeBurnRateForecast({
      spent: 0,
      cap: 1000,
      periodStart,
      periodEnd,
      now,
    });
    expect(idle.burnRatePerDay).toBe(0);
    expect(idle.projectedExhaustionAt).toBeNull();
    expect(idle.riskLevel).toBe("ok");
  });

  it("detectSpendSpike 结合倍数与最低金额门限，零基线突发返回有限 ratio", () => {
    expect(
      detectSpendSpike({
        lastHourSpend: 5_000_000,
        avgHourlySpend7d: 1_000_000,
        multiplier: 3,
        minThreshold: 1_000_000,
      }),
    ).toMatchObject({ isSpike: true, ratio: 5 });

    // 低于 minThreshold 时即使 10 倍也不误报
    expect(
      detectSpendSpike({
        lastHourSpend: 500_000,
        avgHourlySpend7d: 50_000,
        multiplier: 3,
        minThreshold: 1_000_000,
      }),
    ).toMatchObject({ isSpike: false, ratio: 10 });

    // 零基线突发且达到门限
    const zeroBase = detectSpendSpike({
      lastHourSpend: 2_000_000,
      avgHourlySpend7d: 0,
      multiplier: 3,
      minThreshold: 1_000_000,
    });
    expect(zeroBase.isSpike).toBe(true);
    expect(Number.isFinite(zeroBase.ratio)).toBe(true);
  });

  it("buildDailySeriesWithForecast 零填充历史日序列并生成未来预测点", () => {
    const map = new Map<string, bigint>([
      ["2026-12-16", 7_000_000n],
      ["2026-12-15", 7_000_000n],
    ]);
    const built = buildDailySeriesWithForecast(map, 14, 7, now);
    expect(built.dailySeries).toHaveLength(14);
    expect(built.forecastPoints).toHaveLength(7);
    expect(built.avgDailyBurnMicroUsd).toBe("2000000");
    expect(built.forecastPoints[0]).toMatchObject({
      date: "2026-12-17",
      projectedMicroUsd: "2000000",
      projectedUsd: 2,
      isForecast: true,
    });
  });

  it("规则优先级精确对象 > 同域默认 > 全局兜底，阈值升序去重", () => {
    expect(normalizeThresholdsPct([90, 70, 90, 80])).toEqual([70, 80, 90]);
    const rules = [
      {
        id: RULE_GLOBAL_ID,
        scope: "global" as const,
        targetId: null,
        thresholdsPct: [70, 90],
        spikeMultiplier: 3,
        minSpikeMicroUsd: 1_000_000,
        enabled: true,
      },
      {
        id: RULE_KEY_ID,
        scope: "api_key" as const,
        targetId: "42",
        thresholdsPct: [80, 95],
        spikeMultiplier: 4,
        minSpikeMicroUsd: 2_000_000,
        enabled: true,
      },
    ];
    expect(matchAlertRuleForPool(rules, "api_key", "42")?.id).toBe(RULE_KEY_ID);
    expect(matchAlertRuleForPool(rules, "api_key", "99")?.id).toBe(
      RULE_GLOBAL_ID,
    );
  });
});

describe("BudgetForecastService & CostAttributionController（W46-3）", () => {
  function makeFixture() {
    const now = new Date("2026-12-16T10:00:00.000Z");
    const deliveries = new Map<string, { id: string; deliveredAt: string }>();
    let seq = 1;

    const rulesRows = [
      {
        id: RULE_GLOBAL_ID,
        scope: "global",
        target_id: null,
        thresholds_pct: [70, 90],
        spike_multiplier: "3.00",
        min_spike_micro_usd: "1000000",
        enabled: true,
        updated_by: 1,
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:00:00.000Z",
      },
    ];

    const query = jest.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('DELETE FROM "budget_alert_rules"')) {
        return params[0] === RULE_KEY_ID ? [{ id: RULE_KEY_ID }] : [];
      }
      if (sql.includes('FROM "budget_alert_rules"')) {
        return rulesRows;
      }
      if (sql.includes('INSERT INTO "budget_alert_rules"')) {
        return [
          {
            id: RULE_KEY_ID,
            scope: params[0],
            target_id: params[1],
            thresholds_pct: JSON.parse(String(params[2])),
            spike_multiplier: params[3],
            min_spike_micro_usd: params[4],
            enabled: params[5],
            updated_by: params[6],
            created_at: now.toISOString(),
            updated_at: now.toISOString(),
          },
        ];
      }
      if (sql.includes('FROM "llm_gateway_key_policies"')) {
        return [
          {
            apiKeyId: 10,
            spendCapPeriod: "month",
            spendCapMicroUsd: "10000000",
            keyName: "Prod Key",
            keyPrefix: "sk-prod",
          },
        ];
      }
      if (sql.includes('CASE WHEN "createdAt" >=')) {
        return [
          {
            apiKeyId: 10,
            lastHourMicroUsd: "4000000",
            prior7dMicroUsd: "16700000", // 100k / hour -> 40x spike!
          },
        ];
      }
      if (
        sql.includes('FROM "llm_gateway_call_logs"') &&
        sql.includes('GROUP BY "apiKeyId",')
      ) {
        return [{ apiKeyId: 10, day: "2026-12-16", spendMicroUsd: "1000000" }];
      }
      if (
        sql.includes('FROM "llm_gateway_call_logs"') &&
        sql.includes('GROUP BY "apiKeyId"')
      ) {
        return [{ apiKeyId: 10, spendMicroUsd: "9200000" }]; // 92% utilization
      }
      if (sql.includes('FROM "llm_gateway_call_logs"')) {
        return [{ day: "2026-12-16", spendMicroUsd: "9200000" }];
      }
      if (sql.includes('FROM "api_keys"')) {
        return [{ id: 10, name: "Prod Key" }];
      }
      if (sql.includes('FROM "budget_allocation"')) {
        return [
          {
            id: "55555555-5555-4555-8555-555555555555",
            employeeId: EMP_ID,
            periodStart: "2026-12-01T00:00:00.000Z",
            periodEnd: "2026-12-31T00:00:00.000Z",
            amountRu: "100.0000",
            reserved: "5.0000",
            settled: "70.0000",
            employeeName: "数字员工甲",
            projectId: PROJ_ID,
            projectName: "核心研发项目",
          },
        ];
      }
      if (sql.includes('FROM "employee_cost_event"')) {
        return [];
      }
      if (sql.includes('FROM "budget_alert_deliveries"')) {
        return [...deliveries.entries()].map(([k, v]) => {
          const [ruleId, targetKey, periodKey, alertKind] = k.split("|");
          return {
            id: v.id,
            ruleId,
            targetKey,
            periodKey,
            alertKind,
            deliveredAt: v.deliveredAt,
          };
        });
      }
      if (sql.includes('INSERT INTO "budget_alert_deliveries"')) {
        const key = `${String(params[0])}|${String(params[1])}|${String(params[2])}|${String(params[3])}`;
        if (deliveries.has(key)) return [];
        const rec = {
          id: `00000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`,
          deliveredAt: now.toISOString(),
        };
        deliveries.set(key, rec);
        return [rec];
      }
      return [];
    });

    const audit = { log: jest.fn(async () => undefined) };
    const notifications = { sendAll: jest.fn(async () => ({})) };
    const ds = { query } as unknown as DataSource;
    const service = new BudgetForecastService(
      ds,
      audit as never,
      notifications as never,
      null,
    );
    return { service, query, audit, notifications, now, deliveries };
  }

  it("getForecastOverview 聚合网关 Key 与员工/项目池并返回风险汇总与 14+7 日序列", async () => {
    const { service, now } = makeFixture();
    const overview = await service.getForecastOverview({ days: 14, now });

    expect(overview.pools).toHaveLength(3); // api_key + employee + project
    expect(overview.summary.totalPools).toBe(3);
    expect(overview.summary.overPaceCount).toBe(3);
    expect(overview.summary.spikeCount).toBe(1);
    expect(overview.dailySeries).toHaveLength(14);
    expect(overview.forecastPoints).toHaveLength(7);

    const apiKeyPool = overview.pools.find((p) => p.scope === "api_key");
    expect(apiKeyPool).toMatchObject({
      targetKey: "api_key:10",
      utilizationPct: 92,
      isSpike: true,
    });
  });

  it("evaluateAlertsNow 支持 dryRun 预览，非 dryRun 原子去重落库且二次执行零重复刷屏", async () => {
    const { service, audit, notifications, now, deliveries } = makeFixture();

    // 1. dryRun 不落库、不发通知
    const preview = await service.evaluateAlertsNow(true, now);
    expect(preview.dryRun).toBe(true);
    expect(preview.triggeredCount).toBeGreaterThanOrEqual(4); // threshold_70 + threshold_90 + spike (api_key + global) + emp/proj threshold_70
    expect(preview.deliveredCount).toBe(0);
    expect(deliveries.size).toBe(0);
    expect(notifications.sendAll).not.toHaveBeenCalled();

    // 2. live 首次执行：全部新投递并写审计 + 通知
    const live1 = await service.evaluateAlertsNow(false, now);
    expect(live1.deliveredCount).toBe(preview.triggeredCount);
    expect(live1.deduplicatedCount).toBe(0);
    expect(deliveries.size).toBe(live1.deliveredCount);
    expect(audit.log).toHaveBeenCalledTimes(live1.deliveredCount);
    expect(notifications.sendAll).toHaveBeenCalledTimes(live1.deliveredCount);

    // 3. live 同周期/同小时二次执行：100% 去重，不重复触发通知与审计
    const live2 = await service.evaluateAlertsNow(false, now);
    expect(live2.deliveredCount).toBe(0);
    expect(live2.deduplicatedCount).toBe(live1.deliveredCount);
    expect(audit.log).toHaveBeenCalledTimes(live1.deliveredCount);
    expect(notifications.sendAll).toHaveBeenCalledTimes(live1.deliveredCount);
  });

  it("规则 CRUD 校验与删改路径正常", async () => {
    const { service } = makeFixture();
    await expect(
      service.upsertRule({ scope: "global", targetId: "123" }, 1),
    ).rejects.toThrow(BadRequestException);

    const saved = await service.upsertRule(
      {
        scope: "api_key",
        targetId: "10",
        thresholdsPct: [85, 60],
        spikeMultiplier: 4,
        minSpikeMicroUsd: 500_000,
      },
      7,
    );
    expect(saved.thresholdsPct).toEqual([60, 85]);
    expect(saved.updatedBy).toBe(7);

    await expect(service.deleteRule("not-a-uuid")).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.deleteRule(RULE_GLOBAL_ID)).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.deleteRule(RULE_KEY_ID)).resolves.toEqual({
      deleted: true,
      id: RULE_KEY_ID,
    });
  });

  it("CostAttributionController 对非 ADMIN 拒绝，对 ADMIN 正确委派 forecast 与预警路由", async () => {
    const { service, audit } = makeFixture();
    const controller = new CostAttributionController(
      {} as never,
      {} as never,
      audit as never,
      service,
    );
    const nonAdmin = {
      id: 2,
      username: "member",
      email: "m@test.local",
      role: UserRole.USER,
      isActive: true,
    };
    const admin = {
      id: 1,
      username: "admin",
      email: "a@test.local",
      role: UserRole.ADMIN,
      isActive: true,
    };

    await expect(controller.getForecast({}, nonAdmin)).rejects.toThrow();
    const forecast = await controller.getForecast({ days: 14 }, admin);
    expect(forecast.dailySeries).toHaveLength(14);

    const rules = await controller.listAlertRules({}, admin);
    expect(rules.total).toBe(1);

    const evalRes = await controller.evaluateAlertRules(
      { dryRun: true },
      admin,
    );
    expect(evalRes.dryRun).toBe(true);
  });

  it("迁移 1790000000399 名称合法且 up/down 幂等执行", async () => {
    const migration = new AddBudgetForecastAlerts1790000000399();
    expect(migration.name).toBe("AddBudgetForecastAlerts1790000000399");
    const executed: string[] = [];
    const qr = {
      query: jest.fn(async (sql: string) => {
        executed.push(sql);
      }),
    };
    await migration.up(qr as never);
    await migration.down(qr as never);
    expect(
      executed.some((s) =>
        s.includes('CREATE TABLE IF NOT EXISTS "budget_alert_rules"'),
      ),
    ).toBe(true);
    expect(
      executed.some((s) =>
        s.includes(
          'CREATE UNIQUE INDEX IF NOT EXISTS "uq_budget_alert_deliveries_dedup"',
        ),
      ),
    ).toBe(true);
    expect(
      executed.some((s) =>
        s.includes('DROP TABLE IF EXISTS "budget_alert_deliveries"'),
      ),
    ).toBe(true);
  });
});
