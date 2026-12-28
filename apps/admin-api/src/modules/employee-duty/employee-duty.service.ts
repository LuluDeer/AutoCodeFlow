import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AuditService } from "../audit/audit.service";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { assertSafeHttpUrl } from "../../common/utils/safe-http.util";
import {
  DUTY_ACTION_TYPES,
  DUTY_DEFAULT_COOLDOWN_MINUTES,
  DUTY_DEFAULT_MAX_RUNS_PER_HOUR,
  DUTY_DEFAULT_MAX_WORK_ITEMS_PER_ROUND,
  DUTY_DEFAULT_NOOP_STEPDOWN_THRESHOLD,
  DUTY_OVERLAP_DEFAULT_THRESHOLD,
  DUTY_PRECHECK_KINDS,
  DUTY_PRECHECK_MAX_TIMEOUT_MS,
  DUTY_PRECHECK_MIN_TIMEOUT_MS,
  type DutyEffectivenessKpiStatus,
  type DutyPrecheckConfig,
} from "./employee-duty.constants";
import {
  analyzeCharterDuplicateRisks,
  findDutyOverlaps,
} from "./duty-overlap.util";
import { EmployeeDutyCharter } from "./entities/employee-duty-charter.entity";
import { EmployeeDutyRun } from "./entities/employee-duty-run.entity";
import { EmployeeDutyError } from "./employee-duty.errors";
import { EmployeeDutyRunnerService } from "./employee-duty-runner.service";
import {
  CheckDutyOverlapDto,
  CheckDutyOverlapResponseDto,
  CreateEmployeeDutyCharterDto,
  DutyCharterEffectivenessItemDto,
  DutyEffectivenessQueryDto,
  DutyEffectivenessSummaryDto,
  ListChartersQueryDto,
  ListRunsQueryDto,
  ToggleCharterDto,
  UpdateEmployeeDutyCharterDto,
} from "./dto/employee-duty.dto";

/** 审计动作字面量（供 audit.md / auditMeta 合并登记）。 */
export const DUTY_AUDIT_ACTIONS = {
  CREATE: "employee_duty.charter.create",
  UPDATE: "employee_duty.charter.update",
  TOGGLE: "employee_duty.charter.toggle",
  DELETE: "employee_duty.charter.delete",
  RUN: "employee_duty.charter.run",
} as const;

/** 管理面操作人（JWT 解析出的内部用户）。 */
export interface DutyActor {
  id: number;
  username: string;
}

/**
 * W4-7：值守职责 charter 管理面服务（CRUD + CAS 版本控制 + 审计）。
 *
 * 执行与账本写入由 `EmployeeDutyRunnerService` 承担；本服务只做配置面的
 * 校验、持久化、乐观锁与审计落账。
 */
@Injectable()
export class EmployeeDutyService {
  private readonly logger = new Logger(EmployeeDutyService.name);

  constructor(
    @InjectRepository(EmployeeDutyCharter)
    private readonly charterRepo: Repository<EmployeeDutyCharter>,
    @InjectRepository(EmployeeDutyRun)
    private readonly runRepo: Repository<EmployeeDutyRun>,
    private readonly dataSource: DataSource,
    private readonly runner: EmployeeDutyRunnerService,
    @Optional()
    private readonly audit?: AuditService | null,
    @Optional()
    private readonly config?: ConfigService | null,
  ) {}

  // ── 读面 ────────────────────────────────────────────────────────────────────

  /** 分页列表（可按启停状态 / 归属员工过滤）。 */
  async list(query: ListChartersQueryDto) {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const where: Record<string, unknown> = {};
    if (typeof query.enabled === "boolean") where.enabled = query.enabled;
    if (query.employeeId) where.employeeId = query.employeeId;

    const [rows, total] = await this.charterRepo.findAndCount({
      where,
      order: { createdAt: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      items: rows.map((r) => this.toView(r)),
      total,
      page,
      pageSize,
    };
  }

  /** 详情：charter 本体 + 最近 10 条运行账本摘要。 */
  async getDetail(id: string) {
    const charter = await this.requireCharter(id);
    const recentRuns = await this.runRepo.find({
      where: { charterId: id },
      order: { startedAt: "DESC" },
      take: 10,
    });
    return {
      ...this.toView(charter),
      recentRuns: recentRuns.map((r) => this.runView(r)),
    };
  }

  /** 账本分页（可按状态过滤）。 */
  async listRuns(id: string, query: ListRunsQueryDto) {
    await this.requireCharter(id);
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const where: Record<string, unknown> = { charterId: id };
    if (query.status) where.status = query.status;

    const [rows, total] = await this.runRepo.findAndCount({
      where,
      order: { startedAt: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return { items: rows.map((r) => this.runView(r)), total, page, pageSize };
  }

  /**
   * 职责重叠检测（草稿/编辑态预警，不硬拦截有意为之的冗余配置）。
   * 综合 (scopeType, scopeRef, name/title, description, triggerCondition/triggerConditions)
   * 的 Jaccard + bigram 相似度，返回 score >= threshold（默认 0.35）的排序候选。
   */
  async checkOverlap(
    dto: CheckDutyOverlapDto,
  ): Promise<CheckDutyOverlapResponseDto> {
    const threshold =
      typeof dto.threshold === "number" && Number.isFinite(dto.threshold)
        ? dto.threshold
        : DUTY_OVERLAP_DEFAULT_THRESHOLD;
    const where: Record<string, unknown> = {};
    if (!dto.includeDisabled) {
      where.enabled = true;
    }
    const existing = await this.charterRepo.find({ where });
    const candidates = findDutyOverlaps(
      {
        id: dto.excludeCharterId,
        employeeId: dto.employeeId,
        name: dto.name,
        title: dto.title,
        description: dto.description,
        scopeType: dto.scopeType,
        scopeRef: dto.scopeRef ?? null,
        triggerCondition: dto.triggerCondition,
        triggerConditions: dto.triggerConditions ?? null,
      },
      existing,
      {
        threshold,
        excludeCharterId: dto.excludeCharterId ?? null,
        includeDisabled: dto.includeDisabled === true,
      },
    );

    return {
      hasOverlap: candidates.length > 0,
      threshold,
      candidates,
    };
  }

  /**
   * 跨 charter 巡检效能与重复风险汇总。
   * 结合时间窗内真实 `employee_duty_runs` 账本统计、连续无发现计数与两两重叠分析，
   * 输出巡检轮次、有效产出率、降级推荐状态与重复风险计数。
   */
  async getEffectiveness(
    query: DutyEffectivenessQueryDto = {},
  ): Promise<DutyEffectivenessSummaryDto> {
    const windowDays =
      typeof query.windowDays === "number" &&
      Number.isFinite(query.windowDays) &&
      query.windowDays >= 1
        ? Math.min(90, Math.floor(query.windowDays))
        : 30;
    const where: Record<string, unknown> = {};
    if (typeof query.enabled === "boolean") where.enabled = query.enabled;
    if (query.employeeId) where.employeeId = query.employeeId;

    const charters = await this.charterRepo.find({
      where,
      order: { createdAt: "DESC" },
    });

    if (charters.length === 0) {
      return {
        totalCharters: 0,
        enabledCharters: 0,
        patrolRounds: 0,
        actionableCount: 0,
        noopCount: 0,
        actionableRate: 0,
        consecutiveNoopRuns: 0,
        stepdownRecommended: false,
        stepdownRecommendedCount: 0,
        duplicateRiskCount: 0,
        windowDays,
        items: [],
      };
    }

    const since = new Date(Date.now() - windowDays * 86_400_000);
    const charterIds = charters.map((c) => c.id);
    const runStatsByCharter = new Map<
      string,
      { patrolRounds: number; actionableCount: number; noopCount: number }
    >();

    try {
      const rows = (await this.dataSource.query(
        `SELECT "charterId",
                COUNT(*) FILTER (WHERE "status" = 'succeeded')::int AS "patrolRounds",
                COUNT(*) FILTER (WHERE "status" = 'succeeded' AND "matchedCount" > 0 AND "unitUsage" > 0)::int AS "actionableCount",
                COUNT(*) FILTER (WHERE "status" = 'succeeded' AND ("matchedCount" = 0 OR "unitUsage" = 0))::int AS "noopCount"
           FROM "employee_duty_runs"
          WHERE "charterId" = ANY($1)
            AND "startedAt" >= $2
          GROUP BY "charterId"`,
        [charterIds, since.toISOString()],
      )) as Array<{
        charterId: string;
        patrolRounds: number | string;
        actionableCount: number | string;
        noopCount: number | string;
      }>;
      for (const row of rows) {
        runStatsByCharter.set(row.charterId, {
          patrolRounds: Number(row.patrolRounds ?? 0),
          actionableCount: Number(row.actionableCount ?? 0),
          noopCount: Number(row.noopCount ?? 0),
        });
      }
    } catch (err: unknown) {
      this.logger.warn(
        `effectiveness ledger query unavailable, falling back to cached snapshots: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    const { totalDuplicatePairs, riskCountByCharterId } =
      analyzeCharterDuplicateRisks(charters, DUTY_OVERLAP_DEFAULT_THRESHOLD);

    let totalPatrolRounds = 0;
    let totalActionableCount = 0;
    let totalNoopCount = 0;
    let maxConsecutiveNoop = 0;
    let stepdownRecommendedCount = 0;
    let enabledCharters = 0;

    const items: DutyCharterEffectivenessItemDto[] = charters.map((charter) => {
      if (charter.enabled) enabledCharters += 1;

      const ledger = runStatsByCharter.get(charter.id);
      const cached = charter.lastEffectiveness;
      const useLedger = ledger !== undefined && ledger.patrolRounds > 0;
      const patrolRounds = useLedger
        ? ledger.patrolRounds
        : (cached?.patrolRounds ?? 0);
      const actionableCount = useLedger
        ? ledger.actionableCount
        : (cached?.actionableCount ?? 0);
      const noopCount = useLedger ? ledger.noopCount : (cached?.noopCount ?? 0);
      const actionableRate =
        patrolRounds > 0
          ? Math.round((actionableCount / patrolRounds) * 10_000) / 10_000
          : 0;

      const consecutiveNoopRuns = Math.max(0, charter.consecutiveNoopRuns ?? 0);
      const noopStepdownThreshold =
        typeof charter.noopStepdownThreshold === "number"
          ? charter.noopStepdownThreshold
          : DUTY_DEFAULT_NOOP_STEPDOWN_THRESHOLD;
      const stepdownRecommended =
        noopStepdownThreshold > 0 &&
        consecutiveNoopRuns >= noopStepdownThreshold;
      const kpiStatus: DutyEffectivenessKpiStatus = stepdownRecommended
        ? "stepdown_recommended"
        : patrolRounds === 0
          ? "idle"
          : patrolRounds >= 5 && actionableRate < 0.1
            ? "noisy"
            : "healthy";

      totalPatrolRounds += patrolRounds;
      totalActionableCount += actionableCount;
      totalNoopCount += noopCount;
      if (consecutiveNoopRuns > maxConsecutiveNoop) {
        maxConsecutiveNoop = consecutiveNoopRuns;
      }
      if (stepdownRecommended) stepdownRecommendedCount += 1;

      return {
        charterId: charter.id,
        charterName: charter.name,
        employeeId: charter.employeeId,
        scopeType: charter.scopeType,
        scopeRef: charter.scopeRef,
        enabled: charter.enabled,
        patrolRounds,
        actionableCount,
        noopCount,
        actionableRate,
        consecutiveNoopRuns,
        noopStepdownThreshold,
        stepdownRecommended,
        kpiStatus,
        duplicateRiskCount: riskCountByCharterId.get(charter.id) ?? 0,
        maxWorkItemsPerRound:
          typeof charter.maxWorkItemsPerRound === "number"
            ? charter.maxWorkItemsPerRound
            : DUTY_DEFAULT_MAX_WORK_ITEMS_PER_ROUND,
        quietReplyEnabled: charter.quietReplyEnabled === true,
        hasPrecheck: charter.precheckConfig != null,
        lastRunAt: charter.lastRunAt ?? null,
      };
    });

    const overallActionableRate =
      totalPatrolRounds > 0
        ? Math.round((totalActionableCount / totalPatrolRounds) * 10_000) /
          10_000
        : 0;

    return {
      totalCharters: charters.length,
      enabledCharters,
      patrolRounds: totalPatrolRounds,
      actionableCount: totalActionableCount,
      noopCount: totalNoopCount,
      actionableRate: overallActionableRate,
      consecutiveNoopRuns: maxConsecutiveNoop,
      stepdownRecommended: stepdownRecommendedCount > 0,
      stepdownRecommendedCount,
      duplicateRiskCount: totalDuplicatePairs,
      windowDays,
      items,
    };
  }

  // ── 写面 ────────────────────────────────────────────────────────────────────

  /** 创建 charter；校验归属员工存在、动作策略合法、范围引用与预检配置完整。 */
  async create(dto: CreateEmployeeDutyCharterDto, actor: DutyActor) {
    await this.assertEmployeeExists(dto.employeeId);
    this.assertActionConfigValid(dto.actionConfig);
    this.assertScopeRefValid(dto.scopeType, dto.scopeRef);
    const normalizedPrecheck = await this.validateAndNormalizePrecheckConfig(
      dto.precheckConfig,
    );

    const created = this.charterRepo.create({
      name: dto.name.trim(),
      employeeId: dto.employeeId,
      scopeType: dto.scopeType,
      scopeRef: dto.scopeRef ?? null,
      intervalMinutes: dto.intervalMinutes,
      triggerConditions: dto.triggerConditions ?? {},
      actionConfig: dto.actionConfig,
      cooldownMinutes: dto.cooldownMinutes ?? DUTY_DEFAULT_COOLDOWN_MINUTES,
      maxRunsPerHour: dto.maxRunsPerHour ?? DUTY_DEFAULT_MAX_RUNS_PER_HOUR,
      budgetQuotaLimit: dto.budgetQuotaLimit ?? null,
      maxWorkItemsPerRound:
        dto.maxWorkItemsPerRound ?? DUTY_DEFAULT_MAX_WORK_ITEMS_PER_ROUND,
      quietReplyEnabled: dto.quietReplyEnabled ?? false,
      precheckConfig: normalizedPrecheck,
      consecutiveNoopRuns: 0,
      noopStepdownThreshold:
        dto.noopStepdownThreshold ?? DUTY_DEFAULT_NOOP_STEPDOWN_THRESHOLD,
      lastEffectiveness: null,
      enabled: dto.enabled ?? true,
      createdBy: actor.id,
      updatedBy: actor.id,
    });
    const insertResult = await this.charterRepo.insert(created);
    const saved = await this.requireCharter(
      String(insertResult.identifiers[0].id),
    );

    await this.writeAudit(DUTY_AUDIT_ACTIONS.CREATE, saved.id, actor, {
      name: saved.name,
      employeeId: saved.employeeId,
      scopeType: saved.scopeType,
    });
    return this.toView(saved);
  }

  /** CAS 部分更新：`expectedVersion` 与当前版本一致才落库并 `version + 1`。 */
  async update(
    id: string,
    dto: UpdateEmployeeDutyCharterDto,
    actor: DutyActor,
  ) {
    const charter = await this.requireCharter(id);
    if (charter.version !== dto.expectedVersion) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_VERSION_CONFLICT", {
        id,
        expectedVersion: dto.expectedVersion,
        currentVersion: charter.version,
      });
    }
    if (dto.actionConfig) this.assertActionConfigValid(dto.actionConfig);
    if (dto.scopeType || dto.scopeRef !== undefined) {
      this.assertScopeRefValid(
        dto.scopeType ?? charter.scopeType,
        dto.scopeRef ?? charter.scopeRef,
      );
    }

    const patch: Partial<EmployeeDutyCharter> = {};
    if (dto.name !== undefined) patch.name = dto.name.trim();
    if (dto.scopeType !== undefined) patch.scopeType = dto.scopeType;
    if (dto.scopeRef !== undefined) patch.scopeRef = dto.scopeRef ?? null;
    if (dto.intervalMinutes !== undefined)
      patch.intervalMinutes = dto.intervalMinutes;
    if (dto.triggerConditions !== undefined)
      patch.triggerConditions = dto.triggerConditions;
    if (dto.actionConfig !== undefined) patch.actionConfig = dto.actionConfig;
    if (dto.cooldownMinutes !== undefined)
      patch.cooldownMinutes = dto.cooldownMinutes;
    if (dto.maxRunsPerHour !== undefined)
      patch.maxRunsPerHour = dto.maxRunsPerHour;
    if (dto.budgetQuotaLimit !== undefined)
      patch.budgetQuotaLimit = dto.budgetQuotaLimit ?? null;
    if (dto.maxWorkItemsPerRound !== undefined)
      patch.maxWorkItemsPerRound = dto.maxWorkItemsPerRound;
    if (dto.quietReplyEnabled !== undefined)
      patch.quietReplyEnabled = dto.quietReplyEnabled;
    if (dto.precheckConfig !== undefined) {
      patch.precheckConfig = await this.validateAndNormalizePrecheckConfig(
        dto.precheckConfig,
      );
    }
    if (dto.noopStepdownThreshold !== undefined)
      patch.noopStepdownThreshold = dto.noopStepdownThreshold;
    if (dto.resetNoopCounter === true) patch.consecutiveNoopRuns = 0;
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;
    patch.updatedBy = actor.id;

    const affected = await this.charterRepo.update(
      { id, version: charter.version },
      { ...patch, version: charter.version + 1 },
    );
    if ((affected.affected ?? 0) === 0) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_VERSION_CONFLICT", {
        id,
        expectedVersion: dto.expectedVersion,
        currentVersion: charter.version,
      });
    }
    const saved = await this.requireCharter(id);
    await this.writeAudit(DUTY_AUDIT_ACTIONS.UPDATE, id, actor, {
      fields: Object.keys(patch),
    });
    return this.toView(saved);
  }

  /** 启停切换（同样走 CAS）。 */
  async toggle(id: string, dto: ToggleCharterDto, actor: DutyActor) {
    const charter = await this.requireCharter(id);
    if (charter.version !== dto.expectedVersion) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_VERSION_CONFLICT", {
        id,
        expectedVersion: dto.expectedVersion,
        currentVersion: charter.version,
      });
    }
    const affected = await this.charterRepo.update(
      { id, version: charter.version },
      {
        enabled: dto.enabled,
        ...(dto.enabled && !charter.enabled ? { consecutiveNoopRuns: 0 } : {}),
        version: charter.version + 1,
        updatedBy: actor.id,
      },
    );
    if ((affected.affected ?? 0) === 0) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_VERSION_CONFLICT", {
        id,
        expectedVersion: dto.expectedVersion,
        currentVersion: charter.version,
      });
    }
    const saved = await this.requireCharter(id);
    await this.writeAudit(DUTY_AUDIT_ACTIONS.TOGGLE, id, actor, {
      enabled: dto.enabled,
    });
    return this.toView(saved);
  }

  /** 删除 charter：先显式清理其账本行，再删配置。 */
  async remove(id: string, actor: DutyActor) {
    const charter = await this.requireCharter(id);
    await this.runRepo.delete({ charterId: id });
    await this.charterRepo.delete({ id });
    await this.writeAudit(DUTY_AUDIT_ACTIONS.DELETE, id, actor, {
      name: charter.name,
    });
  }

  /** 手动触发一次巡检（走定时同一执行器，`triggerSource='manual'`）。 */
  async trigger(id: string, actor: DutyActor) {
    const outcome = await this.runner.runCharter(id, "manual", actor);
    await this.writeAudit(DUTY_AUDIT_ACTIONS.RUN, id, actor, {
      claimed: outcome.claimed,
      runId: outcome.run?.id ?? null,
      status: outcome.run?.status ?? null,
    });
    return outcome;
  }

  // ── 校验 ─────────────────────────────────────────────────────────────────────

  private async assertEmployeeExists(employeeId: string): Promise<void> {
    const rows = (await this.dataSource.query(
      `SELECT id FROM employee WHERE id = $1`,
      [employeeId],
    )) as Array<{ id: string }>;
    if (rows.length === 0) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_EMPLOYEE_NOT_FOUND", {
        employeeId,
      });
    }
  }

  private assertActionConfigValid(config: unknown): void {
    const candidate = config as {
      actionType?: string;
      target?: { skillKey?: string };
    };
    if (!candidate || typeof candidate !== "object" || !candidate.actionType) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_INVALID_ACTION_TYPE");
    }
    if (!DUTY_ACTION_TYPES.includes(candidate.actionType as never)) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_INVALID_ACTION_TYPE", {
        actionType: candidate.actionType,
      });
    }
    if (candidate.actionType === "run_skill") {
      const skillKey = (candidate.target?.skillKey ?? "").trim();
      if (!skillKey) {
        throw new EmployeeDutyError("EMPLOYEE_DUTY_SKILL_TARGET_MISSING");
      }
    }
  }

  private assertScopeRefValid(
    scopeType: string,
    scopeRef?: string | null,
  ): void {
    if (scopeType !== "global_readonly" && !scopeRef?.trim()) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_SCOPE_REF_REQUIRED", {
        scopeType,
      });
    }
  }

  /**
   * 校验并规范化零 token 预检门控配置（仅管理员端点可达）：
   * - `http_health` 强制执行 `assertSafeHttpUrl` 防 SSRF（拦截回环/元数据/非 HTTP 协议）；
   * - `backlog_threshold` 校验非负整数上限。
   */
  private async validateAndNormalizePrecheckConfig(
    raw?: DutyPrecheckConfig | null,
  ): Promise<DutyPrecheckConfig | null> {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "object" || !DUTY_PRECHECK_KINDS.includes(raw.kind)) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_INVALID_PRECHECK_CONFIG", {
        kind: (raw as { kind?: unknown })?.kind,
      });
    }

    if (raw.timeoutMs !== undefined) {
      if (
        typeof raw.timeoutMs !== "number" ||
        !Number.isInteger(raw.timeoutMs) ||
        raw.timeoutMs < DUTY_PRECHECK_MIN_TIMEOUT_MS ||
        raw.timeoutMs > DUTY_PRECHECK_MAX_TIMEOUT_MS
      ) {
        throw new EmployeeDutyError("EMPLOYEE_DUTY_INVALID_PRECHECK_CONFIG", {
          timeoutMs: raw.timeoutMs,
        });
      }
    }

    if (raw.kind === "http_health") {
      const url = typeof raw.url === "string" ? raw.url.trim() : "";
      if (!url || url.length > 500) {
        throw new EmployeeDutyError("EMPLOYEE_DUTY_PRECHECK_URL_REQUIRED");
      }
      const allowPrivateNetwork =
        this.config?.get<boolean>("eventWebhook.allowPrivateNetwork") === true;
      await assertSafeHttpUrl(url, { allowPrivateNetwork });
      return {
        kind: "http_health",
        url,
        ...(raw.timeoutMs !== undefined ? { timeoutMs: raw.timeoutMs } : {}),
      };
    }

    // backlog_threshold
    if (
      raw.maxBacklog !== undefined &&
      (typeof raw.maxBacklog !== "number" ||
        !Number.isInteger(raw.maxBacklog) ||
        raw.maxBacklog < 0)
    ) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_INVALID_PRECHECK_CONFIG", {
        maxBacklog: raw.maxBacklog,
      });
    }
    return {
      kind: "backlog_threshold",
      maxBacklog: raw.maxBacklog ?? 0,
    };
  }

  // ── 内部工具 ────────────────────────────────────────────────────────────────

  private async requireCharter(id: string): Promise<EmployeeDutyCharter> {
    const charter = await this.charterRepo.findOne({ where: { id } });
    if (!charter) {
      throw new EmployeeDutyError("EMPLOYEE_DUTY_CHARTER_NOT_FOUND", { id });
    }
    return charter;
  }

  private async writeAudit(
    action: string,
    resourceId: string,
    actor: DutyActor,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor.id,
        username: actor.username,
        action,
        resource: "employee_duty_charter",
        resourceId,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `audit write failed (fail-open): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private toView(charter: EmployeeDutyCharter) {
    return {
      id: charter.id,
      name: charter.name,
      employeeId: charter.employeeId,
      scopeType: charter.scopeType,
      scopeRef: charter.scopeRef,
      intervalMinutes: charter.intervalMinutes,
      triggerConditions: charter.triggerConditions,
      actionConfig: charter.actionConfig,
      cooldownMinutes: charter.cooldownMinutes,
      maxRunsPerHour: charter.maxRunsPerHour,
      budgetQuotaLimit: charter.budgetQuotaLimit,
      maxWorkItemsPerRound:
        typeof charter.maxWorkItemsPerRound === "number"
          ? charter.maxWorkItemsPerRound
          : DUTY_DEFAULT_MAX_WORK_ITEMS_PER_ROUND,
      quietReplyEnabled: charter.quietReplyEnabled === true,
      precheckConfig: charter.precheckConfig ?? null,
      consecutiveNoopRuns: charter.consecutiveNoopRuns ?? 0,
      noopStepdownThreshold:
        typeof charter.noopStepdownThreshold === "number"
          ? charter.noopStepdownThreshold
          : DUTY_DEFAULT_NOOP_STEPDOWN_THRESHOLD,
      lastEffectiveness: charter.lastEffectiveness ?? null,
      enabled: charter.enabled,
      version: charter.version,
      lastRunAt: charter.lastRunAt,
      createdBy: charter.createdBy,
      updatedBy: charter.updatedBy,
      createdAt: charter.createdAt,
      updatedAt: charter.updatedAt,
    };
  }

  private runView(run: EmployeeDutyRun) {
    return {
      id: run.id,
      charterId: run.charterId,
      status: run.status,
      triggerSource: run.triggerSource,
      matchedCount: run.matchedCount,
      summary: run.summary,
      unitUsage: run.unitUsage,
      error: run.error,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      createdAt: run.createdAt,
    };
  }
}
