import type { FindManyOptions } from "typeorm";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeGoalService } from "../employee-goal.service";
import { EmployeeGoalMilestone as Milestone } from "../entities/employee-goal-milestone.entity";
import { EmployeeGoal } from "../entities/employee-goal.entity";

type Deps = ConstructorParameters<typeof EmployeeGoalService>;
type GoalPatch = Parameters<Deps[0]["update"]>[1];
const actor = { id: 7, username: "alice", email: "a@x", isActive: true };
const user = { ...actor, role: UserRole.USER };
const admin = { ...user, role: UserRole.ADMIN };
const dueAt = "2026-12-31T08:00:00+08:00";

function setup() {
  const goal: EmployeeGoal = Object.assign(new EmployeeGoal(), {
    id: "g",
    employeeId: "e",
    creatorUserId: user.id,
    version: 3,
    status: "active",
    progress: 0,
    latestSummary: "草稿",
  });
  const milestone = Object.assign(new Milestone(), { id: "m", goalId: "g" });
  const rows = [milestone];
  const goals = {
    findOne: jest.fn(async (): Promise<EmployeeGoal | null> => ({ ...goal })),
    findAndCount: jest.fn(
      async (_q: FindManyOptions<EmployeeGoal>) => [[goal], 1] as const,
    ),
    update: jest.fn(async (where: Partial<EmployeeGoal>, patch: GoalPatch) => {
      if (where.version !== undefined && where.version !== goal.version)
        return { affected: 0 };
      const version = patch.version ? goal.version + 1 : goal.version;
      Object.assign(goal, patch, { version });
      return { affected: 1 };
    }),
  };
  const milestones = {
    findOne: jest.fn(async () => rows[0] ?? null),
    find: async () => rows,
    update: jest.fn(async (_where: { id: string }, patch: Partial<Milestone>) =>
      Object.assign(milestone, patch),
    ),
    delete: jest.fn(async () => rows.pop()),
  };
  const expired = { employeeId: "old", expiryAt: new Date(0) };
  const active = { employeeId: "e", expiryAt: new Date("2100-01-01") };
  const grants = {
    findOne: async () => null,
    find: async () => [expired, active],
  };
  const log = jest.fn(async () => undefined);
  const service = new EmployeeGoalService(
    goals as unknown as Deps[0],
    milestones as unknown as Deps[1],
    {} as Deps[2],
    grants as unknown as Deps[3],
    { log } as unknown as Deps[4],
  );
  return { service, goals, milestones, rows, goal, log };
}

describe("员工目标 · 修改与进度", () => {
  it("创建者完成里程碑只建议收口；改为跳过后清空完成时间，删除最后一项取消建议", async () => {
    const { service, goal, milestones } = setup();
    const done = await service.updateMilestone(user, "m", {
      title: " 验收 ",
      status: "done",
      position: 0,
      dueAt,
      note: " 通过 ",
    });
    expect(done).toMatchObject({
      title: "验收",
      note: "通过",
      position: 0,
      dueAt: new Date(dueAt),
      completedAt: expect.any(Date),
    });
    expect(await service.getDetail(user, "g")).toMatchObject({
      progress: 100,
      status: "active",
      suggestComplete: true,
    });
    const skip = { status: "skipped", note: " " } as const;
    const skipped = await service.updateMilestone(user, "m", skip);
    expect(skipped).toMatchObject({ note: null, completedAt: null });
    expect(skipped.title).toBe(done.title);
    expect(goal.progress).toBe(0);
    await service.removeMilestone(user, "m");
    expect(milestones.delete).toHaveBeenCalledWith({ id: "m" });
    expect(await service.getDetail(user, "g")).toMatchObject({
      milestones: [],
      suggestComplete: false,
    });
  });

  it("带版本更新清理空白，审计故障不丢写，旧版本无法覆盖", async () => {
    const { service, goal, log } = setup();
    log.mockRejectedValueOnce(new Error("audit offline"));
    const result = await service.update(user, "g", {
      expectedVersion: 3,
      title: " 回访 ",
      objective: " 签收 ",
      priority: "high",
      dueAt,
      latestSummary: " ",
    });
    expect(result).toMatchObject({
      title: "回访",
      objective: "签收",
      priority: "high",
      dueAt: new Date(dueAt),
      latestSummary: null,
      version: 4,
    });
    await expect(
      service.update(user, "g", { expectedVersion: 3, latestSummary: "旧稿" }),
    ).rejects.toMatchObject({ errorCode: "GOAL_VERSION_CONFLICT" });
    expect(goal.latestSummary).toBeNull();
    expect(log).toHaveBeenCalledTimes(1);
  });

  it.each([{ title: " " }, { objective: "\t" }, { dueAt: "invalid" }])(
    "非法字段 %j 不写入或审计",
    async (dto) => {
      const { service, goals, log } = setup();
      await expect(service.update(user, "g", dto)).rejects.toMatchObject({
        errorCode: "VALIDATION_FAILED",
      });
      expect(goals.update).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    },
  );

  it("空标题、父目标缺失或里程碑不存在均不得更新进度", async () => {
    const { service, goals, milestones, rows } = setup();
    const edit = () => service.updateMilestone(user, "m", { title: " " });
    await expect(edit()).rejects.toMatchObject({
      errorCode: "VALIDATION_FAILED",
    });
    goals.findOne.mockResolvedValueOnce(null);
    await expect(edit()).rejects.toMatchObject({ errorCode: "GOAL_NOT_FOUND" });
    rows.pop();
    await expect(edit()).rejects.toMatchObject({
      errorCode: "GOAL_MILESTONE_NOT_FOUND",
    });
    expect(milestones.update).not.toHaveBeenCalled();
    expect(goals.update).not.toHaveBeenCalled();
  });

  it("目标过滤排除过期授权，管理员不收窄范围", async () => {
    const { service, goals } = setup();
    const page = { page: 1, pageSize: 10 };
    await expect(
      service.list(user, { ...page, employeeId: "old" }),
    ).rejects.toMatchObject({ errorCode: "GOAL_FORBIDDEN" });
    expect(goals.findAndCount).not.toHaveBeenCalled();
    const where = { employeeId: "e", status: "active" } as const;
    await service.list(user, { ...page, ...where });
    expect(goals.findAndCount.mock.calls[0][0].where).toEqual(where);
    await service.list(admin, page);
    expect(goals.findAndCount.mock.calls[1][0].where).toEqual({});
  });
});
