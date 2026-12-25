import { Cron } from "@nestjs/schedule";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
  In,
  IsNull,
  LessThan,
  LessThanOrEqual,
  Not,
  Repository,
  type FindOptionsWhere,
} from "typeorm";

import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import {
  AlertLevel,
  NotificationService,
} from "../notification/notification.service";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { User, UserRole } from "../users/entities/user.entity";
import {
  SERVICE_REQUEST_FIELD_LABEL_MAX,
  SERVICE_REQUEST_FIELD_KEY_MAX,
  SERVICE_REQUEST_FIELD_OPTION_MAX,
  SERVICE_REQUEST_FIELD_OPTIONS_MAX,
  SERVICE_REQUEST_FIELD_PLACEHOLDER_MAX,
  SERVICE_REQUEST_FIELD_TYPES,
  SERVICE_REQUEST_FIELDS_MAX,
  SERVICE_REQUEST_NAME_MAX,
  SERVICE_REQUEST_SLA_HOURS_MAX,
  SERVICE_REQUEST_SLA_HOURS_MIN,
  SERVICE_REQUEST_SLA_ESCALATION_MIN_HOURS,
  SERVICE_REQUEST_SLA_ESCALATION_NOTIFICATION_KIND,
  SERVICE_REQUEST_SLA_SWEEP_LIMIT,
  SERVICE_REQUEST_TERMINAL_STATUSES,
  SERVICE_REQUEST_TITLE_MAX,
  type ServiceRequestEventAction,
  type ServiceRequestField,
  type ServiceRequestFieldType,
  type ServiceRequestStatus,
} from "./service-requests.constants";
import { ServiceRequestError } from "./service-requests.errors";
import { ServiceRequestTemplate } from "./entities/service-request-template.entity";
import { ServiceRequest } from "./entities/service-request.entity";
import { ServiceRequestEvent } from "./entities/service-request-event.entity";
import type {
  CreateServiceRequestDto,
  CreateServiceRequestTemplateDto,
  FulfillServiceRequestDto,
  ListServiceRequestsQueryDto,
  ListServiceRequestTemplatesQueryDto,
  ServiceRequestDecisionDto,
  StartServiceRequestDto,
  UpdateServiceRequestTemplateDto,
} from "./dto/service-request.dto";
import type {
  ServiceRequestDetailViewDto,
  ServiceRequestEventViewDto,
  ServiceRequestListDto,
  ServiceRequestSlaSweepResultDto,
  ServiceRequestTemplateListDto,
  ServiceRequestTemplateViewDto,
  ServiceRequestViewDto,
} from "./dto/service-request-view.dto";

/**
 * W7-8：服务台申请单服务（动态表单模板 + 申请提交 + 审批 / 处理状态机）。
 *
 * 权限口径：
 *  - 模板写面（新建 / 更新 / 删除）仅 ADMIN；读面非管理员只看启用模板，
 *    已停用模板按不存在同形 404。
 *  - 申请读面：申请人 / 审批人 / 处理人 / ADMIN 可见，其余与不存在同形 404。
 *  - 审批 / 驳回 / 开始处理仅 ADMIN；完成处理允许 ADMIN 或当前处理人；
 *    取消仅申请人本人（非本人与不存在同形 404）。
 *
 * 状态机（全部条件 UPDATE，前置状态谓词进 WHERE；命中 0 行即 409）：
 *   submitted --approve--> approved --start--> in_progress --fulfill--> fulfilled
 *   submitted --reject--> rejected
 *   submitted | approved --cancel--> cancelled
 *
 * 表单校验是同步静态规则（按模板 fields 的 type / required / options）：
 * 不做跨字段条件联动、不做异步唯一性校验；失败统一抛
 * `SERVICE_REQUEST_INVALID_FORM` 并带 `{ field, reason }`。
 */
@Injectable()
export class ServiceRequestsService {
  private readonly logger = new Logger(ServiceRequestsService.name);

  constructor(
    @InjectRepository(ServiceRequestTemplate)
    private readonly templates: Repository<ServiceRequestTemplate>,
    @InjectRepository(ServiceRequest)
    private readonly requests: Repository<ServiceRequest>,
    @InjectRepository(ServiceRequestEvent)
    private readonly events: Repository<ServiceRequestEvent>,
    @Optional()
    private readonly audit: AuditService | null = null,
    // W16-9：SLA 超时 / 升级通知通道。全部 @Optional() 置尾，缺席时 fail-open，
    // 标记位仍以条件写落库（只发一次语义由条件写保证）。
    @Optional()
    private readonly notifications: NotificationService | null = null,
    @Optional()
    private readonly userNotifications: UserNotificationService | null = null,
    @Optional()
    @InjectRepository(User)
    private readonly users: Repository<User> | null = null,
  ) {}

  /** 每 5 分钟：SLA 到期 / 升级扫描（幂等，条件写防重复）。 */
  @Cron("*/5 * * * *")
  async slaSweepTick(): Promise<void> {
    await guardedCron("service-requests.slaSweep", this.logger, () =>
      this.sweepSlaBreaches(new Date()),
    );
  }

  // ── 模板 ──────────────────────────────────────────────────────────────

  /** 模板列表：非管理员恒只看启用模板；ADMIN 传 includeDisabled=true 看全部。 */
  async listTemplates(
    user: AuthUser,
    query: ListServiceRequestTemplatesQueryDto = {},
  ): Promise<ServiceRequestTemplateListDto> {
    const isAdmin = user.role === UserRole.ADMIN;
    const where: FindOptionsWhere<ServiceRequestTemplate> = {};
    if (!isAdmin || query.includeDisabled !== true) {
      where.enabled = true;
    }
    const rows = await this.templates.find({
      where,
      order: { createdAt: "DESC", id: "DESC" },
    });
    return { items: rows.map((row) => this.toTemplateView(row)) };
  }

  /** 模板详情：不存在 / 非管理员读已停用模板一律 404（不泄露存在性）。 */
  async getTemplate(
    user: AuthUser,
    id: string,
  ): Promise<ServiceRequestTemplateViewDto> {
    const row = await this.templates.findOne({ where: { id } });
    if (!row) {
      throw new ServiceRequestError("SERVICE_REQUEST_TEMPLATE_NOT_FOUND");
    }
    if (!row.enabled && user.role !== UserRole.ADMIN) {
      throw new ServiceRequestError("SERVICE_REQUEST_TEMPLATE_NOT_FOUND");
    }
    return this.toTemplateView(row);
  }

  /** 新建模板（ADMIN）：名称唯一；fields 深校验（key 唯一 / type 白名单 / select 选项）。 */
  async createTemplate(
    user: AuthUser,
    dto: CreateServiceRequestTemplateDto,
  ): Promise<ServiceRequestTemplateViewDto> {
    const name = this.requireTemplateName(dto.name);
    await this.assertTemplateNameAvailable(name);
    const fields = this.normalizeFields(dto.fields);
    const slaHours = this.normalizeSlaHours(dto.slaHours);
    const entity = this.templates.create({
      id: randomUUID(),
      name,
      description: this.normalizeText(dto.description),
      category: this.normalizeText(dto.category),
      icon: this.normalizeText(dto.icon),
      fields,
      enabled: dto.enabled ?? true,
      slaHours,
      createdByUserId: String(user.id),
    });
    try {
      await this.templates.insert(entity);
    } catch (err) {
      if (this.isUniqueViolation(err)) {
        throw new ServiceRequestError("SERVICE_REQUEST_DUPLICATE_TEMPLATE", {
          name,
        });
      }
      throw err;
    }
    const saved = await this.templates.findOneOrFail({
      where: { id: entity.id },
    });
    await this.writeAudit(user, "service_request.template_create", saved.id, {
      name: saved.name,
      fieldCount: saved.fields.length,
    });
    return this.toTemplateView(saved);
  }

  /** 更新模板（ADMIN）：字段级可选；传 fields 即整组替换。 */
  async updateTemplate(
    user: AuthUser,
    id: string,
    dto: UpdateServiceRequestTemplateDto,
  ): Promise<ServiceRequestTemplateViewDto> {
    const row = await this.templates.findOne({ where: { id } });
    if (!row) {
      throw new ServiceRequestError("SERVICE_REQUEST_TEMPLATE_NOT_FOUND");
    }

    const patch: Partial<ServiceRequestTemplate> = {};
    if (dto.name !== undefined) {
      const name = this.requireTemplateName(dto.name);
      if (name !== row.name) {
        await this.assertTemplateNameAvailable(name, id);
        patch.name = name;
      }
    }
    if (dto.description !== undefined) {
      patch.description = this.normalizeText(dto.description);
    }
    if (dto.category !== undefined) {
      patch.category = this.normalizeText(dto.category);
    }
    if (dto.icon !== undefined) {
      patch.icon = this.normalizeText(dto.icon);
    }
    if (dto.fields !== undefined) {
      patch.fields = this.normalizeFields(dto.fields);
    }
    if (dto.enabled !== undefined) {
      patch.enabled = dto.enabled;
    }
    if (dto.slaHours !== undefined) {
      patch.slaHours = this.normalizeSlaHours(dto.slaHours);
    }

    if (Object.keys(patch).length > 0) {
      try {
        // adr-026-exempt: 模板只有可编辑字段（名称/描述/字段定义/enabled/slaHours），没有状态机列；写面已限 ADMIN，并发编辑按「后写生效」是产品语义。
        await this.templates.update({ id }, patch);
      } catch (err) {
        if (this.isUniqueViolation(err)) {
          throw new ServiceRequestError("SERVICE_REQUEST_DUPLICATE_TEMPLATE", {
            name: patch.name ?? row.name,
          });
        }
        throw err;
      }
    }
    const saved = await this.templates.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "service_request.template_update", id, {
      fields: Object.keys(patch),
    });
    return this.toTemplateView(saved);
  }

  /**
   * 删除模板（ADMIN）：直接删；既有申请保留 `templateName` 快照与表单数据，
   * 不因模板删除而不可读（表间无外键，申请详情不依赖模板行存在）。
   */
  async removeTemplate(user: AuthUser, id: string): Promise<void> {
    const row = await this.templates.findOne({ where: { id } });
    if (!row) {
      throw new ServiceRequestError("SERVICE_REQUEST_TEMPLATE_NOT_FOUND");
    }
    await this.templates.delete({ id });
    await this.writeAudit(user, "service_request.template_delete", id, {
      name: row.name,
    });
  }

  // ── 申请 ──────────────────────────────────────────────────────────────

  /**
   * 提交申请（登录用户）。
   *
   * 模板必须存在且启用（停用 409）；按模板 fields 校验 formData，失败抛
   * `SERVICE_REQUEST_INVALID_FORM`（带字段 key 与原因）；成功后写入
   * `submitted` 事件。
   */
  async create(
    user: AuthUser,
    dto: CreateServiceRequestDto,
  ): Promise<ServiceRequestViewDto> {
    const template = await this.templates.findOne({
      where: { id: dto.templateId },
    });
    if (!template) {
      throw new ServiceRequestError("SERVICE_REQUEST_TEMPLATE_NOT_FOUND");
    }
    if (!template.enabled) {
      throw new ServiceRequestError("SERVICE_REQUEST_TEMPLATE_DISABLED");
    }
    const title = this.requireTitle(dto.title);
    const formData = this.validateFormData(
      Array.isArray(template.fields) ? template.fields : [],
      dto.formData,
    );
    const uid = String(user.id);
    const slaHours = template.slaHours;
    const nowMs = Date.now();
    const dueAt =
      typeof slaHours === "number" && Number.isFinite(slaHours) && slaHours > 0
        ? new Date(nowMs + slaHours * 3_600_000)
        : null;
    const entity = this.requests.create({
      id: randomUUID(),
      templateId: template.id,
      templateName: template.name,
      requesterUserId: uid,
      title,
      formData,
      status: "submitted",
      approverUserId: null,
      approvedAt: null,
      decisionNote: null,
      assigneeUserId: null,
      fulfilledAt: null,
      fulfillNote: null,
      dueAt,
      breachedAt: null,
      escalationNotifiedAt: null,
    });
    await this.requests.insert(entity);
    const saved = await this.requests.findOneOrFail({
      where: { id: entity.id },
    });
    await this.recordEvent(saved.id, uid, "submitted", null);
    await this.writeAudit(user, "service_request.create", saved.id, {
      templateId: saved.templateId,
      templateName: saved.templateName,
      title: saved.title,
      dueAt: saved.dueAt ? saved.dueAt.toISOString() : null,
    });
    return this.toView(saved);
  }

  /**
   * 申请分页列表。
   *
   * 默认 `scope=mine` 只看自己提交的；`scope=all` 仅 ADMIN 生效（非管理员传
   * all 也按 mine 收口，不泄露他人申请）。支持 `status` / `templateId` 过滤。
   */
  async list(
    user: AuthUser,
    query: Partial<ListServiceRequestsQueryDto>,
  ): Promise<ServiceRequestListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const seeAll = user.role === UserRole.ADMIN && query.scope === "all";

    const where: FindOptionsWhere<ServiceRequest> = {};
    if (!seeAll) where.requesterUserId = String(user.id);
    if (query.status) where.status = query.status;
    if (query.templateId) where.templateId = query.templateId;

    const [rows, total] = await this.requests.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      items: rows.map((row) => this.toView(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /** 申请详情（含时间线）：申请人 / 审批人 / 处理人 / ADMIN 可见，其余 404。 */
  async get(user: AuthUser, id: string): Promise<ServiceRequestDetailViewDto> {
    const row = await this.requests.findOne({ where: { id } });
    if (!row || !this.isVisible(user, row)) {
      throw new ServiceRequestError("SERVICE_REQUEST_NOT_FOUND");
    }
    const events = await this.events.find({
      where: { requestId: id },
      order: { createdAt: "ASC", id: "ASC" },
    });
    return this.toDetailView(row, events);
  }

  /** 审批通过（ADMIN）：submitted → approved。 */
  async approve(
    user: AuthUser,
    id: string,
    dto: ServiceRequestDecisionDto = {},
  ): Promise<ServiceRequestViewDto> {
    this.assertAdmin(user);
    const note = this.normalizeNote(dto.note);
    return this.transition({
      user,
      id,
      from: ["submitted"],
      to: "approved",
      patch: {
        approverUserId: String(user.id),
        approvedAt: new Date(),
        decisionNote: note,
      },
      action: "approved",
      note,
      auditAction: "service_request.approve",
      auditDetail: { note },
    });
  }

  /** 驳回（ADMIN）：submitted → rejected。 */
  async reject(
    user: AuthUser,
    id: string,
    dto: ServiceRequestDecisionDto = {},
  ): Promise<ServiceRequestViewDto> {
    this.assertAdmin(user);
    const note = this.normalizeNote(dto.note);
    return this.transition({
      user,
      id,
      from: ["submitted"],
      to: "rejected",
      patch: {
        approverUserId: String(user.id),
        approvedAt: new Date(),
        decisionNote: note,
      },
      action: "rejected",
      note,
      auditAction: "service_request.reject",
      auditDetail: { note },
    });
  }

  /** 开始处理（ADMIN）：approved → in_progress；处理人缺省为当前管理员。 */
  async start(
    user: AuthUser,
    id: string,
    dto: StartServiceRequestDto = {},
  ): Promise<ServiceRequestViewDto> {
    this.assertAdmin(user);
    const uid = String(user.id);
    const assigneeUserId = dto.assigneeUserId?.trim() || uid;
    const note = this.normalizeNote(dto.note);
    return this.transition({
      user,
      id,
      from: ["approved"],
      to: "in_progress",
      patch: { assigneeUserId },
      action: "started",
      note,
      auditAction: "service_request.start",
      auditDetail: { assigneeUserId },
    });
  }

  /** 完成处理（ADMIN 或当前处理人）：in_progress → fulfilled；越权 403。 */
  async fulfill(
    user: AuthUser,
    id: string,
    dto: FulfillServiceRequestDto = {},
  ): Promise<ServiceRequestViewDto> {
    const note = this.normalizeNote(dto.note);
    const uid = String(user.id);
    return this.transition({
      user,
      id,
      from: ["in_progress"],
      to: "fulfilled",
      patch: { fulfilledAt: new Date(), fulfillNote: note },
      action: "fulfilled",
      note,
      auditAction: "service_request.fulfill",
      auditDetail: { note },
      authorize: (row) => {
        if (user.role === UserRole.ADMIN) return;
        if (row.assigneeUserId !== uid) {
          throw new ServiceRequestError("SERVICE_REQUEST_FORBIDDEN");
        }
      },
    });
  }

  /**
   * 取消申请（申请人本人）：submitted / approved → cancelled。
   *
   * 非本人与不存在同形 404（不泄露存在性）；状态不符 409。
   */
  async cancel(user: AuthUser, id: string): Promise<ServiceRequestViewDto> {
    const uid = String(user.id);
    return this.transition({
      user,
      id,
      from: ["submitted", "approved"],
      to: "cancelled",
      patch: {},
      action: "cancelled",
      note: null,
      auditAction: "service_request.cancel",
      authorize: (row) => {
        if (row.requesterUserId !== uid) {
          throw new ServiceRequestError("SERVICE_REQUEST_NOT_FOUND");
        }
      },
    });
  }

  // ── W16-9：SLA 超时与升级扫描 ────────────────────────────────────────

  /** 管理端点入口：显式 ADMIN 校验，越权抛 403 SERVICE_REQUEST_SLA_FORBIDDEN。 */
  async sweepForUser(
    user: AuthUser,
    now?: Date,
  ): Promise<ServiceRequestSlaSweepResultDto> {
    if (user.role !== UserRole.ADMIN) {
      throw new ServiceRequestError("SERVICE_REQUEST_SLA_FORBIDDEN");
    }
    return this.sweepSlaBreaches(now);
  }

  /**
   * 扫描非终态到期申请：先占位再通知，防多副本 / 重试重复轰炸。
   *
   * ① 超时：扫 `dueAt < now AND breachedAt IS NULL AND status NOT IN 终态`，
   *    条件 UPDATE（`breachedAt IS NULL` 且非终态）赢下才写 `sla_breached`
   *    时间线事件、审计 `service_request.sla_breached` 与 SLA 提醒（只发一次）。
   * ② 升级：若 `now >= dueAt + max(slaHours, 24)h`（`slaHours` 取 `dueAt - createdAt`
   *    快照差，避免模板后续改名改 SLA / 删除影响历史申请）且 `escalationNotifiedAt
   *    IS NULL`，条件写占位成功后发升级通知给 ADMIN 并写审计
   *    `service_request.sla_escalated`（只发一次）。
   *
   * 通知 / 审计全部 fail-open：只记 warn，不影响占位结果与本轮计数。
   */
  async sweepSlaBreaches(
    now: Date = new Date(),
  ): Promise<ServiceRequestSlaSweepResultDto> {
    const at = Number.isFinite(now.getTime()) ? now : new Date();
    const terminal = [...SERVICE_REQUEST_TERMINAL_STATUSES];
    const rows = await this.requests.find({
      where: [
        {
          dueAt: LessThan(at),
          breachedAt: IsNull(),
          status: Not(In(terminal)),
        },
        {
          dueAt: LessThan(at),
          escalationNotifiedAt: IsNull(),
          status: Not(In(terminal)),
        },
      ],
      order: { dueAt: "ASC", id: "ASC" },
      take: SERVICE_REQUEST_SLA_SWEEP_LIMIT,
    });

    let breached = 0;
    let escalated = 0;
    for (const row of rows) {
      if (!row.dueAt) continue;
      const dueAt = row.dueAt instanceof Date ? row.dueAt : new Date(row.dueAt);
      if (!Number.isFinite(dueAt.getTime())) continue;

      if (!row.breachedAt && dueAt.getTime() < at.getTime()) {
        const claimed = await this.requests.update(
          {
            id: row.id,
            dueAt: LessThan(at),
            breachedAt: IsNull(),
            status: Not(In(terminal)),
          },
          { breachedAt: at },
        );
        if (claimed.affected) {
          breached += 1;
          await this.recordEvent(
            row.id,
            "system",
            "sla_breached",
            `SLA 到期（dueAt=${dueAt.toISOString()}）`,
          );
          await this.writeSystemAudit("service_request.sla_breached", row.id, {
            dueAt: dueAt.toISOString(),
            breachedAt: at.toISOString(),
            status: row.status,
          });
          await this.sendBreachNotice(row, dueAt, at);
        }
      }

      if (!row.escalationNotifiedAt) {
        const threshold = this.escalationThreshold(row, dueAt);
        if (at.getTime() >= threshold.getTime()) {
          const claimed = await this.requests.update(
            {
              id: row.id,
              dueAt: LessThanOrEqual(threshold),
              escalationNotifiedAt: IsNull(),
              status: Not(In(terminal)),
            },
            { escalationNotifiedAt: at },
          );
          if (claimed.affected) {
            escalated += 1;
            await this.writeSystemAudit(
              "service_request.sla_escalated",
              row.id,
              {
                dueAt: dueAt.toISOString(),
                escalationThresholdAt: threshold.toISOString(),
                escalationNotifiedAt: at.toISOString(),
                status: row.status,
              },
            );
            await this.sendEscalationNotice(row, dueAt, at);
          }
        }
      }
    }

    return { breached, escalated };
  }

  /** 升级触发时刻 = dueAt + max(slaHours 快照, 24) 小时。 */
  private escalationThreshold(row: ServiceRequest, dueAt: Date): Date {
    const createdAt =
      row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt);
    const rawHours = Number.isFinite(createdAt.getTime())
      ? (dueAt.getTime() - createdAt.getTime()) / 3_600_000
      : 0;
    const slaHours = Number.isFinite(rawHours) && rawHours > 0 ? rawHours : 0;
    const graceHours = Math.max(
      slaHours,
      SERVICE_REQUEST_SLA_ESCALATION_MIN_HOURS,
    );
    return new Date(dueAt.getTime() + graceHours * 3_600_000);
  }

  /** 超时提醒（fail-open：缺席跳过，抛错只 warn）。 */
  private async sendBreachNotice(
    row: ServiceRequest,
    dueAt: Date,
    now: Date,
  ): Promise<void> {
    if (!this.notifications) return;
    try {
      const overdueHours = Math.max(
        1,
        Math.round((now.getTime() - dueAt.getTime()) / 3_600_000),
      );
      await this.notifications.notify(
        `服务台 SLA 超时提醒 · ${row.title}`,
        `申请「${row.title}」（编号 ${row.id}，当前状态 ${row.status}）已超过 SLA 承诺时限约 ${overdueHours} 小时，请及时跟进处理。`,
        AlertLevel.WARNING,
        row.id,
      );
    } catch (err) {
      this.logger.warn(
        `SLA breach notification failed (fail-open, request=${row.id}): ${String(err)}`,
      );
    }
  }

  /** 升级通知给 ADMIN：外部告警渠道 + 启用 ADMIN 站内收件箱，全部 fail-open。 */
  private async sendEscalationNotice(
    row: ServiceRequest,
    dueAt: Date,
    now: Date,
  ): Promise<void> {
    const overdueHours = Math.max(
      1,
      Math.round((now.getTime() - dueAt.getTime()) / 3_600_000),
    );
    const summary = `服务台 SLA 升级 · ${row.title}`;
    if (this.notifications) {
      try {
        await this.notifications.notify(
          summary,
          `【ADMIN 升级】申请「${row.title}」（编号 ${row.id}，状态 ${row.status}）已超时约 ${overdueHours} 小时仍未完结，请管理员介入处理。`,
          AlertLevel.ERROR,
          row.id,
        );
      } catch (err) {
        this.logger.warn(
          `SLA escalation channel notification failed (fail-open, request=${row.id}): ${String(err)}`,
        );
      }
    }

    if (!this.userNotifications || !this.users) return;
    try {
      const admins = await this.users.find({
        where: { role: UserRole.ADMIN, isActive: true },
        select: { id: true },
      });
      for (const admin of admins) {
        try {
          await this.userNotifications.create({
            userId: admin.id,
            kind: SERVICE_REQUEST_SLA_ESCALATION_NOTIFICATION_KIND,
            severity: "critical",
            summary,
            payload: {
              requestId: row.id,
              title: row.title,
              status: row.status,
              dueAt: dueAt.toISOString(),
              overdueHours,
            },
          });
        } catch (err) {
          this.logger.warn(
            `SLA escalation inbox notice failed (fail-open, admin=${admin.id}, request=${row.id}): ${String(err)}`,
          );
        }
      }
    } catch (err) {
      this.logger.warn(
        `SLA escalation admin lookup failed (fail-open, request=${row.id}): ${String(err)}`,
      );
    }
  }

  // ── 内部：状态迁移与事件 ──────────────────────────────────────────────

  /**
   * 通用状态迁移：权限谓词（authorize）→ 前置状态预检 → 条件 UPDATE
   * （`id + status IN from`）→ 写时间线事件 → 写审计。
   *
   * 条件 UPDATE 命中 0 行说明并发窗口内状态已被他人推进：读回当前状态并抛
   * 409 `SERVICE_REQUEST_INVALID_STATE`（ADR-026）。
   */
  private async transition(params: {
    user: AuthUser;
    id: string;
    from: ServiceRequestStatus[];
    to: ServiceRequestStatus;
    patch: Partial<ServiceRequest>;
    action: ServiceRequestEventAction;
    note: string | null;
    auditAction: string;
    auditDetail?: Record<string, unknown>;
    authorize?: (row: ServiceRequest) => void;
  }): Promise<ServiceRequestViewDto> {
    const {
      user,
      id,
      from,
      to,
      patch,
      action,
      note,
      auditAction,
      auditDetail,
      authorize,
    } = params;
    const row = await this.requests.findOne({ where: { id } });
    if (!row) {
      throw new ServiceRequestError("SERVICE_REQUEST_NOT_FOUND");
    }
    authorize?.(row);
    if (!from.includes(row.status)) {
      throw new ServiceRequestError("SERVICE_REQUEST_INVALID_STATE", {
        status: row.status,
      });
    }

    const written = await this.requests.update(
      { id, status: In(from) },
      { ...patch, status: to },
    );
    if (!written.affected) {
      const current = await this.requests.findOne({ where: { id } });
      if (!current) {
        throw new ServiceRequestError("SERVICE_REQUEST_NOT_FOUND");
      }
      throw new ServiceRequestError("SERVICE_REQUEST_INVALID_STATE", {
        status: current.status,
      });
    }

    const saved = await this.requests.findOneOrFail({ where: { id } });
    await this.recordEvent(id, String(user.id), action, note);
    await this.writeAudit(user, auditAction, id, {
      from: row.status,
      to,
      ...(auditDetail ?? {}),
    });
    return this.toView(saved);
  }

  private async recordEvent(
    requestId: string,
    actorUserId: string,
    action: ServiceRequestEventAction,
    note: string | null,
  ): Promise<void> {
    await this.events.insert({
      id: randomUUID(),
      requestId,
      actorUserId,
      action,
      note,
    });
  }

  // ── 内部：模板字段与表单校验 ──────────────────────────────────────────

  /** 模板 fields 深校验 + 归一化（空数组允许；非法即 INVALID_TEMPLATE）。 */
  private normalizeFields(raw: unknown): ServiceRequestField[] {
    if (!Array.isArray(raw)) {
      throw this.invalidTemplate("fields", "invalid_type");
    }
    if (raw.length > SERVICE_REQUEST_FIELDS_MAX) {
      throw this.invalidTemplate("fields", "too_many_fields");
    }
    const seen = new Set<string>();
    const out: ServiceRequestField[] = [];
    for (let index = 0; index < raw.length; index += 1) {
      const at = "fields[" + index + "]";
      const entry: unknown = raw[index];
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw this.invalidTemplate(at, "invalid_field");
      }
      const item = entry as Record<string, unknown>;

      const key = typeof item.key === "string" ? item.key.trim() : "";
      if (!key) throw this.invalidTemplate(at + ".key", "key_required");
      if (key.length > SERVICE_REQUEST_FIELD_KEY_MAX) {
        throw this.invalidTemplate(key, "key_too_long");
      }
      if (seen.has(key)) throw this.invalidTemplate(key, "duplicate_key");
      seen.add(key);

      const label = typeof item.label === "string" ? item.label.trim() : "";
      if (!label) throw this.invalidTemplate(key, "label_required");
      if (label.length > SERVICE_REQUEST_FIELD_LABEL_MAX) {
        throw this.invalidTemplate(key, "label_too_long");
      }

      const type = item.type;
      if (
        typeof type !== "string" ||
        !(SERVICE_REQUEST_FIELD_TYPES as readonly string[]).includes(type)
      ) {
        throw this.invalidTemplate(key, "invalid_type");
      }
      const fieldType = type as ServiceRequestFieldType;

      if (item.required !== undefined && typeof item.required !== "boolean") {
        throw this.invalidTemplate(key, "invalid_required");
      }
      const required = item.required === true;

      let placeholder: string | undefined;
      if (item.placeholder !== undefined && item.placeholder !== null) {
        if (typeof item.placeholder !== "string") {
          throw this.invalidTemplate(key, "invalid_placeholder");
        }
        const trimmed = item.placeholder.trim();
        if (trimmed.length > SERVICE_REQUEST_FIELD_PLACEHOLDER_MAX) {
          throw this.invalidTemplate(key, "placeholder_too_long");
        }
        if (trimmed) placeholder = trimmed;
      }

      let options: string[] | undefined;
      if (fieldType === "select") {
        if (!Array.isArray(item.options) || item.options.length === 0) {
          throw this.invalidTemplate(key, "options_required");
        }
        if (item.options.length > SERVICE_REQUEST_FIELD_OPTIONS_MAX) {
          throw this.invalidTemplate(key, "too_many_options");
        }
        const seenOptions = new Set<string>();
        const normalizedOptions: string[] = [];
        for (const option of item.options) {
          if (typeof option !== "string") {
            throw this.invalidTemplate(key, "invalid_option");
          }
          const value = option.trim();
          if (!value) throw this.invalidTemplate(key, "invalid_option");
          if (value.length > SERVICE_REQUEST_FIELD_OPTION_MAX) {
            throw this.invalidTemplate(key, "option_too_long");
          }
          if (seenOptions.has(value)) {
            throw this.invalidTemplate(key, "duplicate_option");
          }
          seenOptions.add(value);
          normalizedOptions.push(value);
        }
        options = normalizedOptions;
      }

      const field: ServiceRequestField = {
        key,
        label,
        type: fieldType,
        required,
      };
      if (options) field.options = options;
      if (placeholder) field.placeholder = placeholder;
      out.push(field);
    }
    return out;
  }

  /** 按模板字段校验并归一化 formData；只保留模板声明的 key。 */
  private validateFormData(
    fields: ServiceRequestField[],
    raw: unknown,
  ): Record<string, unknown> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw this.invalidForm("formData", "invalid_type");
    }
    const input = raw as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const field of fields) {
      out[field.key] = this.validateFieldValue(field, input[field.key]);
    }
    return out;
  }

  private validateFieldValue(
    field: ServiceRequestField,
    raw: unknown,
  ): unknown {
    const required = field.required === true;
    switch (field.type) {
      case "text":
      case "textarea": {
        if (raw === undefined || raw === null) {
          if (required) throw this.invalidForm(field.key, "required");
          return null;
        }
        if (typeof raw !== "string") {
          throw this.invalidForm(field.key, "invalid_type");
        }
        const value = raw.trim();
        if (!value) {
          if (required) throw this.invalidForm(field.key, "required");
          return null;
        }
        return value;
      }
      case "number": {
        if (raw === undefined || raw === null || raw === "") {
          if (required) throw this.invalidForm(field.key, "required");
          return null;
        }
        let value: number;
        if (typeof raw === "number") {
          value = raw;
        } else if (typeof raw === "string" && raw.trim() !== "") {
          value = Number(raw.trim());
        } else {
          throw this.invalidForm(field.key, "invalid_number");
        }
        if (!Number.isFinite(value)) {
          throw this.invalidForm(field.key, "invalid_number");
        }
        return value;
      }
      case "select": {
        if (
          raw === undefined ||
          raw === null ||
          (typeof raw === "string" && raw.trim() === "")
        ) {
          if (required) throw this.invalidForm(field.key, "required");
          return null;
        }
        if (typeof raw !== "string") {
          throw this.invalidForm(field.key, "invalid_option");
        }
        const value = raw.trim();
        if (!(field.options ?? []).includes(value)) {
          throw this.invalidForm(field.key, "invalid_option");
        }
        return value;
      }
      case "date": {
        if (
          raw === undefined ||
          raw === null ||
          (typeof raw === "string" && raw.trim() === "")
        ) {
          if (required) throw this.invalidForm(field.key, "required");
          return null;
        }
        if (typeof raw !== "string") {
          throw this.invalidForm(field.key, "invalid_date");
        }
        const value = raw.trim();
        if (Number.isNaN(Date.parse(value))) {
          throw this.invalidForm(field.key, "invalid_date");
        }
        return value;
      }
      case "checkbox": {
        if (raw === undefined || raw === null) {
          if (required) throw this.invalidForm(field.key, "required");
          return false;
        }
        if (typeof raw !== "boolean") {
          throw this.invalidForm(field.key, "invalid_boolean");
        }
        if (required && raw !== true) {
          throw this.invalidForm(field.key, "required");
        }
        return raw;
      }
      default:
        throw this.invalidForm(field.key, "invalid_type");
    }
  }

  // ── 内部：权限与归一化工具 ────────────────────────────────────────────

  private isVisible(user: AuthUser, row: ServiceRequest): boolean {
    if (user.role === UserRole.ADMIN) return true;
    const uid = String(user.id);
    return (
      row.requesterUserId === uid ||
      row.approverUserId === uid ||
      row.assigneeUserId === uid
    );
  }

  private assertAdmin(user: AuthUser): void {
    if (user.role !== UserRole.ADMIN) {
      throw new ServiceRequestError("SERVICE_REQUEST_FORBIDDEN");
    }
  }

  private async assertTemplateNameAvailable(
    name: string,
    excludeId?: string,
  ): Promise<void> {
    const existing = await this.templates.findOne({ where: { name } });
    if (existing && existing.id !== excludeId) {
      throw new ServiceRequestError("SERVICE_REQUEST_DUPLICATE_TEMPLATE", {
        name,
      });
    }
  }

  private requireTemplateName(raw: string): string {
    const name = (raw ?? "").trim();
    if (!name) throw new AppError("INVALID_VALUE_FORMAT");
    if (name.length > SERVICE_REQUEST_NAME_MAX) {
      throw this.invalidTemplate("name", "too_long");
    }
    return name;
  }

  private requireTitle(raw: string): string {
    const title = (raw ?? "").trim();
    if (!title) throw new AppError("INVALID_VALUE_FORMAT");
    if (title.length > SERVICE_REQUEST_TITLE_MAX) {
      throw new AppError("INVALID_VALUE_FORMAT");
    }
    return title;
  }

  private normalizeText(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const text = raw.trim();
    return text ? text : null;
  }

  private normalizeNote(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const note = raw.trim();
    return note ? note : null;
  }

  private normalizeSlaHours(raw: number | null | undefined): number | null {
    if (raw === null || raw === undefined) return null;
    if (
      !Number.isInteger(raw) ||
      raw < SERVICE_REQUEST_SLA_HOURS_MIN ||
      raw > SERVICE_REQUEST_SLA_HOURS_MAX
    ) {
      throw this.invalidTemplate("slaHours", "invalid_sla_hours");
    }
    return raw;
  }

  private invalidForm(field: string, reason: string): ServiceRequestError {
    return new ServiceRequestError("SERVICE_REQUEST_INVALID_FORM", {
      field,
      reason,
    });
  }

  private invalidTemplate(field: string, reason: string): ServiceRequestError {
    return new ServiceRequestError("SERVICE_REQUEST_INVALID_TEMPLATE", {
      field,
      reason,
    });
  }

  private isUniqueViolation(err: unknown): boolean {
    return (err as { code?: unknown } | null)?.code === "23505";
  }

  // ── 内部：视图映射与审计 ──────────────────────────────────────────────

  private toTemplateView(
    row: ServiceRequestTemplate,
  ): ServiceRequestTemplateViewDto {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? null,
      category: row.category ?? null,
      icon: row.icon ?? null,
      fields: (row.fields ?? []).map((field) => ({
        key: field.key,
        label: field.label,
        type: field.type,
        required: field.required === true,
        options: field.options ?? [],
        placeholder: field.placeholder ?? null,
      })),
      enabled: row.enabled,
      slaHours: row.slaHours ?? null,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toView(row: ServiceRequest): ServiceRequestViewDto {
    const dueAt = row.dueAt ?? null;
    const remainingHours = dueAt
      ? Math.round(((dueAt.getTime() - Date.now()) / 3_600_000) * 100) / 100
      : null;
    return {
      id: row.id,
      templateId: row.templateId,
      templateName: row.templateName,
      requesterUserId: row.requesterUserId,
      title: row.title,
      formData: row.formData ?? {},
      status: row.status,
      approverUserId: row.approverUserId ?? null,
      approvedAt: row.approvedAt ?? null,
      decisionNote: row.decisionNote ?? null,
      assigneeUserId: row.assigneeUserId ?? null,
      fulfilledAt: row.fulfilledAt ?? null,
      fulfillNote: row.fulfillNote ?? null,
      dueAt,
      breachedAt: row.breachedAt ?? null,
      isBreached: row.breachedAt !== null,
      remainingHours,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toDetailView(
    row: ServiceRequest,
    events: ServiceRequestEvent[],
  ): ServiceRequestDetailViewDto {
    return {
      ...this.toView(row),
      events: events.map((event) => this.toEventView(event)),
    };
  }

  private toEventView(event: ServiceRequestEvent): ServiceRequestEventViewDto {
    return {
      id: event.id,
      requestId: event.requestId,
      actorUserId: event.actorUserId,
      action: event.action,
      note: event.note ?? null,
      createdAt: event.createdAt,
    };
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
        resource: "service_request",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(
        "audit " + action + " failed (fail-open): " + String(err),
      );
    }
  }

  private async writeSystemAudit(
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "service_request",
        resourceId,
        username: "system",
        detail,
      });
    } catch (err) {
      this.logger.warn(
        "audit " + action + " failed (fail-open): " + String(err),
      );
    }
  }
}
