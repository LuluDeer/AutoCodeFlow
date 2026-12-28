import { In, LessThanOrEqual, type Repository } from "typeorm";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import type { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import type { RunPreset } from "../entities/run-preset.entity";
import type { RunPresetSchedule as Schedule } from "../entities/run-preset-schedule.entity";
import { RunPresetScheduleService } from "../run-preset-schedule.service";
import type { RunPresetsService } from "../run-presets.service";

const owner: AuthUser = {
  id: 7,
  username: "alice",
  email: "",
  role: UserRole.USER,
  isActive: true,
};
const now = new Date("2026-01-05T10:00:30Z");
const next = new Date("2026-01-05T10:01:00Z");
const input = { presetId: "p", cronExpression: "* * * * *" };
const where = { id: "timer", presetId: "p" };

function fixture() {
  const preset: Partial<RunPreset> = {
    id: "p",
    ownerUserId: owner.id,
    visibility: "team",
  };
  const row: Schedule = {
    ...input,
    id: "timer",
    enabled: true,
    nextRunAt: now,
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    createdBy: "user:7",
    createdAt: now,
    updatedAt: now,
  };
  const claim = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const repo: Partial<Repository<Schedule>> = {
    find: jest.fn().mockResolvedValue([row]),
    findOne: jest.fn().mockResolvedValue(row),
    create: jest
      .fn()
      .mockImplementation((data: Partial<Schedule>) => ({ ...row, ...data })),
    save: jest.fn().mockImplementation(async (data: Schedule) => data),
    update: jest
      .fn()
      .mockImplementation((key: { id: string }, patch: Partial<Schedule>) => {
        if (key.id === row.id) Object.assign(row, patch);
        return { affected: 1 };
      }),
    delete: jest.fn(),
    createQueryBuilder: jest.fn().mockReturnValue(claim),
  };
  const presets: Pick<Repository<RunPreset>, "find" | "findOne"> = {
    find: jest.fn().mockResolvedValue([preset]),
    findOne: jest.fn().mockResolvedValue(preset),
  };
  const runner: Pick<RunPresetsService, "getVisible" | "runById"> = {
    getVisible: jest.fn().mockResolvedValue(preset),
    runById: jest.fn(),
  };
  const gate = { isLeader: true };
  const audit: Pick<AuditService, "log"> = { log: jest.fn() };
  const service = new RunPresetScheduleService(
    repo as Repository<Schedule>,
    presets as Repository<RunPreset>,
    runner as RunPresetsService,
    audit as AuditService,
    gate as LeaderGateService,
  );
  return { service, repo, runner, audit, presets, row, claim, gate };
}

describe("RunPresetScheduleService", () => {
  beforeEach(() => void jest.useFakeTimers({ now }));
  afterEach(() => void jest.useRealTimers());

  it("按可见预设过滤；指定预设时先校验可见性", async () => {
    const { service, repo, presets, runner, row } = fixture();
    row.lastRunAt = now;
    const result = await service.list(owner, {});
    expect(presets.find).toHaveBeenCalledWith({
      where: [{ visibility: "team" }, { ownerUserId: 7 }],
    });
    expect(repo.find).toHaveBeenCalledWith({
      where: { presetId: In(["p"]) },
      order: { nextRunAt: "ASC" },
    });
    expect(result.items[0].lastRunAt).toBe(now.toISOString());
    await service.list(owner, { presetId: "p" });
    expect(runner.getVisible).toHaveBeenCalledWith(owner, "p");
    expect(presets.find).toHaveBeenCalledTimes(1);
  });

  it("默认启用并计算下一分钟，禁用创建不登记落点", async () => {
    const { service, repo, audit } = fixture();
    jest.mocked(audit.log).mockRejectedValueOnce(new Error("offline"));
    const dto = { ...input, cronExpression: " * * * * * " };
    const saved = await service.create(owner, dto);
    const expected = { ...input, nextRunAt: next, createdBy: "user:7" };
    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining(expected));
    expect(saved.nextRunAt).toBe(next.toISOString());
    const paused = await service.create(owner, { ...input, enabled: false });
    expect(paused.nextRunAt).toBeNull();
    expect(audit.log).toHaveBeenCalledTimes(2);
  });

  it("非法 cron，越权与缺失均不得写入", async () => {
    const { service, repo, audit } = fixture();
    const dto = { ...input, cronExpression: "invalid" };
    await expect(service.create(owner, dto)).rejects.toMatchObject({
      errorCode: "RUN_PRESET_INVALID_PARAMS",
    });
    await expect(
      service.toggle({ ...owner, id: 9 }, "timer"),
    ).rejects.toMatchObject({ status: 403 });
    jest.mocked(repo.findOne).mockResolvedValueOnce(null);
    await expect(service.remove(owner, "gone")).rejects.toMatchObject({
      status: 404,
    });
    expect(repo.save).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.delete).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("改周期、停用与重启重算落点；管理员可删除团队计划", async () => {
    const { service, repo } = fixture();
    const cronExpression = "*/5 * * * *";
    const updated = await service.update(owner, "timer", { cronExpression });
    expect(updated.nextRunAt).toBe("2026-01-05T10:05:00.000Z");
    const paused = await service.update(owner, "timer", { enabled: false });
    expect(paused).toMatchObject({ cronExpression, nextRunAt: null });
    const resumed = await service.toggle(owner, "timer");
    expect(resumed.nextRunAt).toBe(updated.nextRunAt);
    expect((await service.toggle(owner, "timer")).nextRunAt).toBeNull();
    await service.remove({ ...owner, id: 8, role: UserRole.ADMIN }, "timer");
    expect(repo.delete).toHaveBeenCalledWith(where);
  });

  it("非 leader 不扫描，leader 认领落空不派发或写回", async () => {
    const { service, gate, claim, repo, runner } = fixture();
    gate.isLeader = false;
    await service.scanDue();
    expect(repo.find).not.toHaveBeenCalled();
    gate.isLeader = true;
    claim.execute.mockResolvedValueOnce({ affected: 0 });
    await service.scanDue();
    expect(repo.find).toHaveBeenCalledWith({
      where: { enabled: true, nextRunAt: LessThanOrEqual(now) },
      order: { nextRunAt: "ASC" },
      take: 50,
    });
    expect(claim.where).toHaveBeenCalledWith('"id" = :id', { id: "timer" });
    expect(claim.andWhere).toHaveBeenCalledWith('"enabled" = true');
    expect(claim.andWhere).toHaveBeenCalledWith('"nextRunAt" <= now()');
    expect(runner.runById).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("无落点时跳过，预设消失时记失败，两者均不派发", async () => {
    const { service, repo, row, presets, runner, claim } = fixture();
    jest
      .mocked(repo.find)
      .mockResolvedValueOnce([{ ...row, id: "bad", cronExpression: "" }, row]);
    jest.mocked(presets.findOne).mockResolvedValueOnce(null);
    await service.scanDueBody(now);
    expect(claim.execute).toHaveBeenCalledTimes(1);
    expect(repo.update).toHaveBeenCalledWith(
      { id: "bad", enabled: true },
      { lastStatus: "skipped", nextRunAt: null, lastRunAt: now },
    );
    expect(repo.update).toHaveBeenCalledWith(where, {
      lastStatus: "failed",
      lastError: "目标预设不存在",
    });
    expect(runner.runById).not.toHaveBeenCalled();
  });

  it("先推进落点，截断失败信息，同轮继续按预设属主派发", async () => {
    const { service, repo, runner, claim, row } = fixture();
    jest
      .mocked(repo.find)
      .mockResolvedValueOnce([row, { ...row, id: "second" }]);
    jest
      .mocked(runner.runById)
      .mockRejectedValueOnce(new Error("x".repeat(501)));
    await service.scanDueBody(now);
    expect(claim.set).toHaveBeenCalledWith({
      nextRunAt: next,
      lastRunAt: now,
      lastError: null,
    });
    expect(claim.execute.mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(runner.runById).mock.invocationCallOrder[0],
    );
    expect(repo.update).toHaveBeenCalledWith(where, {
      lastStatus: "failed",
      lastError: "x".repeat(500),
    });
    expect(runner.runById).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: 7, role: UserRole.USER }),
      "p",
      {},
    );
    expect(repo.update).toHaveBeenLastCalledWith(
      { ...where, id: "second" },
      { lastStatus: "triggered", lastError: null },
    );
  });
});
