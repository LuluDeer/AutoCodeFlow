import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import {
  AgentToolCall,
  type AgentToolCallStatus,
} from "../entities/agent-tool-call.entity";
import {
  assertAgentSessionAccess,
  assertAgentSessionOperate,
} from "../runtime/agent-session-ownership";
import { sessionGoalError } from "../session-goal/session-goal.errors";
import {
  isSessionGoalPhase,
  type SessionGoalPhase,
} from "../session-goal/session-goal.util";
import type {
  EvaluateGoalTurnDto,
  EvaluateGoalTurnResponseDto,
  GoalControllerStatusResponseDto,
  GoalTurnVerdictRecordDto,
  NudgeGoalControllerDto,
  StartGoalControllerDto,
  StopGoalControllerDto,
} from "./dto/goal-controller.dto";
import {
  computeWallClockBudget,
  evaluateGoalTurnVerdict,
  GOAL_CONTROLLER_MAX_ROUNDS,
  GOAL_CONTROLLER_MAX_STOP_REASON_LENGTH,
  GOAL_CONTROLLER_MAX_SUMMARY_LENGTH,
  GOAL_CONTROLLER_MAX_WALL_CLOCK_MINUTES,
  GOAL_CONTROLLER_MIN_ROUNDS,
  GOAL_CONTROLLER_MIN_WALL_CLOCK_MINUTES,
  GOAL_CONTROLLER_VERDICTS,
  GOAL_VERDICT_REASONS,
  scrubGoalNudge,
  scrubGoalObjective,
  scrubGoalText,
  type GoalTurnVerdictKind,
  type GoalVerdictReason,
} from "./goal-verdict-evaluator.util";

/**
 * 物理列清单（严格对齐迁移 355 既有驼峰列 + 迁移 446 新增 snake_case 列）：
 *  - 迁移 355：`"id"`, `"sessionId"`, `"objective"`, `"phase"`, `"blockedReason"`,
 *    `"maxGoalRounds"`, `"roundsStarted"`, `"revision"`, `"createdAt"`, `"updatedAt"`
 *  - 迁移 446：`"auto_continue"`, `"wall_clock_deadline_at"`, `"pending_nudge"`,
 *    `"linked_employee_goal_id"`, `"last_verdict_json"`
 */
const GOAL_SELECT_COLUMNS = [
  '"id"',
  '"sessionId"',
  '"objective"',
  '"phase"',
  '"blockedReason"',
  '"maxGoalRounds"',
  '"roundsStarted"',
  '"revision"',
  '"createdAt"',
  '"updatedAt"',
  '"auto_continue"',
  '"wall_clock_deadline_at"',
  '"pending_nudge"',
  '"linked_employee_goal_id"',
  '"last_verdict_json"',
].join(", ");

const FAILED_TOOL_STATUSES: ReadonlySet<AgentToolCallStatus> = new Set([
  "error",
  "timeout",
  "denied",
  "circuit_open",
]);

const VERDICT_SET: ReadonlySet<string> = new Set(GOAL_CONTROLLER_VERDICTS);
const REASON_SET: ReadonlySet<string> = new Set(GOAL_VERDICT_REASONS);

interface RawSessionGoalControllerRow {
  id: string;
  sessionId: string;
  objective: string;
  phase: string;
  blockedReason: string | null;
  maxGoalRounds: number | string;
  roundsStarted: number | string;
  revision: number | string;
  createdAt: Date | string;
  updatedAt: Date | string;
  auto_continue: boolean | null;
  wall_clock_deadline_at: Date | string | null;
  pending_nudge: string | null;
  linked_employee_goal_id: string | null;
  last_verdict_json: unknown;
}

interface ResolvedTurnFacts {
  assistantReply: string;
  toolCallCount: number;
  failedToolCount: number;
}

function toInt(value: unknown, fallback = 0): number {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? Math.trunc(num) : fallback;
}

function toEpochMsOrNull(
  value: Date | string | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const ms =
    value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

function toIsoStringOrNull(
  value: Date | string | null | undefined,
): string | null {
  const ms = toEpochMsOrNull(value);
  return ms !== null ? new Date(ms).toISOString() : null;
}

function getPgErrorCode(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const driverErr = (err as { driverError?: { code?: unknown } }).driverError;
  if (driverErr && typeof driverErr.code === "string") return driverErr.code;
  return null;
}

function parseLastVerdictJson(raw: unknown): GoalTurnVerdictRecordDto | null {
  if (raw === null || raw === undefined) return null;
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  if (
    typeof rec.verdict !== "string" ||
    !VERDICT_SET.has(rec.verdict) ||
    typeof rec.reason !== "string" ||
    !REASON_SET.has(rec.reason)
  ) {
    return null;
  }
  return {
    verdict: rec.verdict as GoalTurnVerdictKind,
    reason: rec.reason as GoalVerdictReason,
    summary: typeof rec.summary === "string" ? rec.summary : "",
    evaluatedAt:
      typeof rec.evaluatedAt === "string"
        ? rec.evaluatedAt
        : new Date(0).toISOString(),
    roundsStarted: toInt(rec.roundsStarted, 0),
    maxGoalRounds: Math.max(1, toInt(rec.maxGoalRounds, 1)),
    remainingRounds: Math.max(0, toInt(rec.remainingRounds, 0)),
    remainingMinutes:
      rec.remainingMinutes === null || rec.remainingMinutes === undefined
        ? null
        : Math.max(0, toInt(rec.remainingMinutes, 0)),
    toolCallCount: Math.max(0, toInt(rec.toolCallCount, 0)),
    failedToolCount: Math.max(0, toInt(rec.failedToolCount, 0)),
    nudgeConsumed: Boolean(rec.nudgeConsumed),
    shouldEnqueueNextTurn: Boolean(rec.shouldEnqueueNextTurn),
    evidenceSignals: Array.isArray(rec.evidenceSignals)
      ? rec.evidenceSignals.filter((s): s is string => typeof s === "string")
      : [],
  };
}

/**
 * 自主目标执行控制器服务：
 *  - 读/写 `agent_session_goals` 上的自主续航配置、墙钟截止、运行中人工微调指令与最近判定快照；
 *  - 所有写操作遵循 ADR-026 条件写（`WHERE "id" = $1 AND "revision" = $2 AND "phase" = $3`），
 *    绝不做无条件整行覆盖；
 *  - 读面强制 `assertAgentSessionAccess(..., { mode: "read" })`，写面强制
 *    `assertAgentSessionOperate(...)`，他人与不存在同形返回 404（`AGENT_SESSION_NOT_FOUND`）；
 *  - `nudge` 仅写入 `agent_session_goals.pending_nudge`（脱敏且 <= 1500 字），绝不污染 `agent_steps`。
 */
@Injectable()
export class GoalControllerService {
  private readonly logger = new Logger(GoalControllerService.name);

  constructor(
    @InjectRepository(AgentSession)
    private readonly sessionsRepo: Repository<AgentSession>,
    @InjectRepository(AgentStep)
    private readonly stepsRepo: Repository<AgentStep>,
    @InjectRepository(AgentToolCall)
    private readonly toolCallsRepo: Repository<AgentToolCall>,
    @Optional()
    private readonly audit?: AuditService,
  ) {}

  /**
   * 读取会话自主目标执行状态（fail-open：无目标行或迁移列暂缺时返回干净的未启用状态）。
   */
  async getStatus(
    sessionId: string,
    viewer: AuthUser | null = null,
    now: Date = new Date(),
  ): Promise<GoalControllerStatusResponseDto> {
    const session = await this.requireSession(sessionId);
    assertAgentSessionAccess(viewer, session, { mode: "read" });

    try {
      const row = await this.findGoalRow(session.id);
      if (!row) {
        return this.buildEmptyStatus(session.id, false);
      }
      return this.toStatusDto(session.id, row, now.getTime());
    } catch (err: unknown) {
      const pgCode = getPgErrorCode(err);
      if (pgCode === "42P01" || pgCode === "42703") {
        this.logger.warn(
          `读取自主目标控制器状态降级（pg=${pgCode}, session=${session.id}）：${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return this.buildEmptyStatus(session.id, true);
      }
      throw err;
    }
  }

  /**
   * 显式确认并启动/重装自主目标执行（upsert `agent_session_goals`，写入审计 `agent_goal_controller.start`）。
   */
  async start(
    sessionId: string,
    dto: StartGoalControllerDto,
    viewer: AuthUser | null = null,
    now: Date = new Date(),
  ): Promise<GoalControllerStatusResponseDto> {
    const session = await this.requireSession(sessionId);
    assertAgentSessionOperate(viewer, session);

    if (!dto || dto.confirmed !== true) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "启动自主目标执行必须显式传入 confirmed: true",
      });
    }

    const objective = scrubGoalObjective(dto.objective);
    if (!objective) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "objective 不能为空",
      });
    }

    const maxGoalRounds = this.requireIntRange(
      dto.maxGoalRounds,
      GOAL_CONTROLLER_MIN_ROUNDS,
      GOAL_CONTROLLER_MAX_ROUNDS,
      "maxGoalRounds",
    );
    const maxWallClockMinutes = this.requireIntRange(
      dto.maxWallClockMinutes,
      GOAL_CONTROLLER_MIN_WALL_CLOCK_MINUTES,
      GOAL_CONTROLLER_MAX_WALL_CLOCK_MINUTES,
      "maxWallClockMinutes",
    );
    const linkedEmployeeGoalId = this.normalizeOptionalUuid(
      dto.linkedEmployeeGoalId,
      "linkedEmployeeGoalId",
    );

    const deadlineAt = new Date(now.getTime() + maxWallClockMinutes * 60_000);
    const existing = await this.findGoalRow(session.id);

    let saved: RawSessionGoalControllerRow;
    let createdNew = false;

    if (!existing) {
      try {
        saved = await this.insertGoalRow({
          sessionId: session.id,
          objective,
          maxGoalRounds,
          deadlineAt,
          linkedEmployeeGoalId,
        });
        createdNew = true;
      } catch (err: unknown) {
        if (getPgErrorCode(err) !== "23505") {
          throw err;
        }
        const concurrent = await this.findGoalRow(session.id);
        if (!concurrent) {
          throw err;
        }
        saved = await this.armExistingGoalRow(concurrent, {
          objective,
          maxGoalRounds,
          deadlineAt,
          linkedEmployeeGoalId,
          resetRounds: Boolean(dto.resetRounds),
        });
      }
    } else {
      saved = await this.armExistingGoalRow(existing, {
        objective,
        maxGoalRounds,
        deadlineAt,
        linkedEmployeeGoalId,
        resetRounds: Boolean(dto.resetRounds),
      });
    }

    await this.recordStartAudit(session.id, viewer, {
      goalId: saved.id,
      createdNew,
      maxGoalRounds,
      maxWallClockMinutes,
      wallClockDeadlineAt: deadlineAt.toISOString(),
      linkedEmployeeGoalId,
      revision: toInt(saved.revision, 1),
    });

    return this.toStatusDto(session.id, saved, now.getTime());
  }

  /**
   * 写入运行中人工微调指令 `pending_nudge`（脱敏且 <= 1500 字，不污染原始对话历史），
   * 写入审计 `agent_goal_controller.nudge`。
   */
  async nudge(
    sessionId: string,
    dto: NudgeGoalControllerDto,
    viewer: AuthUser | null = null,
    now: Date = new Date(),
  ): Promise<GoalControllerStatusResponseDto> {
    const session = await this.requireSession(sessionId);
    assertAgentSessionOperate(viewer, session);

    const scrubbedNudge = scrubGoalNudge(dto?.nudge);
    if (!scrubbedNudge) {
      throw new AppError("STATUS_BAD_REQUEST", { detail: "nudge 不能为空" });
    }

    const existing = await this.requireGoalRow(session.id);
    const expectedRevision = toInt(existing.revision, 1);
    const rows = (await this.sessionsRepo.query(
      `UPDATE "agent_session_goals"
       SET "pending_nudge" = $4,
           "revision" = "revision" + 1,
           "updatedAt" = NOW()
       WHERE "id" = $1
         AND "revision" = $2
         AND "phase" = $3
       RETURNING ${GOAL_SELECT_COLUMNS}`,
      [existing.id, expectedRevision, existing.phase, scrubbedNudge],
    )) as RawSessionGoalControllerRow[];

    const updated = rows[0];
    if (!updated) {
      throw sessionGoalError("SESSION_GOAL_REVISION_CONFLICT", {
        expectedRevision,
        currentRevision: expectedRevision,
      });
    }

    await this.recordNudgeAudit(session.id, viewer, {
      goalId: updated.id,
      revision: toInt(updated.revision, expectedRevision + 1),
      nudgeLength: scrubbedNudge.length,
      replacedPrevious: existing.pending_nudge !== null,
    });

    return this.toStatusDto(session.id, updated, now.getTime());
  }

  /**
   * 安全停用自主多轮推进（将 `auto_continue` 置为 false，幂等 fail-open），
   * 写入审计 `agent_goal_controller.stop`。
   */
  async stop(
    sessionId: string,
    dto: StopGoalControllerDto = {},
    viewer: AuthUser | null = null,
    now: Date = new Date(),
  ): Promise<GoalControllerStatusResponseDto> {
    const session = await this.requireSession(sessionId);
    assertAgentSessionOperate(viewer, session);

    const scrubbedReason =
      scrubGoalText(dto?.reason, GOAL_CONTROLLER_MAX_STOP_REASON_LENGTH) ||
      null;
    const clearPendingNudge = dto?.clearPendingNudge === true;

    const existing = await this.findGoalRow(session.id);
    if (!existing) {
      await this.recordStopAudit(session.id, viewer, {
        existed: false,
        goalId: null,
        revision: null,
        previousAutoContinue: false,
        clearPendingNudge,
        reason: scrubbedReason,
      });
      return this.buildEmptyStatus(session.id, false);
    }

    const expectedRevision = toInt(existing.revision, 1);
    const rows = (await this.sessionsRepo.query(
      `UPDATE "agent_session_goals"
       SET "auto_continue" = false,
           "pending_nudge" = CASE WHEN $4::boolean THEN NULL ELSE "pending_nudge" END,
           "revision" = "revision" + 1,
           "updatedAt" = NOW()
       WHERE "id" = $1
         AND "revision" = $2
         AND "phase" = $3
       RETURNING ${GOAL_SELECT_COLUMNS}`,
      [existing.id, expectedRevision, existing.phase, clearPendingNudge],
    )) as RawSessionGoalControllerRow[];

    const updated = rows[0];
    if (!updated) {
      throw sessionGoalError("SESSION_GOAL_REVISION_CONFLICT", {
        expectedRevision,
        currentRevision: expectedRevision,
      });
    }

    await this.recordStopAudit(session.id, viewer, {
      existed: true,
      goalId: updated.id,
      revision: toInt(updated.revision, expectedRevision + 1),
      previousAutoContinue: Boolean(existing.auto_continue),
      clearPendingNudge,
      reason: scrubbedReason,
    });

    return this.toStatusDto(session.id, updated, now.getTime());
  }

  /**
   * 评估最新一轮助手回复：
   *  - 调用纯函数 `evaluateGoalTurnVerdict`；
   *  - 持久化 `last_verdict_json`，若 `pending_nudge` 被消费则原子清空；
   *  - 触达终态（`achieved` / `blocked`）时同步停用 `auto_continue` 并推进阶段；
   *  - 返回 `{ verdict, shouldEnqueueNextTurn, nextContinuationPrompt?, remainingRounds, remainingMinutes, ... }`。
   */
  async evaluateTurn(
    sessionId: string,
    dto: EvaluateGoalTurnDto = {},
    viewer: AuthUser | null = null,
    now: Date = new Date(),
  ): Promise<EvaluateGoalTurnResponseDto> {
    const session = await this.requireSession(sessionId);
    assertAgentSessionOperate(viewer, session);

    if (dto?.toolCallCount !== undefined) {
      this.requireNonNegativeInt(dto.toolCallCount, "toolCallCount");
    }
    if (dto?.failedToolCount !== undefined) {
      this.requireNonNegativeInt(dto.failedToolCount, "failedToolCount");
    }
    if (dto?.roundsStarted !== undefined) {
      this.requireNonNegativeInt(dto.roundsStarted, "roundsStarted");
    }

    const existing = await this.requireGoalRow(session.id);
    const turnFacts = await this.resolveTurnFacts(session.id, dto ?? {});

    const nowMs = now.getTime();
    const maxGoalRounds = Math.max(1, toInt(existing.maxGoalRounds, 1));
    const effectiveRoundsStarted =
      dto?.roundsStarted !== undefined
        ? dto.roundsStarted
        : Math.max(0, toInt(existing.roundsStarted, 0));
    const wallClockDeadlineMs = toEpochMsOrNull(
      existing.wall_clock_deadline_at,
    );
    const autoContinue = Boolean(existing.auto_continue);
    const currentPhase: SessionGoalPhase = isSessionGoalPhase(existing.phase)
      ? existing.phase
      : "active";

    let verdict: GoalTurnVerdictKind;
    let reason: GoalVerdictReason;
    let summary: string;
    let shouldEnqueueNextTurn: boolean;
    let nextContinuationPrompt: string | undefined;
    let nudgeConsumed: boolean;
    let remainingRounds: number;
    let remainingMinutes: number | null;
    let evidenceSignals: string[];

    if (currentPhase !== "active") {
      const budget = computeWallClockBudget(wallClockDeadlineMs, nowMs);
      verdict = currentPhase === "complete" ? "achieved" : "blocked";
      reason = "goal_not_active";
      summary = `Goal is currently in '${currentPhase}' phase; autonomous continuation is not active.`;
      shouldEnqueueNextTurn = false;
      nextContinuationPrompt = undefined;
      nudgeConsumed = false;
      remainingRounds = Math.max(0, maxGoalRounds - effectiveRoundsStarted);
      remainingMinutes = budget.remainingMinutes;
      evidenceSignals = [`guard:goal_not_active:${currentPhase}`];
    } else {
      const evaluated = evaluateGoalTurnVerdict({
        objective: existing.objective,
        assistantReply: turnFacts.assistantReply,
        toolCallCount: turnFacts.toolCallCount,
        failedToolCount: turnFacts.failedToolCount,
        roundsStarted: effectiveRoundsStarted,
        maxGoalRounds,
        nowMs,
        wallClockDeadlineMs,
        pendingNudge: autoContinue ? existing.pending_nudge : null,
      });

      verdict = evaluated.verdict;
      reason = evaluated.reason;
      summary = evaluated.summary;
      shouldEnqueueNextTurn = evaluated.shouldEnqueueNextTurn;
      nextContinuationPrompt = evaluated.nextContinuationPrompt;
      nudgeConsumed = evaluated.nudgeConsumed;
      remainingRounds = evaluated.remainingRounds;
      remainingMinutes = evaluated.remainingMinutes;
      evidenceSignals = [...evaluated.evidenceSignals];

      if (!autoContinue) {
        shouldEnqueueNextTurn = false;
        nextContinuationPrompt = undefined;
        nudgeConsumed = false;
        if (verdict === "continue") {
          reason = "auto_continue_disabled";
          evidenceSignals.push("guard:auto_continue_disabled");
        }
      }
    }

    const lastVerdict: GoalTurnVerdictRecordDto = {
      verdict,
      reason,
      summary: scrubGoalText(summary, GOAL_CONTROLLER_MAX_SUMMARY_LENGTH),
      evaluatedAt: now.toISOString(),
      roundsStarted: effectiveRoundsStarted,
      maxGoalRounds,
      remainingRounds,
      remainingMinutes,
      toolCallCount: turnFacts.toolCallCount,
      failedToolCount: turnFacts.failedToolCount,
      nudgeConsumed,
      shouldEnqueueNextTurn,
      evidenceSignals,
    };

    const nextPhase: SessionGoalPhase =
      currentPhase === "active" && verdict === "achieved"
        ? "complete"
        : currentPhase === "active" && verdict === "blocked"
          ? "blocked"
          : currentPhase;

    const nextBlockedReason =
      nextPhase === "blocked"
        ? lastVerdict.summary || existing.blockedReason
        : nextPhase === "complete"
          ? null
          : existing.blockedReason;

    const nextAutoContinue =
      verdict === "achieved" || verdict === "blocked" ? false : autoContinue;

    const nextPendingNudge = nudgeConsumed ? null : existing.pending_nudge;

    const expectedRevision = toInt(existing.revision, 1);
    const rows = (await this.sessionsRepo.query(
      `UPDATE "agent_session_goals"
       SET "phase" = $4,
           "blockedReason" = $5,
           "auto_continue" = $6,
           "pending_nudge" = $7,
           "last_verdict_json" = $8::jsonb,
           "revision" = "revision" + 1,
           "updatedAt" = NOW()
       WHERE "id" = $1
         AND "revision" = $2
         AND "phase" = $3
       RETURNING ${GOAL_SELECT_COLUMNS}`,
      [
        existing.id,
        expectedRevision,
        existing.phase,
        nextPhase,
        nextBlockedReason,
        nextAutoContinue,
        nextPendingNudge,
        JSON.stringify(lastVerdict),
      ],
    )) as RawSessionGoalControllerRow[];

    const updated = rows[0];
    if (!updated) {
      throw sessionGoalError("SESSION_GOAL_REVISION_CONFLICT", {
        expectedRevision,
        currentRevision: expectedRevision,
      });
    }

    const status = this.toStatusDto(session.id, updated, nowMs);

    return {
      sessionId: session.id,
      verdict,
      reason,
      summary: lastVerdict.summary,
      shouldEnqueueNextTurn,
      ...(nextContinuationPrompt !== undefined
        ? { nextContinuationPrompt }
        : {}),
      nudgeConsumed,
      remainingRounds,
      remainingMinutes,
      evidenceSignals,
      lastVerdict,
      status,
    };
  }

  // ── 内部校验与持久层辅助 ───────────────────────────────────────────────────

  private async requireSession(
    sessionId: string,
  ): Promise<
    Pick<AgentSession, "id" | "createdBy" | "assignedToUserId" | "status">
  > {
    if (!isUuidShape(sessionId)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "sessionId 必须是合法的 UUID",
      });
    }
    const session = await this.sessionsRepo.findOne({
      where: { id: sessionId },
      select: {
        id: true,
        createdBy: true,
        assignedToUserId: true,
        status: true,
      },
    });
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    return session;
  }

  private async findGoalRow(
    sessionId: string,
  ): Promise<RawSessionGoalControllerRow | null> {
    const rows = (await this.sessionsRepo.query(
      `SELECT ${GOAL_SELECT_COLUMNS}
       FROM "agent_session_goals"
       WHERE "sessionId" = $1
       LIMIT 1`,
      [sessionId],
    )) as RawSessionGoalControllerRow[];
    return rows[0] ?? null;
  }

  private async requireGoalRow(
    sessionId: string,
  ): Promise<RawSessionGoalControllerRow> {
    const row = await this.findGoalRow(sessionId);
    if (!row) {
      throw sessionGoalError("SESSION_GOAL_NOT_FOUND", { sessionId });
    }
    return row;
  }

  private async insertGoalRow(params: {
    sessionId: string;
    objective: string;
    maxGoalRounds: number;
    deadlineAt: Date;
    linkedEmployeeGoalId: string | null;
  }): Promise<RawSessionGoalControllerRow> {
    const rows = (await this.sessionsRepo.query(
      `INSERT INTO "agent_session_goals" (
         "id",
         "sessionId",
         "objective",
         "phase",
         "blockedReason",
         "maxGoalRounds",
         "roundsStarted",
         "revision",
         "createdAt",
         "updatedAt",
         "auto_continue",
         "wall_clock_deadline_at",
         "pending_nudge",
         "linked_employee_goal_id",
         "last_verdict_json"
       )
       VALUES (
         $1, $2, $3, 'active', NULL, $4, 0, 1, NOW(), NOW(),
         true, $5, NULL, $6, NULL
       )
       RETURNING ${GOAL_SELECT_COLUMNS}`,
      [
        randomUUID(),
        params.sessionId,
        params.objective,
        params.maxGoalRounds,
        params.deadlineAt.toISOString(),
        params.linkedEmployeeGoalId,
      ],
    )) as RawSessionGoalControllerRow[];
    return rows[0];
  }

  private async armExistingGoalRow(
    existing: RawSessionGoalControllerRow,
    params: {
      objective: string;
      maxGoalRounds: number;
      deadlineAt: Date;
      linkedEmployeeGoalId: string | null;
      resetRounds: boolean;
    },
  ): Promise<RawSessionGoalControllerRow> {
    const expectedRevision = toInt(existing.revision, 1);
    const nextRoundsStarted =
      params.resetRounds || existing.phase === "complete"
        ? 0
        : Math.max(0, toInt(existing.roundsStarted, 0));

    const rows = (await this.sessionsRepo.query(
      `UPDATE "agent_session_goals"
       SET "objective" = $4,
           "phase" = 'active',
           "blockedReason" = NULL,
           "maxGoalRounds" = $5,
           "roundsStarted" = $6,
           "auto_continue" = true,
           "wall_clock_deadline_at" = $7,
           "pending_nudge" = NULL,
           "linked_employee_goal_id" = $8,
           "last_verdict_json" = NULL,
           "revision" = "revision" + 1,
           "updatedAt" = NOW()
       WHERE "id" = $1
         AND "revision" = $2
         AND "phase" = $3
       RETURNING ${GOAL_SELECT_COLUMNS}`,
      [
        existing.id,
        expectedRevision,
        existing.phase,
        params.objective,
        params.maxGoalRounds,
        nextRoundsStarted,
        params.deadlineAt.toISOString(),
        params.linkedEmployeeGoalId,
      ],
    )) as RawSessionGoalControllerRow[];

    const updated = rows[0];
    if (!updated) {
      throw sessionGoalError("SESSION_GOAL_REVISION_CONFLICT", {
        expectedRevision,
        currentRevision: expectedRevision,
      });
    }
    return updated;
  }

  private async resolveTurnFacts(
    sessionId: string,
    dto: EvaluateGoalTurnDto,
  ): Promise<ResolvedTurnFacts> {
    const needReply = dto.assistantReply === undefined;
    const needToolCounts =
      dto.toolCallCount === undefined || dto.failedToolCount === undefined;

    let assistantReply = dto.assistantReply ?? "";
    let toolCallCount = dto.toolCallCount ?? 0;
    let failedToolCount = dto.failedToolCount ?? 0;

    if (!needReply && !needToolCounts) {
      return { assistantReply, toolCallCount, failedToolCount };
    }

    const recentSteps = await this.stepsRepo.find({
      where: { sessionId },
      order: { seq: "DESC" },
      take: 50,
    });

    const latestAssistant = recentSteps.find((s) => s.role === "assistant");
    if (needReply) {
      assistantReply = latestAssistant?.content ?? "";
    }

    if (needToolCounts || needReply) {
      const latestUserBeforeAssistant = recentSteps.find(
        (s) =>
          s.role === "user" &&
          (latestAssistant === undefined || s.seq < latestAssistant.seq),
      );
      const turnStepIds = new Set(
        recentSteps
          .filter(
            (s) =>
              latestUserBeforeAssistant === undefined ||
              s.seq > latestUserBeforeAssistant.seq,
          )
          .map((s) => s.id),
      );

      const allCalls = await this.toolCallsRepo.find({
        where: { sessionId },
        order: { createdAt: "DESC" },
        take: 100,
      });

      const scopedCalls =
        latestUserBeforeAssistant && turnStepIds.size > 0
          ? allCalls.filter(
              (c) =>
                (c.stepId !== null && turnStepIds.has(c.stepId)) ||
                (c.createdAt &&
                  latestUserBeforeAssistant.createdAt &&
                  new Date(c.createdAt).getTime() >=
                    new Date(latestUserBeforeAssistant.createdAt).getTime()),
            )
          : allCalls;

      if (dto.toolCallCount === undefined) {
        toolCallCount = scopedCalls.length;
      }
      if (dto.failedToolCount === undefined) {
        failedToolCount = scopedCalls.filter((c) =>
          FAILED_TOOL_STATUSES.has(c.status),
        ).length;
      }
      if (
        needReply &&
        scopedCalls.some((c) => c.status === "awaiting_approval") &&
        !/awaiting[\s_-]approval/i.test(assistantReply)
      ) {
        assistantReply = assistantReply
          ? `${assistantReply}\n[awaiting_approval]`
          : "[awaiting_approval]";
      }
    }

    return { assistantReply, toolCallCount, failedToolCount };
  }

  private buildEmptyStatus(
    sessionId: string,
    degraded: boolean,
  ): GoalControllerStatusResponseDto {
    return {
      sessionId,
      exists: false,
      goalId: null,
      objective: null,
      phase: null,
      blockedReason: null,
      autoContinue: false,
      isAutonomousRunning: false,
      roundsStarted: 0,
      maxGoalRounds: 0,
      remainingRounds: 0,
      wallClockDeadlineAt: null,
      remainingMinutes: null,
      remainingMs: null,
      wallClockExceeded: false,
      pendingNudge: null,
      linkedEmployeeGoalId: null,
      lastVerdict: null,
      revision: null,
      updatedAt: null,
      degraded,
    };
  }

  private toStatusDto(
    sessionId: string,
    row: RawSessionGoalControllerRow,
    nowMs: number,
  ): GoalControllerStatusResponseDto {
    const phase: SessionGoalPhase = isSessionGoalPhase(row.phase)
      ? row.phase
      : "active";
    const roundsStarted = Math.max(0, toInt(row.roundsStarted, 0));
    const maxGoalRounds = Math.max(1, toInt(row.maxGoalRounds, 1));
    const remainingRounds = Math.max(0, maxGoalRounds - roundsStarted);
    const deadlineMs = toEpochMsOrNull(row.wall_clock_deadline_at);
    const budget = computeWallClockBudget(deadlineMs, nowMs);
    const autoContinue = Boolean(row.auto_continue);
    const isAutonomousRunning =
      autoContinue &&
      phase === "active" &&
      remainingRounds > 0 &&
      !budget.exceeded;

    return {
      sessionId,
      exists: true,
      goalId: row.id,
      objective: row.objective,
      phase,
      blockedReason: row.blockedReason ?? null,
      autoContinue,
      isAutonomousRunning,
      roundsStarted,
      maxGoalRounds,
      remainingRounds,
      wallClockDeadlineAt: toIsoStringOrNull(row.wall_clock_deadline_at),
      remainingMinutes: budget.remainingMinutes,
      remainingMs: budget.remainingMs,
      wallClockExceeded: budget.exceeded,
      pendingNudge: scrubGoalNudge(row.pending_nudge),
      linkedEmployeeGoalId: row.linked_employee_goal_id ?? null,
      lastVerdict: parseLastVerdictJson(row.last_verdict_json),
      revision: toInt(row.revision, 1),
      updatedAt: toIsoStringOrNull(row.updatedAt),
      degraded: false,
    };
  }

  private requireIntRange(
    value: unknown,
    min: number,
    max: number,
    field: string,
  ): number {
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < min ||
      value > max
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} 必须是 ${min}..${max} 范围内的整数`,
      });
    }
    return value;
  }

  private requireNonNegativeInt(value: unknown, field: string): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} 必须是非负整数`,
      });
    }
    return value;
  }

  private normalizeOptionalUuid(raw: unknown, field: string): string | null {
    if (raw === undefined || raw === null || raw === "") return null;
    if (typeof raw !== "string" || !isUuidShape(raw.trim())) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} 必须是合法的 UUID`,
      });
    }
    return raw.trim();
  }

  // ── 审计记录（字面量 action 供 check-audit-actions-doc 静态扫描） ──────────

  private async recordStartAudit(
    sessionId: string,
    viewer: AuthUser | null,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: viewer?.id,
        username: viewer?.username,
        action: "agent_goal_controller.start",
        resource: "agent_session",
        resourceId: sessionId,
        result: "success",
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `记录自主目标启动审计日志失败（session=${sessionId}）：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async recordNudgeAudit(
    sessionId: string,
    viewer: AuthUser | null,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: viewer?.id,
        username: viewer?.username,
        action: "agent_goal_controller.nudge",
        resource: "agent_session",
        resourceId: sessionId,
        result: "success",
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `记录自主目标微调审计日志失败（session=${sessionId}）：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async recordStopAudit(
    sessionId: string,
    viewer: AuthUser | null,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: viewer?.id,
        username: viewer?.username,
        action: "agent_goal_controller.stop",
        resource: "agent_session",
        resourceId: sessionId,
        result: "success",
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `记录自主目标停用审计日志失败（session=${sessionId}）：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
