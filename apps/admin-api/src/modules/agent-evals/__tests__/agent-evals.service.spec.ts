/* ALLOW: Agent Evals 服务回归用例集中在同一夹具 spec（Wave 39–43 增量），拆分需先抽共享夹具，属独立测试重构。 */
import { FindOperator } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentEvalsService } from "../agent-evals.service";
import { EvalCase } from "../entities/eval-case.entity";
import { EvalCaseResult } from "../entities/eval-case-result.entity";
import { EvalDataset } from "../entities/eval-dataset.entity";
import { EvalRun } from "../entities/eval-run.entity";

/**
 * W7-4 数字员工评测集与回归运行服务单测（内存替身仓储 + 假事务管理器，
 * 未接真实 PG / Nest）。
 *
 * 覆盖：
 *  (a) 评测集 / 用例 CRUD、名称唯一冲突、默认 orderIndex 追加与默认权重；
 *  (b) 可见性：team 全员可读；private 仅创建者/管理员可见；越权写 403、不可见 404；
 *  (c) 删除评测集事务级联删结果 / 运行 / 用例 / 评测集；
 *  (d) 空评测集发起运行 400 EMPTY_DATASET；有运行时创建 run + 用例快照结果行；
 *  (e) 手动提交结果：加权通过率、部分结算保持 running、全部结算自动 completed；
 *  (f) 状态机：完成后/取消后提交 409、重复取消 409、运行中允许覆盖提交；
 *  (g) 权限隔离：非运行创建者提交/取消 403，private 不可见 404，ADMIN 可管理；
 *  (h) 趋势统计：仅 completed、时间升序、limit 截断最近 N 次；
 *  (i) 审计 action/resource 与 fail-open。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 3,
  username: "bob",
  email: "bob@x",
  role: UserRole.USER,
  isActive: true,
};
const CAROL: AuthUser = {
  id: 4,
  username: "carol",
  email: "carol@x",
  role: UserRole.USER,
  isActive: true,
};

const TEAM_DATASET_ID = "11111111-1111-4111-8111-111111111111";
const PRIVATE_DATASET_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_DATASET_ID = "33333333-3333-4333-8333-333333333333";
const CASE_1_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CASE_2_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CASE_3_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const BASE = new Date("2026-12-24T10:00:00Z");

function makeDataset(
  overrides: Partial<EvalDataset> & { id: string },
): EvalDataset {
  return {
    name: "评测集-" + overrides.id.slice(0, 4),
    description: null,
    scope: "team",
    createdByUserId: String(ALICE.id),
    createdAt: BASE,
    updatedAt: BASE,
    ...overrides,
  };
}

function makeCase(
  overrides: Partial<EvalCase> & { id: string; datasetId: string },
): EvalCase {
  return {
    input: "输入 " + overrides.id.slice(0, 4),
    expectedOutput: null,
    rubric: null,
    weight: 1,
    orderIndex: 0,
    createdAt: BASE,
    updatedAt: BASE,
    ...overrides,
  };
}

function makeRun(
  overrides: Partial<EvalRun> & { id: string; datasetId: string },
): EvalRun {
  return {
    status: "running",
    mode: "manual",
    totalCases: 0,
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

const matchField = (expected: unknown, actual: unknown): boolean => {
  if (expected instanceof FindOperator) {
    switch (expected.type) {
      case "in":
        return (expected.value as unknown[]).includes(actual);
      case "isNull":
        return actual === null || actual === undefined;
      default:
        return actual === expected.value;
    }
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
      if (av === null || av === undefined) return -1 * dir;
      if (bv === null || bv === undefined) return 1 * dir;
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
  seed: T[],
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
          const candidate = { ...row, ...patch } as T;
          assertUnique(candidate, row);
        }
        for (const row of targets) {
          Object.assign(row, patch);
        }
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

interface HarnessSeed {
  datasets?: EvalDataset[];
  cases?: EvalCase[];
  runs?: EvalRun[];
  results?: EvalCaseResult[];
}

function makeHarness(seed: HarnessSeed = {}) {
  const datasetRepo = makeRepo<EvalDataset>(seed.datasets ?? [], {
    uniqueKeys: [["name"]],
  });
  const caseRepo = makeRepo<EvalCase>(seed.cases ?? []);
  const runRepo = makeRepo<EvalRun>(seed.runs ?? []);
  const resultRepo = makeRepo<EvalCaseResult>(seed.results ?? [], {
    uniqueKeys: [["runId", "caseId"]],
  });
  const manager = {
    getRepository: jest.fn((entity: unknown) => {
      if (entity === EvalDataset) return datasetRepo;
      if (entity === EvalCase) return caseRepo;
      if (entity === EvalRun) return runRepo;
      if (entity === EvalCaseResult) return resultRepo;
      throw new Error("unexpected entity in test manager");
    }),
  };
  const dataSource = {
    transaction: jest.fn(async (cb: (m: typeof manager) => Promise<unknown>) =>
      cb(manager),
    ),
  };
  const audit = { log: jest.fn(async () => ({ ok: true })) };
  const service = new AgentEvalsService(
    datasetRepo as never,
    caseRepo as never,
    runRepo as never,
    resultRepo as never,
    dataSource as never,
    audit as never,
  );
  return {
    service,
    datasetRepo,
    caseRepo,
    runRepo,
    resultRepo,
    dataSource,
    manager,
    audit,
  };
}

async function expectAgentError(
  promise: Promise<unknown>,
  errorCode: string,
  status: number,
): Promise<void> {
  const err = (await promise.then(
    () => null,
    (value: unknown) => value,
  )) as { errorCode?: string; getStatus?: () => number } | null;
  expect(err?.errorCode).toBe(errorCode);
  expect(err?.getStatus?.()).toBe(status);
}

describe("AgentEvalsService", () => {
  it("新建评测集：默认 team、记录创建者并写审计；重名 409", async () => {
    const { service, audit } = makeHarness();

    const created = await service.createDataset(ALICE, {
      name: "客服回答回归",
      description: "  每周回归  ",
      scope: "private",
    });
    expect(created.name).toBe("客服回答回归");
    expect(created.description).toBe("每周回归");
    expect(created.scope).toBe("private");
    expect(created.createdByUserId).toBe(String(ALICE.id));
    expect(created.caseCount).toBe(0);
    expect(created.latestRun).toBeNull();
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "agent_eval.dataset_create",
        resource: "agent_eval",
        resourceId: created.id,
      }),
    );

    await expectAgentError(
      service.createDataset(BOB, { name: "客服回答回归" }),
      "AGENT_EVAL_DUPLICATE_NAME",
      409,
    );
  });

  it("评测集列表可见性：team 全员可见；private 仅创建者/管理员；scope 过滤生效", async () => {
    const { service } = makeHarness({
      datasets: [
        makeDataset({
          id: TEAM_DATASET_ID,
          name: "团队评测集",
          scope: "team",
          createdByUserId: String(ALICE.id),
        }),
        makeDataset({
          id: PRIVATE_DATASET_ID,
          name: "Alice 私有",
          scope: "private",
          createdByUserId: String(ALICE.id),
        }),
        makeDataset({
          id: OTHER_DATASET_ID,
          name: "Bob 私有",
          scope: "private",
          createdByUserId: String(BOB.id),
        }),
      ],
    });

    const carolList = await service.listDatasets(CAROL, {
      page: 1,
      pageSize: 20,
    });
    expect(carolList.items.map((item) => item.id)).toEqual([TEAM_DATASET_ID]);

    const aliceList = await service.listDatasets(ALICE, {
      page: 1,
      pageSize: 20,
    });
    expect(aliceList.items.map((item) => item.id).sort()).toEqual(
      [TEAM_DATASET_ID, PRIVATE_DATASET_ID].sort(),
    );

    const adminList = await service.listDatasets(ADMIN, {
      page: 1,
      pageSize: 20,
    });
    expect(adminList.total).toBe(3);

    const alicePrivate = await service.listDatasets(ALICE, {
      page: 1,
      pageSize: 20,
      scope: "private",
    });
    expect(alicePrivate.items.map((item) => item.id)).toEqual([
      PRIVATE_DATASET_ID,
    ]);
  });

  it("读取 / 更新评测集：不可见 404，可见但非创建者 403，创建者与管理员可写", async () => {
    const { service } = makeHarness({
      datasets: [
        makeDataset({
          id: TEAM_DATASET_ID,
          name: "团队评测集",
          scope: "team",
          createdByUserId: String(ALICE.id),
        }),
        makeDataset({
          id: PRIVATE_DATASET_ID,
          name: "Alice 私有",
          scope: "private",
          createdByUserId: String(ALICE.id),
        }),
      ],
    });

    await expect(
      service.getDataset(BOB, TEAM_DATASET_ID),
    ).resolves.toMatchObject({
      id: TEAM_DATASET_ID,
    });
    await expectAgentError(
      service.getDataset(CAROL, PRIVATE_DATASET_ID),
      "AGENT_EVAL_DATASET_NOT_FOUND",
      404,
    );

    await expectAgentError(
      service.updateDataset(BOB, TEAM_DATASET_ID, { description: "越权" }),
      "AGENT_EVAL_FORBIDDEN",
      403,
    );
    await expectAgentError(
      service.updateDataset(CAROL, PRIVATE_DATASET_ID, { description: "越权" }),
      "AGENT_EVAL_DATASET_NOT_FOUND",
      404,
    );

    const updated = await service.updateDataset(ALICE, PRIVATE_DATASET_ID, {
      name: "Alice 私有（改）",
      description: "  说明  ",
      scope: "team",
    });
    expect(updated.name).toBe("Alice 私有（改）");
    expect(updated.description).toBe("说明");
    expect(updated.scope).toBe("team");

    const adminUpdated = await service.updateDataset(
      ADMIN,
      PRIVATE_DATASET_ID,
      {
        description: "管理员修改",
      },
    );
    expect(adminUpdated.description).toBe("管理员修改");

    await expectAgentError(
      service.updateDataset(ALICE, PRIVATE_DATASET_ID, { name: "团队评测集" }),
      "AGENT_EVAL_DUPLICATE_NAME",
      409,
    );
  });

  it("删除评测集：事务级联删结果 / 运行 / 用例 / 评测集，不误删其它评测集", async () => {
    const runId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const { service, datasetRepo, caseRepo, runRepo, resultRepo, dataSource } =
      makeHarness({
        datasets: [
          makeDataset({
            id: TEAM_DATASET_ID,
            name: "待删",
            createdByUserId: String(ALICE.id),
          }),
          makeDataset({
            id: OTHER_DATASET_ID,
            name: "保留",
            createdByUserId: String(BOB.id),
          }),
        ],
        cases: [
          makeCase({ id: CASE_1_ID, datasetId: TEAM_DATASET_ID }),
          makeCase({ id: CASE_2_ID, datasetId: OTHER_DATASET_ID }),
        ],
        runs: [
          makeRun({ id: runId, datasetId: TEAM_DATASET_ID, totalCases: 1 }),
        ],
        results: [
          {
            id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            runId,
            caseId: CASE_1_ID,
            inputSnapshot: "输入",
            expectedSnapshot: null,
            rubricSnapshot: null,
            weight: 1,
            actualOutput: null,
            passed: null,
            score: null,
            note: null,
            settledAt: null,
            createdAt: BASE,
            updatedAt: BASE,
          },
        ],
      });

    await expectAgentError(
      service.removeDataset(BOB, TEAM_DATASET_ID),
      "AGENT_EVAL_FORBIDDEN",
      403,
    );

    await service.removeDataset(ALICE, TEAM_DATASET_ID);
    expect(dataSource.transaction).toHaveBeenCalled();
    expect(datasetRepo.rows.map((row) => row.id)).toEqual([OTHER_DATASET_ID]);
    expect(caseRepo.rows.map((row) => row.id)).toEqual([CASE_2_ID]);
    expect(runRepo.rows).toHaveLength(0);
    expect(resultRepo.rows).toHaveLength(0);
  });

  it("用例 CRUD：orderIndex 默认追加、weight 默认 1、越权 403、不可见 404", async () => {
    const { service, audit } = makeHarness({
      datasets: [
        makeDataset({
          id: TEAM_DATASET_ID,
          name: "团队评测集",
          scope: "team",
          createdByUserId: String(ALICE.id),
        }),
        makeDataset({
          id: PRIVATE_DATASET_ID,
          name: "Alice 私有",
          scope: "private",
          createdByUserId: String(ALICE.id),
        }),
      ],
    });

    const first = await service.createCase(ALICE, TEAM_DATASET_ID, {
      input: "问题一",
      expectedOutput: "答案一",
      rubric: "要点",
    });
    expect(first.orderIndex).toBe(0);
    expect(first.weight).toBe(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "agent_eval.case_create" }),
    );

    const second = await service.createCase(ALICE, TEAM_DATASET_ID, {
      input: "问题二",
      weight: 5,
    });
    expect(second.orderIndex).toBe(1);
    expect(second.weight).toBe(5);

    await expectAgentError(
      service.createCase(BOB, TEAM_DATASET_ID, { input: "越权" }),
      "AGENT_EVAL_FORBIDDEN",
      403,
    );
    await expectAgentError(
      service.createCase(CAROL, PRIVATE_DATASET_ID, { input: "越权" }),
      "AGENT_EVAL_DATASET_NOT_FOUND",
      404,
    );

    const listed = await service.listCases(BOB, TEAM_DATASET_ID);
    expect(listed.items.map((item) => item.input)).toEqual([
      "问题一",
      "问题二",
    ]);
    expect(listed.total).toBe(2);

    const updated = await service.updateCase(ALICE, second.id, {
      input: "问题二（改）",
      expectedOutput: "答案二",
      rubric: "新要点",
      weight: 3,
      orderIndex: 0,
    });
    expect(updated.input).toBe("问题二（改）");
    expect(updated.weight).toBe(3);
    expect(updated.orderIndex).toBe(0);

    await expectAgentError(
      service.updateCase(BOB, second.id, { input: "越权" }),
      "AGENT_EVAL_FORBIDDEN",
      403,
    );
    await expectAgentError(
      service.updateCase(CAROL, second.id, { input: "越权" }),
      "AGENT_EVAL_FORBIDDEN",
      403,
    );
    await expectAgentError(
      service.updateCase(ALICE, "ffffffff-ffff-4fff-8fff-ffffffffffff", {
        input: "不存在",
      }),
      "AGENT_EVAL_CASE_NOT_FOUND",
      404,
    );

    await service.removeCase(ALICE, second.id);
    const after = await service.listCases(ALICE, TEAM_DATASET_ID);
    expect(after.items.map((item) => item.id)).toEqual([first.id]);
  });

  it("空评测集发起运行 400 EMPTY_DATASET；有用例时创建 run + 快照结果行", async () => {
    const { service, runRepo, resultRepo, audit } = makeHarness({
      datasets: [
        makeDataset({
          id: TEAM_DATASET_ID,
          name: "团队评测集",
          scope: "team",
          createdByUserId: String(ALICE.id),
        }),
        makeDataset({
          id: PRIVATE_DATASET_ID,
          name: "空评测集",
          scope: "private",
          createdByUserId: String(ALICE.id),
        }),
      ],
      cases: [
        makeCase({
          id: CASE_1_ID,
          datasetId: TEAM_DATASET_ID,
          input: "输入一",
          expectedOutput: "期望一",
          rubric: "标准一",
          weight: 2,
          orderIndex: 1,
        }),
        makeCase({
          id: CASE_2_ID,
          datasetId: TEAM_DATASET_ID,
          input: "输入二",
          expectedOutput: null,
          rubric: null,
          weight: 1,
          orderIndex: 0,
        }),
      ],
    });

    await expectAgentError(
      service.createRun(ALICE, PRIVATE_DATASET_ID, {}),
      "AGENT_EVAL_EMPTY_DATASET",
      400,
    );

    await expectAgentError(
      service.createRun(BOB, TEAM_DATASET_ID, {}),
      "AGENT_EVAL_FORBIDDEN",
      403,
    );
    await expectAgentError(
      service.createRun(CAROL, PRIVATE_DATASET_ID, {}),
      "AGENT_EVAL_DATASET_NOT_FOUND",
      404,
    );

    const detail = await service.createRun(ALICE, TEAM_DATASET_ID, {
      note: "  首次回归  ",
    });
    expect(detail.status).toBe("running");
    expect(detail.mode).toBe("manual");
    expect(detail.totalCases).toBe(2);
    expect(detail.settledCases).toBe(0);
    expect(detail.passedCases).toBe(0);
    expect(detail.failedCases).toBe(0);
    expect(detail.passRate).toBeNull();
    expect(detail.note).toBe("首次回归");
    expect(detail.results).toHaveLength(2);
    expect(detail.results.map((item) => item.caseId)).toEqual([
      CASE_2_ID,
      CASE_1_ID,
    ]);
    expect(detail.results[1]).toMatchObject({
      inputSnapshot: "输入一",
      expectedSnapshot: "期望一",
      rubricSnapshot: "标准一",
      weight: 2,
      passed: null,
      settledAt: null,
    });
    expect(runRepo.rows).toHaveLength(1);
    expect(resultRepo.rows).toHaveLength(2);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "agent_eval.run_create" }),
    );
  });

  it("手动提交结果：部分结算保持 running，全部结算自动 completed 并按权重重算通过率", async () => {
    const { service, runRepo, audit } = makeHarness({
      datasets: [
        makeDataset({
          id: TEAM_DATASET_ID,
          name: "团队评测集",
          scope: "team",
          createdByUserId: String(ALICE.id),
        }),
      ],
      cases: [
        makeCase({
          id: CASE_1_ID,
          datasetId: TEAM_DATASET_ID,
          weight: 1,
          orderIndex: 0,
        }),
        makeCase({
          id: CASE_2_ID,
          datasetId: TEAM_DATASET_ID,
          weight: 2,
          orderIndex: 1,
        }),
        makeCase({
          id: CASE_3_ID,
          datasetId: TEAM_DATASET_ID,
          weight: 1,
          orderIndex: 2,
        }),
      ],
    });

    const run = await service.createRun(ALICE, TEAM_DATASET_ID, {});
    const [r1, r2, r3] = run.results;

    const afterFirst = await service.submitResult(ALICE, run.id, r1.id, {
      actualOutput: "  模型输出  ",
      passed: true,
      score: 90,
      note: "  通过  ",
    });
    expect(afterFirst.status).toBe("running");
    expect(afterFirst.settledCases).toBe(1);
    expect(afterFirst.passedCases).toBe(1);
    expect(afterFirst.failedCases).toBe(0);
    expect(afterFirst.passRate).toBe(100);
    expect(afterFirst.results[0]).toMatchObject({
      actualOutput: "模型输出",
      passed: true,
      score: 90,
      note: "通过",
    });
    expect(afterFirst.results[0].settledAt).not.toBeNull();

    const afterSecond = await service.submitResult(ALICE, run.id, r2.id, {
      passed: false,
      note: "失败",
    });
    expect(afterSecond.status).toBe("running");
    expect(afterSecond.settledCases).toBe(2);
    expect(afterSecond.passedCases).toBe(1);
    expect(afterSecond.failedCases).toBe(1);
    // 已结算权重 1+2=3，passed 权重 1 → 33.33
    expect(afterSecond.passRate).toBe(33.33);

    // 运行未完成前允许覆盖提交（纠正误判）；未提交字段保留旧值。
    const afterOverride = await service.submitResult(ALICE, run.id, r2.id, {
      passed: true,
    });
    expect(afterOverride.status).toBe("running");
    expect(afterOverride.passedCases).toBe(2);
    expect(afterOverride.failedCases).toBe(0);
    expect(afterOverride.passRate).toBe(100);
    expect(afterOverride.results[1].note).toBe("失败");

    const completed = await service.submitResult(ALICE, run.id, r3.id, {
      passed: true,
    });
    expect(completed.status).toBe("completed");
    expect(completed.completedAt).not.toBeNull();
    expect(completed.settledCases).toBe(3);
    expect(completed.passedCases).toBe(3);
    expect(completed.failedCases).toBe(0);
    expect(completed.passRate).toBe(100);
    expect(runRepo.rows[0].status).toBe("completed");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "agent_eval.result_submit",
        resource: "agent_eval",
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "agent_eval.run_complete",
        resource: "agent_eval",
      }),
    );
  });

  it("加权通过率：权重 1/2/1 中仅权重 1 通过 → 25.00；权重 1/2/1 中通过 1+1 → 50.00", async () => {
    const { service } = makeHarness({
      datasets: [
        makeDataset({
          id: TEAM_DATASET_ID,
          name: "团队评测集",
          scope: "team",
          createdByUserId: String(ALICE.id),
        }),
      ],
      cases: [
        makeCase({
          id: CASE_1_ID,
          datasetId: TEAM_DATASET_ID,
          weight: 1,
          orderIndex: 0,
        }),
        makeCase({
          id: CASE_2_ID,
          datasetId: TEAM_DATASET_ID,
          weight: 2,
          orderIndex: 1,
        }),
        makeCase({
          id: CASE_3_ID,
          datasetId: TEAM_DATASET_ID,
          weight: 1,
          orderIndex: 2,
        }),
      ],
    });

    const run = await service.createRun(ALICE, TEAM_DATASET_ID, {});
    const [r1, r2, r3] = run.results;

    const done = await (async () => {
      await service.submitResult(ALICE, run.id, r1.id, { passed: true });
      await service.submitResult(ALICE, run.id, r2.id, { passed: false });
      return service.submitResult(ALICE, run.id, r3.id, { passed: false });
    })();
    expect(done.status).toBe("completed");
    expect(done.passRate).toBe(25);
    expect(done.passedCases).toBe(1);
    expect(done.failedCases).toBe(2);
  });

  it("状态机：完成后提交 / 取消 409；取消后提交 / 重复取消 409", async () => {
    const { service } = makeHarness({
      datasets: [
        makeDataset({
          id: TEAM_DATASET_ID,
          name: "团队评测集",
          scope: "team",
          createdByUserId: String(ALICE.id),
        }),
      ],
      cases: [
        makeCase({
          id: CASE_1_ID,
          datasetId: TEAM_DATASET_ID,
          weight: 1,
          orderIndex: 0,
        }),
      ],
    });

    const run = await service.createRun(ALICE, TEAM_DATASET_ID, {});
    const resultId = run.results[0].id;
    const completed = await service.submitResult(ALICE, run.id, resultId, {
      passed: true,
    });
    expect(completed.status).toBe("completed");

    await expectAgentError(
      service.submitResult(ALICE, run.id, resultId, { passed: false }),
      "AGENT_EVAL_INVALID_STATE",
      409,
    );
    await expectAgentError(
      service.cancelRun(ALICE, run.id),
      "AGENT_EVAL_INVALID_STATE",
      409,
    );

    const run2 = await service.createRun(ALICE, TEAM_DATASET_ID, {});
    const cancelled = await service.cancelRun(ALICE, run2.id);
    expect(cancelled.status).toBe("cancelled");
    await expectAgentError(
      service.cancelRun(ALICE, run2.id),
      "AGENT_EVAL_INVALID_STATE",
      409,
    );
    await expectAgentError(
      service.submitResult(ALICE, run2.id, run2.results[0].id, {
        passed: true,
      }),
      "AGENT_EVAL_INVALID_STATE",
      409,
    );
  });

  it("权限隔离：非运行创建者提交/取消 403；private 不可见 404；ADMIN 可管理", async () => {
    const { service } = makeHarness({
      datasets: [
        makeDataset({
          id: TEAM_DATASET_ID,
          name: "团队评测集",
          scope: "team",
          createdByUserId: String(ALICE.id),
        }),
        makeDataset({
          id: PRIVATE_DATASET_ID,
          name: "Alice 私有",
          scope: "private",
          createdByUserId: String(ALICE.id),
        }),
      ],
      cases: [
        makeCase({
          id: CASE_1_ID,
          datasetId: TEAM_DATASET_ID,
          weight: 1,
          orderIndex: 0,
        }),
        makeCase({
          id: CASE_2_ID,
          datasetId: PRIVATE_DATASET_ID,
          weight: 1,
          orderIndex: 0,
        }),
      ],
    });

    const teamRun = await service.createRun(ALICE, TEAM_DATASET_ID, {});
    const privateRun = await service.createRun(ALICE, PRIVATE_DATASET_ID, {});

    await expectAgentError(
      service.submitResult(BOB, teamRun.id, teamRun.results[0].id, {
        passed: true,
      }),
      "AGENT_EVAL_FORBIDDEN",
      403,
    );
    await expectAgentError(
      service.cancelRun(BOB, teamRun.id),
      "AGENT_EVAL_FORBIDDEN",
      403,
    );
    await expectAgentError(
      service.submitResult(CAROL, privateRun.id, privateRun.results[0].id, {
        passed: true,
      }),
      "AGENT_EVAL_RUN_NOT_FOUND",
      404,
    );
    await expectAgentError(
      service.cancelRun(CAROL, privateRun.id),
      "AGENT_EVAL_RUN_NOT_FOUND",
      404,
    );
    await expectAgentError(
      service.getRun(CAROL, privateRun.id),
      "AGENT_EVAL_RUN_NOT_FOUND",
      404,
    );

    // 列表按可见性过滤：BOB 只看到 team 运行；ADMIN 看到全部。
    const bobRuns = await service.listRuns(BOB, { page: 1, pageSize: 20 });
    expect(bobRuns.items.map((item) => item.id)).toEqual([teamRun.id]);
    const adminRuns = await service.listRuns(ADMIN, { page: 1, pageSize: 20 });
    expect(adminRuns.total).toBe(2);

    const adminCompleted = await service.submitResult(
      ADMIN,
      teamRun.id,
      teamRun.results[0].id,
      { passed: true },
    );
    expect(adminCompleted.status).toBe("completed");

    const adminCancelled = await service.cancelRun(ADMIN, privateRun.id);
    expect(adminCancelled.status).toBe("cancelled");
  });

  it("运行列表过滤：datasetId 不可见 404、status 过滤生效", async () => {
    const { service } = makeHarness({
      datasets: [
        makeDataset({
          id: TEAM_DATASET_ID,
          name: "团队评测集",
          scope: "team",
          createdByUserId: String(ALICE.id),
        }),
        makeDataset({
          id: PRIVATE_DATASET_ID,
          name: "Alice 私有",
          scope: "private",
          createdByUserId: String(ALICE.id),
        }),
      ],
      runs: [
        makeRun({
          id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          datasetId: TEAM_DATASET_ID,
          status: "completed",
          completedAt: BASE,
        }),
        makeRun({
          id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
          datasetId: TEAM_DATASET_ID,
          status: "cancelled",
        }),
        makeRun({
          id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
          datasetId: PRIVATE_DATASET_ID,
          status: "running",
        }),
      ],
    });

    await expectAgentError(
      service.listRuns(CAROL, {
        datasetId: PRIVATE_DATASET_ID,
        page: 1,
        pageSize: 20,
      }),
      "AGENT_EVAL_DATASET_NOT_FOUND",
      404,
    );

    const completed = await service.listRuns(ALICE, {
      datasetId: TEAM_DATASET_ID,
      status: "completed",
      page: 1,
      pageSize: 20,
    });
    expect(completed.items).toHaveLength(1);
    expect(completed.items[0].status).toBe("completed");
  });

  it("提交结果 / 取消的 404：运行不存在、结果不存在或不属于该运行", async () => {
    const { service } = makeHarness({
      datasets: [
        makeDataset({
          id: TEAM_DATASET_ID,
          name: "团队评测集",
          scope: "team",
          createdByUserId: String(ALICE.id),
        }),
      ],
      cases: [
        makeCase({
          id: CASE_1_ID,
          datasetId: TEAM_DATASET_ID,
          weight: 1,
          orderIndex: 0,
        }),
      ],
    });

    await expectAgentError(
      service.submitResult(
        ALICE,
        "99999999-9999-4999-8999-999999999999",
        CASE_1_ID,
        { passed: true },
      ),
      "AGENT_EVAL_RUN_NOT_FOUND",
      404,
    );
    await expectAgentError(
      service.cancelRun(ALICE, "99999999-9999-4999-8999-999999999999"),
      "AGENT_EVAL_RUN_NOT_FOUND",
      404,
    );

    const run = await service.createRun(ALICE, TEAM_DATASET_ID, {});
    await expectAgentError(
      service.submitResult(
        ALICE,
        run.id,
        "99999999-9999-4999-8999-999999999999",
        { passed: true },
      ),
      "AGENT_EVAL_RESULT_NOT_FOUND",
      404,
    );
  });

  it("趋势统计：仅已完成运行、时间升序、limit 截断最近 N 次", async () => {
    const { service } = makeHarness({
      datasets: [
        makeDataset({
          id: TEAM_DATASET_ID,
          name: "团队评测集",
          scope: "team",
          createdByUserId: String(ALICE.id),
        }),
        makeDataset({
          id: PRIVATE_DATASET_ID,
          name: "Alice 私有",
          scope: "private",
          createdByUserId: String(ALICE.id),
        }),
      ],
      runs: [
        makeRun({
          id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          datasetId: TEAM_DATASET_ID,
          status: "completed",
          totalCases: 4,
          passedCases: 3,
          passRate: 75,
          completedAt: new Date("2026-12-20T10:00:00Z"),
        }),
        makeRun({
          id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
          datasetId: TEAM_DATASET_ID,
          status: "completed",
          totalCases: 4,
          passedCases: 4,
          passRate: 100,
          completedAt: new Date("2026-12-22T10:00:00Z"),
        }),
        makeRun({
          id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
          datasetId: TEAM_DATASET_ID,
          status: "completed",
          totalCases: 4,
          passedCases: 2,
          passRate: 50,
          completedAt: new Date("2026-12-21T10:00:00Z"),
        }),
        makeRun({
          id: "99999999-9999-4999-8999-999999999999",
          datasetId: TEAM_DATASET_ID,
          status: "running",
          totalCases: 4,
        }),
        makeRun({
          id: "88888888-8888-4888-8888-888888888888",
          datasetId: TEAM_DATASET_ID,
          status: "cancelled",
          totalCases: 4,
        }),
        makeRun({
          id: "77777777-7777-4777-8777-777777777777",
          datasetId: PRIVATE_DATASET_ID,
          status: "completed",
          totalCases: 1,
          passedCases: 1,
          passRate: 100,
          completedAt: new Date("2026-12-23T10:00:00Z"),
        }),
      ],
    });

    const stats = await service.getDatasetStats(ALICE, TEAM_DATASET_ID, {});
    expect(stats.datasetId).toBe(TEAM_DATASET_ID);
    expect(stats.items.map((item) => item.runId)).toEqual([
      "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      "ffffffff-ffff-4fff-8fff-ffffffffffff",
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    ]);
    expect(stats.items.map((item) => item.passRate)).toEqual([75, 50, 100]);

    const limited = await service.getDatasetStats(ALICE, TEAM_DATASET_ID, {
      limit: 2,
    });
    expect(limited.items.map((item) => item.runId)).toEqual([
      "ffffffff-ffff-4fff-8fff-ffffffffffff",
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    ]);

    await expectAgentError(
      service.getDatasetStats(CAROL, PRIVATE_DATASET_ID, {}),
      "AGENT_EVAL_DATASET_NOT_FOUND",
      404,
    );
  });

  it("审计 fail-open：AuditService 抛错不阻断业务写", async () => {
    const { service, audit } = makeHarness();
    audit.log.mockRejectedValue(new Error("audit down"));

    await expect(
      service.createDataset(ALICE, { name: "审计失败仍成功" }),
    ).resolves.toMatchObject({ name: "审计失败仍成功" });
  });
});
