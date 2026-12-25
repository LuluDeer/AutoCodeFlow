import { FindOperator } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { EvalJudgeService, parseEvalJudgeOutput } from "../eval-judge.service";
import { EvalScheduleService } from "../eval-schedule.service";
import { EvalAlert } from "../entities/eval-alert.entity";
import { EvalAlertRule } from "../entities/eval-alert-rule.entity";
import { EvalCase } from "../entities/eval-case.entity";
import { EvalCaseResult } from "../entities/eval-case-result.entity";
import { EvalDataset } from "../entities/eval-dataset.entity";
import { EvalJudgeResult } from "../entities/eval-judge-result.entity";
import { EvalRun } from "../entities/eval-run.entity";
import { EvalSchedule } from "../entities/eval-schedule.entity";

const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const DATASET_ID = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "22222222-2222-4222-8222-222222222222";
const CASE_1_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CASE_2_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RULE_ID = "33333333-3333-4333-8333-333333333333";
const SCHEDULE_ID = "44444444-4444-4444-8444-444444444444";
const BASE = new Date("2026-12-25T08:00:00Z");

const matchField = (expected: unknown, actual: unknown): boolean => {
  if (expected instanceof FindOperator) {
    if (expected.type === "in") {
      return (expected.value as unknown[]).includes(actual);
    }
    if (expected.type === "isNull")
      return actual === null || actual === undefined;
    return actual === expected.value;
  }
  return actual === expected;
};

const matchWhere = (
  where: Record<string, unknown> | undefined,
  row: Record<string, unknown>,
): boolean => {
  if (!where) return true;
  return Object.entries(where).every(([key, expected]) =>
    matchField(expected, row[key]),
  );
};

const matchAny = (
  where: Record<string, unknown> | Record<string, unknown>[] | undefined,
  row: Record<string, unknown>,
): boolean => {
  if (!where) return true;
  return Array.isArray(where)
    ? where.some((branch) => matchWhere(branch, row))
    : matchWhere(where, row);
};

function sortRows<T extends Record<string, any>>(
  rows: T[],
  order?: Record<string, "ASC" | "DESC">,
): T[] {
  if (!order) return rows;
  const keys = Object.keys(order);
  return [...rows].sort((a, b) => {
    for (const key of keys) {
      const dir = order[key] === "DESC" ? -1 : 1;
      const av = a[key];
      const bv = b[key];
      if (av === bv) continue;
      if (av === null || av === undefined) return 1 * dir;
      if (bv === null || bv === undefined) return -1 * dir;
      const cmp =
        av instanceof Date && bv instanceof Date
          ? av.getTime() - bv.getTime()
          : av < bv
            ? -1
            : 1;
      if (cmp !== 0) return cmp * dir;
    }
    return 0;
  });
}

interface RepoOptions {
  uniqueKeys?: string[][];
}

function makeRepo<T extends Record<string, any>>(
  seed: T[] = [],
  options: RepoOptions = {},
) {
  const rows: T[] = seed.map((row) => ({ ...row }));
  const uniqueKeys = options.uniqueKeys ?? [];

  const assertUnique = (candidate: T, skipRow?: T): void => {
    for (const key of uniqueKeys) {
      const clash = rows.some(
        (row) =>
          row !== skipRow &&
          key.every((field) => row[field] === candidate[field]),
      );
      if (clash) {
        throw Object.assign(new Error("duplicate key"), {
          code: "23505",
          constraint: key.join("_"),
        });
      }
    }
  };

  const filtered = (where?: unknown): T[] =>
    rows.filter((row) =>
      matchAny(
        where as
          Record<string, unknown> | Record<string, unknown>[] | undefined,
        row as unknown as Record<string, unknown>,
      ),
    );

  return {
    rows,
    find: jest.fn(
      async (opts?: {
        where?: unknown;
        order?: Record<string, "ASC" | "DESC">;
        skip?: number;
        take?: number;
      }) => {
        const list = sortRows(filtered(opts?.where), opts?.order);
        const start = opts?.skip ?? 0;
        const end = opts?.take !== undefined ? start + opts.take : undefined;
        return list.slice(start, end).map((row) => ({ ...row }));
      },
    ),
    findAndCount: jest.fn(
      async (opts?: {
        where?: unknown;
        order?: Record<string, "ASC" | "DESC">;
        skip?: number;
        take?: number;
      }) => {
        const list = filtered(opts?.where);
        const sorted = sortRows(list, opts?.order);
        const start = opts?.skip ?? 0;
        const end = opts?.take !== undefined ? start + opts.take : undefined;
        return [
          sorted.slice(start, end).map((row) => ({ ...row })),
          list.length,
        ] as const;
      },
    ),
    findOne: jest.fn(
      async (opts?: {
        where?: unknown;
        order?: Record<string, "ASC" | "DESC">;
      }) => {
        const list = sortRows(filtered(opts?.where), opts?.order);
        return list.length > 0 ? { ...list[0] } : null;
      },
    ),
    count: jest.fn(
      async (opts?: { where?: unknown }) => filtered(opts?.where).length,
    ),
    create: jest.fn((data: Partial<T>) => ({ ...data }) as T),
    insert: jest.fn(async (input: T | T[]) => {
      const incoming = Array.isArray(input) ? input : [input];
      for (const item of incoming) {
        assertUnique(item);
        rows.push({ ...item });
      }
      return { identifiers: incoming.map((item) => ({ id: item.id })) };
    }),
    update: jest.fn(
      async (criteria: Record<string, unknown>, patch: Partial<T>) => {
        const targets = filtered(criteria);
        for (const row of targets) {
          assertUnique({ ...row, ...patch } as T, row);
        }
        for (const row of targets) Object.assign(row, patch);
        return { affected: targets.length };
      },
    ),
    delete: jest.fn(async (criteria: Record<string, unknown>) => {
      const before = rows.length;
      const targets = new Set(filtered(criteria));
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (targets.has(rows[i])) rows.splice(i, 1);
      }
      return { affected: before - rows.length };
    }),
  };
}

function makeDataset(overrides: Partial<EvalDataset> = {}): EvalDataset {
  return {
    id: DATASET_ID,
    name: "评测集",
    description: null,
    scope: "team",
    createdByUserId: String(ALICE.id),
    createdAt: BASE,
    updatedAt: BASE,
    ...overrides,
  };
}

function makeCase(overrides: Partial<EvalCase> = {}): EvalCase {
  return {
    id: CASE_1_ID,
    datasetId: DATASET_ID,
    input: "输入",
    expectedOutput: null,
    rubric: "评分标准",
    weight: 1,
    orderIndex: 0,
    createdAt: BASE,
    updatedAt: BASE,
    ...overrides,
  };
}

function makeRun(overrides: Partial<EvalRun> = {}): EvalRun {
  return {
    id: RUN_ID,
    datasetId: DATASET_ID,
    status: "running",
    mode: "manual",
    totalCases: 2,
    settledCases: 0,
    passedCases: 0,
    failedCases: 0,
    passRate: null,
    note: null,
    createdByUserId: String(ALICE.id),
    startedAt: BASE,
    completedAt: null,
    createdAt: BASE,
    updatedAt: BASE,
    ...overrides,
  };
}

function makeCaseResult(
  overrides: Partial<EvalCaseResult> = {},
): EvalCaseResult {
  return {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    runId: RUN_ID,
    caseId: CASE_1_ID,
    inputSnapshot: "输入",
    expectedSnapshot: null,
    rubricSnapshot: "评分标准",
    weight: 1,
    actualOutput: "实际输出",
    passed: null,
    score: null,
    note: null,
    settledAt: null,
    createdAt: BASE,
    updatedAt: BASE,
    ...overrides,
  };
}

function makeRule(overrides: Partial<EvalAlertRule> = {}): EvalAlertRule {
  return {
    id: RULE_ID,
    datasetId: DATASET_ID,
    minPassRate: 80,
    window: 1,
    enabled: true,
    createdAt: BASE,
    updatedAt: BASE,
    ...overrides,
  };
}

interface JudgeSeed {
  datasets?: EvalDataset[];
  runs?: EvalRun[];
  results?: EvalCaseResult[];
  judgeResults?: EvalJudgeResult[];
  rules?: EvalAlertRule[];
  alerts?: EvalAlert[];
  caller?: { judge: jest.Mock } | null;
}

function makeJudgeHarness(seed: JudgeSeed = {}) {
  const datasetRepo = makeRepo<EvalDataset>(seed.datasets ?? [makeDataset()]);
  const runRepo = makeRepo<EvalRun>(seed.runs ?? []);
  const resultRepo = makeRepo<EvalCaseResult>(seed.results ?? [], {
    uniqueKeys: [["runId", "caseId"]],
  });
  const judgeResultRepo = makeRepo<EvalJudgeResult>(seed.judgeResults ?? [], {
    uniqueKeys: [["caseResultId"]],
  });
  const ruleRepo = makeRepo<EvalAlertRule>(seed.rules ?? []);
  const alertRepo = makeRepo<EvalAlert>(seed.alerts ?? [], {
    uniqueKeys: [["ruleId", "runId"]],
  });
  const audit = { log: jest.fn(async () => ({ ok: true })) };
  const service = new EvalJudgeService(
    datasetRepo as never,
    runRepo as never,
    resultRepo as never,
    judgeResultRepo as never,
    ruleRepo as never,
    alertRepo as never,
    audit as never,
    (seed.caller ?? null) as never,
  );
  return {
    service,
    datasetRepo,
    runRepo,
    resultRepo,
    judgeResultRepo,
    ruleRepo,
    alertRepo,
    audit,
  };
}

describe("EvalJudgeService.judgeCase / parseEvalJudgeOutput", () => {
  it("解析合法 JSON：passed/reason/evidenceQuote 逐字取模型输出", async () => {
    const caller = {
      judge: jest.fn(async () => ({
        content: JSON.stringify({
          passed: true,
          reason: "答案正确",
          evidenceQuote: "42",
        }),
        model: "judge-model-v1",
      })),
    };
    const { service } = makeJudgeHarness({ caller });
    const verdict = await service.judgeCase(
      makeCaseResult({ actualOutput: "答案是 42" }),
      "答对得 1 分",
    );
    expect(verdict.passed).toBe(true);
    expect(verdict.reason).toBe("答案正确");
    expect(verdict.evidenceQuote).toBe("42");
    expect(verdict.judgeModel).toBe("judge-model-v1");
    expect(verdict.source).toBe("llm_judge");
    expect(caller.judge).toHaveBeenCalledWith(
      expect.objectContaining({
        caseResultId: expect.any(String),
        rubric: "答对得 1 分",
        actualOutput: "答案是 42",
      }),
    );
  });

  it("兼容 markdown 代码块包裹的 JSON", () => {
    const parsed = parseEvalJudgeOutput(
      '判定如下：\n```json\n{"passed": false, "reason": "不对", "evidenceQuote": "错误"}\n```',
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.passed).toBe(false);
    expect(parsed.evidenceQuote).toBe("错误");
  });

  it("解析失败降级 passed:null：不把非法文本当通过，也不编造证据", async () => {
    const caller = {
      judge: jest.fn(async () => ({ content: "我觉得大概是通过了吧" })),
    };
    const { service } = makeJudgeHarness({ caller });
    const verdict = await service.judgeCase(makeCaseResult(), "评分标准");
    expect(verdict.passed).toBeNull();
    expect(verdict.evidenceQuote).toBeNull();
    expect(verdict.reason).toContain("无法解析");
    expect(verdict.passed).not.toBe(true);
    expect(verdict.passed).not.toBe(false);
  });

  it("passed 不是 JSON boolean 同样判解析失败", () => {
    expect(parseEvalJudgeOutput('{"passed":"true"}').passed).toBeNull();
    expect(parseEvalJudgeOutput("null").ok).toBe(false);
    expect(parseEvalJudgeOutput("").ok).toBe(false);
  });

  it("无 caller / 无 rubric / 无实际输出 均 passed:null 不编造", async () => {
    const noCaller = makeJudgeHarness().service;
    const a = await noCaller.judgeCase(makeCaseResult(), "评分标准");
    expect(a.passed).toBeNull();
    expect(a.reason).toContain("未配置");

    const caller = {
      judge: jest.fn(async () => ({
        content: '{"passed": true, "reason": "ok", "evidenceQuote": "x"}',
      })),
    };
    const { service } = makeJudgeHarness({ caller });
    expect((await service.judgeCase(makeCaseResult(), "")).passed).toBeNull();
    expect(
      (
        await service.judgeCase(
          makeCaseResult({ actualOutput: null }),
          "rubric",
        )
      ).passed,
    ).toBeNull();
    expect(caller.judge).not.toHaveBeenCalled();
  });
});

describe("EvalJudgeService.judgeRun", () => {
  it("遍历 case results 写 eval_judge_results 并回写 passed / 聚合完成", async () => {
    const result1 = makeCaseResult({ id: "r-1", caseId: CASE_1_ID });
    const result2 = makeCaseResult({
      id: "r-2",
      caseId: CASE_2_ID,
      actualOutput: "错误输出",
    });
    const caller = {
      judge: jest.fn(async (req: { caseResultId: string }) => ({
        content: JSON.stringify(
          req.caseResultId === "r-1"
            ? { passed: true, reason: "通过", evidenceQuote: "实际输出" }
            : { passed: false, reason: "不通过", evidenceQuote: "错误输出" },
        ),
        model: "fake-judge",
      })),
    };
    const { service, judgeResultRepo, resultRepo, runRepo } = makeJudgeHarness({
      runs: [makeRun()],
      results: [result1, result2],
      caller,
    });

    const summary = await service.judgeRun(RUN_ID);
    expect(summary.total).toBe(2);
    expect(summary.judged).toBe(2);
    expect(summary.passed).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.undetermined).toBe(0);
    expect(judgeResultRepo.rows).toHaveLength(2);
    expect(judgeResultRepo.rows[0]).toMatchObject({
      datasetId: DATASET_ID,
      runId: RUN_ID,
      caseResultId: "r-1",
      passed: true,
      source: "llm_judge",
    });
    expect(resultRepo.rows.find((r) => r.id === "r-1")?.passed).toBe(true);
    expect(resultRepo.rows.find((r) => r.id === "r-2")?.passed).toBe(false);
    expect(runRepo.rows[0].status).toBe("completed");
    expect(runRepo.rows[0].passedCases).toBe(1);
    expect(runRepo.rows[0].failedCases).toBe(1);
    expect(runRepo.rows[0].passRate).toBe(50);
  });

  it("重评同一 caseResult 覆盖旧裁决且不堆重复行（caseResultId 唯一）", async () => {
    const result = makeCaseResult({ id: "r-1" });
    const first = {
      judge: jest.fn(async () => ({
        content: '{"passed": true, "reason": "旧", "evidenceQuote": "x"}',
      })),
    };
    const { service, judgeResultRepo } = makeJudgeHarness({
      runs: [makeRun({ totalCases: 1 })],
      results: [result],
      caller: first,
    });
    await service.judgeRun(RUN_ID);
    expect(judgeResultRepo.rows).toHaveLength(1);
    const second = {
      judge: jest.fn(async () => ({
        content: '{"passed": false, "reason": "新", "evidenceQuote": "y"}',
      })),
    };
    (service as unknown as { caller: unknown }).caller = second;
    await service.judgeRun(RUN_ID);
    expect(judgeResultRepo.rows).toHaveLength(1);
    expect(judgeResultRepo.rows[0].passed).toBe(false);
  });
});

describe("EvalJudgeService.evaluateAlerts 阈值边界与去重", () => {
  it("通过率严格低于 minPassRate 才告警：等于阈值不告警", async () => {
    const runAtThreshold = makeRun({
      id: "11111111-1111-4111-8111-111111111111",
      status: "completed",
      passRate: 80,
      completedAt: BASE,
    });
    const at = makeJudgeHarness({
      runs: [runAtThreshold],
      rules: [makeRule({ minPassRate: 80, window: 1 })],
    });
    expect(await at.service.evaluateAlerts(runAtThreshold)).toEqual([]);
    expect(at.alertRepo.rows).toHaveLength(0);

    const runBelow = makeRun({
      id: "11111111-1111-4111-8111-111111111112",
      status: "completed",
      passRate: 79.99,
      completedAt: BASE,
    });
    const below = makeJudgeHarness({
      runs: [runBelow],
      rules: [makeRule({ minPassRate: 80, window: 1 })],
    });
    const created = await below.service.evaluateAlerts(runBelow);
    expect(created).toHaveLength(1);
    expect(created[0].passRate).toBe(79.99);
    expect(below.alertRepo.rows[0].message).toContain("79.99");
  });

  it("window 取最近 N 次已完成运行的通过率均值做比较", async () => {
    const current = makeRun({
      id: "11111111-1111-4111-8111-111111111113",
      status: "completed",
      passRate: 60,
      completedAt: new Date("2026-12-25T10:00:00Z"),
    });
    const previous = makeRun({
      id: "11111111-1111-4111-8111-111111111114",
      status: "completed",
      passRate: 100,
      completedAt: new Date("2026-12-25T09:00:00Z"),
    });
    const h = makeJudgeHarness({
      runs: [current, previous],
      rules: [makeRule({ minPassRate: 80, window: 2 })],
    });
    // 均值 = (60 + 100) / 2 = 80 → 恰好等于阈值，不告警
    expect(await h.service.evaluateAlerts(current)).toEqual([]);

    previous.passRate = 99;
    const h2 = makeJudgeHarness({
      runs: [current, previous],
      rules: [makeRule({ minPassRate: 80, window: 2 })],
    });
    const created = await h2.service.evaluateAlerts(current);
    expect(created).toHaveLength(1);
    expect(created[0].passRate).toBe(79.5);
  });

  it("同一 run + 同一 rule 只告警一次（重复调用幂等）", async () => {
    const run = makeRun({
      id: "11111111-1111-4111-8111-111111111115",
      status: "completed",
      passRate: 10,
      completedAt: BASE,
    });
    const h = makeJudgeHarness({
      runs: [run],
      rules: [makeRule({ minPassRate: 80, window: 1 })],
    });
    expect(await h.service.evaluateAlerts(run)).toHaveLength(1);
    expect(await h.service.evaluateAlerts(run)).toHaveLength(0);
    expect(h.alertRepo.rows).toHaveLength(1);
    expect(h.alertRepo.rows[0].notified).toBe(false);
  });

  it("禁用的规则不告警，其它规则各自独立", async () => {
    const run = makeRun({
      id: "11111111-1111-4111-8111-111111111116",
      status: "completed",
      passRate: 10,
      completedAt: BASE,
    });
    const h = makeJudgeHarness({
      runs: [run],
      rules: [
        makeRule({
          id: "55555555-5555-4555-8555-555555555555",
          enabled: false,
        }),
        makeRule({ id: "66666666-6666-4666-8666-666666666666", enabled: true }),
      ],
    });
    const created = await h.service.evaluateAlerts(run);
    expect(created).toHaveLength(1);
    expect(created[0].ruleId).toBe("66666666-6666-4666-8666-666666666666");
  });
});

interface ScheduleSeed {
  datasets?: EvalDataset[];
  cases?: EvalCase[];
  schedules?: EvalSchedule[];
  runs?: EvalRun[];
  results?: EvalCaseResult[];
}

function makeScheduleHarness(seed: ScheduleSeed = {}) {
  const datasetRepo = makeRepo<EvalDataset>(seed.datasets ?? [makeDataset()]);
  const caseRepo = makeRepo<EvalCase>(seed.cases ?? [makeCase()]);
  const scheduleRepo = makeRepo<EvalSchedule>(seed.schedules ?? []);
  const runRepo = makeRepo<EvalRun>(seed.runs ?? []);
  const resultRepo = makeRepo<EvalCaseResult>(seed.results ?? [], {
    uniqueKeys: [["runId", "caseId"]],
  });
  const judgeStub = { judgeRun: jest.fn(async () => ({})) };
  const audit = { log: jest.fn(async () => ({ ok: true })) };
  const service = new EvalScheduleService(
    scheduleRepo as never,
    datasetRepo as never,
    caseRepo as never,
    runRepo as never,
    resultRepo as never,
    judgeStub as never,
    audit as never,
  );
  return {
    service,
    datasetRepo,
    caseRepo,
    scheduleRepo,
    runRepo,
    resultRepo,
    judgeStub,
    audit,
  };
}

function makeSchedule(overrides: Partial<EvalSchedule> = {}): EvalSchedule {
  return {
    id: SCHEDULE_ID,
    datasetId: DATASET_ID,
    cron: "0 9 * * *",
    enabled: true,
    lastRunAt: null,
    nextRunAt: new Date("2026-12-25T09:00:00Z"),
    createdAt: BASE,
    updatedAt: BASE,
    ...overrides,
  };
}

describe("EvalScheduleService.runDue 到期判断", () => {
  it("只执行 enabled 且 nextRunAt <= now 的计划：建 auto run 并推进 lastRunAt / nextRunAt", async () => {
    const due = makeSchedule();
    const notDue = makeSchedule({
      id: "77777777-7777-4777-8777-777777777777",
      nextRunAt: new Date("2026-12-26T09:00:00Z"),
    });
    const disabled = makeSchedule({
      id: "88888888-8888-4888-8888-888888888888",
      enabled: false,
      nextRunAt: new Date("2026-12-25T09:00:00Z"),
    });
    const now = new Date("2026-12-25T09:00:00Z");
    const h = makeScheduleHarness({ schedules: [due, notDue, disabled] });

    expect(await h.service.runDue(now)).toBe(1);
    expect(h.runRepo.rows).toHaveLength(1);
    expect(h.runRepo.rows[0]).toMatchObject({
      datasetId: DATASET_ID,
      mode: "auto",
      status: "running",
      totalCases: 1,
    });
    expect(h.resultRepo.rows).toHaveLength(1);
    expect(h.judgeStub.judgeRun).toHaveBeenCalledWith(h.runRepo.rows[0].id);

    const updated = h.scheduleRepo.rows.find((row) => row.id === SCHEDULE_ID)!;
    expect(updated.lastRunAt).toEqual(now);
    expect(new Date(updated.nextRunAt!).getTime()).toBeGreaterThan(
      now.getTime(),
    );
    expect(
      h.scheduleRepo.rows.find(
        (row) => row.id === "77777777-7777-4777-8777-777777777777",
      )!.lastRunAt,
    ).toBeNull();
    expect(
      h.scheduleRepo.rows.find(
        (row) => row.id === "88888888-8888-4888-8888-888888888888",
      )!.lastRunAt,
    ).toBeNull();
  });

  it("nextRunAt 恰好等于 now 也算到期；没有到期计划返回 0 不建 run", async () => {
    const h = makeScheduleHarness({ schedules: [makeSchedule()] });
    expect(await h.service.runDue(new Date("2026-12-25T09:00:00Z"))).toBe(1);
    const h2 = makeScheduleHarness({
      schedules: [
        makeSchedule({ nextRunAt: new Date("2026-12-26T09:00:00Z") }),
      ],
    });
    expect(await h2.service.runDue(new Date("2026-12-25T09:00:00Z"))).toBe(0);
    expect(h2.runRepo.rows).toHaveLength(0);
  });
});

describe("EvalScheduleService CRUD 校验", () => {
  it("非法 cron 拒绝：EVAL_AUTOMATION_INVALID_CRON", async () => {
    const h = makeScheduleHarness();
    await expect(
      h.service.create(ALICE, { datasetId: DATASET_ID, cron: "not a cron" }),
    ).rejects.toMatchObject({ errorCode: "EVAL_AUTOMATION_INVALID_CRON" });
  });

  it("创建合法计划计算 nextRunAt；非创建者写 403；ADMIN 可写", async () => {
    const h = makeScheduleHarness();
    const created = await h.service.create(ALICE, {
      datasetId: DATASET_ID,
      cron: "0 9 * * *",
    });
    expect(created.enabled).toBe(true);
    expect(created.nextRunAt).toBeInstanceOf(Date);
    expect(created.nextRunAt!.getTime()).toBeGreaterThan(Date.now());
    await expect(
      h.service.create(ADMIN, { datasetId: DATASET_ID, cron: "0 9 * * *" }),
    ).resolves.toMatchObject({ datasetId: DATASET_ID });
    await expect(
      h.service.create(
        { ...ALICE, id: 99, username: "bob" },
        { datasetId: DATASET_ID, cron: "0 9 * * *" },
      ),
    ).rejects.toMatchObject({ errorCode: "AGENT_EVAL_FORBIDDEN" });
  });
});
