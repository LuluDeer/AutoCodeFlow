/**
 * Wave 21（w21-session-goal）· 状态机纯函数单测（不碰 DB）。
 */
import { SESSION_GOAL_CODES } from "../../../../common/errors/catalog/session-goal-codes";
import {
  SESSION_GOAL_TRANSITIONS,
  applyGoalUpdate,
  canAdmitRound,
  isAllowedTransition,
  nextPhaseFor,
  type SessionGoalStateLike,
} from "../session-goal.util";

function makeGoal(
  overrides: Partial<SessionGoalStateLike> = {},
): SessionGoalStateLike {
  return {
    objective: "完成季度复盘",
    phase: "active",
    blockedReason: null,
    maxGoalRounds: 3,
    roundsStarted: 0,
    revision: 4,
    ...overrides,
  };
}

function expectErrorCode(fn: () => unknown, code: string): void {
  try {
    fn();
    throw new Error("expected throw");
  } catch (error) {
    expect(error).toMatchObject({ errorCode: code });
  }
}

describe("session-goal.util · canAdmitRound", () => {
  it("仅 active 且 roundsStarted < maxGoalRounds 才可准入", () => {
    expect(
      canAdmitRound({ phase: "active", roundsStarted: 0, maxGoalRounds: 3 }),
    ).toBe(true);
    expect(
      canAdmitRound({ phase: "active", roundsStarted: 2, maxGoalRounds: 3 }),
    ).toBe(true);
    expect(
      canAdmitRound({ phase: "active", roundsStarted: 3, maxGoalRounds: 3 }),
    ).toBe(false);
    expect(
      canAdmitRound({ phase: "active", roundsStarted: 4, maxGoalRounds: 3 }),
    ).toBe(false);
  });

  it("paused / blocked / complete 一律不可准入（paused 不再 admit）", () => {
    for (const phase of ["paused", "blocked", "complete"] as const) {
      expect(canAdmitRound({ phase, roundsStarted: 0, maxGoalRounds: 3 })).toBe(
        false,
      );
    }
  });
});

describe("session-goal.util · 状态转移表", () => {
  it("合法转移只有 active→paused/blocked/complete、paused→active、blocked→active", () => {
    expect(SESSION_GOAL_TRANSITIONS.active).toEqual([
      "paused",
      "blocked",
      "complete",
    ]);
    expect(SESSION_GOAL_TRANSITIONS.paused).toEqual(["active"]);
    expect(SESSION_GOAL_TRANSITIONS.blocked).toEqual(["active"]);
    expect(SESSION_GOAL_TRANSITIONS.complete).toEqual([]);
    expect(isAllowedTransition("active", "paused")).toBe(true);
    expect(isAllowedTransition("complete", "active")).toBe(false);
  });

  it("nextPhaseFor 把动作映射到目标阶段，非法返回 null", () => {
    expect(nextPhaseFor("active", "pause")).toBe("paused");
    expect(nextPhaseFor("active", "block")).toBe("blocked");
    expect(nextPhaseFor("active", "complete")).toBe("complete");
    expect(nextPhaseFor("paused", "resume")).toBe("active");
    expect(nextPhaseFor("blocked", "resume")).toBe("active");
    expect(nextPhaseFor("complete", "resume")).toBeNull();
    expect(nextPhaseFor("paused", "complete")).toBeNull();
    expect(nextPhaseFor("blocked", "block")).toBeNull();
  });
});

describe("session-goal.util · applyGoalUpdate", () => {
  it(" active→paused 合法：返回新对象、原对象不变、revision+1", () => {
    const goal = makeGoal();
    const next = applyGoalUpdate(goal, { action: "pause" }, 4);
    expect(next.phase).toBe("paused");
    expect(next.revision).toBe(5);
    expect(goal.phase).toBe("active");
    expect(goal.revision).toBe(4);
    expect(next).not.toBe(goal);
  });

  it("block 写入 blockedReason；blocked→active（resume）清掉 blockedReason", () => {
    const blocked = applyGoalUpdate(
      makeGoal(),
      { action: "block", blockedReason: "等待上游数据" },
      4,
    );
    expect(blocked.phase).toBe("blocked");
    expect(blocked.blockedReason).toBe("等待上游数据");
    expect(blocked.revision).toBe(5);

    const resumed = applyGoalUpdate(blocked, { action: "resume" }, 5);
    expect(resumed.phase).toBe("active");
    expect(resumed.blockedReason).toBeNull();
    expect(resumed.revision).toBe(6);
  });

  it("phase 目标式写法同样走状态机（active→complete）", () => {
    const next = applyGoalUpdate(makeGoal(), { phase: "complete" }, 4);
    expect(next.phase).toBe("complete");
    expect(next.revision).toBe(5);
  });

  it("非法转移抛 SESSION_GOAL_INVALID_TRANSITION（409）", () => {
    expectErrorCode(
      () =>
        applyGoalUpdate(
          makeGoal({ phase: "complete" }),
          { action: "resume" },
          4,
        ),
      "SESSION_GOAL_INVALID_TRANSITION",
    );
    expectErrorCode(
      () =>
        applyGoalUpdate(
          makeGoal({ phase: "paused" }),
          { action: "complete" },
          4,
        ),
      "SESSION_GOAL_INVALID_TRANSITION",
    );
    expectErrorCode(
      () =>
        applyGoalUpdate(makeGoal({ phase: "blocked" }), { action: "block" }, 4),
      "SESSION_GOAL_INVALID_TRANSITION",
    );
  });

  it("expectedRevision 不匹配抛 SESSION_GOAL_REVISION_CONFLICT（409）", () => {
    expectErrorCode(
      () => applyGoalUpdate(makeGoal(), { action: "pause" }, 3),
      "SESSION_GOAL_REVISION_CONFLICT",
    );
  });

  it("objective / maxGoalRounds 更新不改 phase，revision+1", () => {
    const next = applyGoalUpdate(
      makeGoal(),
      { objective: "  新目标  ", maxGoalRounds: 8 },
      4,
    );
    expect(next.objective).toBe("新目标");
    expect(next.maxGoalRounds).toBe(8);
    expect(next.phase).toBe("active");
    expect(next.revision).toBe(5);
  });

  it("block 不强制 blockedReason；空 patch → INVALID_ARGUMENT", () => {
    expect(applyGoalUpdate(makeGoal(), { action: "block" }, 4).phase).toBe(
      "blocked",
    );
    expectErrorCode(
      () => applyGoalUpdate(makeGoal(), {}, 4),
      "SESSION_GOAL_INVALID_ARGUMENT",
    );
  });
});

describe("session-goal 错误码分片", () => {
  it("含 NOT_FOUND 404、REVISION_CONFLICT 409、INVALID_TRANSITION 409、LIMIT", () => {
    expect(SESSION_GOAL_CODES.SESSION_GOAL_NOT_FOUND.status).toBe(404);
    expect(SESSION_GOAL_CODES.SESSION_GOAL_REVISION_CONFLICT.status).toBe(409);
    expect(SESSION_GOAL_CODES.SESSION_GOAL_INVALID_TRANSITION.status).toBe(409);
    expect(SESSION_GOAL_CODES.SESSION_GOAL_LIMIT_REACHED.status).toBe(409);
  });
});
