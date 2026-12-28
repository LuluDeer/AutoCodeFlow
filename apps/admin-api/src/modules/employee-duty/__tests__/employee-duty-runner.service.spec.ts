import { getQueueToken } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import { AgentSessionService } from "../../agent/runtime/agent-session.service";
import { AGENT_QUEUE_NAME } from "../../agent/runtime/agent.processor";
import { EmployeeDutyRunnerService as Runner } from "../employee-duty-runner.service";
import { EmployeeDutyCharter as Charter } from "../entities/employee-duty-charter.entity";
import { EmployeeDutyRun as Run } from "../entities/employee-duty-run.entity";

const at = (minute = 0) => new Date(Date.UTC(2026, 0, 1, 12, minute));
const skill = {
  actionType: "run_skill",
  target: { skillKey: " check " },
} as const;

function setup(overrides: Partial<Charter> = {}, minimal = false) {
  const charter: Charter = Object.assign(new Charter(), {
    id: "c1",
    employeeId: "e1",
    name: "巡检",
    enabled: true,
    createdBy: 7,
    intervalMinutes: 30,
    cooldownMinutes: 5,
    maxRunsPerHour: 10,
    scopeType: "global_readonly",
    scopeRef: null,
    lastRunAt: null,
    actionConfig: { actionType: "notify" },
    ...overrides,
  });
  const charters = [charter];
  const byId = (id: string) => charters.find((c) => c.id === id);
  const find = jest.fn(async () => charters.filter((c) => c.enabled));
  const findOne = jest.fn(async ({ where }: { where: { id: string } }) =>
    byId(where.id),
  );
  const employees = jest.fn().mockResolvedValue([{ id: "e1" }]);
  const scan = jest.fn().mockResolvedValue([{ id: "a" }, { id: "b" }]);
  const lookup = jest
    .fn()
    .mockResolvedValue([{ key: "check", label: "检查", enabled: true }]);
  const runs: Run[] = [];
  const update = jest.fn(
    ({ id, status }: Partial<Run>, patch: Partial<Run>) => {
      const row = runs.find((r) => r.id === id && r.status === status);
      if (row) Object.assign(row, patch);
    },
  );
  const ledger = {
    update,
    findOne: ({ where: { id, dedupeKey } }: { where: Partial<Run> }) =>
      runs.find((r) => (id ? r.id === id : r.dedupeKey === dedupeKey)),
  };
  // 只模拟冷却条件、账本唯一键与终态写入；扫描和能力查询单独记录绑定参数。
  const query = jest.fn(async (sql: string, args: string[]) => {
    const [id, time, cutoff] = args;
    if (sql.includes('UPDATE "employee_duty_charters"')) {
      const row = byId(id);
      if (!row?.enabled || (row.lastRunAt && row.lastRunAt >= new Date(cutoff)))
        return [[], 0];
      row.lastRunAt = new Date(time);
      return [[{ id }], 1];
    }
    if (sql.includes('FROM "employee_duty_runs"')) {
      return runs.filter(
        (r) =>
          r.charterId === id && r.finishedAt && r.finishedAt >= new Date(time),
      );
    }
    if (sql.includes('INSERT INTO "employee_duty_runs"')) {
      const [charterId, status, triggerSource, dedupeKey, summary, start] =
        sql.includes("'running'")
          ? [id, "running", args[1], args[2], null, args[3]]
          : args;
      if (runs.some((r) => r.dedupeKey === dedupeKey)) return [];
      const row = Object.assign(new Run(), {
        id: `run-${runs.length}`,
        charterId,
        status,
        triggerSource,
        dedupeKey,
        summary,
        startedAt: new Date(start!),
        finishedAt: status === "running" ? null : new Date(start!),
        matchedCount: 0,
        unitUsage: 0,
      });
      runs.push(row);
      return [row];
    }
    if (sql.includes("FROM work_item")) return scan(sql, args);
    if (sql.includes('FROM "capabilities"')) return lookup(...args);
    throw new Error(`unexpected query: ${sql}`);
  });
  const create = jest
    .fn()
    .mockResolvedValue({ row: { id: "w1" }, deduped: false });
  const notify = jest.fn();
  const getCurrent = jest.fn().mockResolvedValue([]);
  const session = jest.fn().mockResolvedValue({ id: "s1" });
  const add = jest.fn();
  const leader = { isLeader: true };
  const providers = new Map<unknown, unknown>([
    [AgentSessionService, { create: session }],
    [getQueueToken(AGENT_QUEUE_NAME), { add }],
  ]);
  const db = { query, getRepository: () => ({ find: employees }) };
  const ref = { get: (key: unknown) => providers.get(key) };
  const extras = [{ create }, { create: notify }, { getCurrent }, leader, ref];
  const deps = [{ find, findOne }, ledger, db, ...(minimal ? [] : extras)];
  const runner = new Runner(
    ...(deps as unknown as ConstructorParameters<typeof Runner>),
  );
  const run = (source: "manual" | "cron" = "manual", minute = 0) =>
    runner.runCharter(charter.id, source, null, at(minute));
  const repos = {
    charter,
    charters,
    runs,
    find,
    findOne,
    employees,
    query,
    update,
  };
  const actions = { scan, lookup, create, notify, getCurrent, session, add };
  return { runner, run, ...repos, ...actions, leader, providers };
}

describe("EmployeeDutyRunnerService", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("非 leader 不扫描，失败节拍由异常闸隔离，空轮次不查员工", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});
    const f = setup({ enabled: false });
    f.leader.isLeader = false;
    await f.runner.tick();
    expect(f.find).not.toHaveBeenCalled();
    f.leader.isLeader = true;
    f.find.mockRejectedValueOnce(new Error("offline"));
    await f.runner.tick();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("employeeDuty.tick"),
    );
    await f.runner.tick();
    expect(f.find).toHaveBeenCalledTimes(2);
    expect(f.employees).not.toHaveBeenCalled();
  });

  it("只运行已发布且到期的职责，单本错误不阻断后续认领", async () => {
    const f = setup();
    f.charters.push(
      { ...f.charter, id: "archived", employeeId: "e2" },
      { ...f.charter, id: "recent", lastRunAt: at(-29) },
      { ...f.charter, id: "due", lastRunAt: at(-30) },
    );
    f.findOne.mockRejectedValueOnce(new Error("busy"));
    await f.runner.scanDueCharters(at());
    expect(f.employees.mock.calls[0][0].where.status).toBe("published");
    const ids = f.findOne.mock.calls.map(([v]) => v.where.id);
    expect(ids).toEqual(["c1", "due"]);
    expect(f.runs).toMatchObject([
      { charterId: "due", status: "succeeded", triggerSource: "cron" },
    ]);
  });

  it("员工查询及漏跑补记失败仍推进本轮冷却并巡检", async () => {
    const f = setup({ lastRunAt: at(-60) });
    f.employees.mockRejectedValueOnce("unavailable");
    f.query.mockRejectedValueOnce(new Error("backfill failed"));
    await f.runner.scanDueCharters(at());
    expect(f.query.mock.calls[0][0]).toContain("'missed'");
    expect(f.charter.lastRunAt).toEqual(at());
    expect(f.notify).toHaveBeenCalledTimes(1);
  });

  it("不存在抛领域错误，停用直接短路，均不写入", async () => {
    const f = setup({ enabled: false });
    await expect(
      f.runner.runCharter("missing", "manual"),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_DUTY_CHARTER_NOT_FOUND" });
    expect(await f.run()).toEqual({ claimed: false, run: null });
    expect(f.query).not.toHaveBeenCalled();
  });

  it("冷却中的 cron 按窗口合并跳过行，手动跳过独立记录", async () => {
    const f = setup({ lastRunAt: at(-1) });
    const first = await f.run("cron");
    expect(await f.run("cron", 1)).toEqual(first);
    await f.run();
    const skip = "skipped_cooldown";
    expect(f.runs.map((r) => r.status)).toEqual([skip, skip]);
    expect(f.runs[0].dedupeKey).toMatch(/^c1:skipped_cooldown:/);
    expect(f.runs[1].dedupeKey).toMatch(/^c1:skip:/);
    expect(f.charter.lastRunAt).toEqual(at(-1));
    expect(f.scan).not.toHaveBeenCalled();
  });

  it.each([
    { limit: { maxRunsPerHour: 1 }, reason: "次数" },
    { limit: { budgetQuotaLimit: 2 }, reason: "配额单位" },
  ])("达到每小时$reason上限后不重复扫描或投递", async ({ limit, reason }) => {
    const f = setup(limit);
    await f.run();
    f.runs[0].finishedAt = at();
    await f.run("manual", 6);
    await f.run("manual", 12);
    expect(f.runs).toMatchObject([
      { status: "succeeded", unitUsage: 2 },
      { status: "skipped_budget", unitUsage: 0 },
    ]);
    expect(f.runs[1].summary).toContain(reason);
    expect(f.scan).toHaveBeenCalledTimes(1);
    expect(f.notify).toHaveBeenCalledTimes(1);
  });

  it("同周期再次认领复用既有行，手动触发不复用 cron 键", async () => {
    const f = setup();
    const first = await f.run("cron");
    expect(first.claimed).toBe(true);
    expect(await f.run("cron", 6)).toEqual({ claimed: false, run: first.run });
    expect(f.notify).toHaveBeenCalledTimes(1);
    const [where, patch] = f.update.mock.calls[0];
    expect(where).toEqual({ id: "run-0", status: "running" });
    expect(patch).toMatchObject({ status: "succeeded", matchedCount: 2 });
    expect(patch.finishedAt).toBeInstanceOf(Date);
    await f.run("manual", 12);
    expect(f.runs).toHaveLength(2);
    expect(f.runs[1].dedupeKey).toMatch(/^c1:manual:/);
  });

  it("限定员工、未关闭状态、项目和非空关键词；零命中不投递", async () => {
    const f = setup({
      scopeType: "project",
      scopeRef: "p1",
      triggerConditions: { keywords: [" ", "%bug%"] },
    });
    f.scan.mockResolvedValueOnce([]);
    await f.run();
    const open = ["created", "assigned", "running", "blocked", "escalated"];
    const [sql, args] = f.scan.mock.calls[0];
    expect(sql).toContain("ILIKE ANY($8)");
    expect(args).toEqual(["e1", ...open, "p1", ["%bug%"]]);
    expect(f.runs).toMatchObject([
      { status: "succeeded", unitUsage: 0, matchedCount: 0 },
    ]);
    expect(f.notify).not.toHaveBeenCalled();
  });

  it("指定用户优先于值班人，模板和账本关联写入通知", async () => {
    const f = setup({
      actionConfig: {
        actionType: "notify",
        target: { userId: 8 },
        template: { title: "告警", summary: "请处理" },
      },
    });
    await f.run();
    expect(f.getCurrent).not.toHaveBeenCalled();
    expect(f.notify.mock.calls[0][0]).toMatchObject({
      userId: 8,
      severity: "warning",
      kind: "employee_duty.charter",
      summary: "告警：请处理",
      payload: { runId: "run-0", charterId: "c1", matchedCount: 2 },
    });
  });

  it("指定排班取首个有效用户，查询失败回退创建人", async () => {
    const f = setup({
      actionConfig: {
        actionType: "notify",
        target: { oncallScheduleId: "schedule" },
      },
    });
    f.getCurrent
      .mockResolvedValueOnce([{ userId: null }, { userId: 9 }])
      .mockRejectedValueOnce(new Error("offline"));
    await f.run();
    await f.run("manual", 6);
    expect(f.getCurrent).toHaveBeenCalledWith("schedule");
    expect(f.notify.mock.calls.map(([n]) => n.userId)).toEqual([9, 7]);
  });

  it.each([false, true])(
    "无接收人或通知服务不扣费：裁剪装配=%s",
    async (minimal) => {
      const f = setup({ createdBy: minimal ? 7 : null }, minimal);
      f.getCurrent.mockResolvedValue(null);
      await f.run();
      expect(f.runs[0]).toMatchObject({ unitUsage: 0, status: "succeeded" });
      expect(f.runs[0].summary).toContain("未投递");
      expect(f.notify).not.toHaveBeenCalled();
    },
  );

  it("同一周期的独立手动巡检使用同一个工作项键，区分新建和去重", async () => {
    jest.spyOn(Date, "now").mockReturnValue(at().getTime());
    const f = setup({ actionConfig: { actionType: "create_work_item" } });
    await f.run();
    f.create.mockResolvedValueOnce({ row: { id: "w1" }, deduped: true });
    await f.run("manual", 6);
    const bucket = at().getTime() / 1800000;
    const work = {
      employeeId: "e1",
      source: "trigger",
      dedupeKey: `duty-c1-${bucket}`,
      externalRef: `duty:c1:${bucket}`,
    };
    expect(f.create.mock.calls).toMatchObject(
      f.runs.map(({ id }) => [
        { ...work, acceptanceCriteria: { runId: id, matchedCount: 2 } },
      ]),
    );
    expect(f.runs.map((r) => r.summary)).toEqual([
      "已创建工作项 w1",
      "工作项已存在（幂等命中 w1）",
    ]);
  });

  it("校验技能后绑定受限会话，队列 job 和会话同 ID，按次计费", async () => {
    const f = setup({
      actionConfig: {
        ...skill,
        template: { summary: " 复查 " },
        params: { limit: 2 },
      },
    });
    await f.run("cron");
    expect(f.lookup).toHaveBeenCalledWith("check");
    const session = f.session.mock.calls[0][0];
    expect(session).toMatchObject({
      kind: "ops_watch",
      createdBy: "system:employee_duty",
      triggerSource: "cron:employee_duty",
      context: {
        employeeId: "e1",
        charterId: "c1",
        runId: "run-0",
        skillKey: "check",
        instruction: "复查",
        params: { limit: 2 },
      },
    });
    expect(session.scope).toEqual({});
    expect(f.add).toHaveBeenCalledWith(
      "run",
      { sessionId: "s1", reason: "duty:c1:check" },
      { jobId: "s1", attempts: 1 },
    );
    expect(f.runs).toMatchObject([
      { status: "succeeded", matchedCount: 2, unitUsage: 1 },
    ]);
  });

  it("技能回退到职责引用，超大参数不入会话，入队异常压平截断后落失败", async () => {
    const params = { text: "x".repeat(8200) };
    const f = setup({
      scopeType: "skill",
      scopeRef: " check ",
      actionConfig: { actionType: "run_skill", params },
    });
    f.add.mockRejectedValueOnce(new Error(" queue\n  " + "x".repeat(600)));
    await f.run();
    expect(f.lookup).toHaveBeenCalledWith("check");
    expect(f.session.mock.calls[0][0].context.params).toEqual({
      _truncated: true,
      originalLength: JSON.stringify(params).length,
    });
    expect(f.runs).toMatchObject([
      {
        status: "failed",
        error: `queue ${"x".repeat(494)}…`,
        unitUsage: 0,
        summary: null,
      },
    ]);
  });

  const unsupported = "该动作类型暂未开放";
  const unavailable = "技能不存在或已停用";
  const noTarget = { actionType: "run_skill" } as const;
  const work = { actionType: "create_work_item" } as const;
  type NegativeCase = [
    string,
    Charter["actionConfig"] | undefined,
    boolean,
    string,
  ];
  it.each<NegativeCase>([
    ["技能不存在", skill, false, unavailable],
    ["技能停用", skill, false, unavailable],
    ["缺队列", skill, false, unsupported],
    ["缺执行载体", skill, true, unsupported],
    ["缺目标", noTarget, false, "run_skill 动作必须配置技能目标"],
    ["缺工作项服务", work, true, unsupported],
    ["空配置", undefined, false, unsupported],
  ])("%s 不创建会话或投递", async (reason, actionConfig, minimal, error) => {
    const f = setup({ actionConfig }, minimal);
    if (reason === "技能不存在") f.lookup.mockResolvedValue([]);
    if (reason === "技能停用") f.lookup.mockResolvedValue([{ enabled: false }]);
    if (reason === "缺队列")
      f.providers.delete(getQueueToken(AGENT_QUEUE_NAME));
    await f.run();
    expect(f.runs).toMatchObject([{ status: "failed", error, unitUsage: 0 }]);
    expect(f.session).not.toHaveBeenCalled();
    expect(f.add).not.toHaveBeenCalled();
  });
});
