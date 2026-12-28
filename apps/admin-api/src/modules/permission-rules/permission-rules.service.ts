import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import {
  CreatePermissionRuleDto,
  DeletePermissionRuleResponseDto,
  ListPermissionRulesQueryDto,
  ListPermissionRulesResponseDto,
  PermissionRuleDto,
  ReorderPermissionRulesDto,
  ReorderPermissionRulesResponseDto,
  TestPermissionRuleDto,
  TestPermissionRuleResponseDto,
  UpdatePermissionRuleDto,
} from "./dto/permission-rule.dto";
import { AgentPermissionRule } from "./entities/agent-permission-rule.entity";
import {
  checkAllowRuleNonOverridableWarning,
  detectRuleConflicts,
  evaluatePermissionRules,
  normalizeHostPattern,
  normalizePosixPath,
  type PermissionRuleScope,
  sortRulesForEvaluation,
} from "./matcher.util";

const REORDER_PRIORITY_STEP = 10;

function toIsoString(value: Date | string | null | undefined): string {
  if (!value) return new Date(0).toISOString();
  if (value instanceof Date) return value.toISOString();
  return String(value);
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

function normalizeRequiredString(
  raw: string,
  field: string,
  maxLen: number,
): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${field} must not be blank`,
    });
  }
  if (trimmed.length > maxLen) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${field} exceeds max length ${maxLen}`,
    });
  }
  return trimmed;
}

function normalizeOptionalString(
  raw: string | null | undefined,
  field: string,
  maxLen: number,
): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLen) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${field} exceeds max length ${maxLen}`,
    });
  }
  return trimmed;
}

function normalizeOptionalPathPrefix(
  raw: string | null | undefined,
): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw.includes("\0")) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "pathPrefix must not contain NUL bytes",
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const normalized = normalizePosixPath(trimmed);
  if (!normalized) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "pathPrefix is invalid",
    });
  }
  if (normalized.length > 512) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "pathPrefix exceeds max length 512",
    });
  }
  return normalized;
}

function normalizeOptionalHostPattern(
  raw: string | null | undefined,
): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw.includes("\0")) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "hostPattern must not contain NUL bytes",
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const normalized = normalizeHostPattern(trimmed);
  if (!normalized) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "hostPattern is invalid",
    });
  }
  if (normalized.length > 256) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "hostPattern exceeds max length 256",
    });
  }
  return normalized;
}

function validateScopeBinding(
  scope: PermissionRuleScope,
  scopeId: string | null,
): string | null {
  if (scope === "global" && scopeId !== null) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "scopeId must be null or omitted when scope is 'global'",
    });
  }
  return scopeId;
}

@Injectable()
export class PermissionRulesService {
  private readonly logger = new Logger(PermissionRulesService.name);

  constructor(
    @InjectRepository(AgentPermissionRule)
    private readonly repo: Repository<AgentPermissionRule>,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  async list(
    query: ListPermissionRulesQueryDto = {},
  ): Promise<ListPermissionRulesResponseDto> {
    const allRows = await this.repo.find({
      order: { priority: "ASC", createdAt: "ASC", id: "ASC" },
    });
    const sortedAll = sortRulesForEvaluation(allRows);

    const filtered = sortedAll.filter((rule) => {
      if (query.scope !== undefined && rule.scope !== query.scope) {
        return false;
      }
      if (query.effect !== undefined && rule.effect !== query.effect) {
        return false;
      }
      if (query.enabled !== undefined && rule.enabled !== query.enabled) {
        return false;
      }
      return true;
    });

    const allConflicts = detectRuleConflicts(sortedAll);
    const hasFilter =
      query.scope !== undefined ||
      query.effect !== undefined ||
      query.enabled !== undefined;

    const visibleIds = hasFilter ? new Set(filtered.map((r) => r.id)) : null;
    const conflicts = visibleIds
      ? allConflicts.filter(
          (c) => visibleIds.has(c.ruleAId) || visibleIds.has(c.ruleBId),
        )
      : allConflicts;

    return {
      items: filtered.map((row) => this.toDto(row)),
      total: filtered.length,
      conflicts,
    };
  }

  async create(
    dto: CreatePermissionRuleDto,
    actor: AuthUser,
  ): Promise<PermissionRuleDto> {
    const name = normalizeRequiredString(dto.name, "name", 120);
    const toolPattern = normalizeRequiredString(
      dto.toolPattern,
      "toolPattern",
      160,
    );
    const scope: PermissionRuleScope = dto.scope ?? "global";
    const scopeId = validateScopeBinding(scope, dto.scopeId ?? null);

    const entity = this.repo.create({
      name,
      description: normalizeOptionalString(
        dto.description,
        "description",
        2000,
      ),
      enabled: dto.enabled ?? true,
      priority: dto.priority ?? 100,
      scope,
      scopeId,
      effect: dto.effect,
      toolPattern,
      commandPattern: normalizeOptionalString(
        dto.commandPattern,
        "commandPattern",
        256,
      ),
      pathPrefix: normalizeOptionalPathPrefix(dto.pathPrefix),
      hostPattern: normalizeOptionalHostPattern(dto.hostPattern),
      reason: normalizeOptionalString(dto.reason, "reason", 300),
      createdBy: parsePositiveIntUserId(actor?.id),
    });

    const saved = await this.repo.save(entity);
    const warning = checkAllowRuleNonOverridableWarning(saved);

    await this.writeAuditFailOpen("permission_rules.create", saved.id, actor, {
      name: saved.name,
      scope: saved.scope,
      scopeId: saved.scopeId,
      effect: saved.effect,
      priority: saved.priority,
      enabled: saved.enabled,
      toolPattern: saved.toolPattern,
      commandPattern: saved.commandPattern,
      pathPrefix: saved.pathPrefix,
      hostPattern: saved.hostPattern,
      ...(warning.flagged ? { securityWarning: warning.reason } : {}),
    });

    return this.toDto(saved);
  }

  async update(
    id: string,
    dto: UpdatePermissionRuleDto,
    actor: AuthUser,
  ): Promise<PermissionRuleDto> {
    const existing = await this.repo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Permission rule ${id} not found`,
      });
    }

    const changedFields: string[] = [];

    if (dto.name !== undefined) {
      existing.name = normalizeRequiredString(dto.name, "name", 120);
      changedFields.push("name");
    }
    if (dto.description !== undefined) {
      existing.description = normalizeOptionalString(
        dto.description,
        "description",
        2000,
      );
      changedFields.push("description");
    }
    if (dto.enabled !== undefined) {
      existing.enabled = dto.enabled;
      changedFields.push("enabled");
    }
    if (dto.priority !== undefined) {
      existing.priority = dto.priority;
      changedFields.push("priority");
    }

    const nextScope: PermissionRuleScope = dto.scope ?? existing.scope;
    let nextScopeId: string | null;
    if (dto.scopeId !== undefined) {
      nextScopeId = dto.scopeId;
    } else if (dto.scope === "global") {
      // 切回 global 且未显式传 scopeId 时自动清空旧绑定
      nextScopeId = null;
    } else {
      nextScopeId = existing.scopeId;
    }
    validateScopeBinding(nextScope, nextScopeId);

    if (dto.scope !== undefined) {
      existing.scope = nextScope;
      changedFields.push("scope");
    }
    if (dto.scopeId !== undefined || nextScopeId !== existing.scopeId) {
      existing.scopeId = nextScopeId;
      changedFields.push("scopeId");
    }

    if (dto.effect !== undefined) {
      existing.effect = dto.effect;
      changedFields.push("effect");
    }
    if (dto.toolPattern !== undefined) {
      existing.toolPattern = normalizeRequiredString(
        dto.toolPattern,
        "toolPattern",
        160,
      );
      changedFields.push("toolPattern");
    }
    if (dto.commandPattern !== undefined) {
      existing.commandPattern = normalizeOptionalString(
        dto.commandPattern,
        "commandPattern",
        256,
      );
      changedFields.push("commandPattern");
    }
    if (dto.pathPrefix !== undefined) {
      existing.pathPrefix = normalizeOptionalPathPrefix(dto.pathPrefix);
      changedFields.push("pathPrefix");
    }
    if (dto.hostPattern !== undefined) {
      existing.hostPattern = normalizeOptionalHostPattern(dto.hostPattern);
      changedFields.push("hostPattern");
    }
    if (dto.reason !== undefined) {
      existing.reason = normalizeOptionalString(dto.reason, "reason", 300);
      changedFields.push("reason");
    }

    const saved = await this.repo.save(existing);
    const warning = checkAllowRuleNonOverridableWarning(saved);

    await this.writeAuditFailOpen("permission_rules.update", saved.id, actor, {
      changedFields,
      name: saved.name,
      scope: saved.scope,
      scopeId: saved.scopeId,
      effect: saved.effect,
      priority: saved.priority,
      enabled: saved.enabled,
      ...(warning.flagged ? { securityWarning: warning.reason } : {}),
    });

    return this.toDto(saved);
  }

  async remove(
    id: string,
    actor: AuthUser,
  ): Promise<DeletePermissionRuleResponseDto> {
    const existing = await this.repo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Permission rule ${id} not found`,
      });
    }

    await this.repo.delete({ id });

    await this.writeAuditFailOpen("permission_rules.delete", id, actor, {
      name: existing.name,
      scope: existing.scope,
      scopeId: existing.scopeId,
      effect: existing.effect,
      priority: existing.priority,
      toolPattern: existing.toolPattern,
    });

    return { deleted: true, id };
  }

  async reorder(
    dto: ReorderPermissionRulesDto,
    actor: AuthUser,
  ): Promise<ReorderPermissionRulesResponseDto> {
    const ids = dto.orderedIds;
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "orderedIds must be a non-empty array",
      });
    }

    const uniqueIds = new Set(ids);
    if (uniqueIds.size !== ids.length) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "orderedIds must not contain duplicate rule IDs",
      });
    }

    const found = await this.repo.find({
      where: { id: In(ids) },
    });
    const foundIds = new Set(found.map((r) => r.id));
    const missingIds = ids.filter((id) => !foundIds.has(id));
    if (missingIds.length > 0) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Permission rules not found: ${missingIds.join(", ")}`,
      });
    }

    const applyUpdates = async (
      updateFn: (ruleId: string, priority: number) => Promise<void>,
    ): Promise<number> => {
      let updated = 0;
      for (let idx = 0; idx < ids.length; idx += 1) {
        const nextPriority = (idx + 1) * REORDER_PRIORITY_STEP;
        await updateFn(ids[idx], nextPriority);
        updated += 1;
      }
      return updated;
    };

    let updated: number;
    if (typeof this.repo.manager?.transaction === "function") {
      updated = await this.repo.manager.transaction(async (em) => {
        const txRepo = em.getRepository(AgentPermissionRule);
        return applyUpdates(async (ruleId, priority) => {
          await txRepo.update({ id: ruleId }, { priority });
        });
      });
    } else {
      updated = await applyUpdates(async (ruleId, priority) => {
        await this.repo.update({ id: ruleId }, { priority });
      });
    }

    await this.writeAuditFailOpen("permission_rules.reorder", "batch", actor, {
      orderedIds: ids,
      updated,
      priorityStep: REORDER_PRIORITY_STEP,
    });

    return { updated };
  }

  async test(
    dto: TestPermissionRuleDto,
  ): Promise<TestPermissionRuleResponseDto> {
    const toolName = normalizeRequiredString(dto.toolName, "toolName", 160);
    const allRows = await this.repo.find({
      order: { priority: "ASC", createdAt: "ASC", id: "ASC" },
    });

    const result = evaluatePermissionRules(allRows, {
      toolName,
      command: dto.command,
      filePath: dto.filePath,
      targetHost: dto.targetHost,
      projectId: dto.projectId,
      employeeId: dto.employeeId,
    });

    return {
      verdict: result.verdict,
      matchedRule: result.matchedRule ? this.toDto(result.matchedRule) : null,
      trace: result.trace,
      ...(result.nonOverridableBlocked
        ? {
            nonOverridableBlocked: true,
            nonOverridableReason: result.nonOverridableReason,
          }
        : {}),
    };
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
        resource: "permission_rule",
        resourceId,
        detail,
        result: "success",
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit log write failed on ${action} (${resourceId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private toDto(row: AgentPermissionRule): PermissionRuleDto {
    const warning = checkAllowRuleNonOverridableWarning(row);
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? null,
      enabled: Boolean(row.enabled),
      priority: row.priority,
      scope: row.scope,
      scopeId: row.scopeId ?? null,
      effect: row.effect,
      toolPattern: row.toolPattern,
      commandPattern: row.commandPattern ?? null,
      pathPrefix: row.pathPrefix ?? null,
      hostPattern: row.hostPattern ?? null,
      reason: row.reason ?? null,
      createdBy: row.createdBy ?? null,
      createdAt: toIsoString(row.createdAt),
      updatedAt: toIsoString(row.updatedAt),
      securityWarning: warning.flagged ? warning.reason : null,
    };
  }
}
