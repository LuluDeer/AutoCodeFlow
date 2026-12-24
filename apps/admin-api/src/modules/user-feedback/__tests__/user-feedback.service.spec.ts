import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserFeedbackService } from "../user-feedback.service";
import { ListUserFeedbackQueryDto } from "../dto/list-user-feedback-query.dto";
import type { UserFeedback } from "../entities/user-feedback.entity";
import { UserFeedback as UserFeedbackEntity } from "../entities/user-feedback.entity";
import type { UserFeedbackVote } from "../entities/user-feedback-vote.entity";

/**
 * W7-6 员工建议与问题反馈箱服务单测（内存替身 repo + 假 DataSource / AuditService，
 * 未接真实 PG / Nest）。
 *
 * 覆盖：
 *  (a) 创建（默认值、归一化、审计）；
 *  (b) 匿名隐藏（非创建者 / 非 ADMIN 看不到提交人与联系方式，创建者 / ADMIN 可见）；
 *  (c) 投票 toggle 与计数重算、voted 标记、唯一冲突映射；
 *  (d) 分诊 / 解决状态机（首次 triage 元数据、resolvedAt、reopen、closed 终态 409）；
 *  (e) 编辑权限（创建者仅 open、ADMIN 任意状态、他人 403）；
 *  (f) 删除权限（创建者仅 open、ADMIN 任意、事务连同 votes 删除）；
 *  (g) 错误码（NOT_FOUND / FORBIDDEN / INVALID_STATE / INVALID_CATEGORY / VOTE_CONFLICT）；
 *  (h) 列表过滤 / 排序与 stats 统计。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const ADMIN2: AuthUser = {
  id: 4,
  username: "admin2",
  email: "admin2@x",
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

const FEEDBACK_ID = "11111111-1111-4111-8111-111111111111";
const FEEDBACK_ID_2 = "22222222-2222-4222-8222-222222222222";
const FEEDBACK_ID_3 = "33333333-3333-4333-8333-333333333333";
const VOTE_ID = "44444444-4444-4444-8444-444444444444";
const VOTE_ID_2 = "55555555-5555-4555-8555-555555555555";
const BASE_DATE = new Date("2026-12-24T10:00:00Z");

function seedFeedback(overrides: Partial<UserFeedback> = {}): UserFeedback {
  return {
    id: FEEDBACK_ID,
    title: "导出按钮位置不好找",
    content: "希望把导出放到右上角",
    category: "improvement",
    status: "open",
    priority: "normal",
    anonymous: false,
    createdByUserId: String(ALICE.id),
    contact: "alice@example.com",
    voteCount: 0,
    adminNote: null,
    triagedByUserId: null,
    triagedAt: null,
    resolvedAt: null,
    createdAt: BASE_DATE,
    updatedAt: BASE_DATE,
    ...overrides,
  };
}

function seedVote(overrides: Partial<UserFeedbackVote> = {}): UserFeedbackVote {
  return {
    id: VOTE_ID,
    feedbackId: FEEDBACK_ID,
    userId: String(BOB.id),
    createdAt: BASE_DATE,
    ...overrides,
  };
}

/** 匹配 TypeORM FindOperator（本测试只用到 In）与普通等值条件。 */
function matchValue(actual: unknown, expected: unknown): boolean {
  if (expected && typeof expected === "object") {
    const op = expected as { type?: unknown; value?: unknown };
    if (op.type === "in" && Array.isArray(op.value)) {
      return op.value.includes(actual);
    }
  }
  return actual === expected;
}

function matchWhere(
  where: Record<string, unknown> | undefined,
  row: Record<string, unknown>,
): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, value]) =>
    matchValue(row[key], value),
  );
}

function sortRows<T extends Record<string, unknown>>(
  rows: T[],
  order?: Record<string, "ASC" | "DESC">,
): T[] {
  if (!order) return rows;
  const entries = Object.entries(order);
  return rows.slice().sort((a, b) => {
    for (const [key, dir] of entries) {
      const av = a[key];
      const bv = b[key];
      let cmp = 0;
      if (av instanceof Date && bv instanceof Date) {
        cmp = av.getTime() - bv.getTime();
      } else if (typeof av === "number" && typeof bv === "number") {
        cmp = av - bv;
      } else {
        cmp = String(av ?? "").localeCompare(String(bv ?? ""));
      }
      if (cmp !== 0) return dir === "DESC" ? -cmp : cmp;
    }
    return 0;
  });
}

function makeFeedbackRepo(seed: UserFeedback[]) {
  const rows = seed.map((row) => ({ ...row }));
  return {
    rows,
    create: jest.fn(
      (input: Partial<UserFeedback>) =>
        ({
          ...input,
          createdAt: BASE_DATE,
          updatedAt: BASE_DATE,
        }) as UserFeedback,
    ),
    insert: jest.fn(async (entity: UserFeedback) => {
      rows.push({ ...entity });
      return { identifiers: [{ id: entity.id }] };
    }),
    findOne: jest.fn(
      async ({
        where,
      }: {
        where?: Record<string, unknown>;
        lock?: unknown;
      }): Promise<UserFeedback | null> => {
        const found = rows.find((row) =>
          matchWhere(where, row as unknown as Record<string, unknown>),
        );
        return found ? { ...found } : null;
      },
    ),
    findOneOrFail: jest.fn(
      async ({
        where,
      }: {
        where?: Record<string, unknown>;
      }): Promise<UserFeedback> => {
        const found = rows.find((row) =>
          matchWhere(where, row as unknown as Record<string, unknown>),
        );
        if (!found) throw new Error("not found");
        return { ...found };
      },
    ),
    find: jest.fn(
      async ({
        where,
      }: {
        where?: Record<string, unknown>;
        select?: Record<string, boolean>;
      } = {}): Promise<UserFeedback[]> =>
        rows
          .filter((row) =>
            matchWhere(where, row as unknown as Record<string, unknown>),
          )
          .map((row) => ({ ...row })),
    ),
    findAndCount: jest.fn(
      async ({
        where,
        order,
        skip = 0,
        take,
      }: {
        where?: Record<string, unknown>;
        order?: Record<string, "ASC" | "DESC">;
        skip?: number;
        take?: number;
      } = {}): Promise<[UserFeedback[], number]> => {
        const filtered = rows.filter((row) =>
          matchWhere(where, row as unknown as Record<string, unknown>),
        );
        const sorted = sortRows(
          filtered as unknown as Record<string, unknown>[],
          order,
        ) as unknown as UserFeedback[];
        const paged =
          take === undefined ? sorted : sorted.slice(skip, skip + take);
        return [paged.map((row) => ({ ...row })), filtered.length];
      },
    ),
    update: jest.fn(
      async (
        where: Record<string, unknown>,
        patch: Partial<UserFeedback>,
      ): Promise<{ affected: number }> => {
        let affected = 0;
        rows.forEach((row, index) => {
          if (!matchWhere(where, row as unknown as Record<string, unknown>)) {
            return;
          }
          rows[index] = { ...row, ...patch };
          affected += 1;
        });
        return { affected };
      },
    ),
    delete: jest.fn(
      async (where: Record<string, unknown>): Promise<{ affected: number }> => {
        let affected = 0;
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (
            matchWhere(where, rows[i] as unknown as Record<string, unknown>)
          ) {
            rows.splice(i, 1);
            affected += 1;
          }
        }
        return { affected };
      },
    ),
  };
}

function makeVoteRepo(
  seed: UserFeedbackVote[] = [],
  options: { failInsert?: boolean } = {},
) {
  const rows = seed.map((row) => ({ ...row }));
  return {
    rows,
    create: jest.fn(
      (input: Partial<UserFeedbackVote>) =>
        ({
          ...input,
          createdAt: BASE_DATE,
        }) as UserFeedbackVote,
    ),
    insert: jest.fn(async (entity: UserFeedbackVote) => {
      if (options.failInsert) {
        throw Object.assign(new Error("duplicate key"), { code: "23505" });
      }
      rows.push({ ...entity });
      return { identifiers: [{ id: entity.id }] };
    }),
    findOne: jest.fn(
      async ({
        where,
      }: {
        where?: Record<string, unknown>;
      }): Promise<UserFeedbackVote | null> => {
        const found = rows.find((row) =>
          matchWhere(where, row as unknown as Record<string, unknown>),
        );
        return found ? { ...found } : null;
      },
    ),
    find: jest.fn(
      async ({
        where,
      }: {
        where?: Record<string, unknown>;
        select?: Record<string, boolean>;
      } = {}): Promise<UserFeedbackVote[]> =>
        rows
          .filter((row) =>
            matchWhere(where, row as unknown as Record<string, unknown>),
          )
          .map((row) => ({ ...row })),
    ),
    count: jest.fn(
      async ({
        where,
      }: {
        where?: Record<string, unknown>;
      } = {}): Promise<number> =>
        rows.filter((row) =>
          matchWhere(where, row as unknown as Record<string, unknown>),
        ).length,
    ),
    delete: jest.fn(
      async (where: Record<string, unknown>): Promise<{ affected: number }> => {
        let affected = 0;
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (
            matchWhere(where, rows[i] as unknown as Record<string, unknown>)
          ) {
            rows.splice(i, 1);
            affected += 1;
          }
        }
        return { affected };
      },
    ),
  };
}

function makeService(
  feedbackSeed: UserFeedback[] = [],
  voteSeed: UserFeedbackVote[] = [],
  options: {
    voteRepo?: ReturnType<typeof makeVoteRepo>;
    audit?: { log: jest.Mock } | null;
  } = {},
) {
  const feedbackRepo = makeFeedbackRepo(feedbackSeed);
  const voteRepo = options.voteRepo ?? makeVoteRepo(voteSeed);
  const manager = {
    getRepository: (entity: unknown) =>
      entity === UserFeedbackEntity ? feedbackRepo : voteRepo,
  };
  const dataSource = {
    transaction: jest.fn(async (cb: (m: typeof manager) => unknown) =>
      cb(manager),
    ),
  };
  const audit =
    options.audit === undefined
      ? { log: jest.fn(async () => undefined) }
      : options.audit;
  const service = new UserFeedbackService(
    feedbackRepo as never,
    voteRepo as never,
    dataSource as never,
    audit as never,
  );
  return { service, feedbackRepo, voteRepo, dataSource, audit };
}

const query = (patch: Partial<ListUserFeedbackQueryDto> = {}) =>
  Object.assign(new ListUserFeedbackQueryDto(), patch);

/** 断言抛出的稳定码与 HTTP 状态（HttpException 用 getStatus 取码）。 */
async function expectAppError(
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

describe("UserFeedbackService", () => {
  it("创建反馈：默认值、归一化与审计", async () => {
    const { service, feedbackRepo, audit } = makeService();

    const view = await service.create(ALICE, {
      title: "  导出按钮不好找  ",
      content: "  希望放到右上角  ",
      category: "improvement",
      contact: "  alice@example.com ",
    });

    expect(view.title).toBe("导出按钮不好找");
    expect(view.content).toBe("希望放到右上角");
    expect(view.category).toBe("improvement");
    expect(view.status).toBe("open");
    expect(view.priority).toBe("normal");
    expect(view.anonymous).toBe(false);
    expect(view.createdByUserId).toBe(String(ALICE.id));
    expect(view.contact).toBe("alice@example.com");
    expect(view.voteCount).toBe(0);
    expect(view.voted).toBe(false);
    expect(view.canEdit).toBe(true);
    expect(feedbackRepo.rows).toHaveLength(1);
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "user_feedback.create",
        resource: "user_feedback",
      }),
    );

    const defaulted = await service.create(ALICE, {
      title: "默认值",
      content: "缺省类别与匿名",
      anonymous: true,
    });
    expect(defaulted.category).toBe("other");
    expect(defaulted.anonymous).toBe(true);
    expect(defaulted.contact).toBeNull();
  });

  it("匿名反馈：非创建者 / 非 ADMIN 看不到提交人与联系方式", async () => {
    const anonymousRow = seedFeedback({
      anonymous: true,
      contact: "alice@example.com",
    });
    const { service } = makeService([anonymousRow]);

    const byBob = await service.get(BOB, FEEDBACK_ID);
    expect(byBob.anonymous).toBe(true);
    expect(byBob.createdByUserId).toBeNull();
    expect(byBob.contact).toBeNull();
    expect(byBob.canEdit).toBe(false);

    const byAlice = await service.get(ALICE, FEEDBACK_ID);
    expect(byAlice.createdByUserId).toBe(String(ALICE.id));
    expect(byAlice.contact).toBe("alice@example.com");
    expect(byAlice.canEdit).toBe(true);

    const byAdmin = await service.get(ADMIN, FEEDBACK_ID);
    expect(byAdmin.createdByUserId).toBe(String(ALICE.id));
    expect(byAdmin.contact).toBe("alice@example.com");
    expect(byAdmin.canEdit).toBe(true);

    const listForBob = await service.list(BOB, query());
    expect(listForBob.items[0]).toMatchObject({
      anonymous: true,
      createdByUserId: null,
      contact: null,
      canEdit: false,
    });
  });

  it("投票 toggle：计数重算、voted 标记与列表透出", async () => {
    const { service, feedbackRepo, voteRepo } = makeService([seedFeedback()]);

    const first = await service.toggleVote(BOB, FEEDBACK_ID);
    expect(first).toEqual({ voted: true, voteCount: 1 });
    expect(voteRepo.rows).toHaveLength(1);
    expect(feedbackRepo.rows[0].voteCount).toBe(1);

    const bobListVoted = await service.list(BOB, query());
    expect(bobListVoted.items[0].voted).toBe(true);
    const aliceList = await service.list(ALICE, query());
    expect(aliceList.items[0].voted).toBe(false);

    const second = await service.toggleVote(BOB, FEEDBACK_ID);
    expect(second).toEqual({ voted: false, voteCount: 0 });
    expect(voteRepo.rows).toHaveLength(0);
    expect(feedbackRepo.rows[0].voteCount).toBe(0);

    const aliceVote = await service.toggleVote(ALICE, FEEDBACK_ID);
    expect(aliceVote).toEqual({ voted: true, voteCount: 1 });
    expect((await service.get(ALICE, FEEDBACK_ID)).voted).toBe(true);
    expect((await service.get(BOB, FEEDBACK_ID)).voted).toBe(false);
  });

  it("投票错误码：不存在的反馈 404；唯一冲突映射 409", async () => {
    const missing = makeService();
    await expectAppError(
      missing.service.toggleVote(BOB, "00000000-0000-4000-8000-000000000000"),
      "USER_FEEDBACK_NOT_FOUND",
      404,
    );

    const conflict = makeService([seedFeedback()], [], {
      voteRepo: makeVoteRepo([], { failInsert: true }),
    });
    await expectAppError(
      conflict.service.toggleVote(BOB, FEEDBACK_ID),
      "USER_FEEDBACK_VOTE_CONFLICT",
      409,
    );
  });

  it("分诊状态机：open→triaged→resolved→reopen→closed；closed 终态 409", async () => {
    const { service, feedbackRepo } = makeService([seedFeedback()]);

    await expectAppError(
      service.triage(BOB, FEEDBACK_ID, { status: "triaged" }),
      "USER_FEEDBACK_FORBIDDEN",
      403,
    );

    const triaged = await service.triage(ADMIN, FEEDBACK_ID, {
      status: "triaged",
      priority: "high",
      adminNote: "已复现",
    });
    expect(triaged.status).toBe("triaged");
    expect(triaged.priority).toBe("high");
    expect(triaged.adminNote).toBe("已复现");
    expect(triaged.triagedByUserId).toBe(String(ADMIN.id));
    expect(triaged.triagedAt).toBeInstanceOf(Date);
    expect(triaged.resolvedAt).toBeNull();

    const resolved = await service.triage(ADMIN2, FEEDBACK_ID, {
      status: "resolved",
    });
    expect(resolved.status).toBe("resolved");
    expect(resolved.resolvedAt).toBeInstanceOf(Date);
    // 首次分诊元数据不被后续管理员覆盖
    expect(resolved.triagedByUserId).toBe(String(ADMIN.id));

    const reopened = await service.triage(ADMIN, FEEDBACK_ID, {
      status: "in_progress",
    });
    expect(reopened.status).toBe("in_progress");
    expect(reopened.resolvedAt).toBeNull();
    expect(reopened.triagedByUserId).toBe(String(ADMIN.id));

    const closed = await service.triage(ADMIN, FEEDBACK_ID, {
      status: "closed",
    });
    expect(closed.status).toBe("closed");
    expect(closed.resolvedAt).toBeInstanceOf(Date);
    expect(feedbackRepo.rows[0].status).toBe("closed");

    await expectAppError(
      service.triage(ADMIN, FEEDBACK_ID, { status: "triaged" }),
      "USER_FEEDBACK_INVALID_STATE",
      409,
    );
    await expectAppError(
      service.triage(ADMIN, FEEDBACK_ID, {
        status: "open" as never,
      }),
      "USER_FEEDBACK_INVALID_STATE",
      409,
    );

    // open 可直接跳到 resolved（同时写入首次分诊与解决时间）
    const direct = makeService([seedFeedback({ id: FEEDBACK_ID_2 })]);
    const directResolved = await direct.service.triage(ADMIN, FEEDBACK_ID_2, {
      status: "resolved",
    });
    expect(directResolved.status).toBe("resolved");
    expect(directResolved.triagedByUserId).toBe(String(ADMIN.id));
    expect(directResolved.resolvedAt).toBeInstanceOf(Date);
  });

  it("编辑权限：创建者仅 open；ADMIN 任意状态；他人 403", async () => {
    const { service, feedbackRepo, audit } = makeService([seedFeedback()]);

    const updated = await service.update(ALICE, FEEDBACK_ID, {
      title: "新标题",
      content: "新内容",
      category: "bug",
      contact: "  ",
    });
    expect(updated.title).toBe("新标题");
    expect(updated.content).toBe("新内容");
    expect(updated.category).toBe("bug");
    expect(updated.contact).toBeNull();
    expect(feedbackRepo.rows[0].category).toBe("bug");
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "user_feedback.update",
        resource: "user_feedback",
      }),
    );

    await expectAppError(
      service.update(BOB, FEEDBACK_ID, { title: "越权" }),
      "USER_FEEDBACK_FORBIDDEN",
      403,
    );

    const triagedSeed = seedFeedback({
      id: FEEDBACK_ID_2,
      status: "triaged",
      triagedByUserId: String(ADMIN.id),
      triagedAt: BASE_DATE,
    });
    const closedSeed = seedFeedback({
      id: FEEDBACK_ID_3,
      status: "closed",
      resolvedAt: BASE_DATE,
    });
    const stateService = makeService([triagedSeed, closedSeed]);

    await expectAppError(
      stateService.service.update(ALICE, FEEDBACK_ID_2, { title: "非 open" }),
      "USER_FEEDBACK_INVALID_STATE",
      409,
    );

    const adminEditTriaged = await stateService.service.update(
      ADMIN,
      FEEDBACK_ID_2,
      { title: "管理员改 triaged" },
    );
    expect(adminEditTriaged.title).toBe("管理员改 triaged");
    expect(adminEditTriaged.status).toBe("triaged");

    const adminEditClosed = await stateService.service.update(
      ADMIN,
      FEEDBACK_ID_3,
      { contact: "admin@example.com" },
    );
    expect(adminEditClosed.contact).toBe("admin@example.com");
    expect(adminEditClosed.status).toBe("closed");

    await expectAppError(
      service.update(ALICE, FEEDBACK_ID, { title: "   " }),
      "INVALID_VALUE_FORMAT",
      400,
    );
  });

  it("删除权限：创建者仅 open；ADMIN 任意；事务连同 votes 删除", async () => {
    const openSeed = seedFeedback();
    const votes = [
      seedVote(),
      seedVote({ id: VOTE_ID_2, userId: String(ALICE.id) }),
    ];
    const { service, feedbackRepo, voteRepo, audit } = makeService(
      [openSeed],
      votes,
    );

    await expectAppError(
      service.remove(BOB, FEEDBACK_ID),
      "USER_FEEDBACK_FORBIDDEN",
      403,
    );
    expect(feedbackRepo.rows).toHaveLength(1);
    expect(voteRepo.rows).toHaveLength(2);

    await service.remove(ALICE, FEEDBACK_ID);
    expect(feedbackRepo.rows).toHaveLength(0);
    expect(voteRepo.rows).toHaveLength(0);
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "user_feedback.delete",
        resource: "user_feedback",
      }),
    );

    const triagedSeed = seedFeedback({
      id: FEEDBACK_ID_2,
      status: "triaged",
      triagedByUserId: String(ADMIN.id),
      triagedAt: BASE_DATE,
    });
    const closedSeed = seedFeedback({
      id: FEEDBACK_ID_3,
      status: "closed",
      resolvedAt: BASE_DATE,
    });
    const stateService = makeService(
      [triagedSeed, closedSeed],
      [seedVote({ feedbackId: FEEDBACK_ID_2 })],
    );

    await expectAppError(
      stateService.service.remove(ALICE, FEEDBACK_ID_2),
      "USER_FEEDBACK_INVALID_STATE",
      409,
    );
    expect(stateService.feedbackRepo.rows).toHaveLength(2);

    await stateService.service.remove(ADMIN, FEEDBACK_ID_3);
    expect(stateService.feedbackRepo.rows.map((row) => row.id)).toEqual([
      FEEDBACK_ID_2,
    ]);

    await expectAppError(
      stateService.service.remove(
        ADMIN,
        "00000000-0000-4000-8000-000000000000",
      ),
      "USER_FEEDBACK_NOT_FOUND",
      404,
    );
  });

  it("错误码：不存在 404、非法类别 400、非法状态迁移 409", async () => {
    const { service } = makeService([seedFeedback()]);

    await expectAppError(
      service.get(BOB, "00000000-0000-4000-8000-000000000000"),
      "USER_FEEDBACK_NOT_FOUND",
      404,
    );
    await expectAppError(
      service.update(BOB, "00000000-0000-4000-8000-000000000000", {
        title: "x",
      }),
      "USER_FEEDBACK_NOT_FOUND",
      404,
    );
    await expectAppError(
      service.create(ALICE, {
        title: "t",
        content: "c",
        category: "not-a-category" as never,
      }),
      "USER_FEEDBACK_INVALID_CATEGORY",
      400,
    );
    await expectAppError(
      service.triage(ADMIN, "00000000-0000-4000-8000-000000000000", {
        status: "triaged",
      }),
      "USER_FEEDBACK_NOT_FOUND",
      404,
    );
    await expectAppError(
      service.triage(ADMIN, FEEDBACK_ID, {
        status: "triaged",
        priority: "super-urgent" as never,
      }),
      "INVALID_VALUE_FORMAT",
      400,
    );
  });

  it("列表过滤 / 排序与 stats 统计", async () => {
    const rows = [
      seedFeedback({
        id: FEEDBACK_ID,
        category: "bug",
        status: "open",
        createdByUserId: String(ALICE.id),
        voteCount: 1,
        createdAt: new Date("2026-12-24T09:00:00Z"),
      }),
      seedFeedback({
        id: FEEDBACK_ID_2,
        category: "feature",
        status: "triaged",
        createdByUserId: String(BOB.id),
        voteCount: 5,
        createdAt: new Date("2026-12-24T10:00:00Z"),
      }),
      seedFeedback({
        id: FEEDBACK_ID_3,
        category: "bug",
        status: "open",
        createdByUserId: String(ALICE.id),
        voteCount: 3,
        createdAt: new Date("2026-12-24T11:00:00Z"),
      }),
    ];
    const { service } = makeService(rows);

    const open = await service.list(BOB, query({ status: "open" }));
    expect(open.total).toBe(2);
    expect(open.items.map((item) => item.id)).toEqual([
      FEEDBACK_ID_3,
      FEEDBACK_ID,
    ]);

    const bug = await service.list(BOB, query({ category: "bug" }));
    expect(bug.total).toBe(2);

    const mine = await service.list(BOB, query({ mine: true }));
    expect(mine.total).toBe(1);
    expect(mine.items[0].id).toBe(FEEDBACK_ID_2);

    const byVotes = await service.list(BOB, query({ sort: "votes" }));
    expect(byVotes.items.map((item) => item.voteCount)).toEqual([5, 3, 1]);

    const stats = await service.stats();
    expect(stats.total).toBe(3);
    expect(stats.byStatus).toEqual({
      open: 2,
      triaged: 1,
      planned: 0,
      in_progress: 0,
      resolved: 0,
      closed: 0,
    });
    expect(stats.byCategory).toEqual({
      bug: 2,
      feature: 1,
      improvement: 0,
      question: 0,
      other: 0,
    });
  });

  it("审计失败 fail-open：主流程不被打断", async () => {
    const failingAudit = {
      log: jest.fn(async () => {
        throw new Error("audit boom");
      }),
    };
    const { service } = makeService([], [], { audit: failingAudit });

    const view = await service.create(ALICE, {
      title: "审计挂了也要成功",
      content: "主流程不阻断",
    });
    expect(view.id).toBeTruthy();
    expect(failingAudit.log).toHaveBeenCalledTimes(1);
  });
});
