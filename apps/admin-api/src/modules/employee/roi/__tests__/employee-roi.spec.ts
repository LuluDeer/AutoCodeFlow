import "reflect-metadata";
import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import { UserRole } from "../../../users/entities/user.entity";
import { EmployeeRoiController } from "../employee-roi.controller";
import {
  EmployeeRoiService,
  SECTION_AGENT_APPROVALS,
  SECTION_AI_USAGE_LEDGER,
} from "../employee-roi.service";
import {
  BENCHMARK_HUMAN_HOURLY_RATE_MICRO_USD,
  NEUTRAL_DIMENSION_SCORE,
  buildEmployeeRoiScorecard,
  buildPriceCatalog,
  clampWindowDays,
  computeTokensSpendMicroUsd,
  estimateSavedHours,
  lookupCatalogPrice,
  scoreEmployeeRoi,
} from "../employee-roi.util";

const EMP_STAR = "11111111-1111-4111-8111-111111111111";
const EMP_SOLID = "22222222-2222-4222-8222-222222222222";
const EMP_MOD = "33333333-3333-4333-8333-333333333333";
const EMP_TUNE = "44444444-4444-4444-8444-444444444444";
const EMP_IDLE = "55555555-5555-4555-8555-555555555555";
const EMP_ARCHIVED_IDLE = "66666666-6666-4666-8666-666666666666";
const EMP_ARCHIVED_ACTIVE = "77777777-7777-4777-8777-777777777777";

function makeExecContext(role: UserRole): ExecutionContext {
  return {
    getHandler: () => EmployeeRoiController.prototype.getRoiScorecard,
    getClass: () => EmployeeRoiController,
    switchToHttp: () => ({
      getRequest: () => ({ user: { id: 1, username: "tester", role } }),
    }),
  } as unknown as ExecutionContext;
}

describe("INNOV-16: Employee ROI Scorecard", () => {
  describe("pure scoring model (employee-roi.util)", () => {
    it("grades an S-tier star performer and produces bilingual scale-up advice", () => {
      const result = scoreEmployeeRoi(
        {
          employeeId: EMP_STAR,
          totalSessions: 40,
          terminalSessions: 40,
          succeededSessions: 38,
          failedSessions: 2,
          autonomousRuns: 30,
          interactiveChats: 10,
          deliverableCount: 44,
          sessionsWithDeliverables: 34,
          approvalCount: 2,
          sessionsWithApprovals: 2,
          deniedApprovalCount: 0,
          avgDurationMs: 40_000,
          totalCostMicroUsd: 1_600_000, // $1.60 total => $0.04/session
          costPriced: true,
        },
        30,
      );

      expect(result.tier).toBe("S");
      expect(result.effectivenessScore).toBeGreaterThanOrEqual(85);
      expect(result.successRate).toBe(0.95);
      expect(result.humanInterventionRate).toBe(0.05);
      expect(result.deliverableRate).toBe(0.85);
      expect(result.avgCostPerSessionMicroUsd).toBe(40_000);
      expect(result.costPerDeliverableMicroUsd).toBe(
        Math.round(1_600_000 / 44),
      );
      expect(result.estimatedSavedHours).toBeGreaterThan(20);
      expect(result.roiMultiple).not.toBeNull();
      expect(result.roiMultiple!).toBeGreaterThan(100);
      expect(result.recommendations).toHaveLength(1);
      expect(result.recommendations[0].code).toBe("star_performer");
      expect(result.recommendations[0].titleZh).toContain("S 档");
      expect(result.recommendations[0].titleEn).toContain("Top-tier S");
    });

    it("grades A-tier and B-tier employees accurately across intermediate bands", () => {
      const tierA = scoreEmployeeRoi(
        {
          employeeId: EMP_SOLID,
          totalSessions: 20,
          terminalSessions: 20,
          succeededSessions: 16,
          failedSessions: 4,
          deliverableCount: 14,
          sessionsWithDeliverables: 12,
          approvalCount: 4,
          sessionsWithApprovals: 4,
          deniedApprovalCount: 0,
          avgDurationMs: 90_000,
          totalCostMicroUsd: 2_400_000, // $0.12/session
          costPriced: true,
        },
        30,
      );

      expect(tierA.tier).toBe("A");
      expect(tierA.effectivenessScore).toBeGreaterThanOrEqual(70);
      expect(tierA.effectivenessScore).toBeLessThan(85);

      const tierB = scoreEmployeeRoi(
        {
          employeeId: EMP_MOD,
          totalSessions: 15,
          terminalSessions: 15,
          succeededSessions: 10,
          failedSessions: 5,
          deliverableCount: 6,
          sessionsWithDeliverables: 6,
          approvalCount: 5,
          sessionsWithApprovals: 5,
          deniedApprovalCount: 0,
          avgDurationMs: 180_000,
          totalCostMicroUsd: 5_250_000, // $0.35/session
          costPriced: true,
        },
        30,
      );

      expect(tierB.tier).toBe("B");
      expect(tierB.effectivenessScore).toBeGreaterThanOrEqual(55);
      expect(tierB.effectivenessScore).toBeLessThan(70);
    });

    it("flags a struggling employee as needs_tuning with prioritized bilingual recommendations", () => {
      const result = scoreEmployeeRoi(
        {
          employeeId: EMP_TUNE,
          totalSessions: 12,
          terminalSessions: 12,
          succeededSessions: 5,
          failedSessions: 5,
          budgetExceededSessions: 2,
          deliverableCount: 2,
          sessionsWithDeliverables: 2,
          approvalCount: 10,
          sessionsWithApprovals: 8,
          deniedApprovalCount: 4,
          avgDurationMs: 420_000,
          totalCostMicroUsd: 14_400_000, // $1.20/session
          costPriced: true,
        },
        30,
      );

      expect(result.tier).toBe("needs_tuning");
      expect(result.effectivenessScore).toBeLessThan(55);
      expect(result.costPerDeliverableMicroUsd).toBe(7_200_000);
      expect(result.recommendations.length).toBeGreaterThanOrEqual(3);
      expect(result.recommendations.length).toBeLessThanOrEqual(4);
      // 严重度按 high 优先排序
      expect(result.recommendations[0].severity).toBe("high");
      for (const rec of result.recommendations) {
        expect(rec.titleZh.length).toBeGreaterThan(0);
        expect(rec.titleEn.length).toBeGreaterThan(0);
        expect(rec.detailZh.length).toBeGreaterThan(0);
        expect(rec.detailEn.length).toBeGreaterThan(0);
      }
      const codes = result.recommendations.map((r) => r.code);
      expect(codes).toContain("low_success_rate");
      expect(codes).toContain("high_human_intervention");
      expect(codes).toContain("high_cost_per_session");
    });

    it("handles zero-activity employees without division-by-zero or NaN", () => {
      const result = scoreEmployeeRoi(
        {
          employeeId: EMP_IDLE,
          totalSessions: 0,
          succeededSessions: 0,
          deliverableCount: 0,
          approvalCount: 0,
          avgDurationMs: 0,
          totalCostMicroUsd: 0,
          costPriced: false,
        },
        14,
      );

      expect(result.tier).toBe("needs_tuning");
      expect(result.effectivenessScore).toBe(0);
      expect(result.successRate).toBe(0);
      expect(result.humanInterventionRate).toBe(0);
      expect(result.deliverableRate).toBe(0);
      expect(result.costPerDeliverableMicroUsd).toBeNull();
      expect(result.roiMultiple).toBeNull();
      expect(result.estimatedSavedHours).toBe(0);
      expect(result.recommendations).toHaveLength(1);
      expect(result.recommendations[0].code).toBe("zero_activity");
      expect(result.recommendations[0].titleZh).toContain("14 天");
      expect(result.recommendations[0].titleEn).toContain("14 days");
    });

    it("scores unpriced models neutrally without fabricating spend", () => {
      const result = scoreEmployeeRoi(
        {
          employeeId: EMP_SOLID,
          totalSessions: 10,
          terminalSessions: 10,
          succeededSessions: 9,
          failedSessions: 1,
          deliverableCount: 8,
          sessionsWithDeliverables: 8,
          approvalCount: 0,
          sessionsWithApprovals: 0,
          avgDurationMs: 25_000,
          totalCostMicroUsd: 0,
          costPriced: false,
          unpricedCallCount: 24,
          totalTokensIn: 120_000,
          totalTokensOut: 30_000,
        },
        30,
      );

      expect(result.scoreBreakdown.costScore).toBe(NEUTRAL_DIMENSION_SCORE);
      expect(result.avgCostPerSessionMicroUsd).toBe(0);
      expect(result.costPerDeliverableMicroUsd).toBeNull();
      expect(result.roiMultiple).toBeNull();
      expect(result.recommendations.map((r) => r.code)).toContain(
        "unpriced_models",
      );
    });

    it("caps credited deliverables per succeeded session and deducts approval overhead", () => {
      const saved = estimateSavedHours({
        succeededSessions: 2,
        autonomousRuns: 2,
        interactiveChats: 0,
        deliverableCount: 50, // capped at 2 * 3 = 6
        approvalCount: 4, // 4 * 0.05 = 0.20h overhead
      });

      // 2 * 0.35 + 6 * 0.25 - 4 * 0.05 = 0.70 + 1.50 - 0.20 = 2.00h
      expect(saved.estimatedSavedHours).toBe(2);
      expect(saved.estimatedValueSavedMicroUsd).toBe(
        2 * BENCHMARK_HUMAN_HOURLY_RATE_MICRO_USD,
      );
    });
  });

  describe("pricing & scorecard builder", () => {
    it("computes micro-USD with prompt-cache read discount and ceiling rounding", () => {
      const catalog = buildPriceCatalog([
        {
          provider: "openai",
          model: "gpt-4o",
          inputMicroUsdPer1k: 2_500,
          outputMicroUsdPer1k: 10_000,
          cacheReadMicroUsdPer1k: 1_250,
          cacheWriteMicroUsdPer1k: null,
        },
      ]);

      const price = lookupCatalogPrice(catalog, "openai", "gpt-4o");
      expect(price).not.toBeNull();
      // nonCached=6000*2500/1000=15000, cached=4000*1250/1000=5000, out=2000*10000/1000=20000 => 40000
      expect(computeTokensSpendMicroUsd(10_000, 2_000, price, 4_000)).toBe(
        40_000,
      );
      expect(
        computeTokensSpendMicroUsd(
          10_000,
          2_000,
          lookupCatalogPrice(catalog, "unknown", "no-such-model"),
        ),
      ).toBeNull();
    });

    it("merges sections, excludes idle archived employees, retains active archived ones, and computes org summary", () => {
      const scorecard = buildEmployeeRoiScorecard({
        generatedAt: "2026-12-26T12:00:00.000Z",
        windowDays: 30,
        employees: [
          {
            employeeId: EMP_STAR,
            name: "巡检专家",
            title: "SRE 值守",
            avatar: null,
            grade: "L2",
            status: "published",
            projectId: null,
          },
          {
            employeeId: EMP_ARCHIVED_IDLE,
            name: "已归档闲置",
            title: null,
            avatar: null,
            grade: "L1",
            status: "archived",
            projectId: null,
          },
          {
            employeeId: EMP_ARCHIVED_ACTIVE,
            name: "已归档曾运行",
            title: null,
            avatar: null,
            grade: "L1",
            status: "archived",
            projectId: null,
          },
          {
            employeeId: EMP_IDLE,
            name: "新发布待启用",
            title: null,
            avatar: null,
            grade: "L1",
            status: "published",
            projectId: null,
          },
        ],
        sessions: [
          {
            employeeId: EMP_STAR,
            totalSessions: 20,
            terminalSessions: 20,
            succeededSessions: 19,
            failedSessions: 1,
            abortedSessions: 0,
            budgetExceededSessions: 0,
            activeSessions: 0,
            autonomousRuns: 20,
            interactiveChats: 0,
            totalSteps: 80,
            totalToolCalls: 40,
            totalTokensIn: 100_000,
            totalTokensOut: 20_000,
            durationSampleCount: 20,
            totalDurationMs: 500_000,
            lastActiveAt: "2026-12-26T11:00:00.000Z",
          },
          {
            employeeId: EMP_ARCHIVED_ACTIVE,
            totalSessions: 5,
            terminalSessions: 5,
            succeededSessions: 2,
            failedSessions: 3,
            abortedSessions: 0,
            budgetExceededSessions: 0,
            activeSessions: 0,
            autonomousRuns: 0,
            interactiveChats: 5,
            totalSteps: 20,
            totalToolCalls: 10,
            totalTokensIn: 50_000,
            totalTokensOut: 10_000,
            durationSampleCount: 5,
            totalDurationMs: 1_500_000,
            lastActiveAt: "2026-12-20T09:00:00.000Z",
          },
        ],
        deliverables: [
          {
            employeeId: EMP_STAR,
            totalDeliverables: 20,
            declaredDeliverables: 18,
            changedDeliverables: 2,
            sessionsWithDeliverables: 18,
            totalLinesChanged: 420,
          },
        ],
        approvals: [
          {
            employeeId: EMP_ARCHIVED_ACTIVE,
            totalApprovals: 4,
            sessionsWithApprovals: 3,
            grantedApprovals: 1,
            deniedApprovals: 3,
            expiredApprovals: 0,
            pendingApprovals: 0,
          },
        ],
        usageLedger: [
          {
            employeeId: EMP_STAR,
            providerId: "openai",
            model: "gpt-4o-mini",
            tokensIn: 100_000,
            tokensOut: 20_000,
            cachedTokens: 20_000,
            callCount: 60,
            latencyMs: 90_000,
          },
        ],
        prices: [
          {
            provider: "openai",
            model: "gpt-4o-mini",
            inputMicroUsdPer1k: 150,
            outputMicroUsdPer1k: 600,
            cacheReadMicroUsdPer1k: 75,
            cacheWriteMicroUsdPer1k: null,
          },
        ],
        degradedSections: [],
      });

      const ids = scorecard.employees.map((e) => e.employeeId);
      expect(ids).toEqual([EMP_STAR, EMP_ARCHIVED_ACTIVE, EMP_IDLE]);
      expect(ids).not.toContain(EMP_ARCHIVED_IDLE);

      expect(scorecard.employees[0].tier).toBe("S");
      expect(scorecard.employees[1].tier).toBe("needs_tuning");
      expect(scorecard.employees[2].tier).toBe("needs_tuning");

      expect(scorecard.summary.totalEmployees).toBe(3);
      expect(scorecard.summary.activeEmployees).toBe(2);
      expect(scorecard.summary.totalSessions).toBe(25);
      expect(scorecard.summary.succeededSessions).toBe(21);
      expect(scorecard.summary.totalDeliverables).toBe(20);
      expect(scorecard.summary.totalApprovals).toBe(4);
      expect(scorecard.summary.tierDistribution).toEqual({
        S: 1,
        A: 0,
        B: 0,
        needs_tuning: 2,
      });
      // EMP_STAR cost: 80k*150/1k + 20k*75/1k + 20k*600/1k = 12000 + 1500 + 12000 = 25500 microUsd
      expect(scorecard.employees[0].totalCostMicroUsd).toBe(25_500);
      expect(scorecard.summary.totalCostMicroUsd).toBe(25_500);
      expect(scorecard.summary.costPerDeliverableMicroUsd).toBe(
        Math.round(25_500 / 20),
      );
    });

    it("clamps windowDays strictly within [1, 90] with default 30", () => {
      expect(clampWindowDays(undefined)).toBe(30);
      expect(clampWindowDays(Number.NaN)).toBe(30);
      expect(clampWindowDays(0)).toBe(1);
      expect(clampWindowDays(-5)).toBe(1);
      expect(clampWindowDays(180)).toBe(90);
      expect(clampWindowDays(14.9)).toBe(14);
    });
  });

  describe("EmployeeRoiService (@InjectDataSource + Promise.allSettled fail-open)", () => {
    it("queries all 6 read-only tables with parameterized window and aggregates scorecard", async () => {
      const queryMock = jest.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM "employee"')) {
          return [
            {
              employeeId: EMP_STAR,
              name: "财务报表助手",
              title: "自动月报",
              avatar: null,
              grade: "L1",
              status: "published",
              projectId: null,
            },
          ];
        }
        if (sql.includes('FROM "agent_sessions"')) {
          expect(params).toHaveLength(1);
          expect(params?.[0]).toBeInstanceOf(Date);
          return [
            {
              employeeId: EMP_STAR,
              totalSessions: "10",
              terminalSessions: "10",
              succeededSessions: "10",
              failedSessions: "0",
              abortedSessions: "0",
              budgetExceededSessions: "0",
              activeSessions: "0",
              autonomousRuns: "10",
              interactiveChats: "0",
              totalSteps: "30",
              totalToolCalls: "15",
              totalTokensIn: "50000",
              totalTokensOut: "10000",
              durationSampleCount: "10",
              totalDurationMs: 250_000,
              lastActiveAt: new Date("2026-12-26T10:00:00.000Z"),
            },
          ];
        }
        if (sql.includes('FROM "agent_turn_deliverables"')) {
          return [
            {
              employeeId: EMP_STAR,
              totalDeliverables: "10",
              declaredDeliverables: "10",
              changedDeliverables: "0",
              sessionsWithDeliverables: "9",
              totalLinesChanged: "150",
            },
          ];
        }
        if (sql.includes('FROM "agent_approvals"')) {
          return [];
        }
        if (sql.includes('FROM "ai_usage_ledger"')) {
          return [
            {
              employeeId: EMP_STAR,
              providerId: "openai",
              model: "gpt-4o-mini",
              tokensIn: "50000",
              tokensOut: "10000",
              cachedTokens: "0",
              callCount: "20",
              latencyMs: "40000",
            },
          ];
        }
        if (sql.includes('FROM "model_prices"')) {
          return [
            {
              provider: "openai",
              model: "gpt-4o-mini",
              inputMicroUsdPer1k: "150",
              outputMicroUsdPer1k: "600",
              cacheReadMicroUsdPer1k: "75",
              cacheWriteMicroUsdPer1k: null,
            },
          ];
        }
        return [];
      });

      const service = new EmployeeRoiService({
        query: queryMock,
      } as unknown as DataSource);

      const now = new Date("2026-12-26T12:00:00.000Z");
      const report = await service.getScorecard(30, now);

      expect(queryMock).toHaveBeenCalledTimes(6);
      expect(report.generatedAt).toBe(now.toISOString());
      expect(report.windowDays).toBe(30);
      expect(report.degradedSections).toEqual([]);
      expect(report.employees).toHaveLength(1);
      expect(report.employees[0].tier).toBe("S");
      // 50k*150/1k + 10k*600/1k = 7500 + 6000 = 13500 microUsd
      expect(report.employees[0].totalCostMicroUsd).toBe(13_500);
      expect(report.employees[0].costPerDeliverableMicroUsd).toBe(1_350);
    });

    it("degrades fail-open when individual tables fail under Promise.allSettled", async () => {
      const queryMock = jest.fn(async (sql: string) => {
        if (sql.includes('FROM "employee"')) {
          return [
            {
              employeeId: EMP_STAR,
              name: "巡检助手",
              title: null,
              avatar: null,
              grade: "L1",
              status: "published",
              projectId: null,
            },
          ];
        }
        if (sql.includes('FROM "agent_sessions"')) {
          return [
            {
              employeeId: EMP_STAR,
              totalSessions: "5",
              terminalSessions: "5",
              succeededSessions: "5",
              failedSessions: "0",
              abortedSessions: "0",
              budgetExceededSessions: "0",
              activeSessions: "0",
              autonomousRuns: "5",
              interactiveChats: "0",
              totalSteps: "15",
              totalToolCalls: "5",
              totalTokensIn: "20000",
              totalTokensOut: "5000",
              durationSampleCount: "5",
              totalDurationMs: 100_000,
              lastActiveAt: "2026-12-26T08:00:00.000Z",
            },
          ];
        }
        if (sql.includes('FROM "agent_approvals"')) {
          throw new Error('relation "agent_approvals" does not exist');
        }
        if (sql.includes('FROM "ai_usage_ledger"')) {
          throw new Error("statement timeout");
        }
        return [];
      });

      const service = new EmployeeRoiService({
        query: queryMock,
      } as unknown as DataSource);

      const report = await service.getScorecard(
        7,
        new Date("2026-12-26T12:00:00.000Z"),
      );

      expect(report.windowDays).toBe(7);
      expect(report.degradedSections).toEqual([
        SECTION_AGENT_APPROVALS,
        SECTION_AI_USAGE_LEDGER,
      ]);
      expect(report.employees).toHaveLength(1);
      // 降级后仍回退到 agent_sessions 累计 Token，不丢核心可见性
      expect(report.employees[0].totalTokensIn).toBe(20_000);
      expect(report.employees[0].totalTokensOut).toBe(5_000);
      expect(report.employees[0].costPriced).toBe(false);
    });

    it("falls back cleanly to legacy SQL on PostgreSQL 42703 undefined column errors", async () => {
      const undefinedColErr = Object.assign(
        new Error("column d.employeeId does not exist"),
        { code: "42703" },
      );

      const queryMock = jest.fn(async (sql: string) => {
        if (sql.includes('FROM "employee"')) {
          return [
            {
              employeeId: EMP_STAR,
              name: "兼容旧库员工",
              title: null,
              avatar: null,
              grade: "L1",
              status: "published",
              projectId: null,
            },
          ];
        }
        if (sql.includes('d."employeeId"')) {
          throw undefinedColErr;
        }
        if (sql.includes('FROM "agent_turn_deliverables"')) {
          return [
            {
              employeeId: EMP_STAR,
              totalDeliverables: "3",
              declaredDeliverables: "3",
              changedDeliverables: "0",
              sessionsWithDeliverables: "3",
              totalLinesChanged: "60",
            },
          ];
        }
        if (sql.includes('a."scope"')) {
          throw Object.assign(new Error("column a.scope does not exist"), {
            code: "42703",
          });
        }
        if (
          sql.includes('"cacheReadMicroUsdPer1k"') &&
          !sql.includes("NULL AS")
        ) {
          throw Object.assign(
            new Error('column "cacheReadMicroUsdPer1k" does not exist'),
            { code: "42703" },
          );
        }
        return [];
      });

      const service = new EmployeeRoiService({
        query: queryMock,
      } as unknown as DataSource);

      const report = await service.getScorecard(30);
      expect(report.degradedSections).toEqual([]);
      expect(report.employees[0].deliverableCount).toBe(3);
    });
  });

  describe("EmployeeRoiController & ADMIN RBAC", () => {
    it("requires UserRole.ADMIN via @Roles metadata and RolesGuard", () => {
      const reflector = new Reflector();
      const roles = reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [
        EmployeeRoiController.prototype.getRoiScorecard,
        EmployeeRoiController,
      ]);
      expect(roles).toEqual([UserRole.ADMIN]);

      const guard = new RolesGuard(reflector);
      expect(guard.canActivate(makeExecContext(UserRole.ADMIN))).toBe(true);
      expect(guard.canActivate(makeExecContext(UserRole.USER))).toBe(false);
    });

    it("delegates query.days to EmployeeRoiService.getScorecard", async () => {
      const mockScorecard = buildEmployeeRoiScorecard({
        generatedAt: "2026-12-26T12:00:00.000Z",
        windowDays: 14,
        employees: [],
        sessions: [],
        deliverables: [],
        approvals: [],
        usageLedger: [],
        prices: [],
        degradedSections: [],
      });
      const getScorecard = jest.fn().mockResolvedValue(mockScorecard);
      const controller = new EmployeeRoiController({
        getScorecard,
      } as unknown as EmployeeRoiService);

      const res = await controller.getRoiScorecard({ days: 14 });
      expect(getScorecard).toHaveBeenCalledWith(14);
      expect(res).toBe(mockScorecard);
    });
  });
});
