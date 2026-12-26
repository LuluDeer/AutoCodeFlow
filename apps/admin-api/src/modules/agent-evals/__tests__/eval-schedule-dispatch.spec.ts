import { In, type ObjectLiteral, type Repository } from "typeorm";

import type { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { UserRole } from "../../users/entities/user.entity";
import { EvalCase } from "../entities/eval-case.entity";
import type { EvalCaseResult } from "../entities/eval-case-result.entity";
import { EvalDataset } from "../entities/eval-dataset.entity";
import type { EvalRun } from "../entities/eval-run.entity";
import type { EvalSchedule } from "../entities/eval-schedule.entity";
import type { EvalJudgeService } from "../eval-judge.service";
import { EvalScheduleService } from "../eval-schedule.service";

const now = new Date("2026-01-02T03:00:00Z");
const user = {
  id: 1,
  username: "owner",
  email: "a@b.co",
  role: UserRole.USER,
  isActive: true,
};
const schedule = (id: string): EvalSchedule => ({
  id,
  datasetId: "d",
  cron: "* * * * *",
  enabled: true,
  lastRunAt: null,
  nextRunAt: now,
  createdAt: now,
  updatedAt: now,
});

function repo<T extends ObjectLiteral>() {
  const methods: Partial<jest.Mocked<Repository<T>>> = {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    findAndCount: jest.fn(),
    create: jest.fn().mockImplementation((row: T) => row),
    insert: jest.fn(),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    delete: jest.fn(),
  };
  return methods as jest.Mocked<Repository<T>>;
}

function fixture() {
  const db = {
    schedules: repo<EvalSchedule>(),
    datasets: repo<EvalDataset>(),
    cases: repo<EvalCase>(),
    runs: repo<EvalRun>(),
    results: repo<EvalCaseResult>(),
  };
  const judgeRun: jest.MockedFunction<EvalJudgeService["judgeRun"]> = jest.fn();
  const judge: Pick<EvalJudgeService, "judgeRun"> = { judgeRun };
  const gate = { isLeader: true };
  const service = new EvalScheduleService(
    db.schedules,
    db.datasets,
    db.cases,
    db.runs,
    db.results,
    judge as EvalJudgeService,
    null,
    gate as LeaderGateService,
  );
  const dataset = new EvalDataset();
  Object.assign(dataset, { id: "d", scope: "private", createdByUserId: "1" });
  db.datasets.findOne.mockResolvedValue(dataset);
  return { service, gate, ...db, dataset, judgeRun };
}

describe("评测任务调度", () => {
  it("非 Leader 跳过扫描，成为 Leader 后跳过无落点计划", async () => {
    const { service, gate, schedules } = fixture();
    gate.isLeader = false;
    await service.scheduledTick();
    expect(schedules.find).not.toHaveBeenCalled();
    gate.isLeader = true;
    const paused = { ...schedule("paused"), nextRunAt: null };
    schedules.find.mockResolvedValue([paused]);
    await service.scheduledTick();
    expect(schedules.find).toHaveBeenCalledTimes(1);
    expect(schedules.update).not.toHaveBeenCalled();
  });

  it("认领失败不读取用例，空评测集认领成功只推进落点", async () => {
    const { service, schedules, cases, runs, judgeRun } = fixture();
    schedules.find.mockResolvedValue(
      ["lost", "unknown", "empty"].map(schedule),
    );
    schedules.update
      .mockResolvedValueOnce({ affected: 0, generatedMaps: [], raw: [] })
      .mockResolvedValueOnce({ generatedMaps: [], raw: [] });
    expect(await service.runDue(now)).toBe(1);
    const nextRunAt = new Date(now.getTime() + 60000);
    expect(schedules.update).toHaveBeenLastCalledWith(
      { id: "empty", enabled: true, nextRunAt: now },
      { lastRunAt: now, nextRunAt, updatedAt: now },
    );
    expect(cases.find).toHaveBeenCalledTimes(1);
    expect(runs.insert).not.toHaveBeenCalled();
    expect(judgeRun).not.toHaveBeenCalled();
  });

  it("前一任务评分失败不阻塞下一任务，按原用例建立未判定快照", async () => {
    const { service, schedules, cases, runs, results, judgeRun } = fixture();
    schedules.find.mockResolvedValue([schedule("a"), schedule("b")]);
    const sample = Object.assign(new EvalCase(), {
      id: "c",
      input: "Q",
      weight: 2,
    });
    cases.find.mockResolvedValue([sample]);
    judgeRun.mockRejectedValueOnce(new Error("unavailable"));
    expect(await service.runDue(now)).toBe(1);
    expect(runs.insert).toHaveBeenCalledTimes(2);
    const [[first], [id]] = judgeRun.mock.calls;
    expect(id).not.toEqual(first);
    expect(runs.insert.mock.calls[1][0]).toMatchObject({
      id,
      status: "running",
      mode: "auto",
      settledCases: 0,
      completedAt: null,
    });
    expect(results.insert.mock.calls[1][0]).toMatchObject([
      {
        runId: id,
        caseId: "c",
        inputSnapshot: "Q",
        expectedSnapshot: null,
        rubricSnapshot: null,
        passed: null,
        settledAt: null,
      },
    ]);
  });

  it("停用时改 cron 不排期，重新启用后重算落点；空补丁不写库", async () => {
    const { service, schedules } = fixture();
    const row = { ...schedule("s"), enabled: false, nextRunAt: null };
    schedules.findOne.mockResolvedValue(row);
    await service.update(user, "s", {});
    expect(schedules.update).not.toHaveBeenCalled();
    await service.update(user, "s", { cron: " 0 * * * * " });
    expect(schedules.update).toHaveBeenCalledWith(
      { id: "s" },
      { cron: "0 * * * *", nextRunAt: null, updatedAt: expect.any(Date) },
    );
    schedules.findOne.mockResolvedValueOnce(row).mockResolvedValueOnce(null);
    await expect(
      service.update(user, "s", { enabled: true }),
    ).resolves.toMatchObject({ enabled: true, nextRunAt: expect.any(Date) });
  });

  it("不可见的计划不能列出或删除，管理员可按集分页", async () => {
    const { service, schedules, datasets, dataset } = fixture();
    const page = { page: 2, pageSize: 5 };
    const other = { ...user, id: 2 };
    expect((await service.list(other, page)).items).toEqual([]);
    expect(schedules.findAndCount).not.toHaveBeenCalled();
    await expect(service.remove(other, "s")).rejects.toMatchObject({
      errorCode: "EVAL_AUTOMATION_SCHEDULE_NOT_FOUND",
    });
    schedules.findOne.mockResolvedValue(schedule("s"));
    await expect(service.remove(other, "s")).rejects.toMatchObject({
      errorCode: "AGENT_EVAL_DATASET_NOT_FOUND",
    });
    expect(schedules.delete).not.toHaveBeenCalled();
    datasets.find.mockResolvedValue([dataset, { ...dataset, id: "other" }]);
    schedules.findAndCount.mockResolvedValue([[schedule("s")], 6]);
    const admin = { ...other, role: UserRole.ADMIN };
    const result = await service.list(admin, { ...page, datasetId: "d" });
    expect(result).toMatchObject({ items: [schedule("s")], totalPages: 2 });
    expect(schedules.findAndCount.mock.calls[0][0]).toMatchObject({
      where: { datasetId: In(["d"]) },
      skip: 5,
      take: 5,
    });
    await service.remove(admin, "s");
    expect(schedules.delete).toHaveBeenCalledWith({ id: "s" });
  });
});
