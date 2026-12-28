import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  resolveViewerUserId,
  viewerOwnerTokens,
} from "../agent/runtime/agent-session-ownership";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  buildSimulationTimeline,
  evaluatePendingApprovalSla,
  normalizeRiskLevels,
  selectMatchingRule,
  sortPendingSlaItems,
  validateAndNormalizeQuietHours,
  validateAndNormalizeTiers,
} from "./approval-escalation.engine";
import {
  APPROVAL_ESCALATION_AUDIT_ACTIONS,
  APPROVAL_ESCALATION_AUDIT_RESOURCE,
  APPROVAL_ESCALATION_RISK_LEVELS,
  ESCALATION_RULE_DEFAULT_PRIORITY,
  ESCALATION_RULE_MAX_PRIORITY,
  ESCALATION_RULE_MIN_PRIORITY,
  type ApprovalEscalationRiskLevel,
  type PendingApprovalRow,
} from "./approval-escalation.types";
import {
  ApprovalEscalationRuleDto,
  ApprovalEscalationRuleListDto,
  CreateApprovalEscalationRuleDto,
  DeleteApprovalEscalationRuleResponseDto,
  ListApprovalEscalationRulesQueryDto,
  PendingApprovalSlaListDto,
  PendingSlaQueryDto,
  SimulateApprovalEscalationDto,
  SimulateApprovalEscalationResponseDto,
  UpdateApprovalEscalationRuleDto,
} from "./dto/approval-escalation.dto";
import { ApprovalEscalationRule } from "./entities/approval-escalation-rule.entity";

/** 单次待审批 SLA 扫描上限，防止积压场景拉爆内存与响应体积。 */
const PENDING_SLA_SCAN_LIMIT = 200;

interface RawPendingAgentApprovalRow {
  approvalId?: unknown;
  approvalKey?: unknown;
  toolName?: unknown;
  reason?: unknown;
  preview?: unknown;
  createdAt?: unknown;
  expiresAt?: unknown;
  projectId?: unknown;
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

function normalizeOptionalUuid(
  raw: string | null | undefined,
  fieldLabel: string,
): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!isUuidShape(trimmed)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must be a valid UUID shape.`,
    });
  }
  return trimmed.toLowerCase();
}

function validatePriority(raw: number | undefined): number {
  const value = raw ?? ESCALATION_RULE_DEFAULT_PRIORITY;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < ESCALATION_RULE_MIN_PRIORITY ||
    value > ESCALATION_RULE_MAX_PRIORITY
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `priority must be an integer between ${ESCALATION_RULE_MIN_PRIORITY} and ${ESCALATION_RULE_MAX_PRIORITY}.`,
    });
  }
  return value;
}

function toIsoString(value: Date | string | null | undefined): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === "string" && value.length > 0) {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
    return value;
  }
  return new Date().toISOString();
}

/**
 * 审批 SLA 分级升级与自动催办引擎服务。
 *
 * 职责边界：
 *  - 管理 `approval_escalation_rules` 规则 CRUD，并写审计日志
 *    （`approval_escalation.create|update|delete`）；
 *  - 提供无副作用的干跑模拟器（`simulate`），验证优先级匹配与静默时段延后；
 *  - 安全读取 `agent_approvals` 待审批记录计算实时 SLA 态势（`ok|warning|breached`），
 *    在表缺失或数据库读异常时 fail-open 返回空数组而不阻断调用方。
 */
@Injectable()
export class ApprovalEscalationEngineService {
  private readonly logger = new Logger(ApprovalEscalationEngineService.name);

  constructor(
    @InjectRepository(ApprovalEscalationRule)
    private readonly ruleRepo: Repository<ApprovalEscalationRule>,
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
    @Optional()
    private readonly audit?: AuditService,
  ) {}

  async listRules(
    query?: ListApprovalEscalationRulesQueryDto,
  ): Promise<ApprovalEscalationRuleListDto> {
    const where: Partial<
      Pick<ApprovalEscalationRule, "enabled" | "projectId">
    > = {};
    if (typeof query?.enabled === "boolean") {
      where.enabled = query.enabled;
    }
    if (query?.projectId) {
      where.projectId = normalizeOptionalUuid(query.projectId, "projectId");
    }

    const rows = await this.ruleRepo.find({
      where,
      order: { priority: "ASC", createdAt: "ASC", id: "ASC" },
    });

    const items = rows.map((row) => this.toRuleDto(row));
    return { items, total: items.length };
  }

  async createRule(
    dto: CreateApprovalEscalationRuleDto,
    actor: AuthUser,
  ): Promise<ApprovalEscalationRuleDto> {
    const name = requireNonEmptyText(dto.name, 120, "name");
    const description = normalizeOptionalText(
      dto.description,
      2000,
      "description",
    );
    const enabled = dto.enabled ?? true;
    const priority = validatePriority(dto.priority);
    const projectId = normalizeOptionalUuid(dto.projectId, "projectId");
    const riskLevels = normalizeRiskLevels(dto.riskLevels);
    const toolPattern = normalizeOptionalText(
      dto.toolPattern,
      160,
      "toolPattern",
    );
    const tiers = validateAndNormalizeTiers(dto.tiers);
    const quietHours = validateAndNormalizeQuietHours(dto.quietHours);

    const entity = this.ruleRepo.create({
      name,
      description,
      enabled,
      priority,
      projectId,
      riskLevels,
      toolPattern,
      tiers,
      quietHours,
      createdBy: parsePositiveIntUserId(actor?.id),
    });

    const saved = await this.ruleRepo.save(entity);

    await this.writeAuditFailOpen(
      APPROVAL_ESCALATION_AUDIT_ACTIONS.CREATE,
      saved.id,
      actor,
      {
        name: saved.name,
        enabled: saved.enabled,
        priority: saved.priority,
        projectId: saved.projectId,
        riskLevels: saved.riskLevels,
        toolPattern: saved.toolPattern,
        tierCount: saved.tiers.length,
        quietHoursEnabled: Boolean(saved.quietHours?.enabled),
      },
    );

    return this.toRuleDto(saved);
  }

  async updateRule(
    id: string,
    dto: UpdateApprovalEscalationRuleDto,
    actor: AuthUser,
  ): Promise<ApprovalEscalationRuleDto> {
    const existing = await this.ruleRepo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Approval escalation rule "${id}" not found.`,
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
    if (dto.projectId !== undefined) {
      existing.projectId = normalizeOptionalUuid(dto.projectId, "projectId");
      changedFields.push("projectId");
    }
    if (dto.riskLevels !== undefined) {
      existing.riskLevels = normalizeRiskLevels(dto.riskLevels);
      changedFields.push("riskLevels");
    }
    if (dto.toolPattern !== undefined) {
      existing.toolPattern = normalizeOptionalText(
        dto.toolPattern,
        160,
        "toolPattern",
      );
      changedFields.push("toolPattern");
    }
    if (dto.tiers !== undefined) {
      existing.tiers = validateAndNormalizeTiers(dto.tiers);
      changedFields.push("tiers");
    }
    if (dto.quietHours !== undefined) {
      existing.quietHours = validateAndNormalizeQuietHours(dto.quietHours);
      changedFields.push("quietHours");
    }

    const saved = await this.ruleRepo.save(existing);

    await this.writeAuditFailOpen(
      APPROVAL_ESCALATION_AUDIT_ACTIONS.UPDATE,
      saved.id,
      actor,
      {
        changedFields,
        name: saved.name,
        enabled: saved.enabled,
        priority: saved.priority,
        projectId: saved.projectId,
        tierCount: saved.tiers.length,
      },
    );

    return this.toRuleDto(saved);
  }

  async deleteRule(
    id: string,
    actor: AuthUser,
  ): Promise<DeleteApprovalEscalationRuleResponseDto> {
    const existing = await this.ruleRepo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Approval escalation rule "${id}" not found.`,
      });
    }

    await this.ruleRepo.delete(existing.id);

    await this.writeAuditFailOpen(
      APPROVAL_ESCALATION_AUDIT_ACTIONS.DELETE,
      existing.id,
      actor,
      {
        name: existing.name,
        priority: existing.priority,
        projectId: existing.projectId,
      },
    );

    return { deleted: true, id: existing.id };
  }

  async simulate(
    dto: SimulateApprovalEscalationDto,
    now: Date = new Date(),
  ): Promise<SimulateApprovalEscalationResponseDto> {
    const normalizedRisk = String(dto.riskLevel ?? "")
      .trim()
      .toLowerCase();
    if (
      !(APPROVAL_ESCALATION_RISK_LEVELS as readonly string[]).includes(
        normalizedRisk,
      )
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Invalid riskLevel "${dto.riskLevel}". Allowed values: ${APPROVAL_ESCALATION_RISK_LEVELS.join(", ")}.`,
      });
    }

    let simulatedDate = now;
    if (dto.simulatedAt !== undefined) {
      const parsed = new Date(dto.simulatedAt);
      if (!Number.isFinite(parsed.getTime())) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "simulatedAt must be a valid ISO8601 timestamp.",
        });
      }
      simulatedDate = parsed;
    }

    const projectId = normalizeOptionalUuid(dto.projectId, "projectId");
    const toolName = normalizeOptionalText(dto.toolName, 160, "toolName");

    const enabledRules = await this.ruleRepo.find({
      where: { enabled: true },
      order: { priority: "ASC", createdAt: "ASC", id: "ASC" },
    });

    const matchedRule = selectMatchingRule(enabledRules, {
      riskLevel: normalizedRisk,
      toolName,
      projectId,
    });

    if (!matchedRule) {
      return {
        matchedRuleId: null,
        matchedRuleName: null,
        timeline: [],
      };
    }

    return {
      matchedRuleId: matchedRule.id,
      matchedRuleName: matchedRule.name,
      timeline: buildSimulationTimeline(
        matchedRule,
        normalizedRisk,
        simulatedDate,
      ),
    };
  }

  async getPendingSla(
    query?: PendingSlaQueryDto,
    viewer?: AuthUser | null,
    now: Date = new Date(),
  ): Promise<PendingApprovalSlaListDto> {
    if (!viewer) {
      return { items: [] };
    }
    const projectId = normalizeOptionalUuid(query?.projectId, "projectId");
    const pendingRows = await this.loadPendingAgentApprovalsFailOpen(
      projectId,
      viewer,
      now,
    );
    if (pendingRows.length === 0) {
      return { items: [] };
    }

    let enabledRules: ApprovalEscalationRule[] = [];
    try {
      enabledRules = await this.ruleRepo.find({
        where: { enabled: true },
        order: { priority: "ASC", createdAt: "ASC", id: "ASC" },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `approval escalation rule lookup failed during pending-sla evaluation: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      enabledRules = [];
    }

    const evaluated = pendingRows.map((row) =>
      evaluatePendingApprovalSla(row, enabledRules, now),
    );
    return { items: sortPendingSlaItems(evaluated) };
  }

  private async loadPendingAgentApprovalsFailOpen(
    projectId: string | null,
    viewer: AuthUser,
    now: Date,
  ): Promise<PendingApprovalRow[]> {
    if (!this.dataSource) return [];

    const isAdmin = viewer.role === UserRole.ADMIN;
    const params: unknown[] = ["pending"];
    const whereClauses: string[] = [
      `a."status" = $1`,
      `(a."expiresAt" IS NULL OR a."expiresAt" > now())`,
    ];

    if (projectId) {
      params.push(projectId);
      whereClauses.push(`s."scopeJson"->>'projectId' = $${params.length}`);
    }

    if (!isAdmin) {
      const ownerTokens = viewerOwnerTokens(viewer);
      const viewerUserId = resolveViewerUserId(viewer);
      const ownershipPredicates: string[] = [];
      if (ownerTokens.length > 0) {
        params.push(ownerTokens);
        ownershipPredicates.push(
          `s."createdBy" = ANY($${params.length}::text[])`,
        );
      }
      if (viewerUserId !== null) {
        params.push(viewerUserId);
        ownershipPredicates.push(`s."assignedToUserId" = $${params.length}`);
      }
      if (ownershipPredicates.length === 0) {
        return [];
      }
      whereClauses.push(`(${ownershipPredicates.join(" OR ")})`);
    }

    params.push(PENDING_SLA_SCAN_LIMIT);
    const limitParam = `$${params.length}`;

    try {
      const rawRows = (await this.dataSource.query(
        `
          SELECT a."id" AS "approvalId",
                 a."approvalKey" AS "approvalKey",
                 a."toolName" AS "toolName",
                 a."reason" AS "reason",
                 a."preview" AS "preview",
                 a."createdAt" AS "createdAt",
                 a."expiresAt" AS "expiresAt",
                 s."scopeJson"->>'projectId' AS "projectId"
          FROM "agent_approvals" a
          INNER JOIN "agent_sessions" s ON s."id" = a."sessionId"
          WHERE ${whereClauses.join("\n            AND ")}
          ORDER BY a."createdAt" ASC
          LIMIT ${limitParam}
        `,
        params,
      )) as RawPendingAgentApprovalRow[];

      if (!Array.isArray(rawRows)) return [];

      const nowMs = now.getTime();
      const rows: PendingApprovalRow[] = [];
      for (const raw of rawRows) {
        if (raw.expiresAt !== undefined && raw.expiresAt !== null) {
          const expiresDate =
            raw.expiresAt instanceof Date
              ? raw.expiresAt
              : new Date(String(raw.expiresAt));
          if (
            !Number.isNaN(expiresDate.getTime()) &&
            expiresDate.getTime() <= nowMs
          ) {
            continue;
          }
        }

        const approvalId =
          typeof raw.approvalId === "string" && raw.approvalId.trim().length > 0
            ? raw.approvalId.trim()
            : typeof raw.approvalKey === "string" &&
                raw.approvalKey.trim().length > 0
              ? raw.approvalKey.trim()
              : "";
        if (!approvalId) continue;

        const toolName =
          typeof raw.toolName === "string" && raw.toolName.trim().length > 0
            ? raw.toolName.trim()
            : "unknown_tool";
        const createdAt =
          raw.createdAt instanceof Date || typeof raw.createdAt === "string"
            ? raw.createdAt
            : new Date();
        const rowProjectId =
          typeof raw.projectId === "string" && raw.projectId.trim().length > 0
            ? raw.projectId.trim()
            : null;

        rows.push({
          approvalId,
          toolName,
          reason: typeof raw.reason === "string" ? raw.reason : null,
          preview: typeof raw.preview === "string" ? raw.preview : null,
          createdAt,
          projectId: rowProjectId,
        });
      }
      return rows;
    } catch (err: unknown) {
      this.logger.warn(
        `pending-sla query on agent_approvals degraded fail-open: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private async writeAuditFailOpen(
    action: string,
    resourceId: string,
    actor: AuthUser,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor.id,
        username: actor.username,
        action,
        resource: APPROVAL_ESCALATION_AUDIT_RESOURCE,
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

  private toRuleDto(row: ApprovalEscalationRule): ApprovalEscalationRuleDto {
    const riskLevels: ApprovalEscalationRiskLevel[] = Array.isArray(
      row.riskLevels,
    )
      ? [...row.riskLevels]
      : [];
    const tiers = Array.isArray(row.tiers)
      ? row.tiers.map((tier) => ({ ...tier }))
      : [];

    return {
      id: row.id,
      name: row.name,
      description: row.description ?? null,
      enabled: Boolean(row.enabled),
      priority: row.priority,
      projectId: row.projectId ?? null,
      riskLevels,
      toolPattern: row.toolPattern ?? null,
      tiers,
      quietHours: row.quietHours ? { ...row.quietHours } : null,
      createdBy: row.createdBy ?? null,
      createdAt: toIsoString(row.createdAt),
      updatedAt: toIsoString(row.updatedAt),
    };
  }
}
