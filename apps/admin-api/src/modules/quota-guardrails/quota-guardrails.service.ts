// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1083 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, FindOptionsWhere, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import {
  computeCallCostMicroUsd,
  createPriceBook,
  loadModelPriceRows,
  lookupModelPrice,
  mergeConfigPrices,
  MODEL_PRICES_CONFIG_KEYS,
  type ModelPrice,
  type PriceBook,
} from "../cost-attribution/cost-attribution.pricing";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateQuotaBudgetDto,
  DeleteQuotaBudgetResponseDto,
  EvaluateQuotaGuardrailDto,
  EvaluateQuotaGuardrailResponseDto,
  ListQuotaBudgetsQueryDto,
  MAX_QUOTA_BUDGET_NAME_LENGTH,
  MAX_QUOTA_MICRO_USD,
  MAX_QUOTA_MODEL_NAME_LENGTH,
  MAX_QUOTA_SCOPE_ID_LENGTH,
  MAX_QUOTA_TOKENS,
  MatchedQuotaBudgetEvaluationDto,
  QuotaBudgetEnrichedViewDto,
  QuotaBudgetListResponseDto,
  toQuotaBudgetEnrichedView,
  UpdateQuotaBudgetDto,
} from "./dto/quota-guardrails.dto";
import {
  DEFAULT_QUOTA_SOFT_WARN_PCT,
  MAX_QUOTA_SOFT_WARN_PCT,
  MIN_QUOTA_SOFT_WARN_PCT,
  QUOTA_BUDGET_HARD_ACTIONS,
  QUOTA_BUDGET_PERIODS,
  QUOTA_BUDGET_SCOPE_TYPES,
  QuotaGuardrailBudget,
  type QuotaBudgetHardAction,
  type QuotaBudgetPeriod,
  type QuotaBudgetScopeType,
} from "./entities/quota-guardrail-budget.entity";
import {
  budgetMatchesContext,
  computePeriodWindow,
  evaluateBudgetUtilization,
  normalizeScopeKey,
  QUOTA_DECISION_PRECEDENCE,
  QUOTA_SCOPE_SPECIFICITY,
  resolveStrictestBudgetDecision,
  type QuotaPeriodWindow,
} from "./quota-guardrails.util";

export const QUOTA_GUARDRAIL_AUDIT_RESOURCE = "quota_guardrail_budget";

export const QUOTA_GUARDRAIL_AUDIT_ACTIONS = {
  create: "quota_guardrail.create",
  update: "quota_guardrail.update",
  delete: "quota_guardrail.delete",
} as const;

interface RawLedgerAggregateRow {
  providerId?: unknown;
  model?: unknown;
  userKey?: unknown;
  employeeKey?: unknown;
  projectKey?: unknown;
  dayTokensIn?: unknown;
  dayTokensOut?: unknown;
  dayCachedTokens?: unknown;
  dayCalls?: unknown;
  monthTokensIn?: unknown;
  monthTokensOut?: unknown;
  monthCachedTokens?: unknown;
  monthCalls?: unknown;
}

interface PeriodSpendAccumulator {
  spentMicroUsd: bigint;
  spentTokens: number;
  unpricedCalls: number;
}

interface DualPeriodSpendAccumulator {
  daily: PeriodSpendAccumulator;
  monthly: PeriodSpendAccumulator;
}

interface LedgerSpendIndex {
  ledgerDegraded: boolean;
  dailyWindow: QuotaPeriodWindow;
  monthlyWindow: QuotaPeriodWindow;
  org: DualPeriodSpendAccumulator;
  project: Map<string, DualPeriodSpendAccumulator>;
  employee: Map<string, DualPeriodSpendAccumulator>;
  user: Map<string, DualPeriodSpendAccumulator>;
}

interface AccessibleScopeSnapshot {
  isAdmin: boolean;
  actorUserId: number | null;
  projectIds: Set<string>;
  employeeIds: Set<string>;
}

const SQL_LEDGER_FULL_SCOPED = `
  SELECT
    COALESCE(NULLIF(btrim(l."providerId"), ''), '') AS "providerId",
    COALESCE(NULLIF(btrim(l."model"), ''), '') AS "model",
    NULLIF(
      btrim(
        COALESCE(
          NULLIF(btrim(l."callerUserId"), ''),
          u."id"::text,
          CASE
            WHEN s."createdBy" LIKE 'user:%'
            THEN NULLIF(btrim(substring(s."createdBy" FROM 6)), '')
            ELSE NULL
          END
        )
      ),
      ''
    ) AS "userKey",
    LOWER(
      COALESCE(
        NULLIF(btrim(s."contextJson" ->> 'employeeId'), ''),
        NULLIF(btrim(s."contextJson" -> 'extra' ->> 'employeeId'), '')
      )
    ) AS "employeeKey",
    LOWER(
      COALESCE(
        NULLIF(btrim(s."contextJson" ->> 'projectId'), ''),
        NULLIF(btrim(s."scopeJson" ->> 'projectId'), ''),
        CASE
          WHEN jsonb_typeof(s."scopeJson" -> 'projects') = 'array'
            AND jsonb_array_length(s."scopeJson" -> 'projects') = 1
          THEN NULLIF(btrim(s."scopeJson" -> 'projects' ->> 0), '')
          ELSE NULL
        END,
        e."project_id"::text
      )
    ) AS "projectKey",
    COALESCE(SUM(GREATEST(COALESCE(l."tokensIn", 0), 0)) FILTER (WHERE l."createdAt" >= $1), 0)::bigint AS "dayTokensIn",
    COALESCE(SUM(GREATEST(COALESCE(l."tokensOut", 0), 0)) FILTER (WHERE l."createdAt" >= $1), 0)::bigint AS "dayTokensOut",
    COALESCE(SUM(GREATEST(COALESCE(l."cachedTokens", 0), 0)) FILTER (WHERE l."createdAt" >= $1), 0)::bigint AS "dayCachedTokens",
    COALESCE(SUM(GREATEST(COALESCE(l."callCount", 1), 0)) FILTER (WHERE l."createdAt" >= $1), 0)::bigint AS "dayCalls",
    COALESCE(SUM(GREATEST(COALESCE(l."tokensIn", 0), 0)), 0)::bigint AS "monthTokensIn",
    COALESCE(SUM(GREATEST(COALESCE(l."tokensOut", 0), 0)), 0)::bigint AS "monthTokensOut",
    COALESCE(SUM(GREATEST(COALESCE(l."cachedTokens", 0), 0)), 0)::bigint AS "monthCachedTokens",
    COALESCE(SUM(GREATEST(COALESCE(l."callCount", 1), 0)), 0)::bigint AS "monthCalls"
  FROM "ai_usage_ledger" l
  LEFT JOIN "agent_sessions" s ON s."id" = l."sessionId"
  LEFT JOIN "employee" e
    ON e."id"::text = LOWER(
      COALESCE(
        NULLIF(btrim(s."contextJson" ->> 'employeeId'), ''),
        NULLIF(btrim(s."contextJson" -> 'extra' ->> 'employeeId'), '')
      )
    )
  LEFT JOIN "users" u ON s."createdBy" = 'user:' || u."username"
  WHERE l."createdAt" >= $2
    AND l."status" <> 'quota_rejected'
  GROUP BY 1, 2, 3, 4, 5
`;

const SQL_LEDGER_DIRECT_FALLBACK = `
  SELECT
    COALESCE(NULLIF(btrim(l."providerId"), ''), '') AS "providerId",
    COALESCE(NULLIF(btrim(l."model"), ''), '') AS "model",
    NULLIF(btrim(l."callerUserId"), '') AS "userKey",
    NULL::text AS "employeeKey",
    NULL::text AS "projectKey",
    COALESCE(SUM(GREATEST(COALESCE(l."tokensIn", 0), 0)) FILTER (WHERE l."createdAt" >= $1), 0)::bigint AS "dayTokensIn",
    COALESCE(SUM(GREATEST(COALESCE(l."tokensOut", 0), 0)) FILTER (WHERE l."createdAt" >= $1), 0)::bigint AS "dayTokensOut",
    COALESCE(SUM(GREATEST(COALESCE(l."cachedTokens", 0), 0)) FILTER (WHERE l."createdAt" >= $1), 0)::bigint AS "dayCachedTokens",
    COALESCE(SUM(GREATEST(COALESCE(l."callCount", 1), 0)) FILTER (WHERE l."createdAt" >= $1), 0)::bigint AS "dayCalls",
    COALESCE(SUM(GREATEST(COALESCE(l."tokensIn", 0), 0)), 0)::bigint AS "monthTokensIn",
    COALESCE(SUM(GREATEST(COALESCE(l."tokensOut", 0), 0)), 0)::bigint AS "monthTokensOut",
    COALESCE(SUM(GREATEST(COALESCE(l."cachedTokens", 0), 0)), 0)::bigint AS "monthCachedTokens",
    COALESCE(SUM(GREATEST(COALESCE(l."callCount", 1), 0)), 0)::bigint AS "monthCalls"
  FROM "ai_usage_ledger" l
  WHERE l."createdAt" >= $2
    AND l."status" <> 'quota_rejected'
  GROUP BY 1, 2, 3
`;

const SQL_MODEL_PRICES_FULL = `
  SELECT
    "provider",
    "model",
    "inputMicroUsdPer1k",
    "outputMicroUsdPer1k",
    "cacheReadMicroUsdPer1k",
    "cacheWriteMicroUsdPer1k",
    "tieredPricing",
    "effectiveFrom"
  FROM "model_prices"
  ORDER BY "effectiveFrom" DESC
  LIMIT 10000
`;

const SQL_MODEL_PRICES_LEGACY = `
  SELECT
    "provider",
    "model",
    "inputMicroUsdPer1k",
    "outputMicroUsdPer1k",
    "effectiveFrom"
  FROM "model_prices"
  ORDER BY "effectiveFrom" DESC
  LIMIT 10000
`;

function createEmptyDualAccumulator(): DualPeriodSpendAccumulator {
  return {
    daily: { spentMicroUsd: 0n, spentTokens: 0, unpricedCalls: 0 },
    monthly: { spentMicroUsd: 0n, spentTokens: 0, unpricedCalls: 0 },
  };
}

function addSpendToDualAccumulator(
  acc: DualPeriodSpendAccumulator,
  delta: {
    dayCostMicroUsd: bigint;
    dayTokens: number;
    dayUnpricedCalls: number;
    monthCostMicroUsd: bigint;
    monthTokens: number;
    monthUnpricedCalls: number;
  },
): void {
  acc.daily.spentMicroUsd += delta.dayCostMicroUsd;
  acc.daily.spentTokens += delta.dayTokens;
  acc.daily.unpricedCalls += delta.dayUnpricedCalls;
  acc.monthly.spentMicroUsd += delta.monthCostMicroUsd;
  acc.monthly.spentTokens += delta.monthTokens;
  acc.monthly.unpricedCalls += delta.monthUnpricedCalls;
}

function getOrCreateDual(
  map: Map<string, DualPeriodSpendAccumulator>,
  key: string,
): DualPeriodSpendAccumulator {
  let acc = map.get(key);
  if (!acc) {
    acc = createEmptyDualAccumulator();
    map.set(key, acc);
  }
  return acc;
}

function toNonNegativeInt(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(value));
  }
  if (typeof value === "bigint" && value > 0n) {
    const num = Number(value);
    return Number.isFinite(num)
      ? Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(num))
      : Number.MAX_SAFE_INTEGER;
  }
  if (typeof value === "string") {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(parsed));
    }
  }
  return 0;
}

function bigintToSafeNumber(value: bigint): number {
  if (value <= 0n) return 0;
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  return value >= maxSafe ? Number.MAX_SAFE_INTEGER : Number(value);
}

function isUndefinedColumnError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as Record<string, unknown>;
  const code =
    typeof rec.code === "string"
      ? rec.code
      : typeof (rec.driverError as Record<string, unknown> | undefined)
            ?.code === "string"
        ? String((rec.driverError as Record<string, unknown>).code)
        : "";
  if (code === "42703") return true;
  const msg = typeof rec.message === "string" ? rec.message : "";
  return /column .* does not exist/i.test(msg);
}

function isAdminUser(user?: RequestUser | null): boolean {
  if (!user || isApiKeyUser(user)) return false;
  return user.role === UserRole.ADMIN;
}

function resolveActorUserId(user?: RequestUser | null): number | null {
  if (!user) return null;
  if (isApiKeyUser(user)) {
    return Number.isInteger(user.userId) && user.userId > 0
      ? user.userId
      : null;
  }
  return Number.isInteger(user.id) && user.id > 0 ? user.id : null;
}

function resolveAuditActor(user?: RequestUser | null): {
  userId?: number;
  username?: string;
} {
  if (!user) return {};
  if (isApiKeyUser(user)) {
    return {
      userId: user.userId,
      username: `apiKey:${user.keyPrefix}`,
    };
  }
  return {
    userId: user.id,
    username: user.username,
  };
}

function normalizeRequiredName(raw: string | undefined): string {
  const cleaned = typeof raw === "string" ? raw.trim() : "";
  if (!cleaned) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "name must be a non-empty string.",
    });
  }
  if (cleaned.length > MAX_QUOTA_BUDGET_NAME_LENGTH) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `name must be at most ${MAX_QUOTA_BUDGET_NAME_LENGTH} characters.`,
    });
  }
  return cleaned;
}

function validateScopeType(raw: unknown): QuotaBudgetScopeType {
  if (
    typeof raw !== "string" ||
    !(QUOTA_BUDGET_SCOPE_TYPES as readonly string[]).includes(raw)
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `scopeType must be one of: ${QUOTA_BUDGET_SCOPE_TYPES.join(", ")}.`,
    });
  }
  return raw as QuotaBudgetScopeType;
}

function validatePeriod(raw: unknown): QuotaBudgetPeriod {
  if (
    typeof raw !== "string" ||
    !(QUOTA_BUDGET_PERIODS as readonly string[]).includes(raw)
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `period must be one of: ${QUOTA_BUDGET_PERIODS.join(", ")}.`,
    });
  }
  return raw as QuotaBudgetPeriod;
}

function validateHardAction(raw: unknown): QuotaBudgetHardAction {
  if (
    typeof raw !== "string" ||
    !(QUOTA_BUDGET_HARD_ACTIONS as readonly string[]).includes(raw)
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `hardAction must be one of: ${QUOTA_BUDGET_HARD_ACTIONS.join(", ")}.`,
    });
  }
  return raw as QuotaBudgetHardAction;
}

function validateScopeId(
  scopeType: QuotaBudgetScopeType,
  rawScopeId: string | null | undefined,
): string | null {
  if (scopeType === "org") {
    if (
      rawScopeId !== undefined &&
      rawScopeId !== null &&
      String(rawScopeId).trim().length > 0
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "scopeId must be null or omitted when scopeType is 'org'.",
      });
    }
    return null;
  }
  const normalized = normalizeScopeKey(scopeType, rawScopeId);
  if (!normalized) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `scopeId is required when scopeType is '${scopeType}'.`,
    });
  }
  if (normalized.length > MAX_QUOTA_SCOPE_ID_LENGTH) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `scopeId must be at most ${MAX_QUOTA_SCOPE_ID_LENGTH} characters.`,
    });
  }
  return normalized;
}

function validatePositiveBigIntField(
  raw: number | undefined,
  fieldName: string,
  max: number,
): number {
  if (
    typeof raw !== "number" ||
    !Number.isFinite(raw) ||
    !Number.isInteger(raw) ||
    raw < 1 ||
    raw > max
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must be an integer between 1 and ${max}.`,
    });
  }
  return raw;
}

function validateOptionalPositiveTokens(
  raw: number | null | undefined,
): number | null {
  if (raw === undefined || raw === null) return null;
  return validatePositiveBigIntField(raw, "limitTokens", MAX_QUOTA_TOKENS);
}

function validateSoftWarnPct(raw: number | undefined): number {
  const value = raw ?? DEFAULT_QUOTA_SOFT_WARN_PCT;
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < MIN_QUOTA_SOFT_WARN_PCT ||
    value > MAX_QUOTA_SOFT_WARN_PCT
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `softWarnPct must be an integer between ${MIN_QUOTA_SOFT_WARN_PCT} and ${MAX_QUOTA_SOFT_WARN_PCT}.`,
    });
  }
  return value;
}

function validateDowngradeTargetModel(
  hardAction: QuotaBudgetHardAction,
  rawModel: string | null | undefined,
): string | null {
  const cleaned =
    rawModel === undefined || rawModel === null ? "" : String(rawModel).trim();
  if (cleaned.length > MAX_QUOTA_MODEL_NAME_LENGTH) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `downgradeTargetModel must be at most ${MAX_QUOTA_MODEL_NAME_LENGTH} characters.`,
    });
  }
  if (hardAction === "downgrade_model") {
    if (!cleaned) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "downgradeTargetModel is required when hardAction is 'downgrade_model'.",
      });
    }
    return cleaned;
  }
  return cleaned.length > 0 ? cleaned : null;
}

function validateOptionalEstimate(
  raw: number | undefined,
  fieldName: string,
  max: number,
): number {
  if (raw === undefined || raw === null) return 0;
  if (
    typeof raw !== "number" ||
    !Number.isFinite(raw) ||
    !Number.isInteger(raw) ||
    raw < 0 ||
    raw > max
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must be an integer between 0 and ${max}.`,
    });
  }
  return raw;
}

/**
 * 实时多作用域 AI 预算护栏、燃烧率预测与自动限流服务。
 *
 * - 支持 `org` / `project` / `employee` / `user` 四级重叠预算与 `daily` / `monthly` 窗口；
 * - 实时读取 `ai_usage_ledger`（结合 `model_prices` / `system_configs` 价目表）聚合微美元与 Token 消耗，
 *   台账表不可用时 fail-open 降级为 0 消耗且通过 `ledgerDegraded: true` 如实标记；
 * - 预检评估（`evaluateGuardrails`）跨重叠作用域采用 fail-closed 最严优先序：
 *   `block > require_approval > downgrade_model > warn_only > allow`。
 */
@Injectable()
export class QuotaGuardrailsService {
  private readonly logger = new Logger(QuotaGuardrailsService.name);

  constructor(
    @InjectRepository(QuotaGuardrailBudget)
    private readonly budgetRepo: Repository<QuotaGuardrailBudget>,
    @Optional()
    private readonly dataSource: DataSource | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  async listBudgets(
    query: ListQuotaBudgetsQueryDto = {},
    user?: RequestUser | null,
    now: Date = new Date(),
  ): Promise<QuotaBudgetListResponseDto> {
    const where: FindOptionsWhere<QuotaGuardrailBudget> = {};
    if (query.scopeType) {
      where.scopeType = validateScopeType(query.scopeType);
    }
    if (query.period) {
      where.period = validatePeriod(query.period);
    }
    if (typeof query.enabled === "boolean") {
      where.enabled = query.enabled;
    }

    const [rows, scopeAccess, spendIndex] = await Promise.all([
      this.budgetRepo.find({
        where,
        order: { createdAt: "DESC" },
      }),
      this.resolveAccessibleScopes(user),
      this.loadLedgerSpendIndex(now),
    ]);

    const filterScopeId = query.scopeId?.trim() ?? "";

    const visibleRows = rows.filter((budget) => {
      if (filterScopeId) {
        const normalizedFilter = normalizeScopeKey(
          budget.scopeType,
          filterScopeId,
        );
        const normalizedRow = normalizeScopeKey(
          budget.scopeType,
          budget.scopeId,
        );
        if (normalizedFilter !== normalizedRow) return false;
      }
      return this.canUserReadBudget(budget, scopeAccess);
    });

    const items = visibleRows.map((budget) =>
      this.enrichBudget(budget, spendIndex),
    );

    return {
      items,
      total: items.length,
      evaluatedAt: now.toISOString(),
      ledgerDegraded: spendIndex.ledgerDegraded,
    };
  }

  async createBudget(
    dto: CreateQuotaBudgetDto,
    user?: RequestUser | null,
    now: Date = new Date(),
  ): Promise<QuotaBudgetEnrichedViewDto> {
    const name = normalizeRequiredName(dto.name);
    const scopeType = validateScopeType(dto.scopeType);
    const scopeId = validateScopeId(scopeType, dto.scopeId);
    const period = validatePeriod(dto.period);
    const limitMicroUsd = validatePositiveBigIntField(
      dto.limitMicroUsd,
      "limitMicroUsd",
      MAX_QUOTA_MICRO_USD,
    );
    const limitTokens = validateOptionalPositiveTokens(dto.limitTokens);
    const softWarnPct = validateSoftWarnPct(dto.softWarnPct);
    const hardAction = validateHardAction(dto.hardAction);
    const downgradeTargetModel = validateDowngradeTargetModel(
      hardAction,
      dto.downgradeTargetModel,
    );
    const enabled = dto.enabled ?? true;
    const createdBy = resolveActorUserId(user);

    const entity = this.budgetRepo.create({
      name,
      scopeType,
      scopeId,
      period,
      limitMicroUsd,
      limitTokens,
      softWarnPct,
      hardAction,
      downgradeTargetModel,
      enabled,
      createdBy,
    });

    const saved = await this.budgetRepo.save(entity);
    const actor = resolveAuditActor(user);

    await this.writeAudit({
      ...actor,
      action: "quota_guardrail.create",
      resource: QUOTA_GUARDRAIL_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        name: saved.name,
        scopeType: saved.scopeType,
        scopeId: saved.scopeId,
        period: saved.period,
        limitMicroUsd: saved.limitMicroUsd,
        limitTokens: saved.limitTokens,
        softWarnPct: saved.softWarnPct,
        hardAction: saved.hardAction,
        downgradeTargetModel: saved.downgradeTargetModel,
        enabled: saved.enabled,
      },
      result: "success",
    });

    const spendIndex = await this.loadLedgerSpendIndex(now);
    return this.enrichBudget(saved, spendIndex);
  }

  async updateBudget(
    id: string,
    dto: UpdateQuotaBudgetDto,
    user?: RequestUser | null,
    now: Date = new Date(),
  ): Promise<QuotaBudgetEnrichedViewDto> {
    const existing = await this.requireBudget(id);

    const nextName =
      dto.name !== undefined ? normalizeRequiredName(dto.name) : existing.name;
    const nextScopeType =
      dto.scopeType !== undefined
        ? validateScopeType(dto.scopeType)
        : existing.scopeType;

    let rawNextScopeId: string | null | undefined;
    if (dto.scopeId !== undefined) {
      rawNextScopeId = dto.scopeId;
    } else if (nextScopeType === "org") {
      rawNextScopeId = null;
    } else {
      rawNextScopeId = existing.scopeId;
    }
    const nextScopeId = validateScopeId(nextScopeType, rawNextScopeId);

    const nextPeriod =
      dto.period !== undefined ? validatePeriod(dto.period) : existing.period;
    const nextLimitMicroUsd =
      dto.limitMicroUsd !== undefined
        ? validatePositiveBigIntField(
            dto.limitMicroUsd,
            "limitMicroUsd",
            MAX_QUOTA_MICRO_USD,
          )
        : existing.limitMicroUsd;
    const nextLimitTokens =
      dto.limitTokens !== undefined
        ? validateOptionalPositiveTokens(dto.limitTokens)
        : existing.limitTokens;
    const nextSoftWarnPct =
      dto.softWarnPct !== undefined
        ? validateSoftWarnPct(dto.softWarnPct)
        : existing.softWarnPct;
    const nextHardAction =
      dto.hardAction !== undefined
        ? validateHardAction(dto.hardAction)
        : existing.hardAction;

    const rawNextDowngradeModel =
      dto.downgradeTargetModel !== undefined
        ? dto.downgradeTargetModel
        : nextHardAction === "downgrade_model"
          ? existing.downgradeTargetModel
          : null;
    const nextDowngradeTargetModel = validateDowngradeTargetModel(
      nextHardAction,
      rawNextDowngradeModel,
    );

    const nextEnabled =
      dto.enabled !== undefined ? Boolean(dto.enabled) : existing.enabled;

    existing.name = nextName;
    existing.scopeType = nextScopeType;
    existing.scopeId = nextScopeId;
    existing.period = nextPeriod;
    existing.limitMicroUsd = nextLimitMicroUsd;
    existing.limitTokens = nextLimitTokens;
    existing.softWarnPct = nextSoftWarnPct;
    existing.hardAction = nextHardAction;
    existing.downgradeTargetModel = nextDowngradeTargetModel;
    existing.enabled = nextEnabled;

    const saved = await this.budgetRepo.save(existing);
    const actor = resolveAuditActor(user);

    await this.writeAudit({
      ...actor,
      action: "quota_guardrail.update",
      resource: QUOTA_GUARDRAIL_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        name: saved.name,
        scopeType: saved.scopeType,
        scopeId: saved.scopeId,
        period: saved.period,
        limitMicroUsd: saved.limitMicroUsd,
        limitTokens: saved.limitTokens,
        softWarnPct: saved.softWarnPct,
        hardAction: saved.hardAction,
        downgradeTargetModel: saved.downgradeTargetModel,
        enabled: saved.enabled,
      },
      result: "success",
    });

    const spendIndex = await this.loadLedgerSpendIndex(now);
    return this.enrichBudget(saved, spendIndex);
  }

  async deleteBudget(
    id: string,
    user?: RequestUser | null,
  ): Promise<DeleteQuotaBudgetResponseDto> {
    const existing = await this.requireBudget(id);
    await this.budgetRepo.remove(existing);

    const actor = resolveAuditActor(user);
    await this.writeAudit({
      ...actor,
      action: "quota_guardrail.delete",
      resource: QUOTA_GUARDRAIL_AUDIT_RESOURCE,
      resourceId: existing.id,
      detail: {
        name: existing.name,
        scopeType: existing.scopeType,
        scopeId: existing.scopeId,
        period: existing.period,
      },
      result: "success",
    });

    return { deleted: true, id: existing.id };
  }

  async evaluateGuardrails(
    dto: EvaluateQuotaGuardrailDto = {},
    user?: RequestUser | null,
    now: Date = new Date(),
  ): Promise<EvaluateQuotaGuardrailResponseDto> {
    const estMicroUsd = validateOptionalEstimate(
      dto.estimatedRequestMicroUsd,
      "estimatedRequestMicroUsd",
      MAX_QUOTA_MICRO_USD,
    );
    const estTokens = validateOptionalEstimate(
      dto.estimatedRequestTokens,
      "estimatedRequestTokens",
      MAX_QUOTA_TOKENS,
    );

    const requestedProjectId = normalizeScopeKey("project", dto.projectId);
    const requestedEmployeeId = normalizeScopeKey("employee", dto.employeeId);
    const requestedUserId = normalizeScopeKey("user", dto.userId);

    const scopeAccess = await this.resolveAccessibleScopes(user);

    let effectiveUserId = requestedUserId;
    if (!scopeAccess.isAdmin) {
      const ownUserKey =
        scopeAccess.actorUserId !== null
          ? String(scopeAccess.actorUserId)
          : null;
      if (requestedUserId !== null && requestedUserId !== ownUserKey) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail: "Cannot evaluate quota guardrails for another user.",
        });
      }
      effectiveUserId = requestedUserId ?? ownUserKey;

      if (
        requestedProjectId !== null &&
        !scopeAccess.projectIds.has(requestedProjectId)
      ) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "Cannot evaluate quota guardrails for an inaccessible project.",
        });
      }
      if (
        requestedEmployeeId !== null &&
        !scopeAccess.employeeIds.has(requestedEmployeeId)
      ) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "Cannot evaluate quota guardrails for an inaccessible employee.",
        });
      }
    }

    const [enabledBudgets, spendIndex] = await Promise.all([
      this.budgetRepo.find({
        where: { enabled: true },
        order: { createdAt: "DESC" },
      }),
      this.loadLedgerSpendIndex(now),
    ]);

    const context = {
      projectId: requestedProjectId,
      employeeId: requestedEmployeeId,
      userId: effectiveUserId,
    };

    const matchedBudgets: MatchedQuotaBudgetEvaluationDto[] = [];

    for (const budget of enabledBudgets) {
      if (!budgetMatchesContext(budget, context)) {
        continue;
      }
      const spend = this.lookupBudgetSpend(budget, spendIndex);
      const window =
        budget.period === "monthly"
          ? spendIndex.monthlyWindow
          : spendIndex.dailyWindow;

      const effectiveMicroUsd = Math.min(
        Number.MAX_SAFE_INTEGER,
        spend.spentMicroUsd + estMicroUsd,
      );
      const effectiveTokens = Math.min(
        Number.MAX_SAFE_INTEGER,
        spend.spentTokens + estTokens,
      );

      const evaluation = evaluateBudgetUtilization({
        spentMicroUsd: effectiveMicroUsd,
        spentTokens: effectiveTokens,
        limitMicroUsd: budget.limitMicroUsd,
        limitTokens: budget.limitTokens,
        softWarnPct: budget.softWarnPct,
        elapsedFractionOfPeriod: window.elapsedFractionOfPeriod,
        hardAction: budget.hardAction,
      });

      matchedBudgets.push({
        budgetId: budget.id,
        name: budget.name,
        scopeType: budget.scopeType,
        scopeId: budget.scopeId ?? null,
        period: budget.period,
        limitMicroUsd: Number(budget.limitMicroUsd),
        limitTokens:
          budget.limitTokens === null || budget.limitTokens === undefined
            ? null
            : Number(budget.limitTokens),
        softWarnPct: Number(budget.softWarnPct),
        hardAction: budget.hardAction,
        downgradeTargetModel: budget.downgradeTargetModel ?? null,
        spentMicroUsd: spend.spentMicroUsd,
        spentTokens: spend.spentTokens,
        effectiveMicroUsd,
        effectiveTokens,
        utilizationPct: evaluation.utilizationPct,
        tokenUtilizationPct: evaluation.tokenUtilizationPct,
        projectedEndOfPeriodMicroUsd: evaluation.projectedEndOfPeriodMicroUsd,
        projectedEndOfPeriodTokens: evaluation.projectedEndOfPeriodTokens,
        projectedBreach: evaluation.projectedBreach,
        status: evaluation.status,
        recommendedAction: evaluation.recommendedAction,
      });
    }

    matchedBudgets.sort((a, b) => {
      const rankDiff =
        QUOTA_DECISION_PRECEDENCE[b.recommendedAction] -
        QUOTA_DECISION_PRECEDENCE[a.recommendedAction];
      if (rankDiff !== 0) return rankDiff;
      const peakA = Math.max(a.utilizationPct, a.tokenUtilizationPct ?? 0);
      const peakB = Math.max(b.utilizationPct, b.tokenUtilizationPct ?? 0);
      if (peakB !== peakA) return peakB - peakA;
      const specDiff =
        QUOTA_SCOPE_SPECIFICITY[b.scopeType] -
        QUOTA_SCOPE_SPECIFICITY[a.scopeType];
      if (specDiff !== 0) return specDiff;
      return a.budgetId.localeCompare(b.budgetId);
    });

    const resolved = resolveStrictestBudgetDecision(matchedBudgets);

    return {
      decision: resolved.decision,
      downgradeTargetModel: resolved.downgradeTargetModel,
      evaluatedAt: now.toISOString(),
      ledgerDegraded: spendIndex.ledgerDegraded,
      matchedBudgets,
    };
  }

  private enrichBudget(
    budget: QuotaGuardrailBudget,
    spendIndex: LedgerSpendIndex,
  ): QuotaBudgetEnrichedViewDto {
    const spend = this.lookupBudgetSpend(budget, spendIndex);
    const window =
      budget.period === "monthly"
        ? spendIndex.monthlyWindow
        : spendIndex.dailyWindow;

    const evaluation = evaluateBudgetUtilization({
      spentMicroUsd: spend.spentMicroUsd,
      spentTokens: spend.spentTokens,
      limitMicroUsd: budget.limitMicroUsd,
      limitTokens: budget.limitTokens,
      softWarnPct: budget.softWarnPct,
      elapsedFractionOfPeriod: window.elapsedFractionOfPeriod,
      hardAction: budget.hardAction,
    });

    return toQuotaBudgetEnrichedView(budget, spend, evaluation, window);
  }

  private lookupBudgetSpend(
    budget: Pick<QuotaGuardrailBudget, "scopeType" | "scopeId" | "period">,
    spendIndex: LedgerSpendIndex,
  ): {
    spentMicroUsd: number;
    spentTokens: number;
    unpricedCalls: number;
  } {
    let dual: DualPeriodSpendAccumulator | undefined;
    switch (budget.scopeType) {
      case "org":
        dual = spendIndex.org;
        break;
      case "project": {
        const key = normalizeScopeKey("project", budget.scopeId);
        dual = key ? spendIndex.project.get(key) : undefined;
        break;
      }
      case "employee": {
        const key = normalizeScopeKey("employee", budget.scopeId);
        dual = key ? spendIndex.employee.get(key) : undefined;
        break;
      }
      case "user": {
        const key = normalizeScopeKey("user", budget.scopeId);
        dual = key ? spendIndex.user.get(key) : undefined;
        break;
      }
      default:
        dual = undefined;
    }

    const bucket = dual
      ? budget.period === "monthly"
        ? dual.monthly
        : dual.daily
      : null;

    return {
      spentMicroUsd: bucket ? bigintToSafeNumber(bucket.spentMicroUsd) : 0,
      spentTokens: bucket ? bucket.spentTokens : 0,
      unpricedCalls: bucket ? bucket.unpricedCalls : 0,
    };
  }

  private canUserReadBudget(
    budget: QuotaGuardrailBudget,
    access: AccessibleScopeSnapshot,
  ): boolean {
    if (access.isAdmin) return true;
    switch (budget.scopeType) {
      case "org":
        return true;
      case "user": {
        if (access.actorUserId === null) return false;
        return (
          normalizeScopeKey("user", budget.scopeId) ===
          String(access.actorUserId)
        );
      }
      case "project": {
        const key = normalizeScopeKey("project", budget.scopeId);
        return key !== null && access.projectIds.has(key);
      }
      case "employee": {
        const key = normalizeScopeKey("employee", budget.scopeId);
        return key !== null && access.employeeIds.has(key);
      }
      default:
        return false;
    }
  }

  private async resolveAccessibleScopes(
    user?: RequestUser | null,
  ): Promise<AccessibleScopeSnapshot> {
    const actorUserId = resolveActorUserId(user);
    if (isAdminUser(user)) {
      return {
        isAdmin: true,
        actorUserId,
        projectIds: new Set<string>(),
        employeeIds: new Set<string>(),
      };
    }

    const projectIds = new Set<string>();
    const employeeIds = new Set<string>();

    if (actorUserId === null) {
      return {
        isAdmin: false,
        actorUserId: null,
        projectIds,
        employeeIds,
      };
    }

    try {
      const memberRows = (await this.runQuery(
        `SELECT "projectId"::text AS "projectId"
           FROM "project_members"
          WHERE "userId" = $1`,
        [actorUserId],
      )) as Array<{ projectId?: unknown }>;
      if (Array.isArray(memberRows)) {
        for (const row of memberRows) {
          const normalized = normalizeScopeKey(
            "project",
            typeof row?.projectId === "string" ? row.projectId : null,
          );
          if (normalized) projectIds.add(normalized);
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `quota guardrails project membership lookup failed (fail-closed): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    try {
      const empRows = (await this.runQuery(
        `SELECT DISTINCT "employee_id"::text AS "id"
           FROM "employee_grant"
          WHERE "user_id" = $1
            AND "principal_kind" = 'user'
            AND "status" = 'active'
            AND ("expiry_at" IS NULL OR "expiry_at" > now())`,
        [actorUserId],
      )) as Array<{ id?: unknown }>;

      if (Array.isArray(empRows)) {
        for (const row of empRows) {
          const normalized = normalizeScopeKey(
            "employee",
            typeof row?.id === "string" ? row.id : null,
          );
          if (normalized) employeeIds.add(normalized);
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `quota guardrails accessible employee grant lookup failed (fail-closed): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    return {
      isAdmin: false,
      actorUserId,
      projectIds,
      employeeIds,
    };
  }

  private async loadLedgerSpendIndex(now: Date): Promise<LedgerSpendIndex> {
    const dailyWindow = computePeriodWindow("daily", now);
    const monthlyWindow = computePeriodWindow("monthly", now);

    const index: LedgerSpendIndex = {
      ledgerDegraded: false,
      dailyWindow,
      monthlyWindow,
      org: createEmptyDualAccumulator(),
      project: new Map<string, DualPeriodSpendAccumulator>(),
      employee: new Map<string, DualPeriodSpendAccumulator>(),
      user: new Map<string, DualPeriodSpendAccumulator>(),
    };

    const [ledgerResult, priceBook] = await Promise.all([
      this.queryLedgerRows(dailyWindow.periodStart, monthlyWindow.periodStart),
      this.loadPriceBook(),
    ]);

    index.ledgerDegraded = ledgerResult.degraded;
    if (ledgerResult.rows.length === 0) {
      return index;
    }

    for (const row of ledgerResult.rows) {
      const providerId =
        typeof row.providerId === "string"
          ? row.providerId.trim().toLowerCase()
          : "";
      const model = typeof row.model === "string" ? row.model.trim() : "";

      const dayIn = toNonNegativeInt(row.dayTokensIn);
      const dayOut = toNonNegativeInt(row.dayTokensOut);
      const dayCached = toNonNegativeInt(row.dayCachedTokens);
      const dayCalls = toNonNegativeInt(row.dayCalls);

      const monthIn = toNonNegativeInt(row.monthTokensIn);
      const monthOut = toNonNegativeInt(row.monthTokensOut);
      const monthCached = toNonNegativeInt(row.monthCachedTokens);
      const monthCalls = toNonNegativeInt(row.monthCalls);

      const lookupKey =
        providerId && model ? `${providerId}/${model}` : model || providerId;
      const rawPrice = lookupModelPrice(priceBook, lookupKey);
      // Aggregated daily/monthly window sums represent many individual calls;
      // disable per-call long-context tiered pricing so cumulative token sums
      // never falsely trigger >=200k per-call multiplier tiers.
      const windowPrice: ModelPrice | undefined = rawPrice
        ? { ...rawPrice, tieredPricing: null }
        : undefined;

      const dayCost = computeCallCostMicroUsd(dayIn, dayOut, windowPrice, {
        cachedInputTokens: dayCached > 0 ? dayCached : undefined,
      });
      const monthCost = computeCallCostMicroUsd(
        monthIn,
        monthOut,
        windowPrice,
        {
          cachedInputTokens: monthCached > 0 ? monthCached : undefined,
        },
      );

      const delta = {
        dayCostMicroUsd: dayCost ?? 0n,
        dayTokens: dayIn + dayOut,
        dayUnpricedCalls: dayCost === null ? dayCalls : 0,
        monthCostMicroUsd: monthCost ?? 0n,
        monthTokens: monthIn + monthOut,
        monthUnpricedCalls: monthCost === null ? monthCalls : 0,
      };

      addSpendToDualAccumulator(index.org, delta);

      const projectKey = normalizeScopeKey(
        "project",
        typeof row.projectKey === "string" ? row.projectKey : null,
      );
      if (projectKey) {
        addSpendToDualAccumulator(
          getOrCreateDual(index.project, projectKey),
          delta,
        );
      }

      const employeeKey = normalizeScopeKey(
        "employee",
        typeof row.employeeKey === "string" ? row.employeeKey : null,
      );
      if (employeeKey) {
        addSpendToDualAccumulator(
          getOrCreateDual(index.employee, employeeKey),
          delta,
        );
      }

      const userKey = normalizeScopeKey(
        "user",
        typeof row.userKey === "string" || typeof row.userKey === "number"
          ? row.userKey
          : null,
      );
      if (userKey) {
        addSpendToDualAccumulator(getOrCreateDual(index.user, userKey), delta);
      }
    }

    return index;
  }

  private async queryLedgerRows(
    dayStart: Date,
    monthStart: Date,
  ): Promise<{ rows: RawLedgerAggregateRow[]; degraded: boolean }> {
    const params = [dayStart.toISOString(), monthStart.toISOString()];
    try {
      const rows = (await this.runQuery(
        SQL_LEDGER_FULL_SCOPED,
        params,
      )) as RawLedgerAggregateRow[];
      return { rows: Array.isArray(rows) ? rows : [], degraded: false };
    } catch (primaryErr: unknown) {
      this.logger.warn(
        `quota guardrails joined ai_usage_ledger query failed, trying direct fallback: ${
          primaryErr instanceof Error ? primaryErr.message : String(primaryErr)
        }`,
      );
      try {
        const rows = (await this.runQuery(
          SQL_LEDGER_DIRECT_FALLBACK,
          params,
        )) as RawLedgerAggregateRow[];
        return { rows: Array.isArray(rows) ? rows : [], degraded: false };
      } catch (fallbackErr: unknown) {
        this.logger.warn(
          `quota guardrails ai_usage_ledger query unavailable (fail-open to 0 spend): ${
            fallbackErr instanceof Error
              ? fallbackErr.message
              : String(fallbackErr)
          }`,
        );
        return { rows: [], degraded: true };
      }
    }
  }

  private async loadPriceBook(): Promise<PriceBook> {
    const book = createPriceBook();
    try {
      let rows: unknown;
      try {
        rows = await this.runQuery(SQL_MODEL_PRICES_FULL, []);
      } catch (err: unknown) {
        if (isUndefinedColumnError(err)) {
          rows = await this.runQuery(SQL_MODEL_PRICES_LEGACY, []);
        } else {
          throw err;
        }
      }
      if (Array.isArray(rows)) {
        loadModelPriceRows(rows, book);
      }
    } catch {
      // model_prices 表不存在或不可读时静默降级至 system_configs 单价表
    }

    try {
      const configRows = (await this.runQuery(
        `SELECT "key", "value"
           FROM "system_configs"
          WHERE "key" = ANY($1::text[])`,
        [Array.from(MODEL_PRICES_CONFIG_KEYS)],
      )) as Array<{ key?: unknown; value?: unknown }>;
      if (Array.isArray(configRows) && configRows.length > 0) {
        mergeConfigPrices(book, configRows);
      }
    } catch {
      // system_configs 不可读时按已有价目表继续（未定价调用如实计入 unpricedCalls）
    }

    return book;
  }

  private async runQuery(sql: string, params: unknown[]): Promise<unknown> {
    if (this.dataSource) {
      return this.dataSource.query(sql, params);
    }
    if (typeof this.budgetRepo.query === "function") {
      return this.budgetRepo.query(sql, params);
    }
    throw new Error("No SQL query runner available.");
  }

  private async requireBudget(id: string): Promise<QuotaGuardrailBudget> {
    const budget = await this.budgetRepo.findOne({ where: { id } });
    if (!budget) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Quota guardrail budget '${id}' not found.`,
      });
    }
    return budget;
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `quota guardrail audit write failed (fail-open): action=${payload.action} ` +
          `resourceId=${payload.resourceId ?? "-"} err=${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }
}
