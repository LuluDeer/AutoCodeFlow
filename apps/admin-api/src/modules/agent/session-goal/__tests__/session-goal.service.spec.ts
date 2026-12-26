/**
 * Wave 21（w21-session-goal）· AgentSessionGoalService 单测
 * （内存 Repository 替身，不连 PG）。
 */
import { Logger } from "@nestjs/common";
import type { Repository } from "typeorm";

import { AppError } from "../../../../common/errors/app-error";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import type { AgentSessionGoal } from "../entities/agent-session-goal.entity";
import { AgentSessionGoalService } from "../session-goal.service";

const SESSION_ID = "12345678-1234-4123-8123-123456789012";
const OTHER_SESSION_ID = "abcdef12-1234-4123-8123-123456789012";
const GOAL_ID = "22222222-2222-4222-8222-222222222222";

const ALICE: AuthUser = {
  id: 11,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 12,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};
const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

class InMemoryGoalRepository {
  rows: AgentSessionGoal[] = [];
  updates: Array<{
    criteria: Record<string, unknown>;
    patch: Record<string, unknown>;
  }> = [];
  deletes: Array<Record<string, unknown>> = [];
  saves = 0;

  create(input: Partial<AgentSessionGoal>): AgentSessionGoal {
    return {
      id: input.id ?? `goal-${this.rows.length + 1}`,
      sessionId: input.sessionId ?? "",
      objective: input.objective ?? "",
      phase: input.phase ?? "active",
      blockedReason: input.blockedReason ?? null,
      maxGoalRounds: input.maxGoalRounds ?? 10,
      roundsStarted: input.roundsStarted ?? 0,
      revision: input.revision ?? 1,
      createdAt: input.createdAt ?? new Date("2026-12-25T00:00:00.000Z"),
      updatedAt: input.updatedAt ?? new Date("2026-12-25T00:00:00.000Z"),
    } as AgentSessionGoal;
  }

  async save(row: AgentSessionGoal): Promise<AgentSessionGoal> {
    this.saves += 1;
    const index = this.rows.findIndex((r) => r.id === row.id);
    const copy = { ...row };
    if (index >= 0) this.rows[index] = copy;
    else this.rows.push(copy);
    return { ...copy };
  }

  async findOne(options: {
    where?: Record<string, unknown>;
  }): Promise<AgentSessionGoal | null> {
    const where = options?.where ?? {};
    return (
      this.rows.find((row) =>
        Object.entries(where).every(
          ([key, value]) =>
            (row as unknown as Record<string, unknown>)[key] === value,
        ),
      ) ?? null
    );
  }

  async find(options: {
    where?: Record<string, unknown>;
  }): Promise<AgentSessionGoal[]> {
    const where = options?.where ?? {};
    return this.rows
      .filter((row) =>
        Object.entries(where).every(
          ([key, value]) =>
            (row as unknown as Record<string, unknown>)[key] === value,
        ),
      )
      .map((row) => ({ ...row }));
  }

  async update(
    criteria: Record<string, unknown>,
    patch: Record<string, unknown>,
  ): Promise<{ affected: number }> {
    this.updates.push({ criteria, patch });
    let affected = 0;
    this.rows = this.rows.map((row) => {
      const match = Object.entries(criteria).every(
        ([key, value]) =>
          (row as unknown as Record<string, unknown>)[key] === value,
      );
      if (!match) return row;
      affected += 1;
      return { ...row, ...patch } as AgentSessionGoal;
    });
    return { affected };
  }

  async delete(
    criteria: Record<string, unknown>,
  ): Promise<{ affected: number }> {
    this.deletes.push(criteria);
    const before = this.rows.length;
    this.rows = this.rows.filter(
      (row) =>
        !Object.entries(criteria).every(
          ([key, value]) =>
            (row as unknown as Record<string, unknown>)[key] === value,
        ),
    );
    return { affected: before - this.rows.length };
  }
}

function makeSessions() {
  const known = new Map<string, { id: string; createdBy: string | null }>([
    [SESSION_ID, { id: SESSION_ID, createdBy: "user:alice" }],
    [OTHER_SESSION_ID, { id: OTHER_SESSION_ID, createdBy: "user:bob" }],
  ]);
  const requireById = jest.fn(
    async (id: string): Promise<{ id: string; createdBy: string | null }> => {
      const row = known.get(id);
      if (!row) {
        throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId: id });
      }
      return row;
    },
  );
  return { requireById } as unknown as AgentSessionService;
}

function makeService(repo: InMemoryGoalRepository): AgentSessionGoalService {
  return new AgentSessionGoalService(
    repo as unknown as Repository<AgentSessionGoal>,
    makeSessions(),
  );
}

function makeRow(overrides: Partial<AgentSessionGoal> = {}): AgentSessionGoal {
  return {
    id: GOAL_ID,
    sessionId: SESSION_ID,
    objective: "完成季度复盘",
    phase: "active",
    blockedReason: null,
    maxGoalRounds: 3,
    roundsStarted: 0,
    revision: 1,
    createdAt: new Date("2026-12-25T00:00:00.000Z"),
    updatedAt: new Date("2026-12-25T00:00:00.000Z"),
    ...overrides,
  } as AgentSessionGoal;
}

describe("AgentSessionGoalService · get / create", () => {
  it("create 首建 active、revision=1、roundsStarted=0、maxGoalRounds 默认 10", async () => {
    const repo = new InMemoryGoalRepository();
    const service = makeService(repo);
    const view = await service.create(
      SESSION_ID,
      { objective: " 完成季度复盘 " },
      ALICE,
    );
    expect(view).toMatchObject({
      sessionId: SESSION_ID,
      objective: "完成季度复盘",
      phase: "active",
      blockedReason: null,
      maxGoalRounds: 10,
      roundsStarted: 0,
      revision: 1,
      canAdmitRound: true,
    });
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].phase).toBe("active");
  });

  it("create 支持自定义 maxGoalRounds；已存在 → 409 SESSION_GOAL_ALREADY_EXISTS 且不新增", async () => {
    const repo = new InMemoryGoalRepository();
    repo.rows.push(makeRow());
    const service = makeService(repo);
    await expect(
      service.create(SESSION_ID, { objective: "x", maxGoalRounds: 5 }, ALICE),
    ).rejects.toMatchObject({ errorCode: "SESSION_GOAL_ALREADY_EXISTS" });
    expect(repo.rows).toHaveLength(1);
    expect(repo.saves).toBe(0);
  });

  it("get 无目标返回 null；他人会话同形 AGENT_SESSION_NOT_FOUND，ADMIN 可读", async () => {
    const repo = new InMemoryGoalRepository();
    const service = makeService(repo);
    expect(await service.get(SESSION_ID, ALICE)).toBeNull();
    repo.rows.push(makeRow());
    expect((await service.get(SESSION_ID, ALICE))?.revision).toBe(1);
    await expect(service.get(SESSION_ID, BOB)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    expect((await service.get(SESSION_ID, ADMIN))?.id).toBe(GOAL_ID);
  });
});

describe("AgentSessionGoalService · revision CAS", () => {
  it("patch 用 id+revision 条件写并 revision+1；旧 expectedRevision → 409 且不改行", async () => {
    const repo = new InMemoryGoalRepository();
    repo.rows.push(makeRow());
    const service = makeService(repo);
    const view = await service.patch(
      SESSION_ID,
      { objective: "新的目标", expectedRevision: 1 },
      ALICE,
    );
    expect(view.objective).toBe("新的目标");
    expect(view.revision).toBe(2);
    expect(repo.updates[0].criteria).toEqual({ id: GOAL_ID, revision: 1 });

    await expect(
      service.patch(
        SESSION_ID,
        { objective: "旧版本写的", expectedRevision: 1 },
        ALICE,
      ),
    ).rejects.toMatchObject({ errorCode: "SESSION_GOAL_REVISION_CONFLICT" });
    expect(repo.rows[0].objective).toBe("新的目标");
    expect(repo.rows[0].revision).toBe(2);
  });

  it("revision 条件写 affected=0 → 409 SESSION_GOAL_REVISION_CONFLICT", async () => {
    const repo = new InMemoryGoalRepository();
    repo.rows.push(makeRow());
    const service = makeService(repo);
    const original = repo.update.bind(repo);
    repo.update = async (criteria, patch) => {
      if (criteria.revision === 1) return { affected: 0 };
      return original(criteria, patch);
    };
    await expect(
      service.pause(SESSION_ID, { expectedRevision: 1 }, ALICE),
    ).rejects.toMatchObject({
      errorCode: "SESSION_GOAL_REVISION_CONFLICT",
    });
    expect(repo.rows[0].phase).toBe("active");
  });

  it("replace 全量替换 objective/maxGoalRounds；upsert 无则建有则改", async () => {
    const repo = new InMemoryGoalRepository();
    const service = makeService(repo);
    const created = await service.upsert(
      SESSION_ID,
      { objective: "首建", maxGoalRounds: 4 },
      ALICE,
    );
    expect(created.revision).toBe(1);
    const replaced = await service.upsert(
      SESSION_ID,
      { objective: "替换", maxGoalRounds: 4, expectedRevision: 1 },
      ALICE,
    );
    expect(replaced.objective).toBe("替换");
    expect(replaced.revision).toBe(2);
    expect(repo.rows).toHaveLength(1);
  });
});

describe("AgentSessionGoalService · 状态机", () => {
  it("pause: active→paused；paused 的非法 pause → INVALID_TRANSITION", async () => {
    const repo = new InMemoryGoalRepository();
    repo.rows.push(makeRow());
    const service = makeService(repo);
    const paused = await service.pause(
      SESSION_ID,
      { expectedRevision: 1 },
      ALICE,
    );
    expect(paused.phase).toBe("paused");
    expect(paused.revision).toBe(2);
    await expect(
      service.pause(SESSION_ID, { expectedRevision: 2 }, ALICE),
    ).rejects.toMatchObject({
      errorCode: "SESSION_GOAL_INVALID_TRANSITION",
    });
  });

  it("block 写 blockedReason；resume（blocked→active）清 blockedReason", async () => {
    const repo = new InMemoryGoalRepository();
    repo.rows.push(makeRow());
    const service = makeService(repo);
    const blocked = await service.block(
      SESSION_ID,
      { blockedReason: "等待上游数据", expectedRevision: 1 },
      ALICE,
    );
    expect(blocked.phase).toBe("blocked");
    expect(blocked.blockedReason).toBe("等待上游数据");
    const resumed = await service.resume(
      SESSION_ID,
      { expectedRevision: 2 },
      ALICE,
    );
    expect(resumed.phase).toBe("active");
    expect(resumed.blockedReason).toBeNull();
    expect(resumed.revision).toBe(3);
  });

  it("complete: active→complete；complete 后 resume 非法", async () => {
    const repo = new InMemoryGoalRepository();
    repo.rows.push(makeRow());
    const service = makeService(repo);
    const done = await service.complete(
      SESSION_ID,
      { expectedRevision: 1 },
      ALICE,
    );
    expect(done.phase).toBe("complete");
    await expect(
      service.resume(SESSION_ID, { expectedRevision: 2 }, ALICE),
    ).rejects.toMatchObject({
      errorCode: "SESSION_GOAL_INVALID_TRANSITION",
    });
  });

  it("clear 按 revision 删除整行；旧 revision 拒绝", async () => {
    const repo = new InMemoryGoalRepository();
    repo.rows.push(makeRow());
    const service = makeService(repo);
    await expect(
      service.clear(SESSION_ID, { expectedRevision: 9 }, ALICE),
    ).rejects.toMatchObject({
      errorCode: "SESSION_GOAL_REVISION_CONFLICT",
    });
    await service.clear(SESSION_ID, { expectedRevision: 1 }, ALICE);
    expect(repo.rows).toHaveLength(0);
    expect(repo.deletes[0]).toEqual({ id: GOAL_ID, revision: 1 });
  });
});

describe("AgentSessionGoalService · admitRound 轮次 cap", () => {
  it("active 且未到 cap → admitted true，roundsStarted+1 且 revision+1；到 cap 后 reason=limit", async () => {
    const repo = new InMemoryGoalRepository();
    repo.rows.push(
      makeRow({ maxGoalRounds: 2, roundsStarted: 0, revision: 1 }),
    );
    const service = makeService(repo);

    const first = await service.admitRound(SESSION_ID, ALICE);
    expect(first.admitted).toBe(true);
    if (first.admitted) {
      expect(first.round).toBe(1);
      expect(first.revision).toBe(2);
    }
    expect(repo.rows[0].roundsStarted).toBe(1);
    expect(repo.rows[0].revision).toBe(2);

    const second = await service.admitRound(SESSION_ID, ALICE);
    expect(second.admitted).toBe(true);
    expect(repo.rows[0].roundsStarted).toBe(2);
    expect(repo.rows[0].revision).toBe(3);

    const third = await service.admitRound(SESSION_ID, ALICE);
    expect(third).toMatchObject({ admitted: false, reason: "limit" });
    expect(repo.rows[0].roundsStarted).toBe(2);
    expect(repo.rows[0].revision).toBe(3);
  });

  it("paused 不再 admit（reason=paused，零写入）", async () => {
    const repo = new InMemoryGoalRepository();
    repo.rows.push(makeRow({ phase: "paused", roundsStarted: 0, revision: 1 }));
    const service = makeService(repo);
    const before = repo.updates.length;
    const result = await service.admitRound(SESSION_ID, ALICE);
    expect(result).toMatchObject({ admitted: false, reason: "paused" });
    expect(repo.updates.length).toBe(before);
    expect(repo.rows[0].roundsStarted).toBe(0);
  });

  it("blocked / complete 不可 admit；无目标 reason=not_found；并发冲突 reason=conflict", async () => {
    const repo = new InMemoryGoalRepository();
    repo.rows.push(makeRow({ phase: "blocked", blockedReason: "等" }));
    const service = makeService(repo);
    expect(await service.admitRound(SESSION_ID, ALICE)).toMatchObject({
      admitted: false,
      reason: "blocked",
    });
    repo.rows[0].phase = "complete";
    expect(await service.admitRound(SESSION_ID, ALICE)).toMatchObject({
      admitted: false,
      reason: "complete",
    });
    repo.rows = [];
    expect(await service.admitRound(SESSION_ID, ALICE)).toMatchObject({
      admitted: false,
      reason: "not_found",
    });

    const repo2 = new InMemoryGoalRepository();
    repo2.rows.push(makeRow());
    const service2 = makeService(repo2);
    repo2.update = async () => ({ affected: 0 });
    expect(await service2.admitRound(SESSION_ID, ALICE)).toMatchObject({
      admitted: false,
      reason: "conflict",
    });
    expect(repo2.rows[0].roundsStarted).toBe(0);
  });

  it("admitRound 的 WHERE 带 id + revision + phase + roundsStarted（条件写）", async () => {
    const repo = new InMemoryGoalRepository();
    repo.rows.push(makeRow({ roundsStarted: 1, revision: 5 }));
    const service = makeService(repo);
    await service.admitRound(SESSION_ID, ALICE);
    expect(repo.updates[0].criteria).toEqual({
      id: GOAL_ID,
      revision: 5,
      phase: "active",
      roundsStarted: 1,
    });
    expect(repo.updates[0].patch).toMatchObject({
      roundsStarted: 2,
      revision: 6,
    });
  });
});

describe("AgentSessionGoalService · checkRoundAdmissionSafe 无副作用安全包装", () => {
  it("无 goal 行直接放行，且零写入", async () => {
    const repo = new InMemoryGoalRepository();
    const service = makeService(repo);
    const result = await service.checkRoundAdmissionSafe(SESSION_ID);
    expect(result).toEqual({
      admitted: true,
      reason: "no_goal",
      message: null,
      suggestedStatus: null,
      goal: null,
      degraded: false,
    });
    expect(repo.updates).toHaveLength(0);
    expect(repo.saves).toBe(0);
  });

  it("active 且未达上限：放行但不递增 roundsStarted / revision（无副作用）", async () => {
    const repo = new InMemoryGoalRepository();
    repo.rows.push(
      makeRow({
        phase: "active",
        roundsStarted: 1,
        maxGoalRounds: 5,
        revision: 2,
      }),
    );
    const service = makeService(repo);
    const result = await service.checkRoundAdmissionSafe(SESSION_ID);
    expect(result.admitted).toBe(true);
    expect(result.reason).toBe("active");
    expect(result.message).toBeNull();
    expect(result.suggestedStatus).toBeNull();
    expect(result.degraded).toBe(false);
    expect(result.goal?.roundsStarted).toBe(1);
    expect(repo.updates).toHaveLength(0);
    expect(repo.rows[0].roundsStarted).toBe(1);
    expect(repo.rows[0].revision).toBe(2);
  });

  it("paused / blocked / 达轮次上限 / complete 返回清晰中文原因与 waiting_input，零写入", async () => {
    const repo = new InMemoryGoalRepository();
    repo.rows.push(
      makeRow({ phase: "paused", roundsStarted: 2, maxGoalRounds: 5 }),
    );
    const service = makeService(repo);

    const paused = await service.checkRoundAdmissionSafe(SESSION_ID);
    expect(paused).toMatchObject({
      admitted: false,
      reason: "paused",
      suggestedStatus: "waiting_input",
      degraded: false,
    });
    expect(paused.message).toContain("暂停");

    repo.rows[0].phase = "blocked";
    repo.rows[0].blockedReason = "等待 DBA 授权";
    const blocked = await service.checkRoundAdmissionSafe(SESSION_ID);
    expect(blocked).toMatchObject({
      admitted: false,
      reason: "blocked",
      suggestedStatus: "waiting_input",
      degraded: false,
    });
    expect(blocked.message).toContain("阻塞");
    expect(blocked.message).toContain("等待 DBA 授权");

    repo.rows[0].phase = "active";
    repo.rows[0].roundsStarted = 5;
    repo.rows[0].maxGoalRounds = 5;
    const limited = await service.checkRoundAdmissionSafe(SESSION_ID);
    expect(limited).toMatchObject({
      admitted: false,
      reason: "limit",
      suggestedStatus: "waiting_input",
      degraded: false,
    });
    expect(limited.message).toContain("轮次上限");

    repo.rows[0].phase = "complete";
    const completed = await service.checkRoundAdmissionSafe(SESSION_ID);
    expect(completed).toMatchObject({
      admitted: false,
      reason: "complete",
      suggestedStatus: "waiting_input",
      degraded: false,
    });
    expect(completed.message).toContain("已完成");

    expect(repo.updates).toHaveLength(0);
    expect(repo.saves).toBe(0);
  });

  it("查库失败 fail-open 放行并记录 warn，不抛错", async () => {
    const repo = new InMemoryGoalRepository();
    repo.findOne = async () => {
      throw new Error("pg connection lost");
    };
    const warnSpy = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      const service = makeService(repo);
      const result = await service.checkRoundAdmissionSafe(SESSION_ID);
      expect(result).toEqual({
        admitted: true,
        reason: "db_error",
        message: null,
        suggestedStatus: null,
        goal: null,
        degraded: true,
      });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("pg connection lost"),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });
});
