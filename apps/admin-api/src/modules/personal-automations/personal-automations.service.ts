import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, type FindOptionsWhere } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService } from "../audit/audit.service";
import { UserNotificationService } from "../user-notification/user-notification.service";
import {
  PERSONAL_AUTOMATION_ACTION_TYPES,
  PERSONAL_AUTOMATION_TRIGGER_TYPES,
  PersonalAutomation,
  type PersonalAutomationActionConfig,
  type PersonalAutomationActionType,
  type PersonalAutomationTriggerConfig,
  type PersonalAutomationTriggerType,
} from "./entities/personal-automation.entity";
import {
  PersonalAutomationRun,
  type PersonalAutomationRunStatus,
} from "./entities/personal-automation-run.entity";
import { PersonalAutomationsError } from "./personal-automations.errors";
import { CreatePersonalAutomationDto } from "./dto/create-personal-automation.dto";
import { UpdatePersonalAutomationDto } from "./dto/update-personal-automation.dto";
import { TogglePersonalAutomationDto } from "./dto/toggle-personal-automation.dto";
import { ListPersonalAutomationRunsQueryDto } from "./dto/list-personal-automation-runs-query.dto";
import {
  PersonalAutomationDispatchResultDto,
  PersonalAutomationListDto,
  PersonalAutomationRunListDto,
  PersonalAutomationRunViewDto,
  PersonalAutomationViewDto,
} from "./dto/personal-automation-view.dto";

/** 每用户个人自动化规则上限。 */
const MAX_AUTOMATIONS_PER_USER = 50;

/** 运行记录 detail 列宽（varchar(500)）。 */
const RUN_DETAIL_MAX = 500;

/** notify 动作配置字段上限（与 DTO 同口径）。 */
const NOTIFY_TITLE_MAX = 200;
const NOTIFY_BODY_MAX = 2000;

/** 触发配置字符串字段上限。 */
const TRIGGER_FIELD_MAX = 120;

/** 审计写入的操作者形状（dispatchEvent 无 JWT 用户，仅可能带数字 userId）。 */
interface AuditActor {
  id?: number;
  username?: string;
}

/**
 * 个人自动化规则服务（W7-10）。
 *
 * 归属与隔离：
 *  - 全部读 / 写按 `ownerUserId = String(user.id)` 过滤；他人规则与不存在同形
 *    404（不泄露存在性）；
 *  - `dispatchEvent` 按传入 ownerUserId 匹配该用户的 enabled 规则（内部调用面）。
 *
 * 执行语义：
 *  - `record`：只写一条 `ok` / `detail="recorded"` 的运行；
 *  - `notify`：经 `@Optional()` 注入的 `UserNotificationService` 写站内通知；
 *    注入缺失或调用失败时记录 `failed` 运行（detail 写原因）但**不抛异常**，
 *    手动 run 仍正常返回 run 结果；
 *  - 每次执行后以条件 UPDATE 原子递增 `runCount` 并刷新 `lastRunAt`。
 *
 * 本轮不接入定时调度与其他模块事件：schedule 的 cron 只存不调度；事件触发
 * 仅提供 `dispatchEvent` 方法供后续接线。
 */
@Injectable()
export class PersonalAutomationsService {
  private readonly logger = new Logger(PersonalAutomationsService.name);

  constructor(
    @InjectRepository(PersonalAutomation)
    private readonly automations: Repository<PersonalAutomation>,
    @InjectRepository(PersonalAutomationRun)
    private readonly runs: Repository<PersonalAutomationRun>,
    @Optional()
    private readonly notifications: UserNotificationService | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ── 读面 ──────────────────────────────────────────────────────────────

  /** 当前用户的规则列表（createdAt 倒序；不接受他人标识）。 */
  async list(user: AuthUser): Promise<PersonalAutomationListDto> {
    const rows = await this.automations.find({
      where: { ownerUserId: String(user.id) },
      order: { createdAt: "DESC", id: "DESC" },
    });
    return { items: rows.map((row) => this.toView(row)) };
  }

  /** 规则详情；不存在 / 非本人一律 404。 */
  async get(user: AuthUser, id: string): Promise<PersonalAutomationViewDto> {
    const row = await this.loadOwned(String(user.id), id);
    return this.toView(row);
  }

  /** 当前用户所有规则的运行记录分页（createdAt 倒序，可按 status 过滤）。 */
  async listRuns(
    user: AuthUser,
    query: ListPersonalAutomationRunsQueryDto,
  ): Promise<PersonalAutomationRunListDto> {
    const ownerUserId = String(user.id);
    return this.pageRuns({ ownerUserId }, query);
  }

  /** 本人某条规则的运行记录分页；非本人 / 不存在规则 404。 */
  async listRunsForAutomation(
    user: AuthUser,
    id: string,
    query: ListPersonalAutomationRunsQueryDto,
  ): Promise<PersonalAutomationRunListDto> {
    const ownerUserId = String(user.id);
    const row = await this.loadOwned(ownerUserId, id);
    return this.pageRuns({ automationId: row.id, ownerUserId }, query);
  }

  // ── 写面 ──────────────────────────────────────────────────────────────

  /** 新建规则（默认 enabled=true；每用户最多 50 条）。 */
  async create(
    user: AuthUser,
    dto: CreatePersonalAutomationDto,
  ): Promise<PersonalAutomationViewDto> {
    const ownerUserId = String(user.id);
    const name = this.requireName(dto.name);
    const triggerType = this.assertTriggerType(dto.triggerType);
    const triggerConfig = this.normalizeTriggerConfig(
      dto.triggerConfig,
      triggerType,
    );
    const actionType = this.assertActionType(dto.actionType);
    const actionConfig = this.normalizeActionConfig(
      dto.actionConfig,
      actionType,
    );

    const count = await this.automations.count({ where: { ownerUserId } });
    if (count >= MAX_AUTOMATIONS_PER_USER) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_LIMIT_EXCEEDED", {
        limit: MAX_AUTOMATIONS_PER_USER,
      });
    }

    const now = new Date();
    const row: PersonalAutomation = {
      id: randomUUID(),
      name,
      description: this.normalizeText(dto.description),
      ownerUserId,
      triggerType,
      triggerConfig,
      actionType,
      actionConfig,
      enabled: true,
      lastRunAt: null,
      runCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await this.automations.insert(row);
    await this.writeAudit(user, "personal_automation.create", row.id, {
      name: row.name,
      triggerType: row.triggerType,
      actionType: row.actionType,
    });
    return this.toView(row);
  }

  /** 更新规则字段；缺省字段保留旧值，生效类型 / 配置重新校验。 */
  async update(
    user: AuthUser,
    id: string,
    dto: UpdatePersonalAutomationDto,
  ): Promise<PersonalAutomationViewDto> {
    const ownerUserId = String(user.id);
    const row = await this.loadOwned(ownerUserId, id);

    const patch: Partial<PersonalAutomation> = {};
    if (dto.name !== undefined) patch.name = this.requireName(dto.name);
    if (dto.description !== undefined) {
      patch.description = this.normalizeText(dto.description);
    }

    const effectiveTriggerType =
      dto.triggerType !== undefined
        ? this.assertTriggerType(dto.triggerType)
        : row.triggerType;
    if (dto.triggerType !== undefined) patch.triggerType = effectiveTriggerType;
    if (dto.triggerType !== undefined || dto.triggerConfig !== undefined) {
      const rawConfig =
        dto.triggerConfig !== undefined ? dto.triggerConfig : row.triggerConfig;
      patch.triggerConfig = this.normalizeTriggerConfig(
        rawConfig,
        effectiveTriggerType,
      );
    }

    const effectiveActionType =
      dto.actionType !== undefined
        ? this.assertActionType(dto.actionType)
        : row.actionType;
    if (dto.actionType !== undefined) patch.actionType = effectiveActionType;
    if (dto.actionType !== undefined || dto.actionConfig !== undefined) {
      const rawConfig =
        dto.actionConfig !== undefined ? dto.actionConfig : row.actionConfig;
      patch.actionConfig = this.normalizeActionConfig(
        rawConfig,
        effectiveActionType,
      );
    }

    const now = new Date();
    patch.updatedAt = now;
    await this.automations.update({ id: row.id, ownerUserId }, patch);
    const updated = { ...row, ...patch } as PersonalAutomation;
    await this.writeAudit(user, "personal_automation.update", row.id, {
      name: updated.name,
      triggerType: updated.triggerType,
      actionType: updated.actionType,
    });
    return this.toView(updated);
  }

  /**
   * 启停规则。
   *
   * 条件写：WHERE 带 `enabled = 读到的旧值` 做乐观条件；并发已被他人改走
   * （affected=0）抛 409 `PERSONAL_AUTOMATION_INVALID_STATE`。
   */
  async toggle(
    user: AuthUser,
    id: string,
    dto: TogglePersonalAutomationDto,
  ): Promise<PersonalAutomationViewDto> {
    const ownerUserId = String(user.id);
    const row = await this.loadOwned(ownerUserId, id);
    const now = new Date();
    const result = await this.automations.update(
      { id: row.id, ownerUserId, enabled: row.enabled },
      { enabled: dto.enabled, updatedAt: now },
    );
    if (
      result &&
      typeof result.affected === "number" &&
      result.affected === 0
    ) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_STATE");
    }
    const updated: PersonalAutomation = {
      ...row,
      enabled: dto.enabled,
      updatedAt: now,
    };
    await this.writeAudit(user, "personal_automation.toggle", row.id, {
      enabled: dto.enabled,
    });
    return this.toView(updated);
  }

  /** 删除规则及其全部运行记录（事务内先删 runs 再删规则）；非本人 404。 */
  async remove(user: AuthUser, id: string): Promise<void> {
    const ownerUserId = String(user.id);
    const row = await this.loadOwned(ownerUserId, id);
    await this.deleteWithRuns(row.id, ownerUserId);
    await this.writeAudit(user, "personal_automation.delete", row.id, {
      name: row.name,
    });
  }

  /** 手动执行一次规则；返回本次运行记录（动作失败也落 failed 行并返回）。 */
  async run(user: AuthUser, id: string): Promise<PersonalAutomationRunViewDto> {
    const ownerUserId = String(user.id);
    const row = await this.loadOwned(ownerUserId, id);
    const run = await this.executeAutomation(row, { source: "manual" }, user);
    return this.toRunView(run);
  }

  /**
   * 事件分发入口（供后续事件接线调用，本轮不接入其他模块）。
   *
   * 查该 owner 的 enabled 且 triggerType 匹配的规则，逐条执行动作并写 run；
   * 单条动作失败记 `failed` run、不向外抛。未知 triggerType 返回
   * `{ matched: 0, runs: [] }`。
   */
  async dispatchEvent(
    ownerUserId: string,
    triggerType: string,
    payload: Record<string, unknown>,
  ): Promise<PersonalAutomationDispatchResultDto> {
    const trigger = (triggerType ?? "").trim();
    if (
      !(PERSONAL_AUTOMATION_TRIGGER_TYPES as readonly string[]).includes(
        trigger,
      )
    ) {
      return { matched: 0, runs: [] };
    }
    const eventPayload =
      payload && typeof payload === "object" && !Array.isArray(payload)
        ? { ...payload }
        : {};

    const rules = (
      await this.automations.find({
        where: {
          ownerUserId,
          enabled: true,
          triggerType: trigger as PersonalAutomationTriggerType,
        },
        order: { createdAt: "ASC", id: "ASC" },
      })
    ).filter((rule) => this.matchesTriggerConfig(rule, eventPayload));

    const runs: PersonalAutomationRunViewDto[] = [];
    for (const rule of rules) {
      try {
        const run = await this.executeAutomation(rule, eventPayload, null);
        runs.push(this.toRunView(run));
      } catch (err: unknown) {
        // 单条执行的基础设施错误不阻断其他规则；动作失败已在 performAction 内记 failed。
        this.logger.warn(
          "dispatch personal automation " + rule.id + " failed: " + String(err),
        );
      }
    }
    return { matched: rules.length, runs };
  }

  // ── 执行 ──────────────────────────────────────────────────────────────

  /**
   * 触发配置过滤（只收窄、不放宽）：
   *  - `task_failed`：`triggerConfig.taskId` 给出时只匹配同 taskId；
   *  - `approval_pending`：`triggerConfig.projectId` 给出时只匹配同 projectId（当前事件无 projectId 则不命中）；
   *  - `mention`：`triggerConfig.keyword` 给出时只匹配 payload.keyword 包含该词；
   *  - `schedule` / `manual` 不参与事件分发。
   * 配置为空时按 triggerType 全匹配（与既有多测一致）。
   */
  private matchesTriggerConfig(
    rule: PersonalAutomation,
    payload: Record<string, unknown>,
  ): boolean {
    const cfg = (rule.triggerConfig ?? {}) as Record<string, unknown>;
    const scalar = (v: unknown): string | null =>
      typeof v === "string" && v.trim() ? v.trim() : null;
    if (rule.triggerType === "task_failed") {
      const wanted = scalar(cfg.taskId);
      return !wanted || scalar(payload.taskId) === wanted;
    }
    if (rule.triggerType === "approval_pending") {
      const wanted = scalar(cfg.projectId);
      return !wanted || scalar(payload.projectId) === wanted;
    }
    if (rule.triggerType === "mention") {
      const wanted = scalar(cfg.keyword);
      const actual = scalar(payload.keyword);
      return !wanted || (actual !== null && actual.includes(wanted));
    }
    return true;
  }

  private async executeAutomation(
    automation: PersonalAutomation,
    payload: Record<string, unknown>,
    actor: AuditActor | null,
  ): Promise<PersonalAutomationRun> {
    const startedAt = new Date();
    const outcome = await this.performAction(automation, payload);
    const finishedAt = new Date();
    const run: PersonalAutomationRun = {
      id: randomUUID(),
      automationId: automation.id,
      ownerUserId: automation.ownerUserId,
      triggerType: automation.triggerType,
      actionType: automation.actionType,
      status: outcome.status,
      detail: outcome.detail ? outcome.detail.slice(0, RUN_DETAIL_MAX) : null,
      payload,
      startedAt,
      finishedAt,
      createdAt: finishedAt,
    };
    await this.runs.insert(run);
    await this.automations.update(
      { id: automation.id, ownerUserId: automation.ownerUserId },
      {
        lastRunAt: finishedAt,
        runCount: () => '"runCount" + 1',
        updatedAt: finishedAt,
      },
    );
    await this.writeAudit(
      actor ?? this.ownerActor(automation.ownerUserId),
      "personal_automation.run",
      automation.id,
      {
        status: run.status,
        triggerType: automation.triggerType,
        actionType: automation.actionType,
        source: payload?.source ?? null,
      },
    );
    return run;
  }

  private async performAction(
    automation: PersonalAutomation,
    payload: Record<string, unknown>,
  ): Promise<{ status: PersonalAutomationRunStatus; detail: string | null }> {
    if (automation.actionType === "record") {
      return { status: "ok", detail: "recorded" };
    }

    if (!this.notifications) {
      return { status: "failed", detail: "notification service unavailable" };
    }
    const userId = Number(automation.ownerUserId);
    if (!Number.isFinite(userId)) {
      return { status: "failed", detail: "invalid owner user id" };
    }
    const config = automation.actionConfig ?? {};
    const title =
      typeof config.title === "string" && config.title.trim()
        ? config.title.trim()
        : automation.name;
    const body = typeof config.body === "string" ? config.body.trim() : "";
    try {
      await this.notifications.create({
        userId,
        kind: "personal_automation.notify",
        payload: {
          automationId: automation.id,
          automationName: automation.name,
          triggerType: automation.triggerType,
          title,
          body,
          event: payload,
        },
        summary: title.slice(0, NOTIFY_TITLE_MAX),
      });
      return { status: "ok", detail: "notified" };
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        "personal automation " + automation.id + " notify failed: " + reason,
      );
      return {
        status: "failed",
        detail: ("notify failed: " + reason).slice(0, RUN_DETAIL_MAX),
      };
    }
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

  private async loadOwned(
    ownerUserId: string,
    id: string,
  ): Promise<PersonalAutomation> {
    const row = await this.automations.findOne({
      where: { id, ownerUserId },
    });
    if (!row) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_NOT_FOUND");
    }
    return row;
  }

  private async pageRuns(
    where: FindOptionsWhere<PersonalAutomationRun>,
    query: ListPersonalAutomationRunsQueryDto,
  ): Promise<PersonalAutomationRunListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const filters: FindOptionsWhere<PersonalAutomationRun> = { ...where };
    if (query.status) filters.status = query.status;

    const [rows, total] = await this.runs.findAndCount({
      where: filters,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      items: rows.map((row) => this.toRunView(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  private async deleteWithRuns(
    automationId: string,
    ownerUserId: string,
  ): Promise<void> {
    const manager = this.automations.manager;
    if (manager && typeof manager.transaction === "function") {
      await manager.transaction(async (em) => {
        await em.delete(PersonalAutomationRun, {
          automationId,
          ownerUserId,
        });
        await em.delete(PersonalAutomation, { id: automationId, ownerUserId });
      });
      return;
    }
    // 极简内存替身无 manager.transaction 时退回顺序删除（真 PG 走上面事务分支）。
    await this.runs.delete({ automationId, ownerUserId });
    await this.automations.delete({ id: automationId, ownerUserId });
  }

  private assertTriggerType(raw: string): PersonalAutomationTriggerType {
    const value = (raw ?? "").trim();
    if (
      !(PERSONAL_AUTOMATION_TRIGGER_TYPES as readonly string[]).includes(value)
    ) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_TRIGGER");
    }
    return value as PersonalAutomationTriggerType;
  }

  private assertActionType(raw: string): PersonalAutomationActionType {
    const value = (raw ?? "").trim();
    if (
      !(PERSONAL_AUTOMATION_ACTION_TYPES as readonly string[]).includes(value)
    ) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_ACTION");
    }
    return value as PersonalAutomationActionType;
  }

  private normalizeTriggerConfig(
    raw: unknown,
    triggerType: PersonalAutomationTriggerType,
  ): PersonalAutomationTriggerConfig {
    if (raw === null || raw === undefined) {
      if (triggerType === "schedule") {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_TRIGGER",
        );
      }
      return {};
    }
    if (typeof raw !== "object" || Array.isArray(raw)) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_TRIGGER");
    }
    const source = raw as Record<string, unknown>;
    const config: PersonalAutomationTriggerConfig = {};
    const fields = ["taskId", "projectId", "cron", "keyword"] as const;
    for (const field of fields) {
      const value = source[field];
      if (value === undefined || value === null) continue;
      if (typeof value !== "string") {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_TRIGGER",
        );
      }
      const trimmed = value.trim();
      if (!trimmed) continue;
      if (trimmed.length > TRIGGER_FIELD_MAX) {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_TRIGGER",
        );
      }
      config[field] = trimmed;
    }

    if (triggerType === "schedule") {
      const cron = config.cron;
      if (!cron) {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_TRIGGER",
        );
      }
      const segments = cron.split(/\s+/).filter(Boolean);
      if (segments.length !== 5 && segments.length !== 6) {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_TRIGGER",
        );
      }
    }
    return config;
  }

  private normalizeActionConfig(
    raw: unknown,
    actionType: PersonalAutomationActionType,
  ): PersonalAutomationActionConfig {
    if (raw === null || raw === undefined) return {};
    if (typeof raw !== "object" || Array.isArray(raw)) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_ACTION");
    }
    if (actionType === "record") return {};

    const source = raw as Record<string, unknown>;
    const config: PersonalAutomationActionConfig = {};
    const title = this.optionalActionString(source.title, NOTIFY_TITLE_MAX);
    if (title) config.title = title;
    const body = this.optionalActionString(source.body, NOTIFY_BODY_MAX);
    if (body) config.body = body;
    return config;
  }

  private optionalActionString(value: unknown, max: number): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_ACTION");
    }
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (trimmed.length > max) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_ACTION");
    }
    return trimmed;
  }

  private requireName(raw: string): string {
    const name = (raw ?? "").trim();
    if (!name || name.length > 160) {
      throw new AppError("INVALID_VALUE_FORMAT");
    }
    return name;
  }

  private normalizeText(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const text = raw.trim();
    return text ? text : null;
  }

  private ownerActor(ownerUserId: string): AuditActor | null {
    const id = Number(ownerUserId);
    return Number.isFinite(id) ? { id } : null;
  }

  private async writeAudit(
    actor: AuditActor | null,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "personal_automation",
        resourceId,
        userId: actor?.id,
        username: actor?.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        "audit " + action + " failed (fail-open): " + String(err),
      );
    }
  }

  private toView(row: PersonalAutomation): PersonalAutomationViewDto {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? null,
      ownerUserId: row.ownerUserId,
      triggerType: row.triggerType,
      triggerConfig: row.triggerConfig ?? {},
      actionType: row.actionType,
      actionConfig: row.actionConfig ?? {},
      enabled: row.enabled,
      lastRunAt: row.lastRunAt ?? null,
      runCount: row.runCount,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toRunView(row: PersonalAutomationRun): PersonalAutomationRunViewDto {
    return {
      id: row.id,
      automationId: row.automationId,
      ownerUserId: row.ownerUserId,
      triggerType: row.triggerType,
      actionType: row.actionType,
      status: row.status,
      detail: row.detail ?? null,
      payload: row.payload ?? {},
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
      createdAt: row.createdAt,
    };
  }
}
