import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, In, LessThanOrEqual, Repository } from "typeorm";
import { Cron } from "@nestjs/schedule";

import { guardedCron } from "../../../common/utils/cron-guard.util";
import { computeNextCronFirePoint } from "../../task/fire-point.util";
import { computeMissedPeriods } from "./missed-periods.util";
import { SchedulerService } from "../../scheduler/scheduler.service";
import { Employee } from "../entities/employee.entity";
import { EmployeeVersion } from "../entities/employee-version.entity";
import { EmployeeTrigger } from "../entities/employee-trigger.entity";
import { EmployeeRunService } from "./employee-run.service";
import { EmployeeTriggerRunService } from "./employee-trigger-run.service";

/** 单次扫描上限：积压时一轮最多拾取 50 条，防止打爆队列（任务书 §3.5）。 */
const SCAN_LIMIT = 50;

/**
 * 切片 B：员工触发器同步 + 定时扫描器。
 *
 * ## 两条硬纪律（沿用 AgentTriggerService）
 *
 * ① **扫描型 tick 仅 leader 执行**：复用 `SchedulerService.getStats().isLeader`，
 *    不另造分布式锁；读不到状态时保守跳过。
 * ② **cron 体必须经 `guardedCron` 包裹**：@nestjs/schedule 不 await 回调，
 *    未捕获异常会变 unhandledRejection → 整实例退出。
 *
 * 发布同步（任务书 §3.5）：旧触发器全置 `enabled=false`（不删，保留审计痕迹）；
 * 按新版本 `trigger_config` 插入新行，`next_run_at` 用 cron 表达式算下一次落点。
 */
@Injectable()
export class EmployeeTriggerService {
  private readonly logger = new Logger(EmployeeTriggerService.name);

  constructor(
    @InjectRepository(EmployeeTrigger)
    private readonly triggerRepo: Repository<EmployeeTrigger>,
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    private readonly runService: EmployeeRunService,
    private readonly scheduler: SchedulerService,
    private readonly triggerRuns: EmployeeTriggerRunService,
  ) {}

  /** 已跳过（员工非 published）触发器的去重集合：按 trigger id 只 warn 一次，避免每分钟刷屏。 */
  private readonly skippedNonPublished = new Set<string>();

  /**
   * 发布版本后同步触发器：停用旧行 → 按新版本配置插入新行。
   *
   * 由 EmployeeVersionService.publishVersion 在状态切换之后、审计之前调用。
   *
   * @param manager 可选事务管理器：发布路径在显式事务内调用时传入，事务内读写
   *   走 manager 的仓储（参与同一事务、随其提交/回滚）；不传时回落到本服务自己
   *   的池仓储，行为与既有无事务路径一致。只有一份同步逻辑，不按 manager 分叉。
   */
  async syncTriggers(
    employee: Employee,
    version: EmployeeVersion,
    manager?: EntityManager,
  ): Promise<void> {
    const triggerRepo = manager
      ? manager.getRepository(EmployeeTrigger)
      : this.triggerRepo;

    await triggerRepo.update({ employeeId: employee.id }, { enabled: false });

    const configs = version.triggerConfig ?? [];
    for (const cfg of configs) {
      const nextRunAt = computeNextCronFirePoint(cfg.expression, cfg.timezone);
      const row = triggerRepo.create({
        employeeId: employee.id,
        employeeVersionId: version.id,
        kind: cfg.kind,
        cronExpression: cfg.expression,
        timezone: cfg.timezone || "Asia/Shanghai",
        params: cfg.params ?? {},
        enabled: true,
        nextRunAt,
        lastRunAt: null,
      });
      await triggerRepo.save(row);

      if (nextRunAt == null) {
        this.logger.warn(
          `trigger for employee ${employee.id} has unparseable cron ` +
            `"${cfg.expression}" (next_run_at=NULL, scanner will not pick it up)`,
        );
      }
    }
  }

  /** 每分钟扫描到期触发器；leader 门禁 + guardedCron 异常闸。 */
  @Cron("* * * * *")
  async scanDue(): Promise<void> {
    // ARCH-31 / 多副本纪律：@Cron 方法体本身必须有可识别的 leader 门禁。
    // scanDueBody 里还有一道同样的门禁（防御层），两处都保留。
    if (!this.isLeader()) {
      this.logger.debug(
        "employee trigger scanDue skipped: not the scheduler leader",
      );
      return;
    }
    await guardedCron("employee.trigger.scanDue", this.logger, () =>
      this.scanDueBody(),
    );
  }

  /** scanDue 的函数体（与 @Cron 方法分开：可测 + 被异常闸包裹）。 */
  private async scanDueBody(): Promise<void> {
    if (!this.isLeader()) {
      this.logger.debug(
        "employee trigger scanDue skipped: not the scheduler leader",
      );
      return;
    }

    const now = new Date();
    const due = await this.triggerRepo.find({
      where: { enabled: true, nextRunAt: LessThanOrEqual(now) },
      order: { nextRunAt: "ASC" },
      take: SCAN_LIMIT,
    });

    // 防御层：批量关联员工状态，跳过 archived/draft/缺失员工的触发器（扫描侧第一兜）。
    const employeeIds = [...new Set(due.map((t) => t.employeeId))];
    const employees = employeeIds.length
      ? await this.employeeRepo.find({ where: { id: In(employeeIds) } })
      : [];
    const employeeById = new Map(employees.map((e) => [e.id, e]));

    for (const trigger of due) {
      if (
        trigger.nextRunAt == null ||
        trigger.nextRunAt.getTime() > now.getTime()
      ) {
        continue;
      }

      const employee = employeeById.get(trigger.employeeId);
      if (!employee || employee.status !== "published") {
        const skipReason = employee
          ? `employee_status_${employee.status}`
          : "employee_missing";
        await this.safeRecordSkipped(trigger, "cron", skipReason);
        this.warnSkippedNonPublished(trigger, employee?.status ?? "missing");
        await this.advanceNextRunAt(trigger);
        continue;
      }

      await this.processTrigger(trigger, now);
    }
  }

  /** 员工非 published 的去重 warn：同一触发器只记一次，避免每分钟重复刷屏。 */
  private warnSkippedNonPublished(
    trigger: EmployeeTrigger,
    status: string,
  ): void {
    if (this.skippedNonPublished.has(trigger.id)) return;
    this.skippedNonPublished.add(trigger.id);
    this.logger.warn(
      `employee trigger ${trigger.id} skip: employee ${trigger.employeeId} ` +
        `status=${status} (not published; not scheduling)`,
    );
  }

  /** 推进到下一个 cron 落点（不写 last_run_at：本次未发起执行）。 */
  private async advanceNextRunAt(trigger: EmployeeTrigger): Promise<void> {
    const nextRunAt = computeNextCronFirePoint(
      trigger.cronExpression,
      trigger.timezone,
    );
    // ADR-026：条件写把读取时刻的 next_run_at 带进 WHERE；并发推进（或行被
    // 停用/删除）时 0 行，warn 让位即可，不要用旧快照盖回。
    const result = await this.triggerRepo.update(
      { id: trigger.id, nextRunAt: trigger.nextRunAt, enabled: true },
      { nextRunAt },
    );
    if (!result.affected) {
      this.logger.debug(
        `employee trigger ${trigger.id} advance skipped: row changed concurrently`,
      );
    }
  }

  /** 单条触发器执行 + 推进落点；失败不阻塞同轮其它触发器。 */
  private async processTrigger(
    trigger: EmployeeTrigger,
    now: Date,
  ): Promise<void> {
    // G1：长 outage 后补发的可见性——算被跨过的整拍数；语义不变（只补最近
    // 一拍，不逐拍回放），只把「漏了几拍、补的是哪一拍」变得可观测、可追溯。
    const missed = computeMissedPeriods({
      cronExpression: trigger.cronExpression,
      timezone: trigger.timezone,
      lastRunAt: trigger.lastRunAt,
      now,
    });

    if (missed.shouldWarn) {
      this.logger.warn(
        `employee trigger ${trigger.id} (employee ${trigger.employeeId}) ` +
          `caught up after outage: cron="${trigger.cronExpression}" ` +
          `tz=${trigger.timezone} lastFiredAt=${
            trigger.lastRunAt ? trigger.lastRunAt.toISOString() : "null"
          } missedPeriods=${missed.missedPeriods}; only the latest slot ` +
          `${missed.firedForSlot ? missed.firedForSlot.toISOString() : "?"} ` +
          `is backfilled, earlier missed slots are NOT re-run`,
      );
    }

    // R40-S2：先落 running 行；收口/记账全程 fail-open（留痕失败不阻断原触发）。
    const runId = await this.safeStartRun(trigger, "cron");
    try {
      // W40-7：预算闸在真实拒绝点上（这里同时有 employeeId 与本次 run id），
      // 拒绝时抛 409 并已在闸内记账 + 熔断；下面的 catch 保留为兜底（幂等）。
      await this.triggerRuns.guardBudget(trigger, runId);
      const result = await this.runService.execute(trigger, {
        missedPeriods: missed.missedPeriods,
        lastFiredAt: trigger.lastRunAt,
        firedForSlot: missed.firedForSlot,
      });

      if (result.status === "ran") {
        await this.safeFinishRun(runId, {
          status: "succeeded",
          resultRef: result.sessionId ?? null,
          endedAt: new Date(),
        });
        await this.safeRegisterSuccess(trigger);
      } else {
        await this.safeFinishRun(runId, {
          status: "skipped",
          skipReason: result.skipReason ?? "not_published",
          endedAt: new Date(),
        });
      }

      const nextRunAt = computeNextCronFirePoint(
        trigger.cronExpression,
        trigger.timezone,
      );
      // ADR-026：只有仍是本轮读到的 next_run_at 的行才推进，避免覆盖别人的推进。
      const advanceResult = await this.triggerRepo.update(
        { id: trigger.id, nextRunAt: trigger.nextRunAt },
        result.status === "ran" ? { lastRunAt: now, nextRunAt } : { nextRunAt },
      );
      if (!advanceResult.affected) {
        this.logger.warn(
          `employee trigger ${trigger.id} advance skipped: next_run_at changed concurrently`,
        );
      }
    } catch (err: unknown) {
      // 失败不重试本轮：推进到下一个落点，避免每分钟热重试；下一拍再跑。
      this.logger.warn(
        `employee trigger ${trigger.id} run failed (advancing to next fire point): ` +
          (err instanceof Error ? err.message : String(err)),
      );
      // W40-7：走同一个分类口子（预算耗尽带稳定标记），再收口。熔断判据是
      // 「该员工最近 N 条记录」，所以这条 failed 必须先落库，之后才判。
      const { errorSummary, budgetExhausted } =
        this.triggerRuns.classifyFailure(err);
      await this.safeFinishRun(runId, {
        status: "failed",
        errorSummary,
        endedAt: new Date(),
      });
      // 预算熔断先于通用失败计数：两者都是 `enabled = true` 条件写，先到者留下的
      // 暂停原因更具体（没钱 ≠ 别的错），后到的命中 0 行，不覆盖、不重复通知。
      if (budgetExhausted)
        await this.triggerRuns.registerBudgetBreaker(trigger);
      await this.safeRegisterFailure(trigger, errorSummary);

      const nextRunAt = computeNextCronFirePoint(
        trigger.cronExpression,
        trigger.timezone,
      );
      const advanceResult = await this.triggerRepo.update(
        { id: trigger.id, nextRunAt: trigger.nextRunAt },
        { nextRunAt },
      );
      if (!advanceResult.affected) {
        this.logger.warn(
          `employee trigger ${trigger.id} failure-advance skipped: next_run_at changed concurrently`,
        );
      }
    }
  }

  // ── R40-S2 值守留痕：全部 fail-open，失败只 warn，不回灌执行主链 ──────────

  private async safeStartRun(
    trigger: EmployeeTrigger,
    source: "cron" | "manual" | "event",
  ): Promise<string | null> {
    try {
      const run = await this.triggerRuns.startRun({
        triggerId: trigger.id,
        employeeId: trigger.employeeId,
        source,
      });
      return run.id;
    } catch (err: unknown) {
      this.logger.warn(
        `employee trigger ${trigger.id} run record start failed: ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return null;
    }
  }

  private async safeRecordSkipped(
    trigger: EmployeeTrigger,
    source: "cron" | "manual" | "event",
    skipReason: string,
  ): Promise<void> {
    try {
      await this.triggerRuns.recordAttempt({
        triggerId: trigger.id,
        employeeId: trigger.employeeId,
        source,
        status: "skipped",
        skipReason,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `employee trigger ${trigger.id} skipped run record failed: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  private async safeFinishRun(
    runId: string | null,
    patch: {
      status: "succeeded" | "failed" | "skipped";
      skipReason?: string | null;
      resultRef?: string | null;
      errorSummary?: string | null;
      endedAt: Date;
    },
  ): Promise<void> {
    if (runId == null) return;
    try {
      await this.triggerRuns.finishRun(runId, patch);
    } catch (err: unknown) {
      this.logger.warn(
        `employee trigger run ${runId} record finish failed: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  private async safeRegisterSuccess(trigger: EmployeeTrigger): Promise<void> {
    try {
      await this.triggerRuns.registerSuccess(trigger);
    } catch (err: unknown) {
      this.logger.warn(
        `employee trigger ${trigger.id} success accounting failed: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  private async safeRegisterFailure(
    trigger: EmployeeTrigger,
    errorSummary: string,
  ): Promise<void> {
    try {
      await this.triggerRuns.registerFailure(trigger, errorSummary);
    } catch (err: unknown) {
      this.logger.warn(
        `employee trigger ${trigger.id} failure accounting failed: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /**
   * 是否本实例是 leader（复用 SchedulerService 状态，不另造选举）。
   * 读不到 leader 状态时保守跳过：宁可少触发，不可多副本重复触发。
   */
  private isLeader(): boolean {
    try {
      return this.scheduler.getStats().isLeader === true;
    } catch {
      return false;
    }
  }
}
