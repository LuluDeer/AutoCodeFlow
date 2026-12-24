import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, FindOptionsWhere, Repository } from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { User, UserRole } from "../users/entities/user.entity";
import {
  MS_PER_DAY,
  ONBOARDING_ITEMS_MAX,
  type OnboardingRunStatus,
} from "./onboarding.constants";
import { OnboardingError } from "./onboarding.errors";
import {
  OnboardingTemplate,
  type OnboardingTemplateItem,
} from "./entities/onboarding-template.entity";
import {
  OnboardingRun,
  type OnboardingRunItem,
} from "./entities/onboarding-run.entity";
import type {
  CreateOnboardingRunDto,
  CreateOnboardingTemplateDto,
  ListOnboardingRunsQueryDto,
  ListOnboardingTemplatesQueryDto,
  OnboardingTemplateItemDto,
  PatchOnboardingRunItemDto,
  UpdateOnboardingTemplateDto,
} from "./dto/onboarding.dto";
import type {
  OnboardingRunListDto,
  OnboardingRunProgressDto,
  OnboardingRunViewDto,
  OnboardingTemplateListDto,
  OnboardingTemplateViewDto,
} from "./dto/onboarding-view.dto";

/** 站内通知 kind（收件箱消费方按它渲染）。 */
const NOTIFY_KIND_RUN_CREATED = "onboarding.run_created";

/**
 * W6-3 入职清单服务。
 *
 * ## 边界
 *
 * - **模板**：写面 ADMIN-only（controller 级 `@Roles`）；读面对非管理员只暴露
 *   `enabled = true` 的行（停用模板对业务用户不可见，不存在按 id 读端点）。
 * - **实例**：创建 / 勾选 / 备注 / 完成 / 取消对所有登录用户开放，但服务层按
 *   「员工本人 / 主管 / ADMIN」三重谓词收口：读越权与不存在同形 404（不泄露
 *   存在性），写越权显式 403（前端要能区分「不是你的清单」与「清单没了」）。
 * - **时间**：模板项只存相对偏移 `dueOffsetDays`；实例化时按
 *   `startedAt + n 天` 算成绝对 `dueAt`（存 ISO 字符串，jsonb 往返形状稳定）。
 *   整套实例的 `dueAt` 取各项最大值，用于列表排序 / 概览提醒。
 * - **终态**：completed / cancelled 为终态，清单项不可再改；重复 complete /
 *   cancel 幂等（条件 UPDATE 命中 0 行时按当前状态决定幂等返回或 409）。
 *
 * ## 依赖
 *
 * `AuditService` / `UserNotificationService` 均 `@Optional()`（与 W6-1 委托
 * 同款）：standalone 单测 / 裁剪装配缺席时降级为「不审计 / 不投递但业务成功」，
 * 通知失败只 warn，不阻断创建主链。
 */
@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);

  constructor(
    @InjectRepository(OnboardingTemplate)
    private readonly templates: Repository<OnboardingTemplate>,
    @InjectRepository(OnboardingRun)
    private readonly runs: Repository<OnboardingRun>,
    // 只读实体：校验员工 / 主管账号存在且启用，不做任何写入。
    @InjectRepository(User)
    private readonly users: Repository<User>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly notifications: UserNotificationService | null = null,
  ) {}

  // ── 模板 ────────────────────────────────────────────────────────────────

  /** 模板列表：ADMIN 全量（可按 enabled 过滤）；其他登录用户只看启用的行。 */
  async listTemplates(
    user: AuthUser,
    query: ListOnboardingTemplatesQueryDto = {},
  ): Promise<OnboardingTemplateListDto> {
    const isAdmin = user.role === UserRole.ADMIN;
    const where: FindOptionsWhere<OnboardingTemplate> = {};
    if (query.department?.trim()) {
      where.department = query.department.trim();
    }
    if (!isAdmin) {
      where.enabled = true;
    } else if (query.enabled !== undefined) {
      where.enabled = query.enabled === "true";
    }
    const rows = await this.templates.find({
      where,
      order: { createdAt: "DESC" },
    });
    return { items: rows.map((row) => this.toTemplateView(row)) };
  }

  /** 新建模板（ADMIN）：清单项 key 必须非空且互不重复。 */
  async createTemplate(
    user: AuthUser,
    dto: CreateOnboardingTemplateDto,
  ): Promise<OnboardingTemplateViewDto> {
    const items = this.normalizeItems(dto.items);
    const entity = this.templates.create({
      name: dto.name.trim(),
      description: dto.description?.trim() || null,
      department: dto.department?.trim() || null,
      roleKey: dto.roleKey?.trim() || null,
      items,
      enabled: dto.enabled ?? true,
      createdByUserId: String(user.id),
    });
    await this.templates.insert(entity);
    const saved = await this.templates.findOneOrFail({
      where: { id: entity.id },
    });
    await this.writeAudit(user, "onboarding.template_create", saved.id, {
      name: saved.name,
      itemCount: saved.items.length,
    });
    return this.toTemplateView(saved);
  }

  /** 更新模板（ADMIN）：字段级可选；传 items 即整组替换（同样做 key 去重）。 */
  async updateTemplate(
    user: AuthUser,
    id: string,
    dto: UpdateOnboardingTemplateDto,
  ): Promise<OnboardingTemplateViewDto> {
    const row = await this.templates.findOne({ where: { id } });
    if (!row) throw new OnboardingError("ONBOARDING_TEMPLATE_NOT_FOUND");

    const patch: Partial<OnboardingTemplate> = {};
    if (dto.name !== undefined) patch.name = dto.name.trim();
    if (dto.description !== undefined) {
      patch.description = dto.description?.trim() || null;
    }
    if (dto.department !== undefined) {
      patch.department = dto.department?.trim() || null;
    }
    if (dto.roleKey !== undefined) {
      patch.roleKey = dto.roleKey?.trim() || null;
    }
    if (dto.items !== undefined) patch.items = this.normalizeItems(dto.items);
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;

    if (Object.keys(patch).length > 0) {
      // adr-026-exempt: 模板只有可编辑字段（名称/部门/条目/enabled），没有状态机列；
      // 写面已限 ADMIN，并发编辑按「后写生效」是产品语义。
      await this.templates.update({ id }, patch);
    }
    const saved = await this.templates.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "onboarding.template_update", id, {
      fields: Object.keys(patch),
    });
    return this.toTemplateView(saved);
  }

  /**
   * 删除模板（ADMIN）：已有实例时拒绝（409）。
   *
   * 库级 `fk_onboarding_runs_template` 是并发兜底；这里预检是为了给出可读的
   * 业务错误，而不是把 PG 外键错误冒泡成 500。
   */
  async removeTemplate(user: AuthUser, id: string): Promise<void> {
    const row = await this.templates.findOne({ where: { id } });
    if (!row) throw new OnboardingError("ONBOARDING_TEMPLATE_NOT_FOUND");
    const used = await this.runs.count({ where: { templateId: id } });
    if (used > 0) {
      throw new OnboardingError("ONBOARDING_TEMPLATE_IN_USE", { count: used });
    }
    await this.templates.delete({ id });
    await this.writeAudit(user, "onboarding.template_delete", id, {
      name: row.name,
    });
  }

  // ── 实例 ────────────────────────────────────────────────────────────────

  /**
   * 实例列表。
   *
   * 视角：`mine=employee` 我作为员工入职的；`mine=manager` 我作为主管管理的；
   * 缺省 = 两者并集；ADMIN 缺省看全量。`status` 对所有视角生效。
   */
  async listRuns(
    user: AuthUser,
    query: ListOnboardingRunsQueryDto = {},
  ): Promise<OnboardingRunListDto> {
    const me = String(user.id);
    const isAdmin = user.role === UserRole.ADMIN;
    const status = query.status;
    const order = { createdAt: "DESC" } as const;

    // 单视角用单对象 where；「我的 / 我管理的」并集用数组（OR）。刻意不用
    // `[{}]` 表示 ADMIN 全量——空条件对象在 OR 数组里可能被拼成空谓词，
    // 直接省略 where 才是「无过滤」的稳定写法。
    let rows: OnboardingRun[];
    if (query.mine === "employee") {
      rows = await this.runs.find({
        where: { employeeUserId: me, ...(status ? { status } : {}) },
        order,
      });
    } else if (query.mine === "manager") {
      rows = await this.runs.find({
        where: { managerUserId: me, ...(status ? { status } : {}) },
        order,
      });
    } else if (isAdmin) {
      rows = await this.runs.find({
        where: status ? { status } : {},
        order,
      });
    } else {
      const filter = status ? { status } : {};
      rows = await this.runs.find({
        where: [
          { employeeUserId: me, ...filter },
          { managerUserId: me, ...filter },
        ],
        order,
      });
    }
    return { items: rows.map((row) => this.toRunView(row)) };
  }

  /**
   * 给新员工实例化清单：事务内复制模板项、按 `dueOffsetDays` 算绝对 dueAt，
   * 并落整套实例的收口期限（各项最大值）。成功后给员工与主管各发一条站内
   * 通知（fail-open，失败只 warn）。
   */
  async createRun(
    user: AuthUser,
    dto: CreateOnboardingRunDto,
  ): Promise<OnboardingRunViewDto> {
    const template = await this.templates.findOne({
      where: { id: dto.templateId },
    });
    if (!template) throw new OnboardingError("ONBOARDING_TEMPLATE_NOT_FOUND");
    if (!template.enabled) {
      throw new OnboardingError("ONBOARDING_TEMPLATE_DISABLED");
    }

    const employeeUserId = dto.employeeUserId.trim();
    const managerUserId = dto.managerUserId?.trim() || null;
    await this.assertActiveUser(employeeUserId);
    if (managerUserId) await this.assertActiveUser(managerUserId);

    const startedAt = new Date();
    const items = this.buildRunItems(template.items, startedAt);
    const dueAt = this.maxDueAt(items);

    const saved = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(OnboardingRun);
      const entity = repo.create({
        templateId: template.id,
        employeeUserId,
        managerUserId,
        status: "active" as OnboardingRunStatus,
        startedAt,
        dueAt,
        items,
        completedAt: null,
        createdByUserId: String(user.id),
      });
      return repo.save(entity);
    });

    await this.writeAudit(user, "onboarding.run_create", saved.id, {
      templateId: template.id,
      employeeUserId,
      managerUserId,
      itemCount: items.length,
    });
    await this.notifyRunCreated(saved, template.name);
    return this.toRunView(saved);
  }

  /** 实例详情：非参与者与不存在同形 404。 */
  async getRun(user: AuthUser, id: string): Promise<OnboardingRunViewDto> {
    const row = await this.loadRunForRead(user, id);
    return this.toRunView(row);
  }

  /**
   * 勾选 / 取消勾选与备注：仅员工本人、主管或 ADMIN；终态实例拒绝修改。
   *
   * 并发口径：整组 items 读-改-写（JSONB 原地更新）。不同清单项被并发勾选时
   * 后写者覆盖先写者；终态流转（complete/cancel）走条件 UPDATE，不受此影响。
   */
  async patchRunItem(
    user: AuthUser,
    id: string,
    key: string,
    dto: PatchOnboardingRunItemDto,
  ): Promise<OnboardingRunViewDto> {
    const row = await this.runs.findOne({ where: { id } });
    if (!row) throw new OnboardingError("ONBOARDING_RUN_NOT_FOUND");
    if (!this.canWriteRun(user, row)) {
      throw new OnboardingError("ONBOARDING_FORBIDDEN");
    }
    if (row.status !== "active") {
      throw new OnboardingError("ONBOARDING_INVALID_STATE", {
        status: row.status,
      });
    }

    const index = row.items.findIndex((item) => item.key === key);
    if (index < 0) {
      throw new OnboardingError("ONBOARDING_ITEM_NOT_FOUND", { key });
    }

    const items = row.items.map((item) => ({ ...item }));
    const target = items[index];
    if (dto.done !== undefined) {
      if (dto.done && !target.done) {
        target.doneAt = new Date().toISOString();
      } else if (!dto.done) {
        target.doneAt = null;
      }
      target.done = dto.done;
    }
    if (dto.note !== undefined) {
      const note = dto.note?.trim() || null;
      target.note = note;
    }

    // 终态围栏：并发 complete/cancel 先落库时这里命中 0 行，抛 409 而不是把
    // items 覆盖回已结束的清单（ADR-026：读取时刻的状态进 WHERE）。
    const written = await this.runs.update({ id, status: "active" }, { items });
    if (!written.affected) {
      throw new OnboardingError("ONBOARDING_INVALID_STATE", {
        status: row.status,
      });
    }
    const saved = await this.runs.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "onboarding.run_item_update", id, {
      key,
      done: target.done,
    });
    return this.toRunView(saved);
  }

  /**
   * 完成入职清单：终态流转用条件 UPDATE（`status='active'`），并发重复提交
   * 只有一次命中；命中 0 行时读回当前状态——已是 completed 则幂等返回，
   * cancelled 则 409。
   */
  async completeRun(user: AuthUser, id: string): Promise<OnboardingRunViewDto> {
    return this.transitionRun(user, id, "completed");
  }

  /** 取消入职清单：语义与幂等口径同 completeRun。 */
  async cancelRun(user: AuthUser, id: string): Promise<OnboardingRunViewDto> {
    return this.transitionRun(user, id, "cancelled");
  }

  /** 进度：total / done / overdue（仅 active 实例统计逾期）+ 完成百分比。 */
  async getRunProgress(
    user: AuthUser,
    id: string,
  ): Promise<OnboardingRunProgressDto> {
    const row = await this.loadRunForRead(user, id);
    return this.progressOf(row);
  }

  // ── 内部工具 ────────────────────────────────────────────────────────────

  private async loadRunForRead(
    user: AuthUser,
    id: string,
  ): Promise<OnboardingRun> {
    const row = await this.runs.findOne({ where: { id } });
    // 非参与者与不存在同形：不泄露「这个 id 存在但不是你的」。
    if (!row || !this.canWriteRun(user, row)) {
      throw new OnboardingError("ONBOARDING_RUN_NOT_FOUND");
    }
    return row;
  }

  /** 写权限谓词：员工本人 / 主管 / ADMIN。 */
  private canWriteRun(user: AuthUser, row: OnboardingRun): boolean {
    if (user.role === UserRole.ADMIN) return true;
    const me = String(user.id);
    return row.employeeUserId === me || row.managerUserId === me;
  }

  private async transitionRun(
    user: AuthUser,
    id: string,
    next: Exclude<OnboardingRunStatus, "active">,
  ): Promise<OnboardingRunViewDto> {
    const row = await this.runs.findOne({ where: { id } });
    if (!row) throw new OnboardingError("ONBOARDING_RUN_NOT_FOUND");
    if (!this.canWriteRun(user, row)) {
      throw new OnboardingError("ONBOARDING_FORBIDDEN");
    }

    // 幂等：已是目标终态直接返回（不刷新 completedAt）。
    if (row.status === next) return this.toRunView(row);
    if (row.status !== "active") {
      throw new OnboardingError("ONBOARDING_INVALID_STATE", {
        status: row.status,
      });
    }

    const result = await this.runs.update(
      { id, status: "active" },
      {
        status: next,
        completedAt: next === "completed" ? new Date() : null,
      },
    );
    if (!result.affected) {
      // 并发窗口内被他人先改：读回当前状态决定幂等 / 409。
      const current = await this.runs.findOne({ where: { id } });
      if (!current) throw new OnboardingError("ONBOARDING_RUN_NOT_FOUND");
      if (current.status === next) return this.toRunView(current);
      throw new OnboardingError("ONBOARDING_INVALID_STATE", {
        status: current.status,
      });
    }

    const saved = await this.runs.findOneOrFail({ where: { id } });
    await this.writeAudit(
      user,
      next === "completed"
        ? "onboarding.run_complete"
        : "onboarding.run_cancel",
      id,
      { from: "active" },
    );
    return this.toRunView(saved);
  }

  /** 模板项规范化：去空白、非空 / 上限校验、key 唯一。 */
  private normalizeItems(
    items: OnboardingTemplateItemDto[],
  ): OnboardingTemplateItem[] {
    if (!Array.isArray(items) || items.length === 0) {
      throw new OnboardingError("ONBOARDING_ITEMS_INVALID", {
        max: ONBOARDING_ITEMS_MAX,
      });
    }
    if (items.length > ONBOARDING_ITEMS_MAX) {
      throw new OnboardingError("ONBOARDING_ITEMS_INVALID", {
        max: ONBOARDING_ITEMS_MAX,
      });
    }
    const seen = new Set<string>();
    const out: OnboardingTemplateItem[] = [];
    for (const item of items) {
      const key = item.key.trim();
      if (seen.has(key)) {
        throw new OnboardingError("ONBOARDING_DUPLICATE_ITEM_KEY", { key });
      }
      seen.add(key);
      out.push({
        key,
        title: item.title.trim(),
        description: item.description?.trim() || null,
        ownerRole: item.ownerRole?.trim() || null,
        dueOffsetDays:
          item.dueOffsetDays === undefined || item.dueOffsetDays === null
            ? null
            : item.dueOffsetDays,
      });
    }
    return out;
  }

  /** 模板项 → 实例项：补 dueAt / done / doneAt / note。 */
  private buildRunItems(
    templateItems: OnboardingTemplateItem[],
    startedAt: Date,
  ): OnboardingRunItem[] {
    return templateItems.map((item): OnboardingRunItem => ({
      key: item.key,
      title: item.title,
      description: item.description ?? null,
      ownerRole: item.ownerRole ?? null,
      dueOffsetDays: item.dueOffsetDays ?? null,
      dueAt:
        item.dueOffsetDays === null || item.dueOffsetDays === undefined
          ? null
          : new Date(
              startedAt.getTime() + item.dueOffsetDays * MS_PER_DAY,
            ).toISOString(),
      done: false,
      doneAt: null,
      note: null,
    }));
  }

  /** 整套实例的截止时间 = 各项 dueAt 的最大值（无带期限项则 null）。 */
  private maxDueAt(items: OnboardingRunItem[]): Date | null {
    let max: number | null = null;
    for (const item of items) {
      if (!item.dueAt) continue;
      const at = new Date(item.dueAt).getTime();
      if (Number.isNaN(at)) continue;
      if (max === null || at > max) max = at;
    }
    return max === null ? null : new Date(max);
  }

  private progressOf(row: OnboardingRun): OnboardingRunProgressDto {
    const total = row.items.length;
    const done = row.items.filter((item) => item.done).length;
    const now = Date.now();
    const overdue =
      row.status === "active"
        ? row.items.filter((item) => {
            if (item.done || !item.dueAt) return false;
            const at = new Date(item.dueAt).getTime();
            return !Number.isNaN(at) && at < now;
          }).length
        : 0;
    return {
      runId: row.id,
      status: row.status,
      total,
      done,
      overdue,
      percent: total === 0 ? 0 : Math.round((done / total) * 100),
    };
  }

  /** 员工 / 主管账号必须存在且启用（停用账号不能接新入职清单）。 */
  private async assertActiveUser(userId: string): Promise<void> {
    const numeric = Number(userId);
    if (!Number.isSafeInteger(numeric) || numeric <= 0) {
      throw new OnboardingError("ONBOARDING_USER_INVALID");
    }
    const row = await this.users.findOne({ where: { id: numeric } });
    if (!row || !row.isActive) {
      throw new OnboardingError("ONBOARDING_USER_INVALID");
    }
  }

  private async notifyRunCreated(
    run: OnboardingRun,
    templateName: string,
  ): Promise<void> {
    const notifier = this.notifications;
    if (!notifier) return;
    const payload = {
      runId: run.id,
      templateId: run.templateId,
      templateName,
      employeeUserId: run.employeeUserId,
      managerUserId: run.managerUserId,
      startedAt: run.startedAt.toISOString(),
      dueAt: run.dueAt ? run.dueAt.toISOString() : null,
      total: run.items.length,
    };
    const targets: Array<{ userId: number; role: "employee" | "manager" }> = [
      { userId: Number(run.employeeUserId), role: "employee" },
    ];
    if (run.managerUserId) {
      targets.push({ userId: Number(run.managerUserId), role: "manager" });
    }
    for (const target of targets) {
      if (!Number.isSafeInteger(target.userId) || target.userId <= 0) continue;
      try {
        await notifier.create({
          userId: target.userId,
          kind: NOTIFY_KIND_RUN_CREATED,
          payload: { ...payload, role: target.role },
          severity: "info",
          summary: `入职清单已创建：${templateName}`,
        });
      } catch (err) {
        this.logger.warn(
          `onboarding notify failed (fail-open): run=${run.id} user=${target.userId} ` +
            `err=${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  private async writeAudit(
    user: AuthUser,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "onboarding",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }

  private toTemplateView(row: OnboardingTemplate): OnboardingTemplateViewDto {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      department: row.department,
      roleKey: row.roleKey,
      items: row.items.map((item) => ({
        key: item.key,
        title: item.title,
        description: item.description ?? null,
        ownerRole: item.ownerRole ?? null,
        dueOffsetDays: item.dueOffsetDays ?? null,
      })),
      enabled: row.enabled,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toRunView(row: OnboardingRun): OnboardingRunViewDto {
    return {
      id: row.id,
      templateId: row.templateId,
      employeeUserId: row.employeeUserId,
      managerUserId: row.managerUserId,
      status: row.status,
      startedAt: row.startedAt,
      dueAt: row.dueAt,
      items: row.items.map((item) => ({
        key: item.key,
        title: item.title,
        description: item.description ?? null,
        ownerRole: item.ownerRole ?? null,
        dueOffsetDays: item.dueOffsetDays ?? null,
        dueAt: item.dueAt ?? null,
        done: item.done,
        doneAt: item.doneAt ?? null,
        note: item.note ?? null,
      })),
      completedAt: row.completedAt,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
