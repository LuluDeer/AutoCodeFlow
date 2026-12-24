import { FindOperator } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ShiftHandoffService } from "../shift-handoff.service";
import { ShiftHandoffError } from "../shift-handoff.errors";
import type { ShiftHandoff } from "../entities/shift-handoff.entity";

/**
 * W6-2 班次交接服务单测（假仓储 + 内存替身，未接真实 PG）。
 *
 * 覆盖本切片的核心判断与边界：
 *  (a) ack 的 CAS：同一条只成功接收一次，重复 ack 拿到 ALREADY_ACK；
 *  (b) 非接班人 ack → FORBIDDEN（403）；
 *  (c) draft 之外不可改，非交班人改他人单 → 404；
 *  (d) publish 缺接班人 → RECEIVER_REQUIRED；
 *  (e) 快照采集分区失败 → 降级为 0 且记进 degraded，建单仍成功。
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

const HANDOFF_ID = "11111111-1111-4111-8111-111111111111";

const emptyContext = () => ({
  openTasks: { count: 0, items: [] },
  pendingApprovals: { count: 0 },
  activeSessions: { count: 0 },
  oncall: [],
  collectedAt: new Date().toISOString(),
  degraded: [] as string[],
});

const makeRow = (patch: Partial<ShiftHandoff> = {}): ShiftHandoff =>
  ({
    id: HANDOFF_ID,
    teamKey: "ops",
    shiftLabel: "2026-12-24 白班",
    fromUserId: "2",
    toUserId: "3",
    status: "draft",
    summary: "",
    context: emptyContext(),
    handoffAt: new Date("2026-12-24T08:00:00Z"),
    publishedAt: null,
    acknowledgedAt: null,
    createdAt: new Date("2026-12-24T08:00:00Z"),
    updatedAt: new Date("2026-12-24T08:00:00Z"),
    ...patch,
  }) as ShiftHandoff;

const matchValue = (whereVal: unknown, rowVal: unknown): boolean => {
  if (whereVal instanceof FindOperator) {
    if (whereVal.type === "in") {
      return (whereVal.value as unknown[]).includes(rowVal);
    }
    return rowVal === whereVal.value;
  }
  return rowVal === whereVal;
};

const matchWhere = (
  where: Record<string, unknown>,
  row: Record<string, unknown>,
): boolean =>
  Object.keys(where).every((key) =>
    where[key] === undefined ? true : matchValue(where[key], row[key]),
  );

function makeHandoffRepo(seed: ShiftHandoff[] = []) {
  const rows: ShiftHandoff[] = seed.map((row) => ({ ...row }));
  return {
    rows,
    create: jest.fn((input: Partial<ShiftHandoff>) => ({
      ...makeRow(),
      ...input,
    })),
    insert: jest.fn(async (row: ShiftHandoff) => {
      rows.push({ ...row });
    }),
    findOne: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.find((row) =>
          matchWhere(where, row as unknown as Record<string, unknown>),
        ) ?? null,
    ),
    findOneOrFail: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) => {
        const found = rows.find((row) =>
          matchWhere(where, row as unknown as Record<string, unknown>),
        );
        if (!found) throw new Error("not found");
        return found;
      },
    ),
    update: jest.fn(
      async (where: Record<string, unknown>, patch: Partial<ShiftHandoff>) => {
        let affected = 0;
        for (const row of rows) {
          if (!matchWhere(where, row as unknown as Record<string, unknown>))
            continue;
          Object.assign(row, patch);
          affected += 1;
        }
        return { affected };
      },
    ),
  };
}

/** 按 TypeORM 的 where 形态（单对象或数组合取）匹配用户；只看启用账号。 */
const makeUsersRepo = (users: AuthUser[]) => ({
  findOne: jest.fn(
    async ({
      where,
    }: {
      where: Record<string, unknown> | Array<Record<string, unknown>>;
    }) => {
      const clauses = Array.isArray(where) ? where : [where];
      return (
        users.find(
          (u) =>
            u.isActive &&
            clauses.some((clause) =>
              matchWhere(clause, u as unknown as Record<string, unknown>),
            ),
        ) ?? null
      );
    },
  ),
});

const makeDataSource = (query: jest.Mock) => ({ query });

const makeOncall = (impl: () => Promise<unknown>) => ({
  getCurrent: jest.fn(impl),
});

const build = (opts: {
  rows?: ShiftHandoff[];
  users?: AuthUser[];
  query?: jest.Mock;
  oncall?: { getCurrent: jest.Mock } | null;
}) => {
  const repo = makeHandoffRepo(opts.rows ?? []);
  const dataSource = makeDataSource(
    opts.query ??
      jest.fn(async (sql: string) =>
        sql.includes("agent_approvals") || sql.includes("agent_sessions")
          ? [{ count: 0 }]
          : [{ count: 0 }],
      ),
  );
  const service = new ShiftHandoffService(
    repo as never,
    makeUsersRepo(opts.users ?? [ADMIN, ALICE, BOB, CAROL]) as never,
    dataSource as never,
    opts.oncall === null
      ? null
      : ((opts.oncall ?? makeOncall(async () => [])) as never),
    null as never,
  );
  return { service, repo, dataSource };
};

const codeOf = async (
  promise: Promise<unknown>,
): Promise<string | undefined> => {
  try {
    await promise;
  } catch (err) {
    return err instanceof ShiftHandoffError ? err.errorCode : String(err);
  }
  return undefined;
};

describe("ShiftHandoffService", () => {
  it("(a) ack 的 CAS：重复接收只成功一次，第二次 ALREADY_ACK", async () => {
    const { service, repo } = build({
      rows: [makeRow({ status: "published" })],
    });

    const first = await service.ack(BOB, HANDOFF_ID);
    expect(first.status).toBe("acknowledged");
    expect(first.acknowledgedAt).toBeInstanceOf(Date);

    expect(await codeOf(service.ack(BOB, HANDOFF_ID))).toBe(
      "SHIFT_HANDOFF_ALREADY_ACK",
    );
    // 状态没有被第二次覆盖成别的东西
    expect(repo.rows[0].status).toBe("acknowledged");
  });

  it("(a2) 并发重复 ack：其中一个 CAS 落空时抛 ALREADY_ACK 而不是覆盖", async () => {
    const { service, repo } = build({ rows: [makeRow({ status: "draft" })] });
    // 模拟并发：第一次 update 之后再让权限检查读到「已接收」的旧快照
    const stale = { ...repo.rows[0] };
    await service.ack(BOB, HANDOFF_ID);
    const realUpdate = repo.update.getMockImplementation()!;
    repo.update.mockImplementationOnce(async (where, patch) => {
      // 先把库改成 acknowledged，再按原 where（draft|published）走一次必然 0 行
      repo.rows[0].status = "acknowledged";
      return realUpdate(where, patch);
    });
    repo.findOne.mockResolvedValueOnce(stale);
    repo.findOneOrFail.mockResolvedValueOnce(repo.rows[0]);
    expect(await codeOf(service.ack(BOB, HANDOFF_ID))).toBe(
      "SHIFT_HANDOFF_ALREADY_ACK",
    );
  });

  it("(b) 非接班人 ack → FORBIDDEN（403），接班人本人通过", async () => {
    const { service } = build({ rows: [makeRow({ status: "published" })] });

    expect(await codeOf(service.ack(CAROL, HANDOFF_ID))).toBe(
      "SHIFT_HANDOFF_FORBIDDEN",
    );
    expect(await codeOf(service.ack(ALICE, HANDOFF_ID))).toBe(
      "SHIFT_HANDOFF_FORBIDDEN",
    );

    const acked = await service.ack(BOB, HANDOFF_ID);
    expect(acked.status).toBe("acknowledged");
  });

  it("(b2) 管理员可以代接收（运维兜底）", async () => {
    const { service } = build({ rows: [makeRow({ status: "published" })] });
    const acked = await service.ack(ADMIN, HANDOFF_ID);
    expect(acked.status).toBe("acknowledged");
  });

  it("(c) draft 之外不可改；非交班人改他人单 → 404", async () => {
    const published = build({ rows: [makeRow({ status: "published" })] });
    expect(
      await codeOf(
        published.service.update(ALICE, HANDOFF_ID, { summary: "x" }),
      ),
    ).toBe("SHIFT_HANDOFF_INVALID_STATE");

    const others = build({ rows: [makeRow({ status: "draft" })] });
    expect(
      await codeOf(others.service.update(CAROL, HANDOFF_ID, { summary: "x" })),
    ).toBe("SHIFT_HANDOFF_NOT_FOUND");

    const draft = build({ rows: [makeRow({ status: "draft" })] });
    const updated = await draft.service.update(ALICE, HANDOFF_ID, {
      summary: "  夜间批次回滚待复核  ",
      teamKey: "",
      toUserId: "4",
    });
    expect(updated.summary).toBe("夜间批次回滚待复核");
    expect(updated.teamKey).toBeNull();
    expect(updated.toUserId).toBe("4");
  });

  it("(d) publish 缺接班人 → RECEIVER_REQUIRED；非交班人 publish → 404", async () => {
    const noReceiver = build({
      rows: [makeRow({ status: "draft", toUserId: null })],
    });
    expect(await codeOf(noReceiver.service.publish(ALICE, HANDOFF_ID))).toBe(
      "SHIFT_HANDOFF_RECEIVER_REQUIRED",
    );

    const others = build({ rows: [makeRow({ status: "draft" })] });
    expect(await codeOf(others.service.publish(CAROL, HANDOFF_ID))).toBe(
      "SHIFT_HANDOFF_NOT_FOUND",
    );

    const ok = build({ rows: [makeRow({ status: "draft" })] });
    const published = await ok.service.publish(ALICE, HANDOFF_ID);
    expect(published.status).toBe("published");
    expect(published.publishedAt).toBeInstanceOf(Date);
  });

  it("(e) 快照采集失败降级为 0 并记名 degraded，建单仍成功", async () => {
    // 按 SQL 分派：openTasks 与 pendingApprovals 失败，activeSessions 正常。
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('FROM "tasks"')) {
        throw new Error("relation tasks does not exist");
      }
      if (sql.includes("agent_approvals")) {
        throw new Error("boom");
      }
      return [{ count: 3 }];
    });
    const oncall = makeOncall(async () => {
      throw new Error("oncall unavailable");
    });
    const { service } = build({ query, oncall });

    const created = await service.create(ALICE, {
      shiftLabel: "2026-12-24 白班",
      teamKey: "ops",
    });

    expect(created.status).toBe("draft");
    expect(created.fromUserId).toBe("2");
    expect(created.context.openTasks).toEqual({ count: 0, items: [] });
    expect(created.context.pendingApprovals).toEqual({ count: 0 });
    expect(created.context.activeSessions).toEqual({ count: 3 });
    expect(created.context.oncall).toEqual([]);
    expect(created.context.degraded).toEqual([
      "openTasks",
      "pendingApprovals",
      "oncall",
    ]);
  });

  it("(e2) 快照采集成功时带真实计数与值班人", async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ count: 2 }])
      .mockResolvedValueOnce([
        { id: "t1", name: "夜间批次", status: "paused" },
        { id: "t2", name: "证书续期", status: "active" },
      ])
      .mockResolvedValueOnce([{ count: 1 }])
      .mockResolvedValueOnce([{ count: 4 }]);
    const oncall = makeOncall(async () => [
      { scheduleId: "s1", name: "默认值班", userId: 9, via: "rotation" },
    ]);
    const { service } = build({ query, oncall });

    const created = await service.create(ALICE, { shiftLabel: "白班" });
    expect(created.context.openTasks.count).toBe(2);
    expect(created.context.openTasks.items).toHaveLength(2);
    expect(created.context.pendingApprovals.count).toBe(1);
    expect(created.context.activeSessions.count).toBe(4);
    expect(created.context.oncall).toEqual([
      { scheduleId: "s1", name: "默认值班", userId: 9, via: "rotation" },
    ]);
    expect(created.context.degraded).toEqual([]);
    expect(created.toUserId).toBeNull();
  });

  it("(f) 接班人不存在 / 已停用 → RECEIVER_INVALID，不落库", async () => {
    const { service, repo } = build({ users: [ADMIN, ALICE, BOB] });
    expect(
      await codeOf(
        service.create(ALICE, { shiftLabel: "白班", toUserId: "ghost" }),
      ),
    ).toBe("SHIFT_HANDOFF_RECEIVER_INVALID");
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it("(g) 越权读他人交接单 → 404；管理员可读", async () => {
    const { service } = build({ rows: [makeRow({ status: "published" })] });
    expect(await codeOf(service.getOne(CAROL, HANDOFF_ID))).toBe(
      "SHIFT_HANDOFF_NOT_FOUND",
    );
    expect((await service.getOne(BOB, HANDOFF_ID)).id).toBe(HANDOFF_ID);
    expect((await service.getOne(ADMIN, HANDOFF_ID)).id).toBe(HANDOFF_ID);
  });
});
