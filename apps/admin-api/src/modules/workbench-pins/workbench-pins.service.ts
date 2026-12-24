import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { AuditService } from "../audit/audit.service";
import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { Task } from "../task/entities/task.entity";
import { TaskTemplate } from "../task-template/entities/task-template.entity";
import { isTemplateOwner } from "../task-template/task-template.util";
import {
  type WorkbenchPinTargetType,
  WorkbenchPin,
} from "./entities/workbench-pin.entity";
import { CreateWorkbenchPinDto } from "./dto/create-workbench-pin.dto";
import { ReorderWorkbenchPinsDto } from "./dto/reorder-workbench-pins.dto";
import {
  WorkbenchPinListDto,
  WorkbenchPinOrderResultDto,
  WorkbenchPinViewDto,
} from "./dto/workbench-pin-view.dto";

/** 每用户置顶快捷入口上限。 */
const MAX_PINS_PER_USER = 30;

/** 站内安全页面路径白名单正则：以 `/` 开头，仅允许路径字符，最长 127。 */
const SAFE_PAGE_PATH = /^\/[A-Za-z0-9/_.-]{1,127}$/;

/** 禁止的协议 / 外跳形态（防钓鱼链接）。 */
const FORBIDDEN_PROTOCOL = /^(javascript|data|mailto|tel|ftp|file):/i;

/**
 * 个人工作台置顶快捷入口服务（W5-6）。
 *
 * 归属口径：所有读写按 `userId = 当前用户` 过滤隔离；越权读 / 改 / 删他人 pin
 * 一律 404（不暴露存在性）。目标可见性校验：
 *  - task：ADMIN 全量；非 ADMIN 仅 `ownerUserId === 当前用户`；无主行不可见；
 *  - task_template：官方模板全员可见；自定义模板仅属主或 ADMIN；
 *  - page：站内纯路径，禁 `javascript:` / 协议外跳。
 *
 * 重复 pin 幂等返回已有条目；每用户上限 30 条。
 */
@Injectable()
export class WorkbenchPinsService {
  private readonly logger = new Logger(WorkbenchPinsService.name);

  constructor(
    @InjectRepository(WorkbenchPin)
    private readonly pins: Repository<WorkbenchPin>,
    @InjectRepository(Task)
    private readonly tasks: Repository<Task>,
    @InjectRepository(TaskTemplate)
    private readonly templates: Repository<TaskTemplate>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 当前用户置顶列表，按 `sortOrder` 升序。 */
  async list(user: AuthUser): Promise<WorkbenchPinListDto> {
    const rows = await this.pins.find({
      where: { userId: user.id },
      order: { sortOrder: "ASC", createdAt: "ASC" },
    });
    return { items: rows.map((row) => this.toView(row)) };
  }

  /** 新增置顶；重复目标幂等返回已有条目。 */
  async create(
    user: AuthUser,
    dto: CreateWorkbenchPinDto,
  ): Promise<WorkbenchPinViewDto> {
    const targetRef = dto.targetRef.trim();
    await this.assertVisibleTarget(user, dto.targetType, targetRef);

    const existing = await this.pins.findOne({
      where: { userId: user.id, targetType: dto.targetType, targetRef },
    });
    if (existing) return this.toView(existing);

    const count = await this.pins.count({ where: { userId: user.id } });
    if (count >= MAX_PINS_PER_USER) {
      throw new AppError("WORKBENCH_PIN_LIMIT_EXCEEDED", {
        limit: MAX_PINS_PER_USER,
      });
    }

    const entity = this.pins.create({
      userId: user.id,
      targetType: dto.targetType,
      targetRef,
      title: dto.title?.trim() || null,
      sortOrder: count,
    });
    await this.pins.insert(entity);
    const saved = await this.pins.findOneOrFail({ where: { id: entity.id } });
    await this.writeAudit(user, "workbench_pin.create", saved.id, {
      targetType: saved.targetType,
      targetRef: saved.targetRef,
    });
    return this.toView(saved);
  }

  /** 删除自己的置顶；非本人 / 不存在一律 404。 */
  async remove(user: AuthUser, id: string): Promise<void> {
    const row = await this.pins.findOne({
      where: { id, userId: user.id },
    });
    if (!row) throw new AppError("WORKBENCH_PIN_NOT_FOUND");
    await this.pins.delete({ id: row.id, userId: user.id });
    await this.writeAudit(user, "workbench_pin.delete", row.id, {
      targetType: row.targetType,
      targetRef: row.targetRef,
    });
  }

  /** 批量重排：提交 id 集合必须与当前置顶集合一致且无重复，条件 UPDATE 落 sortOrder。 */
  async reorder(
    user: AuthUser,
    dto: ReorderWorkbenchPinsDto,
  ): Promise<WorkbenchPinOrderResultDto> {
    const ids = dto.ids;
    const deduped = [...new Set(ids)];
    if (deduped.length !== ids.length) {
      throw new AppError("WORKBENCH_PIN_ORDER_INVALID");
    }

    const current = await this.pins.find({ where: { userId: user.id } });
    const currentIds = new Set(current.map((row) => row.id));
    const submitted = new Set(deduped);
    if (
      currentIds.size !== submitted.size ||
      ![...submitted].every((id) => currentIds.has(id))
    ) {
      throw new AppError("WORKBENCH_PIN_ORDER_INVALID");
    }

    for (let index = 0; index < deduped.length; index += 1) {
      await this.pins.update(
        { id: deduped[index], userId: user.id },
        { sortOrder: index },
      );
    }
    await this.writeAudit(user, "workbench_pin.reorder", String(user.id), {
      count: deduped.length,
    });
    return this.list(user);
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
        resource: "workbench_pin",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }

  /** 校验目标存在且当前用户可见；不可见 / 非法一律 400。 */
  private async assertVisibleTarget(
    user: AuthUser,
    targetType: WorkbenchPinTargetType,
    targetRef: string,
  ): Promise<void> {
    if (targetType === "page") {
      this.assertSafePagePath(targetRef);
      return;
    }

    if (!isUuidShape(targetRef)) {
      throw new AppError("WORKBENCH_PIN_TARGET_INVALID");
    }

    if (targetType === "task") {
      const row = await this.tasks.findOne({ where: { id: targetRef } });
      const visible =
        !!row && (user.role === UserRole.ADMIN || row.ownerUserId === user.id);
      if (!visible) throw new AppError("WORKBENCH_PIN_TARGET_INVALID");
      return;
    }

    const row = await this.templates.findOne({ where: { id: targetRef } });
    const visible =
      !!row &&
      (user.role === UserRole.ADMIN ||
        row.isOfficial ||
        isTemplateOwner(row.createdBy, user));
    if (!visible) throw new AppError("WORKBENCH_PIN_TARGET_INVALID");
  }

  /** 站内页面路径安全校验：禁协议外跳、禁协议相对路径、必须为站内纯路径。 */
  private assertSafePagePath(ref: string): void {
    if (
      FORBIDDEN_PROTOCOL.test(ref) ||
      ref.startsWith("//") ||
      !SAFE_PAGE_PATH.test(ref)
    ) {
      throw new AppError("WORKBENCH_PIN_TARGET_INVALID");
    }
  }

  private toView(row: WorkbenchPin): WorkbenchPinViewDto {
    return {
      id: row.id,
      userId: row.userId,
      targetType: row.targetType,
      targetRef: row.targetRef,
      title: row.title,
      sortOrder: row.sortOrder,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
