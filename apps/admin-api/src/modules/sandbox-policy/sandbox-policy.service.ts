import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Brackets, Repository, SelectQueryBuilder } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import type {
  ListSandboxAuditEventsQueryDto,
  ReportSandboxAuditEventDto,
  SandboxAuditEventListDto,
  SandboxAuditEventViewDto,
} from "./dto/sandbox-audit-event.dto";
import type {
  CreateSandboxPolicyDto,
  EffectiveSandboxPolicyDto,
  ListSandboxPoliciesQueryDto,
  SandboxPolicyListDto,
  SandboxPolicyViewDto,
  UpdateSandboxPolicyDto,
} from "./dto/sandbox-policy.dto";
import { SandboxAuditEvent } from "./entities/sandbox-audit-event.entity";
import { SandboxPolicy } from "./entities/sandbox-policy.entity";
import type { SandboxAuditCallerIdentity } from "./sandbox-policy-auth.helper";
import { SandboxPolicyError } from "./sandbox-policy.errors";
import {
  normalizeAllowedHosts,
  normalizeDeniedCommands,
  normalizePathList,
  normalizeScope,
  sanitizeAuditDetails,
  synthesizeEffectiveSandboxPolicy,
  validatePositiveLimit,
} from "./sandbox-policy-resolver.util";
import {
  SANDBOX_AUDIT_ACTIONS,
  SANDBOX_AUDIT_EVENT_KINDS,
  type ResolveSandboxPolicyInput,
  type SandboxAuditAction,
  type SandboxAuditEventKind,
  type SandboxAuditSummary,
} from "./sandbox-policy.types";

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function toIso(value: Date | string | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return new Date().toISOString();
}

function normalizeOptionalUuid(
  field: string,
  value: string | null | undefined,
): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!isUuidShape(trimmed)) {
    throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_INPUT", {
      detail: `${field} 必须为合法 UUID`,
    });
  }
  return trimmed;
}

export function toSandboxPolicyView(row: SandboxPolicy): SandboxPolicyViewDto {
  return {
    id: row.id,
    scopeType: row.scopeType,
    scopeId: row.scopeId ?? null,
    name: row.name,
    mode: row.mode,
    failClosedWhenUnavailable: Boolean(row.failClosedWhenUnavailable),
    allowedReadPaths: Array.isArray(row.allowedReadPaths)
      ? row.allowedReadPaths
      : [],
    allowedWritePaths: Array.isArray(row.allowedWritePaths)
      ? row.allowedWritePaths
      : [],
    deniedCommands: Array.isArray(row.deniedCommands) ? row.deniedCommands : [],
    networkMode: row.networkMode,
    allowedHosts: Array.isArray(row.allowedHosts) ? row.allowedHosts : [],
    maxMemoryMb: row.maxMemoryMb ?? null,
    maxCpuSeconds: row.maxCpuSeconds ?? null,
    enabled: Boolean(row.enabled),
    updatedBy: row.updatedBy ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export function toSandboxAuditEventView(
  row: SandboxAuditEvent,
): SandboxAuditEventViewDto {
  return {
    id: row.id,
    executionId: row.executionId ?? null,
    sessionId: row.sessionId ?? null,
    executorId: row.executorId ?? null,
    employeeId: row.employeeId ?? null,
    policyId: row.policyId ?? null,
    eventKind: row.eventKind,
    target: row.target,
    action: row.action,
    details:
      row.details &&
      typeof row.details === "object" &&
      !Array.isArray(row.details)
        ? row.details
        : {},
    occurredAt: toIso(row.occurredAt),
  };
}

const EFFECTIVE_POLICY_CACHE_TTL_MS = 15_000;
const EFFECTIVE_POLICY_CACHE_MAX_ENTRIES = 512;

interface EffectivePolicyCacheEntry {
  value: EffectiveSandboxPolicyDto;
  expiresAt: number;
}

@Injectable()
export class SandboxPolicyService {
  private readonly logger = new Logger(SandboxPolicyService.name);
  private readonly effectivePolicyCache = new Map<
    string,
    EffectivePolicyCacheEntry
  >();
  private readonly effectivePolicyInFlight = new Map<
    string,
    Promise<EffectiveSandboxPolicyDto>
  >();
  private effectivePolicyCacheVersion = 0;

  constructor(
    @InjectRepository(SandboxPolicy)
    private readonly policyRepo: Repository<SandboxPolicy>,
    @InjectRepository(SandboxAuditEvent)
    private readonly auditEventRepo: Repository<SandboxAuditEvent>,
    @Optional() private readonly audit?: AuditService,
  ) {}

  async listPolicies(
    query: ListSandboxPoliciesQueryDto = {},
  ): Promise<SandboxPolicyListDto> {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 20));

    const qb = this.policyRepo.createQueryBuilder("p");
    if (query.scopeType) {
      qb.andWhere("p.scopeType = :scopeType", { scopeType: query.scopeType });
    }
    if (query.scopeId) {
      qb.andWhere("p.scopeId = :scopeId", {
        scopeId: normalizeOptionalUuid("scopeId", query.scopeId),
      });
    }
    if (query.mode) {
      qb.andWhere("p.mode = :mode", { mode: query.mode });
    }
    if (query.networkMode) {
      qb.andWhere("p.networkMode = :networkMode", {
        networkMode: query.networkMode,
      });
    }
    if (typeof query.enabled === "boolean") {
      qb.andWhere("p.enabled = :enabled", { enabled: query.enabled });
    }
    if (query.keyword && query.keyword.trim()) {
      qb.andWhere("p.name ILIKE :kw ESCAPE '\\'", {
        kw: `%${escapeLikePattern(query.keyword.trim())}%`,
      });
    }

    qb.orderBy("p.updatedAt", "DESC")
      .addOrderBy("p.id", "ASC")
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map(toSandboxPolicyView),
      total,
      page,
      pageSize,
    };
  }

  async getPolicy(id: string): Promise<SandboxPolicyViewDto> {
    const row = await this.policyRepo.findOne({ where: { id } });
    if (!row) {
      throw new SandboxPolicyError("SANDBOX_POLICY_NOT_FOUND");
    }
    return toSandboxPolicyView(row);
  }

  async createPolicy(
    dto: CreateSandboxPolicyDto,
    actor?: AuthUser,
  ): Promise<SandboxPolicyViewDto> {
    const name = dto.name?.trim();
    if (!name || name.length > 120) {
      throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_INPUT", {
        detail: "策略名称不能为空且不得超过 120 字符",
      });
    }
    const { scopeType, scopeId } = normalizeScope(dto.scopeType, dto.scopeId);

    const entity = this.policyRepo.create({
      scopeType,
      scopeId,
      name,
      mode: dto.mode ?? "workspace_only",
      failClosedWhenUnavailable: dto.failClosedWhenUnavailable ?? true,
      allowedReadPaths: normalizePathList(dto.allowedReadPaths),
      allowedWritePaths: normalizePathList(dto.allowedWritePaths),
      deniedCommands: normalizeDeniedCommands(dto.deniedCommands),
      networkMode: dto.networkMode ?? "none",
      allowedHosts: normalizeAllowedHosts(dto.allowedHosts),
      maxMemoryMb: validatePositiveLimit("maxMemoryMb", dto.maxMemoryMb),
      maxCpuSeconds: validatePositiveLimit("maxCpuSeconds", dto.maxCpuSeconds),
      enabled: dto.enabled ?? true,
      updatedBy: typeof actor?.id === "number" ? actor.id : null,
    });

    // adr-026-exempt: 新建沙箱策略首次落库插入，不覆盖既有行状态
    const saved = await this.policyRepo.save(entity);
    this.invalidateEffectivePolicyCache();
    await this.writeAudit(actor, "sandbox_policy.created", saved.id, {
      scopeType: saved.scopeType,
      scopeId: saved.scopeId,
      mode: saved.mode,
      networkMode: saved.networkMode,
      enabled: saved.enabled,
    });
    return toSandboxPolicyView(saved);
  }

  async updatePolicy(
    id: string,
    dto: UpdateSandboxPolicyDto,
    actor?: AuthUser,
  ): Promise<SandboxPolicyViewDto> {
    const existing = await this.policyRepo.findOne({ where: { id } });
    if (!existing) {
      throw new SandboxPolicyError("SANDBOX_POLICY_NOT_FOUND");
    }

    const patch: Partial<SandboxPolicy> = {};
    const has = <K extends keyof UpdateSandboxPolicyDto>(key: K) =>
      Object.prototype.hasOwnProperty.call(dto, key) && dto[key] !== undefined;

    if (has("scopeType") || has("scopeId")) {
      const nextScopeType = dto.scopeType ?? existing.scopeType;
      const nextScopeId =
        dto.scopeType === "global" && !has("scopeId")
          ? null
          : has("scopeId")
            ? dto.scopeId
            : existing.scopeId;
      const normalized = normalizeScope(nextScopeType, nextScopeId);
      patch.scopeType = normalized.scopeType;
      patch.scopeId = normalized.scopeId;
    }

    if (has("name")) {
      const name = dto.name?.trim();
      if (!name || name.length > 120) {
        throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_INPUT", {
          detail: "策略名称不能为空且不得超过 120 字符",
        });
      }
      patch.name = name;
    }
    if (has("mode") && dto.mode) {
      patch.mode = dto.mode;
    }
    if (has("failClosedWhenUnavailable")) {
      patch.failClosedWhenUnavailable = dto.failClosedWhenUnavailable === true;
    }
    if (has("allowedReadPaths")) {
      patch.allowedReadPaths = normalizePathList(dto.allowedReadPaths);
    }
    if (has("allowedWritePaths")) {
      patch.allowedWritePaths = normalizePathList(dto.allowedWritePaths);
    }
    if (has("deniedCommands")) {
      patch.deniedCommands = normalizeDeniedCommands(dto.deniedCommands);
    }
    if (has("networkMode") && dto.networkMode) {
      patch.networkMode = dto.networkMode;
    }
    if (has("allowedHosts")) {
      patch.allowedHosts = normalizeAllowedHosts(dto.allowedHosts);
    }
    if (has("maxMemoryMb")) {
      patch.maxMemoryMb = validatePositiveLimit("maxMemoryMb", dto.maxMemoryMb);
    }
    if (has("maxCpuSeconds")) {
      patch.maxCpuSeconds = validatePositiveLimit(
        "maxCpuSeconds",
        dto.maxCpuSeconds,
      );
    }
    if (has("enabled")) {
      patch.enabled = dto.enabled === true;
    }
    if (typeof actor?.id === "number") {
      patch.updatedBy = actor.id;
    }

    if (Object.keys(patch).length > 0) {
      await this.policyRepo.update({ id }, patch);
    }
    this.invalidateEffectivePolicyCache();

    const updated =
      (await this.policyRepo.findOne({ where: { id } })) ??
      ({ ...existing, ...patch } as SandboxPolicy);

    await this.writeAudit(actor, "sandbox_policy.updated", id, {
      changedFields: Object.keys(patch),
      scopeType: updated.scopeType,
      scopeId: updated.scopeId,
      mode: updated.mode,
      networkMode: updated.networkMode,
      enabled: updated.enabled,
    });
    return toSandboxPolicyView(updated);
  }

  async deletePolicy(id: string, actor?: AuthUser): Promise<void> {
    const existing = await this.policyRepo.findOne({ where: { id } });
    if (!existing) {
      throw new SandboxPolicyError("SANDBOX_POLICY_NOT_FOUND");
    }
    await this.policyRepo.delete({ id });
    this.invalidateEffectivePolicyCache();
    await this.writeAudit(actor, "sandbox_policy.deleted", id, {
      scopeType: existing.scopeType,
      scopeId: existing.scopeId,
      name: existing.name,
    });
  }

  /**
   * 按 `capability > employee > project > global` 优先级查询全部命中的启用策略，
   * 合成最严交集沙箱姿态并返回策略快照（含规范化 SHA-256 指纹）。
   *
   * 具备 15s TTL 有界进程内缓存（maxEntries=512）与 in-flight 合流；
   * 任一策略写操作（create / update / delete）会立即清空缓存并推进版本号，防陈旧写回。
   */
  async resolveEffectivePolicy(
    input: ResolveSandboxPolicyInput = {},
  ): Promise<EffectiveSandboxPolicyDto> {
    const projectId = normalizeOptionalUuid("projectId", input.projectId);
    const employeeId = normalizeOptionalUuid("employeeId", input.employeeId);
    const capabilityId = normalizeOptionalUuid(
      "capabilityId",
      input.capabilityId,
    );

    const cacheKey = `${projectId ?? ""}|${employeeId ?? ""}|${capabilityId ?? ""}`;
    const nowMs = Date.now();
    const cached = this.effectivePolicyCache.get(cacheKey);
    if (cached) {
      if (cached.expiresAt > nowMs) {
        this.effectivePolicyCache.delete(cacheKey);
        this.effectivePolicyCache.set(cacheKey, cached);
        return cached.value;
      }
      this.effectivePolicyCache.delete(cacheKey);
    }

    const inFlight = this.effectivePolicyInFlight.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const version = this.effectivePolicyCacheVersion;
    const promise = this.loadEffectivePolicy(
      projectId,
      employeeId,
      capabilityId,
    )
      .then((effective) => {
        if (this.effectivePolicyCacheVersion === version) {
          this.setEffectivePolicyCache(cacheKey, effective, Date.now());
        }
        return effective;
      })
      .finally(() => {
        if (this.effectivePolicyInFlight.get(cacheKey) === promise) {
          this.effectivePolicyInFlight.delete(cacheKey);
        }
      });

    this.effectivePolicyInFlight.set(cacheKey, promise);
    return promise;
  }

  private invalidateEffectivePolicyCache(): void {
    this.effectivePolicyCacheVersion += 1;
    this.effectivePolicyCache.clear();
    this.effectivePolicyInFlight.clear();
  }

  private setEffectivePolicyCache(
    key: string,
    value: EffectiveSandboxPolicyDto,
    nowMs: number,
  ): void {
    if (this.effectivePolicyCache.has(key)) {
      this.effectivePolicyCache.delete(key);
    } else if (
      this.effectivePolicyCache.size >= EFFECTIVE_POLICY_CACHE_MAX_ENTRIES
    ) {
      for (const [k, entry] of this.effectivePolicyCache) {
        if (entry.expiresAt <= nowMs) {
          this.effectivePolicyCache.delete(k);
        }
      }
      while (
        this.effectivePolicyCache.size >= EFFECTIVE_POLICY_CACHE_MAX_ENTRIES
      ) {
        const oldestKey = this.effectivePolicyCache.keys().next().value;
        if (oldestKey === undefined) break;
        this.effectivePolicyCache.delete(oldestKey);
      }
    }
    this.effectivePolicyCache.set(key, {
      value,
      expiresAt: nowMs + EFFECTIVE_POLICY_CACHE_TTL_MS,
    });
  }

  private async loadEffectivePolicy(
    projectId: string | null,
    employeeId: string | null,
    capabilityId: string | null,
  ): Promise<EffectiveSandboxPolicyDto> {
    const qb = this.policyRepo
      .createQueryBuilder("p")
      .where("p.enabled = :enabled", { enabled: true })
      .andWhere(
        new Brackets((scopeQb) => {
          scopeQb.where("(p.scopeType = :globalScope AND p.scopeId IS NULL)", {
            globalScope: "global",
          });
          if (projectId) {
            scopeQb.orWhere(
              "(p.scopeType = :projectScope AND p.scopeId = :projectId)",
              { projectScope: "project", projectId },
            );
          }
          if (employeeId) {
            scopeQb.orWhere(
              "(p.scopeType = :employeeScope AND p.scopeId = :employeeId)",
              { employeeScope: "employee", employeeId },
            );
          }
          if (capabilityId) {
            scopeQb.orWhere(
              "(p.scopeType = :capabilityScope AND p.scopeId = :capabilityId)",
              { capabilityScope: "capability", capabilityId },
            );
          }
        }),
      );

    const matched = await qb.getMany();
    return synthesizeEffectiveSandboxPolicy(matched, {
      projectId,
      employeeId,
      capabilityId,
    });
  }

  async listAuditEvents(
    query: ListSandboxAuditEventsQueryDto = {},
  ): Promise<SandboxAuditEventListDto> {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 20));

    const since = this.parseOptionalDate("since", query.since);
    const until = this.parseOptionalDate("until", query.until);
    if (since && until && since.getTime() > until.getTime()) {
      throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_INPUT", {
        detail: "since 不得晚于 until",
      });
    }

    const filterArgs = {
      eventKind: query.eventKind,
      action: query.action,
      executorId: normalizeOptionalUuid("executorId", query.executorId),
      employeeId: normalizeOptionalUuid("employeeId", query.employeeId),
      executionId: normalizeOptionalUuid("executionId", query.executionId),
      sessionId: normalizeOptionalUuid("sessionId", query.sessionId),
      policyId: normalizeOptionalUuid("policyId", query.policyId),
      keyword: query.keyword?.trim() || undefined,
      since,
      until,
    };

    const listQb = this.applyAuditFilters(
      this.auditEventRepo.createQueryBuilder("e"),
      filterArgs,
    );
    listQb
      .orderBy("e.occurredAt", "DESC")
      .addOrderBy("e.id", "DESC")
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const summaryQb = this.applyAuditFilters(
      this.auditEventRepo.createQueryBuilder("e"),
      filterArgs,
    )
      .select("e.action", "action")
      .addSelect("e.eventKind", "eventKind")
      .addSelect("COUNT(*)", "cnt");
    if (typeof summaryQb.addGroupBy === "function") {
      summaryQb.groupBy("e.action").addGroupBy("e.eventKind");
    } else {
      summaryQb.groupBy("e.action, e.eventKind");
    }

    const rowsPromise =
      typeof listQb.getMany === "function"
        ? listQb.getMany()
        : listQb.getManyAndCount().then(([r]) => r);

    const [rows, groupedRows] = await Promise.all([
      rowsPromise,
      summaryQb.getRawMany<{
        action?: string;
        eventKind?: string;
        cnt: string | number;
      }>(),
    ]);

    const summary = this.buildAuditSummary(groupedRows);
    return {
      items: rows.map(toSandboxAuditEventView),
      total: summary.total,
      page,
      pageSize,
      summary,
    };
  }

  async reportAuditEvent(
    dto: ReportSandboxAuditEventDto,
    caller?: SandboxAuditCallerIdentity,
  ): Promise<SandboxAuditEventViewDto> {
    const target = dto.target?.trim();
    if (!target || target.length > 500 || /[\0\r\n]/.test(target)) {
      throw new SandboxPolicyError("SANDBOX_AUDIT_EVENT_INVALID", {
        detail: "target 不能为空、不得含控制字符且不超过 500 字符",
      });
    }

    const occurredAt =
      this.parseOptionalDate("occurredAt", dto.occurredAt) ?? new Date();
    const details = sanitizeAuditDetails(dto.details);

    const executorId =
      normalizeOptionalUuid("executorId", dto.executorId) ??
      caller?.executorId ??
      null;

    const entity = this.auditEventRepo.create({
      executionId: normalizeOptionalUuid("executionId", dto.executionId),
      sessionId: normalizeOptionalUuid("sessionId", dto.sessionId),
      executorId,
      employeeId: normalizeOptionalUuid("employeeId", dto.employeeId),
      policyId: normalizeOptionalUuid("policyId", dto.policyId),
      eventKind: dto.eventKind,
      target,
      action: dto.action,
      details,
      occurredAt,
    });

    // adr-026-exempt: 沙箱审计流水追加写入，不修改既有行
    const saved = await this.auditEventRepo.save(entity);
    return toSandboxAuditEventView(saved);
  }

  private applyAuditFilters(
    qb: SelectQueryBuilder<SandboxAuditEvent>,
    filters: {
      eventKind?: SandboxAuditEventKind;
      action?: SandboxAuditAction;
      executorId: string | null;
      employeeId: string | null;
      executionId: string | null;
      sessionId: string | null;
      policyId: string | null;
      keyword?: string;
      since: Date | null;
      until: Date | null;
    },
  ): SelectQueryBuilder<SandboxAuditEvent> {
    if (filters.eventKind) {
      qb.andWhere("e.eventKind = :eventKind", { eventKind: filters.eventKind });
    }
    if (filters.action) {
      qb.andWhere("e.action = :action", { action: filters.action });
    }
    if (filters.executorId) {
      qb.andWhere("e.executorId = :executorId", {
        executorId: filters.executorId,
      });
    }
    if (filters.employeeId) {
      qb.andWhere("e.employeeId = :employeeId", {
        employeeId: filters.employeeId,
      });
    }
    if (filters.executionId) {
      qb.andWhere("e.executionId = :executionId", {
        executionId: filters.executionId,
      });
    }
    if (filters.sessionId) {
      qb.andWhere("e.sessionId = :sessionId", { sessionId: filters.sessionId });
    }
    if (filters.policyId) {
      qb.andWhere("e.policyId = :policyId", { policyId: filters.policyId });
    }
    if (filters.keyword) {
      qb.andWhere("e.target ILIKE :kw ESCAPE '\\'", {
        kw: `%${escapeLikePattern(filters.keyword)}%`,
      });
    }
    if (filters.since) {
      qb.andWhere("e.occurredAt >= :since", { since: filters.since });
    }
    if (filters.until) {
      qb.andWhere("e.occurredAt <= :until", { until: filters.until });
    }
    return qb;
  }

  private buildAuditSummary(
    groupedRows: ReadonlyArray<{
      action?: string;
      eventKind?: string;
      cnt: string | number;
    }>,
  ): SandboxAuditSummary {
    let total = 0;
    const byAction: Record<SandboxAuditAction, number> = {
      blocked: 0,
      warned: 0,
      allowed: 0,
    };
    const byEventKind: Record<SandboxAuditEventKind, number> = {
      fs_denied: 0,
      cmd_denied: 0,
      net_denied: 0,
      sandbox_unavailable: 0,
      policy_applied: 0,
    };

    for (const row of groupedRows) {
      const count = Number(row.cnt) || 0;
      total += count;
      if (
        row.action &&
        (SANDBOX_AUDIT_ACTIONS as readonly string[]).includes(row.action)
      ) {
        byAction[row.action as SandboxAuditAction] += count;
      }
      if (
        row.eventKind &&
        (SANDBOX_AUDIT_EVENT_KINDS as readonly string[]).includes(row.eventKind)
      ) {
        byEventKind[row.eventKind as SandboxAuditEventKind] += count;
      }
    }

    return { total, byAction, byEventKind };
  }

  private parseOptionalDate(
    field: string,
    raw: string | undefined,
  ): Date | null {
    if (!raw || !raw.trim()) return null;
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_INPUT", {
        detail: `${field} 必须为合法 ISO 8601 时间字符串`,
      });
    }
    return parsed;
  }

  private async writeAudit(
    actor: AuthUser | undefined,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor?.id,
        username: actor?.username,
        action,
        resource: "sandbox_policy",
        resourceId,
        detail,
      });
    } catch (err) {
      this.logger.warn(
        `Failed to write audit log for ${action} (${resourceId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
