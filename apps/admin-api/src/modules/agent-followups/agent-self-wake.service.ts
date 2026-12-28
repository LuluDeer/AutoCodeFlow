import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, In, MoreThan, Repository } from "typeorm";

import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { unwrapPgReturningRows } from "../../common/utils/pg-returning.util";
import { AgentSession } from "../agent/entities/agent-session.entity";
import {
  canAccessAgentSession,
  canOperateAgentSession,
} from "../agent/runtime/agent-session-ownership";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import { followupError } from "./agent-followups.errors";
import {
  isOwnerOrAdmin,
  MAX_OPEN_WAKES_PER_SESSION,
  MAX_WAKE_RELAYS,
  normalizeOptionalUuid,
  normalizeWakeNote,
  resolveAndValidateWakeAt,
  resolveTargetOwnerUserId,
  SESSION_WAKE_WRITE_GUARD_RESOURCE,
  toIsoOrNull,
} from "./agent-followups.util";
import type {
  AgentSessionWakeListResponseDto,
  AgentSessionWakeViewDto,
  CancelAgentSessionWakeResponseDto,
  ListAgentSessionWakesQueryDto,
  ResetAgentSessionWakeRelayResponseDto,
  ScheduleAgentSessionWakeDto,
} from "./dto/agent-session-wake.dto";
import {
  AGENT_SESSION_WAKE_STATUSES,
  AgentSessionWake,
} from "./entities/agent-session-wake.entity";

const DEFAULT_LIST_LIMIT = 100;
const MAX_LIST_LIMIT = 200;
const DEFAULT_COLLECT_LIMIT = 50;
const MAX_COLLECT_LIMIT = 200;
const MAX_ERROR_MESSAGE_LENGTH = 1000;

interface RawWakeSqlRow {
  id: string;
  session_id: string;
  owner_user_id: number | string;
  employee_id: string | null;
  wake_at: Date | string;
  note: string;
  relay_count: number | string;
  status: AgentSessionWake["status"];
  fired_at: Date | string | null;
  error_message: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function hasTransactionalManager(
  repo: Repository<AgentSessionWake>,
): repo is Repository<AgentSessionWake> & { manager: EntityManager } {
  const manager = (repo as { manager?: EntityManager }).manager;
  return (
    !!manager &&
    typeof (manager as { transaction?: unknown }).transaction === "function" &&
    typeof (manager as { getRepository?: unknown }).getRepository === "function"
  );
}

function hasSqlQueryManager(
  repo: Repository<AgentSessionWake>,
): repo is Repository<AgentSessionWake> & {
  manager: EntityManager & {
    query: (sql: string, params?: unknown[]) => Promise<unknown>;
  };
} {
  const manager = (repo as { manager?: EntityManager }).manager;
  return (
    !!manager &&
    typeof (manager as { query?: unknown }).query === "function" &&
    typeof (manager as { transaction?: unknown }).transaction === "function"
  );
}

function timestampMs(value: Date | string | null | undefined): number {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * 有界会话自唤醒调度服务（Bounded Self-Wake Scheduler）。
 *
 * 服务端硬性护栏（不可被客户端或工具入参绕过）：
 *  1. 延迟区间：`1 分钟 <= wakeAt - now <= 30 天`；
 *  2. 并发打开态上限：单会话最多同时存在 `5` 条 `scheduled` 唤醒计划；
 *  3. 连续自唤醒接力硬上限：`MAX_WAKE_RELAYS = 24`，按会话持久化计算，
 *     仅当人工发送消息触发 `resetRelayStreak` / `resetRelayStreakInternal` 时复位，
 *     从数学上阻断无限自唤醒循环；
 *  4. 多副本安全：`collectDueWakes(now)` 在 PostgreSQL 上使用 `FOR UPDATE SKIP LOCKED`
 *     原子认领到期任务，并提供 `collectDueWakesAsLeader` 与 `LeaderGateService` + `guardedCron` 对接；
 *  5. 属主隔离：严格校验目标会话 / 唤醒记录归属或 ADMIN，并落 `recordOwnershipAssertion("agent_session_wake", "write")`。
 */
@Injectable()
export class AgentSelfWakeService {
  private readonly logger = new Logger(AgentSelfWakeService.name);

  constructor(
    @InjectRepository(AgentSessionWake)
    private readonly wakes: Repository<AgentSessionWake>,
    @Optional()
    @InjectRepository(AgentSession)
    private readonly sessions?: Repository<AgentSession> | null,
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  /** 列出会话自唤醒计划（支持按 `sessionId`、`status` 过滤，严格属主隔离）。 */
  async list(
    user: AuthUser,
    query: ListAgentSessionWakesQueryDto = {},
  ): Promise<AgentSessionWakeListResponseDto> {
    const ownerUserId = resolveTargetOwnerUserId(user, query.ownerUserId);
    const sessionId = normalizeOptionalUuid(query.sessionId, "sessionId");

    if (
      query.status !== undefined &&
      !AGENT_SESSION_WAKE_STATUSES.includes(query.status)
    ) {
      throw followupError("AGENT_WAKE_INVALID_INPUT", {
        reason: "invalid status filter",
      });
    }

    if (sessionId && this.sessions) {
      const session = await this.sessions.findOne({ where: { id: sessionId } });
      if (!session || !canAccessAgentSession(user, session, { mode: "read" })) {
        throw followupError("AGENT_WAKE_SESSION_NOT_FOUND");
      }
    }

    const limit = Math.min(
      MAX_LIST_LIMIT,
      Math.max(1, Math.trunc(query.limit ?? DEFAULT_LIST_LIMIT)),
    );

    const where: Partial<AgentSessionWake> = { ownerUserId };
    if (sessionId) where.sessionId = sessionId;
    if (query.status) where.status = query.status;

    const rows = await this.wakes.find({
      where,
      order: { wakeAt: "ASC", createdAt: "DESC" },
    });

    const sliced = rows.slice(0, limit);
    return {
      items: sliced.map((row) => this.toView(row)),
      total: rows.length,
      maxOpenPerSession: MAX_OPEN_WAKES_PER_SESSION,
      maxWakeRelays: MAX_WAKE_RELAYS,
    };
  }

  /**
   * 调度一次会话自唤醒：
   *  - 强校验 `1 min <= delay <= 30 days`；
   *  - 强校验单会话打开态 `<= 5`；
   *  - 服务端按会话持久化接力深度递增 `relayCount`，超过 `MAX_WAKE_RELAYS (24)` 阻断并记录 `blocked_cap`。
   */
  async scheduleWake(
    user: AuthUser,
    dto: ScheduleAgentSessionWakeDto,
    now: Date = new Date(),
  ): Promise<AgentSessionWakeViewDto> {
    const ownerUserId = resolveTargetOwnerUserId(user, dto.ownerUserId);
    const sessionId = normalizeOptionalUuid(dto.sessionId, "sessionId");
    if (!sessionId) {
      throw followupError("AGENT_WAKE_INVALID_INPUT", {
        reason: "sessionId is required",
      });
    }
    const employeeId = normalizeOptionalUuid(dto.employeeId, "employeeId");
    const note = normalizeWakeNote(dto.note);
    const wakeAt = resolveAndValidateWakeAt(
      {
        wakeAt: dto.wakeAt,
        delaySeconds: dto.delaySeconds,
        delayMinutes: dto.delayMinutes,
      },
      now,
    );

    await this.assertSessionWritable(user, sessionId);
    recordOwnershipAssertion("agent_session_wake", "write");

    type ScheduleOutcome =
      | { kind: "created"; row: AgentSessionWake }
      | { kind: "blocked_cap"; currentRelayCount: number };

    const executeSchedule = async (
      repo: Repository<AgentSessionWake>,
      em?: EntityManager,
    ): Promise<ScheduleOutcome> => {
      // 在真实 PostgreSQL 事务内按 sessionId 加事务级咨询锁，避免并发突破 5 条 / 24 次上限
      if (em && typeof em.query === "function") {
        await em.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
          `agent_session_wake:${sessionId}`,
        ]);
      }

      const activeRows = await repo.find({
        where: {
          sessionId,
          status: In(["scheduled", "fired"]),
        },
      });

      let openCount = 0;
      let maxRelay = 0;
      for (const row of activeRows) {
        if (row.status === "scheduled") {
          openCount += 1;
        }
        const rc = Number(row.relayCount ?? 0);
        if (Number.isFinite(rc) && rc > maxRelay) {
          maxRelay = rc;
        }
      }

      if (openCount >= MAX_OPEN_WAKES_PER_SESSION) {
        throw followupError("AGENT_WAKE_OPEN_LIMIT_EXCEEDED", {
          limit: MAX_OPEN_WAKES_PER_SESSION,
        });
      }

      const nextRelayCount = maxRelay + 1;
      if (nextRelayCount > MAX_WAKE_RELAYS) {
        return { kind: "blocked_cap", currentRelayCount: maxRelay };
      }

      const entity = repo.create({
        sessionId,
        ownerUserId,
        employeeId,
        wakeAt,
        note,
        relayCount: nextRelayCount,
        status: "scheduled",
        firedAt: null,
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
      });

      const insertResult = await repo.insert(entity);
      const insertedId = insertResult.identifiers?.[0]?.id as
        string | undefined;
      if (insertedId) {
        entity.id = insertedId;
      }

      return { kind: "created", row: entity };
    };

    const outcome = hasTransactionalManager(this.wakes)
      ? await this.wakes.manager.transaction((em) =>
          executeSchedule(em.getRepository(AgentSessionWake), em),
        )
      : await executeSchedule(this.wakes);

    if (outcome.kind === "blocked_cap") {
      await this.recordBlockedCapMarkerIfNeeded({
        sessionId,
        ownerUserId,
        employeeId,
        wakeAt,
        note,
        currentRelayCount: outcome.currentRelayCount,
        now,
      });
      await this.writeAudit(user, "agent_session_wake.blocked_cap", sessionId, {
        ownerUserId,
        relayCount: outcome.currentRelayCount,
        limit: MAX_WAKE_RELAYS,
      });
      throw followupError("AGENT_WAKE_RELAY_CAP_EXCEEDED", {
        limit: MAX_WAKE_RELAYS,
      });
    }

    await this.writeAudit(user, "agent_session_wake.schedule", outcome.row.id, {
      sessionId,
      ownerUserId,
      employeeId,
      wakeAt: wakeAt.toISOString(),
      relayCount: outcome.row.relayCount,
    });

    return this.toView(outcome.row);
  }

  /** 取消一条尚处于 `scheduled` 状态的自唤醒计划（原子条件更新防竞态）。 */
  async cancelWake(
    user: AuthUser,
    id: string,
    now: Date = new Date(),
  ): Promise<CancelAgentSessionWakeResponseDto> {
    const cleanId = normalizeOptionalUuid(id, "id");
    if (!cleanId) {
      throw followupError("AGENT_WAKE_NOT_FOUND");
    }

    const row = await this.wakes.findOne({ where: { id: cleanId } });
    if (!row || !isOwnerOrAdmin(user, row.ownerUserId)) {
      throw followupError("AGENT_WAKE_NOT_FOUND");
    }

    recordOwnershipAssertion("agent_session_wake", "write");

    if (row.status !== "scheduled") {
      throw followupError("AGENT_WAKE_NOT_CANCELLABLE", {
        status: row.status,
      });
    }

    const updateResult = await this.wakes.update(
      { id: row.id, status: "scheduled" },
      { status: "cancelled", updatedAt: now },
    );

    if (
      typeof updateResult.affected === "number" &&
      updateResult.affected === 0
    ) {
      const latest = await this.wakes.findOne({ where: { id: row.id } });
      throw followupError("AGENT_WAKE_NOT_CANCELLABLE", {
        status: latest?.status ?? "fired",
      });
    }

    const updated: AgentSessionWake = {
      ...row,
      status: "cancelled",
      updatedAt: now,
    };

    await this.writeAudit(user, "agent_session_wake.cancel", row.id, {
      sessionId: row.sessionId,
      ownerUserId: row.ownerUserId,
    });

    return {
      cancelled: true,
      id: row.id,
      item: this.toView(updated),
    };
  }

  /**
   * 人工发送消息时复位指定会话的连续自唤醒接力计数（HTTP 端点入口，严格属主或 ADMIN 校验）。
   */
  async resetRelayStreak(
    user: AuthUser,
    sessionId: string,
    now: Date = new Date(),
  ): Promise<ResetAgentSessionWakeRelayResponseDto> {
    const cleanSessionId = normalizeOptionalUuid(sessionId, "sessionId");
    if (!cleanSessionId) {
      throw followupError("AGENT_WAKE_SESSION_NOT_FOUND");
    }

    if (this.sessions) {
      await this.assertSessionWritable(user, cleanSessionId);
    } else if (user.role !== UserRole.ADMIN) {
      // 无 sessionRepo（独立单测夹具）时，按已有唤醒行归属拦截非本人会话
      const existing = await this.wakes.find({
        where: { sessionId: cleanSessionId },
      });
      if (
        existing.length > 0 &&
        !existing.every((row) => isOwnerOrAdmin(user, row.ownerUserId))
      ) {
        throw followupError("AGENT_WAKE_SESSION_NOT_FOUND");
      }
    }

    recordOwnershipAssertion("agent_session_wake", "write");

    const affectedRows = await this.resetRelayStreakInternal(
      cleanSessionId,
      now,
    );

    await this.writeAudit(
      user,
      "agent_session_wake.reset_relay",
      cleanSessionId,
      {
        affectedRows,
      },
    );

    return {
      sessionId: cleanSessionId,
      reset: true,
      affectedRows,
      currentRelayCount: 0,
    };
  }

  /**
   * 内部复位入口：供会话人工消息管线直接调用（将本会话历史与在途 `relay_count` 归零，
   * 恢复完整的 `MAX_WAKE_RELAYS` 连续自唤醒配额）。
   */
  async resetRelayStreakInternal(
    sessionId: string,
    now: Date = new Date(),
  ): Promise<number> {
    const cleanSessionId = normalizeOptionalUuid(sessionId, "sessionId");
    if (!cleanSessionId) return 0;

    const result = await this.wakes.update(
      {
        sessionId: cleanSessionId,
        relayCount: MoreThan(0),
      },
      {
        relayCount: 0,
        updatedAt: now,
      },
    );

    return result.affected ?? 0;
  }

  /**
   * 供调度器 / Cron 消费的到期唤醒原子认领入口：
   *  1. 防御性拦截：若存在 `relay_count > MAX_WAKE_RELAYS` 的到期 `scheduled` 行，
   *     先原子标记为 `blocked_cap` 而绝不触发；
   *  2. 原子认领到期合法行（PostgreSQL 上使用 `FOR UPDATE SKIP LOCKED` + `RETURNING *`），
   *     将其状态推进为 `fired` 并写入 `fired_at`，避免多副本重复唤醒。
   */
  async collectDueWakes(
    now: Date = new Date(),
    options?: { limit?: number },
  ): Promise<AgentSessionWakeViewDto[]> {
    const limit = Math.min(
      MAX_COLLECT_LIMIT,
      Math.max(1, Math.trunc(options?.limit ?? DEFAULT_COLLECT_LIMIT)),
    );

    if (hasSqlQueryManager(this.wakes)) {
      return this.wakes.manager.transaction(async (em) => {
        await em.query(
          `UPDATE "agent_session_wakes"
           SET "status" = 'blocked_cap',
               "error_message" = $1,
               "updated_at" = $2
           WHERE "status" = 'scheduled'
             AND "wake_at" <= $2
             AND "relay_count" > $3`,
          [
            `Consecutive self-wake relay cap (${MAX_WAKE_RELAYS}) exceeded`,
            now,
            MAX_WAKE_RELAYS,
          ],
        );

        const rawClaimed: unknown = await em.query(
          `WITH due AS (
             SELECT "id"
             FROM "agent_session_wakes"
             WHERE "status" = 'scheduled'
               AND "wake_at" <= $1
               AND "relay_count" <= $2
             ORDER BY "wake_at" ASC, "created_at" ASC
             FOR UPDATE SKIP LOCKED
             LIMIT $3
           )
           UPDATE "agent_session_wakes" AS w
           SET "status" = 'fired',
               "fired_at" = $1,
               "updated_at" = $1
           FROM due
           WHERE w."id" = due."id"
           RETURNING w.*`,
          [now, MAX_WAKE_RELAYS, limit],
        );

        const claimed = unwrapPgReturningRows<RawWakeSqlRow>(rawClaimed);
        return claimed.map((row) => this.rawRowToView(row));
      });
    }

    // 内存替身 / 单测仓储回退路径：逐条条件更新并严格遵守同一上限与排序语义
    const candidates = await this.wakes.find({
      where: { status: "scheduled" },
      order: { wakeAt: "ASC", createdAt: "ASC" },
    });
    const nowMs = now.getTime();
    const due = candidates
      .filter((row) => timestampMs(row.wakeAt) <= nowMs)
      .sort((a, b) => {
        const diff = timestampMs(a.wakeAt) - timestampMs(b.wakeAt);
        if (diff !== 0) return diff;
        return timestampMs(a.createdAt) - timestampMs(b.createdAt);
      });

    const claimed: AgentSessionWakeViewDto[] = [];
    for (const row of due) {
      if (row.relayCount > MAX_WAKE_RELAYS) {
        await this.wakes.update(
          { id: row.id, status: "scheduled" },
          {
            status: "blocked_cap",
            errorMessage: `Consecutive self-wake relay cap (${MAX_WAKE_RELAYS}) exceeded`,
            updatedAt: now,
          },
        );
        continue;
      }
      if (claimed.length >= limit) break;
      const updateResult = await this.wakes.update(
        { id: row.id, status: "scheduled" },
        {
          status: "fired",
          firedAt: now,
          updatedAt: now,
        },
      );
      if (
        typeof updateResult.affected === "number" &&
        updateResult.affected === 0
      ) {
        continue;
      }
      claimed.push(
        this.toView({
          ...row,
          status: "fired",
          firedAt: now,
          updatedAt: now,
        }),
      );
    }

    return claimed;
  }

  /**
   * 多实例 Cron Leader 安全入口：非 Leader 立即跳过且不查库，异常由 `guardedCron` 兜底不炸进程。
   */
  async collectDueWakesAsLeader(
    now: Date = new Date(),
    options?: { limit?: number },
  ): Promise<AgentSessionWakeViewDto[]> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      return [];
    }
    const result = await guardedCron(
      "agent-followups.collectDueWakes",
      this.logger,
      () => this.collectDueWakes(now, options),
    );
    return result ?? [];
  }

  /** 下游派发器唤醒会话失败时标记为 `failed` 并留存截断后的错误摘要。 */
  async markWakeFailed(
    wakeId: string,
    errorMessage: string,
    now: Date = new Date(),
  ): Promise<void> {
    const cleanId = normalizeOptionalUuid(wakeId, "wakeId");
    if (!cleanId) return;
    const sanitized = String(errorMessage ?? "Wake dispatch failed")
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
      .trim()
      .slice(0, MAX_ERROR_MESSAGE_LENGTH);
    await this.wakes.update(
      { id: cleanId },
      {
        status: "failed",
        errorMessage: sanitized || "Wake dispatch failed",
        updatedAt: now,
      },
    );
  }

  // ── 内部方法 ───────────────────────────────────────────────────────────────

  private async assertSessionWritable(
    user: AuthUser,
    sessionId: string,
  ): Promise<void> {
    if (!this.sessions) return;
    const session = await this.sessions.findOne({ where: { id: sessionId } });
    if (!session || !canOperateAgentSession(user, session)) {
      throw followupError("AGENT_WAKE_SESSION_NOT_FOUND");
    }
  }

  /**
   * 命中 24 次接力上限时，为每个连击周期最多记录一条 `blocked_cap` 观测行，
   * 避免恶意或循环重试写爆表同时保留可观测证据。
   */
  private async recordBlockedCapMarkerIfNeeded(input: {
    sessionId: string;
    ownerUserId: number;
    employeeId: string | null;
    wakeAt: Date;
    note: string;
    currentRelayCount: number;
    now: Date;
  }): Promise<void> {
    try {
      const existingBlocked = await this.wakes.find({
        where: {
          sessionId: input.sessionId,
          status: "blocked_cap",
        },
      });
      const alreadyMarkedForStreak = existingBlocked.some(
        (row) => Number(row.relayCount ?? 0) >= MAX_WAKE_RELAYS,
      );
      if (alreadyMarkedForStreak) return;

      const marker = this.wakes.create({
        sessionId: input.sessionId,
        ownerUserId: input.ownerUserId,
        employeeId: input.employeeId,
        wakeAt: input.wakeAt,
        note: input.note,
        relayCount: Math.max(MAX_WAKE_RELAYS, input.currentRelayCount),
        status: "blocked_cap",
        firedAt: null,
        errorMessage: `Consecutive self-wake relay cap (${MAX_WAKE_RELAYS}) reached; human message required to reset`,
        createdAt: input.now,
        updatedAt: input.now,
      });
      await this.wakes.insert(marker);
    } catch (err) {
      this.logger.warn(
        `failed to persist blocked_cap wake marker for session ${input.sessionId}: ${String(err)}`,
      );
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
        resource: SESSION_WAKE_WRITE_GUARD_RESOURCE,
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }

  private toView(row: AgentSessionWake): AgentSessionWakeViewDto {
    return {
      id: row.id,
      sessionId: row.sessionId,
      ownerUserId: row.ownerUserId,
      employeeId: row.employeeId ?? null,
      wakeAt: toIsoOrNull(row.wakeAt) ?? new Date(0).toISOString(),
      note: row.note,
      relayCount: Number(row.relayCount ?? 0),
      status: row.status,
      firedAt: toIsoOrNull(row.firedAt),
      errorMessage: row.errorMessage ?? null,
      createdAt: toIsoOrNull(row.createdAt) ?? new Date(0).toISOString(),
      updatedAt: toIsoOrNull(row.updatedAt) ?? new Date(0).toISOString(),
    };
  }

  private rawRowToView(row: RawWakeSqlRow): AgentSessionWakeViewDto {
    return {
      id: row.id,
      sessionId: row.session_id,
      ownerUserId: Number(row.owner_user_id),
      employeeId: row.employee_id ?? null,
      wakeAt: toIsoOrNull(row.wake_at) ?? new Date(0).toISOString(),
      note: row.note,
      relayCount: Number(row.relay_count ?? 0),
      status: row.status,
      firedAt: toIsoOrNull(row.fired_at),
      errorMessage: row.error_message ?? null,
      createdAt: toIsoOrNull(row.created_at) ?? new Date(0).toISOString(),
      updatedAt: toIsoOrNull(row.updated_at) ?? new Date(0).toISOString(),
    };
  }
}
