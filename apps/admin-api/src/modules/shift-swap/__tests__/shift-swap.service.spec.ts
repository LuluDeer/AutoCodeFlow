import { FindOperator } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { OncallOverride } from "../../oncall/entities/oncall-override.entity";
import { ShiftSwapService } from "../shift-swap.service";
import { ShiftSwapError } from "../shift-swap.errors";
import type { ShiftSwap } from "../entities/shift-swap.entity";

/**
 * W7-5 换班申请与审批服务单测（假仓储 + 内存替身，未接真实 PG）。
 *
 * 覆盖本切片的核心判断与边界：
 *  (a) 创建校验：向自己发起 / 窗口非法 / 值班表不存在 / 目标用户不存在；
 *  (b) 对方同意 → pending_admin；拒绝 → rejected；非目标人 403；
 *  (c) 申请人撤销（pending_peer / pending_admin）→ cancelled；终态 409；
 *  (d) 管理员批准：同事务条件写 + 落 oncall_overrides + 回填 overrideId；
 *  (e) 重复审批 409；覆盖行插入失败整笔回滚并抛 OVERRIDE_FAILED；
 *  (f) 越权详情 404、非管理员审批 403；列表 scope 过滤与管理员 all 权限。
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

const SCHEDULE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SWAP_ID = "11111111-1111-4111-8111-111111111111";
const STARTS_AT = "2026-12-25T08:00:00.000Z";
const ENDS_AT = "2026-12-25T16:00:00.000Z";

const makeRow = (patch: Partial<ShiftSwap> = {}): ShiftSwap =>
  ({
    id: SWAP_ID,
    scheduleId: SCHEDULE_ID,
    requesterUserId: ALICE.id,
    targetUserId: BOB.id,
    startsAt: new Date(STARTS_AT),
    endsAt: new Date(ENDS_AT),
    reason: "家中有事",
    status: "pending_peer",
    peerRespondedAt: null,
    adminDecidedByUserId: null,
    adminDecidedAt: null,
    adminNote: null,
    overrideId: null,
    createdAt: new Date("2026-12-24T10:00:00.000Z"),
    updatedAt: new Date("2026-12-24T10:00:00.000Z"),
    ...patch,
  }) as ShiftSwap;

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

function makeSwapRepo(seed: ShiftSwap[] = []) {
  const rows: ShiftSwap[] = seed.map((row) => ({ ...row }));
  return {
    rows,
    create: jest.fn((input: Partial<ShiftSwap>) => ({
      ...makeRow(),
      ...input,
    })),
    insert: jest.fn(async (row: ShiftSwap) => {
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
    findAndCount: jest.fn(
      async ({
        where,
        skip,
        take,
      }: {
        where: Record<string, unknown> | Array<Record<string, unknown>>;
        order?: unknown;
        skip?: number;
        take?: number;
      }) => {
        const clauses = Array.isArray(where) ? where : [where];
        const matched = rows
          .filter((row) =>
            clauses.some((clause) =>
              matchWhere(
                clause ?? {},
                row as unknown as Record<string, unknown>,
              ),
            ),
          )
          .sort(
            (a, b) =>
              b.createdAt.getTime() - a.createdAt.getTime() ||
              b.id.localeCompare(a.id),
          );
        const start = skip ?? 0;
        const paged =
          take === undefined
            ? matched.slice(start)
            : matched.slice(start, start + take);
        return [paged, matched.length];
      },
    ),
    update: jest.fn(
      async (where: Record<string, unknown>, patch: Partial<ShiftSwap>) => {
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

function makeOverrideRepo() {
  const rows: Array<Record<string, unknown>> = [];
  return {
    rows,
    insert: jest.fn(async (row: Record<string, unknown>) => {
      rows.push({ ...row });
    }),
  };
}

const makeUsersRepo = (users: AuthUser[]) => ({
  findOne: jest.fn(
    async ({ where }: { where: Record<string, unknown> }) =>
      users.find((u) =>
        matchWhere(where, u as unknown as Record<string, unknown>),
      ) ?? null,
  ),
});

const makeOncall = (impl?: (id: string) => Promise<unknown>) => ({
  getSchedule: jest.fn(impl ?? (async () => ({ id: SCHEDULE_ID }))),
});

function makeDataSource(
  swapRepo: ReturnType<typeof makeSwapRepo>,
  overrideRepo: ReturnType<typeof makeOverrideRepo>,
) {
  return {
    transaction: jest.fn(async (cb: (manager: unknown) => Promise<unknown>) => {
      const swapSnapshot = swapRepo.rows.map((row) => ({ ...row }));
      const overrideSnapshot = overrideRepo.rows.map((row) => ({ ...row }));
      const manager = {
        getRepository: (entity: unknown) => {
          if (entity === OncallOverride) return overrideRepo;
          return swapRepo;
        },
      };
      try {
        return await cb(manager);
      } catch (err) {
        swapRepo.rows.length = 0;
        swapRepo.rows.push(...swapSnapshot);
        overrideRepo.rows.length = 0;
        overrideRepo.rows.push(...overrideSnapshot);
        throw err;
      }
    }),
  };
}

const makeAudit = () => ({ log: jest.fn(async () => undefined) });

const build = (
  opts: {
    rows?: ShiftSwap[];
    users?: AuthUser[];
    oncall?: { getSchedule: jest.Mock } | null;
    audit?: { log: jest.Mock } | null;
    overrideInsertError?: Error;
  } = {},
) => {
  const swapRepo = makeSwapRepo(opts.rows ?? []);
  const overrideRepo = makeOverrideRepo();
  if (opts.overrideInsertError) {
    overrideRepo.insert.mockRejectedValue(opts.overrideInsertError);
  }
  const usersRepo = makeUsersRepo(opts.users ?? [ADMIN, ALICE, BOB, CAROL]);
  const dataSource = makeDataSource(swapRepo, overrideRepo);
  const oncall = opts.oncall === undefined ? makeOncall() : opts.oncall;
  const audit = opts.audit ?? null;
  const service = new ShiftSwapService(
    swapRepo as never,
    usersRepo as never,
    dataSource as never,
    oncall as never,
    audit as never,
  );
  return { service, swapRepo, overrideRepo, dataSource, oncall, audit };
};

const codeOf = async (
  promise: Promise<unknown>,
): Promise<string | undefined> => {
  try {
    await promise;
  } catch (err) {
    return err instanceof ShiftSwapError ? err.errorCode : String(err);
  }
  return undefined;
};

const statusOf = async (
  promise: Promise<unknown>,
): Promise<number | undefined> => {
  try {
    await promise;
  } catch (err) {
    return err instanceof ShiftSwapError ? err.getStatus() : undefined;
  }
  return undefined;
};

describe("ShiftSwapService", () => {
  // ── 创建校验 ────────────────────────────────────────────────────────────

  describe("create", () => {
    it("成功创建：初始 pending_peer、申请人恒为当前用户并写审计", async () => {
      const audit = makeAudit();
      const { service, swapRepo } = build({ audit });

      const view = await service.create(ALICE, {
        scheduleId: SCHEDULE_ID,
        targetUserId: BOB.id,
        startsAt: STARTS_AT,
        endsAt: ENDS_AT,
        reason: "  家中有事  ",
      });

      expect(view.status).toBe("pending_peer");
      expect(view.requesterUserId).toBe(ALICE.id);
      expect(view.targetUserId).toBe(BOB.id);
      expect(view.reason).toBe("家中有事");
      expect(view.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(swapRepo.rows).toHaveLength(1);
      expect(swapRepo.rows[0].status).toBe("pending_peer");
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "shift_swap.create",
          resource: "shift_swap",
          userId: ALICE.id,
        }),
      );
    });

    it("向自己发起 → SELF_TARGET（400），不落库", async () => {
      const { service, swapRepo } = build();
      expect(
        await codeOf(
          service.create(ALICE, {
            scheduleId: SCHEDULE_ID,
            targetUserId: ALICE.id,
            startsAt: STARTS_AT,
            endsAt: ENDS_AT,
          }),
        ),
      ).toBe("SHIFT_SWAP_SELF_TARGET");
      expect(
        await statusOf(
          service.create(ALICE, {
            scheduleId: SCHEDULE_ID,
            targetUserId: ALICE.id,
            startsAt: STARTS_AT,
            endsAt: ENDS_AT,
          }),
        ),
      ).toBe(400);
      expect(swapRepo.rows).toHaveLength(0);
    });

    it("窗口非法（endsAt <= startsAt）→ INVALID_WINDOW（400）", async () => {
      const { service, swapRepo } = build();
      expect(
        await codeOf(
          service.create(ALICE, {
            scheduleId: SCHEDULE_ID,
            targetUserId: BOB.id,
            startsAt: ENDS_AT,
            endsAt: STARTS_AT,
          }),
        ),
      ).toBe("SHIFT_SWAP_INVALID_WINDOW");
      expect(
        await codeOf(
          service.create(ALICE, {
            scheduleId: SCHEDULE_ID,
            targetUserId: BOB.id,
            startsAt: STARTS_AT,
            endsAt: STARTS_AT,
          }),
        ),
      ).toBe("SHIFT_SWAP_INVALID_WINDOW");
      expect(
        await statusOf(
          service.create(ALICE, {
            scheduleId: SCHEDULE_ID,
            targetUserId: BOB.id,
            startsAt: ENDS_AT,
            endsAt: STARTS_AT,
          }),
        ),
      ).toBe(400);
      expect(swapRepo.rows).toHaveLength(0);
    });

    it("值班表不存在（OncallService 抛错）→ SCHEDULE_NOT_FOUND（404）", async () => {
      const oncall = makeOncall(async () => {
        throw new Error("ONCALL_SCHEDULE_NOT_FOUND");
      });
      const { service, swapRepo } = build({ oncall });

      expect(
        await codeOf(
          service.create(ALICE, {
            scheduleId: SCHEDULE_ID,
            targetUserId: BOB.id,
            startsAt: STARTS_AT,
            endsAt: ENDS_AT,
          }),
        ),
      ).toBe("SHIFT_SWAP_SCHEDULE_NOT_FOUND");
      expect(oncall.getSchedule).toHaveBeenCalledWith(SCHEDULE_ID);
      expect(swapRepo.rows).toHaveLength(0);
    });

    it("目标用户不存在或已停用 → TARGET_NOT_FOUND（404）", async () => {
      const inactive = { ...CAROL, isActive: false };
      const { service, swapRepo } = build({
        users: [ADMIN, ALICE, BOB, inactive],
      });

      expect(
        await codeOf(
          service.create(ALICE, {
            scheduleId: SCHEDULE_ID,
            targetUserId: 999,
            startsAt: STARTS_AT,
            endsAt: ENDS_AT,
          }),
        ),
      ).toBe("SHIFT_SWAP_TARGET_NOT_FOUND");
      expect(
        await codeOf(
          service.create(ALICE, {
            scheduleId: SCHEDULE_ID,
            targetUserId: inactive.id,
            startsAt: STARTS_AT,
            endsAt: ENDS_AT,
          }),
        ),
      ).toBe("SHIFT_SWAP_TARGET_NOT_FOUND");
      expect(swapRepo.rows).toHaveLength(0);
    });
  });

  // ── 对方同意 / 拒绝 ─────────────────────────────────────────────────────

  describe("peer response", () => {
    it("目标人同意：pending_peer → pending_admin，写 peerRespondedAt 并写审计", async () => {
      const audit = makeAudit();
      const { service, swapRepo } = build({
        rows: [makeRow({ status: "pending_peer" })],
        audit,
      });

      const view = await service.accept(BOB, SWAP_ID);

      expect(view.status).toBe("pending_admin");
      expect(view.peerRespondedAt).toBeInstanceOf(Date);
      expect(swapRepo.rows[0].status).toBe("pending_admin");
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "shift_swap.accept",
          resource: "shift_swap",
          resourceId: SWAP_ID,
        }),
      );
    });

    it("非目标人同意 / 拒绝 → FORBIDDEN（403），状态不变", async () => {
      const { service, swapRepo } = build({
        rows: [makeRow({ status: "pending_peer" })],
      });

      expect(await codeOf(service.accept(ALICE, SWAP_ID))).toBe(
        "SHIFT_SWAP_FORBIDDEN",
      );
      expect(await statusOf(service.accept(CAROL, SWAP_ID))).toBe(403);
      expect(await codeOf(service.reject(ADMIN, SWAP_ID))).toBe(
        "SHIFT_SWAP_FORBIDDEN",
      );
      expect(swapRepo.rows[0].status).toBe("pending_peer");
    });

    it("目标人拒绝：pending_peer → rejected，写 peerRespondedAt 并写审计", async () => {
      const audit = makeAudit();
      const { service, swapRepo } = build({
        rows: [makeRow({ status: "pending_peer" })],
        audit,
      });

      const view = await service.reject(BOB, SWAP_ID);

      expect(view.status).toBe("rejected");
      expect(view.peerRespondedAt).toBeInstanceOf(Date);
      expect(swapRepo.rows[0].status).toBe("rejected");
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: "shift_swap.reject" }),
      );
    });

    it("重复同意 / 对非 pending_peer 操作 → INVALID_STATE（409）", async () => {
      const { service, swapRepo } = build({
        rows: [makeRow({ status: "pending_peer" })],
      });

      await service.accept(BOB, SWAP_ID);
      expect(await codeOf(service.accept(BOB, SWAP_ID))).toBe(
        "SHIFT_SWAP_INVALID_STATE",
      );
      expect(await statusOf(service.reject(BOB, SWAP_ID))).toBe(409);
      expect(swapRepo.rows[0].status).toBe("pending_admin");
    });

    it("申请不存在 → NOT_FOUND（404）", async () => {
      const { service } = build();
      expect(await codeOf(service.accept(BOB, SWAP_ID))).toBe(
        "SHIFT_SWAP_NOT_FOUND",
      );
      expect(await statusOf(service.reject(BOB, SWAP_ID))).toBe(404);
    });
  });

  // ── 申请人撤销 ──────────────────────────────────────────────────────────

  describe("cancel", () => {
    it("申请人在 pending_peer / pending_admin 阶段可撤销 → cancelled", async () => {
      const audit = makeAudit();
      const { service, swapRepo } = build({
        rows: [makeRow({ status: "pending_peer" })],
        audit,
      });

      const view = await service.cancel(ALICE, SWAP_ID);
      expect(view.status).toBe("cancelled");
      expect(swapRepo.rows[0].status).toBe("cancelled");
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: "shift_swap.cancel" }),
      );

      const second = build({
        rows: [makeRow({ status: "pending_admin" })],
      });
      const view2 = await second.service.cancel(ALICE, SWAP_ID);
      expect(view2.status).toBe("cancelled");
    });

    it("非申请人撤销 → FORBIDDEN（403）", async () => {
      const { service, swapRepo } = build({
        rows: [makeRow({ status: "pending_peer" })],
      });
      expect(await codeOf(service.cancel(BOB, SWAP_ID))).toBe(
        "SHIFT_SWAP_FORBIDDEN",
      );
      expect(await statusOf(service.cancel(ADMIN, SWAP_ID))).toBe(403);
      expect(swapRepo.rows[0].status).toBe("pending_peer");
    });

    it("终态（approved / rejected / cancelled）撤销 → INVALID_STATE（409）", async () => {
      for (const status of ["approved", "rejected", "cancelled"] as const) {
        const { service } = build({ rows: [makeRow({ status })] });
        expect(await codeOf(service.cancel(ALICE, SWAP_ID))).toBe(
          "SHIFT_SWAP_INVALID_STATE",
        );
      }
    });
  });

  // ── 管理员审批 ──────────────────────────────────────────────────────────

  describe("decide", () => {
    it("批准：条件写 pending_admin → approved，同事务落 oncall_overrides 并回填 overrideId", async () => {
      const audit = makeAudit();
      const { service, swapRepo, overrideRepo, dataSource } = build({
        rows: [makeRow({ status: "pending_admin" })],
        audit,
      });

      const view = await service.decide(ADMIN, SWAP_ID, {
        decision: "approve",
        note: "  同意换班  ",
      });

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(view.status).toBe("approved");
      expect(view.adminDecidedByUserId).toBe(ADMIN.id);
      expect(view.adminDecidedAt).toBeInstanceOf(Date);
      expect(view.adminNote).toBe("同意换班");
      expect(view.overrideId).toMatch(/^[0-9a-f-]{36}$/);
      expect(swapRepo.rows[0].status).toBe("approved");
      expect(swapRepo.rows[0].overrideId).toBe(view.overrideId);

      expect(overrideRepo.rows).toHaveLength(1);
      expect(overrideRepo.rows[0]).toEqual(
        expect.objectContaining({
          id: view.overrideId,
          scheduleId: SCHEDULE_ID,
          userId: BOB.id,
          startsAt: new Date(STARTS_AT),
          endsAt: new Date(ENDS_AT),
        }),
      );
      expect(String(overrideRepo.rows[0].reason)).toContain("换班：#2 → #3");
      expect(String(overrideRepo.rows[0].reason)).toContain("家中有事");
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "shift_swap.approve",
          resource: "shift_swap",
          resourceId: SWAP_ID,
        }),
      );
    });

    it("重复批准 / 非 pending_admin 审批 → INVALID_STATE（409），不重复落覆盖", async () => {
      const { service, overrideRepo } = build({
        rows: [makeRow({ status: "pending_admin" })],
      });

      await service.decide(ADMIN, SWAP_ID, { decision: "approve" });
      expect(
        await codeOf(service.decide(ADMIN, SWAP_ID, { decision: "approve" })),
      ).toBe("SHIFT_SWAP_INVALID_STATE");
      expect(
        await statusOf(service.decide(ADMIN, SWAP_ID, { decision: "reject" })),
      ).toBe(409);
      expect(overrideRepo.rows).toHaveLength(1);

      const peer = build({ rows: [makeRow({ status: "pending_peer" })] });
      expect(
        await codeOf(
          peer.service.decide(ADMIN, SWAP_ID, { decision: "approve" }),
        ),
      ).toBe("SHIFT_SWAP_INVALID_STATE");
      expect(peer.overrideRepo.rows).toHaveLength(0);
    });

    it("非管理员审批 → FORBIDDEN（403）", async () => {
      const { service, swapRepo } = build({
        rows: [makeRow({ status: "pending_admin" })],
      });
      expect(
        await codeOf(service.decide(ALICE, SWAP_ID, { decision: "approve" })),
      ).toBe("SHIFT_SWAP_FORBIDDEN");
      expect(
        await statusOf(service.decide(BOB, SWAP_ID, { decision: "reject" })),
      ).toBe(403);
      expect(swapRepo.rows[0].status).toBe("pending_admin");
    });

    it("覆盖行插入失败：事务回滚，状态保持 pending_admin，抛 OVERRIDE_FAILED（500）", async () => {
      const { service, swapRepo, overrideRepo } = build({
        rows: [makeRow({ status: "pending_admin" })],
        overrideInsertError: new Error("insert failed"),
      });

      expect(
        await codeOf(service.decide(ADMIN, SWAP_ID, { decision: "approve" })),
      ).toBe("SHIFT_SWAP_OVERRIDE_FAILED");
      expect(
        await statusOf(service.decide(ADMIN, SWAP_ID, { decision: "approve" })),
      ).toBe(500);
      expect(swapRepo.rows[0].status).toBe("pending_admin");
      expect(swapRepo.rows[0].overrideId).toBeNull();
      expect(swapRepo.rows[0].adminDecidedByUserId).toBeNull();
      expect(overrideRepo.rows).toHaveLength(0);
    });

    it("驳回：pending_admin → rejected，写审批字段与备注并写审计", async () => {
      const audit = makeAudit();
      const { service, swapRepo, overrideRepo } = build({
        rows: [makeRow({ status: "pending_admin" })],
        audit,
      });

      const view = await service.decide(ADMIN, SWAP_ID, {
        decision: "reject",
        note: "人手不足",
      });

      expect(view.status).toBe("rejected");
      expect(view.adminDecidedByUserId).toBe(ADMIN.id);
      expect(view.adminDecidedAt).toBeInstanceOf(Date);
      expect(view.adminNote).toBe("人手不足");
      expect(view.overrideId).toBeNull();
      expect(swapRepo.rows[0].status).toBe("rejected");
      expect(overrideRepo.rows).toHaveLength(0);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: "shift_swap.admin_reject" }),
      );
    });
  });

  // ── 可见性 / 列表 ───────────────────────────────────────────────────────

  describe("visibility and list", () => {
    it("详情：申请人 / 目标人 / 管理员可见；无关用户 404", async () => {
      const { service } = build({
        rows: [makeRow({ status: "pending_peer" })],
      });

      expect((await service.get(ALICE, SWAP_ID)).id).toBe(SWAP_ID);
      expect((await service.get(BOB, SWAP_ID)).id).toBe(SWAP_ID);
      expect((await service.get(ADMIN, SWAP_ID)).id).toBe(SWAP_ID);
      expect(await codeOf(service.get(CAROL, SWAP_ID))).toBe(
        "SHIFT_SWAP_NOT_FOUND",
      );
      expect(await statusOf(service.get(CAROL, SWAP_ID))).toBe(404);
      expect(
        await codeOf(
          service.get(ALICE, "99999999-9999-4999-8999-999999999999"),
        ),
      ).toBe("SHIFT_SWAP_NOT_FOUND");
    });

    it("列表 scope：mine / to_review / all（仅 ADMIN），按 createdAt 倒序分页", async () => {
      const rows = [
        makeRow({
          id: "11111111-1111-4111-8111-111111111111",
          requesterUserId: ALICE.id,
          targetUserId: BOB.id,
          status: "pending_peer",
          createdAt: new Date("2026-12-24T10:00:00.000Z"),
        }),
        makeRow({
          id: "22222222-2222-4222-8222-222222222222",
          requesterUserId: CAROL.id,
          targetUserId: ALICE.id,
          status: "pending_peer",
          createdAt: new Date("2026-12-24T11:00:00.000Z"),
        }),
        makeRow({
          id: "33333333-3333-4333-8333-333333333333",
          requesterUserId: BOB.id,
          targetUserId: CAROL.id,
          status: "pending_peer",
          createdAt: new Date("2026-12-24T12:00:00.000Z"),
        }),
        makeRow({
          id: "44444444-4444-4444-8444-444444444444",
          requesterUserId: ALICE.id,
          targetUserId: CAROL.id,
          status: "approved",
          createdAt: new Date("2026-12-24T09:00:00.000Z"),
        }),
      ];
      const { service } = build({ rows });

      const mine = await service.list(ALICE, { page: 1, pageSize: 20 });
      expect(mine.items.map((x) => x.id)).toEqual([
        rows[1].id,
        rows[0].id,
        rows[3].id,
      ]);
      expect(mine.total).toBe(3);

      const toReview = await service.list(ALICE, {
        page: 1,
        pageSize: 20,
        scope: "to_review",
      });
      expect(toReview.items.map((x) => x.id)).toEqual([rows[1].id]);

      expect(
        await codeOf(
          service.list(ALICE, { page: 1, pageSize: 20, scope: "all" }),
        ),
      ).toBe("SHIFT_SWAP_FORBIDDEN");

      const all = await service.list(ADMIN, {
        page: 1,
        pageSize: 20,
        scope: "all",
      });
      expect(all.items.map((x) => x.id)).toEqual([
        rows[2].id,
        rows[1].id,
        rows[0].id,
        rows[3].id,
      ]);
      expect(all.total).toBe(4);

      const paged = await service.list(ADMIN, {
        page: 2,
        pageSize: 2,
        scope: "all",
      });
      expect(paged.items.map((x) => x.id)).toEqual([rows[0].id, rows[3].id]);
      expect(paged.total).toBe(4);
      expect(paged.totalPages).toBe(2);

      const adminMine = await service.list(ADMIN, { page: 1, pageSize: 20 });
      expect(adminMine.items).toEqual([]);
    });
  });
});
