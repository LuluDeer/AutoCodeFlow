import { Injectable, Logger, Optional } from "@nestjs/common";
import { getEnvVar } from "../../../config/env";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, type FindOptionsWhere } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { employeeBudgetRejectionParams } from "../../../common/errors/budget-rejection";
import { isBudgetExhaustedError } from "../../../common/errors/error-code-guards";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  clampPage,
  clampPageSize,
} from "../../../common/utils/pagination-bounds.util";
import { AuditService } from "../../audit/audit.service";
import { UserNotificationService } from "../../user-notification/user-notification.service";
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
import {
  BUDGET_BREAKER_NOTIFICATION_KIND,
  BUDGET_BREAKER_NOTIFICATION_SEVERITY,
  BUDGET_BREAKER_THRESHOLD,
  BUDGET_FAILURE_MARKER,
  BUDGET_GATE_DENY_REASON,
  BUDGET_STREAK_RESET_SKIP_REASON,
  budgetGateDenialSummary,
  budgetPausedReason,
  buildBudgetBreakerNotice,
  judgeBudgetBreakerStreak,
  judgeBudgetGate,
  markBudgetFailureSummary,
  type BudgetGateVerdict,
} from "./employee-trigger-budget-breaker.util";
import { EmployeeBudgetService } from "../budget/employee-budget.service";

/** 熔断失败次数阈值缺省值（环境变量可覆盖）。 */
const DEFAULT_FAILURE_THRESHOLD = 3;
/** 失败摘要落库截断长度（不含堆栈、不含密钥）。 */
const ERROR_SUMMARY_MAX = 500;
/** 产出摘要落库截断长度。 */
const SUMMARY_TEXT_MAX = 500;

/** 自动暂停审计动作（与 `employee.trigger.enable/disable/run` 同资源口径）。 */
const AUTO_PAUSE_AUDIT_ACTION = "employee.trigger.auto_paused";
/** 预算耗尽熔断的审计动作（同一资源口径，单独一条便于按动作筛「为什么停的」）。 */
const BUDGET_BREAKER_AUDIT_ACTION = "employee.trigger.budget_breaker";
const EMPLOYEE_AUDIT_RESOURCE = "employee";

/**
 * 站内信收件人：员工**创建者**的 `users.id`。
 *
 * `employee.created_by` 存的是用户名（varchar 64），不是 id，所以按 username 反查
 * 一次；查不到（机器面创建 / 该用户已停用）就不发——宁可少一条通知，也不把
 * 「谁该充值」错投给无关用户。
 */
const SELECT_OWNER_USER_ID_SQL = `
  SELECT "id" FROM "users"
   WHERE "username" = $1 AND "isActive" = true
   LIMIT 1
`;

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
    // W40-7：站内信旁路。@Optional 保证单测 / 裁剪装配（未装通知模块）时与 HEAD
    // 逐字一致——熔断照样停触发器，只是没有收件箱那一行。
    @Optional()
    private readonly notifications: UserNotificationService | null = null,
    // W40-7：预算账本只读旁路（守卫「这次值守该不该发起」）。用现成的
    // EmployeeBudgetService.list 而不是自己写一条 SQL：可用额度必须与账本同口径，
    // 两套算法就会出现「账本说有钱、闸说没钱」。@Optional 让裁剪装配退回今天的行为。
    @Optional()
    private readonly budget: EmployeeBudgetService | null = null,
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

  /**
   * 失败分类：预算耗尽在摘要前加**稳定标记**，其余错误摘要与 HEAD 逐字一致。
   *
   * 两个 catch 点（cron 扫描 / 手动 run-now）必须走这同一个口子，否则「熔断计数
   * 认不认得出这条失败」会随调用方漂移。
   */
  classifyFailure(err: unknown): {
    errorSummary: string;
    budgetExhausted: boolean;
  } {
    const summary = this.sanitizeError(err);
    const budgetExhausted = isBudgetExhaustedError(err);
    return {
      errorSummary: budgetExhausted
        ? markBudgetFailureSummary(summary)
        : summary,
      budgetExhausted,
    };
  }

  /**
   * W40-7 · X-17：预算耗尽熔断。
   *
   * 判据：「该员工最近 `BUDGET_BREAKER_THRESHOLD` 条触发记录全是带预算标记的
   * failed」（见 util 的 `judgeBudgetBreakerStreak`）——不加列、不加迁移，也不
   * 造 Redis 计数键。
   *
   * 动作：条件写停用该员工**仍启用**的全部触发器（预算按员工记账，剩下的触发器
   * 下一拍照样撞同一堵墙）+ 一条审计 + 一条站内信。
   *
   * 幂等：第二次进来已经没有 `enabled = true` 的行 ⇒ affected=0 ⇒ 不写审计、
   * 不再发信。「只对仍 enabled 的行动手」同时保证了不覆盖人工停用（人工停用的行
   * 本来就是 false，既不参与停用也不产生通知）。
   *
   * 失败语义：本方法自己吞掉所有异常（含站内信写失败），只 warn。调用方原本要抛的
   * 409 / 原错误一个字都不改——处置链是旁路，不许把主链搅出新的失败。
   *
   * 不做自动恢复：充值后由人走 `POST /employees/:id/triggers/:triggerId/enable`
   * （该端点已在 R40-S2 里清零熔断记账）。
   */
  async registerBudgetBreaker(trigger: EmployeeTrigger): Promise<void> {
    try {
      const rows = await this.runRepo.find({
        where: { employeeId: trigger.employeeId },
        order: { createdAt: "DESC", id: "DESC" },
        take: BUDGET_BREAKER_THRESHOLD,
      });
      const verdict = judgeBudgetBreakerStreak(rows);
      if (!verdict.tripped) return;

      const reason = budgetPausedReason(verdict.consecutive, verdict.threshold);
      const pause = await this.triggerRepo.update(
        { employeeId: trigger.employeeId, enabled: true },
        { enabled: false, autoPausedReason: reason },
      );
      const disabledTriggers = pause.affected ?? 0;
      if (disabledTriggers === 0) {
        // 已经停过（上一拍熔断 / 人工停用 / 并发）：不重复通知，这就是「幂等」。
        this.logger.debug(
          `budget breaker for employee ${trigger.employeeId}: already stopped, no duplicate notice`,
        );
        return;
      }

      trigger.enabled = false;
      trigger.autoPausedReason = reason;

      this.logger.warn(
        `budget breaker tripped: employee ${trigger.employeeId} hit ` +
          `${BUDGET_BREAKER_THRESHOLD} consecutive ` +
          `${BUDGET_FAILURE_MARKER} failures; disabled ` +
          `${disabledTriggers} trigger(s)`,
      );

      await this.writeBudgetBreakerAudit(trigger, verdict, disabledTriggers);
      await this.notifyBudgetBreaker(trigger, verdict, disabledTriggers);
    } catch (err: unknown) {
      // 处置链旁路：任何失败都只 warn，绝不改变调用方要抛的原始错误。
      this.logger.warn(
        `employee trigger ${trigger.id} budget breaker failed (fail-open): ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /**
   * W40-7 · X-17：值守侧预算闸——**真实拒绝点**。
   *
   * ## 为什么闸必须在触发侧（而不是只靠 catch 认异常）
   * `EmployeeRunService.execute` 不注入也不调用任何预算 / 编排服务，它抛不出
   * `EMPLOYEE_BUDGET_EXHAUSTED`；只靠「catch 里认异常」的熔断在生产恒为死码。
   * 闸放在这里是因为只有这一层同时握着员工 id 与本次 run 记录 id：判出「没钱」能
   * 当场把标记写进本次记录并直接调熔断，不依赖异常是否冒到调用方的 catch。
   *
   * ## 语义三条
   *  · 只读账本，不预留、不写预算行（值守今天不做预算预留，本闸只做准入）；
   *  · 没有生效分配 / 读账本失败 ⇒ 放行（fail-open：绝不因为一次查询把调度停掉，
   *    也不改变今天「无预算员工照跑」的行为）；
   *  · 判出没钱 ⇒ 先落 failed 记录（熔断判据读的就是这些记录）→ 再熔断 → 最后抛
   *    409。调用方 catch 里那套接线保留为兜底：第二次进来时熔断已无 enabled 行，
   *    幂等，不重复通知。
   *
   * 拒绝形状复用既有 `EMPLOYEE_BUDGET_EXHAUSTED`(409)：不新增错误码表条目
   * （归一参数见 `budget-rejection`：`scope=employee` 指向真正判出没钱的层，
   * 运维不用去查一个无关的分配行）。
   */
  async guardBudget(
    trigger: EmployeeTrigger,
    runId: string | null,
  ): Promise<void> {
    const { verdict, availableRu } = await this.readEmployeeBudget(
      trigger.employeeId,
    );
    if (verdict !== "exhausted") return;

    if (runId !== null) {
      try {
        await this.finishRun(runId, {
          status: "failed",
          errorSummary: markBudgetFailureSummary(
            budgetGateDenialSummary(availableRu),
          ),
          endedAt: new Date(),
        });
      } catch (err: unknown) {
        // 记账失败不改变拒绝本身：钱确实不够，放行才是错的。
        this.logger.warn(
          `employee trigger ${trigger.id} budget denial record failed: ` +
            (err instanceof Error ? err.message : String(err)),
        );
      }
    }

    // 直接调熔断（而非等异常冒到 catch）：判据只看已落库记录，此刻记录已在上面写好。
    await this.registerBudgetBreaker(trigger);

    throw new AppError(
      ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED,
      employeeBudgetRejectionParams({
        scope: "employee",
        scopeId: trigger.employeeId,
        availableRu: availableRu ?? 0,
        requestedRu: 0,
        reason: BUDGET_GATE_DENY_REASON,
      }),
    );
  }

  /**
   * 读「该员工此刻该不该发起」：只看员工层生效分配的可用额度（口径见 util 的
   * `judgeBudgetGate`）。任何读取异常都退回 `no_allocation`（放行）并 warn——
   * 这是旁路判定，不许把一次查询失败升级成调度停摆。
   */
  private async readEmployeeBudget(
    employeeId: string,
  ): Promise<{ verdict: BudgetGateVerdict; availableRu: number | null }> {
    if (!this.budget) return { verdict: "no_allocation", availableRu: null };
    try {
      const allocations = await this.budget.list({
        scope: "employee",
        scopeId: employeeId,
        active: true,
        pageSize: 1,
      });
      const availableRu = allocations.data[0]?.availableRu ?? null;
      return { verdict: judgeBudgetGate(availableRu), availableRu };
    } catch (err: unknown) {
      this.logger.warn(
        `budget gate read failed for employee ${employeeId} (fail-open): ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return { verdict: "no_allocation", availableRu: null };
    }
  }

  /**
   * 人工重新启用时清空预算 streak（不作证的话，启用后一条旧失败就能再停机）。
   *
   * 只在「判据真的会看到连续预算失败」时写那一行记录，平时启用不留噪音。为什么
   * 不会误伤别的停机原因：判据只数**带预算标记**的 failed 行，通用失败计数在
   * `employee_trigger.consecutiveFailures`（由既有的 enable 更新清零），两条链互不
   * 读对方的证据；人工停用 / 通用熔断的 `autoPausedReason` 也不在这里被改写。
   */
  async resetBudgetStreak(trigger: EmployeeTrigger): Promise<void> {
    try {
      const rows = await this.runRepo.find({
        where: { employeeId: trigger.employeeId },
        order: { createdAt: "DESC", id: "DESC" },
        take: BUDGET_BREAKER_THRESHOLD,
      });
      if (judgeBudgetBreakerStreak(rows).consecutive === 0) return;
      await this.recordAttempt({
        triggerId: trigger.id,
        employeeId: trigger.employeeId,
        source: "manual",
        status: "skipped",
        skipReason: BUDGET_STREAK_RESET_SKIP_REASON,
      });
    } catch (err: unknown) {
      // 旁路：清不了 streak 也不该让启用失败（下一拍最多再停一次，人工可再启用）。
      this.logger.warn(
        `budget streak reset failed for employee ${trigger.employeeId}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /** best-effort 熔断审计：失败只 warn，不回滚已提交的停用写。 */
  private async writeBudgetBreakerAudit(
    trigger: EmployeeTrigger,
    verdict: { consecutive: number; threshold: number },
    disabledTriggers: number,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action: BUDGET_BREAKER_AUDIT_ACTION,
        resource: EMPLOYEE_AUDIT_RESOURCE,
        resourceId: trigger.employeeId,
        detail: {
          employeeId: trigger.employeeId,
          triggerId: trigger.id,
          consecutiveFailures: verdict.consecutive,
          threshold: verdict.threshold,
          disabledTriggers,
          reason: budgetPausedReason(verdict.consecutive, verdict.threshold),
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${BUDGET_BREAKER_AUDIT_ACTION}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /** best-effort 站内信：一条，收件人是员工创建者；失败只 warn。 */
  private async notifyBudgetBreaker(
    trigger: EmployeeTrigger,
    verdict: { consecutive: number; threshold: number },
    disabledTriggers: number,
  ): Promise<void> {
    if (!this.notifications) return;

    let employee: Employee | null = null;
    try {
      employee = await this.employeeRepo.findOne({
        where: { id: trigger.employeeId },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `budget breaker employee lookup failed (${trigger.employeeId}): ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }

    const userId = await this.resolveOwnerUserId(employee?.createdBy ?? null);
    if (userId === null) {
      this.logger.warn(
        `budget breaker notice skipped for employee ${trigger.employeeId}: ` +
          "no resolvable owner user (employee.created_by empty or user missing)",
      );
      return;
    }

    const notice = buildBudgetBreakerNotice({
      employeeId: trigger.employeeId,
      employeeName: employee?.name ?? null,
      consecutive: verdict.consecutive,
      threshold: verdict.threshold,
      disabledTriggers,
    });
    try {
      await this.notifications.create({
        userId,
        kind: BUDGET_BREAKER_NOTIFICATION_KIND,
        severity: BUDGET_BREAKER_NOTIFICATION_SEVERITY,
        summary: notice.title,
        payload: { ...notice.payload, body: notice.body },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `budget breaker notice failed for employee ${trigger.employeeId}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /** 用户名 → `users.id`（空 / 查不到 / 查询失败都返回 null，不抛）。 */
  private async resolveOwnerUserId(
    createdBy: string | null | undefined,
  ): Promise<number | null> {
    const username = (createdBy ?? "").trim();
    if (!username) return null;
    try {
      const rows = (await this.employeeRepo.manager.query(
        SELECT_OWNER_USER_ID_SQL,
        [username],
      )) as Array<{ id: number | string }>;
      const id = Number(rows[0]?.id);
      return Number.isInteger(id) && id > 0 ? id : null;
    } catch (err: unknown) {
      this.logger.warn(
        `budget breaker owner lookup failed for username "${username}": ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return null;
    }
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
