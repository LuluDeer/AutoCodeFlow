import { UserRole } from "../../../users/entities/user.entity";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type { EvalCandidate } from "../../entities/eval-candidate.entity";
import { EvalCandidateError } from "../eval-candidate.errors";
import { EvalCandidatesService } from "../eval-candidates.service";

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const USER: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const BASE = new Date("2026-12-25T10:00:00Z");
const DATASET_ID = "11111111-1111-4111-8111-111111111111";
const SECRET = "apiKey=sk-live-ABCDEF1234567890abcdef";

type Row = Record<string, any>;

function matchWhere(where: Row | undefined, row: Row): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

function makeRepo<T extends Row>(seed: T[] = []) {
  const rows: T[] = seed.map((row) => ({ ...row }));
  return {
    rows,
    find: jest.fn(async (opts: { where?: Row } = {}) =>
      rows
        .filter((row) => matchWhere(opts.where, row))
        .map((row) => ({ ...row })),
    ),
    findOne: jest.fn(async (opts: { where?: Row } = {}) => {
      const hit = rows.find((row) => matchWhere(opts.where, row));
      return hit ? { ...hit } : null;
    }),
    findAndCount: jest.fn(async (opts: { where?: Row } = {}) => {
      const hit = rows.filter((row) => matchWhere(opts.where, row));
      return [hit.map((row) => ({ ...row })), hit.length] as const;
    }),
    count: jest.fn(
      async (opts: { where?: Row } = {}) =>
        rows.filter((row) => matchWhere(opts.where, row)).length,
    ),
    create: jest.fn((obj: T) => ({ ...obj })),
    insert: jest.fn(async (obj: T) => {
      rows.push({ ...obj });
    }),
    update: jest.fn(async (where: Row, patch: Row) => {
      let affected = 0;
      for (const row of rows) {
        if (matchWhere(where, row)) {
          Object.assign(row, patch);
          affected += 1;
        }
      }
      return { affected };
    }),
  };
}

function makeService() {
  const candidates = makeRepo<Row>();
  const datasets = makeRepo<Row>([
    {
      id: DATASET_ID,
      name: "候选池",
      description: null,
      scope: "team",
      createdByUserId: String(ADMIN.id),
      createdAt: BASE,
      updatedAt: BASE,
    },
  ]);
  const cases = makeRepo<Row>();
  const agentFeedback = makeRepo<Row>([
    {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      sessionId: "sess-1",
      messageRef: "msg-1",
      rating: "down",
      reasonTags: ["incorrect"],
      comment: `回答错误 ${SECRET}`,
      userId: "42",
      employeeId: null,
      model: null,
      createdAt: BASE,
      updatedAt: BASE,
    },
    {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      sessionId: null,
      messageRef: null,
      rating: "up",
      reasonTags: [],
      comment: "很好",
      userId: "42",
      employeeId: null,
      model: null,
      createdAt: BASE,
      updatedAt: BASE,
    },
  ]);
  const userFeedback = makeRepo<Row>([
    {
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      title: "线上报错",
      content: `堆栈含 ${SECRET}`,
      category: "bug",
      status: "open",
      priority: "high",
      anonymous: false,
      createdByUserId: "42",
      contact: null,
      voteCount: 0,
      adminNote: null,
      triagedByUserId: null,
      triagedAt: null,
      resolvedAt: null,
      createdAt: BASE,
      updatedAt: BASE,
    },
  ]);
  const repos = new Map<string, unknown>([
    ["EvalCandidate", candidates],
    ["EvalDataset", datasets],
    ["EvalCase", cases],
    ["AgentFeedback", agentFeedback],
    ["UserFeedback", userFeedback],
  ]);
  const dataSource = {
    getRepository: (entity: { name: string }) => repos.get(entity.name),
    transaction: async (
      cb: (manager: {
        getRepository: (e: { name: string }) => unknown;
      }) => Promise<unknown>,
    ) =>
      cb({
        getRepository: (entity: { name: string }) => repos.get(entity.name),
      }),
  };
  const audit = { log: jest.fn(async () => undefined) };
  const service = new EvalCandidatesService(
    candidates as never,
    datasets as never,
    dataSource as never,
    audit as never,
  );
  return { service, candidates, datasets, cases, audit };
}

describe("EvalCandidatesService (smoke)", () => {
  it("从差评反馈幂等生成脱敏候选，审计不含原文", async () => {
    const { service, candidates, audit } = makeService();
    await expect(service.fromFeedback(USER, {})).rejects.toMatchObject({
      errorCode: "EVAL_CANDIDATE_FORBIDDEN",
      status: 403,
    });

    await expect(service.fromFeedback(ADMIN, {})).resolves.toEqual({
      created: 2,
      skipped: 0,
    });
    await expect(service.fromFeedback(ADMIN, {})).resolves.toEqual({
      created: 0,
      skipped: 2,
    });
    expect(candidates.rows).toHaveLength(2);
    for (const row of candidates.rows as EvalCandidate[]) {
      expect(row.problemSummary).not.toContain(SECRET);
      expect(row.citedText ?? "").not.toContain(SECRET);
      expect(row.status).toBe("pending");
    }
    for (const call of audit.log.mock.calls) {
      expect(JSON.stringify((call as unknown[])[0])).not.toContain(SECRET);
    }
    expect(audit.log).toHaveBeenCalledTimes(2);
  });

  it("接受候选生成带来源标注的 eval_case 且幂等；已接受不可驳回", async () => {
    const { service, candidates, cases, audit } = makeService();
    await service.fromFeedback(ADMIN, { limit: 1 });
    const candidate = (candidates.rows as EvalCandidate[])[0];

    const accepted = await service.accept(ADMIN, candidate.id, {
      datasetId: DATASET_ID,
    });
    expect(accepted.status).toBe("accepted");
    expect(accepted.acceptedCaseId).toBeTruthy();
    expect(cases.rows).toHaveLength(1);
    expect(
      (
        cases.rows as unknown as Array<{
          input: string;
          expectedOutput: string;
          rubric: string;
          datasetId: string;
        }>
      )[0].input,
    ).toContain(candidate.sourceId);
    expect(
      (
        cases.rows as unknown as Array<{
          input: string;
          expectedOutput: string;
          rubric: string;
          datasetId: string;
        }>
      )[0].expectedOutput,
    ).toContain(candidate.sourceId);
    expect(
      (
        cases.rows as unknown as Array<{
          input: string;
          expectedOutput: string;
          rubric: string;
          datasetId: string;
        }>
      )[0].rubric,
    ).toContain(candidate.sourceId);
    expect(
      (
        cases.rows as unknown as Array<{
          input: string;
          expectedOutput: string;
          rubric: string;
          datasetId: string;
        }>
      )[0].datasetId,
    ).toBe(DATASET_ID);

    const again = await service.accept(ADMIN, candidate.id, {});
    expect(again.acceptedCaseId).toBe(accepted.acceptedCaseId);
    expect(cases.rows).toHaveLength(1);

    await expect(service.reject(ADMIN, candidate.id)).rejects.toBeInstanceOf(
      EvalCandidateError,
    );
    expect(
      audit.log.mock.calls
        .map((call) => (call as unknown[])[0])
        .map((x) => (x as { action: string }).action),
    ).toEqual([
      "agent_eval.candidate_created",
      "agent_eval.candidate_created",
      "agent_eval.candidate_accepted",
    ]);
  });

  it("列表过滤与来源分布统计", async () => {
    const { service, candidates } = makeService();
    candidates.rows.push({
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      source: "production",
      sourceId: "run-1",
      sessionId: null,
      problemSummary: "线上执行失败",
      citedText: null,
      reasonCode: null,
      status: "pending",
      acceptedCaseId: null,
      createdByUserId: null,
      createdAt: BASE,
      updatedAt: BASE,
    });
    const result = await service.list(ADMIN, {
      page: 1,
      pageSize: 20,
      source: "production",
    });
    expect(result.items).toHaveLength(1);
    expect(result.total).toBe(1);
    expect(result.distribution).toEqual({
      production: 1,
      feedback: 0,
      total: 1,
    });
  });
});
