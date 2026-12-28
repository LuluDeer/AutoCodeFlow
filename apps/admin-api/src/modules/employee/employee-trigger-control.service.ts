import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { computeNextCronFirePoint } from "../task/fire-point.util";
import { AuditService } from "../audit/audit.service";
import { Employee } from "./entities/employee.entity";
import { EmployeeTrigger } from "./entities/employee-trigger.entity";
import { EmployeeRunService } from "./trigger/employee-run.service";
import { EmployeeTriggerRunService } from "./trigger/employee-trigger-run.service";
import {
  EmployeeTriggerDto,
  EmployeeTriggerRunNowResponseDto,
  toEmployeeTriggerDto,
} from "./dto/employee-trigger-visibility.dto";

/** 三个运营动作的审计 action（与 `docs/atlas/01-apps/admin-api/modules/audit.md` 同源）。 */
const TRIGGER_DISABLE_ACTION = "employee.trigger.disable";
const TRIGGER_ENABLE_ACTION = "employee.trigger.enable";
const TRIGGER_RUN_ACTION = "employee.trigger.run";
/** 审计 resource 固定 employee（resourceId = employeeId），与既有员工动作同口径。 */
const EMPLOYEE_AUDIT_RESOURCE = "employee";

/**
 * R352 切片 A：员工定时计划运营动作（停用 / 启用 / 立即运行）。
 *
 * ## 三个动作的边界（冻结契约 §2.1）
 *
 *  - **disable**：只翻 `enabled=false`，**不动** `next_run_at` / `last_run_at`
 *    （停用保留展示与追溯；重新启用才重算落点）。已停用再停用 = 幂等返回，
 *    **不重复写审计**（C1 断言 disable 审计恰 1 行）。
 *  - **enable**：已启用直接返回（幂等、不重算、不写审计）；否则先用
 *    `computeNextCronFirePoint` 重算落点，算不出来 ⇒ 409
 *    `EMPLOYEE_TRIGGER_INVALID_CRON`，**不写 enabled/next_run_at、不写审计**
 *    （失败路径零副作用）。不补跑停用期间漏掉的拍。
 *  - **run-now**：只调既有 `EmployeeRunService.execute(trigger)`——会话创建、
 *    线程锚点、入队、`employee.run` 审计全由它负责；本服务**不碰**
 *    `next_run_at` / `last_run_at`（手动运行不是调度拍）。`skipped`（员工/版本
 *    非 published）也写 `employee.trigger.run` 审计，便于运营判断为什么没跑。
 *
 * 归属校验顺序：先员工（404 `EMPLOYEE_NOT_FOUND`）后 trigger（404
 * `EMPLOYEE_TRIGGER_NOT_FOUND`）——两种情况都统一 404，不泄露别的员工是否
 * 拥有这条 trigger。
 *
 * 审计走 `@Optional` 注入（同 EmployeeService / EmployeeRunService 先例）：
 * 写失败只 warn，不回滚已成功的状态迁移，也不阻断响应。
 */
@Injectable()
export class EmployeeTriggerControlService {
  private readonly logger = new Logger(EmployeeTriggerControlService.name);

  constructor(
    @InjectRepository(EmployeeTrigger)
    private readonly triggerRepo: Repository<EmployeeTrigger>,
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    private readonly runService: EmployeeRunService,
    private readonly triggerRuns: EmployeeTriggerRunService,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** §2.1 A-1：停用（幂等；保留 last/next 展示，重新启用才重算）。 */
  async disable(
    employeeId: string,
    triggerId: string,
    actor?: AuthUser | null,
  ): Promise<EmployeeTriggerDto> {
    const trigger = await this.requireTrigger(employeeId, triggerId);
    if (!trigger.enabled) {
      this.logger.debug(
        `employee trigger ${trigger.id} already disabled; disable is a no-op`,
      );
      return toEmployeeTriggerDto(trigger);
    }

    // ADR-026：条件写只对「仍启用」的行生效；并发停用命中 0 行时按幂等处理。
    const result = await this.triggerRepo.update(
      { id: trigger.id, employeeId, enabled: true },
      { enabled: false },
    );
    if (!result.affected) {
      return toEmployeeTriggerDto(
        await this.requireTrigger(employeeId, triggerId),
      );
    }

    trigger.enabled = false;
    await this.writeAudit(actor, TRIGGER_DISABLE_ACTION, employeeId, {
      employeeId,
      triggerId: trigger.id,
      cronExpression: trigger.cronExpression,
    });
    return toEmployeeTriggerDto(trigger);
  }

  /** §2.1 A-2：启用（幂等；从停用恢复时重算 next_run_at）。 */
  async enable(
    employeeId: string,
    triggerId: string,
    actor?: AuthUser | null,
  ): Promise<EmployeeTriggerDto> {
    const trigger = await this.requireTrigger(employeeId, triggerId);
    if (trigger.enabled) {
      this.logger.debug(
        `employee trigger ${trigger.id} already enabled; enable is a no-op`,
      );
      return toEmployeeTriggerDto(trigger);
    }

    // 先算落点再写：算不出来就 409，DB 与审计都保持原样（失败零副作用）。
    const nextRunAt = computeNextCronFirePoint(
      trigger.cronExpression,
      trigger.timezone,
    );
    if (nextRunAt == null) {
      throw new AppError(ErrorCode.EMPLOYEE_TRIGGER_INVALID_CRON, {
        triggerId: trigger.id,
        cronExpression: trigger.cronExpression,
      });
    }

    const result = await this.triggerRepo.update(
      { id: trigger.id, employeeId, enabled: false },
      {
        enabled: true,
        nextRunAt,
        // R40-S2：人工恢复即清熔断记账（成功 run 归 0 同口径），暂停原因一并清空。
        consecutiveFailures: 0,
        lastFailureAt: null,
        autoPausedReason: null,
      },
    );
    if (!result.affected) {
      // 并发启用：另一请求已写入，按幂等返回当前行（不重复写审计）。
      return toEmployeeTriggerDto(
        await this.requireTrigger(employeeId, triggerId),
      );
    }

    trigger.enabled = true;
    trigger.nextRunAt = nextRunAt;
    trigger.consecutiveFailures = 0;
    trigger.lastFailureAt = null;
    trigger.autoPausedReason = null;
    // W40-7：预算 streak 的证据在运行记录里（不在上面这几个列），必须单独作证，
    // 否则启用后第一条失败仍会被判成「连续 3 次」而立刻再停。只在判据确实会看到
    // 连续预算失败时写，且自身 fail-open：清不掉也不能让启用失败。
    await this.triggerRuns.resetBudgetStreak(trigger);
    await this.writeAudit(actor, TRIGGER_ENABLE_ACTION, employeeId, {
      employeeId,
      triggerId: trigger.id,
      cronExpression: trigger.cronExpression,
    });
    return toEmployeeTriggerDto(trigger);
  }

  /**
   * §2.1 A-3：立即运行一次（**不推进调度拍**）。
   *
   * `EmployeeRunService.execute` 内部会写自己的 `employee.run` 审计；本方法在
   * 拿到结果后再写 `employee.trigger.run`（ran/skipped 都写，skipped 无
   * sessionId）。execute 抛错时直接上抛、不写本动作审计。
   */
  async runNow(
    employeeId: string,
    triggerId: string,
    actor?: AuthUser | null,
  ): Promise<EmployeeTriggerRunNowResponseDto> {
    const trigger = await this.requireTrigger(employeeId, triggerId);
    // R40-S2：手动尝试也落值守运行记录；留痕/记账全程 fail-open。
    const runId = await this.safeStartRun(trigger);
    try {
      // W40-7：与 cron 扫描同一条预算闸（真实拒绝点：手上同时有员工 id 与 run id）。
      await this.triggerRuns.guardBudget(trigger, runId);
      const result = await this.runService.execute(trigger);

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

      const detail: Record<string, unknown> = {
        employeeId,
        triggerId: trigger.id,
        status: result.status,
      };
      if (result.sessionId) detail.sessionId = result.sessionId;
      await this.writeAudit(actor, TRIGGER_RUN_ACTION, employeeId, detail);

      return result.status === "ran" && result.sessionId
        ? { status: "ran", sessionId: result.sessionId }
        : { status: "skipped" };
    } catch (err) {
      // W40-7：手动 run-now 与 cron 扫描同一条处置链——分类 → 收口 → 预算熔断 →
      // 通用失败计数。熔断自己吞异常，所以 `throw err` 抛的仍是原始错误。
      const { errorSummary, budgetExhausted } =
        this.triggerRuns.classifyFailure(err);
      await this.safeFinishRun(runId, {
        status: "failed",
        errorSummary,
        endedAt: new Date(),
      });
      if (budgetExhausted)
        await this.triggerRuns.registerBudgetBreaker(trigger);
      await this.safeRegisterFailure(trigger, errorSummary);
      throw err;
    }
  }

  // ── R40-S2 值守留痕：全部 fail-open，失败只 warn，不回滚 run-now 主链 ──────

  private async safeStartRun(trigger: EmployeeTrigger): Promise<string | null> {
    try {
      const run = await this.triggerRuns.startRun({
        triggerId: trigger.id,
        employeeId: trigger.employeeId,
        source: "manual",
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

  /** 员工存在性先于 trigger 查询：两段 404 语义不同（顺序即契约）。 */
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
  ): Promise<EmployeeTrigger> {
    await this.requireEmployee(employeeId);
    const trigger = await this.triggerRepo.findOne({
      where: { id: triggerId, employeeId },
    });
    if (!trigger) {
      throw new AppError(ErrorCode.EMPLOYEE_TRIGGER_NOT_FOUND, {
        employeeId,
        triggerId,
      });
    }
    return trigger;
  }

  /** best-effort 审计：失败只 warn，不回滚已成功的状态迁移。 */
  private async writeAudit(
    actor: AuthUser | null | undefined,
    action: string,
    employeeId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor?.id,
        username: actor?.username,
        action,
        resource: EMPLOYEE_AUDIT_RESOURCE,
        resourceId: employeeId,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
