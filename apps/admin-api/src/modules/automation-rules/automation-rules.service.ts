// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1065 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import type { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import type { DomainEventName } from "../../common/events/domain-events";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  AutomationEventRuleViewDto,
  AutomationRuleDetailViewDto,
  AutomationRuleEvaluationViewDto,
  AutomationRuleListResponseDto,
  CreateAutomationRuleDto,
  DeleteAutomationRuleResponseDto,
  GetAutomationRuleDetailQueryDto,
  ListAutomationRulesQueryDto,
  SimulateAutomationRuleDto,
  SimulateAutomationRuleResponseDto,
  SimulateAutomationRuleResultDto,
  UpdateAutomationRuleDto,
} from "./dto/automation-rules.dto";
import {
  AUTOMATION_ACTION_KINDS,
  AUTOMATION_EVENT_SOURCES,
  AutomationEventRule,
  type AutomationActionConfig,
  type AutomationActionKind,
  type AutomationCondition,
  type AutomationEventSource,
} from "./entities/automation-event-rule.entity";
import { AutomationRuleEvaluation } from "./entities/automation-rule-evaluation.entity";
import {
  AUTOMATION_DEFAULT_COOLDOWN_SECONDS,
  AUTOMATION_DEFAULT_MAX_FIRES_PER_HOUR,
  AUTOMATION_MAX_COOLDOWN_SECONDS,
  AUTOMATION_MAX_DEDUP_TEMPLATE_LENGTH,
  AUTOMATION_MAX_DESCRIPTION_LENGTH,
  AUTOMATION_MAX_FIRES_PER_HOUR,
  AUTOMATION_MAX_NAME_LENGTH,
  AUTOMATION_MAX_PAYLOAD_BYTES,
  AUTOMATION_MAX_REASON_LENGTH,
  AUTOMATION_MAX_SIMULATE_HISTORY_ITEMS,
  AUTOMATION_MIN_FIRES_PER_HOUR,
  AUTOMATION_RATE_WINDOW_MS,
  evaluateRuleAgainstEvent,
  isPlainObject,
  isValidActionKind,
  isValidEventKey,
  isValidEventPattern,
  isValidEventSource,
  normalizeTimestampToMs,
  sanitizeActionConfigForOutput,
  validateActionConfig,
  validateConditions,
  validateDedupKeyTemplate,
  type FullRuleEvaluationResult,
} from "./automation-rules.util";

export const AUTOMATION_RULES_AUDIT_RESOURCE = "automation_rule" as const;

export const AUTOMATION_RULE_FIRED_EVENT = "automation.rule.fired" as const;

export interface AutomationRuleFiredEventPayload {
  ruleId: string;
  ruleName: string;
  projectId: string | null;
  eventSource: AutomationEventSource;
  eventKey: string;
  actionKind: AutomationActionKind;
  actionConfig: AutomationActionConfig;
  dedupKey: string;
  dedupFingerprint: string;
  occurredAt: string;
}

export interface EvaluateLiveEventInput {
  eventSource: AutomationEventSource;
  eventKey: string;
  payload?: Record<string, unknown>;
  projectId?: string | null;
  occurredAt?: Date | string | number;
}

export interface EvaluateLiveEventResponse {
  eventSource: AutomationEventSource;
  eventKey: string;
  evaluatedCount: number;
  firedCount: number;
  suppressedCount: number;
  notMatchedCount: number;
  results: FullRuleEvaluationResult[];
}

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;
const DEFAULT_EVALUATIONS_LIMIT = 20;
const MAX_EVALUATIONS_LIMIT = 100;
const MAX_SIMULATE_RULES = 200;

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function toIsoRequired(value: Date | string | null | undefined): string {
  return toIsoOrNull(value) ?? new Date(0).toISOString();
}

function normalizeOptionalText(
  raw: string | null | undefined,
  maxLength: number,
  fieldName: string,
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must be a string or null`,
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLength) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must not exceed ${maxLength} characters`,
    });
  }
  return trimmed;
}

function assertPlainObjectPayload(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "payload must be a plain JSON object",
    });
  }
  let bytes = 0;
  try {
    bytes = Buffer.byteLength(JSON.stringify(raw), "utf8");
  } catch {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "payload must be JSON-serializable",
    });
  }
  if (bytes > AUTOMATION_MAX_PAYLOAD_BYTES) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `payload exceeds maximum size (${AUTOMATION_MAX_PAYLOAD_BYTES} bytes)`,
    });
  }
  return raw;
}

@Injectable()
export class AutomationRulesService {
  private readonly logger = new Logger(AutomationRulesService.name);

  constructor(
    @InjectRepository(AutomationEventRule)
    private readonly ruleRepo: Repository<AutomationEventRule>,
    @InjectRepository(AutomationRuleEvaluation)
    private readonly evalRepo: Repository<AutomationRuleEvaluation>,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly eventBus: DomainEventBus | null = null,
    @Optional()
    @InjectDataSource()
    private readonly dataSource: DataSource | null = null,
  ) {}

  // ─── List & Detail ─────────────────────────────────────────────────────────

  async listRules(
    query: ListAutomationRulesQueryDto = {},
    actor?: AuthUser,
  ): Promise<AutomationRuleListResponseDto> {
    if (!actor) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Authentication is required to list automation rules",
      });
    }

    const limit = Math.min(
      MAX_LIST_LIMIT,
      Math.max(1, query.limit ?? DEFAULT_LIST_LIMIT),
    );
    const offset = Math.max(0, query.offset ?? 0);

    const qb = this.ruleRepo.createQueryBuilder("rule");
    await this.applyVisibilityScope(qb, actor, query.projectId);

    if (query.eventSource) {
      qb.andWhere("rule.event_source = :eventSource", {
        eventSource: query.eventSource,
      });
    }
    if (query.actionKind) {
      qb.andWhere("rule.action_kind = :actionKind", {
        actionKind: query.actionKind,
      });
    }
    if (typeof query.enabled === "boolean") {
      qb.andWhere("rule.enabled = :enabled", { enabled: query.enabled });
    }
    const search = query.search?.trim();
    if (search) {
      const escaped = `%${escapeLikePattern(search)}%`;
      qb.andWhere(
        `(rule.name ILIKE :search ESCAPE '\\' OR rule.event_pattern ILIKE :search ESCAPE '\\')`,
        { search: escaped },
      );
    }

    qb.orderBy("rule.updated_at", "DESC")
      .addOrderBy("rule.created_at", "DESC")
      .take(limit)
      .skip(offset);

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map((row) => this.toRuleViewDto(row)),
      total,
    };
  }

  async getRuleDetail(
    id: string,
    query: GetAutomationRuleDetailQueryDto = {},
    actor?: AuthUser,
  ): Promise<AutomationRuleDetailViewDto> {
    if (!actor) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Authentication is required to inspect automation rule details",
      });
    }

    const rule = await this.ruleRepo.findOne({ where: { id } });
    if (!rule) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Automation rule "${id}" not found`,
      });
    }

    await this.assertRuleVisibleToActor(rule, actor);

    const evaluationsLimit = Math.min(
      MAX_EVALUATIONS_LIMIT,
      Math.max(1, query.evaluationsLimit ?? DEFAULT_EVALUATIONS_LIMIT),
    );

    const evaluations = await this.evalRepo
      .createQueryBuilder("ev")
      .where("ev.rule_id = :ruleId", { ruleId: rule.id })
      .orderBy("ev.created_at", "DESC")
      .take(evaluationsLimit)
      .getMany();

    return {
      ...this.toRuleViewDto(rule),
      recentEvaluations: evaluations.map((ev) => this.toEvaluationViewDto(ev)),
    };
  }

  // ─── CRUD (ADMIN) ──────────────────────────────────────────────────────────

  async createRule(
    dto: CreateAutomationRuleDto,
    actor?: AuthUser,
  ): Promise<AutomationEventRuleViewDto> {
    const name = this.requireNonEmptyName(dto.name);
    const description = normalizeOptionalText(
      dto.description,
      AUTOMATION_MAX_DESCRIPTION_LENGTH,
      "description",
    );
    const projectId = this.normalizeOptionalProjectId(dto.projectId);
    // Safe default: newly created automation rules start disabled unless explicitly enabled.
    const enabled = dto.enabled ?? false;
    const eventSource = this.requireValidEventSource(dto.eventSource);
    const eventPattern = this.requireValidEventPattern(dto.eventPattern);
    const conditionsJson = this.normalizeAndValidateConditions(
      dto.conditions ?? [],
    );
    const actionKind = this.requireValidActionKind(dto.actionKind);
    const actionConfigJson = this.normalizeAndValidateActionConfig(
      actionKind,
      dto.actionConfig ?? {},
    );
    const dedupKeyTemplate = this.normalizeAndValidateDedupKeyTemplate(
      dto.dedupKeyTemplate,
    );
    const cooldownSeconds = this.normalizeCooldownSeconds(
      dto.cooldownSeconds ?? AUTOMATION_DEFAULT_COOLDOWN_SECONDS,
    );
    const maxFiresPerHour = this.normalizeMaxFiresPerHour(
      dto.maxFiresPerHour ?? AUTOMATION_DEFAULT_MAX_FIRES_PER_HOUR,
    );

    const entity = this.ruleRepo.create({
      name,
      description,
      projectId,
      enabled,
      eventSource,
      eventPattern,
      conditionsJson,
      actionKind,
      actionConfigJson,
      dedupKeyTemplate,
      cooldownSeconds,
      maxFiresPerHour,
      firesLastHour: 0,
      suppressedCount: 0,
      lastFiredAt: null,
      createdBy: actor?.id ?? null,
    });

    const saved = await this.ruleRepo.save(entity);

    await this.writeAuditFailOpen("automation_rule.create", saved.id, actor, {
      name: saved.name,
      projectId: saved.projectId,
      enabled: saved.enabled,
      eventSource: saved.eventSource,
      eventPattern: saved.eventPattern,
      conditionCount: saved.conditionsJson.length,
      actionKind: saved.actionKind,
      actionConfig: sanitizeActionConfigForOutput(saved.actionConfigJson),
      cooldownSeconds: saved.cooldownSeconds,
      maxFiresPerHour: saved.maxFiresPerHour,
    });

    return this.toRuleViewDto(saved);
  }

  async updateRule(
    id: string,
    dto: UpdateAutomationRuleDto,
    actor?: AuthUser,
  ): Promise<AutomationEventRuleViewDto> {
    const existing = await this.ruleRepo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Automation rule "${id}" not found`,
      });
    }

    const changedFields: string[] = [];

    if (dto.name !== undefined) {
      existing.name = this.requireNonEmptyName(dto.name);
      changedFields.push("name");
    }
    if (dto.description !== undefined) {
      existing.description = normalizeOptionalText(
        dto.description,
        AUTOMATION_MAX_DESCRIPTION_LENGTH,
        "description",
      );
      changedFields.push("description");
    }
    if (dto.projectId !== undefined) {
      existing.projectId = this.normalizeOptionalProjectId(dto.projectId);
      changedFields.push("projectId");
    }
    if (dto.enabled !== undefined) {
      if (typeof dto.enabled !== "boolean") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "enabled must be a boolean",
        });
      }
      existing.enabled = dto.enabled;
      changedFields.push("enabled");
    }
    if (dto.eventSource !== undefined) {
      existing.eventSource = this.requireValidEventSource(dto.eventSource);
      changedFields.push("eventSource");
    }
    if (dto.eventPattern !== undefined) {
      existing.eventPattern = this.requireValidEventPattern(dto.eventPattern);
      changedFields.push("eventPattern");
    }
    if (dto.conditions !== undefined) {
      existing.conditionsJson = this.normalizeAndValidateConditions(
        dto.conditions,
      );
      changedFields.push("conditions");
    }
    if (dto.actionKind !== undefined || dto.actionConfig !== undefined) {
      const nextKind =
        dto.actionKind !== undefined
          ? this.requireValidActionKind(dto.actionKind)
          : existing.actionKind;
      const nextConfig =
        dto.actionConfig !== undefined
          ? dto.actionConfig
          : existing.actionConfigJson;
      existing.actionKind = nextKind;
      existing.actionConfigJson = this.normalizeAndValidateActionConfig(
        nextKind,
        nextConfig,
      );
      if (dto.actionKind !== undefined) changedFields.push("actionKind");
      if (dto.actionConfig !== undefined) changedFields.push("actionConfig");
    }
    if (dto.dedupKeyTemplate !== undefined) {
      existing.dedupKeyTemplate = this.normalizeAndValidateDedupKeyTemplate(
        dto.dedupKeyTemplate,
      );
      changedFields.push("dedupKeyTemplate");
    }
    if (dto.cooldownSeconds !== undefined) {
      existing.cooldownSeconds = this.normalizeCooldownSeconds(
        dto.cooldownSeconds,
      );
      changedFields.push("cooldownSeconds");
    }
    if (dto.maxFiresPerHour !== undefined) {
      existing.maxFiresPerHour = this.normalizeMaxFiresPerHour(
        dto.maxFiresPerHour,
      );
      changedFields.push("maxFiresPerHour");
    }

    const saved = await this.ruleRepo.save(existing);

    await this.writeAuditFailOpen("automation_rule.update", saved.id, actor, {
      name: saved.name,
      enabled: saved.enabled,
      changedFields,
    });

    return this.toRuleViewDto(saved);
  }

  async deleteRule(
    id: string,
    actor?: AuthUser,
  ): Promise<DeleteAutomationRuleResponseDto> {
    const existing = await this.ruleRepo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Automation rule "${id}" not found`,
      });
    }

    await this.ruleRepo.delete({ id });

    await this.writeAuditFailOpen("automation_rule.delete", id, actor, {
      name: existing.name,
      eventSource: existing.eventSource,
      eventPattern: existing.eventPattern,
      actionKind: existing.actionKind,
    });

    return { deleted: true, id };
  }

  // ─── Zero-Write Event Simulation ───────────────────────────────────────────

  async simulate(
    dto: SimulateAutomationRuleDto,
    actor?: AuthUser,
  ): Promise<SimulateAutomationRuleResponseDto> {
    if (!actor) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Authentication is required to simulate automation rules",
      });
    }

    const eventSource = this.requireValidEventSource(dto.eventSource);
    const eventKey = this.requireValidEventKey(dto.eventKey);
    const payload = assertPlainObjectPayload(dto.payload);
    const customTimestamps = this.normalizeSimulateTimestamps(
      dto.recentFireTimestamps,
    );
    const customDedupKeys = this.normalizeSimulateDedupKeys(
      dto.recentDedupKeys,
    );

    let rules: AutomationEventRule[];

    if (dto.ruleId) {
      const ruleId = dto.ruleId.trim();
      if (!isUuidShape(ruleId)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "ruleId must be a valid UUID",
        });
      }
      const single = await this.ruleRepo.findOne({ where: { id: ruleId } });
      if (!single) {
        throw new AppError("STATUS_NOT_FOUND", {
          detail: `Automation rule "${ruleId}" not found`,
        });
      }
      await this.assertRuleVisibleToActor(single, actor);
      rules = [single];
    } else {
      const qb = this.ruleRepo.createQueryBuilder("rule");
      await this.applyVisibilityScope(qb, actor, dto.projectId);
      qb.orderBy("rule.updated_at", "DESC")
        .addOrderBy("rule.created_at", "DESC")
        .take(MAX_SIMULATE_RULES);
      rules = await qb.getMany();
    }

    const nowMs = Date.now();

    // Only read DB evaluation history when caller did not supply synthetic storm inputs.
    const needsDbHistory =
      customTimestamps === undefined || customDedupKeys === undefined;
    const recentByRule =
      needsDbHistory && rules.length > 0
        ? await this.loadRecentFiredEvaluationsByRule(
            rules.map((r) => r.id),
            new Date(nowMs - AUTOMATION_RATE_WINDOW_MS),
          )
        : new Map<string, AutomationRuleEvaluation[]>();

    const results: SimulateAutomationRuleResultDto[] = [];
    let matchedCount = 0;
    let wouldFireCount = 0;
    let firedCount = 0;
    let suppressedCount = 0;
    let notMatchedCount = 0;

    for (const rule of rules) {
      const dbHistory = recentByRule.get(rule.id) ?? [];
      const effectiveTimestamps =
        customTimestamps !== undefined
          ? customTimestamps
          : this.deriveTimestampsFromHistory(rule, dbHistory);
      const effectiveDedupKeys =
        customDedupKeys !== undefined
          ? customDedupKeys
          : this.deriveDedupFingerprintsFromHistory(rule, dbHistory, nowMs);

      const evaluated = evaluateRuleAgainstEvent(rule, {
        eventSource,
        eventKey,
        payload,
        recentFireTimestamps: effectiveTimestamps,
        recentDedupKeys: effectiveDedupKeys,
        nowMs,
      });

      if (evaluated.outcome === "not_matched") {
        notMatchedCount += 1;
      } else {
        matchedCount += 1;
        if (evaluated.outcome === "matched_fired") {
          firedCount += 1;
          if (evaluated.wouldFire) {
            wouldFireCount += 1;
          }
        } else {
          suppressedCount += 1;
        }
      }

      results.push(evaluated);
    }

    return {
      eventSource,
      eventKey,
      simulatedAt: new Date(nowMs).toISOString(),
      evaluatedCount: results.length,
      matchedCount,
      wouldFireCount,
      firedCount,
      suppressedCount,
      notMatchedCount,
      results,
    };
  }

  // ─── Live Event Evaluation & Alert-Storm Suppression Persistence ───────────

  /**
   * Evaluates an incoming live platform event against all enabled rules matching
   * `eventSource` and project scope, enforces alert-storm suppression using
   * recent persisted evaluations, appends an `automation_rule_evaluations` audit
   * row, updates rule counters, and emits `automation.rule.fired` on DomainEventBus.
   */
  async evaluateEvent(
    input: EvaluateLiveEventInput,
  ): Promise<EvaluateLiveEventResponse> {
    const eventSource = this.requireValidEventSource(input.eventSource);
    const eventKey = this.requireValidEventKey(input.eventKey);
    const payload = assertPlainObjectPayload(input.payload);
    const projectId = this.normalizeOptionalProjectId(input.projectId);
    const nowMs =
      input.occurredAt !== undefined
        ? (normalizeTimestampToMs(input.occurredAt) ?? Date.now())
        : Date.now();
    const now = new Date(nowMs);

    const qb = this.ruleRepo
      .createQueryBuilder("rule")
      .where("rule.enabled = :enabled", { enabled: true })
      .andWhere("rule.event_source = :eventSource", { eventSource });

    if (projectId) {
      qb.andWhere("(rule.project_id IS NULL OR rule.project_id = :projectId)", {
        projectId,
      });
    } else {
      qb.andWhere("rule.project_id IS NULL");
    }

    qb.orderBy("rule.created_at", "ASC").addOrderBy("rule.id", "ASC");
    const candidateRules = await qb.getMany();

    const recentByRule =
      candidateRules.length > 0
        ? await this.loadRecentFiredEvaluationsByRule(
            candidateRules.map((r) => r.id),
            new Date(nowMs - AUTOMATION_RATE_WINDOW_MS),
          )
        : new Map<string, AutomationRuleEvaluation[]>();

    const results: FullRuleEvaluationResult[] = [];
    let firedCount = 0;
    let suppressedCount = 0;
    let notMatchedCount = 0;

    for (const rule of candidateRules) {
      const dbHistory = recentByRule.get(rule.id) ?? [];
      const timestamps = this.deriveTimestampsFromHistory(rule, dbHistory);
      const dedupKeys = this.deriveDedupFingerprintsFromHistory(
        rule,
        dbHistory,
        nowMs,
      );

      const evaluated = evaluateRuleAgainstEvent(rule, {
        eventSource,
        eventKey,
        payload,
        recentFireTimestamps: timestamps,
        recentDedupKeys: dedupKeys,
        nowMs,
      });

      results.push(evaluated);

      // Avoid flooding evaluations table with completely unrelated patterns;
      // record whenever pattern matched (fired, suppressed, or condition-rejected).
      if (!evaluated.patternMatched) {
        notMatchedCount += 1;
        continue;
      }

      const evalRow = this.evalRepo.create({
        ruleId: rule.id,
        eventSource,
        eventKey,
        dedupFingerprint: evaluated.dedupFingerprint,
        outcome: evaluated.outcome,
        reason: sanitizeSecrets(evaluated.reason, {
          maxLength: AUTOMATION_MAX_REASON_LENGTH,
        }),
        createdAt: now,
      });
      await this.evalRepo.save(evalRow);

      if (evaluated.outcome === "matched_fired") {
        firedCount += 1;
        await this.ruleRepo
          .createQueryBuilder()
          .update(AutomationEventRule)
          .set({
            firesLastHour: evaluated.suppression.firesInLastHour + 1,
            lastFiredAt: now,
            updatedAt: now,
          })
          .where("id = :id", { id: rule.id })
          .execute();

        this.emitRuleFiredFailOpen({
          ruleId: rule.id,
          ruleName: rule.name,
          projectId: rule.projectId ?? null,
          eventSource,
          eventKey,
          actionKind: rule.actionKind,
          actionConfig: sanitizeActionConfigForOutput(rule.actionConfigJson),
          dedupKey: evaluated.dedupKey,
          dedupFingerprint: evaluated.dedupFingerprint,
          occurredAt: now.toISOString(),
        });
      } else if (evaluated.outcome === "not_matched") {
        notMatchedCount += 1;
      } else {
        suppressedCount += 1;
        await this.ruleRepo
          .createQueryBuilder()
          .update(AutomationEventRule)
          .set({
            firesLastHour: evaluated.suppression.firesInLastHour,
            suppressedCount: () => '"suppressed_count" + 1',
            updatedAt: now,
          })
          .where("id = :id", { id: rule.id })
          .execute();
      }
    }

    return {
      eventSource,
      eventKey,
      evaluatedCount: results.length,
      firedCount,
      suppressedCount,
      notMatchedCount,
      results,
    };
  }

  // ─── Access Scoping Helpers ────────────────────────────────────────────────

  private async applyVisibilityScope(
    qb: ReturnType<Repository<AutomationEventRule>["createQueryBuilder"]>,
    actor: AuthUser,
    requestedProjectIdRaw?: string,
  ): Promise<void> {
    const requestedProjectId =
      typeof requestedProjectIdRaw === "string" &&
      requestedProjectIdRaw.trim().length > 0
        ? requestedProjectIdRaw.trim()
        : null;

    if (requestedProjectId && !isUuidShape(requestedProjectId)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "projectId must be a valid UUID",
      });
    }

    if (actor.role === UserRole.ADMIN) {
      if (requestedProjectId) {
        qb.andWhere("rule.project_id = :projectId", {
          projectId: requestedProjectId,
        });
      }
      return;
    }

    const memberProjectIds = await this.getMemberProjectIds(actor.id);
    if (requestedProjectId) {
      if (!memberProjectIds.includes(requestedProjectId)) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "Caller does not have membership access to the requested project's automation rules",
        });
      }
      qb.andWhere("rule.project_id = :projectId", {
        projectId: requestedProjectId,
      });
      return;
    }

    if (memberProjectIds.length > 0) {
      qb.andWhere(
        "(rule.project_id IS NULL OR rule.project_id IN (:...memberProjectIds) OR rule.created_by = :actorId)",
        { memberProjectIds, actorId: actor.id },
      );
    } else {
      qb.andWhere("(rule.project_id IS NULL OR rule.created_by = :actorId)", {
        actorId: actor.id,
      });
    }
  }

  private async assertRuleVisibleToActor(
    rule: AutomationEventRule,
    actor: AuthUser,
  ): Promise<void> {
    if (actor.role === UserRole.ADMIN) return;
    if (rule.projectId === null) return;
    if (rule.createdBy !== null && rule.createdBy === actor.id) return;

    const memberProjectIds = await this.getMemberProjectIds(actor.id);
    if (!memberProjectIds.includes(rule.projectId)) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail:
          "Caller does not have access to this project-scoped automation rule",
      });
    }
  }

  /**
   * Fail-closed lookup of project memberships for non-ADMIN callers.
   * Returns an empty array if DataSource is unavailable or `project_members`
   * table does not exist, ensuring non-ADMIN callers never bypass project scoping.
   */
  private async getMemberProjectIds(userId: number): Promise<string[]> {
    if (!Number.isInteger(userId) || userId <= 0) {
      return [];
    }

    const manager = (
      this.ruleRepo as {
        manager?: {
          query?: (sql: string, params?: unknown[]) => Promise<unknown>;
        };
      }
    ).manager;

    const queryFn =
      this.dataSource && typeof this.dataSource.query === "function"
        ? (sql: string, params: unknown[]) =>
            this.dataSource!.query(sql, params)
        : manager && typeof manager.query === "function"
          ? (sql: string, params: unknown[]) => manager.query!(sql, params)
          : null;

    if (!queryFn) {
      return [];
    }

    try {
      const rows = (await queryFn(
        `SELECT "projectId" FROM "project_members" WHERE "userId" = $1`,
        [userId],
      )) as Array<{ projectId?: unknown }>;
      if (!Array.isArray(rows)) return [];
      return rows
        .map((r) =>
          typeof r?.projectId === "string" ? r.projectId.trim() : "",
        )
        .filter((id) => id.length > 0);
    } catch (err: unknown) {
      const pgErr = err as
        { code?: unknown; driverError?: { code?: unknown } } | null | undefined;
      const code = pgErr?.code ?? pgErr?.driverError?.code;
      if (code === "42P01" || code === "42703") {
        return [];
      }
      throw err;
    }
  }

  // ─── History Query Helpers ─────────────────────────────────────────────────

  private async loadRecentFiredEvaluationsByRule(
    ruleIds: readonly string[],
    cutoff: Date,
  ): Promise<Map<string, AutomationRuleEvaluation[]>> {
    const grouped = new Map<string, AutomationRuleEvaluation[]>();
    if (ruleIds.length === 0) return grouped;

    const rows = await this.evalRepo
      .createQueryBuilder("ev")
      .where("ev.rule_id IN (:...ruleIds)", { ruleIds })
      .andWhere("ev.outcome = :outcome", { outcome: "matched_fired" })
      .andWhere("ev.created_at >= :cutoff", { cutoff })
      .orderBy("ev.created_at", "DESC")
      .getMany();

    for (const row of rows) {
      const list = grouped.get(row.ruleId) ?? [];
      list.push(row);
      grouped.set(row.ruleId, list);
    }
    return grouped;
  }

  private deriveTimestampsFromHistory(
    rule: AutomationEventRule,
    history: readonly AutomationRuleEvaluation[],
  ): Date[] {
    if (history.length > 0) {
      return history
        .map((ev) =>
          ev.createdAt instanceof Date ? ev.createdAt : new Date(ev.createdAt),
        )
        .filter((d) => !Number.isNaN(d.getTime()));
    }
    if (rule.lastFiredAt) {
      const d =
        rule.lastFiredAt instanceof Date
          ? rule.lastFiredAt
          : new Date(rule.lastFiredAt);
      if (!Number.isNaN(d.getTime())) return [d];
    }
    return [];
  }

  private deriveDedupFingerprintsFromHistory(
    rule: AutomationEventRule,
    history: readonly AutomationRuleEvaluation[],
    nowMs: number,
  ): string[] {
    if (history.length === 0) return [];
    // Active dedup window: cooldown window when set, or 1 hour when an explicit
    // dedupKeyTemplate is configured with cooldownSeconds=0.
    const dedupWindowMs =
      rule.cooldownSeconds > 0
        ? rule.cooldownSeconds * 1000
        : rule.dedupKeyTemplate
          ? AUTOMATION_RATE_WINDOW_MS
          : 0;
    if (dedupWindowMs <= 0) return [];

    const out: string[] = [];
    for (const ev of history) {
      const ts = normalizeTimestampToMs(ev.createdAt);
      if (ts === null || ts > nowMs) continue;
      if (nowMs - ts < dedupWindowMs && ev.dedupFingerprint) {
        out.push(ev.dedupFingerprint);
      }
    }
    return out;
  }

  // ─── EventBus & Audit Helpers ──────────────────────────────────────────────

  private emitRuleFiredFailOpen(
    payload: AutomationRuleFiredEventPayload,
  ): void {
    if (!this.eventBus) return;
    try {
      this.eventBus.emit(
        AUTOMATION_RULE_FIRED_EVENT as unknown as DomainEventName,
        payload,
      );
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `DomainEventBus emit failed for automation rule ${payload.ruleId}: ${safeErr}`,
      );
    }
  }

  private async writeAuditFailOpen(
    action: string,
    resourceId: string,
    actor: AuthUser | undefined,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor?.id,
        username: actor?.username,
        action,
        resource: AUTOMATION_RULES_AUDIT_RESOURCE,
        resourceId,
        detail,
        result: "success",
      });
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Audit log write failed on ${action} (${resourceId}): ${safeErr}`,
      );
    }
  }

  // ─── Validation & Normalization Helpers ────────────────────────────────────

  private requireNonEmptyName(raw: string): string {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed || trimmed.length > AUTOMATION_MAX_NAME_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `name must be a non-empty string up to ${AUTOMATION_MAX_NAME_LENGTH} characters`,
      });
    }
    return trimmed;
  }

  private normalizeOptionalProjectId(
    raw: string | null | undefined,
  ): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "projectId must be a valid UUID or null",
      });
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (!isUuidShape(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "projectId must be a valid UUID",
      });
    }
    return trimmed;
  }

  private requireValidEventSource(raw: unknown): AutomationEventSource {
    if (!isValidEventSource(raw)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `eventSource must be one of: ${AUTOMATION_EVENT_SOURCES.join(", ")}`,
      });
    }
    return raw;
  }

  private requireValidEventPattern(raw: unknown): string {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!isValidEventPattern(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "eventPattern must be a valid glob pattern (e.g. prod.deploy.*) without whitespace or control characters",
      });
    }
    return trimmed;
  }

  private requireValidEventKey(raw: unknown): string {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!isValidEventKey(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "eventKey must be a non-empty string up to 160 characters without control characters",
      });
    }
    return trimmed;
  }

  private requireValidActionKind(raw: unknown): AutomationActionKind {
    if (!isValidActionKind(raw)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `actionKind must be one of: ${AUTOMATION_ACTION_KINDS.join(", ")}`,
      });
    }
    return raw;
  }

  private normalizeAndValidateConditions(
    conditions: readonly AutomationCondition[],
  ): AutomationCondition[] {
    const err = validateConditions(conditions);
    if (err) {
      throw new AppError("STATUS_BAD_REQUEST", { detail: err });
    }
    return conditions.map((c) => ({
      field: c.field.trim(),
      op: c.op,
      value: Array.isArray(c.value) ? [...c.value] : c.value,
    }));
  }

  private normalizeAndValidateActionConfig(
    actionKind: AutomationActionKind,
    config: unknown,
  ): AutomationActionConfig {
    const err = validateActionConfig(actionKind, config);
    if (err) {
      throw new AppError("STATUS_BAD_REQUEST", { detail: err });
    }
    return { ...(config as AutomationActionConfig) };
  }

  private normalizeAndValidateDedupKeyTemplate(
    raw: string | null | undefined,
  ): string | null {
    const err = validateDedupKeyTemplate(raw);
    if (err) {
      throw new AppError("STATUS_BAD_REQUEST", { detail: err });
    }
    return normalizeOptionalText(
      raw,
      AUTOMATION_MAX_DEDUP_TEMPLATE_LENGTH,
      "dedupKeyTemplate",
    );
  }

  private normalizeCooldownSeconds(raw: number): number {
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < 0 ||
      raw > AUTOMATION_MAX_COOLDOWN_SECONDS
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `cooldownSeconds must be an integer between 0 and ${AUTOMATION_MAX_COOLDOWN_SECONDS}`,
      });
    }
    return raw;
  }

  private normalizeMaxFiresPerHour(raw: number): number {
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < AUTOMATION_MIN_FIRES_PER_HOUR ||
      raw > AUTOMATION_MAX_FIRES_PER_HOUR
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `maxFiresPerHour must be an integer between ${AUTOMATION_MIN_FIRES_PER_HOUR} and ${AUTOMATION_MAX_FIRES_PER_HOUR}`,
      });
    }
    return raw;
  }

  private normalizeSimulateTimestamps(
    raw: ReadonlyArray<string | number> | undefined,
  ): number[] | undefined {
    if (raw === undefined) return undefined;
    if (!Array.isArray(raw)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "recentFireTimestamps must be an array of ISO strings or epoch ms numbers",
      });
    }
    if (raw.length > AUTOMATION_MAX_SIMULATE_HISTORY_ITEMS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `recentFireTimestamps exceeds maximum length (${AUTOMATION_MAX_SIMULATE_HISTORY_ITEMS})`,
      });
    }
    const out: number[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      const ts = normalizeTimestampToMs(raw[i]);
      if (ts === null) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `recentFireTimestamps[${i}] is not a valid timestamp`,
        });
      }
      out.push(ts);
    }
    return out;
  }

  private normalizeSimulateDedupKeys(
    raw: ReadonlyArray<string> | undefined,
  ): string[] | undefined {
    if (raw === undefined) return undefined;
    if (!Array.isArray(raw)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "recentDedupKeys must be an array of strings",
      });
    }
    if (raw.length > AUTOMATION_MAX_SIMULATE_HISTORY_ITEMS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `recentDedupKeys exceeds maximum length (${AUTOMATION_MAX_SIMULATE_HISTORY_ITEMS})`,
      });
    }
    const out: string[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      const item = raw[i];
      if (typeof item !== "string" || item.trim().length === 0) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `recentDedupKeys[${i}] must be a non-empty string`,
        });
      }
      out.push(item.trim());
    }
    return out;
  }

  // ─── DTO Mappers ───────────────────────────────────────────────────────────

  private toRuleViewDto(row: AutomationEventRule): AutomationEventRuleViewDto {
    const conditions: AutomationCondition[] = Array.isArray(row.conditionsJson)
      ? row.conditionsJson.map((c) => ({
          field: c.field,
          op: c.op,
          value: Array.isArray(c.value) ? [...c.value] : c.value,
        }))
      : [];

    return {
      id: row.id,
      name: row.name,
      description: row.description ?? null,
      projectId: row.projectId ?? null,
      enabled: Boolean(row.enabled),
      eventSource: row.eventSource,
      eventPattern: row.eventPattern,
      conditions,
      actionKind: row.actionKind,
      actionConfig: sanitizeActionConfigForOutput(row.actionConfigJson),
      dedupKeyTemplate: row.dedupKeyTemplate ?? null,
      cooldownSeconds: row.cooldownSeconds,
      maxFiresPerHour: row.maxFiresPerHour,
      firesLastHour: row.firesLastHour ?? 0,
      suppressedCount: row.suppressedCount ?? 0,
      lastFiredAt: toIsoOrNull(row.lastFiredAt),
      createdBy: row.createdBy ?? null,
      createdAt: toIsoRequired(row.createdAt),
      updatedAt: toIsoRequired(row.updatedAt),
    };
  }

  private toEvaluationViewDto(
    row: AutomationRuleEvaluation,
  ): AutomationRuleEvaluationViewDto {
    return {
      id: row.id,
      ruleId: row.ruleId,
      eventSource: row.eventSource,
      eventKey: row.eventKey,
      dedupFingerprint: row.dedupFingerprint,
      outcome: row.outcome,
      reason:
        typeof row.reason === "string"
          ? sanitizeSecrets(row.reason, {
              maxLength: AUTOMATION_MAX_REASON_LENGTH,
            })
          : null,
      createdAt: toIsoRequired(row.createdAt),
    };
  }
}
