import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, DataSource } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { clampPageSize } from "../../../common/utils/pagination-bounds.util";
import { AuditService } from "../../audit/audit.service";
import { EmployeeDutyCharter } from "../../employee-duty/entities/employee-duty-charter.entity";
import { EmployeeDelegation } from "../../employee-delegation/entities/employee-delegation.entity";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { Employee } from "../entities/employee.entity";
import { EmployeeGrant } from "../entities/employee-grant.entity";
import { EmployeeTrigger } from "../entities/employee-trigger.entity";
import { toEmployeeDto } from "../dto/employee-response.dto";
import {
  APPOINTMENT_LIST_DEFAULT_LIMIT,
  type EmployeeAppointmentDto,
  type EmployeeAppointmentListDto,
  type EmployeeReactivateResultDto,
  type ReactivateNotRestoredItem,
  type ReactivateNotRestoredKind,
} from "./dto/employee-appointment.dto";
import { EmployeeAppointment } from "./entities/employee-appointment.entity";

/**
 * W43-A：员工人事生命周期读面（任免/异动时间线）+ 复职写面（archived → draft）。
 *
 * 与 `EmployeeService.archive` 对称：归档是单向软删，复职是其逆操作的条件写；
 * 审计走 `@Optional` 注入（EmployeeService 先例），单测装配缺席时降级为只打日志，
 * 主链不因审计故障中断。
 */
@Injectable()
export class EmployeeAppointmentService {
  private readonly logger = new Logger(EmployeeAppointmentService.name);

  constructor(
    @InjectRepository(Employee)
    private readonly repo: Repository<Employee>,
    @InjectRepository(EmployeeAppointment)
    private readonly appointmentRepo: Repository<EmployeeAppointment>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * GET /employees/:id/appointments：任免/异动时间线，按 `effectiveAt` 倒序。
   * 员工不存在抛既有 `EMPLOYEE_NOT_FOUND`（与 EmployeeService.findById 同码同参数）。
   */
  async listAppointments(
    employeeId: string,
    rawLimit?: number,
  ): Promise<EmployeeAppointmentListDto> {
    await this.requireEmployee(employeeId);
    const limit = clampPageSize(rawLimit, APPOINTMENT_LIST_DEFAULT_LIMIT);
    const [rows, total] = await this.appointmentRepo.findAndCount({
      where: { employeeId },
      order: { effectiveAt: "DESC" },
      take: limit,
    });
    return {
      data: rows.map((row) => this.toAppointmentDto(row)),
      total,
      limit,
    };
  }

  /**
   * POST /employees/:id/reactivate：把 `archived` 员工条件复活为 `draft`。
   *
   * ## CAS 语义
   *
   * 条件 UPDATE `WHERE id = ? AND status = 'archived'`：并发下状态已被别的
   * 写面改掉时命中 0 行，重读当前行并抛 `EMPLOYEE_NOT_ARCHIVED`（409），
   * 不把非归档员工误改成 draft。
   *
   * ## 复职不自动恢复什么
   *
   * 复职只翻转员工本体状态；归档时被停用的触发器 / 值守章程、被撤销的授权、
   * 被取消的旧委派**一律保持原状**，由运营在复职后逐项重新启用。回执逐项列明
   * 类别与当前残留行数；某类计数仓储查询失败时 `count = null`，前端只列类型，
   * 不展示假数字。
   *
   * ## 审计
   *
   * 审计动作 `employee.reactivate`（与 `employee.archive` 对称），在条件写
   * 成功之后落库；回滚的复职不该留下「已复职」的既成事实。
   */
  async reactivate(
    employeeId: string,
    user?: AuthUser | null,
  ): Promise<EmployeeReactivateResultDto> {
    const employee = await this.requireEmployee(employeeId);
    if (employee.status !== "archived") {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_ARCHIVED, {
        employeeId,
        status: employee.status,
      });
    }

    const result = await this.repo.update(
      { id: employeeId, status: "archived" },
      { status: "draft" },
    );
    if (!result.affected) {
      const fresh = await this.requireEmployee(employeeId);
      throw new AppError(ErrorCode.EMPLOYEE_NOT_ARCHIVED, {
        employeeId,
        status: fresh.status,
      });
    }

    const notRestored = await this.collectNotRestored(employeeId);

    await this.writeAudit({
      userId: user?.id,
      username: user?.username,
      action: "employee.reactivate",
      resourceId: employeeId,
      detail: { from: "archived", to: "draft", notRestored },
    });

    const fresh = await this.requireEmployee(employeeId);
    return { employee: toEmployeeDto(fresh), notRestored };
  }

  // ── 内部 ────────────────────────────────────────────────────────────────────

  private async requireEmployee(employeeId: string): Promise<Employee> {
    const employee = await this.repo.findOne({ where: { id: employeeId } });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    return employee;
  }

  /**
   * 复职回执的未自动恢复清单：四类对象分别取当前残留行数，查询失败降级为
   * `count = null`（不抛、不中断复职主链）。
   *
   * 口径：触发器 / 章程取当前 `enabled = false` 行；授权取 `status = 'revoked'`
   * 行；旧委派取 `status = 'cancelled'` 行（发起方与接收方身份都计入，与
   * 归档停机的委派取消口径一致）。
   */
  private async collectNotRestored(
    employeeId: string,
  ): Promise<ReactivateNotRestoredItem[]> {
    const items: Array<[ReactivateNotRestoredKind, () => Promise<number>]> = [
      [
        "trigger",
        () =>
          this.dataSource.getRepository(EmployeeTrigger).count({
            where: { employeeId, enabled: false },
          }),
      ],
      [
        "charter",
        () =>
          this.dataSource.getRepository(EmployeeDutyCharter).count({
            where: { employeeId, enabled: false },
          }),
      ],
      [
        "grant",
        () =>
          this.dataSource.getRepository(EmployeeGrant).count({
            where: { employeeId, status: "revoked" },
          }),
      ],
      [
        "delegation",
        () =>
          this.dataSource.getRepository(EmployeeDelegation).count({
            where: [
              { fromEmployeeId: employeeId, status: "cancelled" },
              { toEmployeeId: employeeId, status: "cancelled" },
            ],
          }),
      ],
    ];

    const notRestored: ReactivateNotRestoredItem[] = [];
    for (const [kind, countFn] of items) {
      notRestored.push({ kind, count: await this.countSafely(countFn) });
    }
    return notRestored;
  }

  private async countSafely(fn: () => Promise<number>): Promise<number | null> {
    try {
      return await fn();
    } catch (err: unknown) {
      this.logger.warn(
        `reactivate not-restored count failed: ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return null;
    }
  }

  private toAppointmentDto(row: EmployeeAppointment): EmployeeAppointmentDto {
    return {
      id: row.id,
      employeeId: row.employeeId,
      kind: row.kind,
      effectiveAt: row.effectiveAt,
      payload: row.payload ?? {},
      operatorId: row.operatorId,
      createdAt: row.createdAt,
    };
  }

  private async writeAudit(payload: {
    userId?: number;
    username?: string;
    action: string;
    resourceId: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: payload.userId,
        username: payload.username,
        action: payload.action,
        resource: "employee",
        resourceId: payload.resourceId,
        detail: payload.detail as Record<string, any>,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${payload.action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
