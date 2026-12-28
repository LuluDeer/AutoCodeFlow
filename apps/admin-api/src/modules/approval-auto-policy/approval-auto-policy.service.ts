// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 965 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, FindOptionsWhere, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import {
  MaintenanceWindowMode,
  MaintenanceWindowScheduleType,
} from "../maintenance-windows/entities/maintenance-window.entity";
import {
  findActiveOccurrenceAt,
  type MaintenanceWindowSpec,
} from "../maintenance-windows/maintenance-window-schedule.util";
import {
  ApprovalAutoPolicyRuleListDto,
  ApprovalAutoPolicyRuleViewDto,
  AtomicPermissionPresetListDto,
  CreateApprovalAutoPolicyRuleDto,
  DeleteApprovalAutoPolicyRuleResponseDto,
  ListApprovalAutoPolicyRulesQueryDto,
  SimulateApprovalAutoPolicyDto,
  SimulateApprovalAutoPolicyResponseDto,
  UpdateApprovalAutoPolicyRuleDto,
} from "./dto/approval-auto-policy.dto";
import {
  APPROVAL_AUTO_POLICY_AUDIT_ACTIONS,
  APPROVAL_AUTO_POLICY_AUDIT_RESOURCE,
  ApprovalAutoPolicyRule,
  DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS,
  type ApprovalAutoPolicyGuardrails,
  type ApprovalAutoPolicyMatchConditions,
} from "./entities/approval-auto-policy-rule.entity";
import {
  AUTO_POLICY_DEFAULT_PRIORITY,
  AUTO_POLICY_DEFAULT_REPLAY_WINDOW_DAYS,
  AUTO_POLICY_MAX_PRIORITY,
  AUTO_POLICY_MAX_REPLAY_WINDOW_DAYS,
  AUTO_POLICY_MIN_PRIORITY,
  AUTO_POLICY_MIN_REPLAY_WINDOW_DAYS,
  assertAutoApproveSafetyInvariant,
  evaluateAutoPolicy,
  getAtomicPermissionPresets,
  normalizeAction,
  normalizeAndValidateGuardrails,
  normalizeAndValidateMatchConditions,
  normalizeScope,
  simulateRuleAgainstHistory,
  type AutoPolicyEvalInput,
  type AutoPolicyEvaluationResult,
  type HistoricalApprovalRecord,
} from "./evaluator.util";

const HISTORICAL_REPLAY_SCAN_LIMIT = 1000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const MAX_TRACKED_RATE_KEYS = 2000;

interface RawHistoricalApprovalRow {
  approvalId?: unknown;
  approvalKey?: unknown;
  sessionId?: unknown;
  toolName?: unknown;
  reason?: unknown;
  preview?: unknown;
  status?: unknown;
  createdAt?: unknown;
}

interface RawSessionScopeRow {
  id?: unknown;
  contextJson?: unknown;
  scopeJson?: unknown;
}

interface RawMaintenanceWindowRow {
  id?: unknown;
  name?: unknown;
  mode?: unknown;
  scheduleType?: unknown;
  enabled?: unknown;
  timezone?: unknown;
  startsAt?: unknown;
  endsAt?: unknown;
  cronExpr?: unknown;
  durationMinutes?: unknown;
  projectId?: unknown;
  taskTags?: unknown;
  allowEmergencyOverride?: unknown;
}

function parsePositiveIntUserId(
  raw: string | number | null | undefined,
): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function requireNonEmptyText(
  raw: string | undefined,
  maxLen: number,
  fieldLabel: string,
): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must not be empty.`,
    });
  }
  if (trimmed.length > maxLen) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must not exceed ${maxLen} characters.`,
    });
  }
  return trimmed;
}

function normalizeOptionalText(
  raw: string | null | undefined,
  maxLen: number,
  fieldLabel: string,
): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must not exceed ${maxLen} characters.`,
    });
  }
  return trimmed;
}

function validatePriority(raw: number | undefined): number {
  const value = raw ?? AUTO_POLICY_DEFAULT_PRIORITY;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < AUTO_POLICY_MIN_PRIORITY ||
    value > AUTO_POLICY_MAX_PRIORITY
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `priority must be an integer between ${AUTO_POLICY_MIN_PRIORITY} and ${AUTO_POLICY_MAX_PRIORITY}.`,
    });
  }
  return value;
}

function parseOptionalExpiresAt(raw: string | null | undefined): Date | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (!Number.isFinite(parsed.getTime())) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "expiresAt must be a valid ISO8601 timestamp.",
    });
  }
  return parsed;
}

function validateWindowDays(raw: number | undefined): number {
  const value = raw ?? AUTO_POLICY_DEFAULT_REPLAY_WINDOW_DAYS;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < AUTO_POLICY_MIN_REPLAY_WINDOW_DAYS ||
    value > AUTO_POLICY_MAX_REPLAY_WINDOW_DAYS
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `windowDays must be an integer between ${AUTO_POLICY_MIN_REPLAY_WINDOW_DAYS} and ${AUTO_POLICY_MAX_REPLAY_WINDOW_DAYS}.`,
    });
  }
  return value;
}

function toIsoString(value: Date | string | null | undefined): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
    return value;
  }
  return new Date().toISOString();
}

function toNullableIsoString(
  value: Date | string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  return toIsoString(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function extractScopedUuid(
  record: Record<string, unknown> | null,
  keys: readonly string[],
): string | null {
  if (!record) return null;
  for (const key of keys) {
    const val = record[key];
    if (typeof val === "string" && isUuidShape(val.trim())) {
      return val.trim().toLowerCase();
    }
  }
  return null;
}

function toMaintenanceWindowSpec(
  row: RawMaintenanceWindowRow,
): MaintenanceWindowSpec | null {
  if (typeof row.id !== "string" || !row.id.trim()) return null;
  const startsAt =
    row.startsAt instanceof Date
      ? row.startsAt
      : typeof row.startsAt === "string" && row.startsAt
        ? new Date(row.startsAt)
        : null;
  const endsAt =
    row.endsAt instanceof Date
      ? row.endsAt
      : typeof row.endsAt === "string" && row.endsAt
        ? new Date(row.endsAt)
        : null;

  return {
    id: row.id.trim().toLowerCase(),
    name: typeof row.name === "string" ? row.name : "maintenance-window",
    mode: (row.mode as MaintenanceWindowMode) ?? MaintenanceWindowMode.ADVISORY,
    scheduleType:
      (row.scheduleType as MaintenanceWindowScheduleType) ??
      MaintenanceWindowScheduleType.ONE_TIME,
    enabled: Boolean(row.enabled),
    timezone:
      typeof row.timezone === "string" && row.timezone.trim()
        ? row.timezone.trim()
        : "UTC",
    startsAt: startsAt && Number.isFinite(startsAt.getTime()) ? startsAt : null,
    endsAt: endsAt && Number.isFinite(endsAt.getTime()) ? endsAt : null,
    cronExpr: typeof row.cronExpr === "string" ? row.cronExpr : null,
    durationMinutes:
      typeof row.durationMinutes === "number" ? row.durationMinutes : null,
    projectId: typeof row.projectId === "string" ? row.projectId : null,
    taskTags: Array.isArray(row.taskTags)
      ? row.taskTags.filter((tag): tag is string => typeof tag === "string")
      : [],
    allowEmergencyOverride: Boolean(row.allowEmergencyOverride),
  };
}

/**
 * 条件式审批自动放行策略引擎服务。
 *
 * 职责边界：
 *  - 提供 3 个规范化原子权限预设（`read-only` / `workspace-standard` / `elevated-change`）；
 *  - 管理 `approval_auto_policy_rules` 规则 CRUD，强制执行高危自动放行硬拒绝不变量并留存审计；
 *  - 提供基于 `agent_approvals` 的历史回放模拟器（表缺失或异常时 fail-open 返回空统计）；
 *  - 维护自动放行速率护栏（每小时/每会话计数）与连续失败熔断器状态机（含手动重置与审计）。
 */
@Injectable()
export class ApprovalAutoPolicyService {
  private readonly logger = new Logger(ApprovalAutoPolicyService.name);

  /** ruleId -> 近一小时内自动放行时间戳队列（毫秒）。 */
  private readonly hourlyApprovalTimestamps = new Map<string, number[]>();
  /** `${ruleId}:${sessionId}` -> 本会话自动放行计数。 */
  private readonly sessionApprovalCounts = new Map<string, number>();
  /** ruleId -> 当前连续失败计数（达到 `tripOnConsecutiveErrors` 时持久化熔断）。 */
  private readonly consecutiveErrorCounts = new Map<string, number>();

  constructor(
    @InjectRepository(ApprovalAutoPolicyRule)
    private readonly ruleRepo: Repository<ApprovalAutoPolicyRule>,
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
    @Optional()
    private readonly audit?: AuditService,
  ) {}

  // ─── Atomic Permission Presets ──────────────────────────────────────────────

  getPresets(): AtomicPermissionPresetListDto {
    return { items: getAtomicPermissionPresets() };
  }

  // ─── Rules CRUD ─────────────────────────────────────────────────────────────

  async listRules(
    query?: ListApprovalAutoPolicyRulesQueryDto,
  ): Promise<ApprovalAutoPolicyRuleListDto> {
    const where: FindOptionsWhere<ApprovalAutoPolicyRule> = {};
    if (typeof query?.enabled === "boolean") {
      where.enabled = query.enabled;
    }
    if (query?.scopeType !== undefined) {
      const normalizedScope = query.scopeType.trim().toLowerCase();
      where.scopeType = normalizedScope as ApprovalAutoPolicyRule["scopeType"];
    }
    if (query?.scopeId !== undefined) {
      const trimmedId = query.scopeId.trim();
      if (!isUuidShape(trimmedId)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "scopeId must be a valid UUID shape.",
        });
      }
      where.scopeId = trimmedId.toLowerCase();
    }
    if (query?.action !== undefined) {
      where.action = normalizeAction(query.action);
    }
    if (typeof query?.breakerTripped === "boolean") {
      where.breakerTripped = query.breakerTripped;
    }

    const rows = await this.ruleRepo.find({
      where,
      order: { priority: "ASC", createdAt: "ASC", id: "ASC" },
    });

    const items = rows.map((row) => this.toViewDto(row));
    return { items, total: items.length };
  }

  async createRule(
    dto: CreateApprovalAutoPolicyRuleDto,
    actor?: AuthUser,
  ): Promise<ApprovalAutoPolicyRuleViewDto> {
    const name = requireNonEmptyText(dto.name, 120, "name");
    const description = normalizeOptionalText(
      dto.description,
      2000,
      "description",
    );
    // 安全缺省为 false：管理员须先通过回放模拟确认影响半径，再显式启用。
    const enabled = dto.enabled ?? false;
    const priority = validatePriority(dto.priority);
    const { scopeType, scopeId } = normalizeScope(dto.scopeType, dto.scopeId);
    const action = normalizeAction(dto.action);
    const matchConditions = normalizeAndValidateMatchConditions(
      dto.matchConditions,
      action,
    );
    const guardrails = normalizeAndValidateGuardrails(dto.guardrails);
    const expiresAt = parseOptionalExpiresAt(dto.expiresAt);

    const entity = this.ruleRepo.create({
      name,
      description,
      enabled,
      priority,
      scopeType,
      scopeId,
      matchConditions,
      action,
      guardrails,
      breakerTripped: false,
      breakerTrippedReason: null,
      expiresAt,
      createdBy: parsePositiveIntUserId(actor?.id),
    });

    // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写）
    const saved = await this.ruleRepo.save(entity);

    await this.writeAuditFailOpen(
      APPROVAL_AUTO_POLICY_AUDIT_ACTIONS.CREATE,
      saved.id,
      actor,
      {
        name: saved.name,
        enabled: saved.enabled,
        priority: saved.priority,
        scopeType: saved.scopeType,
        scopeId: saved.scopeId,
        action: saved.action,
        maxRiskLevel: saved.matchConditions.maxRiskLevel,
        readOnlyOnly: saved.matchConditions.readOnlyOnly,
        toolPatternCount: saved.matchConditions.toolPatterns.length,
        guardrails: saved.guardrails,
        expiresAt: toNullableIsoString(saved.expiresAt),
      },
    );

    return this.toViewDto(saved);
  }

  async updateRule(
    id: string,
    dto: UpdateApprovalAutoPolicyRuleDto,
    actor?: AuthUser,
  ): Promise<ApprovalAutoPolicyRuleViewDto> {
    const existing = await this.ruleRepo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "APPROVAL_AUTO_POLICY_RULE_NOT_FOUND",
      });
    }

    const changedFields: string[] = [];

    if (dto.name !== undefined) {
      existing.name = requireNonEmptyText(dto.name, 120, "name");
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
    if (dto.enabled !== undefined) {
      existing.enabled = Boolean(dto.enabled);
      changedFields.push("enabled");
    }
    if (dto.priority !== undefined) {
      existing.priority = validatePriority(dto.priority);
      changedFields.push("priority");
    }

    if (dto.scopeType !== undefined || dto.scopeId !== undefined) {
      const nextScopeType = dto.scopeType ?? existing.scopeType;
      const nextScopeId =
        dto.scopeId !== undefined
          ? dto.scopeId
          : nextScopeType === "global"
            ? null
            : existing.scopeId;
      const normalizedScope = normalizeScope(nextScopeType, nextScopeId);
      existing.scopeType = normalizedScope.scopeType;
      existing.scopeId = normalizedScope.scopeId;
      if (dto.scopeType !== undefined) changedFields.push("scopeType");
      if (dto.scopeId !== undefined) changedFields.push("scopeId");
    }

    const nextAction =
      dto.action !== undefined ? normalizeAction(dto.action) : existing.action;
    if (dto.action !== undefined) {
      changedFields.push("action");
    }

    if (dto.matchConditions !== undefined) {
      existing.matchConditions = normalizeAndValidateMatchConditions(
        dto.matchConditions,
        nextAction,
      );
      changedFields.push("matchConditions");
    } else {
      // 即使仅切换 action（例如 require_cosign -> auto_approve），也必须校验合并后的硬安全不变量！
      assertAutoApproveSafetyInvariant(
        nextAction,
        existing.matchConditions?.maxRiskLevel ?? "low",
      );
    }
    existing.action = nextAction;

    if (dto.guardrails !== undefined) {
      existing.guardrails = normalizeAndValidateGuardrails({
        ...(existing.guardrails ?? DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS),
        ...dto.guardrails,
      });
      changedFields.push("guardrails");
    }

    if (dto.expiresAt !== undefined) {
      existing.expiresAt = parseOptionalExpiresAt(dto.expiresAt);
      changedFields.push("expiresAt");
    }

    const saved = await this.ruleRepo.save(existing);

    await this.writeAuditFailOpen(
      APPROVAL_AUTO_POLICY_AUDIT_ACTIONS.UPDATE,
      saved.id,
      actor,
      {
        changedFields,
        name: saved.name,
        enabled: saved.enabled,
        priority: saved.priority,
        scopeType: saved.scopeType,
        scopeId: saved.scopeId,
        action: saved.action,
        maxRiskLevel: saved.matchConditions.maxRiskLevel,
        readOnlyOnly: saved.matchConditions.readOnlyOnly,
      },
    );

    return this.toViewDto(saved);
  }

  async deleteRule(
    id: string,
    actor?: AuthUser,
  ): Promise<DeleteApprovalAutoPolicyRuleResponseDto> {
    const existing = await this.ruleRepo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "APPROVAL_AUTO_POLICY_RULE_NOT_FOUND",
      });
    }

    await this.ruleRepo.delete(existing.id);
    this.clearRuntimeStateForRule(existing.id);

    await this.writeAuditFailOpen(
      APPROVAL_AUTO_POLICY_AUDIT_ACTIONS.DELETE,
      existing.id,
      actor,
      {
        name: existing.name,
        scopeType: existing.scopeType,
        scopeId: existing.scopeId,
        action: existing.action,
      },
    );

    return { deleted: true, id: existing.id };
  }

  // ─── Circuit Breaker Lifecycle ──────────────────────────────────────────────

  async resetBreaker(
    id: string,
    actor?: AuthUser,
  ): Promise<ApprovalAutoPolicyRuleViewDto> {
    const existing = await this.ruleRepo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "APPROVAL_AUTO_POLICY_RULE_NOT_FOUND",
      });
    }

    const previousBreakerTripped = Boolean(existing.breakerTripped);
    const previousReason = existing.breakerTrippedReason ?? null;

    this.consecutiveErrorCounts.delete(existing.id);

    await this.ruleRepo.update(
      { id: existing.id },
      {
        breakerTripped: false,
        breakerTrippedReason: null,
      },
    );

    const refreshed =
      (await this.ruleRepo.findOne({ where: { id: existing.id } })) ??
      ({
        ...existing,
        breakerTripped: false,
        breakerTrippedReason: null,
      } as ApprovalAutoPolicyRule);

    await this.writeAuditFailOpen(
      APPROVAL_AUTO_POLICY_AUDIT_ACTIONS.RESET_BREAKER,
      refreshed.id,
      actor,
      {
        name: refreshed.name,
        previousBreakerTripped,
        previousReason,
      },
    );

    return this.toViewDto(refreshed);
  }

  /**
   * 记录自动放行后的实际执行结果，用于驱动连续失败熔断器。
   * 达到 `guardrails.tripOnConsecutiveErrors` 时持久化置 `breakerTripped=true` 并写审计。
   */
  async recordExecutionOutcome(
    ruleId: string,
    outcome: {
      success: boolean;
      errorReason?: string | null;
      actor?: AuthUser;
    },
  ): Promise<{
    tripped: boolean;
    consecutiveErrors: number;
    reason: string | null;
  }> {
    const existing = await this.ruleRepo.findOne({ where: { id: ruleId } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "APPROVAL_AUTO_POLICY_RULE_NOT_FOUND",
      });
    }

    if (outcome.success) {
      this.consecutiveErrorCounts.delete(ruleId);
      return {
        tripped: Boolean(existing.breakerTripped),
        consecutiveErrors: 0,
        reason: existing.breakerTrippedReason ?? null,
      };
    }

    const threshold =
      existing.guardrails?.tripOnConsecutiveErrors ??
      DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.tripOnConsecutiveErrors;
    const nextStreak = (this.consecutiveErrorCounts.get(ruleId) ?? 0) + 1;
    this.consecutiveErrorCounts.set(ruleId, nextStreak);

    if (nextStreak >= threshold) {
      const detail = (outcome.errorReason ?? "consecutive tool execution error")
        .trim()
        .slice(0, 200);
      const tripReason =
        `Tripped after ${nextStreak} consecutive errors (threshold=${threshold}): ${detail}`.slice(
          0,
          300,
        );
      await this.ruleRepo.update(
        { id: existing.id },
        {
          breakerTripped: true,
          breakerTrippedReason: tripReason,
        },
      );

      await this.writeAuditFailOpen(
        APPROVAL_AUTO_POLICY_AUDIT_ACTIONS.BREAKER_TRIPPED,
        existing.id,
        outcome.actor,
        {
          name: existing.name,
          consecutiveErrors: nextStreak,
          threshold,
          reason: tripReason,
        },
      );

      return {
        tripped: true,
        consecutiveErrors: nextStreak,
        reason: tripReason,
      };
    }

    return {
      tripped: Boolean(existing.breakerTripped),
      consecutiveErrors: nextStreak,
      reason: existing.breakerTrippedReason ?? null,
    };
  }

  // ─── Runtime Evaluation ─────────────────────────────────────────────────────

  async evaluate(
    input: AutoPolicyEvalInput,
  ): Promise<AutoPolicyEvaluationResult> {
    const now = input.now ?? new Date();
    const rules = await this.ruleRepo.find({
      where: { enabled: true },
      order: { priority: "ASC", createdAt: "ASC", id: "ASC" },
    });

    let activeWindowIds = input.activeMaintenanceWindowIds;
    if (activeWindowIds === undefined) {
      const neededIds = new Set<string>();
      for (const rule of rules) {
        const winId = rule.matchConditions?.requireActiveMaintenanceWindowId;
        if (winId) neededIds.add(winId.toLowerCase());
      }
      if (neededIds.size > 0) {
        activeWindowIds = await this.resolveActiveMaintenanceWindowIdsFailOpen(
          [...neededIds],
          now,
        );
      }
    }

    const nowMs = now.getTime();
    const hourlyCountByRuleId = new Map<string, number>();
    const sessionCountByRuleId = new Map<string, number>();
    const sessionId = (input.sessionId ?? "").trim();

    for (const rule of rules) {
      hourlyCountByRuleId.set(rule.id, this.getHourlyCount(rule.id, nowMs));
      if (sessionId) {
        sessionCountByRuleId.set(
          rule.id,
          this.sessionApprovalCounts.get(`${rule.id}:${sessionId}`) ?? 0,
        );
      }
    }

    const result = evaluateAutoPolicy(
      rules,
      {
        ...input,
        activeMaintenanceWindowIds: activeWindowIds,
        now,
      },
      {
        rateState: {
          hourlyCountByRuleId,
          sessionCountByRuleId,
        },
      },
    );

    if (result.decision === "auto_approve" && result.matchedRuleId) {
      this.recordAutoApproveUsage(result.matchedRuleId, sessionId, nowMs);
    }

    return result;
  }

  // ─── Historical Replay Simulator ────────────────────────────────────────────

  async simulateRule(
    id: string,
    dto?: SimulateApprovalAutoPolicyDto,
    now: Date = new Date(),
  ): Promise<SimulateApprovalAutoPolicyResponseDto> {
    const rule = await this.ruleRepo.findOne({ where: { id } });
    if (!rule) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "APPROVAL_AUTO_POLICY_RULE_NOT_FOUND",
      });
    }

    const windowDays = validateWindowDays(dto?.windowDays);
    const since = new Date(now.getTime() - windowDays * MS_PER_DAY);

    const rawRecords = await this.loadHistoricalApprovalsFailOpen(since, now);
    if (rawRecords.length === 0) {
      return {
        ruleId: rule.id,
        windowDays,
        totalHistorical: 0,
        matchedCount: 0,
        wouldAutoApproveCount: 0,
        highRiskBlockedCount: 0,
        sampleMatches: [],
      };
    }

    // 若规则限定 project/employee 作用域，fail-open 关联 agent_sessions 补全作用域上下文。
    const sessionScopeMap =
      rule.scopeType !== "global"
        ? await this.loadSessionScopeMapFailOpen(
            rawRecords
              .map((rec) => rec.sessionId)
              .filter((sid): sid is string => Boolean(sid)),
          )
        : new Map<
            string,
            { projectId: string | null; employeeId: string | null }
          >();

    // 若规则绑定维护窗口，fail-open 拉取该窗口定义并针对每条历史单发生时刻校验窗口是否活跃。
    const requiredWindowId =
      rule.matchConditions?.requireActiveMaintenanceWindowId?.toLowerCase() ??
      null;
    const windowSpec = requiredWindowId
      ? await this.loadMaintenanceWindowSpecFailOpen(requiredWindowId)
      : null;

    const enriched: HistoricalApprovalRecord[] = rawRecords.map((rec) => {
      const scopeInfo = rec.sessionId
        ? sessionScopeMap.get(rec.sessionId)
        : undefined;
      let activeMaintenanceWindowIds: string[] | undefined;
      if (requiredWindowId) {
        const at =
          rec.createdAt instanceof Date
            ? rec.createdAt
            : new Date(rec.createdAt);
        const isActive =
          windowSpec !== null &&
          windowSpec.enabled &&
          Number.isFinite(at.getTime()) &&
          findActiveOccurrenceAt(windowSpec, at) !== null;
        activeMaintenanceWindowIds = isActive ? [requiredWindowId] : [];
      }

      return {
        ...rec,
        projectId: scopeInfo?.projectId ?? rec.projectId ?? null,
        employeeId: scopeInfo?.employeeId ?? rec.employeeId ?? null,
        activeMaintenanceWindowIds,
      };
    });

    return simulateRuleAgainstHistory(rule, enriched, windowDays, now);
  }

  // ─── Fail-Open Historical & Maintenance Window Queries ──────────────────────

  private async loadHistoricalApprovalsFailOpen(
    since: Date,
    until: Date,
  ): Promise<HistoricalApprovalRecord[]> {
    if (!this.dataSource) return [];
    try {
      const rawRows = (await this.dataSource.query(
        `
          SELECT a."id" AS "approvalId",
                 a."approvalKey" AS "approvalKey",
                 a."sessionId" AS "sessionId",
                 a."toolName" AS "toolName",
                 a."reason" AS "reason",
                 a."preview" AS "preview",
                 a."status" AS "status",
                 a."createdAt" AS "createdAt"
          FROM "agent_approvals" a
          WHERE a."createdAt" >= $1
            AND a."createdAt" <= $2
          ORDER BY a."createdAt" DESC
          LIMIT $3
        `,
        [since, until, HISTORICAL_REPLAY_SCAN_LIMIT],
      )) as RawHistoricalApprovalRow[];

      if (!Array.isArray(rawRows)) return [];

      const records: HistoricalApprovalRecord[] = [];
      for (const raw of rawRows) {
        const approvalId =
          typeof raw.approvalId === "string" && raw.approvalId.trim().length > 0
            ? raw.approvalId.trim()
            : "";
        const approvalKey =
          typeof raw.approvalKey === "string" &&
          raw.approvalKey.trim().length > 0
            ? raw.approvalKey.trim()
            : approvalId;
        if (!approvalId && !approvalKey) continue;

        const toolName =
          typeof raw.toolName === "string" && raw.toolName.trim().length > 0
            ? raw.toolName.trim()
            : "unknown_tool";
        const createdAt =
          raw.createdAt instanceof Date || typeof raw.createdAt === "string"
            ? raw.createdAt
            : until;

        records.push({
          approvalId: approvalId || approvalKey,
          approvalKey,
          sessionId:
            typeof raw.sessionId === "string" && raw.sessionId.trim().length > 0
              ? raw.sessionId.trim()
              : null,
          toolName,
          reason: typeof raw.reason === "string" ? raw.reason : null,
          preview: typeof raw.preview === "string" ? raw.preview : null,
          status:
            typeof raw.status === "string" && raw.status.trim().length > 0
              ? raw.status.trim()
              : "unknown",
          createdAt,
        });
      }
      return records;
    } catch (err: unknown) {
      this.logger.warn(
        `historical replay query on agent_approvals degraded fail-open: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private async loadSessionScopeMapFailOpen(
    sessionIds: readonly string[],
  ): Promise<
    Map<string, { projectId: string | null; employeeId: string | null }>
  > {
    const out = new Map<
      string,
      { projectId: string | null; employeeId: string | null }
    >();
    if (!this.dataSource || sessionIds.length === 0) return out;
    const uniqueIds = [...new Set(sessionIds)].slice(0, 500);
    try {
      const rows = (await this.dataSource.query(
        `
          SELECT s."id" AS "id",
                 s."contextJson" AS "contextJson",
                 s."scopeJson" AS "scopeJson"
          FROM "agent_sessions" s
          WHERE s."id" = ANY($1::uuid[])
        `,
        [uniqueIds],
      )) as RawSessionScopeRow[];
      if (!Array.isArray(rows)) return out;

      for (const row of rows) {
        if (typeof row.id !== "string" || !row.id.trim()) continue;
        const scopeRec = asRecord(row.scopeJson);
        const ctxRec = asRecord(row.contextJson);
        const projectId =
          extractScopedUuid(scopeRec, ["projectId", "project_id"]) ??
          extractScopedUuid(ctxRec, ["projectId", "project_id"]);
        const employeeId =
          extractScopedUuid(scopeRec, ["employeeId", "employee_id"]) ??
          extractScopedUuid(ctxRec, ["employeeId", "employee_id"]);
        out.set(row.id.trim(), { projectId, employeeId });
      }
    } catch (err: unknown) {
      this.logger.warn(
        `session scope enrichment on agent_sessions degraded fail-open: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return out;
  }

  private async loadMaintenanceWindowSpecFailOpen(
    windowId: string,
  ): Promise<MaintenanceWindowSpec | null> {
    if (!this.dataSource) return null;
    try {
      const rows = (await this.dataSource.query(
        `
          SELECT mw."id" AS "id",
                 mw."name" AS "name",
                 mw."mode" AS "mode",
                 mw."schedule_type" AS "scheduleType",
                 mw."enabled" AS "enabled",
                 mw."timezone" AS "timezone",
                 mw."starts_at" AS "startsAt",
                 mw."ends_at" AS "endsAt",
                 mw."cron_expr" AS "cronExpr",
                 mw."duration_minutes" AS "durationMinutes",
                 mw."project_id" AS "projectId",
                 mw."task_tags" AS "taskTags",
                 mw."allow_emergency_override" AS "allowEmergencyOverride"
          FROM "maintenance_windows" mw
          WHERE mw."id" = $1
          LIMIT 1
        `,
        [windowId],
      )) as RawMaintenanceWindowRow[];
      if (!Array.isArray(rows) || rows.length === 0) return null;
      return toMaintenanceWindowSpec(rows[0]);
    } catch (err: unknown) {
      this.logger.warn(
        `maintenance window lookup degraded fail-open (${windowId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  private async resolveActiveMaintenanceWindowIdsFailOpen(
    windowIds: readonly string[],
    at: Date,
  ): Promise<Set<string>> {
    const active = new Set<string>();
    if (!this.dataSource || windowIds.length === 0) return active;
    try {
      const rows = (await this.dataSource.query(
        `
          SELECT mw."id" AS "id",
                 mw."name" AS "name",
                 mw."mode" AS "mode",
                 mw."schedule_type" AS "scheduleType",
                 mw."enabled" AS "enabled",
                 mw."timezone" AS "timezone",
                 mw."starts_at" AS "startsAt",
                 mw."ends_at" AS "endsAt",
                 mw."cron_expr" AS "cronExpr",
                 mw."duration_minutes" AS "durationMinutes",
                 mw."project_id" AS "projectId",
                 mw."task_tags" AS "taskTags",
                 mw."allow_emergency_override" AS "allowEmergencyOverride"
          FROM "maintenance_windows" mw
          WHERE mw."id" = ANY($1::uuid[])
            AND mw."enabled" = true
        `,
        [windowIds],
      )) as RawMaintenanceWindowRow[];
      if (!Array.isArray(rows)) return active;
      for (const row of rows) {
        const spec = toMaintenanceWindowSpec(row);
        if (spec && spec.enabled && findActiveOccurrenceAt(spec, at) !== null) {
          active.add(spec.id);
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `active maintenance windows check degraded fail-open: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return active;
  }

  // ─── Guardrail Rate Tracking Helpers ────────────────────────────────────────

  private getHourlyCount(ruleId: string, nowMs: number): number {
    const timestamps = this.hourlyApprovalTimestamps.get(ruleId);
    if (!timestamps || timestamps.length === 0) return 0;
    const cutoff = nowMs - MS_PER_HOUR;
    const kept = timestamps.filter((ts) => ts > cutoff);
    if (kept.length === 0) {
      this.hourlyApprovalTimestamps.delete(ruleId);
    } else if (kept.length !== timestamps.length) {
      this.hourlyApprovalTimestamps.set(ruleId, kept);
    }
    return kept.length;
  }

  private recordAutoApproveUsage(
    ruleId: string,
    sessionId: string,
    nowMs: number,
  ): void {
    const cutoff = nowMs - MS_PER_HOUR;
    const existing = (this.hourlyApprovalTimestamps.get(ruleId) ?? []).filter(
      (ts) => ts > cutoff,
    );
    existing.push(nowMs);
    this.hourlyApprovalTimestamps.set(ruleId, existing);

    if (sessionId) {
      const key = `${ruleId}:${sessionId}`;
      if (
        !this.sessionApprovalCounts.has(key) &&
        this.sessionApprovalCounts.size >= MAX_TRACKED_RATE_KEYS
      ) {
        const oldestKey = this.sessionApprovalCounts.keys().next().value;
        if (oldestKey) this.sessionApprovalCounts.delete(oldestKey);
      }
      this.sessionApprovalCounts.set(
        key,
        (this.sessionApprovalCounts.get(key) ?? 0) + 1,
      );
    }
  }

  private clearRuntimeStateForRule(ruleId: string): void {
    this.hourlyApprovalTimestamps.delete(ruleId);
    this.consecutiveErrorCounts.delete(ruleId);
    const prefix = `${ruleId}:`;
    for (const key of this.sessionApprovalCounts.keys()) {
      if (key.startsWith(prefix)) {
        this.sessionApprovalCounts.delete(key);
      }
    }
  }

  // ─── Audit & View Mapping ───────────────────────────────────────────────────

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
        username: actor?.username ?? "system",
        action,
        resource: APPROVAL_AUTO_POLICY_AUDIT_RESOURCE,
        resourceId,
        detail,
        result: "success",
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit log write failed on ${action} (${resourceId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private toViewDto(
    row: ApprovalAutoPolicyRule,
  ): ApprovalAutoPolicyRuleViewDto {
    const rawConditions =
      row.matchConditions ?? ({} as ApprovalAutoPolicyMatchConditions);
    const matchConditions: ApprovalAutoPolicyMatchConditions = {
      toolPatterns: Array.isArray(rawConditions.toolPatterns)
        ? [...rawConditions.toolPatterns]
        : [],
      maxRiskLevel: rawConditions.maxRiskLevel ?? "low",
      readOnlyOnly:
        typeof rawConditions.readOnlyOnly === "boolean"
          ? rawConditions.readOnlyOnly
          : true,
      ...(rawConditions.requireActiveMaintenanceWindowId
        ? {
            requireActiveMaintenanceWindowId:
              rawConditions.requireActiveMaintenanceWindowId,
          }
        : {}),
    };

    const rawGuardrails =
      row.guardrails ?? DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS;
    const guardrails: ApprovalAutoPolicyGuardrails = {
      maxPerHour:
        rawGuardrails.maxPerHour ??
        DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.maxPerHour,
      maxPerSession:
        rawGuardrails.maxPerSession ??
        DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.maxPerSession,
      tripOnConsecutiveErrors:
        rawGuardrails.tripOnConsecutiveErrors ??
        DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.tripOnConsecutiveErrors,
    };

    return {
      id: row.id,
      name: row.name,
      description: row.description ?? null,
      enabled: Boolean(row.enabled),
      priority: row.priority,
      scopeType: row.scopeType,
      scopeId: row.scopeId ?? null,
      matchConditions,
      action: row.action,
      guardrails,
      breakerTripped: Boolean(row.breakerTripped),
      breakerTrippedReason: row.breakerTrippedReason ?? null,
      expiresAt: toNullableIsoString(row.expiresAt),
      createdBy: row.createdBy ?? null,
      createdAt: toIsoString(row.createdAt),
      updatedAt: toIsoString(row.updatedAt),
    };
  }
}
