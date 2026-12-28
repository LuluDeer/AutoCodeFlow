import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, type FindOptionsWhere, Repository } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { UserRole } from "../users/entities/user.entity";
import {
  GoalDetailDto,
  GoalPageDto,
  GoalViewDto,
  MilestoneViewDto,
  type AddMilestoneDto,
  type CreateGoalDto,
  type GoalTransitionAction,
  type ListGoalsQueryDto,
  type ToggleMilestoneDto,
  type TransitionGoalDto,
  type UpdateGoalDto,
  type UpdateMilestoneDto,
} from "./dto/goal.dto";
import {
  EmployeeGoal,
  GOAL_TERMINAL_STATUSES,
  type GoalStatus,
} from "./entities/employee-goal.entity";
import {
  EmployeeGoalMilestone,
  type MilestoneStatus,
} from "./entities/employee-goal-milestone.entity";

/** 终态目标不再接受状态流转。 */
const TERMINAL = new Set<GoalStatus>(GOAL_TERMINAL_STATUSES);

/**
 * 状态机（CAS 条件更新）：动作 → 允许的当前状态集合 + 目标状态。
 *
 * 全部走 `repo.update({ id, status: expected }, { status: next, version+1 })`，
 * 不做无条件读后 save（ADR-026）。
 */
const TRANSITION_RULES: Record<
  GoalTransitionAction,
  { from: GoalStatus[]; to: GoalStatus; audit: string }
> = {
  pause: {
    from: ["active"],
    to: "paused",
    audit: "employee_goal.pause",
  },
  resume: {
    from: ["paused", "waiting_user"],
    to: "active",
    audit: "employee_goal.resume",
  },
  markWaitingUser: {
    from: ["active", "paused"],
    to: "waiting_user",
    audit: "employee_goal.waiting_user",
  },
  complete: {
    from: ["active", "waiting_user", "paused"],
    to: "completed",
    audit: "employee_goal.complete",
  },
  cancel: {
    from: ["active", "waiting_user", "paused"],
    to: "cancelled",
    audit: "employee_goal.cancel",
  },
};

/** 里程碑进度重算结果。 */
interface ProgressResult {
  total: number;
  done: number;
  skipped: number;
  progress: number;
}

@Injectable()
export class EmployeeGoalService {
  private readonly logger = new Logger(EmployeeGoalService.name);

  constructor(
    @InjectRepository(EmployeeGoal)
    private readonly goalRepo: Repository<EmployeeGoal>,
    @InjectRepository(EmployeeGoalMilestone)
    private readonly milestoneRepo: Repository<EmployeeGoalMilestone>,
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @InjectRepository(EmployeeGrant)
    private readonly grantRepo: Repository<EmployeeGrant>,
    // 审计旁路：standalone 单测 / 裁剪装配没有 AuditModule 时为 null；
    // 生产由 @Global() 的 AuditModule 提供。审计失败不阻断业务写。
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ── 权限谓词 ──────────────────────────────────────────────────────────

  /**
   * 当前用户对某员工是否持有**有效**授权：
   * `principal_kind='user'` + `status='active'` +（`expiryAt` 为空或未过期）。
   * 状态与有效期字段逐项核对，不做内存隐式授权（对齐 ADR-047）。
   */
  private async hasValidGrant(
    employeeId: string,
    userId: number,
  ): Promise<boolean> {
    const grant = await this.grantRepo.findOne({
      where: {
        employeeId,
        userId,
        principalKind: "user",
        status: "active",
      },
    });
    if (!grant) return false;
    if (grant.expiryAt && grant.expiryAt.getTime() <= Date.now()) return false;
    return true;
  }

  /**
   * 当前用户可访问的员工 id 集合；`null` 表示 ADMIN（全量，不收窄）。
   * 普通用户 = 名下持有有效授权的员工。
   */
  private async accessibleEmployeeIds(
    user: AuthUser,
  ): Promise<string[] | null> {
    if (user.role === UserRole.ADMIN) return null;
    const grants = await this.grantRepo.find({
      where: { userId: user.id, principalKind: "user", status: "active" },
    });
    const now = Date.now();
    return grants
      .filter((g) => !g.expiryAt || g.expiryAt.getTime() > now)
      .map((g) => g.employeeId);
  }

  /** 建目标前校验：ADMIN 或对该员工持有有效授权；否则 403。 */
  private async assertEmployeeAccessible(
    user: AuthUser,
    employeeId: string,
  ): Promise<void> {
    if (user.role === UserRole.ADMIN) return;
    if (await this.hasValidGrant(employeeId, user.id)) return;
    throw new AppError(ErrorCode.GOAL_FORBIDDEN, { employeeId });
  }

  /**
   * 读 / 写目标前校验：ADMIN、持有有效授权、或是目标创建者。
   * 不满足时与「目标不存在」同形 404，避免存在性枚举预言机。
   */
  private async assertGoalAccessible(
    user: AuthUser,
    goal: EmployeeGoal,
  ): Promise<void> {
    if (user.role === UserRole.ADMIN) return;
    if (await this.hasValidGrant(goal.employeeId, user.id)) return;
    if (goal.creatorUserId === user.id) return;
    throw new AppError(ErrorCode.GOAL_NOT_FOUND, { goalId: goal.id });
  }

  // ── 查询 ────────────────────────────────────────────────────────────────

  /** 当前用户可访问的员工（前端选择器用）。 */
  async listAccessibleEmployees(
    user: AuthUser,
  ): Promise<{ id: string; name: string }[]> {
    const accessible = await this.accessibleEmployeeIds(user);
    const employees =
      accessible === null
        ? await this.employeeRepo.find({ order: { name: "ASC" } })
        : await this.employeeRepo.find({
            where: { id: In(accessible) },
            order: { name: "ASC" },
          });
    return employees.map((e) => ({ id: e.id, name: e.name }));
  }

  /** 分页目标列表（SQL skip/take + total；状态 / 员工过滤）。 */
  async list(user: AuthUser, query: ListGoalsQueryDto): Promise<GoalPageDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const accessible = await this.accessibleEmployeeIds(user);

    const where: FindOptionsWhere<EmployeeGoal> = {};
    if (query.employeeId) {
      if (accessible !== null && !accessible.includes(query.employeeId)) {
        throw new AppError(ErrorCode.GOAL_FORBIDDEN, {
          employeeId: query.employeeId,
        });
      }
      where.employeeId = query.employeeId;
    } else if (accessible !== null) {
      where.employeeId = In(accessible);
    }
    if (query.status) where.status = query.status;

    const [rows, total] = await this.goalRepo.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    return {
      data: rows.map(this.toGoalView),
      total,
      page,
      pageSize,
    };
  }

  /** 目标详情（含里程碑 + 收口建议提示）。 */
  async getDetail(user: AuthUser, goalId: string): Promise<GoalDetailDto> {
    const goal = await this.goalRepo.findOne({ where: { id: goalId } });
    if (!goal) {
      throw new AppError(ErrorCode.GOAL_NOT_FOUND, { goalId });
    }
    await this.assertGoalAccessible(user, goal);
    return this.toDetail(goal, await this.listMilestones(goalId));
  }

  // ── 写：目标 ────────────────────────────────────────────────────────────

  /** 新建目标。 */
  async create(user: AuthUser, dto: CreateGoalDto): Promise<GoalViewDto> {
    const title = dto.title.trim();
    const objective = dto.objective.trim();
    if (!title || !objective) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "title / objective 不能为空",
      });
    }

    const employee = await this.employeeRepo.findOne({
      where: { id: dto.employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, {
        employeeId: dto.employeeId,
      });
    }
    await this.assertEmployeeAccessible(user, dto.employeeId);

    const dueAt = this.parseDate(dto.dueAt, "dueAt");
    const goal = this.goalRepo.create({
      employeeId: dto.employeeId,
      title,
      objective,
      status: "active",
      priority: dto.priority ?? "normal",
      dueAt,
      creatorUserId: user.id,
      creatorName: user.username ?? null,
      progress: 0,
      latestSummary: dto.latestSummary?.trim() ?? null,
      version: 1,
      completedAt: null,
    });
    const saved = await this.goalRepo.save(goal);

    await this.writeAudit({
      userId: user.id,
      username: user.username,
      action: "employee_goal.create",
      resource: "employee_goal",
      resourceId: saved.id,
      detail: { employeeId: saved.employeeId, title: saved.title },
    });
    return this.toGoalView(saved);
  }

  /** 更新目标基本信息（不含状态流转）。 */
  async update(
    user: AuthUser,
    goalId: string,
    dto: UpdateGoalDto,
  ): Promise<GoalDetailDto> {
    const goal = await this.goalRepo.findOne({ where: { id: goalId } });
    if (!goal) {
      throw new AppError(ErrorCode.GOAL_NOT_FOUND, { goalId });
    }
    await this.assertGoalAccessible(user, goal);
    recordOwnershipAssertion("employee-goal", "write");

    const patch: Partial<EmployeeGoal> = {};
    if (dto.title !== undefined) {
      const title = dto.title.trim();
      if (!title) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "title 不能为空",
        });
      }
      patch.title = title;
    }
    if (dto.objective !== undefined) {
      const objective = dto.objective.trim();
      if (!objective) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "objective 不能为空",
        });
      }
      patch.objective = objective;
    }
    if (dto.priority !== undefined) patch.priority = dto.priority;
    if (dto.dueAt !== undefined)
      patch.dueAt = this.parseDate(dto.dueAt, "dueAt");
    if (dto.latestSummary !== undefined) {
      patch.latestSummary = dto.latestSummary.trim() || null;
    }

    // 期望版本 CAS（W3-4）：传了 expectedVersion 时把 version 条件并入 WHERE，
    // 0 行受影响即版本冲突（目标已被他人并发推进）；不传保持原行为兼容。
    const versionCondition =
      dto.expectedVersion !== undefined ? { version: dto.expectedVersion } : {};
    const updateResult = await this.goalRepo.update(
      { id: goal.id, ...versionCondition },
      { ...patch, version: () => '"version" + 1' },
    );
    if (dto.expectedVersion !== undefined && !updateResult.affected) {
      throw new AppError(ErrorCode.GOAL_VERSION_CONFLICT, { goalId });
    }

    await this.writeAudit({
      userId: user.id,
      username: user.username,
      action: "employee_goal.update",
      resource: "employee_goal",
      resourceId: goal.id,
      detail: { fields: Object.keys(patch) },
    });

    const refreshed = await this.goalRepo.findOne({ where: { id: goalId } });
    return this.toDetail(refreshed!, await this.listMilestones(goalId));
  }

  /** 状态流转（CAS：期望当前状态 / 版本必须匹配，否则 409）。 */
  async transition(
    user: AuthUser,
    goalId: string,
    dto: TransitionGoalDto,
  ): Promise<GoalDetailDto> {
    const action = dto.action;
    const goal = await this.goalRepo.findOne({ where: { id: goalId } });
    if (!goal) {
      throw new AppError(ErrorCode.GOAL_NOT_FOUND, { goalId });
    }
    await this.assertGoalAccessible(user, goal);
    recordOwnershipAssertion("employee-goal", "write");

    const rule = TRANSITION_RULES[action];
    if (TERMINAL.has(goal.status) || !rule.from.includes(goal.status)) {
      throw new AppError(ErrorCode.GOAL_INVALID_STATE_TRANSITION, {
        status: goal.status,
        action,
      });
    }

    // 期望版本 CAS（W3-4）：与状态条件并列；0 行受影响即版本冲突。
    const versionCondition =
      dto.expectedVersion !== undefined ? { version: dto.expectedVersion } : {};
    const now = new Date();
    const result = await this.goalRepo.update(
      { id: goal.id, status: goal.status, ...versionCondition },
      {
        status: rule.to,
        version: () => '"version" + 1',
        completedAt: TERMINAL.has(rule.to) ? now : null,
      },
    );
    if (!result.affected) {
      // 0 行：并发 CAS 冲突（别人已推进状态 / 版本），不是目标不存在。
      throw new AppError(ErrorCode.GOAL_VERSION_CONFLICT, { goalId });
    }

    await this.writeAudit({
      userId: user.id,
      username: user.username,
      action: rule.audit,
      resource: "employee_goal",
      resourceId: goal.id,
      detail: { from: goal.status, to: rule.to },
    });

    const refreshed = await this.goalRepo.findOne({ where: { id: goalId } });
    return this.toDetail(refreshed!, await this.listMilestones(goalId));
  }

  // ── 写：里程碑 ──────────────────────────────────────────────────────────

  /** 新增里程碑；写完按里程碑重算目标进度。 */
  async addMilestone(
    user: AuthUser,
    goalId: string,
    dto: AddMilestoneDto,
  ): Promise<MilestoneViewDto> {
    const goal = await this.goalRepo.findOne({ where: { id: goalId } });
    if (!goal) {
      throw new AppError(ErrorCode.GOAL_NOT_FOUND, { goalId });
    }
    await this.assertGoalAccessible(user, goal);
    recordOwnershipAssertion("employee-goal", "write");

    const title = dto.title.trim();
    if (!title) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "title 不能为空",
      });
    }
    const position = dto.position ?? (await this.nextMilestonePosition(goalId));

    const milestone = this.milestoneRepo.create({
      goalId,
      title,
      status: "pending",
      position,
      dueAt: this.parseDate(dto.dueAt, "dueAt"),
      note: dto.note?.trim() ?? null,
      completedAt: null,
    });
    const saved = await this.milestoneRepo.save(milestone);
    await this.recalcProgress(goalId);

    await this.writeAudit({
      userId: user.id,
      username: user.username,
      action: "employee_goal.milestone.add",
      resource: "employee_goal",
      resourceId: goalId,
      detail: { milestoneId: saved.id, title: saved.title },
    });
    return this.toMilestoneView(saved);
  }

  /** 更新里程碑基本信息 / 状态。 */
  async updateMilestone(
    user: AuthUser,
    milestoneId: string,
    dto: UpdateMilestoneDto,
  ): Promise<MilestoneViewDto> {
    const milestone = await this.milestoneRepo.findOne({
      where: { id: milestoneId },
    });
    if (!milestone) {
      throw new AppError(ErrorCode.GOAL_MILESTONE_NOT_FOUND, { milestoneId });
    }
    const goal = await this.goalRepo.findOne({
      where: { id: milestone.goalId },
    });
    if (!goal) {
      throw new AppError(ErrorCode.GOAL_NOT_FOUND, {
        goalId: milestone.goalId,
      });
    }
    await this.assertGoalAccessible(user, goal);
    recordOwnershipAssertion("employee-goal", "write");

    const patch: Partial<EmployeeGoalMilestone> = {};
    if (dto.title !== undefined) {
      const title = dto.title.trim();
      if (!title) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "title 不能为空",
        });
      }
      patch.title = title;
    }
    if (dto.status !== undefined) {
      patch.status = dto.status;
      patch.completedAt = dto.status === "done" ? new Date() : null;
    }
    if (dto.note !== undefined) patch.note = dto.note.trim() || null;
    if (dto.dueAt !== undefined) {
      patch.dueAt = this.parseDate(dto.dueAt, "dueAt");
    }
    if (dto.position !== undefined) patch.position = dto.position;

    // adr-026-exempt: 里程碑非状态字段部分更新（note/dueAt/position），按主键 patch 无并发状态机条件
    await this.milestoneRepo.update({ id: milestone.id }, patch);
    await this.recalcProgress(goal.id);

    await this.writeAudit({
      userId: user.id,
      username: user.username,
      action: "employee_goal.milestone.update",
      resource: "employee_goal",
      resourceId: goal.id,
      detail: { milestoneId: milestone.id, fields: Object.keys(patch) },
    });

    const refreshed = await this.milestoneRepo.findOne({
      where: { id: milestoneId },
    });
    return this.toMilestoneView(refreshed!);
  }

  /** 删除里程碑；写完重算进度。 */
  async removeMilestone(user: AuthUser, milestoneId: string): Promise<void> {
    const milestone = await this.milestoneRepo.findOne({
      where: { id: milestoneId },
    });
    if (!milestone) {
      throw new AppError(ErrorCode.GOAL_MILESTONE_NOT_FOUND, { milestoneId });
    }
    const goal = await this.goalRepo.findOne({
      where: { id: milestone.goalId },
    });
    if (!goal) {
      throw new AppError(ErrorCode.GOAL_NOT_FOUND, {
        goalId: milestone.goalId,
      });
    }
    await this.assertGoalAccessible(user, goal);
    recordOwnershipAssertion("employee-goal", "write");

    await this.milestoneRepo.delete({ id: milestone.id });
    await this.recalcProgress(goal.id);

    await this.writeAudit({
      userId: user.id,
      username: user.username,
      action: "employee_goal.milestone.remove",
      resource: "employee_goal",
      resourceId: goal.id,
      detail: { milestoneId: milestone.id },
    });
  }

  /** 勾选 / 取消勾选里程碑；写完重算进度。 */
  async toggleMilestone(
    user: AuthUser,
    milestoneId: string,
    dto: ToggleMilestoneDto,
  ): Promise<MilestoneViewDto> {
    const milestone = await this.milestoneRepo.findOne({
      where: { id: milestoneId },
    });
    if (!milestone) {
      throw new AppError(ErrorCode.GOAL_MILESTONE_NOT_FOUND, { milestoneId });
    }
    const goal = await this.goalRepo.findOne({
      where: { id: milestone.goalId },
    });
    if (!goal) {
      throw new AppError(ErrorCode.GOAL_NOT_FOUND, {
        goalId: milestone.goalId,
      });
    }
    await this.assertGoalAccessible(user, goal);
    recordOwnershipAssertion("employee-goal", "write");

    const status: MilestoneStatus = dto.done ? "done" : "pending";
    // adr-026-exempt: 里程碑完成勾选幂等写（done 布尔映射 status），按里程碑主键写目标状态即幂等
    await this.milestoneRepo.update(
      { id: milestone.id },
      {
        status,
        completedAt: dto.done ? new Date() : null,
      },
    );
    await this.recalcProgress(goal.id);

    await this.writeAudit({
      userId: user.id,
      username: user.username,
      action: "employee_goal.milestone.toggle",
      resource: "employee_goal",
      resourceId: goal.id,
      detail: { milestoneId: milestone.id, done: dto.done },
    });

    const refreshed = await this.milestoneRepo.findOne({
      where: { id: milestoneId },
    });
    return this.toMilestoneView(refreshed!);
  }

  // ── 内部工具 ────────────────────────────────────────────────────────────

  private async listMilestones(
    goalId: string,
  ): Promise<EmployeeGoalMilestone[]> {
    return this.milestoneRepo.find({
      where: { goalId },
      order: { position: "ASC", createdAt: "ASC" },
    });
  }

  private async nextMilestonePosition(goalId: string): Promise<number> {
    const rows = await this.milestoneRepo.find({ where: { goalId } });
    const max = rows.reduce((acc, m) => Math.max(acc, m.position), -1);
    return max + 1;
  }

  /**
   * 按里程碑重算目标进度：分母剔除 skipped（跳过不计入阻塞），
   * 0..100 闭区间。全部里程碑 done/skipped 不强制自动收口目标。
   */
  private async recalcProgress(goalId: string): Promise<ProgressResult> {
    const milestones = await this.listMilestones(goalId);
    const total = milestones.length;
    const done = milestones.filter((m) => m.status === "done").length;
    const skipped = milestones.filter((m) => m.status === "skipped").length;
    const effective = total - skipped;
    const progress = effective <= 0 ? 0 : Math.round((done / effective) * 100);
    // adr-026-exempt: progress 为里程碑列表实时重算的派生汇总值（非源状态），按 goalId 重算覆盖幂等
    await this.goalRepo.update(
      { id: goalId },
      { progress: Math.min(100, Math.max(0, progress)) },
    );
    return { total, done, skipped, progress };
  }

  private parseDate(value: string | undefined, field: string): Date | null {
    if (value === undefined || value === null) return null;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `${field} 不是合法的 ISO 时间`,
      });
    }
    return parsed;
  }

  private toGoalView(goal: EmployeeGoal): GoalViewDto {
    return {
      id: goal.id,
      employeeId: goal.employeeId,
      title: goal.title,
      objective: goal.objective,
      status: goal.status,
      priority: goal.priority,
      progress: goal.progress,
      version: goal.version,
      dueAt: goal.dueAt,
      latestSummary: goal.latestSummary,
      creatorName: goal.creatorName,
      completedAt: goal.completedAt,
      createdAt: goal.createdAt,
      updatedAt: goal.updatedAt,
    };
  }

  private toMilestoneView(m: EmployeeGoalMilestone): MilestoneViewDto {
    return {
      id: m.id,
      goalId: m.goalId,
      title: m.title,
      status: m.status,
      position: m.position,
      dueAt: m.dueAt,
      note: m.note,
      completedAt: m.completedAt,
    };
  }

  private toDetail(
    goal: EmployeeGoal,
    milestones: EmployeeGoalMilestone[],
  ): GoalDetailDto {
    const suggestComplete =
      !TERMINAL.has(goal.status) &&
      milestones.length > 0 &&
      milestones.every((m) => m.status === "done" || m.status === "skipped");
    return {
      ...this.toGoalView(goal),
      milestones: milestones.map(this.toMilestoneView),
      suggestComplete,
    };
  }

  /** 审计旁路：只记元数据，失败只 warn，不影响已成功的业务写。 */
  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `employee-goal audit write failed (fail-open): action=${payload.action} ` +
          `resourceId=${payload.resourceId ?? "-"} err=${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }
}
