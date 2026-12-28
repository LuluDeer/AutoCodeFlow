import { Global, Module } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { getDataSourceToken } from "@nestjs/typeorm";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { UserRole } from "../../users/entities/user.entity";
import {
  OpsBriefingMarkdownQueryDto,
  OpsBriefingSummaryQueryDto,
} from "../dto/ops-briefing.dto";
import { OpsBriefingController } from "../ops-briefing.controller";
import { OpsBriefingModule } from "../ops-briefing.module";
import {
  OpsBriefingService,
  buildOpsBriefingFilename,
  clampWindowHours,
  computePassRatePct,
  sanitizeBriefingError,
} from "../ops-briefing.service";

const NOW = new Date("2026-12-26T18:00:00.000Z");
const TASK_1 = "11111111-1111-4111-8111-111111111111";
const TASK_2 = "22222222-2222-4222-8222-222222222222";

function makeMockDataSource(
  handler: (sql: string, params?: unknown[]) => Promise<unknown[]> | unknown[],
): DataSource {
  return {
    query: jest.fn(async (sql: string, params?: unknown[]) =>
      handler(sql, params),
    ),
  } as unknown as DataSource;
}

describe("OpsBriefingService helpers & DTO validation", () => {
  it("clamps windowHours safely to [1, 168] with default 24", () => {
    expect(clampWindowHours(undefined)).toBe(24);
    expect(clampWindowHours(Number.NaN)).toBe(24);
    expect(clampWindowHours(0)).toBe(1);
    expect(clampWindowHours(-10)).toBe(1);
    expect(clampWindowHours(48.9)).toBe(48);
    expect(clampWindowHours(999)).toBe(168);
  });

  it("computes terminal passRatePct accurately", () => {
    expect(computePassRatePct(0, 0)).toBe(100);
    expect(computePassRatePct(10, 0)).toBe(100);
    expect(computePassRatePct(3, 1)).toBe(75);
    expect(computePassRatePct(2, 1)).toBe(66.67);
  });

  it("sanitizes secrets and collapses newlines in error snippets", () => {
    const raw =
      "Upstream failed\nAuthorization: Bearer sk-live-secret-token-1234567890abcdef";
    const sanitized = sanitizeBriefingError(raw);
    expect(sanitized).toBeDefined();
    expect(sanitized).not.toContain("sk-live-secret-token-1234567890abcdef");
    expect(sanitized).not.toContain("\n");
    expect(sanitizeBriefingError("   ")).toBeUndefined();
    expect(sanitizeBriefingError(null)).toBeUndefined();
  });

  it("builds deterministic archive filenames", () => {
    expect(buildOpsBriefingFilename(NOW.toISOString(), 24, "zh")).toBe(
      "ops-briefing-2026-12-26-24h-zh.md",
    );
    expect(buildOpsBriefingFilename(NOW.toISOString(), 72, "en")).toBe(
      "ops-briefing-2026-12-26-72h-en.md",
    );
  });

  it("validates query DTO bounds via class-validator", async () => {
    const validSummary = plainToInstance(OpsBriefingSummaryQueryDto, {
      windowHours: "48",
    });
    expect(await validate(validSummary)).toHaveLength(0);
    expect(validSummary.windowHours).toBe(48);

    const invalidSummary = plainToInstance(OpsBriefingSummaryQueryDto, {
      windowHours: "200",
    });
    expect((await validate(invalidSummary)).length).toBeGreaterThan(0);

    const invalidLang = plainToInstance(OpsBriefingMarkdownQueryDto, {
      windowHours: "24",
      lang: "fr",
    });
    expect((await validate(invalidLang)).length).toBeGreaterThan(0);
  });
});

describe("OpsBriefingService aggregation & fail-open semantics", () => {
  it("returns healthy 100-score baseline when all telemetry dimensions are nominal", async () => {
    const ds = makeMockDataSource((sql) => {
      if (sql.includes('FROM "task_executions"') && sql.includes("WITH ranked"))
        return [];
      if (sql.includes('FROM "task_executions"')) {
        return [{ total: 12, succeeded: 11, failed: 0, running: 1 }];
      }
      if (sql.includes('FROM "agent_approvals"')) {
        return [{ pendingCount: 0, oldestCreatedAt: null }];
      }
      if (sql.includes('FROM "agent_sessions"')) {
        return [
          {
            totalInWindow: 5,
            runningCount: 1,
            waitingApprovalCount: 0,
            failedCount: 0,
          },
        ];
      }
      return [{ count: 0 }];
    });

    const service = new OpsBriefingService(ds);
    const summary = await service.getSummary(24, NOW);

    expect(summary).toEqual({
      generatedAt: NOW.toISOString(),
      windowHours: 24,
      healthScore: 100,
      healthLevel: "healthy",
      executions: {
        total: 12,
        succeeded: 11,
        failed: 0,
        running: 1,
        passRatePct: 100,
        topFailingTasks: [],
      },
      approvals: {
        pendingCount: 0,
        oldestPendingMinutes: null,
      },
      sessions: {
        totalInWindow: 5,
        runningCount: 1,
        waitingApprovalCount: 0,
        failedCount: 0,
      },
      integrations: {
        unhealthyMcpCount: 0,
        failingSubscriptionsCount: 0,
        deadLetterCount: 0,
        expiringCredentialsCount: 0,
      },
      actionItems: [],
      degradedSections: [],
    });
  });

  it("aggregates multi-domain anomalies, redacts errors, scores health, and ranks action items", async () => {
    const oldestApprovalAt = new Date(NOW.getTime() - 135 * 60_000);
    const ds = makeMockDataSource((sql) => {
      if (
        sql.includes('FROM "task_executions"') &&
        sql.includes("WITH ranked")
      ) {
        return [
          {
            taskId: TASK_1,
            taskName: "nightly-erp-sync | prod",
            failCount: "6",
            lastError: "HTTP 401 Bearer secret-token-abcdef1234567890",
          },
          {
            taskId: TASK_2,
            taskName: "invoice-reconcile",
            failCount: "2",
            lastError: null,
          },
        ];
      }
      if (sql.includes('FROM "task_executions"')) {
        return [{ total: 20, succeeded: 11, failed: 8, running: 1 }];
      }
      if (sql.includes('FROM "agent_approvals"')) {
        return [{ pendingCount: "3", oldestCreatedAt: oldestApprovalAt }];
      }
      if (sql.includes('FROM "agent_sessions"')) {
        return [
          {
            totalInWindow: 14,
            runningCount: 2,
            waitingApprovalCount: 3,
            failedCount: 2,
          },
        ];
      }
      if (sql.includes('FROM "mcp_client_servers"')) return [{ count: 2 }];
      if (sql.includes('FROM "event_subscriptions"')) return [{ count: 1 }];
      if (sql.includes('FROM "event_subscription_dead_letters"')) {
        return [{ count: 7 }];
      }
      if (sql.includes('FROM "user_credentials"')) return [{ count: 2 }];
      return [];
    });

    const service = new OpsBriefingService(ds);
    const summary = await service.getSummary(24, NOW);

    expect(summary.healthLevel).toBe("critical");
    expect(summary.healthScore).toBeLessThan(60);
    expect(summary.executions.passRatePct).toBe(57.89);
    expect(summary.executions.topFailingTasks).toHaveLength(2);
    expect(summary.executions.topFailingTasks[0].lastError).toBeDefined();
    expect(summary.executions.topFailingTasks[0].lastError).not.toContain(
      "secret-token-abcdef1234567890",
    );
    expect(summary.executions.topFailingTasks[1].lastError).toBeUndefined();
    expect(summary.approvals).toEqual({
      pendingCount: 3,
      oldestPendingMinutes: 135,
    });
    expect(summary.integrations).toEqual({
      unhealthyMcpCount: 2,
      failingSubscriptionsCount: 1,
      deadLetterCount: 7,
      expiringCredentialsCount: 2,
    });
    expect(summary.degradedSections).toEqual([]);

    // 严重度必须严格非降序（critical -> high -> medium -> info）
    const rank: Record<string, number> = {
      critical: 0,
      high: 1,
      medium: 2,
      info: 3,
    };
    for (let i = 1; i < summary.actionItems.length; i += 1) {
      expect(rank[summary.actionItems[i - 1].severity]).toBeLessThanOrEqual(
        rank[summary.actionItems[i].severity],
      );
    }
    const routes = summary.actionItems.map((i) => i.route);
    expect(routes).toEqual(
      expect.arrayContaining([
        "/executions",
        "/inbox",
        "/mcp-servers",
        "/settings",
        "/me/credentials",
        "/agent-sessions",
      ]),
    );
  });

  it("fails open per section when specific tables are missing or fail without throwing 500", async () => {
    const ds = makeMockDataSource((sql) => {
      if (sql.includes('FROM "mcp_client_servers"')) {
        throw new Error('relation "mcp_client_servers" does not exist');
      }
      if (sql.includes('FROM "event_subscription_dead_letters"')) {
        return Promise.reject(new Error("dead_letters timeout"));
      }
      if (sql.includes('FROM "task_executions"') && sql.includes("WITH ranked"))
        return [];
      if (sql.includes('FROM "task_executions"')) {
        return [{ total: 4, succeeded: 4, failed: 0, running: 0 }];
      }
      if (sql.includes('FROM "agent_approvals"')) {
        return [
          {
            pendingCount: 1,
            oldestCreatedAt: new Date(NOW.getTime() - 10 * 60_000),
          },
        ];
      }
      if (sql.includes('FROM "agent_sessions"')) {
        return [
          {
            totalInWindow: 2,
            runningCount: 0,
            waitingApprovalCount: 1,
            failedCount: 0,
          },
        ];
      }
      return [{ count: 0 }];
    });

    const service = new OpsBriefingService(ds);
    const summary = await service.getSummary(12, NOW);

    expect(summary.windowHours).toBe(12);
    expect(summary.executions.succeeded).toBe(4);
    expect(summary.approvals.pendingCount).toBe(1);
    expect(summary.approvals.oldestPendingMinutes).toBe(10);
    expect(summary.integrations.unhealthyMcpCount).toBe(0);
    expect(summary.integrations.deadLetterCount).toBe(0);
    expect(summary.degradedSections).toEqual([
      "mcp_servers",
      "event_dead_letters",
    ]);
    // 存在降级时不可给出虚高 100 分
    expect(summary.healthScore).toBeLessThan(100);
  });

  it("renders Chinese and English Markdown exports with safe table escaping and metadata", async () => {
    const ds = makeMockDataSource((sql) => {
      if (
        sql.includes('FROM "task_executions"') &&
        sql.includes("WITH ranked")
      ) {
        return [
          {
            taskId: TASK_1,
            taskName: "sync|orders",
            failCount: 3,
            lastError: "timeout | retry exhausted",
          },
        ];
      }
      if (sql.includes('FROM "task_executions"')) {
        return [{ total: 10, succeeded: 7, failed: 3, running: 0 }];
      }
      if (sql.includes('FROM "agent_approvals"')) {
        return [{ pendingCount: 0, oldestCreatedAt: null }];
      }
      if (sql.includes('FROM "agent_sessions"')) {
        return [
          {
            totalInWindow: 3,
            runningCount: 1,
            waitingApprovalCount: 0,
            failedCount: 0,
          },
        ];
      }
      return [{ count: 0 }];
    });

    const service = new OpsBriefingService(ds);
    const zhRes = await service.getMarkdown(24, "zh", NOW);
    const enRes = await service.getMarkdown(48, "en", NOW);

    expect(zhRes.lang).toBe("zh");
    expect(zhRes.windowHours).toBe(24);
    expect(zhRes.generatedAt).toBe(NOW.toISOString());
    expect(zhRes.filename).toBe("ops-briefing-2026-12-26-24h-zh.md");
    expect(zhRes.markdown).toContain("企业自动化运维运行简报");
    expect(zhRes.markdown).toContain("sync\\|orders");
    expect(zhRes.markdown).toContain("/executions");

    expect(enRes.lang).toBe("en");
    expect(enRes.windowHours).toBe(48);
    expect(enRes.filename).toBe("ops-briefing-2026-12-26-48h-en.md");
    expect(enRes.markdown).toContain("Enterprise Automation Ops Briefing");
    expect(enRes.markdown).toContain("Top Failing Tasks");
  });
});

describe("OpsBriefingModule DI & Controller RBAC metadata", () => {
  it("boots standalone with only DataSource and enforces ADMIN role on controller", async () => {
    const ds = makeMockDataSource(() => []);

    @Global()
    @Module({
      providers: [{ provide: getDataSourceToken(), useValue: ds }],
      exports: [getDataSourceToken()],
    })
    class FakeTypeOrmModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [FakeTypeOrmModule, OpsBriefingModule],
    }).compile();

    const controller = moduleRef.get(OpsBriefingController);
    const reflector = new Reflector();
    const classRoles = reflector.get<UserRole[]>(
      ROLES_KEY,
      OpsBriefingController,
    );
    expect(classRoles).toEqual([UserRole.ADMIN]);

    const summary = await controller.getSummary({ windowHours: 24 });
    expect(summary.windowHours).toBe(24);
    expect(summary.degradedSections).toEqual([]);

    const md = await controller.getMarkdown({ windowHours: 24, lang: "en" });
    expect(md.lang).toBe("en");
    expect(md.filename).toMatch(/^ops-briefing-\d{4}-\d{2}-\d{2}-24h-en\.md$/);

    await moduleRef.close();
  });
});
