import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional, type Type } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AgentSession } from "../agent/entities/agent-session.entity";
import { canOperateAgentSession } from "../agent/runtime/agent-session-ownership";
import { AgentEventStreamService } from "../agent/runtime/agent-event-stream.service";
import { AuditService } from "../audit/audit.service";
import type {
  CreateEmployeeSessionScheduleDto,
  EmployeeScheduleSnapshotDto,
  EmployeeSessionScheduleListDto,
  EmployeeSessionScheduleViewDto,
} from "./dto/personal-automation-employee-session.dto";
import {
  PersonalAutomation,
  type PersonalAutomationTriggerConfig,
} from "./entities/personal-automation.entity";
import { PersonalAutomationRun } from "./entities/personal-automation-run.entity";
import {
  PersonalAutomationSchedule,
  type PersonalAutomationScheduleRunStatus,
} from "./entities/personal-automation-schedule.entity";
import { PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX } from "./personal-automations.constants";
import { PersonalAutomationScheduleError } from "./personal-automation-schedule.errors";
import { PersonalAutomationsError } from "./personal-automations.errors";
import {
  computeNextCronRun,
  isValidCron5Field,
} from "./personal-automation-schedule.cron";

/** 每条员工会话的活跃定时上限（只统计 enabled=true）。 */
export const MAX_ACTIVE_EMPLOYEE_SESSION_SCHEDULES = 50;

/** 到期后允许回流投递的宽限窗口；超过即判 `deadline_exceeded` 漏送。 */
export const EMPLOYEE_SESSION_DELIVERY_DEADLINE_MS = 5 * 60_000;

/** 原投递信封的系统 actor（与站内其它系统投递同形）。 */
export const EMPLOYEE_SESSION_DELIVERY_ACTOR = "system:personal_automation";

/** 漏送 / 失败摘要码（`<code>: <detail>` 写入 schedule.lastError 与 run.detail）。 */
export const EMPLOYEE_SESSION_DELIVERY_REASON_CODES = [
  "deadline_exceeded",
  "previous_running",
  "failed",
  "agent_gone",
] as const;
export type EmployeeSessionDeliveryReasonCode =
  (typeof EMPLOYEE_SESSION_DELIVERY_REASON_CODES)[number];

/** 工具 / 服务层调用者：永远绑定自己所在的会话。 */
export interface EmployeeScheduleCaller {
  sessionId: string;
  user: AuthUser;
}

/** 到期回流投递结果（由 PersonalAutomationScheduleService.execute 消费）。 */
export interface EmployeeSessionDeliveryOutcome {
  status: PersonalAutomationScheduleRunStatus;
  error: string | null;
  matched: number;
}

interface DeliveryAttemptResult {
  status: PersonalAutomationScheduleRunStatus;
  summary: string | null;
  code: EmployeeSessionDeliveryReasonCode | null;
  deliveryAction: string | null;
}

const ERROR_MESSAGE_MAX = 500;
const SCHEDULE_NAME_MAX = 160;
const SCHEDULE_CRON_MAX = 120;
const BUSY_SESSION_STATUSES: readonly string[] = [
  "running",
  "pending",
  "waiting_input",
];
const TERMINAL_SESSION_STATUSES: readonly string[] = [
  "succeeded",
  "aborted",
  "budget_exceeded",
];

/**
 * Wave 59（R16 净室借鉴）：员工会话定时回流服务。
 *
 * 语义：`personal_automations.employeeSessionId` 非空 = 员工在自己的会话内排的
 * 定时。到期由既有 `PersonalAutomationScheduleService.claimDueSchedules` 原子
 * 认领（复用 LeaderGate，不另起调度器），本服务只负责「把 prompt 按原投递信封
 * 送回原会话」——同一 `agent_sessions.id`、同一历史与工作区，**不新建会话**。
 *
 * 归属：创建 / 列表 / 取消都强制 `automation.employeeSessionId === caller.sessionId`
 * 且规则所有者 = 调用用户；「别人的」与「不存在」同形 404（不泄露存在性）。
 *
 * 漏送可观测：目标会话归档 / 删除 / 上一轮未结束 / 超过投递期限 / 投递通道失败
 * 都会把本次 run 记为 failed 并写 `<code>: <detail>` 摘要（`deadline_exceeded`、
 * `previous_running`、`failed`，会话已不在时 detail 带 `agent_gone`）。人主动
 * 停用 / 删除规则由既有写面触发计划清理，不产生告警摘要。
 */
@Injectable()
export class PersonalAutomationEmployeeSessionService {
  private readonly logger = new Logger(
    PersonalAutomationEmployeeSessionService.name,
  );

  constructor(
    @InjectRepository(PersonalAutomation)
    private readonly automations: Repository<PersonalAutomation>,
    @InjectRepository(PersonalAutomationSchedule)
    private readonly schedules: Repository<PersonalAutomationSchedule>,
    @InjectRepository(PersonalAutomationRun)
    private readonly runs: Repository<PersonalAutomationRun>,
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    @Optional()
    private readonly moduleRef?: ModuleRef | null,
  ) {}

  /* ─────────────────────────── 写面 ─────────────────────────── */

  /** 在调用者所在员工会话内创建一条定时；创建即预排下一次 run 并冻结触发快照。 */
  async createForSession(
    caller: EmployeeScheduleCaller,
    dto: CreateEmployeeSessionScheduleDto,
    now: Date = new Date(),
  ): Promise<EmployeeSessionScheduleViewDto> {
    const session = await this.requireWritableSession(
      caller.user,
      caller.sessionId,
    );
    if (await this.isArchived(session.id)) {
      throw new PersonalAutomationScheduleError(
        "PERSONAL_AUTOMATION_SCHEDULE_INVALID_STATE",
      );
    }
    recordOwnershipAssertion("personal-automation-schedules", "write");

    const prompt = this.normalizePrompt(dto?.prompt);
    const cron = this.normalizeCron(dto?.cron);
    const nextRunAt = computeNextCronRun(cron, now);
    if (!nextRunAt) {
      // 语法合法但 4 年内无匹配落点（「永远不会有下一次」）同样拒绝。
      throw new PersonalAutomationScheduleError(
        "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
      );
    }
    const ownerUserId = String(caller.user.id);
    const activeCount = await this.automations.count({
      where: { employeeSessionId: session.id, enabled: true },
    });
    if (activeCount >= MAX_ACTIVE_EMPLOYEE_SESSION_SCHEDULES) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_LIMIT_EXCEEDED", {
        limit: MAX_ACTIVE_EMPLOYEE_SESSION_SCHEDULES,
      });
    }

    const name = this.normalizeName(dto?.name, prompt);
    const snapshot = this.buildSnapshot(session, now);
    const automation: PersonalAutomation = {
      id: randomUUID(),
      name,
      description: null,
      ownerUserId,
      employeeSessionId: session.id,
      triggerType: "schedule",
      triggerConfig: {
        cron,
        prompt,
        employeeScheduleSnapshot: snapshot,
      },
      actionType: "record",
      actionConfig: {},
      webhookTokenHash: null,
      webhookTokenPrefix: null,
      enabled: true,
      lastRunAt: null,
      runCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await this.automations.insert(automation);

    const schedule: PersonalAutomationSchedule = {
      id: randomUUID(),
      automationId: automation.id,
      ownerUserId,
      cron,
      enabled: true,
      nextRunAt,
      lastRunAt: null,
      lastStatus: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.schedules.upsert(this.schedules.create(schedule), [
        "automationId",
      ]);
    } catch (err: unknown) {
      // 计划落库失败不留下半成品规则（真 PG 由 FK 兜底，这里清理孤儿行）。
      await this.automations
        .delete({ id: automation.id, ownerUserId })
        .catch((): undefined => undefined);
      throw err;
    }

    await this.auditCreate(caller.user, automation.id, {
      sessionId: session.id,
      scheduleId: schedule.id,
      cron,
      nextRunAt: nextRunAt.toISOString(),
      employeeId: snapshot.employeeId,
      projectId: snapshot.projectId,
    });
    return this.toView(automation, schedule);
  }

  /** 取消（删除）本会话内的一条定时；跨会话 / 非本人 / 不存在一律 404。 */
  async cancelForSession(
    caller: EmployeeScheduleCaller,
    automationId: string,
    now: Date = new Date(),
  ): Promise<void> {
    if (!isUuidShape(automationId)) {
      throw new PersonalAutomationScheduleError(
        "PERSONAL_AUTOMATION_SCHEDULE_NOT_FOUND",
      );
    }
    const row = await this.automations.findOne({
      where: { id: automationId },
    });
    const callerSessionId = this.sessionKey(caller.sessionId);
    if (
      !row ||
      row.ownerUserId !== String(caller.user.id) ||
      row.employeeSessionId !== callerSessionId
    ) {
      throw new PersonalAutomationScheduleError(
        "PERSONAL_AUTOMATION_SCHEDULE_NOT_FOUND",
      );
    }
    recordOwnershipAssertion("personal-automation-schedules", "write");

    await this.schedules.delete({ automationId: row.id });
    await this.runs.delete({
      automationId: row.id,
      ownerUserId: row.ownerUserId,
    });
    await this.automations.delete({
      id: row.id,
      ownerUserId: row.ownerUserId,
    });
    await this.auditCancel(caller.user, row.id, {
      sessionId: caller.sessionId,
      cron: row.triggerConfig?.cron ?? null,
      cancelledAt: now.toISOString(),
    });
  }

  /* ─────────────────────────── 读面 ─────────────────────────── */

  /** 只列出绑定在调用者本会话、且归当前用户所有的定时（时间倒序）。 */
  async listForSession(
    caller: EmployeeScheduleCaller,
  ): Promise<EmployeeSessionScheduleListDto> {
    const session = await this.requireWritableSession(
      caller.user,
      caller.sessionId,
    );
    const ownerUserId = String(caller.user.id);
    const rows = await this.automations.find({
      where: { ownerUserId, employeeSessionId: session.id },
      order: { createdAt: "DESC", id: "DESC" },
    });
    if (rows.length === 0) return { items: [], total: 0 };
    const scheduleRows = await this.schedules.find({
      where: { automationId: In(rows.map((row) => row.id)) },
    });
    const byAutomation = new Map(
      scheduleRows.map((schedule) => [schedule.automationId, schedule]),
    );
    const items = rows.map((row) =>
      this.toView(row, byAutomation.get(row.id) ?? null),
    );
    return { items, total: items.length };
  }

  /* ─────────────────────────── 到期回流 ─────────────────────────── */

  /**
   * 到期把 prompt 送回绑定会话（不新建会话）。所有失败收敛为 failed 摘要，
   * 绝不向上抛：单条计划失败不能拖垮同一拍的其它计划。
   */
  async deliverDue(input: {
    automation: PersonalAutomation;
    schedule: PersonalAutomationSchedule;
    trigger: "cron" | "manual";
    dueAt?: Date;
    now?: Date;
  }): Promise<EmployeeSessionDeliveryOutcome> {
    const now = input.now ?? new Date();
    const dueAt = input.dueAt instanceof Date ? input.dueAt : now;
    let attempt: DeliveryAttemptResult;
    try {
      attempt = await this.attemptDelivery(input.automation, dueAt, now);
    } catch (err: unknown) {
      attempt = this.failure("failed", this.errorText(err));
    }
    await this.recordRun(input, dueAt, now, attempt);
    return {
      status: attempt.status,
      error: attempt.summary,
      matched: attempt.status === "ok" ? 1 : 0,
    };
  }

  private async attemptDelivery(
    automation: PersonalAutomation,
    dueAt: Date,
    now: Date,
  ): Promise<DeliveryAttemptResult> {
    const sessionId = automation.employeeSessionId;
    const prompt =
      typeof automation.triggerConfig?.prompt === "string"
        ? automation.triggerConfig.prompt.trim()
        : "";
    if (!sessionId || !isUuidShape(sessionId)) {
      return this.failure(
        "failed",
        "agent_gone 定时规则缺少有效会话绑定，未回流投递",
      );
    }
    if (!prompt) {
      return this.failure("failed", "定时规则缺少 prompt，未回流投递");
    }
    const lateMs = now.getTime() - dueAt.getTime();
    if (lateMs > EMPLOYEE_SESSION_DELIVERY_DEADLINE_MS) {
      return this.failure(
        "deadline_exceeded",
        `已超过投递期限 ${Math.round(lateMs / 1000)}s，本次未回流投递`,
      );
    }

    const session = await this.sessions.findOne({ where: { id: sessionId } });
    if (!session) {
      return this.failure(
        "failed",
        "agent_gone 目标会话已删除或不存在，未回流投递",
      );
    }
    if (await this.isArchived(sessionId)) {
      return this.failure("failed", "agent_gone 目标会话已归档，未回流投递");
    }
    if (BUSY_SESSION_STATUSES.includes(session.status)) {
      return this.failure(
        "previous_running",
        `目标会话上一轮尚未结束（${session.status}），本次未回流投递`,
      );
    }
    if (TERMINAL_SESSION_STATUSES.includes(session.status)) {
      return this.failure(
        "failed",
        `目标会话已处于终态（${session.status}），不能继续追加消息`,
      );
    }

    const stream = this.resolveService(AgentEventStreamService);
    if (!stream) {
      return this.failure("failed", "会话投递通道不可用，未回流投递");
    }
    const result = await stream.sendMessageAndResume(sessionId, {
      content: prompt,
      mode: "followup",
      actor: EMPLOYEE_SESSION_DELIVERY_ACTOR,
      viewer: undefined,
      clientMessageId: this.deliveryIdempotencyKey(sessionId, dueAt),
    });
    if (result?.action === "rejected_terminal") {
      return this.failure(
        "failed",
        `目标会话拒绝追加消息：${result.reason ?? result.status ?? "terminal"}`,
      );
    }
    return {
      status: "ok",
      summary: null,
      code: null,
      deliveryAction: result?.action ?? "enqueued",
    };
  }

  /** 本次投递的幂等键：同一计划同一到期时刻重放不会写第二条消息。 */
  private deliveryIdempotencyKey(sessionId: string, dueAt: Date): string {
    const sessionPart = sessionId.replace(/-/g, "").slice(0, 16);
    return `pa_${sessionPart}_${dueAt.getTime()}`;
  }

  private async recordRun(
    input: {
      automation: PersonalAutomation;
      schedule: PersonalAutomationSchedule;
      trigger: "cron" | "manual";
    },
    dueAt: Date,
    finishedAt: Date,
    attempt: DeliveryAttemptResult,
  ): Promise<void> {
    const { automation, schedule, trigger } = input;
    const detail = attempt.summary
      ? attempt.summary.slice(0, ERROR_MESSAGE_MAX)
      : null;
    const run: PersonalAutomationRun = {
      id: randomUUID(),
      automationId: automation.id,
      ownerUserId: automation.ownerUserId,
      triggerType: automation.triggerType,
      actionType: automation.actionType,
      status: attempt.status,
      detail,
      payload: {
        source: trigger,
        automationId: automation.id,
        cron: schedule.cron,
        employeeSessionId: automation.employeeSessionId,
        dueAt: dueAt.toISOString(),
        ...(attempt.code ? { reasonCode: attempt.code } : {}),
        ...(attempt.deliveryAction
          ? { deliveryAction: attempt.deliveryAction }
          : {}),
      },
      sessionId: automation.employeeSessionId,
      startedAt: finishedAt,
      finishedAt,
      createdAt: finishedAt,
    };
    try {
      await this.runs.insert(run);
    } catch (err: unknown) {
      this.logger.warn(
        `personal automation session run insert failed for ${automation.id}: ${this.errorText(err)}`,
      );
    }
    try {
      await this.automations.update(
        { id: automation.id, ownerUserId: automation.ownerUserId },
        {
          lastRunAt: finishedAt,
          runCount: () => '"runCount" + 1',
          updatedAt: finishedAt,
        },
      );
    } catch (err: unknown) {
      this.logger.warn(
        `personal automation session counter update failed for ${automation.id}: ${this.errorText(err)}`,
      );
    }
  }

  /* ─────────────────────────── 内部 ─────────────────────────── */

  private failure(
    code: EmployeeSessionDeliveryReasonCode,
    detail: string,
  ): DeliveryAttemptResult {
    const summary = `${code}: ${detail}`;
    return {
      status: "failed",
      summary: summary.slice(0, ERROR_MESSAGE_MAX),
      code,
      deliveryAction: null,
    };
  }

  /** 会话必须存在且归当前用户可写（ADMIN 或原发起人）；否则与不存在同形 404。 */
  private async requireWritableSession(
    user: AuthUser,
    sessionId: string,
  ): Promise<AgentSession> {
    const sessionKey = this.sessionKey(sessionId);
    if (!sessionKey) {
      throw new PersonalAutomationScheduleError(
        "PERSONAL_AUTOMATION_SCHEDULE_NOT_FOUND",
      );
    }
    const session = await this.sessions.findOne({
      where: { id: sessionKey },
    });
    if (!session || !canOperateAgentSession(user, session)) {
      throw new PersonalAutomationScheduleError(
        "PERSONAL_AUTOMATION_SCHEDULE_NOT_FOUND",
      );
    }
    return session;
  }

  /** 会话 id 归一：UUID 形状才保留（小写化，避免大写输入与库内值错配）。 */
  private sessionKey(raw: unknown): string {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    return isUuidShape(trimmed) ? trimmed.toLowerCase() : "";
  }

  private async isArchived(sessionId: string): Promise<boolean> {
    const rows = await this.sessions.query(
      `SELECT 1 AS "hit" FROM "employee_session_archive" WHERE "session_id" = $1 LIMIT 1`,
      [sessionId],
    );
    return Array.isArray(rows) && rows.length > 0;
  }

  private normalizePrompt(raw: unknown): string {
    const prompt = typeof raw === "string" ? raw.trim() : "";
    if (
      prompt.length === 0 ||
      prompt.length > PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `prompt must be 1..${PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX} chars`,
      });
    }
    return prompt;
  }

  private normalizeCron(raw: unknown): string {
    const cron = typeof raw === "string" ? raw.trim() : "";
    if (
      cron.length === 0 ||
      cron.length > SCHEDULE_CRON_MAX ||
      !isValidCron5Field(cron)
    ) {
      throw new PersonalAutomationScheduleError(
        "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
      );
    }
    return cron;
  }

  private normalizeName(raw: unknown, prompt: string): string {
    const provided = typeof raw === "string" ? raw.trim() : "";
    if (provided.length > SCHEDULE_NAME_MAX) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `name must be <= ${SCHEDULE_NAME_MAX} chars`,
      });
    }
    if (provided.length > 0) return provided;
    const firstLine = prompt.split(/\r?\n/, 1)[0]?.trim() ?? "";
    const suffix = firstLine.slice(0, 60);
    return `会话定时 · ${suffix}`.slice(0, SCHEDULE_NAME_MAX);
  }

  private buildSnapshot(
    session: AgentSession,
    now: Date,
  ): EmployeeScheduleSnapshotDto {
    const ctx = (session.contextJson ?? {}) as Record<string, unknown>;
    const scalar = (value: unknown): string | null =>
      typeof value === "string" && value.trim() ? value.trim() : null;
    return {
      sessionId: session.id,
      sessionKind: scalar(session.kind),
      employeeId: scalar(ctx.employeeId),
      projectId: scalar(ctx.projectId),
      capturedAt: now.toISOString(),
    };
  }

  private toView(
    automation: PersonalAutomation,
    schedule: PersonalAutomationSchedule | null,
  ): EmployeeSessionScheduleViewDto {
    const cfg: PersonalAutomationTriggerConfig = automation.triggerConfig ?? {};
    const prompt = typeof cfg.prompt === "string" ? cfg.prompt : "";
    const snapshot = cfg.employeeScheduleSnapshot ?? null;
    return {
      id: automation.id,
      scheduleId: schedule?.id ?? null,
      sessionId: automation.employeeSessionId ?? snapshot?.sessionId ?? "",
      ownerUserId: automation.ownerUserId,
      name: automation.name,
      prompt,
      cron: schedule?.cron ?? cfg.cron ?? "",
      enabled: automation.enabled && (schedule?.enabled ?? true),
      nextRunAt: schedule?.nextRunAt ?? null,
      lastRunAt: schedule?.lastRunAt ?? automation.lastRunAt ?? null,
      lastStatus: schedule?.lastStatus ?? null,
      lastError: schedule?.lastError ?? null,
      snapshot,
      createdAt: automation.createdAt,
      updatedAt: automation.updatedAt,
    };
  }

  private resolveService<T>(token: Type<T>): T | null {
    try {
      return this.moduleRef?.get(token, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }

  private async auditCreate(
    user: AuthUser,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    const audit = this.resolveService(AuditService);
    if (!audit) return;
    try {
      await audit.log({
        action: "personal_automation.employee_schedule.create",
        resource: "personal_automation",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `audit personal_automation.employee_schedule.create failed (fail-open): ${this.errorText(err)}`,
      );
    }
  }

  private async auditCancel(
    user: AuthUser,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    const audit = this.resolveService(AuditService);
    if (!audit) return;
    try {
      await audit.log({
        action: "personal_automation.employee_schedule.cancel",
        resource: "personal_automation",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `audit personal_automation.employee_schedule.cancel failed (fail-open): ${this.errorText(err)}`,
      );
    }
  }

  private errorText(err: unknown): string {
    return err instanceof Error ? err.message || err.name : String(err);
  }
}
