import { sessionGoalError } from "./session-goal.errors";

/**
 * Wave 21（w21-session-goal）：会话级目标的状态机纯函数（不碰 DB / Nest）。
 *
 * 合法转移只有：active→paused / blocked / complete；paused→active；
 * blocked→active（同时清 blockedReason）。其余一律
 * SESSION_GOAL_INVALID_TRANSITION。每次被接受的变更 revision + 1。
 */
export const SESSION_GOAL_PHASES = [
  "active",
  "paused",
  "blocked",
  "complete",
] as const;
export type SessionGoalPhase = (typeof SESSION_GOAL_PHASES)[number];

export const SESSION_GOAL_ACTIONS = [
  "pause",
  "resume",
  "block",
  "complete",
] as const;
export type SessionGoalAction = (typeof SESSION_GOAL_ACTIONS)[number];

export const SESSION_GOAL_DEFAULT_MAX_ROUNDS = 10;
export const SESSION_GOAL_MAX_ROUNDS = 1000;
export const SESSION_GOAL_OBJECTIVE_MAX_LENGTH = 20000;

/** 合法阶段转移表：from → 允许的 to（与需求逐条对应）。 */
export const SESSION_GOAL_TRANSITIONS: Readonly<
  Record<SessionGoalPhase, readonly SessionGoalPhase[]>
> = {
  active: ["paused", "blocked", "complete"],
  paused: ["active"],
  blocked: ["active"],
  complete: [],
};

export function isSessionGoalPhase(value: unknown): value is SessionGoalPhase {
  return (
    typeof value === "string" &&
    (SESSION_GOAL_PHASES as readonly string[]).includes(value)
  );
}

export function isAllowedTransition(
  from: SessionGoalPhase,
  to: SessionGoalPhase,
): boolean {
  return (SESSION_GOAL_TRANSITIONS[from] ?? []).includes(to);
}

/** 动作 → 目标阶段；非法返回 null（由调用方抛 INVALID_TRANSITION）。 */
export function nextPhaseFor(
  phase: SessionGoalPhase,
  action: SessionGoalAction,
): SessionGoalPhase | null {
  const target: Record<SessionGoalAction, SessionGoalPhase> = {
    pause: "paused",
    resume: "active",
    block: "blocked",
    complete: "complete",
  };
  const to = target[action];
  return isAllowedTransition(phase, to) ? to : null;
}

/** 是否还能准入下一轮：必须 active 且未触达轮次上限。 */
export function canAdmitRound(goal: {
  phase: SessionGoalPhase;
  roundsStarted: number;
  maxGoalRounds: number;
}): boolean {
  return goal.phase === "active" && goal.roundsStarted < goal.maxGoalRounds;
}

export function normalizeObjectiveInput(raw: unknown): string {
  const objective = typeof raw === "string" ? raw.trim() : "";
  if (!objective) {
    throw sessionGoalError("SESSION_GOAL_INVALID_ARGUMENT", {
      detail: "objective 不能为空",
    });
  }
  if (objective.length > SESSION_GOAL_OBJECTIVE_MAX_LENGTH) {
    throw sessionGoalError("SESSION_GOAL_INVALID_ARGUMENT", {
      detail: `objective 超过 ${SESSION_GOAL_OBJECTIVE_MAX_LENGTH} 字`,
    });
  }
  return objective;
}

export function normalizeMaxGoalRoundsInput(raw: unknown): number {
  const value =
    raw === undefined || raw === null ? SESSION_GOAL_DEFAULT_MAX_ROUNDS : raw;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > SESSION_GOAL_MAX_ROUNDS
  ) {
    throw sessionGoalError("SESSION_GOAL_INVALID_ARGUMENT", {
      detail: `maxGoalRounds 必须是 1..${SESSION_GOAL_MAX_ROUNDS} 的整数`,
    });
  }
  return value;
}

export interface SessionGoalStateLike {
  objective: string;
  phase: SessionGoalPhase;
  blockedReason: string | null;
  maxGoalRounds: number;
  roundsStarted: number;
  revision: number;
}

export interface SessionGoalUpdatePatch {
  /** 状态转移动作（pause / resume / block / complete）。 */
  action?: SessionGoalAction;
  /** 目标阶段（与 action 等价的目标式写法，二选一）。 */
  phase?: SessionGoalPhase;
  objective?: string;
  maxGoalRounds?: number;
  /** 仅 block 时必填（非空）；blocked→active 时会被清空。 */
  blockedReason?: string | null;
}

/**
 * 纯状态机：对 goal 应用一次 patch 并返回新对象（不修改入参）。
 *
 * - expectedRevision 与 goal.revision 不符 → SESSION_GOAL_REVISION_CONFLICT；
 * - 非法阶段转移 → SESSION_GOAL_INVALID_TRANSITION；
 * - 合法变更 revision + 1；blocked→active 清 blockedReason。
 */
export function applyGoalUpdate<T extends SessionGoalStateLike>(
  goal: T,
  patch: SessionGoalUpdatePatch,
  expectedRevision?: number,
): T {
  if (expectedRevision !== undefined && expectedRevision !== goal.revision) {
    throw sessionGoalError("SESSION_GOAL_REVISION_CONFLICT", {
      expectedRevision,
      currentRevision: goal.revision,
    });
  }
  if (!patch || typeof patch !== "object") {
    throw sessionGoalError("SESSION_GOAL_INVALID_ARGUMENT", {
      detail: "patch 不能为空",
    });
  }

  const next = { ...goal } as T;
  let target: SessionGoalPhase | null = null;

  if (patch.objective !== undefined) {
    next.objective = normalizeObjectiveInput(patch.objective);
  }
  if (patch.maxGoalRounds !== undefined) {
    next.maxGoalRounds = normalizeMaxGoalRoundsInput(patch.maxGoalRounds);
  }

  if (patch.action !== undefined) {
    target = nextPhaseFor(goal.phase, patch.action);
    if (target === null) {
      throw sessionGoalError("SESSION_GOAL_INVALID_TRANSITION", {
        phase: goal.phase,
        action: patch.action,
      });
    }
  }
  if (patch.phase !== undefined) {
    if (!isSessionGoalPhase(patch.phase)) {
      throw sessionGoalError("SESSION_GOAL_INVALID_TRANSITION", {
        phase: goal.phase,
        action: String(patch.phase),
      });
    }
    if (patch.phase !== goal.phase) {
      if (!isAllowedTransition(goal.phase, patch.phase)) {
        throw sessionGoalError("SESSION_GOAL_INVALID_TRANSITION", {
          phase: goal.phase,
          action: patch.phase,
        });
      }
      target = patch.phase;
    }
  }

  if (target !== null) {
    next.phase = target;
    if (target === "blocked") {
      const reason =
        typeof patch.blockedReason === "string"
          ? patch.blockedReason.trim()
          : "";
      next.blockedReason = reason || next.blockedReason || null;
    } else {
      // 离开 blocked（resume）必须清掉原因；其它转移也保持无原因不变量。
      next.blockedReason = null;
    }
  } else if (patch.blockedReason !== undefined) {
    if (goal.phase !== "blocked") {
      throw sessionGoalError("SESSION_GOAL_INVALID_ARGUMENT", {
        detail: "只有 blocked 阶段可以设置 blockedReason",
      });
    }
    next.blockedReason =
      typeof patch.blockedReason === "string"
        ? patch.blockedReason.trim() || null
        : null;
  }

  const touched =
    patch.objective !== undefined ||
    patch.maxGoalRounds !== undefined ||
    patch.action !== undefined ||
    patch.phase !== undefined ||
    patch.blockedReason !== undefined;
  if (!touched) {
    throw sessionGoalError("SESSION_GOAL_INVALID_ARGUMENT", {
      detail: "patch 至少包含一个可更新字段",
    });
  }

  next.revision = goal.revision + 1;
  return next;
}
