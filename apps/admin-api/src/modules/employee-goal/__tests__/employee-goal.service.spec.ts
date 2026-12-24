import { EmployeeGoalService } from "../employee-goal.service";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";

/**
 R40-S1 员工目标与里程碑：service 聚焦单测（内存 mock repo）。
 *
 * 覆盖：
 *  - 权限拒绝：无有效授权的普通用户读他人目标 → 404 同形；无授权建目标 → 403；
 *  - 非法状态流转 CAS：期望状态不匹配 → 409；update affected=0 → 版本冲突 409；
 *  - 里程碑进度重算：skipped 不入分母，勾选 done 后进度收敛到 100；
 *  - 分页边界：普通用户列表被收窄到名下有效授权员工，skip/take 透传。
 *
 * 不装 AuditModule，service 内 audit 为 null（fail-open 旁路）。
 */

const ADMIN: AuthUser = {
  id: 99,
  username: "admin",
  email: "admin@autoflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const ALICE: AuthUser = {
  id: 1,
  username: "alice",
  email: "alice@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

const BOB: AuthUser = {
  id: 2,
  username: "bob",
  email: "bob@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

interface FakeState {
  goals: any[];
  milestones: any[];
  employees: any[];
  grants: any[];
}

function matchWhere(row: any, where: any): boolean {
  for (const [key, cond] of Object.entries(where ?? {})) {
    const vals = (cond as { _value?: unknown[] } | null)?._value;
    if (cond && typeof cond === "object" && Array.isArray(vals)) {
      if (!vals.includes(row[key])) return false;
    } else if (row[key] !== cond) {
      return false;
    }
  }
  return true;
}

function makeService(state: FakeState) {
  const goalRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        state.goals.find((r) => matchWhere(r, where)) ?? null,
    ),
    findAndCount: jest.fn(async ({ where, skip, take }: any) => {
      const all = state.goals.filter((r) => matchWhere(r, where));
      return [all.slice(skip, skip + take), all.length];
    }),
    create: jest.fn((partial: any) => ({ ...partial })),
    save: jest.fn(async (entity: any) => {
      const saved = { id: `goal-${state.goals.length + 1}`, ...entity };
      state.goals.push(saved);
      return saved;
    }),
    update: jest.fn(async ({ id, status, version }: any, _patch: any) => {
      const goal = state.goals.find((r) => r.id === id);
      const affected =
        goal &&
        (status === undefined || goal.status === status) &&
        (version === undefined || goal.version === version)
          ? 1
          : 0;
      if (affected) {
        Object.assign(goal, _patch, {
          version: goal.version + 1,
        });
      }
      return { affected };
    }),
  };

  const milestoneRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        state.milestones.find((r) => matchWhere(r, where)) ?? null,
    ),
    find: jest.fn(async ({ where }: any) =>
      state.milestones.filter((r) => matchWhere(r, where)),
    ),
    create: jest.fn((partial: any) => ({ ...partial })),
    save: jest.fn(async (entity: any) => {
      const saved = {
        id: `milestone-${state.milestones.length + 1}`,
        ...entity,
      };
      state.milestones.push(saved);
      return saved;
    }),
    update: jest.fn(async ({ id }: any, patch: any) => {
      const milestone = state.milestones.find((r) => r.id === id);
      if (milestone) Object.assign(milestone, patch);
      return { affected: milestone ? 1 : 0 };
    }),
    delete: jest.fn(async ({ id }: any) => {
      state.milestones = state.milestones.filter((r) => r.id !== id);
      return { affected: 1 };
    }),
  };

  const employeeRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        state.employees.find((r) => matchWhere(r, where)) ?? null,
    ),
    find: jest.fn(async ({ where }: any) =>
      state.employees.filter((r) => matchWhere(r, where)),
    ),
  };

  const grantRepo: any = {
    findOne: jest.fn(
      async ({ where }: any) =>
        state.grants.find((r) => matchWhere(r, where)) ?? null,
    ),
    find: jest.fn(async ({ where }: any) =>
      state.grants.filter((r) => matchWhere(r, where)),
    ),
  };

  const service = new EmployeeGoalService(
    goalRepo,
    milestoneRepo,
    employeeRepo,
    grantRepo,
    null,
  );

  return { service, goalRepo, milestoneRepo, employeeRepo, grantRepo };
}

function seedState(): FakeState {
  return {
    employees: [
      { id: "emp-1", name: "客服小美" },
      { id: "emp-2", name: "销售小强" },
    ],
    grants: [
      {
        employeeId: "emp-1",
        userId: 1,
        principalKind: "user",
        status: "active",
        expiryAt: null,
      },
    ],
    goals: [
      {
        id: "goal-1",
        employeeId: "emp-1",
        title: "回访客户 A",
        objective: "归档回访结论",
        status: "active",
        priority: "normal",
        progress: 50,
        dueAt: null,
        latestSummary: null,
        creatorUserId: 1,
        creatorName: "alice",
        completedAt: null,
        version: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: "goal-2",
        employeeId: "emp-2",
        title: "整理线索",
        objective: "线索去重",
        status: "active",
        priority: "high",
        progress: 0,
        dueAt: null,
        latestSummary: null,
        creatorUserId: 2,
        creatorName: "bob",
        completedAt: null,
        version: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ],
    milestones: [
      {
        id: "m-1",
        goalId: "goal-1",
        title: "拉名单",
        status: "pending",
        position: 0,
        dueAt: null,
        note: null,
        completedAt: null,
      },
      {
        id: "m-2",
        goalId: "goal-1",
        title: "打电话",
        status: "done",
        position: 1,
        dueAt: null,
        note: null,
        completedAt: new Date(),
      },
      {
        id: "m-3",
        goalId: "goal-1",
        title: "跳过渠道",
        status: "skipped",
        position: 2,
        dueAt: null,
        note: null,
        completedAt: null,
      },
    ],
  };
}

describe("EmployeeGoalService", () => {
  // ── 权限 ────────────────────────────────────────────────────────────────

  it("无有效授权的普通用户读他人目标 → GOAL_NOT_FOUND（404 同形）", async () => {
    const state = seedState();
    const { service } = makeService(state);

    await expect(service.getDetail(BOB, "goal-1")).rejects.toMatchObject({
      errorCode: "GOAL_NOT_FOUND",
    });
  });

  it("持有有效授权的用户可以读名下目标", async () => {
    const state = seedState();
    const { service } = makeService(state);

    const detail = await service.getDetail(ALICE, "goal-1");
    expect(detail.id).toBe("goal-1");
    expect(detail.milestones).toHaveLength(3);
  });

  it("ADMIN 可以读任意目标", async () => {
    const state = seedState();
    const { service } = makeService(state);

    const detail = await service.getDetail(ADMIN, "goal-2");
    expect(detail.id).toBe("goal-2");
  });

  it("无授权用户为他人员工建目标 → GOAL_FORBIDDEN（403）", async () => {
    const state = seedState();
    const { service } = makeService(state);

    await expect(
      service.create(BOB, { employeeId: "emp-1", title: "x", objective: "y" }),
    ).rejects.toMatchObject({ errorCode: "GOAL_FORBIDDEN" });
  });

  it("持有有效授权的用户可以为名下员工建目标", async () => {
    const state = seedState();
    const { service } = makeService(state);

    const goal = await service.create(ALICE, {
      employeeId: "emp-1",
      title: "回访客户 B",
      objective: "归档结论",
    });
    expect(goal.id).toBeTruthy();
    expect(state.goals).toHaveLength(3);
  });

  // ── 状态流转 CAS ────────────────────────────────────────────────────────

  it("active → pause 合法流转", async () => {
    const state = seedState();
    const { service } = makeService(state);

    const detail = await service.transition(ALICE, "goal-1", {
      action: "pause",
    });
    expect(detail.status).toBe("paused");
    expect(state.goals[0].version).toBe(2);
  });

  it("active 状态执行 resume 属于非法流转 → GOAL_INVALID_STATE_TRANSITION", async () => {
    const state = seedState();
    const { service } = makeService(state);

    await expect(
      service.transition(ALICE, "goal-1", { action: "resume" }),
    ).rejects.toMatchObject({ errorCode: "GOAL_INVALID_STATE_TRANSITION" });
  });

  it("CAS  affected=0（并发冲突）→ GOAL_VERSION_CONFLICT", async () => {
    const state = seedState();
    const { service, goalRepo } = makeService(state);
    goalRepo.update.mockResolvedValueOnce({ affected: 0 });

    await expect(
      service.transition(ALICE, "goal-1", { action: "complete" }),
    ).rejects.toMatchObject({ errorCode: "GOAL_VERSION_CONFLICT" });
  });

  // ── 期望版本 CAS（W3-4）──────────────────────────────────────────────────

  it("update 传对 expectedVersion → 成功，version +1", async () => {
    const state = seedState();
    const { service } = makeService(state);

    const detail = await service.update(ALICE, "goal-1", {
      title: "回访客户 A（修订）",
      expectedVersion: 1,
    });
    expect(detail.title).toBe("回访客户 A（修订）");
    expect(state.goals[0].version).toBe(2);
  });

  it("update 传错 expectedVersion → GOAL_VERSION_CONFLICT，不落库", async () => {
    const state = seedState();
    const { service } = makeService(state);

    await expect(
      service.update(ALICE, "goal-1", {
        title: "不应落库",
        expectedVersion: 99,
      }),
    ).rejects.toMatchObject({ errorCode: "GOAL_VERSION_CONFLICT" });
    expect(state.goals[0].title).toBe("回访客户 A");
    expect(state.goals[0].version).toBe(1);
  });

  it("transition 传对 expectedVersion → 成功；传错 → GOAL_VERSION_CONFLICT", async () => {
    const state = seedState();
    const { service } = makeService(state);

    const ok = await service.transition(ALICE, "goal-1", {
      action: "pause",
      expectedVersion: 1,
    });
    expect(ok.status).toBe("paused");
    expect(state.goals[0].version).toBe(2);

    await expect(
      service.transition(ALICE, "goal-1", {
        action: "resume",
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ errorCode: "GOAL_VERSION_CONFLICT" });
  });

  // ── 进度重算 ────────────────────────────────────────────────────────────

  it("进度重算：skipped 不入分母；勾选剩余 pending 后收敛到 100", async () => {
    const state = seedState();
    const { service } = makeService(state);

    // 初始：done=1, total=3, skipped=1 → 1/(3-1)=50
    expect(state.goals[0].progress).toBe(50);

    await service.toggleMilestone(ALICE, "m-1", { done: true });
    const after = state.goals[0];
    // done=2, effective=2 → 100
    expect(after.progress).toBe(100);
  });

  it("新增里程碑后按新集合重算进度", async () => {
    const state = seedState();
    const { service } = makeService(state);

    await service.addMilestone(ALICE, "goal-1", { title: "回访收尾" });
    // done=1, total=4, skipped=1 → 1/(4-1)=33
    expect(state.goals[0].progress).toBe(33);
  });

  // ── 分页边界 ─────────────────────────────────────────────────────────────

  it("普通用户列表被收窄到有效授权员工；admin 全量", async () => {
    const state = seedState();
    const { service, goalRepo } = makeService(state);

    const restricted = await service.list(BOB, { page: 1, pageSize: 20 });
    expect(restricted.total).toBe(0);
    expect(goalRepo.findAndCount).toHaveBeenCalled();

    const all = await service.list(ADMIN, { page: 1, pageSize: 20 });
    expect(all.total).toBe(2);
  });

  it("分页参数 skip/take 透传到仓储层", async () => {
    const state = seedState();
    const { service, goalRepo } = makeService(state);

    await service.list(ADMIN, { page: 2, pageSize: 1 });
    expect(goalRepo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 1, take: 1 }),
    );
  });
});
