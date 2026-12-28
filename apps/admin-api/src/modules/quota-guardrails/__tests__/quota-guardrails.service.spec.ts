// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1229 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  NotFoundException,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import {
  getMetadataArgsStorage,
  type DataSource,
  type QueryRunner,
  type Repository,
} from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AddAgentQuotaBudgetsAndAlerts1790000000442 } from "../../../migrations/1790000000442-AddAgentQuotaBudgetsAndAlerts";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  DEFAULT_QUOTA_SOFT_WARN_PCT,
  QuotaGuardrailBudget,
  quotaBigIntTransformer,
} from "../entities/quota-guardrail-budget.entity";
import { QuotaGuardrailsController } from "../quota-guardrails.controller";
import {
  QUOTA_GUARDRAIL_AUDIT_ACTIONS,
  QUOTA_GUARDRAIL_AUDIT_RESOURCE,
  QuotaGuardrailsService,
} from "../quota-guardrails.service";
import {
  budgetMatchesContext,
  computePeriodWindow,
  evaluateBudgetUtilization,
  normalizeScopeKey,
  resolveStrictestBudgetDecision,
} from "../quota-guardrails.util";

const ADMIN_USER: AuthUser = {
  id: 10,
  username: "alice-admin",
  email: "alice@autoflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: AuthUser = {
  id: 42,
  username: "bob-user",
  email: "bob@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const PROJECT_B = "22222222-2222-4222-8222-222222222222";
const EMPLOYEE_A = "33333333-3333-4333-8333-333333333333";
const EMPLOYEE_B = "44444444-4444-4444-8444-444444444444";

// 2026-06-15 12:00:00+08:00 (04:00:00Z) — exactly halfway through a UTC+8 day
const MIDDAY_UTC8 = new Date("2026-06-15T04:00:00.000Z");

function makeUuid(seq: number): string {
  const hex = seq.toString(16).padStart(12, "0");
  return `aaaaaaaa-aaaa-4aaa-8aaa-${hex}`;
}

function matchesWhere(
  row: Record<string, unknown>,
  where?: Record<string, unknown>,
): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, expected]) => {
    if (expected === undefined) return true;
    return row[key] === expected;
  });
}

interface MockEmployeeGrant {
  employeeId: string;
  userId: number | null;
  principalKind?: "user" | "system";
  status?: "active" | "revoked" | "expired";
  expiryAt?: Date | null;
}

interface QueryMockConfig {
  ledgerRows?: Record<string, unknown>[];
  ledgerPrimaryError?: Error | null;
  ledgerFallbackRows?: Record<string, unknown>[];
  ledgerFallbackError?: Error | null;
  modelPriceRows?: Record<string, unknown>[];
  systemConfigRows?: Array<{ key: string; value: string }>;
  projectMembersByUser?: Record<number, string[]>;
  employeeGrants?: MockEmployeeGrant[];
  /** Reference time for evaluating `expiry_at > now()` in mocked `employee_grant` queries. */
  grantNow?: Date;
}

function createHarness(queryCfg: QueryMockConfig = {}) {
  const budgets: QuotaGuardrailBudget[] = [];
  const auditLogs: AuditLogPayload[] = [];
  let idSeq = 1;

  const budgetRepo = {
    create: jest.fn((partial: Partial<QuotaGuardrailBudget>) => {
      const now = new Date(MIDDAY_UTC8.getTime());
      return {
        id: makeUuid(idSeq++),
        softWarnPct: DEFAULT_QUOTA_SOFT_WARN_PCT,
        limitTokens: null,
        downgradeTargetModel: null,
        enabled: true,
        createdBy: null,
        createdAt: now,
        updatedAt: now,
        ...partial,
      } as QuotaGuardrailBudget;
    }),
    save: jest.fn(async (entity: QuotaGuardrailBudget) => {
      const idx = budgets.findIndex((b) => b.id === entity.id);
      if (idx >= 0) {
        budgets[idx] = {
          ...entity,
          updatedAt: new Date(MIDDAY_UTC8.getTime()),
        };
        return { ...budgets[idx] };
      }
      budgets.push({ ...entity });
      return { ...entity };
    }),
    findOne: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      const found = budgets.find((row) =>
        matchesWhere(row as unknown as Record<string, unknown>, opts.where),
      );
      return found ? { ...found } : null;
    }),
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      return budgets
        .filter((row) =>
          matchesWhere(row as unknown as Record<string, unknown>, opts?.where),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((row) => ({ ...row }));
    }),
    remove: jest.fn(async (entity: QuotaGuardrailBudget) => {
      const idx = budgets.findIndex((b) => b.id === entity.id);
      if (idx >= 0) budgets.splice(idx, 1);
      return entity;
    }),
  };

  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM "ai_usage_ledger"')) {
        if (sql.includes('LEFT JOIN "agent_sessions"')) {
          if (queryCfg.ledgerPrimaryError) {
            throw queryCfg.ledgerPrimaryError;
          }
          return queryCfg.ledgerRows ?? [];
        }
        if (queryCfg.ledgerFallbackError) {
          throw queryCfg.ledgerFallbackError;
        }
        return queryCfg.ledgerFallbackRows ?? [];
      }

      if (sql.includes('FROM "model_prices"')) {
        return queryCfg.modelPriceRows ?? [];
      }

      if (sql.includes('FROM "system_configs"')) {
        return queryCfg.systemConfigRows ?? [];
      }

      if (sql.includes('FROM "project_members"')) {
        const uid = Number(params[0]);
        const projects = queryCfg.projectMembersByUser?.[uid] ?? [];
        return projects.map((projectId) => ({ projectId }));
      }

      if (sql.includes('FROM "employee_grant"')) {
        const uid = Number(params[0]);
        const nowMs = (queryCfg.grantNow ?? MIDDAY_UTC8).getTime();
        const seen = new Set<string>();
        const matched: Array<{ id: string }> = [];
        for (const grant of queryCfg.employeeGrants ?? []) {
          const kind = grant.principalKind ?? "user";
          const status = grant.status ?? "active";
          const notExpired =
            grant.expiryAt === undefined ||
            grant.expiryAt === null ||
            grant.expiryAt.getTime() > nowMs;
          if (
            grant.userId === uid &&
            kind === "user" &&
            status === "active" &&
            notExpired
          ) {
            const key = grant.employeeId.toLowerCase();
            if (!seen.has(key)) {
              seen.add(key);
              matched.push({ id: grant.employeeId });
            }
          }
        }
        return matched;
      }

      return [];
    }),
  };

  const audit = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      auditLogs.push(payload);
    }),
  };

  const service = new QuotaGuardrailsService(
    budgetRepo as unknown as Repository<QuotaGuardrailBudget>,
    dataSource as unknown as DataSource,
    audit as unknown as AuditService,
  );

  return {
    service,
    budgetRepo,
    dataSource,
    audit,
    budgets,
    auditLogs,
  };
}

describe("Wave 56 BE-5 — Quota Guardrails", () => {
  describe("Migration 1790000000442 symmetry & entity invariants", () => {
    it("up() and down() are strictly symmetric, idempotent, non-CONCURRENTLY, and use integer created_by", async () => {
      const migration = new AddAgentQuotaBudgetsAndAlerts1790000000442();
      expect(migration.name).toBe("AddAgentQuotaBudgetsAndAlerts1790000000442");

      const upSql: string[] = [];
      const downSql: string[] = [];

      const upRunner = {
        query: jest.fn(async (sql: string) => {
          upSql.push(sql);
        }),
      } as unknown as QueryRunner;
      const downRunner = {
        query: jest.fn(async (sql: string) => {
          downSql.push(sql);
        }),
      } as unknown as QueryRunner;

      await migration.up(upRunner);
      await migration.down(downRunner);

      expect(upSql.length).toBe(4);
      expect(downSql.length).toBe(4);

      const createTable = upSql[0];
      expect(createTable).toContain(
        'CREATE TABLE IF NOT EXISTS "quota_guardrail_budgets"',
      );
      expect(createTable).toContain('"created_by" integer NULL');
      expect(createTable).not.toMatch(/"created_by"\s+uuid/i);
      expect(createTable).toContain('"limit_micro_usd" bigint NOT NULL');
      expect(createTable).toContain('"limit_tokens" bigint NULL');
      expect(createTable).toContain(
        '"soft_warn_pct" integer NOT NULL DEFAULT 80',
      );
      expect(createTable).toContain('"hard_action" varchar(32) NOT NULL');
      expect(createTable).toContain(
        '"downgrade_target_model" varchar(160) NULL',
      );

      for (const sql of [...upSql, ...downSql]) {
        expect(sql).not.toMatch(/CONCURRENTLY/i);
      }

      const createdIndexes = upSql
        .slice(1)
        .map((sql) => sql.match(/CREATE INDEX IF NOT EXISTS "([^"]+)"/)?.[1]);
      const droppedIndexes = downSql
        .slice(0, 3)
        .map((sql) => sql.match(/DROP INDEX IF EXISTS "([^"]+)"/)?.[1]);

      expect(createdIndexes).toEqual([
        "idx_quota_guardrail_budgets_scope_enabled",
        "idx_quota_guardrail_budgets_enabled_period",
        "idx_quota_guardrail_budgets_created_at",
      ]);
      expect(droppedIndexes).toEqual([...createdIndexes].reverse());
      expect(downSql[3]).toContain(
        'DROP TABLE IF EXISTS "quota_guardrail_budgets"',
      );
    });

    it("declares ZERO @Index decorators on QuotaGuardrailBudget entity", () => {
      const entityIndices = getMetadataArgsStorage().indices.filter(
        (idx) => idx.target === QuotaGuardrailBudget,
      );
      expect(entityIndices).toHaveLength(0);
    });

    it("transforms bigint micro-USD values losslessly via quotaBigIntTransformer", () => {
      expect(quotaBigIntTransformer.to(500_000_000_000)).toBe("500000000000");
      expect(quotaBigIntTransformer.to(123456n)).toBe("123456");
      expect(quotaBigIntTransformer.to(null)).toBeNull();
      expect(quotaBigIntTransformer.from("500000000000")).toBe(500_000_000_000);
      expect(quotaBigIntTransformer.from(null)).toBeNull();
    });
  });

  describe("Pure evaluator & burn-rate forecaster (quota-guardrails.util)", () => {
    it("computes burn-rate forecast & projectedBreach accurately while still below softWarnPct", () => {
      const res = evaluateBudgetUtilization({
        spentMicroUsd: 500_000,
        spentTokens: 25_000,
        limitMicroUsd: 1_000_000,
        limitTokens: 100_000,
        softWarnPct: 80,
        elapsedFractionOfPeriod: 0.25,
        hardAction: "block",
      });

      expect(res.utilizationPct).toBe(50);
      expect(res.tokenUtilizationPct).toBe(25);
      expect(res.projectedEndOfPeriodMicroUsd).toBe(2_000_000);
      expect(res.projectedEndOfPeriodTokens).toBe(100_000);
      expect(res.projectedBreach).toBe(true);
      expect(res.status).toBe("ok");
      expect(res.recommendedAction).toBe("allow");
    });

    it("returns ok & projectedBreach=false when burn pace stays within budget", () => {
      const res = evaluateBudgetUtilization({
        spentMicroUsd: 200_000,
        spentTokens: 10_000,
        limitMicroUsd: 1_000_000,
        limitTokens: null,
        softWarnPct: 80,
        elapsedFractionOfPeriod: 0.5,
      });

      expect(res.utilizationPct).toBe(20);
      expect(res.tokenUtilizationPct).toBeNull();
      expect(res.projectedEndOfPeriodMicroUsd).toBe(400_000);
      expect(res.projectedBreach).toBe(false);
      expect(res.status).toBe("ok");
      expect(res.recommendedAction).toBe("allow");
    });

    it("triggers soft_warn -> warn_only when utilization reaches softWarnPct", () => {
      const res = evaluateBudgetUtilization({
        spentMicroUsd: 820_000,
        spentTokens: 0,
        limitMicroUsd: 1_000_000,
        limitTokens: null,
        softWarnPct: 80,
        elapsedFractionOfPeriod: 0.9,
        hardAction: "block",
      });

      expect(res.utilizationPct).toBe(82);
      expect(res.status).toBe("soft_warn");
      expect(res.recommendedAction).toBe("warn_only");
    });

    it("triggers hard_breach on either micro-USD or token ceiling and honors hardAction", () => {
      const usdBreach = evaluateBudgetUtilization({
        spentMicroUsd: 1_050_000,
        spentTokens: 10_000,
        limitMicroUsd: 1_000_000,
        limitTokens: 500_000,
        softWarnPct: 80,
        elapsedFractionOfPeriod: 0.5,
        hardAction: "downgrade_model",
      });
      expect(usdBreach.status).toBe("hard_breach");
      expect(usdBreach.recommendedAction).toBe("downgrade_model");

      const tokenBreach = evaluateBudgetUtilization({
        spentMicroUsd: 100_000,
        spentTokens: 120_000,
        limitMicroUsd: 1_000_000,
        limitTokens: 100_000,
        softWarnPct: 80,
        elapsedFractionOfPeriod: 0.5,
        hardAction: "require_approval",
      });
      expect(tokenBreach.utilizationPct).toBe(10);
      expect(tokenBreach.tokenUtilizationPct).toBe(120);
      expect(tokenBreach.projectedBreach).toBe(true);
      expect(tokenBreach.status).toBe("hard_breach");
      expect(tokenBreach.recommendedAction).toBe("require_approval");

      // Without explicit hardAction, hard_breach defaults fail-closed to 'block'
      const defaultHard = evaluateBudgetUtilization({
        spentMicroUsd: 1_000_000,
        spentTokens: 0,
        limitMicroUsd: 1_000_000,
        limitTokens: null,
        softWarnPct: 80,
        elapsedFractionOfPeriod: 1,
      });
      expect(defaultHard.status).toBe("hard_breach");
      expect(defaultHard.recommendedAction).toBe("block");
    });

    it("handles elapsedFractionOfPeriod = 0 safely without NaN or Infinity", () => {
      const zeroSpend = evaluateBudgetUtilization({
        spentMicroUsd: 0,
        spentTokens: 0,
        limitMicroUsd: 1_000_000,
        limitTokens: null,
        softWarnPct: 80,
        elapsedFractionOfPeriod: 0,
      });
      expect(zeroSpend.projectedEndOfPeriodMicroUsd).toBe(0);
      expect(zeroSpend.projectedBreach).toBe(false);

      const earlySpend = evaluateBudgetUtilization({
        spentMicroUsd: 10_000,
        spentTokens: 500,
        limitMicroUsd: 1_000_000,
        limitTokens: null,
        softWarnPct: 80,
        elapsedFractionOfPeriod: 0,
      });
      expect(Number.isFinite(earlySpend.projectedEndOfPeriodMicroUsd)).toBe(
        true,
      );
      expect(earlySpend.projectedEndOfPeriodMicroUsd).toBeGreaterThan(10_000);
    });

    it("enforces strict fail-closed precedence: block > require_approval > downgrade_model > warn_only > allow", () => {
      expect(resolveStrictestBudgetDecision([])).toEqual({
        decision: "allow",
        downgradeTargetModel: null,
      });

      expect(
        resolveStrictestBudgetDecision([
          { recommendedAction: "allow", scopeType: "org" },
          { recommendedAction: "warn_only", scopeType: "project" },
          {
            recommendedAction: "downgrade_model",
            downgradeTargetModel: "gpt-4o-mini",
            utilizationPct: 105,
            scopeType: "employee",
          },
          { recommendedAction: "require_approval", scopeType: "user" },
          { recommendedAction: "block", scopeType: "org" },
        ]),
      ).toEqual({
        decision: "block",
        downgradeTargetModel: null,
      });

      expect(
        resolveStrictestBudgetDecision([
          { recommendedAction: "warn_only" },
          {
            recommendedAction: "downgrade_model",
            downgradeTargetModel: "gpt-4o-mini",
          },
          { recommendedAction: "require_approval" },
        ]),
      ).toEqual({
        decision: "require_approval",
        downgradeTargetModel: null,
      });

      // Deterministic downgrade target selection when multiple downgrade_model rules trigger
      expect(
        resolveStrictestBudgetDecision([
          {
            budgetId: "b-org",
            recommendedAction: "downgrade_model",
            downgradeTargetModel: "cheap-org-model",
            utilizationPct: 105,
            scopeType: "org",
          },
          {
            budgetId: "b-user",
            recommendedAction: "downgrade_model",
            downgradeTargetModel: "cheap-user-model",
            utilizationPct: 120,
            scopeType: "user",
          },
          { recommendedAction: "warn_only", scopeType: "project" },
        ]),
      ).toEqual({
        decision: "downgrade_model",
        downgradeTargetModel: "cheap-user-model",
      });
    });

    it("computes UTC+8 daily & monthly windows and scope matching accurately", () => {
      const daily = computePeriodWindow("daily", MIDDAY_UTC8);
      expect(daily.periodStart.toISOString()).toBe("2026-06-14T16:00:00.000Z");
      expect(daily.periodEnd.toISOString()).toBe("2026-06-15T16:00:00.000Z");
      expect(daily.elapsedFractionOfPeriod).toBeCloseTo(0.5, 6);

      const monthly = computePeriodWindow("monthly", MIDDAY_UTC8);
      expect(monthly.periodStart.toISOString()).toBe(
        "2026-05-31T16:00:00.000Z",
      );
      expect(monthly.periodEnd.toISOString()).toBe("2026-06-30T16:00:00.000Z");
      expect(monthly.elapsedFractionOfPeriod).toBeGreaterThan(0.45);
      expect(monthly.elapsedFractionOfPeriod).toBeLessThan(0.5);

      expect(normalizeScopeKey("user", "user:42")).toBe("42");
      expect(normalizeScopeKey("project", PROJECT_A.toUpperCase())).toBe(
        PROJECT_A,
      );
      expect(normalizeScopeKey("org", "ignored")).toBeNull();

      expect(
        budgetMatchesContext(
          { scopeType: "user", scopeId: "42", enabled: true },
          { userId: "user:42" },
        ),
      ).toBe(true);
      expect(
        budgetMatchesContext(
          { scopeType: "user", scopeId: "42", enabled: false },
          { userId: "42" },
        ),
      ).toBe(false);
    });
  });

  describe("CRUD validation & audit logging", () => {
    it("creates, updates, and deletes budgets while writing audit actions", async () => {
      const { service, auditLogs } = createHarness();

      const created = await service.createBudget(
        {
          name: "Project A Daily Cap",
          scopeType: "project",
          scopeId: PROJECT_A.toUpperCase(),
          period: "daily",
          limitMicroUsd: 2_000_000,
          limitTokens: 500_000,
          softWarnPct: 75,
          hardAction: "downgrade_model",
          downgradeTargetModel: "gpt-4o-mini",
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );

      expect(created.scopeType).toBe("project");
      expect(created.scopeId).toBe(PROJECT_A);
      expect(created.createdBy).toBe(ADMIN_USER.id);
      expect(created.softWarnPct).toBe(75);
      expect(created.downgradeTargetModel).toBe("gpt-4o-mini");

      const updated = await service.updateBudget(
        created.id,
        {
          hardAction: "require_approval",
          softWarnPct: 85,
          limitMicroUsd: 3_000_000,
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );

      expect(updated.hardAction).toBe("require_approval");
      expect(updated.softWarnPct).toBe(85);
      expect(updated.limitMicroUsd).toBe(3_000_000);
      expect(updated.downgradeTargetModel).toBeNull();

      const deleted = await service.deleteBudget(created.id, ADMIN_USER);
      expect(deleted).toEqual({ deleted: true, id: created.id });

      expect(auditLogs.map((l) => l.action)).toEqual([
        QUOTA_GUARDRAIL_AUDIT_ACTIONS.create,
        QUOTA_GUARDRAIL_AUDIT_ACTIONS.update,
        QUOTA_GUARDRAIL_AUDIT_ACTIONS.delete,
      ]);
      expect(
        auditLogs.every((l) => l.resource === QUOTA_GUARDRAIL_AUDIT_RESOURCE),
      ).toBe(true);
      expect(auditLogs.every((l) => l.userId === ADMIN_USER.id)).toBe(true);
    });

    it("rejects invalid softWarnPct, missing downgradeTargetModel, and bad scopeId", async () => {
      const { service } = createHarness();

      await expect(
        service.createBudget(
          {
            name: "Bad warn low",
            scopeType: "org",
            period: "daily",
            limitMicroUsd: 1_000_000,
            softWarnPct: 0,
            hardAction: "block",
          },
          ADMIN_USER,
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.createBudget(
          {
            name: "Bad warn high",
            scopeType: "org",
            period: "daily",
            limitMicroUsd: 1_000_000,
            softWarnPct: 100,
            hardAction: "block",
          },
          ADMIN_USER,
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.createBudget(
          {
            name: "Missing downgrade target",
            scopeType: "org",
            period: "daily",
            limitMicroUsd: 1_000_000,
            hardAction: "downgrade_model",
          },
          ADMIN_USER,
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.createBudget(
          {
            name: "Org with scopeId",
            scopeType: "org",
            scopeId: "unexpected",
            period: "daily",
            limitMicroUsd: 1_000_000,
            hardAction: "warn_only",
          },
          ADMIN_USER,
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.createBudget(
          {
            name: "Project without scopeId",
            scopeType: "project",
            period: "daily",
            limitMicroUsd: 1_000_000,
            hardAction: "block",
          },
          ADMIN_USER,
        ),
      ).rejects.toThrow(BadRequestException);

      // Update transitioning to downgrade_model without target must also fail
      const okBudget = await service.createBudget(
        {
          name: "Valid Block",
          scopeType: "org",
          period: "monthly",
          limitMicroUsd: 5_000_000,
          hardAction: "block",
        },
        ADMIN_USER,
      );

      await expect(
        service.updateBudget(
          okBudget.id,
          { hardAction: "downgrade_model" },
          ADMIN_USER,
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.updateBudget(makeUuid(999), { enabled: false }, ADMIN_USER),
      ).rejects.toThrow(NotFoundException);

      await expect(
        service.deleteBudget(makeUuid(999), ADMIN_USER),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe("Live ai_usage_ledger enrichment, fail-open fallback & non-ADMIN scope isolation", () => {
    it("enriches budgets with live ai_usage_ledger spend/tokens and isolates non-ADMIN views", async () => {
      const { service } = createHarness({
        modelPriceRows: [
          {
            provider: "openai",
            model: "gpt-4o",
            inputMicroUsdPer1k: 5_000, // $0.005 / 1k in
            outputMicroUsdPer1k: 15_000, // $0.015 / 1k out
            effectiveFrom: new Date("2026-01-01T00:00:00Z"),
          },
        ],
        ledgerRows: [
          {
            providerId: "openai",
            model: "gpt-4o",
            userKey: "42",
            employeeKey: EMPLOYEE_A,
            projectKey: PROJECT_A,
            // Day: 100k in ($0.50 = 500_000) + 20k out ($0.30 = 300_000) = 800_000 micro-USD, 120k tokens
            dayTokensIn: "100000",
            dayTokensOut: "20000",
            dayCachedTokens: "0",
            dayCalls: "4",
            monthTokensIn: "200000",
            monthTokensOut: "40000",
            monthCachedTokens: "0",
            monthCalls: "8",
          },
          {
            providerId: "openai",
            model: "gpt-4o",
            userKey: "99",
            employeeKey: EMPLOYEE_B,
            projectKey: PROJECT_B,
            dayTokensIn: "50000",
            dayTokensOut: "10000",
            dayCachedTokens: "0",
            dayCalls: "2",
            monthTokensIn: "50000",
            monthTokensOut: "10000",
            monthCachedTokens: "0",
            monthCalls: "2",
          },
        ],
        projectMembersByUser: {
          [REGULAR_USER.id]: [PROJECT_A],
        },
        employeeGrants: [
          { employeeId: EMPLOYEE_A, userId: REGULAR_USER.id },
          { employeeId: EMPLOYEE_B, userId: 99 },
        ],
      });

      await service.createBudget(
        {
          name: "Org Daily",
          scopeType: "org",
          period: "daily",
          limitMicroUsd: 2_000_000,
          softWarnPct: 80,
          hardAction: "warn_only",
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );
      await service.createBudget(
        {
          name: "Project A Daily",
          scopeType: "project",
          scopeId: PROJECT_A,
          period: "daily",
          limitMicroUsd: 1_000_000,
          softWarnPct: 75,
          hardAction: "downgrade_model",
          downgradeTargetModel: "gpt-4o-mini",
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );
      await service.createBudget(
        {
          name: "Project B Daily (secret)",
          scopeType: "project",
          scopeId: PROJECT_B,
          period: "daily",
          limitMicroUsd: 1_000_000,
          hardAction: "block",
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );
      await service.createBudget(
        {
          name: "Bob User Daily",
          scopeType: "user",
          scopeId: "42",
          period: "daily",
          limitMicroUsd: 1_000_000,
          hardAction: "block",
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );
      await service.createBudget(
        {
          name: "Other User Daily (secret)",
          scopeType: "user",
          scopeId: "99",
          period: "daily",
          limitMicroUsd: 1_000_000,
          hardAction: "block",
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );

      // ADMIN sees all 5 budgets
      const adminList = await service.listBudgets({}, ADMIN_USER, MIDDAY_UTC8);
      expect(adminList.total).toBe(5);
      expect(adminList.ledgerDegraded).toBe(false);

      const orgView = adminList.items.find((b) => b.name === "Org Daily");
      // Org total day spend = 800_000 + 400_000 = 1_200_000 micro-USD
      expect(orgView?.spentMicroUsd).toBe(1_200_000);
      expect(orgView?.spentTokens).toBe(180_000);
      expect(orgView?.utilizationPct).toBe(60);
      expect(orgView?.projectedEndOfPeriodMicroUsd).toBe(2_400_000);
      expect(orgView?.projectedBreach).toBe(true);

      const projAView = adminList.items.find(
        (b) => b.name === "Project A Daily",
      );
      expect(projAView?.spentMicroUsd).toBe(800_000);
      expect(projAView?.utilizationPct).toBe(80);
      expect(projAView?.status).toBe("soft_warn");
      expect(projAView?.recommendedAction).toBe("warn_only");

      // Non-ADMIN sees ONLY org + Project A + own user (42) — NEVER Project B or user 99
      const userList = await service.listBudgets({}, REGULAR_USER, MIDDAY_UTC8);
      expect(userList.items.map((b) => b.name).sort()).toEqual([
        "Bob User Daily",
        "Org Daily",
        "Project A Daily",
      ]);
    });

    it("fails open to 0 spend when ai_usage_ledger table is unavailable", async () => {
      const { service } = createHarness({
        ledgerPrimaryError: new Error(
          'relation "ai_usage_ledger" does not exist',
        ),
        ledgerFallbackError: new Error(
          'relation "ai_usage_ledger" does not exist',
        ),
      });

      await service.createBudget(
        {
          name: "Org Monthly",
          scopeType: "org",
          period: "monthly",
          limitMicroUsd: 10_000_000,
          hardAction: "block",
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );

      const list = await service.listBudgets({}, ADMIN_USER, MIDDAY_UTC8);
      expect(list.ledgerDegraded).toBe(true);
      expect(list.items).toHaveLength(1);
      expect(list.items[0].spentMicroUsd).toBe(0);
      expect(list.items[0].spentTokens).toBe(0);
      expect(list.items[0].status).toBe("ok");
      expect(list.items[0].recommendedAction).toBe("allow");
    });

    it("falls back to direct ai_usage_ledger aggregation when joined tables are missing", async () => {
      const { service } = createHarness({
        ledgerPrimaryError: new Error(
          'relation "agent_sessions" does not exist',
        ),
        modelPriceRows: [
          {
            provider: "openai",
            model: "gpt-4o",
            inputMicroUsdPer1k: 10_000,
            outputMicroUsdPer1k: 10_000,
            effectiveFrom: new Date("2026-01-01T00:00:00Z"),
          },
        ],
        ledgerFallbackRows: [
          {
            providerId: "openai",
            model: "gpt-4o",
            userKey: "42",
            employeeKey: null,
            projectKey: null,
            dayTokensIn: "20000",
            dayTokensOut: "10000",
            dayCachedTokens: "0",
            dayCalls: "2",
            monthTokensIn: "20000",
            monthTokensOut: "10000",
            monthCachedTokens: "0",
            monthCalls: "2",
          },
        ],
      });

      await service.createBudget(
        {
          name: "User 42 Fallback Check",
          scopeType: "user",
          scopeId: "42",
          period: "daily",
          limitMicroUsd: 1_000_000,
          hardAction: "warn_only",
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );

      const list = await service.listBudgets({}, ADMIN_USER, MIDDAY_UTC8);
      expect(list.ledgerDegraded).toBe(false);
      expect(list.items[0].spentMicroUsd).toBe(300_000);
      expect(list.items[0].spentTokens).toBe(30_000);
      expect(list.items[0].utilizationPct).toBe(30);
    });
  });

  describe("Pre-flight evaluation across overlapping scopes & RBAC/route order", () => {
    it("evaluates overlapping enabled budgets with request estimate and returns strictest decision", async () => {
      const { service } = createHarness({
        modelPriceRows: [
          {
            provider: "openai",
            model: "gpt-4o",
            inputMicroUsdPer1k: 10_000,
            outputMicroUsdPer1k: 10_000,
            effectiveFrom: new Date("2026-01-01T00:00:00Z"),
          },
        ],
        ledgerRows: [
          {
            providerId: "openai",
            model: "gpt-4o",
            userKey: "42",
            employeeKey: EMPLOYEE_A,
            projectKey: PROJECT_A,
            // Day spend: 90k tokens * 10_000 / 1k = 900_000 micro-USD
            dayTokensIn: "50000",
            dayTokensOut: "40000",
            dayCachedTokens: "0",
            dayCalls: "5",
            monthTokensIn: "50000",
            monthTokensOut: "40000",
            monthCachedTokens: "0",
            monthCalls: "5",
          },
        ],
        projectMembersByUser: { [REGULAR_USER.id]: [PROJECT_A] },
        employeeGrants: [{ employeeId: EMPLOYEE_A, userId: REGULAR_USER.id }],
      });

      // Org: soft warn only (limit 1_000_000, spend 900_000 -> soft_warn)
      await service.createBudget(
        {
          name: "Org Warn",
          scopeType: "org",
          period: "daily",
          limitMicroUsd: 1_100_000,
          softWarnPct: 80,
          hardAction: "warn_only",
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );
      // Project A: downgrade_model at 950_000 (900k + 100k est = 1_000_000 >= 950_000 -> downgrade)
      await service.createBudget(
        {
          name: "Project Downgrade",
          scopeType: "project",
          scopeId: PROJECT_A,
          period: "daily",
          limitMicroUsd: 950_000,
          softWarnPct: 80,
          hardAction: "downgrade_model",
          downgradeTargetModel: "gpt-4o-mini",
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );
      // Disabled block rule must NOT participate
      await service.createBudget(
        {
          name: "Disabled Block",
          scopeType: "org",
          period: "daily",
          limitMicroUsd: 100_000,
          hardAction: "block",
          enabled: false,
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );

      const firstEval = await service.evaluateGuardrails(
        {
          projectId: PROJECT_A,
          employeeId: EMPLOYEE_A,
          estimatedRequestMicroUsd: 100_000,
          estimatedRequestTokens: 10_000,
        },
        REGULAR_USER,
        MIDDAY_UTC8,
      );

      expect(firstEval.decision).toBe("downgrade_model");
      expect(firstEval.downgradeTargetModel).toBe("gpt-4o-mini");
      expect(firstEval.matchedBudgets).toHaveLength(2);
      expect(firstEval.matchedBudgets[0].recommendedAction).toBe(
        "downgrade_model",
      );
      expect(firstEval.matchedBudgets[0].effectiveMicroUsd).toBe(1_000_000);

      // Now add a stricter employee require_approval budget + user block budget
      await service.createBudget(
        {
          name: "Employee Approval",
          scopeType: "employee",
          scopeId: EMPLOYEE_A,
          period: "daily",
          limitMicroUsd: 950_000,
          hardAction: "require_approval",
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );

      const secondEval = await service.evaluateGuardrails(
        {
          projectId: PROJECT_A,
          employeeId: EMPLOYEE_A,
          estimatedRequestMicroUsd: 100_000,
        },
        REGULAR_USER,
        MIDDAY_UTC8,
      );
      expect(secondEval.decision).toBe("require_approval");
      expect(secondEval.downgradeTargetModel).toBeNull();

      // Add user block budget -> non-ADMIN omitting userId auto-resolves to own ID (42) -> block!
      await service.createBudget(
        {
          name: "User 42 Hard Block",
          scopeType: "user",
          scopeId: "42",
          period: "daily",
          limitMicroUsd: 950_000,
          hardAction: "block",
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );

      const thirdEval = await service.evaluateGuardrails(
        {
          projectId: PROJECT_A,
          employeeId: EMPLOYEE_A,
          estimatedRequestMicroUsd: 100_000,
        },
        REGULAR_USER,
        MIDDAY_UTC8,
      );
      expect(thirdEval.decision).toBe("block");
      expect(thirdEval.downgradeTargetModel).toBeNull();
      expect(thirdEval.matchedBudgets).toHaveLength(4);
    });

    it("prevents non-ADMIN from probing another user or inaccessible project/employee", async () => {
      const { service } = createHarness({
        projectMembersByUser: { [REGULAR_USER.id]: [PROJECT_A] },
        employeeGrants: [
          { employeeId: EMPLOYEE_A, userId: REGULAR_USER.id },
          { employeeId: EMPLOYEE_B, userId: 99 },
        ],
      });

      await expect(
        service.evaluateGuardrails({ userId: "99" }, REGULAR_USER, MIDDAY_UTC8),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        service.evaluateGuardrails(
          { projectId: PROJECT_B },
          REGULAR_USER,
          MIDDAY_UTC8,
        ),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        service.evaluateGuardrails(
          { employeeId: EMPLOYEE_B },
          REGULAR_USER,
          MIDDAY_UTC8,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it("derives non-ADMIN employee scope strictly from active non-expired user employee_grant (blocks ungranted project_id IS NULL employees)", async () => {
      const EMPLOYEE_GLOBAL_UNGRANTED = "55555555-5555-4555-8555-555555555555";
      const EMPLOYEE_EXPIRED = "66666666-6666-4666-8666-666666666666";
      const EMPLOYEE_REVOKED = "77777777-7777-4777-8777-777777777777";
      const EMPLOYEE_SYSTEM_ONLY = "88888888-8888-4888-8888-888888888888";

      const { service, dataSource } = createHarness({
        projectMembersByUser: { [REGULAR_USER.id]: [PROJECT_A] },
        grantNow: MIDDAY_UTC8,
        employeeGrants: [
          // Active non-expired user grant -> MUST be accessible
          {
            employeeId: EMPLOYEE_A,
            userId: REGULAR_USER.id,
            principalKind: "user",
            status: "active",
            expiryAt: new Date(MIDDAY_UTC8.getTime() + 86_400_000),
          },
          // Expired grant -> MUST NOT be accessible
          {
            employeeId: EMPLOYEE_EXPIRED,
            userId: REGULAR_USER.id,
            principalKind: "user",
            status: "active",
            expiryAt: new Date(MIDDAY_UTC8.getTime() - 1_000),
          },
          // Revoked grant -> MUST NOT be accessible
          {
            employeeId: EMPLOYEE_REVOKED,
            userId: REGULAR_USER.id,
            principalKind: "user",
            status: "revoked",
            expiryAt: null,
          },
          // System principal grant -> MUST NOT be accessible to user principal
          {
            employeeId: EMPLOYEE_SYSTEM_ONLY,
            userId: REGULAR_USER.id,
            principalKind: "system",
            status: "active",
            expiryAt: null,
          },
          // EMPLOYEE_GLOBAL_UNGRANTED has NO grant for REGULAR_USER at all
          // (even if its employee.project_id were NULL in the employee table).
          {
            employeeId: EMPLOYEE_GLOBAL_UNGRANTED,
            userId: 99,
            principalKind: "user",
            status: "active",
            expiryAt: null,
          },
        ],
      });

      await service.createBudget(
        {
          name: "Granted Employee A",
          scopeType: "employee",
          scopeId: EMPLOYEE_A,
          period: "daily",
          limitMicroUsd: 1_000_000,
          hardAction: "warn_only",
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );
      for (const [label, empId] of [
        ["Global Ungranted Employee", EMPLOYEE_GLOBAL_UNGRANTED],
        ["Expired Grant Employee", EMPLOYEE_EXPIRED],
        ["Revoked Grant Employee", EMPLOYEE_REVOKED],
        ["System Grant Employee", EMPLOYEE_SYSTEM_ONLY],
      ] as const) {
        await service.createBudget(
          {
            name: label,
            scopeType: "employee",
            scopeId: empId,
            period: "daily",
            limitMicroUsd: 1_000_000,
            hardAction: "block",
          },
          ADMIN_USER,
          MIDDAY_UTC8,
        );
      }

      // Non-ADMIN listBudgets sees ONLY the active non-expired user-granted employee
      const list = await service.listBudgets({}, REGULAR_USER, MIDDAY_UTC8);
      expect(list.items.map((b) => b.name)).toEqual(["Granted Employee A"]);

      // Non-ADMIN evaluateGuardrails succeeds for granted EMPLOYEE_A
      const grantedEval = await service.evaluateGuardrails(
        { employeeId: EMPLOYEE_A },
        REGULAR_USER,
        MIDDAY_UTC8,
      );
      expect(grantedEval.matchedBudgets).toHaveLength(1);
      expect(grantedEval.matchedBudgets[0].scopeId).toBe(EMPLOYEE_A);

      // Non-ADMIN evaluateGuardrails is Forbidden for ungranted (incl. project_id IS NULL), expired, revoked, system
      for (const blockedEmpId of [
        EMPLOYEE_GLOBAL_UNGRANTED,
        EMPLOYEE_EXPIRED,
        EMPLOYEE_REVOKED,
        EMPLOYEE_SYSTEM_ONLY,
      ]) {
        await expect(
          service.evaluateGuardrails(
            { employeeId: blockedEmpId },
            REGULAR_USER,
            MIDDAY_UTC8,
          ),
        ).rejects.toThrow(ForbiddenException);
      }

      // Verify SQL queries hit employee_grant with exact predicates and NEVER fall back to `FROM "employee"`
      const executedSql = dataSource.query.mock.calls.map((c) => String(c[0]));
      const grantQueries = executedSql.filter((s) =>
        s.includes('FROM "employee_grant"'),
      );
      expect(grantQueries.length).toBeGreaterThan(0);
      expect(grantQueries[0]).toContain("\"principal_kind\" = 'user'");
      expect(grantQueries[0]).toContain("\"status\" = 'active'");
      expect(grantQueries[0]).toContain(
        '"expiry_at" IS NULL OR "expiry_at" > now()',
      );
      expect(
        executedSql.some((s) => /FROM\s+"employee"(?!_grant)/i.test(s)),
      ).toBe(false);
    });

    it("bills aggregated daily/monthly window sums at base rate without falsely tripping per-call >=200k 2x tiered pricing", async () => {
      // Model has base rate $10 / 1M in ($10_000 microUSD/1k) and $30 / 1M out ($30_000 microUSD/1k),
      // plus a 2x long-context tier for single calls >= 200k input tokens.
      // 50 small calls of 5k input + 1k output each => 250k input + 50k output in the daily window.
      // Must be billed at base rate: 250 * 10_000 + 50 * 30_000 = 4_000_000 micro-USD (NOT 8_000_000!).
      const { service } = createHarness({
        modelPriceRows: [
          {
            provider: "anthropic",
            model: "claude-sonnet-4",
            inputMicroUsdPer1k: 10_000,
            outputMicroUsdPer1k: 30_000,
            tieredPricing: [
              {
                minInputTokens: 200_000,
                inputMicroUsdPer1k: 20_000,
                outputMicroUsdPer1k: 60_000,
              },
            ],
            effectiveFrom: new Date("2026-01-01T00:00:00Z"),
          },
        ],
        ledgerRows: [
          {
            providerId: "anthropic",
            model: "claude-sonnet-4",
            userKey: "42",
            employeeKey: EMPLOYEE_A,
            projectKey: PROJECT_A,
            dayTokensIn: "250000", // 50 x 5k
            dayTokensOut: "50000", // 50 x 1k
            dayCachedTokens: "0",
            dayCalls: "50",
            monthTokensIn: "250000",
            monthTokensOut: "50000",
            monthCachedTokens: "0",
            monthCalls: "50",
          },
        ],
      });

      await service.createBudget(
        {
          name: "Org Daily Tiered-Safe Check",
          scopeType: "org",
          period: "daily",
          limitMicroUsd: 5_000_000,
          softWarnPct: 85,
          hardAction: "block",
        },
        ADMIN_USER,
        MIDDAY_UTC8,
      );

      const list = await service.listBudgets({}, ADMIN_USER, MIDDAY_UTC8);
      expect(list.items).toHaveLength(1);
      expect(list.items[0].spentMicroUsd).toBe(4_000_000);
      expect(list.items[0].spentTokens).toBe(300_000);
      // 4_000_000 / 5_000_000 = 80% < 85% softWarnPct => ok/allow (would have falsely blocked at 160% if 2x tier tripped!)
      expect(list.items[0].utilizationPct).toBe(80);
      expect(list.items[0].status).toBe("ok");
      expect(list.items[0].recommendedAction).toBe("allow");
    });

    it("enforces JwtAuthGuard + @Roles, zero @WriteGuard, HTTP 200 on evaluate, and static routes before :id", () => {
      const controllerPath = Reflect.getMetadata(
        PATH_METADATA,
        QuotaGuardrailsController,
      );
      expect(controllerPath).toBe("quota-guardrails");

      const classGuards = Reflect.getMetadata(
        GUARDS_METADATA,
        QuotaGuardrailsController,
      ) as unknown[];
      expect(classGuards).toContain(JwtAuthGuard);

      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, QuotaGuardrailsController),
      ).toBeUndefined();

      const proto = QuotaGuardrailsController.prototype;
      const methods = Object.getOwnPropertyNames(proto).filter(
        (m) => m !== "constructor",
      );

      const routePaths: Array<{ method: string; path: string }> = [];
      for (const methodName of methods) {
        const handler = (proto as unknown as Record<string, unknown>)[
          methodName
        ] as (...args: unknown[]) => unknown;
        expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toBeUndefined();
        const path = Reflect.getMetadata(PATH_METADATA, handler) as string;
        routePaths.push({ method: methodName, path });
      }

      // Every static route must precede any `:id` parameter route
      const firstParamIdx = routePaths.findIndex((r) => r.path.includes(":"));
      const lastStaticIdx = routePaths.reduce(
        (acc, r, idx) => (!r.path.includes(":") ? idx : acc),
        -1,
      );
      expect(firstParamIdx).toBeGreaterThan(-1);
      expect(lastStaticIdx).toBeLessThan(firstParamIdx);

      // Verify exact RBAC roles
      expect(Reflect.getMetadata(ROLES_KEY, proto.listBudgets)).toEqual([
        UserRole.ADMIN,
        UserRole.USER,
      ]);
      expect(Reflect.getMetadata(ROLES_KEY, proto.createBudget)).toEqual([
        UserRole.ADMIN,
      ]);
      expect(Reflect.getMetadata(ROLES_KEY, proto.evaluate)).toEqual([
        UserRole.ADMIN,
        UserRole.USER,
      ]);
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.evaluate)).toBe(
        HttpStatus.OK,
      );
      expect(Reflect.getMetadata(ROLES_KEY, proto.updateBudget)).toEqual([
        UserRole.ADMIN,
      ]);
      expect(Reflect.getMetadata(ROLES_KEY, proto.deleteBudget)).toEqual([
        UserRole.ADMIN,
      ]);
    });
  });
});
