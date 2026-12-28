import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import type { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import type { DomainEventName } from "../../common/events/domain-events";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  AgentTopicSubscriptionListResponseDto,
  AgentTopicSubscriptionViewDto,
  CreateAgentTopicSubscriptionDto,
  DeleteAgentTopicSubscriptionResponseDto,
  ListAgentTopicSubscriptionsQueryDto,
  PublishTopicEventDto,
  PublishTopicEventResponseDto,
  PublishTopicOutcome,
  PublishTopicResultItemDto,
  SimulateTopicSubscriptionDto,
  SimulateTopicSubscriptionResponseDto,
  UpdateAgentTopicSubscriptionDto,
} from "./dto/agent-topic-bus.dto";
import {
  AgentTopicSubscription,
  TOPIC_SESSION_STRATEGIES,
  TOPIC_TARGET_KINDS,
  type TopicFilterRule,
  type TopicSessionStrategy,
  type TopicTargetKind,
} from "./entities/agent-topic-subscription.entity";
import {
  BoundedTopicCooldownTracker,
  clampMaxCascadeDepth,
  evaluateCascadeAndCooldown,
  evaluateTopicFilterRules,
  isValidTopicName,
  isValidTopicPattern,
  matchTopicPattern,
  renderTopicPromptPreview,
  simulateSubscriptionMatch,
  TOPIC_DEFAULT_COOLDOWN_SEC,
  TOPIC_DEFAULT_MAX_CASCADE_DEPTH,
  TOPIC_MAX_CASCADE_DEPTH,
  TOPIC_MAX_COOLDOWN_ENTRIES,
  TOPIC_MAX_COOLDOWN_SEC,
  TOPIC_MAX_PAYLOAD_BYTES,
  TOPIC_MAX_PROMPT_TEMPLATE_LENGTH,
  TOPIC_MIN_CASCADE_DEPTH,
  validateTopicFilterRules,
} from "./topic-matcher.util";

export const AGENT_TOPIC_BUS_AUDIT_RESOURCE =
  "agent_topic_subscription" as const;

export const AGENT_TOPIC_BUS_DISPATCH_EVENT = "agent.topic.dispatched" as const;

export interface AgentTopicDispatchedEventPayload {
  topic: string;
  subscriptionId: string;
  subscriptionName: string;
  targetKind: TopicTargetKind;
  targetId: string;
  sessionStrategy: TopicSessionStrategy;
  cascadeDepth: number;
  nextCascadeDepth: number;
  dedupKey: string;
  renderedPromptPreview: string;
  publishedBy: number | null;
  occurredAt: string;
}

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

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
      detail: `${fieldName} exceeds maximum length (${maxLength})`,
    });
  }
  return trimmed;
}

function assertPlainObjectPayload(payload: unknown): Record<string, unknown> {
  if (
    payload === null ||
    payload === undefined ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "payload must be a JSON object",
    });
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "payload must be JSON-serializable",
    });
  }
  if (Buffer.byteLength(serialized, "utf8") > TOPIC_MAX_PAYLOAD_BYTES) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `payload exceeds maximum size (${TOPIC_MAX_PAYLOAD_BYTES} bytes)`,
    });
  }
  return payload as Record<string, unknown>;
}

function normalizeCascadeDepthInput(raw: unknown): number {
  if (raw === undefined || raw === null) return 0;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "cascadeDepth must be a non-negative integer",
    });
  }
  return raw;
}

@Injectable()
export class AgentTopicBusService {
  private readonly logger = new Logger(AgentTopicBusService.name);
  private readonly cooldownTracker = new BoundedTopicCooldownTracker(
    TOPIC_MAX_COOLDOWN_ENTRIES,
  );

  constructor(
    @InjectRepository(AgentTopicSubscription)
    private readonly repo: Repository<AgentTopicSubscription>,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly eventBus: DomainEventBus | null = null,
    @Optional()
    @InjectDataSource()
    private readonly dataSource: DataSource | null = null,
  ) {}

  // ─── CRUD ──────────────────────────────────────────────────────────────────

  async listSubscriptions(
    query: ListAgentTopicSubscriptionsQueryDto = {},
    actor?: AuthUser,
  ): Promise<AgentTopicSubscriptionListResponseDto> {
    if (!actor) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Authentication is required to list agent topic subscriptions",
      });
    }

    const limit = Math.min(
      MAX_LIST_LIMIT,
      Math.max(1, query.limit ?? DEFAULT_LIST_LIMIT),
    );
    const offset = Math.max(0, query.offset ?? 0);

    const qb = this.repo.createQueryBuilder("sub");
    const requestedProjectId =
      typeof query.projectId === "string" && query.projectId.trim().length > 0
        ? query.projectId.trim()
        : null;

    if (actor.role === UserRole.ADMIN) {
      if (requestedProjectId) {
        qb.andWhere("sub.project_id = :projectId", {
          projectId: requestedProjectId,
        });
      }
    } else {
      const memberProjectIds = await this.getMemberProjectIds(actor.id);
      if (requestedProjectId) {
        if (!memberProjectIds.includes(requestedProjectId)) {
          throw new AppError("STATUS_FORBIDDEN", {
            detail:
              "Caller does not have membership access to the requested project's topic subscriptions",
          });
        }
        qb.andWhere("sub.project_id = :projectId", {
          projectId: requestedProjectId,
        });
      } else if (memberProjectIds.length > 0) {
        qb.andWhere(
          "(sub.project_id IS NULL OR sub.project_id IN (:...memberProjectIds))",
          { memberProjectIds },
        );
      } else {
        qb.andWhere("sub.project_id IS NULL");
      }
    }
    if (typeof query.enabled === "boolean") {
      qb.andWhere("sub.enabled = :enabled", { enabled: query.enabled });
    }
    if (query.targetKind) {
      qb.andWhere("sub.target_kind = :targetKind", {
        targetKind: query.targetKind,
      });
    }
    const patternSearch = query.topicPattern?.trim();
    if (patternSearch) {
      const escaped = `%${escapeLikePattern(patternSearch)}%`;
      qb.andWhere(
        `(sub.topic_pattern ILIKE :pattern ESCAPE '\\' OR sub.name ILIKE :pattern ESCAPE '\\')`,
        { pattern: escaped },
      );
    }

    qb.orderBy("sub.updated_at", "DESC")
      .addOrderBy("sub.created_at", "DESC")
      .take(limit)
      .skip(offset);

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map((row) => this.toViewDto(row)),
      total,
    };
  }

  async createSubscription(
    dto: CreateAgentTopicSubscriptionDto,
    actor?: AuthUser,
  ): Promise<AgentTopicSubscriptionViewDto> {
    const name = this.requireNonEmptyName(dto.name);
    const description = normalizeOptionalText(
      dto.description,
      2000,
      "description",
    );
    const topicPattern = this.requireValidTopicPattern(dto.topicPattern);
    const filterRules = this.normalizeAndValidateFilterRules(
      dto.filterRules ?? [],
    );
    const targetKind = this.requireValidTargetKind(dto.targetKind);
    const targetId = this.requireNonEmptyUuidField(dto.targetId, "targetId");
    const sessionStrategy = this.normalizeSessionStrategy(
      dto.sessionStrategy ?? "new",
    );
    const promptTemplate = normalizeOptionalText(
      dto.promptTemplate,
      TOPIC_MAX_PROMPT_TEMPLATE_LENGTH,
      "promptTemplate",
    );
    const maxCascadeDepth = this.normalizeMaxCascadeDepth(
      dto.maxCascadeDepth ?? TOPIC_DEFAULT_MAX_CASCADE_DEPTH,
    );
    const cooldownSec = this.normalizeCooldownSec(
      dto.cooldownSec ?? TOPIC_DEFAULT_COOLDOWN_SEC,
    );
    const enabled = dto.enabled ?? true;
    const projectId = dto.projectId ?? null;

    const entity = this.repo.create({
      name,
      description,
      projectId,
      topicPattern,
      filterRules,
      targetKind,
      targetId,
      sessionStrategy,
      promptTemplate,
      maxCascadeDepth,
      cooldownSec,
      enabled,
      lastMatchedAt: null,
      matchCount: 0,
      createdBy: actor?.id ?? null,
    });

    const saved = await this.repo.save(entity);

    await this.writeAuditFailOpen("agent_topic_bus.create", saved.id, actor, {
      name: saved.name,
      topicPattern: saved.topicPattern,
      targetKind: saved.targetKind,
      targetId: saved.targetId,
      sessionStrategy: saved.sessionStrategy,
      maxCascadeDepth: saved.maxCascadeDepth,
      cooldownSec: saved.cooldownSec,
      enabled: saved.enabled,
      filterRuleCount: saved.filterRules.length,
    });

    return this.toViewDto(saved);
  }

  async updateSubscription(
    id: string,
    dto: UpdateAgentTopicSubscriptionDto,
    actor?: AuthUser,
  ): Promise<AgentTopicSubscriptionViewDto> {
    const existing = await this.repo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "AGENT_TOPIC_SUBSCRIPTION_NOT_FOUND",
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
        2000,
        "description",
      );
      changedFields.push("description");
    }
    if (dto.projectId !== undefined) {
      existing.projectId = dto.projectId ?? null;
      changedFields.push("projectId");
    }
    if (dto.topicPattern !== undefined) {
      existing.topicPattern = this.requireValidTopicPattern(dto.topicPattern);
      changedFields.push("topicPattern");
    }
    if (dto.filterRules !== undefined) {
      existing.filterRules = this.normalizeAndValidateFilterRules(
        dto.filterRules,
      );
      changedFields.push("filterRules");
    }
    if (dto.targetKind !== undefined) {
      existing.targetKind = this.requireValidTargetKind(dto.targetKind);
      changedFields.push("targetKind");
    }
    if (dto.targetId !== undefined) {
      existing.targetId = this.requireNonEmptyUuidField(
        dto.targetId,
        "targetId",
      );
      changedFields.push("targetId");
    }
    if (dto.sessionStrategy !== undefined) {
      existing.sessionStrategy = this.normalizeSessionStrategy(
        dto.sessionStrategy,
      );
      changedFields.push("sessionStrategy");
    }
    if (dto.promptTemplate !== undefined) {
      existing.promptTemplate = normalizeOptionalText(
        dto.promptTemplate,
        TOPIC_MAX_PROMPT_TEMPLATE_LENGTH,
        "promptTemplate",
      );
      changedFields.push("promptTemplate");
    }
    if (dto.maxCascadeDepth !== undefined) {
      existing.maxCascadeDepth = this.normalizeMaxCascadeDepth(
        dto.maxCascadeDepth,
      );
      changedFields.push("maxCascadeDepth");
    }
    if (dto.cooldownSec !== undefined) {
      existing.cooldownSec = this.normalizeCooldownSec(dto.cooldownSec);
      changedFields.push("cooldownSec");
    }
    if (dto.enabled !== undefined) {
      existing.enabled = Boolean(dto.enabled);
      changedFields.push("enabled");
    }

    const saved = await this.repo.save(existing);

    await this.writeAuditFailOpen("agent_topic_bus.update", saved.id, actor, {
      changedFields,
      topicPattern: saved.topicPattern,
      targetKind: saved.targetKind,
      targetId: saved.targetId,
      enabled: saved.enabled,
      maxCascadeDepth: saved.maxCascadeDepth,
      cooldownSec: saved.cooldownSec,
    });

    return this.toViewDto(saved);
  }

  async deleteSubscription(
    id: string,
    actor?: AuthUser,
  ): Promise<DeleteAgentTopicSubscriptionResponseDto> {
    const existing = await this.repo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "AGENT_TOPIC_SUBSCRIPTION_NOT_FOUND",
      });
    }

    await this.repo.remove(existing);
    this.cooldownTracker.clearForSubscription(id);

    await this.writeAuditFailOpen("agent_topic_bus.delete", id, actor, {
      name: existing.name,
      topicPattern: existing.topicPattern,
      targetKind: existing.targetKind,
      targetId: existing.targetId,
    });

    return { deleted: true, id };
  }

  // ─── Publish & Single-Subscription Simulate ────────────────────────────────

  async publish(
    dto: PublishTopicEventDto,
    actor?: AuthUser,
    nowMs: number = Date.now(),
  ): Promise<PublishTopicEventResponseDto> {
    const dryRun = dto.dryRun === true;
    if (!actor) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Authentication is required to publish to the agent topic bus",
      });
    }
    const isAdmin = actor.role === UserRole.ADMIN;
    if (!dryRun && !isAdmin) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail:
          "Only administrators may perform live topic bus publishes; non-admin callers must use dryRun=true",
      });
    }

    const normalizedProjectId =
      typeof dto.projectId === "string" && dto.projectId.trim().length > 0
        ? dto.projectId.trim()
        : undefined;

    let accessibleProjectSet: Set<string> | null = null;
    if (!isAdmin) {
      const memberProjectIds = await this.getMemberProjectIds(actor.id);
      accessibleProjectSet = new Set(memberProjectIds);
      if (
        normalizedProjectId &&
        !accessibleProjectSet.has(normalizedProjectId)
      ) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "Caller does not have membership access to the requested project",
        });
      }
    }

    const topic = typeof dto.topic === "string" ? dto.topic.trim() : "";
    if (!isValidTopicName(topic)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "topic must be a valid concrete dot-delimited topic name without wildcards",
      });
    }
    const payload = assertPlainObjectPayload(dto.payload);
    const cascadeDepth = normalizeCascadeDepthInput(dto.cascadeDepth);
    const now = new Date(nowMs);

    const enabledSubs =
      await this.loadEnabledSubscriptions(normalizedProjectId);
    const results: PublishTopicResultItemDto[] = [];
    let matchedCount = 0;
    let dispatchedCount = 0;
    let suppressedCount = 0;

    for (const sub of enabledSubs) {
      if (
        !isAdmin &&
        sub.projectId !== null &&
        !accessibleProjectSet?.has(sub.projectId)
      ) {
        continue;
      }
      if (!matchTopicPattern(sub.topicPattern, topic)) {
        continue;
      }

      const filterEval = evaluateTopicFilterRules(payload, sub.filterRules);
      if (!filterEval.matched) {
        suppressedCount += 1;
        results.push({
          subscriptionId: sub.id,
          name: sub.name,
          targetKind: sub.targetKind,
          targetId: sub.targetId,
          sessionStrategy: sub.sessionStrategy,
          outcome: "suppressed_filter",
          renderedPromptPreview: "",
        });
        continue;
      }

      const guard = evaluateCascadeAndCooldown(this.cooldownTracker, {
        subscriptionId: sub.id,
        maxCascadeDepth: sub.maxCascadeDepth,
        cooldownSec: sub.cooldownSec,
        cascadeDepth,
        dedupKey: dto.dedupKey,
        topic,
        dryRun,
        nowMs,
      });

      const renderedPromptPreview = renderTopicPromptPreview(
        sub.promptTemplate,
        topic,
        payload,
      );

      if (!guard.allowed) {
        const outcome: PublishTopicOutcome =
          guard.reason === "suppressed_cascade_limit"
            ? "suppressed_cascade"
            : "suppressed_cooldown";
        suppressedCount += 1;
        results.push({
          subscriptionId: sub.id,
          name: sub.name,
          targetKind: sub.targetKind,
          targetId: sub.targetId,
          sessionStrategy: sub.sessionStrategy,
          outcome,
          renderedPromptPreview,
        });
        continue;
      }

      matchedCount += 1;

      if (dryRun) {
        results.push({
          subscriptionId: sub.id,
          name: sub.name,
          targetKind: sub.targetKind,
          targetId: sub.targetId,
          sessionStrategy: sub.sessionStrategy,
          outcome: "matched",
          renderedPromptPreview,
        });
        continue;
      }

      // Live publish: persist match stats atomically and emit onto DomainEventBus.
      dispatchedCount += 1;
      await this.incrementMatchStats(sub.id, now);
      this.emitDispatchEventFailOpen({
        topic,
        subscriptionId: sub.id,
        subscriptionName: sub.name,
        targetKind: sub.targetKind,
        targetId: sub.targetId,
        sessionStrategy: sub.sessionStrategy,
        cascadeDepth,
        nextCascadeDepth: cascadeDepth + 1,
        dedupKey: guard.effectiveDedupKey,
        renderedPromptPreview,
        publishedBy: actor?.id ?? null,
        occurredAt: now.toISOString(),
      });

      results.push({
        subscriptionId: sub.id,
        name: sub.name,
        targetKind: sub.targetKind,
        targetId: sub.targetId,
        sessionStrategy: sub.sessionStrategy,
        outcome: "dispatched",
        renderedPromptPreview,
      });
    }

    return {
      topic,
      dryRun,
      cascadeDepth,
      matchedCount,
      dispatchedCount,
      suppressedCount,
      results,
    };
  }

  async simulateSubscription(
    id: string,
    dto: SimulateTopicSubscriptionDto,
    actor?: AuthUser,
    nowMs: number = Date.now(),
  ): Promise<SimulateTopicSubscriptionResponseDto> {
    if (!actor) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Authentication is required to simulate topic subscriptions",
      });
    }
    const sub = await this.repo.findOne({ where: { id } });
    if (!sub) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "AGENT_TOPIC_SUBSCRIPTION_NOT_FOUND",
      });
    }
    if (actor.role !== UserRole.ADMIN && sub.projectId !== null) {
      const memberProjectIds = await this.getMemberProjectIds(actor.id);
      if (!memberProjectIds.includes(sub.projectId)) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "Caller does not have membership access to this project-scoped topic subscription",
        });
      }
    }

    const topic = typeof dto.topic === "string" ? dto.topic.trim() : "";
    if (!isValidTopicName(topic)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "topic must be a valid concrete dot-delimited topic name without wildcards",
      });
    }
    const payload = assertPlainObjectPayload(dto.payload);
    const cascadeDepth = normalizeCascadeDepthInput(dto.cascadeDepth);

    const evaluation = simulateSubscriptionMatch(this.cooldownTracker, {
      subscriptionId: sub.id,
      enabled: sub.enabled,
      topicPattern: sub.topicPattern,
      filterRules: sub.filterRules,
      promptTemplate: sub.promptTemplate,
      maxCascadeDepth: sub.maxCascadeDepth,
      cooldownSec: sub.cooldownSec,
      topic,
      payload,
      cascadeDepth,
      dedupKey: dto.dedupKey,
      nowMs,
    });

    return {
      subscriptionId: sub.id,
      name: sub.name,
      topicPattern: sub.topicPattern,
      topic,
      targetKind: sub.targetKind,
      targetId: sub.targetId,
      sessionStrategy: sub.sessionStrategy,
      enabled: sub.enabled,
      topicMatched: evaluation.topicMatched,
      filterMatched: evaluation.filterMatched,
      filterResults: evaluation.filterResults,
      cascadeDepth,
      maxCascadeDepth: evaluation.maxCascadeDepth,
      cascadeAllowed: evaluation.cascadeAllowed,
      cooldownSec: sub.cooldownSec,
      cooldownActive: evaluation.cooldownActive,
      wouldDispatch: evaluation.wouldDispatch,
      outcome: evaluation.outcome,
      renderedPromptPreview: evaluation.renderedPromptPreview,
    };
  }

  /** Exposed for diagnostics and bounded-memory verification in tests. */
  getCooldownTrackerSize(): number {
    return this.cooldownTracker.size;
  }

  // ─── Internal Helpers ──────────────────────────────────────────────────────

  private async loadEnabledSubscriptions(
    projectId?: string,
  ): Promise<AgentTopicSubscription[]> {
    const qb = this.repo
      .createQueryBuilder("sub")
      .where("sub.enabled = :enabled", { enabled: true });

    const normalizedProjectId =
      typeof projectId === "string" && projectId.trim().length > 0
        ? projectId.trim()
        : null;

    if (normalizedProjectId) {
      qb.andWhere("(sub.project_id IS NULL OR sub.project_id = :projectId)", {
        projectId: normalizedProjectId,
      });
    } else {
      qb.andWhere("sub.project_id IS NULL");
    }

    qb.orderBy("sub.created_at", "ASC").addOrderBy("sub.id", "ASC");
    return qb.getMany();
  }

  /**
   * Fail-closed lookup of project memberships for non-ADMIN callers.
   * Returns an empty list if DataSource is unavailable or `project_members`
   * does not exist, ensuring non-ADMIN callers never bypass project scoping.
   */
  private async getMemberProjectIds(userId: number): Promise<string[]> {
    if (!Number.isInteger(userId) || userId <= 0) {
      return [];
    }
    const manager = (
      this.repo as {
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

  private async incrementMatchStats(
    subscriptionId: string,
    matchedAt: Date,
  ): Promise<void> {
    await this.repo
      .createQueryBuilder()
      .update(AgentTopicSubscription)
      .set({
        matchCount: () => '"match_count" + 1',
        lastMatchedAt: matchedAt,
        updatedAt: matchedAt,
      })
      .where("id = :id", { id: subscriptionId })
      .execute();
  }

  private emitDispatchEventFailOpen(
    payload: AgentTopicDispatchedEventPayload,
  ): void {
    if (!this.eventBus) return;
    try {
      this.eventBus.emit(
        AGENT_TOPIC_BUS_DISPATCH_EVENT as unknown as DomainEventName,
        payload,
      );
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `DomainEventBus emit failed for subscription ${payload.subscriptionId}: ${safeErr}`,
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
        resource: AGENT_TOPIC_BUS_AUDIT_RESOURCE,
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

  private requireNonEmptyName(raw: string): string {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed || trimmed.length > 120) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "name must be a non-empty string up to 120 characters",
      });
    }
    return trimmed;
  }

  private requireValidTopicPattern(raw: string): string {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!isValidTopicPattern(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "topicPattern must be a valid dot-delimited wildcard pattern (e.g. ops.incident.*, execution.failed, deployment.**)",
      });
    }
    return trimmed;
  }

  private normalizeAndValidateFilterRules(
    rules: readonly TopicFilterRule[],
  ): TopicFilterRule[] {
    const error = validateTopicFilterRules(rules);
    if (error) {
      throw new AppError("STATUS_BAD_REQUEST", { detail: error });
    }
    return rules.map((rule) => {
      const normalized: TopicFilterRule = {
        path: rule.path.trim(),
        op: rule.op,
      };
      if (rule.value !== undefined) {
        normalized.value = Array.isArray(rule.value)
          ? [...rule.value]
          : rule.value;
      }
      return normalized;
    });
  }

  private requireValidTargetKind(raw: string): TopicTargetKind {
    if (!TOPIC_TARGET_KINDS.includes(raw as TopicTargetKind)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `targetKind must be one of: ${TOPIC_TARGET_KINDS.join(", ")}`,
      });
    }
    return raw as TopicTargetKind;
  }

  private requireNonEmptyUuidField(raw: string, fieldName: string): string {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        trimmed,
      )
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${fieldName} must be a valid UUID`,
      });
    }
    return trimmed;
  }

  private normalizeSessionStrategy(raw: string): TopicSessionStrategy {
    if (!TOPIC_SESSION_STRATEGIES.includes(raw as TopicSessionStrategy)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `sessionStrategy must be one of: ${TOPIC_SESSION_STRATEGIES.join(", ")}`,
      });
    }
    return raw as TopicSessionStrategy;
  }

  private normalizeMaxCascadeDepth(raw: number): number {
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < TOPIC_MIN_CASCADE_DEPTH ||
      raw > TOPIC_MAX_CASCADE_DEPTH
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `maxCascadeDepth must be an integer between ${TOPIC_MIN_CASCADE_DEPTH} and ${TOPIC_MAX_CASCADE_DEPTH}`,
      });
    }
    return clampMaxCascadeDepth(raw);
  }

  private normalizeCooldownSec(raw: number): number {
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < 0 ||
      raw > TOPIC_MAX_COOLDOWN_SEC
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `cooldownSec must be an integer between 0 and ${TOPIC_MAX_COOLDOWN_SEC}`,
      });
    }
    return raw;
  }

  private toViewDto(
    row: AgentTopicSubscription,
  ): AgentTopicSubscriptionViewDto {
    const filterRules: TopicFilterRule[] = Array.isArray(row.filterRules)
      ? row.filterRules.map((rule) => ({
          path: rule.path,
          op: rule.op,
          ...(rule.value !== undefined
            ? {
                value: Array.isArray(rule.value) ? [...rule.value] : rule.value,
              }
            : {}),
        }))
      : [];

    return {
      id: row.id,
      name: row.name,
      description: row.description ?? null,
      projectId: row.projectId ?? null,
      topicPattern: row.topicPattern,
      filterRules,
      targetKind: row.targetKind,
      targetId: row.targetId,
      sessionStrategy: row.sessionStrategy,
      promptTemplate: row.promptTemplate ?? null,
      maxCascadeDepth: clampMaxCascadeDepth(row.maxCascadeDepth),
      cooldownSec: row.cooldownSec,
      enabled: Boolean(row.enabled),
      lastMatchedAt: toIsoOrNull(row.lastMatchedAt),
      matchCount: row.matchCount ?? 0,
      createdBy: row.createdBy ?? null,
      createdAt: toIsoRequired(row.createdAt),
      updatedAt: toIsoRequired(row.updatedAt),
    };
  }
}
