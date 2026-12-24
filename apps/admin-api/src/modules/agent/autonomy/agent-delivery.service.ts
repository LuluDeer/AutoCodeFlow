import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, LessThanOrEqual, Repository } from "typeorm";
import { Cron } from "@nestjs/schedule";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../../common/utils/cron-guard.util";
import { computeNextCronFirePoint } from "../../task/fire-point.util";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import { AgentEventStreamService } from "../runtime/agent-event-stream.service";
import {
  AgentScheduledDelivery,
  type AgentDeliveryScheduleType,
} from "./entities/agent-scheduled-delivery.entity";
import { UserRole } from "../../users/entities/user.entity";

/**
 * W3-3：Agent 自有定时任务投递。
 *
 * ## 并发 / 防重口径
 *
 * - 扫描器经 Leader 门禁（非 Leader 短路）；多副本下仍以 DB 条件写认领为准：
 *   `UPDATE ... WHERE id=$1 AND status='active' AND nextRunAt=$2`，只有
 *   affected=1 的副本投递。
 * - once 认领即置 `completed`（不再重投同一拍）；cron 认领时把 `nextRunAt`
 *   推进到下一个落点。投递失败记录 `lastError` / `failureCount`，不热重试
 *   同一时刻。
 * - 投递一律复用既有 `AgentEventStreamService.sendMessageAndResume`（追加
 *   用户步 + 入队 / steer），不直写 `run()`、不绕过会话状态机。
 */
@Injectable()
export class AgentDeliveryService {
  private readonly logger = new Logger(AgentDeliveryService.name);

  /** 单轮扫描上限（与既有触发器扫描同量级）。 */
  static readonly SCAN_LIMIT = 50;
  /** 失败次数达到该阈值后自动置 disabled_error，需人工处置。 */
  static readonly MAX_FAILURES = 5;
  /** lastError 截断长度。 */
  static readonly MAX_ERROR_CHARS = 500;

  constructor(
    @InjectRepository(AgentScheduledDelivery)
    private readonly repo: Repository<AgentScheduledDelivery>,
    private readonly sessions: AgentSessionService,
    private readonly stream: AgentEventStreamService,
    @Optional()
    private readonly leaderGate?: LeaderGateService,
  ) {}

  // ── CRUD ────────────────────────────────────────────────────────────────

  /** 创建定时投递任务。 */
  async create(
    sessionId: string,
    dto: {
      prompt: string;
      scheduleType: AgentDeliveryScheduleType;
      runAt?: string;
      cronExpression?: string;
      timezone?: string;
    },
    viewer?: AuthUser | null,
  ): Promise<AgentScheduledDelivery> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);

    const prompt = dto.prompt?.trim() ?? "";
    if (!prompt) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "投递指令正文不能为空",
      });
    }

    const plan = this.resolvePlan(
      dto.scheduleType,
      dto.runAt,
      dto.cronExpression,
      dto.timezone,
    );

    const row = this.repo.create({
      sessionId: session.id,
      createdBy: this.resolveCreatedBy(viewer),
      prompt,
      scheduleType: dto.scheduleType,
      runAt: plan.runAt,
      cronExpression: plan.cronExpression,
      timezone: plan.timezone,
      enabled: true,
      nextRunAt: plan.nextRunAt,
      status: "active",
      failureCount: 0,
    });
    // adr-026-exempt: 新建实体 INSERT（新主键首次落库），不覆盖任何既有行状态
    return this.repo.save(row);
  }

  /** 列表（非 ADMIN 仅本人名下；属主口径与会话归属同源）。 */
  async list(
    viewer?: AuthUser | null,
    paging: { limit?: number; offset?: number } = {},
  ): Promise<AgentScheduledDelivery[]> {
    const tokens = this.ownerTokens(viewer);
    const take = Math.min(Math.max(paging.limit ?? 20, 1), 100);
    const skip = Math.max(paging.offset ?? 0, 0);
    if (tokens) {
      return this.repo.find({
        where: { createdBy: In(tokens) },
        order: { nextRunAt: "ASC" },
        take,
        skip,
      });
    }
    return this.repo.find({ order: { nextRunAt: "ASC" }, take, skip });
  }

  /** 读取单条（归属校验）。 */
  async get(
    id: string,
    viewer?: AuthUser | null,
  ): Promise<AgentScheduledDelivery> {
    const row = await this.requireOwned(id, viewer);
    return row;
  }

  /** 更新计划 / 正文；提交后整体复核下一次落点。 */
  async update(
    id: string,
    dto: {
      prompt?: string;
      scheduleType?: AgentDeliveryScheduleType;
      runAt?: string;
      cronExpression?: string;
      timezone?: string;
    },
    viewer?: AuthUser | null,
  ): Promise<AgentScheduledDelivery> {
    const row = await this.requireOwned(id, viewer);
    const scheduleType = dto.scheduleType ?? row.scheduleType;
    const plan = this.resolvePlan(
      scheduleType,
      dto.runAt ?? row.runAt?.toISOString(),
      dto.cronExpression ?? row.cronExpression ?? undefined,
      dto.timezone ?? row.timezone ?? undefined,
    );
    const prompt = dto.prompt?.trim() ?? row.prompt;
    if (!prompt) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "投递指令正文不能为空",
      });
    }
    await this.repo.update(id, {
      prompt,
      scheduleType,
      runAt: plan.runAt,
      cronExpression: plan.cronExpression,
      timezone: plan.timezone,
      nextRunAt: plan.nextRunAt,
      lastError: null,
    });
    return this.repo.findOneByOrFail({ id });
  }

  /** 暂停（enabled=false，status=paused）。 */
  async pause(
    id: string,
    viewer?: AuthUser | null,
  ): Promise<AgentScheduledDelivery> {
    await this.requireOwned(id, viewer);
    await this.repo.update(id, { enabled: false, status: "paused" });
    return this.repo.findOneByOrFail({ id });
  }

  /** 恢复（enabled=true，status=active；按当前计划重算下一次落点）。 */
  async resume(
    id: string,
    viewer?: AuthUser | null,
  ): Promise<AgentScheduledDelivery> {
    const row = await this.requireOwned(id, viewer);
    const plan = this.resolvePlan(
      row.scheduleType,
      row.runAt?.toISOString(),
      row.cronExpression ?? undefined,
      row.timezone ?? undefined,
    );
    await this.repo.update(id, {
      enabled: true,
      status: "active",
      nextRunAt: plan.nextRunAt,
      lastError: null,
    });
    return this.repo.findOneByOrFail({ id });
  }

  /** 删除（物理删除；无外键级联需求）。 */
  async remove(id: string, viewer?: AuthUser | null): Promise<void> {
    await this.requireOwned(id, viewer);
    await this.repo.delete({ id });
  }

  /** 手动立即触发一次（仍走原子认领，防与扫描并发重复投递）。 */
  async runNow(
    id: string,
    viewer?: AuthUser | null,
  ): Promise<AgentScheduledDelivery> {
    const row = await this.requireOwned(id, viewer);
    if (row.status === "completed") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "一次性任务已投递完成，不能重复触发",
      });
    }
    const now = new Date();
    const claimed = await this.claim(row, now);
    if (!claimed) {
      return this.repo.findOneByOrFail({ id });
    }
    await this.dispatch(row, now);
    return this.repo.findOneByOrFail({ id });
  }

  // ── 扫描 ───────────────────────────────────────────────────────────────

  /** 每分钟扫描到期任务；Leader 门禁 + guardedCron 异常闸。 */
  @Cron("* * * * *")
  async scanDue(): Promise<void> {
    if (!this.isLeader()) return;
    await guardedCron("agent.autonomy.delivery.scanDue", this.logger, () =>
      this.scanDueBody(),
    );
  }

  private async scanDueBody(): Promise<void> {
    if (!this.isLeader()) return;
    const now = new Date();
    const due = await this.repo.find({
      where: {
        enabled: true,
        status: "active",
        nextRunAt: LessThanOrEqual(now),
      },
      order: { nextRunAt: "ASC" },
      take: AgentDeliveryService.SCAN_LIMIT,
    });
    for (const row of due) {
      const claimed = await this.claim(row, now);
      if (!claimed) continue;
      await this.dispatch(row, now);
    }
  }

  /**
   * 原子认领：CAS 条件带 `nextRunAt` 快照，并发副本 / 行被并发改动时 affected=0。
   * once 认领即 completed；cron 认领时推进到下一个落点。
   * @returns true = 本副本认领成功，可以投递。
   */
  private async claim(
    row: AgentScheduledDelivery,
    now: Date,
  ): Promise<boolean> {
    if (row.scheduleType === "once") {
      const res = await this.repo.update(
        { id: row.id, status: "active", nextRunAt: row.nextRunAt },
        { status: "completed", lastRunAt: now, lastError: null },
      );
      return (res.affected ?? 0) === 1;
    }
    const next = computeNextCronFirePoint(row.cronExpression, row.timezone);
    if (!next) {
      await this.repo.update(row.id, {
        status: "disabled_error",
        enabled: false,
        lastError: "cron 表达式已失效，无法计算下一个落点",
      });
      return false;
    }
    const res = await this.repo.update(
      { id: row.id, status: "active", nextRunAt: row.nextRunAt },
      { lastRunAt: now, nextRunAt: next, lastError: null },
    );
    return (res.affected ?? 0) === 1;
  }

  /** 投递一条已认领任务；失败留痕，不向上抛（扫描一轮不被单条拖垮）。 */
  private async dispatch(
    row: AgentScheduledDelivery,
    now: Date,
  ): Promise<void> {
    try {
      const result = await this.stream.sendMessageAndResume(row.sessionId, {
        content: row.prompt,
        actor: "system:agent_scheduled",
        viewer: undefined,
      });
      if (result.action === "rejected_terminal") {
        await this.repo.update(row.id, {
          lastError: `目标会话已终态（${result.status}）：${result.reason ?? "未投递"}`,
          failureCount: row.failureCount + 1,
        });
      } else {
        await this.repo.update(row.id, {
          lastDeliveredAt: now,
          lastError: null,
          failureCount: 0,
        });
      }
    } catch (err: unknown) {
      const summary = this.sanitizeError(err);
      const failureCount = row.failureCount + 1;
      await this.repo.update(row.id, {
        lastError: summary,
        failureCount,
        ...(failureCount >= AgentDeliveryService.MAX_FAILURES
          ? { status: "disabled_error" as const, enabled: false }
          : {}),
      });
      this.logger.warn(
        `agent scheduled delivery ${row.id} dispatch failed: ${summary}`,
      );
    }
  }

  // ── 内部 ───────────────────────────────────────────────────────────────

  /** 归属校验：非本人与不存在同形 404。 */
  private async requireOwned(
    id: string,
    viewer?: AuthUser | null,
  ): Promise<AgentScheduledDelivery> {
    const row = await this.repo.findOneBy({ id });
    if (!row) {
      throw new AppError(ErrorCode.AGENT_SESSION_NOT_FOUND, { sessionId: id });
    }
    if (viewer === undefined) return row;
    const tokens = this.ownerTokens(viewer);
    if (tokens && !tokens.includes(row.createdBy ?? "")) {
      throw new AppError(ErrorCode.AGENT_SESSION_NOT_FOUND, { sessionId: id });
    }
    return row;
  }

  /** 计算计划落点；非法表达式 / 过去时刻拒绝。 */
  private resolvePlan(
    scheduleType: AgentDeliveryScheduleType,
    runAt: string | undefined,
    cronExpression: string | undefined,
    timezone: string | undefined,
  ): {
    runAt: Date | null;
    cronExpression: string | null;
    timezone: string | null;
    nextRunAt: Date | null;
  } {
    if (scheduleType === "once") {
      if (!runAt) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "once 任务必须提供 runAt",
        });
      }
      const at = new Date(runAt);
      if (Number.isNaN(at.getTime())) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "runAt 不是合法的 ISO 时间",
        });
      }
      if (at.getTime() <= Date.now()) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "定时时间不能早于当前时间",
        });
      }
      return { runAt: at, cronExpression: null, timezone: null, nextRunAt: at };
    }
    const expr = cronExpression?.trim();
    if (!expr) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "cron 任务必须提供 cronExpression",
      });
    }
    const next = computeNextCronFirePoint(expr, timezone);
    if (!next) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `cron 表达式非法：${expr}`,
      });
    }
    return {
      runAt: null,
      cronExpression: expr,
      timezone: timezone?.trim() || null,
      nextRunAt: next,
    };
  }

  private resolveCreatedBy(viewer?: AuthUser | null): string | null {
    if (!viewer) return null;
    return viewer.id != null ? `user:${viewer.id}` : `user:${viewer.username}`;
  }

  private ownerTokens(viewer?: AuthUser | null): string[] | null {
    if (!viewer) return null;
    if (viewer.role === UserRole.ADMIN) return null;
    return [
      `user:${viewer.id}`,
      `user:${viewer.username}`,
      String(viewer.id),
      viewer.username,
    ];
  }

  private sanitizeError(err: unknown): string {
    const msg = err instanceof Error ? err.message : String(err);
    return msg.length > AgentDeliveryService.MAX_ERROR_CHARS
      ? msg.slice(0, AgentDeliveryService.MAX_ERROR_CHARS)
      : msg;
  }

  private isLeader(): boolean {
    return !this.leaderGate || this.leaderGate.isLeader;
  }
}
