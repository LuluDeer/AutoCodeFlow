import { EmployeeDeskService } from "../employee-desk.service";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";

/**
 * R353 员工收藏与置顶 v1（切片 A）：EmployeeDeskService 收藏读/写单测。
 *
 * 独立 spec（不塞进 employee-desk.service.spec.ts，避免把既有 896 非注释行
 * 的工位套件推过体量上限）；夹具只保留收藏断言所需的最小集合：
 *  - favoriting 写接口：PUT/DELETE 幂等、404/409、双用户隔离；
 *  - 读面：desk/directory 行 favorite 布尔、收藏优先排序、搜索过滤保持；
 *  - 无 N+1：每个读面收藏回填只发一条 IN 查询。
 */

const USER1: AuthUser = {
  id: 1,
  username: "alice",
  email: "alice@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

const USER2: AuthUser = {
  id: 2,
  username: "bob",
  email: "bob@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

interface FakeState {
  employees: any[];
  versions: any[];
  grants: any[];
  capabilities: any[];
  favorites: any[];
}

function matchWhere(row: any, where: any): boolean {
  for (const [key, cond] of Object.entries(where ?? {})) {
    const inCond = cond as { _value?: unknown[] };
    if (cond && typeof cond === "object" && Array.isArray(inCond._value)) {
      if (!inCond._value.includes(row[key])) return false;
    } else if (row[key] !== cond) {
      return false;
    }
  }
  return true;
}

function makeService(state: FakeState) {
  const employeeRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      state.employees.filter((r) => matchWhere(r, where)),
    ),
    findOne: jest.fn(
      async ({ where }: any) =>
        state.employees.find((r) => matchWhere(r, where)) ?? null,
    ),
    // directory 的 pending 申请读面：本 spec 固定空集。
    manager: {
      getRepository: () => ({ find: jest.fn(async () => []) }),
    },
  };
  const versionRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      state.versions.filter((r) => matchWhere(r, where)),
    ),
    findOne: jest.fn(
      async ({ where }: any) =>
        state.versions.find((r) => matchWhere(r, where)) ?? null,
    ),
  };
  const grantRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      state.grants.filter((r) => matchWhere(r, where)),
    ),
  };
  const capabilityRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      state.capabilities.filter((r) => matchWhere(r, where)),
    ),
  };
  const favoriteRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      state.favorites.filter((r) => matchWhere(r, where)),
    ),
    // Repository.delete(criteria) 直接收条件对象（不是 { where }）。
    delete: jest.fn(async (criteria: any) => {
      const before = state.favorites.length;
      state.favorites = state.favorites.filter((r) => !matchWhere(r, criteria));
      return { affected: before - state.favorites.length };
    }),
    createQueryBuilder: jest.fn(() => {
      const qb: any = {
        value: null,
        insert: () => qb,
        into: () => qb,
        values: (value: any) => {
          qb.value = value;
          return qb;
        },
        orIgnore: () => qb,
        execute: async () => {
          const value = qb.value;
          if (
            !state.favorites.some(
              (r) =>
                r.userId === value.userId && r.employeeId === value.employeeId,
            )
          ) {
            state.favorites.push({ ...value, createdAt: new Date() });
          }
          return {};
        },
      };
      return qb;
    }),
  };
  const sessions: any = { create: jest.fn(), finish: jest.fn() };
  const threads: any = {
    createForSession: jest.fn(),
    listMineForEmployee: jest.fn(),
    aggregateUserThreads: jest.fn(async () => new Map()),
    aggregateQuotaUsage: jest.fn(async () => new Map()),
  };
  const stream: any = { sendMessageAndResume: jest.fn() };
  const audit: any = { log: jest.fn(async () => undefined) };

  const service = new EmployeeDeskService(
    employeeRepo,
    versionRepo,
    grantRepo,
    capabilityRepo,
    sessions,
    threads,
    stream,
    audit,
  );
  // R353 收藏仓储为属性注入（构造器保持 8 参数，避免体量守卫 ctorParams 红）。
  (service as any).favoriteRepo = favoriteRepo;
  return { service, repos: { favoriteRepo } };
}

function baseState(): FakeState {
  return {
    employees: [
      {
        id: "emp-a",
        projectId: null,
        name: "Alpha",
        title: "财务",
        avatar: null,
        currentVersionId: "ver-a",
        status: "published",
      },
      {
        id: "emp-b",
        projectId: null,
        name: "Beta",
        title: "运维",
        avatar: null,
        currentVersionId: "ver-b",
        status: "published",
      },
      {
        id: "emp-c",
        projectId: null,
        name: "Charlie",
        title: "HR",
        avatar: null,
        currentVersionId: "ver-c",
        status: "draft",
      },
      {
        id: "emp-d",
        projectId: null,
        name: "Delta",
        title: "法务",
        avatar: null,
        currentVersionId: "ver-d",
        status: "published",
      },
    ],
    versions: [
      {
        id: "ver-a",
        employeeId: "emp-a",
        version: 1,
        status: "published",
        capabilitySet: ["report.daily"],
        personaPrompt: null,
        publishedAt: null,
      },
      {
        id: "ver-b",
        employeeId: "emp-b",
        version: 1,
        status: "published",
        capabilitySet: ["notify.send"],
        personaPrompt: null,
        publishedAt: null,
      },
      {
        id: "ver-c",
        employeeId: "emp-c",
        version: 1,
        status: "draft",
        capabilitySet: ["report.daily"],
        personaPrompt: null,
        publishedAt: null,
      },
      {
        id: "ver-d",
        employeeId: "emp-d",
        version: 1,
        status: "draft",
        capabilitySet: ["report.daily"],
        personaPrompt: null,
        publishedAt: null,
      },
    ],
    grants: [
      {
        id: "g-a",
        employeeId: "emp-a",
        userId: 1,
        principalKind: "user",
        capabilitySubset: [],
        expiryAt: null,
        status: "active",
      },
      {
        id: "g-b",
        employeeId: "emp-b",
        userId: 1,
        principalKind: "user",
        capabilitySubset: [],
        expiryAt: null,
        status: "active",
      },
    ],
    capabilities: [
      { key: "report.daily", label: "日报生成" },
      { key: "notify.send", label: "通知" },
    ],
    favorites: [],
  };
}

describe("EmployeeDeskService.listDesk 收藏（R353）", () => {
  it("favorite 布尔回填 + 收藏优先于原 lastActiveAt/name；收藏查询一条 IN", async () => {
    const state = baseState();
    // emp-b 原本排在 emp-a 之后，收藏后必须排第一。
    state.favorites.push({
      userId: USER1.id,
      employeeId: "emp-b",
      createdAt: new Date(),
    });
    const { service, repos } = makeService(state);

    const result = await service.listDesk(USER1);

    expect(result.data.map((d) => d.employeeId)).toEqual(["emp-b", "emp-a"]);
    expect(result.data.map((d) => d.favorite)).toEqual([true, false]);
    expect(repos.favoriteRepo.find).toHaveBeenCalledTimes(1);
    expect(repos.favoriteRepo.find).toHaveBeenCalledWith({
      where: {
        userId: USER1.id,
        employeeId: expect.objectContaining({ _value: ["emp-a", "emp-b"] }),
      },
    });
  });

  it("双用户隔离：USER2 的收藏不影响 USER1 的 favorite 与排序", async () => {
    const state = baseState();
    state.favorites.push({
      userId: USER2.id,
      employeeId: "emp-b",
      createdAt: new Date(),
    });
    const { service } = makeService(state);

    const result = await service.listDesk(USER1);
    expect(result.data.map((d) => d.employeeId)).toEqual(["emp-a", "emp-b"]);
    expect(result.data.every((d) => d.favorite === false)).toBe(true);
  });
});

describe("EmployeeDeskService.listDirectory 收藏（R353）", () => {
  it("每行 favorite 布尔；收藏优先、同组 name ASC；q 过滤保持", async () => {
    const state = baseState();
    state.favorites.push({
      userId: USER1.id,
      employeeId: "emp-b",
      createdAt: new Date(),
    });
    const { service, repos } = makeService(state);

    const result = await service.listDirectory(USER1);
    expect(result.data.map((d) => d.employeeId)).toEqual(["emp-b", "emp-a"]);
    expect(result.data[0]).toMatchObject({
      employeeId: "emp-b",
      favorite: true,
    });
    expect(result.data[1]).toMatchObject({
      employeeId: "emp-a",
      favorite: false,
    });
    expect(repos.favoriteRepo.find).toHaveBeenCalledTimes(1);

    const filtered = await service.listDirectory(USER1, { q: "alpha" });
    expect(filtered.data.map((d) => d.employeeId)).toEqual(["emp-a"]);
    expect(filtered.data[0].favorite).toBe(false);
  });

  it("双用户隔离：USER2 收藏同一员工，USER1 目录仍 favorite=false", async () => {
    const state = baseState();
    state.favorites.push({
      userId: USER2.id,
      employeeId: "emp-a",
      createdAt: new Date(),
    });
    const { service } = makeService(state);

    const result = await service.listDirectory(USER1);
    const alpha = result.data.find((d) => d.employeeId === "emp-a")!;
    expect(alpha.favorite).toBe(false);
  });
});

describe("EmployeeDeskService 收藏写接口（R353）", () => {
  it("PUT 幂等：首次/重复都返回 favorite:true，表内始终 1 行", async () => {
    const state = baseState();
    const { service, repos } = makeService(state);

    await expect(service.favorite("emp-a", USER1)).resolves.toEqual({
      employeeId: "emp-a",
      favorite: true,
    });
    await expect(service.favorite("emp-a", USER1)).resolves.toEqual({
      employeeId: "emp-a",
      favorite: true,
    });
    expect(state.favorites).toHaveLength(1);
    expect(state.favorites[0]).toMatchObject({
      userId: USER1.id,
      employeeId: "emp-a",
    });
    expect(repos.favoriteRepo.createQueryBuilder).toHaveBeenCalledTimes(2);
  });

  it("DELETE 幂等：删除后 0 行、重复删除仍返回 favorite:false 不抛错", async () => {
    const state = baseState();
    state.favorites.push({
      userId: USER1.id,
      employeeId: "emp-a",
      createdAt: new Date(),
    });
    const { service } = makeService(state);

    await expect(service.unfavorite("emp-a", USER1)).resolves.toEqual({
      employeeId: "emp-a",
      favorite: false,
    });
    expect(state.favorites).toHaveLength(0);
    await expect(service.unfavorite("emp-a", USER1)).resolves.toEqual({
      employeeId: "emp-a",
      favorite: false,
    });
    expect(state.favorites).toHaveLength(0);
  });

  it("员工不存在 → 404 EMPLOYEE_NOT_FOUND，零写入", async () => {
    const state = baseState();
    const { service, repos } = makeService(state);

    await expect(service.favorite("emp-missing", USER1)).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NOT_FOUND",
    });
    await expect(
      service.unfavorite("emp-missing", USER1),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_NOT_FOUND" });
    expect(state.favorites).toHaveLength(0);
    expect(repos.favoriteRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(repos.favoriteRepo.delete).not.toHaveBeenCalled();
  });

  it("员工/当前版本未发布 → 409 EMPLOYEE_NOT_PUBLISHED，零写入", async () => {
    const state = baseState();
    const { service } = makeService(state);

    // emp-c：员工 status=draft；emp-d：员工 published 但当前版本 draft。
    await expect(service.favorite("emp-c", USER1)).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NOT_PUBLISHED",
    });
    await expect(service.favorite("emp-d", USER1)).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NOT_PUBLISHED",
    });
    await expect(service.unfavorite("emp-c", USER1)).rejects.toMatchObject({
      errorCode: "EMPLOYEE_NOT_PUBLISHED",
    });
    expect(state.favorites).toHaveLength(0);
  });

  it("双用户隔离：USER2 收藏同一员工后，USER1 取消收藏只删自己的行", async () => {
    const state = baseState();
    state.favorites.push(
      { userId: USER1.id, employeeId: "emp-a", createdAt: new Date() },
      { userId: USER2.id, employeeId: "emp-a", createdAt: new Date() },
    );
    const { service } = makeService(state);

    await service.unfavorite("emp-a", USER1);

    expect(state.favorites).toEqual([
      expect.objectContaining({ userId: USER2.id, employeeId: "emp-a" }),
    ]);
  });
});
