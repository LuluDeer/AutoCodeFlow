import { In, type ObjectLiteral, type Repository } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import { EvalAlert } from "../entities/eval-alert.entity";
import { EvalAlertRule } from "../entities/eval-alert-rule.entity";
import { EvalCaseResult } from "../entities/eval-case-result.entity";
import { EvalDataset } from "../entities/eval-dataset.entity";
import type { EvalJudgeResult } from "../entities/eval-judge-result.entity";
import { EvalRun } from "../entities/eval-run.entity";
import { EvalJudgeService, type EvalJudgeCaller } from "../eval-judge.service";

const user = {
  id: 1,
  username: "owner",
  email: "a@b.co",
  role: UserRole.USER,
  isActive: true,
};
const page = { page: 1, pageSize: 10 };

function repo<T extends ObjectLiteral>() {
  const methods: Partial<jest.Mocked<Repository<T>>> = {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    findAndCount: jest.fn(),
    create: jest.fn().mockImplementation((row: T) => row),
    insert: jest.fn(),
    update: jest.fn(),
  };
  return methods as jest.Mocked<Repository<T>>;
}

function fixture() {
  const db = {
    datasets: repo<EvalDataset>(),
    runs: repo<EvalRun>(),
    cases: repo<EvalCaseResult>(),
    verdicts: repo<EvalJudgeResult>(),
    rules: repo<EvalAlertRule>(),
    alerts: repo<EvalAlert>(),
  };
  const judge: jest.MockedFunction<EvalJudgeCaller["judge"]> = jest.fn();
  const dataset = new EvalDataset(),
    run = new EvalRun();
  Object.assign(dataset, { id: "d", scope: "private", createdByUserId: "1" });
  Object.assign(run, { id: "r", datasetId: "d", status: "running" });
  db.datasets.findOne.mockResolvedValue(dataset);
  db.runs.findOne.mockResolvedValue(run);
  const service = new EvalJudgeService(
    db.datasets,
    db.runs,
    db.cases,
    db.verdicts,
    db.rules,
    db.alerts,
    null,
    { judge },
  );
  return { service, ...db, judge, dataset, run };
}

describe("评测结果与任务状态", () => {
  it("调用失败和缺失评分标准不结算，也不阻止下一条评分", async () => {
    const { service, cases, judge, verdicts, runs } = fixture();
    const sample = new EvalCaseResult();
    Object.assign(sample, { actualOutput: "answer", passed: null, weight: 2 });
    const rows = ["check", null, " check "].map((rubricSnapshot, i) => ({
      ...sample,
      id: String(i),
      rubricSnapshot,
    }));
    cases.find
      .mockResolvedValueOnce(rows)
      .mockResolvedValueOnce([rows[0], rows[1], { ...rows[2], passed: true }]);
    judge
      .mockRejectedValueOnce("timeout")
      .mockResolvedValueOnce('{"passed":true}');
    const result = await service.judgeRunForUser(user, "r");
    expect(result).toMatchObject({
      total: 3,
      judged: 1,
      passed: 1,
      undetermined: 2,
      results: [
        { passed: null, reason: expect.stringContaining("调用失败") },
        { passed: null, reason: expect.stringContaining("缺少评分标准") },
        { passed: true, reason: null, judgeModel: null },
      ],
    });
    expect(judge).toHaveBeenCalledTimes(2);
    expect(judge.mock.calls[1][0]).toMatchObject({
      rubric: "check",
      expectedOutput: null,
    });
    expect(verdicts.insert).toHaveBeenCalledTimes(3);
    expect(cases.update).toHaveBeenCalledTimes(1);
    expect(cases.update.mock.calls[0]).toMatchObject([
      { id: "2", runId: "r" },
      { passed: true, note: null, settledAt: expect.any(Date) },
    ]);
    const patch = runs.update.mock.calls[0][1];
    expect(patch).toMatchObject({ settledCases: 1, passRate: 100 });
    expect(patch).not.toHaveProperty("status");
  });

  it("无结果时不完成任务且通过率为空；取消后禁止重评", async () => {
    const { service, run, runs } = fixture();
    expect((await service.judgeRun("r")).results).toEqual([]);
    expect(runs.update.mock.calls[0][1].passRate).toBeNull();
    expect(runs.update.mock.calls[0][1]).not.toHaveProperty("status");
    run.status = "cancelled";
    await expect(service.judgeRun("r")).rejects.toMatchObject({
      errorCode: "EVAL_AUTOMATION_RUN_NOT_JUDGEABLE",
    });
    expect(runs.update).toHaveBeenCalledTimes(1);
  });

  it("对他人隐藏私有运行；团队运行可见但不可重评", async () => {
    const { service, dataset, runs, cases } = fixture();
    const other = { ...user, id: 2 };
    const missing = { errorCode: "AGENT_EVAL_RUN_NOT_FOUND" };
    runs.findOne.mockResolvedValueOnce(null);
    const judge = (id: string) =>
      expect(service.judgeRunForUser(other, id)).rejects;
    await judge("gone").toMatchObject(missing);
    await judge("r").toMatchObject(missing);
    dataset.scope = "team";
    await judge("r").toMatchObject({ errorCode: "AGENT_EVAL_FORBIDDEN" });
    expect(cases.find).not.toHaveBeenCalled();
  });
});

describe("评测告警", () => {
  const rule = Object.assign(new EvalAlertRule(), {
    id: "rule",
    datasetId: "d",
    window: 2,
    minPassRate: 80,
    enabled: true,
  });

  it("窗口补入当前运行，忽略无效通过率；并发插入只吞唯一冲突", async () => {
    const { service, rules, run, runs, alerts } = fixture();
    run.status = "completed";
    rules.find.mockResolvedValue([rule]);
    runs.find.mockResolvedValue([
      { ...run, id: "old", passRate: NaN },
      { ...run, id: "older", passRate: 100 },
    ]);
    run.passRate = null;
    await expect(service.evaluateAlerts(run)).resolves.toEqual([]);
    expect(alerts.insert).not.toHaveBeenCalled();
    run.passRate = 75;
    alerts.insert
      .mockRejectedValueOnce({ driverError: { code: "23505" } })
      .mockRejectedValueOnce(new Error("write failed"));
    await expect(service.evaluateAlerts(run)).resolves.toEqual([]);
    expect(alerts.insert).toHaveBeenCalledWith(
      expect.objectContaining({ ruleId: "rule", runId: "r", passRate: 75 }),
    );
    await expect(service.evaluateAlerts(run)).rejects.toThrow("write failed");
  });

  it("规则空补丁不写库，更新后若重读为空则返回合并视图", async () => {
    const { service, rules } = fixture();
    const update = service.updateAlertRule.bind(service, user, "rule");
    await expect(update({})).rejects.toMatchObject({
      errorCode: "EVAL_AUTOMATION_ALERT_RULE_NOT_FOUND",
    });
    rules.findOne.mockResolvedValue(rule);
    expect(await update({})).toMatchObject(rule);
    expect(rules.update).not.toHaveBeenCalled();
    rules.findOne.mockResolvedValueOnce(rule).mockResolvedValueOnce(null);
    const patch = { enabled: false, window: 3, minPassRate: 0 };
    expect(await update(patch)).toMatchObject({ ...patch, id: "rule" });
    expect(rules.update).toHaveBeenCalledWith(
      { id: "rule" },
      { ...patch, updatedAt: expect.any(Date) },
    );
  });

  it("只按可见规则查询告警，指定规则不能扩大范围", async () => {
    const { service, datasets, dataset, rules, alerts } = fixture();
    expect((await service.listAlerts(user, page)).total).toBe(0);
    expect(rules.find).toHaveBeenCalledWith({ where: { id: In([]) } });
    datasets.find.mockResolvedValue([dataset]);
    rules.find.mockResolvedValue([rule]);
    await service.listAlerts(user, { ...page, ruleId: "hidden" });
    expect(rules.find).toHaveBeenCalledWith({
      where: { datasetId: In(["d"]) },
    });
    expect(alerts.findAndCount).not.toHaveBeenCalled();
    const filter = { ruleId: "rule", runId: "r" };
    const alert = Object.assign(new EvalAlert(), filter, { passRate: 43 });
    alerts.findAndCount.mockResolvedValue([[alert], 11]);
    const result = await service.listAlerts(
      { ...user, role: UserRole.ADMIN },
      { ...page, page: 2, ...filter },
    );
    expect(result).toMatchObject({ items: [alert], totalPages: 2 });
    expect(alerts.findAndCount.mock.calls[0][0]).toMatchObject({
      where: { ruleId: In(["rule"]), runId: "r" },
      skip: 10,
      take: 10,
    });
  });
});
