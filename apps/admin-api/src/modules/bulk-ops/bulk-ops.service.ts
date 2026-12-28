import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, In, Repository } from "typeorm";

import { AuditService } from "../audit/audit.service";
import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { Employee } from "../employee/entities/employee.entity";
import { UserRole } from "../users/entities/user.entity";
import { WorkItem } from "../employee/objects/entities/work-item.entity";
import type { WorkItemState } from "../employee/objects/entities/work-item.entity";
import {
  canTransitionWorkItem,
  isTerminalWorkItemState,
  requiresSla,
} from "../employee/objects/work-item-state-machine";
import { UserNotification } from "../user-notification/entities/user-notification.entity";
import { EmployeeDelegation } from "../employee-delegation/entities/employee-delegation.entity";
import { EmployeeDelegationService } from "../employee-delegation/delegation.service";
import { BulkWorkItemsDto } from "./dto/bulk-work-items.dto";
import { BulkNotificationsDto } from "./dto/bulk-notifications.dto";
import { BulkDelegationsDto } from "./dto/bulk-delegations.dto";
import { BulkItemResultDto, BulkRunResultDto } from "./dto/bulk-common.dto";

/** 批量操作单批条目上限（与 DTO @ArrayMaxSize 同口径）。 */
const BULK_ID_LIMIT = 200;

/**
 * 批量操作服务（W4-10）。
 *
 * 三组批量面都遵循同一套口径：
 *  - 入参 id 去重、长度 1..200；
 *  - 逐项校验归属 / 状态，失败项进 `results` 并带错误码与中文原因，不中断其余条目；
 *  - `dryRun: true` 只评估不落库；非预览才写库，并写一条汇总审计（只记计数，不塞
 *    条目明细）；审计失败仅 warn 不阻断主链。
 *
 * 权限口径：
 *  - 工作项：ADMIN 全部；普通用户仅可操作本人有效授权（employee_grant active 未过期）
 *    覆盖的员工名下工作项；
 *  - 通知：强制只更新 `userId = 当前用户` 的行，他人 id 进失败列表；
 *  - 委派取消：ADMIN 或委派发起人本人；状态与二次校验复用既有委派服务。
 */
@Injectable()
export class BulkOpsService {
  private readonly logger = new Logger(BulkOpsService.name);

  constructor(
    @InjectRepository(WorkItem)
    private readonly workItems: Repository<WorkItem>,
    @InjectRepository(UserNotification)
    private readonly notifications: Repository<UserNotification>,
    @InjectRepository(EmployeeDelegation)
    private readonly delegations: Repository<EmployeeDelegation>,
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    private readonly delegationService: EmployeeDelegationService,
    private readonly audit: AuditService,
    private readonly dataSource: DataSource,
  ) {}

  // ── 工作项批量 ──────────────────────────────────────────────────────────

  async runWorkItems(
    user: AuthUser,
    dto: BulkWorkItemsDto,
  ): Promise<BulkRunResultDto> {
    const ids = this.dedupe(dto.ids);
    const granted = await this.grantedEmployeeIds(user);
    const rows = await this.workItems.find({ where: { id: In(ids) } });
    const byId = new Map(rows.map((row) => [row.id, row]));

    const results: BulkItemResultDto[] = [];
    let succeeded = 0;

    for (const id of ids) {
      const row = byId.get(id);
      if (!row) {
        results.push(
          this.fail(id, "BULK_OPS_ITEM_NOT_FOUND", "工作项不存在或无权查看"),
        );
        continue;
      }
      if (user.role !== UserRole.ADMIN && !granted.has(row.employeeId)) {
        results.push(
          this.fail(id, "BULK_OPS_ITEM_FORBIDDEN", "无权操作该工作项"),
        );
        continue;
      }

      const evaluation = this.evaluateWorkItemAction(row, dto);
      if (!evaluation.ok) {
        results.push(this.fail(id, evaluation.errorCode, evaluation.message));
        continue;
      }

      if (dto.dryRun === true) {
        results.push(this.ok(id));
        succeeded += 1;
        continue;
      }

      const affected = await this.applyWorkItemAction(row, dto);
      if (affected > 0) {
        results.push(this.ok(id));
        succeeded += 1;
      } else {
        results.push(
          this.fail(
            id,
            "BULK_OPS_INVALID_STATE_TRANSITION",
            "工作项状态已变化，请刷新后重试",
          ),
        );
      }
    }

    const failed = results.length - succeeded;
    if (dto.dryRun !== true) {
      await this.writeAudit("bulk_ops.work_items", user, {
        action: dto.action,
        requestedCount: ids.length,
        succeeded,
        failed,
      });
    }
    return this.toResult(
      ids.length,
      succeeded,
      failed,
      dto.dryRun === true,
      results,
    );
  }

  /** 预览 / 执行前的逐项评估：归属、参数、状态机合法性。 */
  private evaluateWorkItemAction(
    row: WorkItem,
    dto: BulkWorkItemsDto,
  ): { ok: boolean; errorCode: string; message: string } {
    switch (dto.action) {
      case "assign": {
        const employeeId = dto.params?.employeeId;
        if (!employeeId) {
          return this.deny("BULK_OPS_MISSING_PARAM", "缺少目标员工标识");
        }
        return { ok: true, errorCode: "", message: "" };
      }
      case "set_status": {
        const target = dto.params?.status as WorkItemState | undefined;
        if (!target) {
          return this.deny("BULK_OPS_MISSING_PARAM", "缺少目标状态");
        }
        if (requiresSla(target) && !row.slaAt) {
          return this.deny("BULK_OPS_SLA_REQUIRED", "目标状态需要服务时限时间");
        }
        if (target === row.state)
          return { ok: true, errorCode: "", message: "" };
        if (!canTransitionWorkItem(row.state, target)) {
          return this.deny(
            "BULK_OPS_INVALID_STATE_TRANSITION",
            "当前状态不允许迁移到目标状态",
          );
        }
        return { ok: true, errorCode: "", message: "" };
      }
      case "set_priority": {
        if (dto.params?.priority === undefined) {
          return this.deny("BULK_OPS_MISSING_PARAM", "缺少优先级");
        }
        return { ok: true, errorCode: "", message: "" };
      }
      case "close": {
        if (isTerminalWorkItemState(row.state)) {
          return this.deny(
            "BULK_OPS_INVALID_STATE_TRANSITION",
            "终态工作项不可关闭",
          );
        }
        if (!canTransitionWorkItem(row.state, "cancelled")) {
          return this.deny(
            "BULK_OPS_INVALID_STATE_TRANSITION",
            "当前状态不允许关闭",
          );
        }
        return { ok: true, errorCode: "", message: "" };
      }
    }
  }

  /** 条件更新：WHERE 除 id 外带归属 / 前置状态谓词，权限外与并发变更绝不落 UPDATE。 */
  private async applyWorkItemAction(
    row: WorkItem,
    dto: BulkWorkItemsDto,
  ): Promise<number> {
    switch (dto.action) {
      case "assign": {
        const targetEmployee = await this.employees.findOne({
          where: { id: dto.params?.employeeId },
        });
        if (!targetEmployee) return 0;
        const result = await this.workItems.update(
          { id: row.id, employeeId: row.employeeId },
          { employeeId: targetEmployee.id, updatedAt: () => "now()" },
        );
        return result.affected ?? 0;
      }
      case "set_status": {
        const target = dto.params?.status as WorkItemState;
        if (target === row.state) return 1;
        const result = await this.workItems.update(
          { id: row.id, state: row.state },
          { state: target, updatedAt: () => "now()" },
        );
        return result.affected ?? 0;
      }
      case "set_priority": {
        const result = await this.workItems.update(
          { id: row.id, employeeId: row.employeeId },
          { priority: dto.params?.priority ?? 0, updatedAt: () => "now()" },
        );
        return result.affected ?? 0;
      }
      case "close": {
        const result = await this.workItems.update(
          { id: row.id, state: row.state },
          { state: "cancelled", updatedAt: () => "now()" },
        );
        return result.affected ?? 0;
      }
    }
  }

  // ── 通知批量 ────────────────────────────────────────────────────────────

  async runNotifications(
    user: AuthUser,
    dto: BulkNotificationsDto,
  ): Promise<BulkRunResultDto> {
    const ids = this.dedupe(dto.ids);
    const rows = await this.notifications.find({ where: { id: In(ids) } });
    const byId = new Map(rows.map((row) => [row.id, row]));

    const results: BulkItemResultDto[] = [];
    const ownedIds: string[] = [];

    for (const id of ids) {
      const row = byId.get(id);
      if (!row) {
        results.push(
          this.fail(id, "BULK_OPS_ITEM_NOT_FOUND", "通知不存在或无权查看"),
        );
        continue;
      }
      if (row.userId !== user.id) {
        results.push(
          this.fail(id, "BULK_OPS_ITEM_FORBIDDEN", "只能操作本人通知"),
        );
        continue;
      }
      results.push(this.ok(id));
      ownedIds.push(id);
    }

    const succeeded = ownedIds.length;
    if (dto.dryRun !== true && ownedIds.length > 0) {
      await this.notifications.update(
        { id: In(ownedIds), userId: user.id },
        { readAt: new Date() },
      );
    }

    const failed = results.length - succeeded;
    if (dto.dryRun !== true) {
      await this.writeAudit("bulk_ops.notifications", user, {
        action: "mark_read",
        requestedCount: ids.length,
        succeeded,
        failed,
      });
    }
    return this.toResult(
      ids.length,
      succeeded,
      failed,
      dto.dryRun === true,
      results,
    );
  }

  // ── 委派批量取消 ────────────────────────────────────────────────────────

  async runDelegations(
    user: AuthUser,
    dto: BulkDelegationsDto,
  ): Promise<BulkRunResultDto> {
    const ids = this.dedupe(dto.ids);
    const rows = await this.delegations.find({ where: { id: In(ids) } });
    const byId = new Map(rows.map((row) => [row.id, row]));

    const results: BulkItemResultDto[] = [];
    let succeeded = 0;

    for (const id of ids) {
      const row = byId.get(id);
      if (!row) {
        results.push(
          this.fail(id, "BULK_OPS_ITEM_NOT_FOUND", "委派单不存在或无权查看"),
        );
        continue;
      }
      const canCancel =
        user.role === UserRole.ADMIN || row.fromUserId === user.id;
      if (!canCancel) {
        results.push(
          this.fail(id, "BULK_OPS_ITEM_FORBIDDEN", "无权取消该委派单"),
        );
        continue;
      }
      if (row.status !== "pending") {
        results.push(
          this.fail(
            id,
            "BULK_OPS_DELEGATION_INVALID_STATE",
            "仅待接收状态的委派单可取消",
          ),
        );
        continue;
      }

      if (dto.dryRun === true) {
        results.push(this.ok(id));
        succeeded += 1;
        continue;
      }

      try {
        await this.delegationService.cancel(id, user);
        results.push(this.ok(id));
        succeeded += 1;
      } catch (err) {
        const mapped = this.mapDelegationError(err);
        results.push(this.fail(id, mapped.errorCode, mapped.message));
      }
    }

    const failed = results.length - succeeded;
    if (dto.dryRun !== true) {
      await this.writeAudit("bulk_ops.delegations_cancel", user, {
        action: "cancel",
        requestedCount: ids.length,
        succeeded,
        failed,
      });
    }
    return this.toResult(
      ids.length,
      succeeded,
      failed,
      dto.dryRun === true,
      results,
    );
  }

  // ── 内部谓词与工具 ───────────────────────────────────────────────────────

  /** 普通用户持有的有效授权员工 id；ADMIN 返回空集合（不约束）。 */
  private async grantedEmployeeIds(user: AuthUser): Promise<Set<string>> {
    if (user.role === UserRole.ADMIN) return new Set<string>();
    const rows = (await this.dataSource.query(
      `SELECT employee_id AS "employeeId"
         FROM employee_grant
        WHERE user_id = $1
          AND principal_kind = 'user'
          AND status = 'active'
          AND (expiry_at IS NULL OR expiry_at > now())`,
      [user.id],
    )) as Array<{ employeeId: string }>;
    return new Set(rows.map((r) => r.employeeId));
  }

  private mapDelegationError(err: unknown): {
    errorCode: string;
    message: string;
  } {
    if (err instanceof AppError) {
      return { errorCode: String(err.errorCode), message: err.message };
    }
    return {
      errorCode: "BULK_OPS_DELEGATION_INVALID_STATE",
      message: "委派取消失败，请刷新后重试",
    };
  }

  private dedupe(ids: readonly string[]): string[] {
    return [...new Set(ids)].slice(0, BULK_ID_LIMIT);
  }

  private ok(id: string): BulkItemResultDto {
    return { id, ok: true };
  }

  private fail(
    id: string,
    errorCode: string,
    message: string,
  ): BulkItemResultDto {
    return { id, ok: false, errorCode, message };
  }

  private deny(
    errorCode: string,
    message: string,
  ): {
    ok: boolean;
    errorCode: string;
    message: string;
  } {
    return { ok: false, errorCode, message };
  }

  private toResult(
    total: number,
    succeeded: number,
    failed: number,
    dryRun: boolean,
    results: BulkItemResultDto[],
  ): BulkRunResultDto {
    return { total, succeeded, failed, dryRun, results };
  }

  /** 汇总审计：只记动作与计数，不塞条目明细；失败仅 warn 不阻断。 */
  private async writeAudit(
    action: string,
    user: AuthUser,
    detail: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.audit.log({
        userId: user.id,
        username: user.username,
        action,
        resource: "bulk_ops",
        detail,
        result: "success",
      });
    } catch (err) {
      this.logger.warn(
        `audit ${action} failed: ${String((err as Error)?.message ?? err)}`,
      );
    }
  }
}
