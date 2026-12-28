import { FindOperator } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ApprovalDelegationService } from "../approval-delegation.service";

/**
 * W6-1 审批外出委托服务单测（假仓储 + 内存替身，未接真实 PG）。
 *
 * 覆盖：
 *  (a) 时间窗：结束 <= 开始 → 400；非法时间串 → 400；
 *  (b) 委托给自己 → 400；
 *  (c) 同一委托人同来源时间窗重叠 → 409，首尾相接 / 已停用不阻塞；
 *  (d) 普通用户不能代他人建委托（403），ADMIN 可代建；
 *  (e) 非委托人改 / 删 / 手动提醒 → 404（不暴露存在性）；ADMIN 放行；
 *  (f) effective：多命中取 startsAt 最新，过期不命中；非本人非 ADMIN → 403；
 *  (g) mine：按 delegator / delegate 分组；
 *  (h) 提醒扫描：只发当前生效委托、遵守节流锚点、停用不扫、通知缺席不抛错。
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

interface Row {
  id: string;
  delegatorUserId: string;
  delegateUserId: string;
  sourceScope: "all" | "agent_approval" | "employee_grant_request";
  startsAt: Date;
  endsAt: Date;
  reason: string | null;
  enabled: boolean;
  lastNotifiedAt: Date | null;
  createdByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const asTime = (value: unknown): number =>
  value instanceof Date ? value.getTime() : new Date(String(value)).getTime();

const matchField = (cond: unknown, value: unknown): boolean => {
  if (cond instanceof FindOperator) {
    switch (cond.type) {
      case "in":
        return (cond.value as unknown[]).includes(value);
      case "lessThan":
        return asTime(value) < asTime(cond.value);
      case "lessThanOrEqual":
        return asTime(value) <= asTime(cond.value);
      case "moreThan":
        return asTime(value) > asTime(cond.value);
      case "moreThanOrEqual":
        return asTime(value) >= asTime(cond.value);
      default:
        return false;
    }
  }
  if (Array.isArray(cond)) return cond.includes(value);
  return value === cond;
};

const matchAll = (
  where: Record<string, unknown> | undefined,
  row: Record<string, unknown>,
): boolean =>
  !where ||
  Object.entries(where).every(([key, cond]) =>
    cond === undefined ? true : matchField(cond, row[key]),
  );

interface FindOptions {
  where?: Record<string, unknown>;
  order?: Record<string, "ASC" | "DESC">;
  take?: number;
}

function makeDelegationRepo(seed: Row[]) {
  const rows: Row[] = seed.map((row) => ({ ...row }));
  let seq = rows.length;
  return {
    rows,
    find: jest.fn(async (opts?: FindOptions) => {
      let out = rows.filter((row) =>
        matchAll(opts?.where, row as unknown as Record<string, unknown>),
      );
      const order = opts?.order ?? {};
      const keys = Object.keys(order);
      if (keys.length > 0) {
        const [key] = keys;
        const dir = order[key] === "DESC" ? -1 : 1;
        out = out.slice().sort((a, b) => {
          const av = asTime((a as unknown as Record<string, unknown>)[key]);
          const bv = asTime((b as unknown as Record<string, unknown>)[key]);
          return (av - bv) * dir;
        });
      }
      if (opts?.take !== undefined) out = out.slice(0, opts.take);
      return out;
    }),
    findOne: jest.fn(
      async (opts: { where: Record<string, unknown> }) =>
        rows.find((row) =>
          matchAll(opts.where, row as unknown as Record<string, unknown>),
        ) ?? null,
    ),
    findOneOrFail: jest.fn(async (opts: { where: Record<string, unknown> }) => {
      const found = rows.find((row) =>
        matchAll(opts.where, row as unknown as Record<string, unknown>),
      );
      if (!found) throw new Error("not found");
      return found;
    }),
    create: jest.fn((input: Partial<Row>) => {
      seq += 1;
      const now = new Date("2026-12-24T00:00:00Z");
      return {
        ...input,
        id: `dlg-${seq}`,
        lastNotifiedAt: input.lastNotifiedAt ?? null,
        createdAt: now,
        updatedAt: now,
      } as Row;
    }),
    insert: jest.fn(async (row: Row) => {
      rows.push({ ...row });
      return { identifiers: [{ id: row.id }] };
    }),
    update: jest.fn(
      async (
        where: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        let affected = 0;
        for (const row of rows) {
          if (!matchAll(where, row as unknown as Record<string, unknown>)) {
            continue;
          }
          Object.assign(row, patch);
          affected += 1;
        }
        return { affected };
      },
    ),
    delete: jest.fn(async (where: Record<string, unknown>) => {
      let affected = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matchAll(where, rows[i] as unknown as Record<string, unknown>)) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    }),
  };
}

function makeUserRepo(
  users: Array<{ id: number; username: string; isActive: boolean }>,
) {
  return {
    findOne: jest.fn(
      async (opts: { where: { id?: unknown } }) =>
        users.find((u) =>
          matchAll(opts.where, u as unknown as Record<string, unknown>),
        ) ?? null,
    ),
    find: jest.fn(async (opts: { where: { id?: unknown } }) =>
      users.filter((u) =>
        matchAll(opts.where, u as unknown as Record<string, unknown>),
      ),
    ),
  };
}

const USERS = [
  { id: 1, username: "admin", isActive: true },
  { id: 2, username: "alice", isActive: true },
  { id: 3, username: "bob", isActive: true },
  { id: 4, username: "carol", isActive: false },
];

const at = (iso: string): Date => new Date(iso);

function makeService(
  seed: Row[],
  notifier: { create: jest.Mock } | null = null,
) {
  const repo = makeDelegationRepo(seed);
  const users = makeUserRepo(USERS);
  const service = new ApprovalDelegationService(
    repo as never,
    users as never,
    notifier as never,
    null,
    null,
  );
  return { service, repo, users };
}

const seedRow = (over: Partial<Row> = {}): Row => ({
  id: "seed-1",
  delegatorUserId: String(ALICE.id),
  delegateUserId: String(BOB.id),
  sourceScope: "all",
  startsAt: at("2026-12-24T09:00:00Z"),
  endsAt: at("2026-12-24T18:00:00Z"),
  reason: null,
  enabled: true,
  lastNotifiedAt: null,
  createdByUserId: String(ALICE.id),
  createdAt: at("2026-12-20T00:00:00Z"),
  updatedAt: at("2026-12-20T00:00:00Z"),
  ...over,
});

describe("ApprovalDelegationService", () => {
  it("时间窗：结束不晚于开始 / 非法时间串 → WINDOW_INVALID", async () => {
    const { service } = makeService([]);

    await expect(
      service.create(ALICE, {
        delegateUserId: String(BOB.id),
        startsAt: "2026-12-24T18:00:00Z",
        endsAt: "2026-12-24T09:00:00Z",
      }),
    ).rejects.toMatchObject({
      errorCode: "APPROVAL_DELEGATION_WINDOW_INVALID",
    });

    await expect(
      service.create(ALICE, {
        delegateUserId: String(BOB.id),
        startsAt: "not-a-date",
        endsAt: "2026-12-24T09:00:00Z",
      }),
    ).rejects.toMatchObject({
      errorCode: "APPROVAL_DELEGATION_WINDOW_INVALID",
    });

    // 零长度窗口同样非法（与库级 CHECK endsAt > startsAt 同口径）。
    await expect(
      service.create(ALICE, {
        delegateUserId: String(BOB.id),
        startsAt: "2026-12-24T09:00:00Z",
        endsAt: "2026-12-24T09:00:00Z",
      }),
    ).rejects.toMatchObject({
      errorCode: "APPROVAL_DELEGATION_WINDOW_INVALID",
    });
  });

  it("委托给自己 → SELF_DELEGATION", async () => {
    const { service, repo } = makeService([]);
    await expect(
      service.create(ALICE, {
        delegateUserId: String(ALICE.id),
        startsAt: "2026-12-24T09:00:00Z",
        endsAt: "2026-12-24T18:00:00Z",
      }),
    ).rejects.toMatchObject({
      errorCode: "APPROVAL_DELEGATION_SELF_DELEGATION",
    });
    expect(repo.rows).toHaveLength(0);
  });

  it("同一委托人同来源时间窗重叠 → OVERLAP；首尾相接 / 已停用 / 不同来源不阻塞", async () => {
    const { service } = makeService([seedRow()]);

    await expect(
      service.create(ALICE, {
        delegateUserId: String(ADMIN.id),
        startsAt: "2026-12-24T17:00:00Z",
        endsAt: "2026-12-24T20:00:00Z",
      }),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_DELEGATION_OVERLAP" });

    // 首尾相接（prev.endsAt === next.startsAt）不算重叠。
    const adjacent = await service.create(ALICE, {
      delegateUserId: String(ADMIN.id),
      startsAt: "2026-12-24T18:00:00Z",
      endsAt: "2026-12-24T20:00:00Z",
    });
    expect(adjacent.delegateUserId).toBe(String(ADMIN.id));

    // 已停用的历史窗口不阻塞。
    const { service: withDisabled } = makeService([
      seedRow({ enabled: false }),
    ]);
    const afterDisabled = await withDisabled.create(ALICE, {
      delegateUserId: String(ADMIN.id),
      startsAt: "2026-12-24T10:00:00Z",
      endsAt: "2026-12-24T12:00:00Z",
    });
    expect(afterDisabled.sourceScope).toBe("all");
  });

  it("不同来源可以并存；all 与具体来源重叠仍判冲突", async () => {
    const { service } = makeService([
      seedRow({ sourceScope: "agent_approval" }),
    ]);

    // 具体来源不同：不冲突。
    const ok = await service.create(ALICE, {
      delegateUserId: String(ADMIN.id),
      sourceScope: "employee_grant_request",
      startsAt: "2026-12-24T10:00:00Z",
      endsAt: "2026-12-24T12:00:00Z",
    });
    expect(ok.sourceScope).toBe("employee_grant_request");

    // all 覆盖全部来源：与已存在的 agent_approval 冲突。
    await expect(
      service.create(ALICE, {
        delegateUserId: String(ADMIN.id),
        sourceScope: "all",
        startsAt: "2026-12-24T10:00:00Z",
        endsAt: "2026-12-24T12:00:00Z",
      }),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_DELEGATION_OVERLAP" });
  });

  it("普通用户不能代他人建委托（403）；ADMIN 可代建", async () => {
    const { service } = makeService([]);

    await expect(
      service.create(ALICE, {
        delegatorUserId: String(BOB.id),
        delegateUserId: String(ADMIN.id),
        startsAt: "2026-12-24T09:00:00Z",
        endsAt: "2026-12-24T18:00:00Z",
      }),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_DELEGATION_FORBIDDEN" });

    const created = await service.create(ADMIN, {
      delegatorUserId: String(ALICE.id),
      delegateUserId: String(BOB.id),
      startsAt: "2026-12-24T09:00:00Z",
      endsAt: "2026-12-24T18:00:00Z",
    });
    expect(created.delegatorUserId).toBe(String(ALICE.id));
    expect(created.createdByUserId).toBe(String(ADMIN.id));
  });

  it("受托人停用 / 账号不存在 → USER_INVALID", async () => {
    const { service } = makeService([]);
    await expect(
      service.create(ALICE, {
        delegateUserId: "4",
        startsAt: "2026-12-24T09:00:00Z",
        endsAt: "2026-12-24T18:00:00Z",
      }),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_DELEGATION_USER_INVALID" });

    await expect(
      service.create(ALICE, {
        delegateUserId: "999",
        startsAt: "2026-12-24T09:00:00Z",
        endsAt: "2026-12-24T18:00:00Z",
      }),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_DELEGATION_USER_INVALID" });
  });

  it("非委托人改 / 删 / 手动提醒一律 404；ADMIN 与委托人本人放行", async () => {
    const notifier = { create: jest.fn(async () => ({})) };
    const { service, repo } = makeService([seedRow()], notifier);

    // 受托人 bob 也不能改别人的委托。
    await expect(
      service.update(BOB, "seed-1", { reason: "hijack" }),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_DELEGATION_NOT_FOUND" });
    await expect(service.remove(BOB, "seed-1")).rejects.toMatchObject({
      errorCode: "APPROVAL_DELEGATION_NOT_FOUND",
    });
    await expect(service.notifyDelegate(BOB, "seed-1")).rejects.toMatchObject({
      errorCode: "APPROVAL_DELEGATION_NOT_FOUND",
    });
    // 缺失行同样是 404，不区分「不存在」与「无权限」。
    await expect(service.remove(ALICE, "missing")).rejects.toMatchObject({
      errorCode: "APPROVAL_DELEGATION_NOT_FOUND",
    });

    // 委托人本人可改。
    const updated = await service.update(ALICE, "seed-1", {
      reason: "年假",
      enabled: false,
    });
    expect(updated.reason).toBe("年假");
    expect(updated.enabled).toBe(false);
    expect(updated.status).toBe("disabled");

    // ADMIN 可改他人委托。
    const byAdmin = await service.update(ADMIN, "seed-1", { enabled: true });
    expect(byAdmin.enabled).toBe(true);

    // 手动提醒：投递成功刷新 lastNotifiedAt。
    const notified = await service.notifyDelegate(ALICE, "seed-1");
    expect(notified.delivered).toBe(true);
    expect(notified.reason).toBeNull();
    expect(repo.rows[0].lastNotifiedAt).toBeInstanceOf(Date);

    // 委托人本人可删。
    await service.remove(ALICE, "seed-1");
    expect(repo.rows.find((r) => r.id === "seed-1")).toBeUndefined();
  });

  it("effective：多命中取 startsAt 最新；过期不命中；非本人非 ADMIN → 403", async () => {
    const older = seedRow({
      id: "dlg-old",
      delegateUserId: String(BOB.id),
      startsAt: at("2026-12-24T08:00:00Z"),
      endsAt: at("2026-12-24T20:00:00Z"),
      createdAt: at("2026-12-19T00:00:00Z"),
    });
    const newer = seedRow({
      id: "dlg-new",
      delegatorUserId: String(ADMIN.id),
      delegateUserId: String(BOB.id),
      startsAt: at("2026-12-24T12:00:00Z"),
      endsAt: at("2026-12-24T20:00:00Z"),
      createdAt: at("2026-12-21T00:00:00Z"),
    });
    const expired = seedRow({
      id: "dlg-expired",
      delegateUserId: String(BOB.id),
      startsAt: at("2026-12-20T08:00:00Z"),
      endsAt: at("2026-12-20T20:00:00Z"),
    });
    const { service } = makeService([older, newer, expired]);

    const hit = await service.effective(BOB, {
      at: "2026-12-24T13:00:00Z",
    });
    expect(hit.matchedCount).toBe(2);
    expect(hit.delegation?.id).toBe("dlg-new");

    // startsAt 尚未到的委托不算命中。
    const early = await service.effective(BOB, {
      at: "2026-12-24T09:00:00Z",
    });
    expect(early.matchedCount).toBe(1);
    expect(early.delegation?.id).toBe("dlg-old");

    // 来源过滤：sourceScope=all 覆盖具体来源。
    const bySource = await service.effective(BOB, {
      userId: String(BOB.id),
      source: "employee_grant_request",
      at: "2026-12-24T13:00:00Z",
    });
    expect(bySource.delegation?.id).toBe("dlg-new");

    await expect(
      service.effective(ALICE, { userId: String(BOB.id) }),
    ).rejects.toMatchObject({ errorCode: "APPROVAL_DELEGATION_FORBIDDEN" });

    const byAdmin = await service.effective(ADMIN, {
      userId: String(BOB.id),
      at: "2026-12-24T13:00:00Z",
    });
    expect(byAdmin.delegation?.id).toBe("dlg-new");
  });

  it("mine：按委托人 / 受托人分组并解析用户名", async () => {
    const given = seedRow({ id: "given-1" });
    const received = seedRow({
      id: "received-1",
      delegatorUserId: String(ADMIN.id),
      delegateUserId: String(ALICE.id),
      startsAt: at("2026-12-25T09:00:00Z"),
      endsAt: at("2026-12-25T18:00:00Z"),
    });
    const { service } = makeService([given, received]);

    const mine = await service.mine(ALICE);
    expect(mine.given.map((r) => r.id)).toEqual(["given-1"]);
    expect(mine.received.map((r) => r.id)).toEqual(["received-1"]);
    expect(mine.given[0].delegateUsername).toBe("bob");
    expect(mine.received[0].delegatorUsername).toBe("admin");
  });

  it("提醒扫描：只发当前生效委托、遵守节流、停用不扫、通知缺席不抛错", async () => {
    const active = seedRow({ id: "active" });
    const disabled = seedRow({ id: "disabled", enabled: false });
    const future = seedRow({
      id: "future",
      startsAt: at("2026-12-25T09:00:00Z"),
      endsAt: at("2026-12-25T18:00:00Z"),
    });
    const recentlyNotified = seedRow({
      id: "recent",
      startsAt: at("2026-12-24T08:00:00Z"),
      endsAt: at("2026-12-24T20:00:00Z"),
      lastNotifiedAt: at("2026-12-24T11:00:00Z"),
    });

    const notifier = { create: jest.fn(async (_input: unknown) => ({})) };
    const { service, repo } = makeService(
      [active, disabled, future, recentlyNotified],
      notifier,
    );

    const result = await service.remindBody(at("2026-12-24T13:00:00Z"));
    expect(result.scanned).toBe(2);
    expect(result.notified).toBe(1);
    expect(result.skipped).toBe(1);
    expect(notifier.create).toHaveBeenCalledTimes(1);
    expect(notifier.create.mock.calls[0][0]).toMatchObject({
      userId: BOB.id,
      kind: "approval_delegation.reminder",
    });
    expect(repo.rows.find((r) => r.id === "active")?.lastNotifiedAt).toEqual(
      at("2026-12-24T13:00:00Z"),
    );

    // 通知服务缺席：不抛错、不写 lastNotifiedAt。
    const { service: noNotifier, repo: repo2 } = makeService([seedRow()], null);
    const result2 = await noNotifier.remindBody(at("2026-12-24T13:00:00Z"));
    expect(result2.notified).toBe(0);
    expect(repo2.rows[0].lastNotifiedAt).toBeNull();
  });
});
