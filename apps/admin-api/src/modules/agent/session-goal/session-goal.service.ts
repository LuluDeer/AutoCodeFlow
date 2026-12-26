import { randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentSessionService } from "../runtime/agent-session.service";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import {
  AgentSessionGoal,
  type AgentSessionGoalPhase,
} from "./entities/agent-session-goal.entity";
import { sessionGoalError } from "./session-goal.errors";
import {
  applyGoalUpdate,
  canAdmitRound,
  normalizeMaxGoalRoundsInput,
  normalizeObjectiveInput,
  type SessionGoalAction,
  type SessionGoalUpdatePatch,
} from "./session-goal.util";

/** 会话级目标读视图（GET /agent/session-goal/:sessionId 的响应）。 */
export interface SessionGoalView {
  id: string;
  sessionId: string;
  objective: string;
  phase: AgentSessionGoalPhase;
  blockedReason: string | null;
  maxGoalRounds: number;
  roundsStarted: number;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
  /** 派生：当前是否还能准入下一轮（active 且未触上限）。 */
  canAdmitRound: boolean;
  remainingRounds: number;
}

export interface CreateSessionGoalInput {
  objective: string;
  maxGoalRounds?: number;
}

export interface UpdateSessionGoalInput {
  objective?: string;
  maxGoalRounds?: number;
  /** 期望 revision（CAS）；省略时按刚读到的当前 revision 尝试。 */
  expectedRevision?: number;
}

/** pause / resume / complete / clear 的公共输入。 */
export interface SessionGoalActionInput {
  expectedRevision?: number;
}

/** block 的输入：阻塞原因必填。 */
export interface BlockSessionGoalInput extends SessionGoalActionInput {
  blockedReason: string;
}

export type SessionGoalAdmitReason =
  "not_found" | "paused" | "blocked" | "complete" | "limit" | "conflict";

export type SessionGoalAdmitResult =
  | {
      admitted: true;
      round: number;
      revision: number;
      goal: SessionGoalView;
    }
  | {
      admitted: false;
      reason: SessionGoalAdmitReason;
      goal: SessionGoalView | null;
    };

/** 无副作用安全准入检查的归一化原因。 */
export type SessionGoalSafeAdmissionReason =
  | "no_goal"
  | "active"
  | "paused"
  | "blocked"
  | "complete"
  | "limit"
  | "db_error";

/**
 * `checkRoundAdmissionSafe` 的返回契约：
 *  - 无 goal 行或查库失败（fail-open + warn）：`admitted: true`；
 *  - 暂停 / 阻塞 / 达轮次上限 / 已完成：`admitted: false` + 清晰中文 `message` + `suggestedStatus: "waiting_input"`。
 */
export interface SessionGoalSafeAdmissionResult {
  admitted: boolean;
  reason: SessionGoalSafeAdmissionReason;
  message: string | null;
  suggestedStatus: "waiting_input" | null;
  goal: SessionGoalView | null;
  degraded: boolean;
}

/**
 * Wave 21（w21-session-goal）：会话级目标服务。
 *
 * 所有写都是条件写（ADR-026）：`UPDATE ... WHERE id = $1 AND revision = $2`，
 * affected !== 1 即 409 SESSION_GOAL_REVISION_CONFLICT，绝不做无条件读后 save。
 * `admitRound` 另把 phase='active' 与 roundsStarted=读到的值 并入 WHERE，
 * 并发双 admit 只会有一次成功。
 */
@Injectable()
export class AgentSessionGoalService {
  private readonly logger = new Logger(AgentSessionGoalService.name);

  constructor(
    @InjectRepository(AgentSessionGoal)
    private readonly goals: Repository<AgentSessionGoal>,
    private readonly sessions: AgentSessionService,
  ) {}

  /** 读当前会话目标；没有时返回 null（不造空行）。 */
  async get(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<SessionGoalView | null> {
    await this.assertSessionAccess(sessionId, viewer);
    const goal = await this.goals.findOne({ where: { sessionId } });
    return goal ? this.toView(goal) : null;
  }

  /** 首建：同一会话已有目标 → 409 SESSION_GOAL_ALREADY_EXISTS。 */
  async create(
    sessionId: string,
    input: CreateSessionGoalInput,
    viewer?: AuthUser | null,
  ): Promise<SessionGoalView> {
    await this.assertSessionAccess(sessionId, viewer);
    const objective = normalizeObjectiveInput(input?.objective);
    const maxGoalRounds = normalizeMaxGoalRoundsInput(input?.maxGoalRounds);

    const existing = await this.goals.findOne({ where: { sessionId } });
    if (existing) {
      throw sessionGoalError("SESSION_GOAL_ALREADY_EXISTS", { sessionId });
    }

    const row = this.goals.create({
      id: randomUUID(),
      sessionId,
      objective,
      phase: "active",
      blockedReason: null,
      maxGoalRounds,
      roundsStarted: 0,
      revision: 1,
    });
    try {
      // adr-026-exempt: 新建会话目标行的首次 insert，无前置状态可断言
      const saved = await this.goals.save(row);
      return this.toView(saved);
    } catch (error) {
      // 并发双建时唯一索引（uq_agent_session_goals_sessionId）兜底。
      if (this.isUniqueViolation(error)) {
        throw sessionGoalError("SESSION_GOAL_ALREADY_EXISTS", { sessionId });
      }
      throw error;
    }
  }

  /** 局部更新 objective / maxGoalRounds（不改 phase），revision CAS。 */
  async patch(
    sessionId: string,
    input: UpdateSessionGoalInput,
    viewer?: AuthUser | null,
  ): Promise<SessionGoalView> {
    await this.assertSessionAccess(sessionId, viewer);
    const goal = await this.requireGoal(sessionId);
    const patch: SessionGoalUpdatePatch = {};
    if (input?.objective !== undefined) patch.objective = input.objective;
    if (input?.maxGoalRounds !== undefined) {
      patch.maxGoalRounds = input.maxGoalRounds;
    }
    if (Object.keys(patch).length === 0) {
      throw sessionGoalError("SESSION_GOAL_INVALID_ARGUMENT", {
        detail: "至少需要 objective 或 maxGoalRounds 之一",
      });
    }
    const expected = this.resolveExpectedRevision(
      input?.expectedRevision,
      goal,
    );
    const next = applyGoalUpdate(goal, patch, expected);
    return this.commitGoal(next, expected);
  }

  /** 全量替换可编辑字段（objective 必填），revision CAS。 */
  async replace(
    sessionId: string,
    input: CreateSessionGoalInput & { expectedRevision?: number },
    viewer?: AuthUser | null,
  ): Promise<SessionGoalView> {
    await this.assertSessionAccess(sessionId, viewer);
    const goal = await this.requireGoal(sessionId);
    const patch: SessionGoalUpdatePatch = {
      objective: normalizeObjectiveInput(input?.objective),
      maxGoalRounds:
        input?.maxGoalRounds === undefined
          ? goal.maxGoalRounds
          : input.maxGoalRounds,
    };
    const expected = this.resolveExpectedRevision(
      input?.expectedRevision,
      goal,
    );
    const next = applyGoalUpdate(goal, patch, expected);
    return this.commitGoal(next, expected);
  }

  /** PUT 语义：没有就首建，已有就按 revision CAS 替换。 */
  async upsert(
    sessionId: string,
    input: CreateSessionGoalInput & { expectedRevision?: number },
    viewer?: AuthUser | null,
  ): Promise<SessionGoalView> {
    await this.assertSessionAccess(sessionId, viewer);
    const existing = await this.goals.findOne({ where: { sessionId } });
    if (!existing) return this.create(sessionId, input, viewer);
    return this.replace(sessionId, input, viewer);
  }

  /** active → paused。 */
  async pause(
    sessionId: string,
    input: SessionGoalActionInput = {},
    viewer?: AuthUser | null,
  ): Promise<SessionGoalView> {
    return this.transition(sessionId, "pause", input, viewer);
  }

  /** paused | blocked → active（blocked→active 时清 blockedReason）。 */
  async resume(
    sessionId: string,
    input: SessionGoalActionInput = {},
    viewer?: AuthUser | null,
  ): Promise<SessionGoalView> {
    return this.transition(sessionId, "resume", input, viewer);
  }

  /** active → blocked，必须带非空 blockedReason。 */
  async block(
    sessionId: string,
    input: BlockSessionGoalInput,
    viewer?: AuthUser | null,
  ): Promise<SessionGoalView> {
    return this.transition(sessionId, "block", input, viewer);
  }

  /** active → complete。 */
  async complete(
    sessionId: string,
    input: SessionGoalActionInput = {},
    viewer?: AuthUser | null,
  ): Promise<SessionGoalView> {
    return this.transition(sessionId, "complete", input, viewer);
  }

  /**
   * 轮次准入（唯一能让 roundsStarted 递增的入口）：
   * 仅 canAdmitRound（active && roundsStarted < maxGoalRounds）才条件写
   * roundsStarted+1 与 revision+1；否则返回 admitted=false + reason。
   */
  async admitRound(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<SessionGoalAdmitResult> {
    await this.assertSessionAccess(sessionId, viewer);
    const goal = await this.goals.findOne({ where: { sessionId } });
    if (!goal) {
      return { admitted: false, reason: "not_found", goal: null };
    }
    if (!canAdmitRound(goal)) {
      const reason: SessionGoalAdmitReason =
        goal.phase === "active" ? "limit" : goal.phase;
      return { admitted: false, reason, goal: this.toView(goal) };
    }

    const round = goal.roundsStarted + 1;
    const revision = goal.revision + 1;
    const result = await this.goals.update(
      {
        id: goal.id,
        revision: goal.revision,
        phase: "active",
        roundsStarted: goal.roundsStarted,
      },
      { roundsStarted: round, revision, updatedAt: new Date() },
    );
    if ((result?.affected ?? 0) !== 1) {
      const latest = await this.goals.findOne({ where: { id: goal.id } });
      return {
        admitted: false,
        reason: "conflict",
        goal: latest ? this.toView(latest) : null,
      };
    }
    const fresh = await this.goals.findOne({ where: { id: goal.id } });
    const view = this.toView(
      fresh ?? { ...goal, roundsStarted: round, revision },
    );
    return { admitted: true, round, revision, goal: view };
  }

  /**
   * W45-3：无副作用的运行时轮次准入安全包装（只读、绝不写 DB、绝不抛错）。
   *
   * 边界口径：
   *  - 无 goal 行：直接放行（大多数普通会话不配目标，不应被误拦）；
   *  - 查库异常：fail-open 放行并记 `warn`（`degraded: true`），避免目标表抖动拖垮主链；
   *  - active 且未达 `maxGoalRounds`：放行（不递增 `roundsStarted`，真正递增仍走 `admitRound`）；
   *  - paused / blocked / 达轮次上限 / complete：拒绝准入，返回清晰中文原因与建议状态 `waiting_input`。
   */
  async checkRoundAdmissionSafe(
    sessionId: string,
  ): Promise<SessionGoalSafeAdmissionResult> {
    const normalizedId = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!normalizedId) {
      return {
        admitted: true,
        reason: "no_goal",
        message: null,
        suggestedStatus: null,
        goal: null,
        degraded: false,
      };
    }

    let goal: AgentSessionGoal | null;
    try {
      goal = await this.goals.findOne({ where: { sessionId: normalizedId } });
    } catch (err: unknown) {
      this.logger.warn(
        `session goal round admission check failed (fail-open) session=${normalizedId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {
        admitted: true,
        reason: "db_error",
        message: null,
        suggestedStatus: null,
        goal: null,
        degraded: true,
      };
    }

    if (!goal) {
      return {
        admitted: true,
        reason: "no_goal",
        message: null,
        suggestedStatus: null,
        goal: null,
        degraded: false,
      };
    }

    const view = this.toView(goal);
    if (canAdmitRound(goal)) {
      return {
        admitted: true,
        reason: "active",
        message: null,
        suggestedStatus: null,
        goal: view,
        degraded: false,
      };
    }

    if (goal.phase === "paused") {
      return {
        admitted: false,
        reason: "paused",
        message: `会话目标已暂停（已执行 ${goal.roundsStarted}/${goal.maxGoalRounds} 轮），请恢复目标后再继续`,
        suggestedStatus: "waiting_input",
        goal: view,
        degraded: false,
      };
    }

    if (goal.phase === "blocked") {
      const detail = goal.blockedReason?.trim();
      return {
        admitted: false,
        reason: "blocked",
        message: detail
          ? `会话目标已阻塞（${detail}），请先处理阻塞项并恢复目标`
          : "会话目标已阻塞，请先处理阻塞项并恢复目标",
        suggestedStatus: "waiting_input",
        goal: view,
        degraded: false,
      };
    }

    if (goal.phase === "complete") {
      return {
        admitted: false,
        reason: "complete",
        message: `会话目标已完成（共 ${goal.roundsStarted}/${goal.maxGoalRounds} 轮），请确认结束或更新目标后再继续`,
        suggestedStatus: "waiting_input",
        goal: view,
        degraded: false,
      };
    }

    return {
      admitted: false,
      reason: "limit",
      message: `会话目标已达轮次上限（${goal.roundsStarted}/${goal.maxGoalRounds} 轮），请人工确认或调高轮次上限后再继续`,
      suggestedStatus: "waiting_input",
      goal: view,
      degraded: false,
    };
  }

  /** 清除：按 revision CAS 删除整行（要留痕用 complete）。 */
  async clear(
    sessionId: string,
    input: SessionGoalActionInput = {},
    viewer?: AuthUser | null,
  ): Promise<void> {
    await this.assertSessionAccess(sessionId, viewer);
    const goal = await this.requireGoal(sessionId);
    const expected = this.resolveExpectedRevision(
      input?.expectedRevision,
      goal,
    );
    const result = await this.goals.delete({ id: goal.id, revision: expected });
    if ((result?.affected ?? 0) !== 1) {
      throw this.revisionConflict(expected, goal.revision);
    }
  }

  /** pause / resume / block / complete 共用的 state machine 入口。 */
  private async transition(
    sessionId: string,
    action: SessionGoalAction,
    input: SessionGoalActionInput & { blockedReason?: string },
    viewer?: AuthUser | null,
  ): Promise<SessionGoalView> {
    await this.assertSessionAccess(sessionId, viewer);
    const goal = await this.requireGoal(sessionId);
    const expected = this.resolveExpectedRevision(
      input?.expectedRevision,
      goal,
    );
    const patch: SessionGoalUpdatePatch = { action };
    if (action === "block") {
      patch.blockedReason = input?.blockedReason ?? "";
    }
    const next = applyGoalUpdate(goal, patch, expected);
    return this.commitGoal(next, expected);
  }

  /** 条件写：WHERE id + revision；affected!==1 → 409 REVISION_CONFLICT。 */
  private async commitGoal(
    next: AgentSessionGoal,
    expectedRevision: number,
  ): Promise<SessionGoalView> {
    const result = await this.goals.update(
      { id: next.id, revision: expectedRevision },
      {
        objective: next.objective,
        maxGoalRounds: next.maxGoalRounds,
        phase: next.phase,
        blockedReason: next.blockedReason,
        roundsStarted: next.roundsStarted,
        revision: next.revision,
        updatedAt: new Date(),
      },
    );
    if ((result?.affected ?? 0) !== 1) {
      throw this.revisionConflict(expectedRevision, expectedRevision);
    }
    return this.toView(await this.requireGoal(next.sessionId));
  }

  private async assertSessionAccess(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<void> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);
  }

  private async requireGoal(sessionId: string): Promise<AgentSessionGoal> {
    const goal = await this.goals.findOne({ where: { sessionId } });
    if (!goal) {
      throw sessionGoalError("SESSION_GOAL_NOT_FOUND", { sessionId });
    }
    return goal;
  }

  private resolveExpectedRevision(
    expectedRevision: number | undefined,
    goal: AgentSessionGoal,
  ): number {
    if (expectedRevision === undefined) return goal.revision;
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      throw sessionGoalError("SESSION_GOAL_INVALID_ARGUMENT", {
        detail: "expectedRevision 必须为正整数",
      });
    }
    if (expectedRevision !== goal.revision) {
      throw this.revisionConflict(expectedRevision, goal.revision);
    }
    return expectedRevision;
  }

  private revisionConflict(expectedRevision: number, currentRevision: number) {
    return sessionGoalError("SESSION_GOAL_REVISION_CONFLICT", {
      expectedRevision,
      currentRevision,
    });
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      !!error &&
      typeof error === "object" &&
      (error as { code?: string }).code === "23505"
    );
  }

  private toView(goal: AgentSessionGoal): SessionGoalView {
    const remaining = Math.max(0, goal.maxGoalRounds - goal.roundsStarted);
    return {
      id: goal.id,
      sessionId: goal.sessionId,
      objective: goal.objective,
      phase: goal.phase,
      blockedReason: goal.blockedReason ?? null,
      maxGoalRounds: goal.maxGoalRounds,
      roundsStarted: goal.roundsStarted,
      revision: goal.revision,
      createdAt: goal.createdAt,
      updatedAt: goal.updatedAt,
      canAdmitRound: canAdmitRound(goal),
      remainingRounds: remaining,
    };
  }
}
