import { Injectable, Logger, Optional } from "@nestjs/common";
import { getEnvVar } from "../../../config/env";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, type FindOptionsWhere } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  clampPage,
  clampPageSize,
} from "../../../common/utils/pagination-bounds.util";
import { AuditService } from "../../audit/audit.service";
import { Employee } from "../entities/employee.entity";
import { EmployeeTrigger } from "../entities/employee-trigger.entity";
import {
  EmployeeTriggerRun,
  type TriggerRunSource,
  type TriggerRunStatus,
} from "../entities/employee-trigger-run.entity";
import type {
  TriggerRunListResponseDto,
  TriggerRunItemDto,
} from "../dto/employee-trigger-run.dto";

/** 熔断失败次数阈值缺省值（环境变量可覆盖）。 */
const DEFAULT_FAILURE_THRESHOLD = 3;
/** 失败摘要落库截断长度（不含堆栈、不含密钥）。 */
const ERROR_SUMMARY_MAX = 500;
/** 产出摘要落库截断长度。 */
const SUMMARY_TEXT_MAX = 500;

/** 自动暂停审计动作（与 `employee.trigger.enable/disable/run` 同资源口径）。 */
const AUTO_PAUSE_AUDIT_ACTION = "employee.trigger.auto_paused";
const EMPLOYEE_AUDIT_RESOURCE = "employee";

/** 运行记录落行/收口时的补丁字段。 */
interface FinishPatch {
  status: TriggerRunStatus;
  skipReason?: string | null;
  resultRef?: string | null;
  errorSummary?: string | null;
  summaryText?: string | null;
  endedAt: Date;
}

/**
 * R40-S2：值守运行记录留痕 + 失败熔断。
 *
 * ## 边界
 *
 *  · 本表只记「触发尝试」，不复制执行器 / 队列重试逻辑；失败重试仍走既有任务链路。
 *  · 熔断只翻转 `enabled` 与原因字段，不删 trigger 定义；恢复走既有 `enable` 端点
 *    （该端点已在本切片补清计数与暂停原因）。
 *  · 所有写库 / 审计路径对主链 fail-open：记录失败只 warn，不回灌、不阻断原触发
 *    与执行（调用侧仍会再包一层 try/catch）。
 */
@Injectable()
export class EmployeeTriggerRunService {
  private readonly logger = new Logger(EmployeeTriggerRunService.name);

  constructor(
    @InjectRepository(EmployeeTriggerRun)
    private readonly runRepo: Repository<EmployeeTriggerRun>,
    @InjectRepository(EmployeeTrigger)
    private readonly triggerRepo: Repository<EmployeeTrigger>,
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 熔断阈值：环境变量 `EMPLOYEE_TRIGGER_FAILURE_THRESHOLD`，非法值回落缺省 3。 */
  private failureThreshold(): number {
    const raw = getEnvVar("EMPLOYEE_TRIGGER_FAILURE_THRESHOLD");
    const parsed = raw == null ? NaN : Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0
      ? parsed
      : DEFAULT_FAILURE_THRESHOLD;
  }

  /** 发起一次尝试：落 `running` 行并返回实体（多副本并发下每次尝试各落一行，不去重）。 */
  async startRun(opts: {
    triggerId: string;
    employeeId: string;
    source: TriggerRunSource;
  }): Promise<EmployeeTriggerRun> {
    const row = this.runRepo.create({
      triggerId: opts.triggerId,
      employeeId: opts.employeeId,
      triggerSource: opts.source,
      status: "running",
      skipReason: null,
      startedAt: new Date(),
      endedAt: null,
      durationMs: null,
      resultRef: null,
      errorSummary: null,
      summaryText: null,
    });
    return this.runRepo.save(row);
  }

  /** 收口一次尝试：写终态 / 关联 / 摘要 / 耗时。 */
  async finishRun(runId: string, patch: FinishPatch): Promise<void> {
    const startedAt = (await this.runRepo.findOne({ where: { id: runId } }))
      ?.startedAt;
    const durationMs = startedAt
      ? Math.max(0, patch.endedAt.getTime() - startedAt.getTime())
      : null;
    await this.runRepo.update(runId, {
      status: patch.status,
      skipReason: patch.skipReason ?? null,
      resultRef: patch.resultRef ?? null,
      errorSummary: patch.errorSummary ?? null,
      summaryText: patch.summaryText ?? null,
      endedAt: patch.endedAt,
      durationMs,
    });
  }

  /** 一次性落行（前置条件跳过等无需经过 running 态的尝试）。 */
  async recordAttempt(opts: {
    triggerId: string;
    employeeId: string;
    source: TriggerRunSource;
    status: TriggerRunStatus;
    skipReason?: string | null;
    resultRef?: string | null;
    errorSummary?: string | null;
    summaryText?: string | null;
  }): Promise<EmployeeTriggerRun> {
    const startedAt = new Date();
    const row = this.runRepo.create({
      triggerId: opts.triggerId,
      employeeId: opts.employeeId,
      triggerSource: opts.source,
      status: opts.status,
      skipReason: opts.skipReason ?? null,
      startedAt,
      endedAt: startedAt,
      durationMs: 0,
      resultRef: opts.resultRef ?? null,
      errorSummary: opts.errorSummary ?? null,
      summaryText: opts.summaryText ?? null,
    });
    return this.runRepo.save(row);
  }

  /**
   * 失败记账：原子 +1 连续失败计数；达到阈值时条件写 `enabled=false` + 暂停原因。
   * 只在该行仍 `enabled=true` 时翻转，避免覆盖人工停用 / 人工操作。
   */
  async registerFailure(
    trigger: EmployeeTrigger,
    _errorSummary: string,
  ): Promise<void> {
    await this.triggerRepo
      .createQueryBuilder()
      .update(EmployeeTrigger)
      .set({
        consecutiveFailures: () => '"consecutiveFailures" + 1',
        lastFailureAt: () => "now()",
      })
      .where("id = :id", { id: trigger.id })
      .execute();

    const fresh = await this.triggerRepo.findOne({ where: { id: trigger.id } });
    if (!fresh) return;
    const count = fresh.consecutiveFailures ?? 0;
    const threshold = this.failureThreshold();

    if (count < threshold) return;

    const reason = `连续失败 ${count} 次，达到熔断阈值 ${threshold}，已自动暂停`;
    const pause = await this.triggerRepo
      .createQueryBuilder()
      .update(EmployeeTrigger)
      .set({ enabled: false, autoPausedReason: reason })
      .where("id = :id AND enabled = true", { id: trigger.id })
      .execute();

    trigger.consecutiveFailures = count;
    trigger.enabled = false;
    trigger.autoPausedReason = reason;

    if ((pause.affected ?? 0) > 0) {
      await this.writeAutoPauseAudit(trigger, count, threshold, reason);
    }
  }

  /** 成功记账：连续失败归 0，清失败时刻与暂停原因。 */
  async registerSuccess(trigger: EmployeeTrigger): Promise<void> {
    // adr-026-exempt: 成功执行健康计数器清零（连续失败次数归零与清暂停标记），非业务状态机条件迁移
    await this.triggerRepo.update(
      { id: trigger.id },
      {
        consecutiveFailures: 0,
        lastFailureAt: null,
        autoPausedReason: null,
      },
    );
    trigger.consecutiveFailures = 0;
    trigger.lastFailureAt = null;
    trigger.autoPausedReason = null;
  }

  /** 列表：校验员工 → 校验触发器 → 分页 + 状态筛选（按 startedAt DESC）。 */
  async listRuns(
    employeeId: string,
    triggerId: string,
    opts: { page?: unknown; pageSize?: unknown; status?: string },
  ): Promise<TriggerRunListResponseDto> {
    await this.requireEmployee(employeeId);
    await this.requireTrigger(employeeId, triggerId);

    const page = clampPage(opts.page);
    const pageSize = clampPageSize(opts.pageSize);
    const where: FindOptionsWhere<EmployeeTriggerRun> = {
      triggerId,
      employeeId,
    };
    if (opts.status) where.status = opts.status as TriggerRunStatus;

    const [rows, total] = await this.runRepo.findAndCount({
      where,
      order: { startedAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    return {
      data: rows.map(toTriggerRunItemDto),
      total,
      page,
      pageSize,
    };
  }

  /** 单条详情；不存在 404 `TRIGGER_RUN_NOT_FOUND`。 */
  async getRun(id: string): Promise<TriggerRunItemDto> {
    const row = await this.runRepo.findOne({ where: { id } });
    if (!row) {
      throw new AppError(ErrorCode.TRIGGER_RUN_NOT_FOUND, { id });
    }
    return toTriggerRunItemDto(row);
  }

  /** 失败摘要：抽 message、去堆栈行、截断脱敏（调用侧不应把密钥 / 堆栈落库）。 */
  sanitizeError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    const firstLine =
      raw.split(/\r?\n/).find((l) => l.trim().length > 0) ?? raw;
    return this.truncate(firstLine, ERROR_SUMMARY_MAX);
  }

  /** 产出摘要截断（前 500 字）；空值返回 null。 */
  truncateSummary(text: string | null | undefined): string | null {
    if (!text || !text.trim()) return null;
    return this.truncate(text.trim(), SUMMARY_TEXT_MAX);
  }

  private truncate(value: string, max: number): string {
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
  }

  private async requireEmployee(employeeId: string): Promise<void> {
    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
  }

  private async requireTrigger(
    employeeId: string,
    triggerId: string,
  ): Promise<void> {
    const trigger = await this.triggerRepo.findOne({
      where: { id: triggerId, employeeId },
    });
    if (!trigger) {
      throw new AppError(ErrorCode.EMPLOYEE_TRIGGER_NOT_FOUND, {
        employeeId,
        triggerId,
      });
    }
  }

  /** best-effort 自动暂停审计：失败只 warn，不回滚熔断写、不阻断主链。 */
  private async writeAutoPauseAudit(
    trigger: EmployeeTrigger,
    count: number,
    threshold: number,
    reason: string,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action: AUTO_PAUSE_AUDIT_ACTION,
        resource: EMPLOYEE_AUDIT_RESOURCE,
        resourceId: trigger.employeeId,
        detail: {
          employeeId: trigger.employeeId,
          triggerId: trigger.id,
          consecutiveFailures: count,
          threshold,
          reason,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${AUTO_PAUSE_AUDIT_ACTION}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}

/** 实体 → 响应 DTO（字段名与投影逐字一致）。 */
function toTriggerRunItemDto(row: EmployeeTriggerRun): TriggerRunItemDto {
  return {
    id: row.id,
    triggerId: row.triggerId,
    employeeId: row.employeeId,
    triggerSource: row.triggerSource,
    status: row.status,
    skipReason: row.skipReason ?? null,
    startedAt: row.startedAt,
    endedAt: row.endedAt ?? null,
    durationMs: row.durationMs ?? null,
    resultRef: row.resultRef ?? null,
    errorSummary: row.errorSummary ?? null,
    summaryText: row.summaryText ?? null,
  };
}
