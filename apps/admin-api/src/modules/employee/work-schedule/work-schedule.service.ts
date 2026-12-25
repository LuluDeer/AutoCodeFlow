import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { EmployeeWorkSchedule } from "./entities/employee-work-schedule.entity";
import { workScheduleError } from "./work-schedule.errors";
import {
  nextWindowStart,
  validateWorkSchedule,
  withinWorkWindow,
  WorkScheduleValidationError,
  WORK_SCHEDULE_DEFAULT_TIMEZONE,
  WORK_SCHEDULE_OUTSIDE_WINDOW_REASON,
} from "./work-schedule.util";

/** upsert 入参（enabled / timezone 可省略，取默认 true / Asia/Shanghai）。 */
export interface UpsertEmployeeWorkScheduleInput {
  enabled?: boolean;
  startHour: number;
  endHour: number;
  timezone?: string;
  workDays: number[];
}

/** `isWithinWorkWindow` 的判定结果。 */
export interface WorkWindowDecision {
  allowed: boolean;
  reason?: string;
}

/** `evaluateScheduled` 的只读判定结果（窗外时带下一次开窗时刻）。 */
export interface ScheduledWorkWindowEvaluation extends WorkWindowDecision {
  nextWindowStart?: Date | null;
}

/**
 * Wave 21（w21-work-schedule）：数字员工工作时段窗服务。
 *
 * - `getByEmployee` / `upsert`：每位员工一条（employeeId 唯一，UPSERT 原子）；
 * - `isWithinWorkWindow`：供 scheduled 路径调用的门禁判定（只读返回
 *   `{allowed, reason?}`）；**无 schedule 或 enabled=false 默认允许 / 全时**；
 * - `evaluateScheduled`：定时路径专用只读评估（窗外带 nextWindowStart）；
 *   人工派发 / manual 调用不调用本方法（显式指令不受工作时段闸限制）。
 *
 * 审计未接（任务书标注可写审计为可选）。
 */
@Injectable()
export class EmployeeWorkScheduleService {
  private readonly logger = new Logger(EmployeeWorkScheduleService.name);

  constructor(
    @InjectRepository(EmployeeWorkSchedule)
    private readonly schedules: Repository<EmployeeWorkSchedule>,
    // DataSource 仅用于 upsert 前确认员工存在；单测可直接省略（@Optional）。
    @Optional()
    private readonly dataSource?: DataSource,
  ) {}

  /** 读某员工的工作时段窗；未配置返回 null（由调用方按默认全时处理）。 */
  async getByEmployee(
    employeeId: string,
  ): Promise<EmployeeWorkSchedule | null> {
    return this.schedules.findOne({ where: { employeeId } });
  }

  /**
   * 新建或更新员工工作时段窗（employeeId 为唯一键的原子 UPSERT）。
   *
   * 不用「先查再 amend 全字段」的无状态 UPDATE：以 `employeeId` 冲突键的
   * INSERT ... ON CONFLICT DO UPDATE 落库，并发两次保存只有一行、后写者胜，
   * 不会产生两行或互相覆盖 createdAt。
   */
  async upsert(
    employeeId: string,
    input: UpsertEmployeeWorkScheduleInput,
    viewer?: AuthUser | null,
  ): Promise<EmployeeWorkSchedule> {
    const enabled = input?.enabled === undefined ? true : input.enabled;
    const timezone =
      input?.timezone === undefined
        ? WORK_SCHEDULE_DEFAULT_TIMEZONE
        : String(input.timezone).trim();
    const candidate = {
      startHour: input?.startHour,
      endHour: input?.endHour,
      timezone,
      workDays: input?.workDays,
    };
    const issues = validateWorkSchedule(candidate);
    if (typeof enabled !== "boolean") issues.unshift("enabled 必须是布尔值");
    if (issues.length > 0) {
      throw workScheduleError("WORK_SCHEDULE_INVALID", {
        reason: issues.join("；"),
      });
    }

    await this.assertEmployeeExists(employeeId);

    const workDays = [...new Set(input.workDays)].sort((a, b) => a - b);
    // adr-026-exempt: 以 employeeId 冲突键的原子 UPSERT（ON CONFLICT DO UPDATE），
    // 不是读旧快照回写的无条件 update。
    await this.schedules.upsert(
      {
        employeeId,
        enabled,
        startHour: input.startHour,
        endHour: input.endHour,
        timezone,
        workDays,
        updatedAt: new Date(),
      },
      { conflictPaths: ["employeeId"], skipUpdateIfNoValuesChanged: false },
    );
    const saved = await this.schedules.findOne({ where: { employeeId } });
    if (!saved) {
      throw workScheduleError("WORK_SCHEDULE_WRITE_FAILED", { employeeId });
    }
    this.logger.debug(
      `employee work schedule upserted: employeeId=${employeeId} by=${viewer?.username ?? "system"}`,
    );
    return saved;
  }

  /**
   * 是否处于工作时段窗内。无 schedule / enabled=false → 默认允许（全时）。
   * 只读，不写任何状态。
   */
  async isWithinWorkWindow(
    employeeId: string,
    now: Date = new Date(),
  ): Promise<WorkWindowDecision> {
    const schedule = await this.getByEmployee(employeeId);
    if (!schedule || !schedule.enabled) return { allowed: true };
    return this.decide(now, schedule);
  }

  /**
   * 定时路径（scheduled）专用只读评估：窗外返回 allowed=false + reason +
   * nextWindowStart。人工派发 / manual 调用不走本方法，也不受工作时段限制。
   */
  async evaluateScheduled(
    employeeId: string,
    now: Date = new Date(),
  ): Promise<ScheduledWorkWindowEvaluation> {
    const schedule = await this.getByEmployee(employeeId);
    if (!schedule || !schedule.enabled) {
      return { allowed: true, nextWindowStart: null };
    }
    try {
      if (withinWorkWindow(now, schedule)) {
        return { allowed: true, nextWindowStart: null };
      }
      return {
        allowed: false,
        reason: WORK_SCHEDULE_OUTSIDE_WINDOW_REASON,
        nextWindowStart: nextWindowStart(now, schedule),
      };
    } catch (error) {
      if (error instanceof WorkScheduleValidationError) {
        throw workScheduleError("WORK_SCHEDULE_INVALID", {
          reason: error.message,
        });
      }
      throw error;
    }
  }

  private decide(
    now: Date,
    schedule: EmployeeWorkSchedule,
  ): WorkWindowDecision {
    try {
      if (withinWorkWindow(now, schedule)) return { allowed: true };
    } catch (error) {
      if (error instanceof WorkScheduleValidationError) {
        throw workScheduleError("WORK_SCHEDULE_INVALID", {
          reason: error.message,
        });
      }
      throw error;
    }
    return { allowed: false, reason: WORK_SCHEDULE_OUTSIDE_WINDOW_REASON };
  }

  private async assertEmployeeExists(employeeId: string): Promise<void> {
    if (!this.dataSource) return;
    const rows = (await this.dataSource.query(
      'SELECT "id" FROM "employee" WHERE "id" = $1 LIMIT 1',
      [employeeId],
    )) as Array<{ id?: string }>;
    if (!Array.isArray(rows) || rows.length === 0) {
      throw workScheduleError("WORK_SCHEDULE_EMPLOYEE_NOT_FOUND", {
        employeeId,
      });
    }
  }
}
