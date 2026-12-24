import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AuditService } from "../audit/audit.service";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import {
  DUTY_ACTION_TYPES,
  DUTY_DEFAULT_COOLDOWN_MINUTES,
  DUTY_DEFAULT_MAX_RUNS_PER_HOUR,
} from "./employee-duty.constants";
import { EmployeeDutyCharter } from "./entities/employee-duty-charter.entity";
import { EmployeeDutyRun } from "./entities/employee-duty-run.entity";
import { EmployeeDutyError } from "./employee-duty.errors";
import { EmployeeDutyRunnerService } from "./employee-duty-runner.service";
import {
  CreateEmployeeDutyCharterDto,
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

  // ── 写面 ────────────────────────────────────────────────────────────────────

  /** 创建 charter；校验归属员工存在、动作策略合法、范围引用完整。 */
  async create(dto: CreateEmployeeDutyCharterDto, actor: DutyActor) {
    await this.assertEmployeeExists(dto.employeeId);
    this.assertActionConfigValid(dto.actionConfig);
    this.assertScopeRefValid(dto.scopeType, dto.scopeRef);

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
