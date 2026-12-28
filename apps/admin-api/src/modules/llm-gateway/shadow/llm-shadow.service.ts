import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { FindOptionsWhere, In, MoreThanOrEqual, Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../../common/utils/pagination-bounds.util";
import { unwrapPgReturningRows } from "../../../common/utils/pg-returning.util";
import { AuditService, type AuditLogPayload } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  CreateLlmShadowRuleDto,
  DeleteLlmShadowRuleResponseDto,
  GetLlmShadowReportsQueryDto,
  ListLlmShadowRulesQueryDto,
  LlmShadowReportResponseDto,
  LlmShadowRuleListResponseDto,
  LlmShadowRuleReportSummaryDto,
  LlmShadowRuleViewDto,
  MAX_SHADOW_COST_MICRO_USD,
  MAX_SHADOW_LATENCY_MS,
  RecordLlmShadowSampleDto,
  RecordLlmShadowSampleResponseDto,
  UpdateLlmShadowRuleDto,
  toLlmShadowRuleView,
  toLlmShadowSampleView,
} from "./dto/llm-shadow.dto";
import {
  DEFAULT_LLM_SHADOW_MAX_DAILY_COST_MICRO_USD,
  DEFAULT_LLM_SHADOW_SAMPLE_RATE_PCT,
  LlmShadowRule,
  MAX_LLM_SHADOW_SAMPLE_RATE_PCT,
  MIN_LLM_SHADOW_SAMPLE_RATE_PCT,
} from "./entities/llm-shadow-rule.entity";
import {
  LLM_SHADOW_SAMPLE_STATUSES,
  LlmShadowSample,
  type LlmShadowSampleStatus,
} from "./entities/llm-shadow-sample.entity";
import {
  DEFAULT_REPORT_WINDOW_HOURS,
  MAX_REPORT_WINDOW_HOURS,
  MIN_REPORT_WINDOW_HOURS,
  aggregateShadowRuleSamples,
  getShadowDayKey,
  isShadowRuleExpired,
  resolveEffectiveSpentTodayMicroUsd,
  scrubShadowDiffPreview,
} from "./llm-shadow.util";

export const LLM_SHADOW_AUDIT_RESOURCE = "llm_gateway_shadow_rule";

export const LLM_SHADOW_AUDIT_ACTIONS = {
  create: "llm_gateway.shadow.create",
  update: "llm_gateway.shadow.update",
  delete: "llm_gateway.shadow.delete",
} as const;

const MAX_RULE_NAME_LENGTH = 120;
const MAX_SOURCE_ALIAS_LENGTH = 120;
const MAX_MODEL_NAME_LENGTH = 160;
/** Hard upper bound on sample rows fetched per `getReports()` call to prevent unbounded heap allocation. */
export const MAX_SHADOW_REPORT_SAMPLES = 5_000;

function isAdminActor(user?: RequestUser | null): boolean {
  if (!user || isApiKeyUser(user)) return false;
  return user.role === UserRole.ADMIN;
}

interface RawShadowRuleRow {
  id: string;
  name: string;
  sourceAlias: string;
  shadowTargetModel: string;
  sampleRatePct: number | string;
  maxDailyCostMicroUsd: number | string;
  spentTodayMicroUsd: number | string;
  spentDayKey: string | null;
  enabled: boolean;
  expiresAt: Date | string | null;
  createdBy: number | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

function hydrateShadowRuleRow(raw: RawShadowRuleRow): LlmShadowRule {
  return {
    id: raw.id,
    name: raw.name,
    sourceAlias: raw.sourceAlias,
    shadowTargetModel: raw.shadowTargetModel,
    sampleRatePct: Number(raw.sampleRatePct),
    maxDailyCostMicroUsd: Number(raw.maxDailyCostMicroUsd),
    spentTodayMicroUsd: Number(raw.spentTodayMicroUsd),
    spentDayKey: raw.spentDayKey ?? null,
    enabled: Boolean(raw.enabled),
    expiresAt: raw.expiresAt
      ? raw.expiresAt instanceof Date
        ? raw.expiresAt
        : new Date(raw.expiresAt)
      : null,
    createdBy:
      raw.createdBy === null || raw.createdBy === undefined
        ? null
        : Number(raw.createdBy),
    createdAt:
      raw.createdAt instanceof Date ? raw.createdAt : new Date(raw.createdAt),
    updatedAt:
      raw.updatedAt instanceof Date ? raw.updatedAt : new Date(raw.updatedAt),
  };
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

function normalizeRequiredString(
  raw: string | undefined,
  fieldName: string,
  maxLength: number,
): string {
  const cleaned = typeof raw === "string" ? raw.trim() : "";
  if (!cleaned) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must be a non-empty string.`,
    });
  }
  if (cleaned.length > maxLength) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must be at most ${maxLength} characters.`,
    });
  }
  return cleaned;
}

function normalizeSampleRatePct(raw: number | undefined): number {
  const value = raw ?? DEFAULT_LLM_SHADOW_SAMPLE_RATE_PCT;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < MIN_LLM_SHADOW_SAMPLE_RATE_PCT ||
    value > MAX_LLM_SHADOW_SAMPLE_RATE_PCT
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `sampleRatePct must be an integer between ${MIN_LLM_SHADOW_SAMPLE_RATE_PCT} and ${MAX_LLM_SHADOW_SAMPLE_RATE_PCT}.`,
    });
  }
  return value;
}

function normalizeCostMicroUsd(
  raw: number | undefined,
  fieldName: string,
  defaultValue: number,
): number {
  const value = raw ?? defaultValue;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_SHADOW_COST_MICRO_USD
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must be an integer between 0 and ${MAX_SHADOW_COST_MICRO_USD}.`,
    });
  }
  return value;
}

function normalizeLatencyMs(raw: number, fieldName: string): number {
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < 0 ||
    raw > MAX_SHADOW_LATENCY_MS
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must be an integer between 0 and ${MAX_SHADOW_LATENCY_MS}.`,
    });
  }
  return raw;
}

function parseOptionalExpiresAt(raw: string | null | undefined): Date | null {
  if (raw === null || raw === undefined) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "expiresAt must be a valid ISO-8601 date.",
    });
  }
  return parsed;
}

function normalizeWindowHours(raw: number | undefined): number {
  const value = raw ?? DEFAULT_REPORT_WINDOW_HOURS;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < MIN_REPORT_WINDOW_HOURS ||
    value > MAX_REPORT_WINDOW_HOURS
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `windowHours must be an integer between ${MIN_REPORT_WINDOW_HOURS} and ${MAX_REPORT_WINDOW_HOURS}.`,
    });
  }
  return value;
}

function normalizeSampleStatus(
  raw: LlmShadowSampleStatus | undefined,
): LlmShadowSampleStatus {
  const value = raw ?? "ok";
  if (!(LLM_SHADOW_SAMPLE_STATUSES as readonly string[]).includes(value)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `status must be one of: ${LLM_SHADOW_SAMPLE_STATUSES.join(", ")}.`,
    });
  }
  return value;
}

@Injectable()
export class LlmShadowService {
  private readonly logger = new Logger(LlmShadowService.name);

  constructor(
    @InjectRepository(LlmShadowRule)
    private readonly ruleRepo: Repository<LlmShadowRule>,
    @InjectRepository(LlmShadowSample)
    private readonly sampleRepo: Repository<LlmShadowSample>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  async listRules(
    query: ListLlmShadowRulesQueryDto = {},
    now: Date = new Date(),
  ): Promise<LlmShadowRuleListResponseDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize, 50);

    const where: FindOptionsWhere<LlmShadowRule> = {};
    const alias = query.sourceAlias?.trim();
    if (alias) {
      where.sourceAlias = alias;
    }
    if (typeof query.enabled === "boolean") {
      where.enabled = query.enabled;
    }

    const [rows, total] = await this.ruleRepo.findAndCount({
      where,
      order: { createdAt: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    return {
      items: rows.map((row) => toLlmShadowRuleView(row, now)),
      total,
    };
  }

  /**
   * 网关热路径读取某源别名下全部处于启用状态的镜像规则（供配合 `shouldSampleShadowRule` 使用）。
   */
  async findEnabledRulesForAlias(
    sourceAlias: string,
    now: Date = new Date(),
  ): Promise<LlmShadowRule[]> {
    const alias = sourceAlias.trim();
    if (!alias) return [];
    const rows = await this.ruleRepo.find({
      where: { sourceAlias: alias, enabled: true },
      order: { createdAt: "DESC" },
    });
    return rows.filter(
      (rule) =>
        !isShadowRuleExpired(rule, now) &&
        resolveEffectiveSpentTodayMicroUsd(rule, now) <
          Number(rule.maxDailyCostMicroUsd),
    );
  }

  async createRule(
    dto: CreateLlmShadowRuleDto,
    user?: RequestUser,
    now: Date = new Date(),
  ): Promise<LlmShadowRuleViewDto> {
    const name = normalizeRequiredString(
      dto.name,
      "name",
      MAX_RULE_NAME_LENGTH,
    );
    const sourceAlias = normalizeRequiredString(
      dto.sourceAlias,
      "sourceAlias",
      MAX_SOURCE_ALIAS_LENGTH,
    );
    const shadowTargetModel = normalizeRequiredString(
      dto.shadowTargetModel,
      "shadowTargetModel",
      MAX_MODEL_NAME_LENGTH,
    );
    const sampleRatePct = normalizeSampleRatePct(dto.sampleRatePct);
    const maxDailyCostMicroUsd = normalizeCostMicroUsd(
      dto.maxDailyCostMicroUsd,
      "maxDailyCostMicroUsd",
      DEFAULT_LLM_SHADOW_MAX_DAILY_COST_MICRO_USD,
    );
    const enabled = dto.enabled ?? true;
    const expiresAt = parseOptionalExpiresAt(dto.expiresAt);

    const entity = this.ruleRepo.create({
      name,
      sourceAlias,
      shadowTargetModel,
      sampleRatePct,
      maxDailyCostMicroUsd,
      spentTodayMicroUsd: 0,
      spentDayKey: null,
      enabled,
      expiresAt,
      createdBy: resolveActorUserId(user),
    });

    const saved = await this.ruleRepo.save(entity);

    const actor = resolveAuditActor(user);
    await this.writeAudit({
      userId: actor.userId,
      username: actor.username,
      action: LLM_SHADOW_AUDIT_ACTIONS.create,
      resource: LLM_SHADOW_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        name: saved.name,
        sourceAlias: saved.sourceAlias,
        shadowTargetModel: saved.shadowTargetModel,
        sampleRatePct: saved.sampleRatePct,
        maxDailyCostMicroUsd: saved.maxDailyCostMicroUsd,
        enabled: saved.enabled,
        expiresAt: saved.expiresAt ? saved.expiresAt.toISOString() : null,
      },
    });

    return toLlmShadowRuleView(saved, now);
  }

  async updateRule(
    id: string,
    dto: UpdateLlmShadowRuleDto,
    user?: RequestUser,
    now: Date = new Date(),
  ): Promise<LlmShadowRuleViewDto> {
    const rule = await this.requireRule(id);
    const changedFields: string[] = [];

    if (dto.name !== undefined) {
      rule.name = normalizeRequiredString(
        dto.name,
        "name",
        MAX_RULE_NAME_LENGTH,
      );
      changedFields.push("name");
    }

    if (dto.sourceAlias !== undefined) {
      rule.sourceAlias = normalizeRequiredString(
        dto.sourceAlias,
        "sourceAlias",
        MAX_SOURCE_ALIAS_LENGTH,
      );
      changedFields.push("sourceAlias");
    }

    if (dto.shadowTargetModel !== undefined) {
      rule.shadowTargetModel = normalizeRequiredString(
        dto.shadowTargetModel,
        "shadowTargetModel",
        MAX_MODEL_NAME_LENGTH,
      );
      changedFields.push("shadowTargetModel");
    }

    if (dto.sampleRatePct !== undefined) {
      rule.sampleRatePct = normalizeSampleRatePct(dto.sampleRatePct);
      changedFields.push("sampleRatePct");
    }

    if (dto.maxDailyCostMicroUsd !== undefined) {
      rule.maxDailyCostMicroUsd = normalizeCostMicroUsd(
        dto.maxDailyCostMicroUsd,
        "maxDailyCostMicroUsd",
        DEFAULT_LLM_SHADOW_MAX_DAILY_COST_MICRO_USD,
      );
      changedFields.push("maxDailyCostMicroUsd");
    }

    if (dto.enabled !== undefined) {
      rule.enabled = Boolean(dto.enabled);
      changedFields.push("enabled");
    }

    if (dto.expiresAt !== undefined) {
      rule.expiresAt = parseOptionalExpiresAt(dto.expiresAt);
      changedFields.push("expiresAt");
    }

    const saved = await this.ruleRepo.save(rule);

    const actor = resolveAuditActor(user);
    await this.writeAudit({
      userId: actor.userId,
      username: actor.username,
      action: LLM_SHADOW_AUDIT_ACTIONS.update,
      resource: LLM_SHADOW_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        changedFields,
        name: saved.name,
        sourceAlias: saved.sourceAlias,
        shadowTargetModel: saved.shadowTargetModel,
        sampleRatePct: saved.sampleRatePct,
        maxDailyCostMicroUsd: saved.maxDailyCostMicroUsd,
        enabled: saved.enabled,
        expiresAt: saved.expiresAt ? saved.expiresAt.toISOString() : null,
      },
    });

    return toLlmShadowRuleView(saved, now);
  }

  async deleteRule(
    id: string,
    user?: RequestUser,
  ): Promise<DeleteLlmShadowRuleResponseDto> {
    const rule = await this.requireRule(id);
    await this.ruleRepo.delete({ id: rule.id });

    const actor = resolveAuditActor(user);
    await this.writeAudit({
      userId: actor.userId,
      username: actor.username,
      action: LLM_SHADOW_AUDIT_ACTIONS.delete,
      resource: LLM_SHADOW_AUDIT_RESOURCE,
      resourceId: rule.id,
      detail: {
        name: rule.name,
        sourceAlias: rule.sourceAlias,
        shadowTargetModel: rule.shadowTargetModel,
      },
    });

    return {
      deleted: true,
      id: rule.id,
    };
  }

  async recordSample(
    ruleId: string,
    dto: RecordLlmShadowSampleDto,
    now: Date = new Date(),
  ): Promise<RecordLlmShadowSampleResponseDto> {
    // Validate all sample inputs upfront before consuming rule budget.
    const primaryModel = normalizeRequiredString(
      dto.primaryModel,
      "primaryModel",
      MAX_MODEL_NAME_LENGTH,
    );
    const explicitShadowModel =
      dto.shadowModel !== undefined
        ? normalizeRequiredString(
            dto.shadowModel,
            "shadowModel",
            MAX_MODEL_NAME_LENGTH,
          )
        : undefined;
    const primaryLatencyMs = normalizeLatencyMs(
      dto.primaryLatencyMs,
      "primaryLatencyMs",
    );
    const shadowLatencyMs = normalizeLatencyMs(
      dto.shadowLatencyMs,
      "shadowLatencyMs",
    );
    const primaryCostMicroUsd = normalizeCostMicroUsd(
      dto.primaryCostMicroUsd,
      "primaryCostMicroUsd",
      0,
    );
    const shadowCostMicroUsd = normalizeCostMicroUsd(
      dto.shadowCostMicroUsd,
      "shadowCostMicroUsd",
      0,
    );
    const status = normalizeSampleStatus(dto.status);
    const finishReasonMatch = dto.finishReasonMatch ?? true;
    const schemaValid = dto.schemaValid ?? true;
    const maskedDiffPreview = scrubShadowDiffPreview(dto.maskedDiffPreview);

    const todayKey = getShadowDayKey(now);

    const updatedRule = await this.consumeRuleBudgetAtomically(
      ruleId,
      todayKey,
      shadowCostMicroUsd,
      now,
    );

    const shadowModel = explicitShadowModel ?? updatedRule.shadowTargetModel;
    const sampleEntity = this.sampleRepo.create({
      ruleId: updatedRule.id,
      primaryModel,
      shadowModel,
      primaryLatencyMs,
      shadowLatencyMs,
      primaryCostMicroUsd,
      shadowCostMicroUsd,
      finishReasonMatch,
      schemaValid,
      maskedDiffPreview,
      status,
    });
    const savedSample = await this.sampleRepo.save(sampleEntity);

    const autoPaused = !updatedRule.enabled;
    const autoPauseReason: "daily_budget_exhausted" | null = autoPaused
      ? "daily_budget_exhausted"
      : null;

    return {
      sample: toLlmShadowSampleView(savedSample),
      rule: toLlmShadowRuleView(updatedRule, now),
      autoPaused,
      autoPauseReason,
    };
  }

  async getReports(
    query: GetLlmShadowReportsQueryDto = {},
    now: Date = new Date(),
    user?: RequestUser,
  ): Promise<LlmShadowReportResponseDto> {
    const windowHours = normalizeWindowHours(query.windowHours);
    const includeRecentSamples = isAdminActor(user);

    const ruleWhere: FindOptionsWhere<LlmShadowRule> = {};
    if (query.ruleId) {
      ruleWhere.id = query.ruleId;
    }
    const alias = query.sourceAlias?.trim();
    if (alias) {
      ruleWhere.sourceAlias = alias;
    }

    const rules = await this.ruleRepo.find({
      where: ruleWhere,
      order: { createdAt: "DESC" },
    });

    if (rules.length === 0) {
      return {
        windowHours,
        generatedAt: now.toISOString(),
        rulesSummary: [],
      };
    }

    const ruleIds = rules.map((r) => r.id);
    const cutoff = new Date(now.getTime() - windowHours * 3_600_000);

    const samples = await this.sampleRepo.find({
      where: {
        ruleId: In(ruleIds),
        createdAt: MoreThanOrEqual(cutoff),
      },
      order: { createdAt: "DESC" },
      take: MAX_SHADOW_REPORT_SAMPLES,
    });

    const grouped = new Map<string, LlmShadowSample[]>();
    for (const sample of samples) {
      const createdAtMs =
        sample.createdAt instanceof Date
          ? sample.createdAt.getTime()
          : new Date(sample.createdAt).getTime();
      if (createdAtMs < cutoff.getTime()) {
        continue;
      }
      const bucket = grouped.get(sample.ruleId);
      if (bucket) {
        bucket.push(sample);
      } else {
        grouped.set(sample.ruleId, [sample]);
      }
    }

    const rulesSummary: LlmShadowRuleReportSummaryDto[] = rules.map((rule) => {
      const ruleSamples = grouped.get(rule.id) ?? [];
      const metrics = aggregateShadowRuleSamples(ruleSamples);
      return {
        ruleId: rule.id,
        name: rule.name,
        sourceAlias: rule.sourceAlias,
        shadowTargetModel: rule.shadowTargetModel,
        enabled: Boolean(rule.enabled),
        sampleRatePct: Number(rule.sampleRatePct),
        maxDailyCostMicroUsd: Number(rule.maxDailyCostMicroUsd),
        spentTodayMicroUsd: resolveEffectiveSpentTodayMicroUsd(rule, now),
        expiresAt: rule.expiresAt ? rule.expiresAt.toISOString() : null,
        sampleCount: metrics.sampleCount,
        primaryP50Ms: metrics.primaryP50Ms,
        primaryP95Ms: metrics.primaryP95Ms,
        shadowP50Ms: metrics.shadowP50Ms,
        shadowP95Ms: metrics.shadowP95Ms,
        estimatedSavingsPct: metrics.estimatedSavingsPct,
        primaryTotalCostMicroUsd: metrics.primaryTotalCostMicroUsd,
        shadowTotalCostMicroUsd: metrics.shadowTotalCostMicroUsd,
        schemaPassRatePct: metrics.schemaPassRatePct,
        finishParityPct: metrics.finishParityPct,
        errorRatePct: metrics.errorRatePct,
        // Non-ADMIN callers receive aggregate metrics only; omit recentSamples
        // so cross-user maskedDiffPreview excerpts are never exposed.
        recentSamples: includeRecentSamples
          ? metrics.recentSamples.map(toLlmShadowSampleView)
          : [],
      };
    });

    return {
      windowHours,
      generatedAt: now.toISOString(),
      rulesSummary,
    };
  }

  /**
   * Atomically increments daily spend & conditionally auto-pauses a shadow rule
   * updating ONLY `spent_today_micro_usd`, `spent_day_key`, `enabled`, `updated_at`
   * so concurrent samples never lose spend or clobber concurrent PATCH edits.
   */
  private async consumeRuleBudgetAtomically(
    ruleId: string,
    todayKey: string,
    shadowCostMicroUsd: number,
    now: Date,
  ): Promise<LlmShadowRule> {
    if (typeof this.ruleRepo.query === "function") {
      const raw = await this.ruleRepo.query(
        `
          UPDATE "llm_gateway_shadow_rules"
          SET
            "spent_today_micro_usd" = (
              CASE WHEN "spent_day_key" = $2 THEN "spent_today_micro_usd" ELSE 0 END
            ) + $3::bigint,
            "spent_day_key" = $2,
            "enabled" = CASE
              WHEN (
                (CASE WHEN "spent_day_key" = $2 THEN "spent_today_micro_usd" ELSE 0 END) + $3::bigint
              ) >= "max_daily_cost_micro_usd"
              THEN false
              ELSE "enabled"
            END,
            "updated_at" = $4
          WHERE "id" = $1
            AND "enabled" = true
            AND ("expires_at" IS NULL OR "expires_at" > $4)
            AND "max_daily_cost_micro_usd" > 0
            AND (CASE WHEN "spent_day_key" = $2 THEN "spent_today_micro_usd" ELSE 0 END) < "max_daily_cost_micro_usd"
          RETURNING
            "id",
            "name",
            "source_alias" AS "sourceAlias",
            "shadow_target_model" AS "shadowTargetModel",
            "sample_rate_pct" AS "sampleRatePct",
            "max_daily_cost_micro_usd" AS "maxDailyCostMicroUsd",
            "spent_today_micro_usd" AS "spentTodayMicroUsd",
            "spent_day_key" AS "spentDayKey",
            "enabled",
            "expires_at" AS "expiresAt",
            "created_by" AS "createdBy",
            "created_at" AS "createdAt",
            "updated_at" AS "updatedAt"
        `,
        [ruleId, todayKey, shadowCostMicroUsd, now],
      );
      const rows = unwrapPgReturningRows<RawShadowRuleRow>(raw);
      if (rows.length > 0) {
        return hydrateShadowRuleRow(rows[0]);
      }

      // 0 rows matched: inspect current state to distinguish 404 vs disabled vs expired vs budget cap.
      await this.throwForIneligibleRule(ruleId, todayKey, now);
    }

    // In-memory mock fallback for unit tests that do not mock `ruleRepo.query`.
    const rule = await this.requireRule(ruleId);
    if (!rule.enabled) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Shadow rule '${ruleId}' is disabled.`,
      });
    }
    if (isShadowRuleExpired(rule, now)) {
      await this.updateRuleBudgetColumns(rule.id, {
        enabled: false,
        updatedAt: now,
      });
      throw new AppError("STATUS_CONFLICT", {
        detail: `Shadow rule '${ruleId}' has expired and has been automatically paused.`,
      });
    }
    const effectiveSpent = resolveEffectiveSpentTodayMicroUsd(rule, now);
    const maxDaily = Number(rule.maxDailyCostMicroUsd);
    if (
      !Number.isFinite(maxDaily) ||
      maxDaily <= 0 ||
      effectiveSpent >= maxDaily
    ) {
      await this.updateRuleBudgetColumns(rule.id, {
        enabled: false,
        spentTodayMicroUsd: effectiveSpent,
        spentDayKey: todayKey,
        updatedAt: now,
      });
      throw new AppError("STATUS_CONFLICT", {
        detail: `Shadow rule '${ruleId}' reached its daily cost budget cap and has been automatically paused.`,
      });
    }

    const nextSpent = effectiveSpent + shadowCostMicroUsd;
    const nextEnabled = nextSpent >= maxDaily ? false : rule.enabled;
    await this.updateRuleBudgetColumns(rule.id, {
      spentTodayMicroUsd: nextSpent,
      spentDayKey: todayKey,
      enabled: nextEnabled,
      updatedAt: now,
    });

    return (
      (await this.ruleRepo.findOne({ where: { id: rule.id } })) ?? {
        ...rule,
        spentTodayMicroUsd: nextSpent,
        spentDayKey: todayKey,
        enabled: nextEnabled,
        updatedAt: now,
      }
    );
  }

  private async throwForIneligibleRule(
    ruleId: string,
    todayKey: string,
    now: Date,
  ): Promise<never> {
    const rule = await this.requireRule(ruleId);
    if (!rule.enabled) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Shadow rule '${ruleId}' is disabled.`,
      });
    }
    if (isShadowRuleExpired(rule, now)) {
      await this.updateRuleBudgetColumns(rule.id, {
        enabled: false,
        updatedAt: now,
      });
      throw new AppError("STATUS_CONFLICT", {
        detail: `Shadow rule '${ruleId}' has expired and has been automatically paused.`,
      });
    }
    const effectiveSpent = resolveEffectiveSpentTodayMicroUsd(rule, now);
    await this.updateRuleBudgetColumns(rule.id, {
      enabled: false,
      spentTodayMicroUsd: effectiveSpent,
      spentDayKey: todayKey,
      updatedAt: now,
    });
    throw new AppError("STATUS_CONFLICT", {
      detail: `Shadow rule '${ruleId}' reached its daily cost budget cap and has been automatically paused.`,
    });
  }

  private async updateRuleBudgetColumns(
    id: string,
    patch: Partial<
      Pick<
        LlmShadowRule,
        "spentTodayMicroUsd" | "spentDayKey" | "enabled" | "updatedAt"
      >
    >,
  ): Promise<void> {
    if (typeof this.ruleRepo.update === "function") {
      await this.ruleRepo.update({ id }, patch);
      return;
    }
    if (typeof this.ruleRepo.query === "function") {
      const sets: string[] = [];
      const params: unknown[] = [id];
      let idx = 2;
      if (patch.spentTodayMicroUsd !== undefined) {
        sets.push(`"spent_today_micro_usd" = $${idx++}::bigint`);
        params.push(patch.spentTodayMicroUsd);
      }
      if (patch.spentDayKey !== undefined) {
        sets.push(`"spent_day_key" = $${idx++}`);
        params.push(patch.spentDayKey);
      }
      if (patch.enabled !== undefined) {
        sets.push(`"enabled" = $${idx++}`);
        params.push(patch.enabled);
      }
      if (patch.updatedAt !== undefined) {
        sets.push(`"updated_at" = $${idx++}`);
        params.push(patch.updatedAt);
      }
      if (sets.length > 0) {
        await this.ruleRepo.query(
          `UPDATE "llm_gateway_shadow_rules" SET ${sets.join(", ")} WHERE "id" = $1`,
          params,
        );
      }
      return;
    }
    const current = await this.ruleRepo.findOne({ where: { id } });
    if (current) {
      Object.assign(current, patch);
      await this.ruleRepo.save(current);
    }
  }

  private async requireRule(id: string): Promise<LlmShadowRule> {
    const rule = await this.ruleRepo.findOne({ where: { id } });
    if (!rule) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Shadow rule '${id}' not found.`,
      });
    }
    return rule;
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `llm shadow audit write failed (fail-open): action=${payload.action} ` +
          `resourceId=${payload.resourceId ?? "-"} err=${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }
}
