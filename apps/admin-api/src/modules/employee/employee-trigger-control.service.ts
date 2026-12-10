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
      { enabled: true, nextRunAt },
    );
    if (!result.affected) {
      // 并发启用：另一请求已写入，按幂等返回当前行（不重复写审计）。
      return toEmployeeTriggerDto(
        await this.requireTrigger(employeeId, triggerId),
      );
    }

    trigger.enabled = true;
    trigger.nextRunAt = nextRunAt;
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
    const result = await this.runService.execute(trigger);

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
