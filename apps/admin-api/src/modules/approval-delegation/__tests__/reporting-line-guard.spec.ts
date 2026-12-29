import { FindOperator } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { ApprovalDelegationService } from "../approval-delegation.service";
import {
  DelegationReportingLineError,
  assertNoDelegationAuthorityDowngrade,
  assertNoDelegationCycle,
  compareDelegationAuthority,
  isDelegationEffectiveAt,
  type DelegationEdgeLike,
} from "../reporting-line-guard.util";

/**
 * Wave 59 切片 A5：审批委托「汇报线 / 越级 / 成环」最小约束单测（假仓储 + 内存替身）。
 *
 * 事实边界：users 无汇报线字段，只用平台角色（admin>user）与 project_members
 * 的共同项目角色（viewer<editor<admin）作为可证伪的权限可比事实；缺失即不可比。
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

interface Row extends DelegationEdgeLike {
  reason: string | null;
  lastNotifiedAt: Date | null;
  createdByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface UserRow {
  id: number;
  username: string;
  role: UserRole | undefined;
  isActive: boolean;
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

function makeDelegationRepo(seed: Row[]) {
  const rows: Row[] = seed.map((row) => ({ ...row }));
  let seq = rows.length;
  return {
    rows,
    find: jest.fn(
      async (opts?: {
        where?: Record<string, unknown>;
        order?: Record<string, "ASC" | "DESC">;
        take?: number;
      }) => {
        let out = rows.filter((row) =>
          matchAll(opts?.where, row as unknown as Record<string, unknown>),
        );
        const order = opts?.order ?? {};
        const keys = Object.keys(order);
        if (keys.length > 0) {
          const [key] = keys;
          const dir = order[key] === "DESC" ? -1 : 1;
          out = out
            .slice()
            .sort(
              (a, b) =>
                (asTime((a as unknown as Record<string, unknown>)[key]) -
                  asTime((b as unknown as Record<string, unknown>)[key])) *
                dir,
            );
        }
        if (opts?.take !== undefined) out = out.slice(0, opts.take);
        return out;
      },
    ),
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
    delete: jest.fn(async () => ({ affected: 0 })),
  };
}

function makeUserRepo(users: UserRow[]) {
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

function makeProjectMemberRepo(
  rows: Array<{ projectId: string; userId: number; role: string }>,
) {
  return {
    rows,
    find: jest.fn(async (opts: { where: { userId?: unknown } }) =>
      rows.filter((row) =>
        matchAll(opts.where, row as unknown as Record<string, unknown>),
      ),
    ),
  };
}

const at = (iso: string): Date => new Date(iso);

const seedRow = (over: Partial<Row> = {}): Row => ({
  id: "seed-1",
  delegatorUserId: String(ALICE.id),
  delegateUserId: String(BOB.id),
  sourceScope: "all",
  startsAt: at("2026-12-24T09:00:00Z"),
  endsAt: at("2026-12-24T18:00:00Z"),
  enabled: true,
  reason: null,
  lastNotifiedAt: null,
  createdByUserId: String(ALICE.id),
  createdAt: at("2026-12-20T00:00:00Z"),
  updatedAt: at("2026-12-20T00:00:00Z"),
  ...over,
});

const USERS_WITH_ROLES: UserRow[] = [
  { id: 1, username: "admin", role: UserRole.ADMIN, isActive: true },
  { id: 2, username: "alice", role: UserRole.USER, isActive: true },
  { id: 3, username: "bob", role: UserRole.USER, isActive: true },
  { id: 4, username: "carol", role: UserRole.USER, isActive: false },
];

function makeService(
  seed: Row[],
  opts: {
    users?: UserRow[];
    projectMembers?: Array<{
      projectId: string;
      userId: number;
      role: string;
    }>;
  } = {},
) {
  const repo = makeDelegationRepo(seed);
  const users = makeUserRepo(opts.users ?? USERS_WITH_ROLES);
  const projectMembers = makeProjectMemberRepo(opts.projectMembers ?? []);
  const service = new ApprovalDelegationService(
    repo as never,
    users as never,
    null,
    null,
    null,
    projectMembers as never,
  );
  return { service, repo, users, projectMembers };
}

describe("reporting-line-guard · 权限可比性", () => {
  it("平台角色：ADMIN 委托给 USER → higher（禁止）；USER 委托给 ADMIN → lower（允许）", () => {
    expect(
      compareDelegationAuthority(
        { userId: "1", role: UserRole.ADMIN },
        { userId: "2", role: UserRole.USER },
      ),
    ).toBe("higher");
    expect(
      compareDelegationAuthority(
        { userId: "2", role: UserRole.USER },
        { userId: "1", role: UserRole.ADMIN },
      ),
    ).toBe("lower");
  });

  it("角色缺失（旧数据 / 极简替身）→ incomparable，不拦截", () => {
    expect(
      compareDelegationAuthority(
        { userId: "2", role: undefined },
        { userId: "3", role: UserRole.USER },
      ),
    ).toBe("incomparable");
  });

  it("同平台角色：共同项目 admin > editor → higher；反向 lower", () => {
    expect(
      compareDelegationAuthority(
        {
          userId: "2",
          role: UserRole.USER,
          projectRoles: [{ projectId: "p1", role: "admin" }],
        },
        {
          userId: "3",
          role: UserRole.USER,
          projectRoles: [{ projectId: "p1", role: "editor" }],
        },
      ),
    ).toBe("higher");
    expect(
      compareDelegationAuthority(
        {
          userId: "2",
          role: UserRole.USER,
          projectRoles: [{ projectId: "p1", role: "viewer" }],
        },
        {
          userId: "3",
          role: UserRole.USER,
          projectRoles: [{ projectId: "p1", role: "admin" }],
        },
      ),
    ).toBe("lower");
  });

  it("无共同项目 / 混合方向 → incomparable（不猜）", () => {
    expect(
      compareDelegationAuthority(
        {
          userId: "2",
          role: UserRole.USER,
          projectRoles: [{ projectId: "p1", role: "admin" }],
        },
        {
          userId: "3",
          role: UserRole.USER,
          projectRoles: [{ projectId: "p2", role: "viewer" }],
        },
      ),
    ).toBe("incomparable");
    expect(
      compareDelegationAuthority(
        {
          userId: "2",
          role: UserRole.USER,
          projectRoles: [
            { projectId: "p1", role: "admin" },
            { projectId: "p2", role: "viewer" },
          ],
        },
        {
          userId: "3",
          role: UserRole.USER,
          projectRoles: [
            { projectId: "p1", role: "editor" },
            { projectId: "p2", role: "editor" },
          ],
        },
      ),
    ).toBe("incomparable");
  });

  it("assertNoDelegationAuthorityDowngrade：higher 抛 403 + 结构化 reason", () => {
    try {
      assertNoDelegationAuthorityDowngrade({
        delegator: { userId: "1", role: UserRole.ADMIN },
        delegate: { userId: "2", role: UserRole.USER },
      });
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(DelegationReportingLineError);
      expect((err as DelegationReportingLineError).errorCode).toBe(
        "APPROVAL_DELEGATION_FORBIDDEN",
      );
      expect((err as DelegationReportingLineError).params.reason).toBe(
        "DELEGATION_AUTHORITY_DOWNGRADE",
      );
    }
  });
});

describe("reporting-line-guard · 委托环与生效过滤", () => {
  const candidate = {
    delegatorUserId: "2",
    delegateUserId: "3",
    sourceScope: "all" as const,
    startsAt: at("2026-12-24T09:00:00Z"),
    endsAt: at("2026-12-24T18:00:00Z"),
  };

  it("直接回环：已有 A→B 时新增 B→A → DELEGATION_CHAIN_CYCLE", () => {
    const existing: DelegationEdgeLike = {
      id: "e1",
      delegatorUserId: "2",
      delegateUserId: "3",
      sourceScope: "all",
      startsAt: at("2026-12-24T09:00:00Z"),
      endsAt: at("2026-12-24T18:00:00Z"),
      enabled: true,
    };
    expect(() =>
      assertNoDelegationCycle({
        ...candidate,
        delegatorUserId: "3",
        delegateUserId: "2",
        edges: [existing],
      }),
    ).toThrow(DelegationReportingLineError);
  });

  it("三节点环：已有 B→C、C→A 时新增 A→B → 拒绝", () => {
    const edges: DelegationEdgeLike[] = [
      {
        id: "e1",
        delegatorUserId: "3",
        delegateUserId: "4",
        sourceScope: "all",
        startsAt: at("2026-12-24T09:00:00Z"),
        endsAt: at("2026-12-24T18:00:00Z"),
        enabled: true,
      },
      {
        id: "e2",
        delegatorUserId: "4",
        delegateUserId: "2",
        sourceScope: "all",
        startsAt: at("2026-12-24T09:00:00Z"),
        endsAt: at("2026-12-24T18:00:00Z"),
        enabled: true,
      },
    ];
    expect(() => assertNoDelegationCycle({ ...candidate, edges })).toThrow(
      /DELEGATION_CHAIN_CYCLE|不能形成审批委托环|该委托会形成审批委托环/,
    );
  });

  it("过期 / 停用 / 来源不相交 / 时间不相交的既有边不参与成环判定", () => {
    const base: DelegationEdgeLike = {
      id: "e1",
      delegatorUserId: "3",
      delegateUserId: "2",
      sourceScope: "all",
      startsAt: at("2026-12-24T09:00:00Z"),
      endsAt: at("2026-12-24T18:00:00Z"),
      enabled: true,
    };
    // 时间窗不相交（已过期）
    expect(() =>
      assertNoDelegationCycle({
        ...candidate,
        edges: [
          {
            ...base,
            startsAt: at("2026-12-20T09:00:00Z"),
            endsAt: at("2026-12-20T18:00:00Z"),
          },
        ],
      }),
    ).not.toThrow();
    // 停用
    expect(() =>
      assertNoDelegationCycle({
        ...candidate,
        edges: [{ ...base, enabled: false }],
      }),
    ).not.toThrow();
    // 来源不相交（candidate=agent_approval, edge=employee_grant_request）
    expect(() =>
      assertNoDelegationCycle({
        ...candidate,
        sourceScope: "agent_approval",
        edges: [{ ...base, sourceScope: "employee_grant_request" }],
      }),
    ).not.toThrow();
  });

  it("更新场景 excludeId 排除自身，不误报环", () => {
    const edges: DelegationEdgeLike[] = [
      {
        id: "self",
        delegatorUserId: "2",
        delegateUserId: "3",
        sourceScope: "all",
        startsAt: at("2026-12-24T09:00:00Z"),
        endsAt: at("2026-12-24T18:00:00Z"),
        enabled: true,
      },
      {
        id: "e2",
        delegatorUserId: "3",
        delegateUserId: "2",
        sourceScope: "all",
        startsAt: at("2026-12-24T09:00:00Z"),
        endsAt: at("2026-12-24T18:00:00Z"),
        enabled: true,
      },
    ];
    // 排除反向边 e2 → 无环；排除自身 self → e2 仍在，应判环。
    expect(() =>
      assertNoDelegationCycle({ ...candidate, edges, excludeId: "e2" }),
    ).not.toThrow();
    expect(() =>
      assertNoDelegationCycle({ ...candidate, edges, excludeId: "self" }),
    ).toThrow();
  });

  it("isDelegationEffectiveAt：启用且 [startsAt, endsAt) 内才生效", () => {
    const row = {
      enabled: true,
      startsAt: at("2026-12-24T09:00:00Z"),
      endsAt: at("2026-12-24T18:00:00Z"),
    };
    expect(isDelegationEffectiveAt(row, at("2026-12-24T09:00:00Z"))).toBe(true);
    expect(isDelegationEffectiveAt(row, at("2026-12-24T17:59:59Z"))).toBe(true);
    expect(isDelegationEffectiveAt(row, at("2026-12-24T18:00:00Z"))).toBe(
      false,
    );
    expect(isDelegationEffectiveAt(row, at("2026-12-24T08:59:59Z"))).toBe(
      false,
    );
    expect(
      isDelegationEffectiveAt(
        { ...row, enabled: false },
        at("2026-12-24T12:00:00Z"),
      ),
    ).toBe(false);
  });
});

describe("ApprovalDelegationService · 汇报线约束接线", () => {
  it("ADMIN 委托给 USER（角色可比且更高）→ 403，不落库", async () => {
    const { service, repo } = makeService([]);
    await expect(
      service.create(ADMIN, {
        delegatorUserId: String(ADMIN.id),
        delegateUserId: String(ALICE.id),
        startsAt: "2026-12-24T09:00:00Z",
        endsAt: "2026-12-24T18:00:00Z",
      }),
    ).rejects.toMatchObject({
      errorCode: "APPROVAL_DELEGATION_FORBIDDEN",
      params: { reason: "DELEGATION_AUTHORITY_DOWNGRADE" },
    });
    expect(repo.rows).toHaveLength(0);
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it("USER 委托给 ADMIN（向上委托）→ 允许", async () => {
    const { service } = makeService([]);
    const created = await service.create(ALICE, {
      delegateUserId: String(ADMIN.id),
      startsAt: "2026-12-24T09:00:00Z",
      endsAt: "2026-12-24T18:00:00Z",
    });
    expect(created.delegateUserId).toBe(String(ADMIN.id));
  });

  it("同平台角色但共同项目角色更高（admin→editor）→ 拒绝；相同角色 → 允许", async () => {
    const projectMembers = [
      { projectId: "p1", userId: ALICE.id, role: "admin" },
    ];
    const { service } = makeService([], {
      projectMembers: [
        ...projectMembers,
        { projectId: "p1", userId: BOB.id, role: "editor" },
      ],
    });
    await expect(
      service.create(ALICE, {
        delegateUserId: String(BOB.id),
        startsAt: "2026-12-24T09:00:00Z",
        endsAt: "2026-12-24T18:00:00Z",
      }),
    ).rejects.toMatchObject({
      errorCode: "APPROVAL_DELEGATION_FORBIDDEN",
      params: { reason: "DELEGATION_AUTHORITY_DOWNGRADE" },
    });

    const { service: equalSvc } = makeService([], {
      projectMembers: [
        { projectId: "p1", userId: ALICE.id, role: "editor" },
        { projectId: "p1", userId: BOB.id, role: "editor" },
      ],
    });
    const created = await equalSvc.create(ALICE, {
      delegateUserId: String(BOB.id),
      startsAt: "2026-12-24T09:00:00Z",
      endsAt: "2026-12-24T18:00:00Z",
    });
    expect(created.delegateUserId).toBe(String(BOB.id));
  });

  it("反向委托成环：已有 A→B 时再建 B→A → 403，不落库", async () => {
    const { service, repo } = makeService([
      seedRow({
        delegatorUserId: String(ALICE.id),
        delegateUserId: String(BOB.id),
        startsAt: at("2026-12-24T09:00:00Z"),
        endsAt: at("2026-12-24T18:00:00Z"),
      }),
    ]);
    await expect(
      service.create(BOB, {
        delegateUserId: String(ALICE.id),
        startsAt: "2026-12-24T09:00:00Z",
        endsAt: "2026-12-24T18:00:00Z",
      }),
    ).rejects.toMatchObject({
      errorCode: "APPROVAL_DELEGATION_FORBIDDEN",
      params: { reason: "DELEGATION_CHAIN_CYCLE" },
    });
    expect(repo.rows).toHaveLength(1);
  });

  it("过期 / 停用的既有委托不参与成环判定，反向委托可创建", async () => {
    const { service: expiredSvc, repo: expiredRepo } = makeService([
      seedRow({
        delegatorUserId: String(ALICE.id),
        delegateUserId: String(BOB.id),
        startsAt: at("2026-12-20T09:00:00Z"),
        endsAt: at("2026-12-20T18:00:00Z"),
      }),
    ]);
    await expect(
      expiredSvc.create(BOB, {
        delegateUserId: String(ALICE.id),
        startsAt: "2026-12-24T09:00:00Z",
        endsAt: "2026-12-24T18:00:00Z",
      }),
    ).resolves.toMatchObject({ delegateUserId: String(ALICE.id) });
    expect(expiredRepo.rows).toHaveLength(2);

    const { service: disabledSvc } = makeService([
      seedRow({
        delegatorUserId: String(ALICE.id),
        delegateUserId: String(BOB.id),
        enabled: false,
      }),
    ]);
    await expect(
      disabledSvc.create(BOB, {
        delegateUserId: String(ALICE.id),
        startsAt: "2026-12-24T09:00:00Z",
        endsAt: "2026-12-24T18:00:00Z",
      }),
    ).resolves.toMatchObject({ delegateUserId: String(ALICE.id) });
  });

  it("更新委托人为成环方向 → 403；更新后停用的边不做环检测", async () => {
    const { service, repo } = makeService([
      seedRow({
        id: "a-to-b",
        delegatorUserId: String(ALICE.id),
        delegateUserId: String(BOB.id),
      }),
      seedRow({
        id: "b-to-admin",
        delegatorUserId: String(BOB.id),
        delegateUserId: String(ADMIN.id),
        startsAt: at("2026-12-24T09:00:00Z"),
        endsAt: at("2026-12-24T18:00:00Z"),
      }),
    ]);
    // 把 a-to-b 的受托人改成 ADMIN：ADMIN 无出边；把 b-to-admin 的受托人改成 ALICE 则成环。
    await expect(
      service.update(BOB, "b-to-admin", { delegateUserId: String(ALICE.id) }),
    ).rejects.toMatchObject({
      errorCode: "APPROVAL_DELEGATION_FORBIDDEN",
      params: { reason: "DELEGATION_CHAIN_CYCLE" },
    });
    expect(repo.rows.find((r) => r.id === "b-to-admin")?.delegateUserId).toBe(
      String(ADMIN.id),
    );
    // 更新为停用：即使成环也不拦（停用行不生效）。
    const disabled = await service.update(BOB, "b-to-admin", {
      delegateUserId: String(ALICE.id),
      enabled: false,
    });
    expect(disabled.enabled).toBe(false);
  });

  it("effectiveFor：禁用 / 过期行即使被仓储返回也不进入 EffectiveDelegationRecord", async () => {
    const seed = [
      seedRow({ id: "active", delegateUserId: String(BOB.id) }),
      seedRow({
        id: "disabled",
        delegateUserId: String(BOB.id),
        enabled: false,
      }),
      seedRow({
        id: "expired",
        delegateUserId: String(BOB.id),
        startsAt: at("2026-12-20T09:00:00Z"),
        endsAt: at("2026-12-20T18:00:00Z"),
      }),
    ];
    const { service, repo } = makeService(seed);
    // 模拟「仓储忽略 where 谓词」的极端替身：服务层必须再过滤一次。
    repo.find.mockImplementation(async () => seed as never);
    const records = await service.effectiveFor(
      BOB.id,
      at("2026-12-24T13:00:00Z"),
    );
    expect(records.map((r) => r.id)).toEqual(["active"]);
  });

  it("effectiveFor / findActiveForSource：停用用户不进入生效委托", async () => {
    const users: UserRow[] = [
      { id: 1, username: "admin", role: UserRole.ADMIN, isActive: true },
      { id: 2, username: "alice", role: UserRole.USER, isActive: true },
      { id: 3, username: "bob", role: UserRole.USER, isActive: false },
    ];
    const { service } = makeService([seedRow()], { users });
    const atTime = at("2026-12-24T13:00:00Z");
    expect(await service.effectiveFor(BOB.id, atTime)).toEqual([]);
    expect(await service.findActiveForSource("all", atTime)).toEqual([]);
  });
});
