/**
 * R38 / P0-4：安装（订阅）语义的**服务层**用例。
 *
 * 验收级别：**单测 / 内存替身**。假仓储按 PG 语义实现了本表最关键的一条——
 * **部分唯一索引** `(capabilityId, scopeType, scopeId) WHERE "uninstalledAt" IS NULL`：
 * 同一目标同时装两次会被 `save` 挡（23505 + 约束名），卸载过的行不占槽。
 * 因此下面"幂等 / 卸载后可重装"是**行为**结论，不是"调用了一次 save"的断言。
 * 真 PG 上的索引 DDL 本身（能否创建、EXPLAIN 是否命中）不在本级别结论内，留给
 * lead 阶段集成跑。
 *
 * 反证清单（对应 `docs/plan/r38/gap-skill-marketplace.md` §4 P0-4 / §8 单测口径）：
 *   · 同 scope 重复安装幂等（不产生第二行；并发 23505 归因回既有行）；
 *   · 卸载后再装能成功（旧行保留、新行 active，行数 2 / active 1）；
 *   · 跨项目安装被拒（404，且**零写入**）；
 *   · 别人的 user 作用域代装被拒（连 ADMIN 也不行）；
 *   · managed 能力安装后**仍**不可被用户 disable（`classifyCapabilityPermission` 恒 deny，
 *     且安装服务从不写能力表——安装行不是第二授权证据源）。
 */
jest.mock("@nestjs/common", () => {
  const noop =
    () =>
    (..._args: unknown[]): void =>
      undefined;
  // Logger 是被测代码在「条件写让位」分支里用的（ADR-026 决策 3：命中 0 行就 warn
  // 让位，不要抛 500）；此处给一个不打印的替身，避免用例输出噪声。
  class LoggerStub {
    constructor(..._args: unknown[]) {
      void _args;
    }
    warn(..._args: unknown[]): void {
      void _args;
    }
    log(..._args: unknown[]): void {
      void _args;
    }
  }
  return {
    Injectable: noop,
    Optional: noop,
    Inject: noop,
    Logger: LoggerStub,
  };
});

jest.mock("@nestjs/typeorm", () => ({
  InjectRepository: () => () => undefined,
}));

jest.mock("typeorm", () => {
  const deco =
    () =>
    (..._args: unknown[]): void =>
      undefined;
  return {
    Entity: deco,
    Column: deco,
    CreateDateColumn: deco,
    UpdateDateColumn: deco,
    PrimaryGeneratedColumn: deco,
    ManyToOne: deco,
    OneToMany: deco,
    JoinColumn: deco,
    Index: deco,
    In: (values: unknown[]) => ({ __op: "in", values }),
    IsNull: () => ({ __op: "isNull" }),
  };
});

jest.mock("../../../common/errors/app-error", () => ({
  AppError: class AppError extends Error {
    errorCode: string;
    constructor(code: string, params?: unknown) {
      super(code);
      this.errorCode = code;
      void params;
    }
  },
}));

jest.mock("../../audit/audit.service", () => ({
  AuditService: class AuditService {},
}));

// 只借类型/DI 元数据：真实 CapabilityService 有一整条依赖链（审计/总线/探测），
// 本 spec 用结构替身喂给它，故把模块换成空类（不改变被测代码的调用形态）。
jest.mock("../../capability/capability.service", () => ({
  CapabilityService: class CapabilityService {},
}));

jest.mock("../../../common/dto/pagination.dto", () => ({
  paginate: <T>(list: T[], total: number, page: number, pageSize: number) => ({
    list,
    items: list,
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  }),
}));

import { CapabilityInstallationService } from "../capability-installation.service";
import { classifyCapabilityPermission } from "../../capability/inprocess-gate";
import type {
  EmployeeScopeRow,
  InstallationActor,
  InstallScopePort,
} from "../install-scope";

type Row = Record<string, any>;

interface Op {
  __op: string;
  values?: unknown[];
}

const isOp = (value: unknown): value is Op =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Op).__op === "string";

/** where：对象内 AND、数组内 OR（typeorm 语义），支持等值 / IsNull / In。 */
function matchWhere(row: Row, where: unknown): boolean {
  if (where === undefined) return true;
  if (Array.isArray(where)) return where.some((one) => matchWhere(row, one));
  return Object.entries(where as Record<string, unknown>).every(
    ([column, cond]) => {
      if (!isOp(cond)) return row[column] === cond;
      if (cond.__op === "isNull")
        return row[column] === null || row[column] === undefined;
      if (cond.__op === "in") return (cond.values ?? []).includes(row[column]);
      throw new Error(`unsupported operator ${cond.__op}`);
    },
  );
}

function clashError(): Error {
  const err = new Error(
    "duplicate key value violates unique constraint",
  ) as Error & {
    code: string;
    constraint: string;
  };
  err.code = "23505";
  err.constraint = "uq_capability_installations_active";
  return err;
}

/** 安装行假仓储：save 里真的执行「部分唯一索引」语义（active 段唯一）。 */
function makeInstallRepo(seed: Row[] = []) {
  const rows: Row[] = seed.map((row) => ({ ...row }));
  let seq = rows.length;
  const isActive = (row: Row): boolean =>
    row.uninstalledAt === null || row.uninstalledAt === undefined;
  return {
    rows,
    findOne: jest.fn(
      async (args: { where: unknown }) =>
        rows.find((row) => matchWhere(row, args.where)) ?? null,
    ),
    findAndCount: jest.fn(
      async (args: { where: unknown; skip?: number; take?: number }) => {
        const matched = rows.filter((row) => matchWhere(row, args.where));
        const sorted = [...matched].sort((a, b) => {
          const at = (a.installedAt as Date).getTime();
          const bt = (b.installedAt as Date).getTime();
          return bt - at || String(b.id).localeCompare(String(a.id));
        });
        const skip = args.skip ?? 0;
        const take = args.take ?? sorted.length;
        return [sorted.slice(skip, skip + take), matched.length];
      },
    ),
    create: jest.fn((input: Row) => ({
      id: `row-${(seq += 1)}`,
      installedAt: new Date(Date.UTC(2026, 11, 23, 0, 0, seq)),
      ...input,
    })),
    // ADR-026 之后服务用「带前置条件」的 update 改写卸载时刻与版本快照：
    // 这里按 PG 语义实现——criteria 全部匹配才命中，返回 { affected }。
    update: jest.fn(async (criteria: unknown, partial: Row) => {
      let affected = 0;
      rows.forEach((row, index) => {
        if (!matchWhere(row, criteria)) return;
        rows[index] = { ...row, ...partial };
        affected += 1;
      });
      return { affected };
    }),
    save: jest.fn(async (entity: Row) => {
      const clash = rows.some(
        (row) =>
          row.id !== entity.id &&
          isActive(row) &&
          isActive(entity) &&
          row.capabilityId === entity.capabilityId &&
          row.scopeType === entity.scopeType &&
          row.scopeId === entity.scopeId,
      );
      if (clash) throw clashError();
      const index = rows.findIndex((row) => row.id === entity.id);
      if (index >= 0) rows[index] = entity;
      else rows.push(entity);
      return entity;
    }),
  };
}

const CAP = {
  id: "cap-1",
  key: "browser",
  label: "Browser",
  kind: "skill",
  version: "1.0.0",
  contentHash: "9f2c4d1e0b7a6c58a1d3e5f708192b3c",
  source: { type: "builtin" },
  scope: { mode: "supervised", guidance: "L2" },
  visibility: "global",
  createdBy: null,
  owner: null,
};

/** 五源外部面（npm）——`canAutoUpdate` 的放行侧，用于"有更新"三态。 */
const CAP_NPM = {
  ...CAP,
  id: "cap-2",
  key: "fetcher",
  label: "Fetcher",
  version: "2.0.0",
  source: { type: "npm", ref: "acf-fetcher" },
};

function makeCapabilityService(caps: Row[] = [CAP, CAP_NPM]) {
  const byKey = new Map(caps.map((cap) => [cap.key, cap]));
  const byId = new Map(caps.map((cap) => [cap.id, cap]));
  return {
    findVisibleByKey: jest.fn(async (key: string) => {
      const cap = byKey.get(key);
      if (!cap) {
        const err = new Error("CAPABILITY_NOT_FOUND") as Error & {
          errorCode: string;
        };
        err.errorCode = "CAPABILITY_NOT_FOUND";
        throw err;
      }
      return cap;
    }),
    findOne: jest.fn(async (id: string) => {
      const cap = byId.get(id);
      if (!cap) {
        const err = new Error("CAPABILITY_NOT_FOUND") as Error & {
          errorCode: string;
        };
        err.errorCode = "CAPABILITY_NOT_FOUND";
        throw err;
      }
      return cap;
    }),
  };
}

function makeCapRepo(caps: Row[] = [CAP, CAP_NPM]) {
  return {
    find: jest.fn(async (args: { where: { id: Op } }) => {
      const ids = args.where.id.values ?? [];
      return caps.filter((cap) => ids.includes(cap.id));
    }),
    // 安装**不放宽注册表**：本 spec 断言这两个写口从未被调用。
    save: jest.fn(async (row: Row) => row),
    update: jest.fn(async () => undefined),
  };
}

function makeScopePort(
  overrides: Partial<InstallScopePort> = {},
): InstallScopePort {
  return {
    canAccessProject: jest.fn(async () => false),
    findEmployee: jest.fn(async () => null),
    ...overrides,
  };
}

const SELF: InstallationActor = {
  userId: 7,
  username: "alice",
  isAdmin: false,
  via: "jwt",
};
const ADMIN: InstallationActor = {
  userId: 1,
  username: "root",
  isAdmin: true,
  via: "jwt",
};

function makeService(
  options: {
    repo?: ReturnType<typeof makeInstallRepo>;
    caps?: Row[];
    scope?: InstallScopePort;
    audit?: { log: jest.Mock };
  } = {},
) {
  const repo = options.repo ?? makeInstallRepo();
  const capRepo = makeCapRepo(options.caps);
  const capabilityService = makeCapabilityService(options.caps);
  const scope = options.scope ?? makeScopePort();
  const audit = options.audit ?? { log: jest.fn(async () => undefined) };
  const service = new CapabilityInstallationService(
    repo as never,
    capRepo as never,
    capabilityService as never,
    scope,
    audit as never,
  );
  return { service, repo, capRepo, capabilityService, scope, audit };
}

describe("CapabilityInstallationService · 安装幂等（部分唯一索引语义）", () => {
  it("首次安装写入一行，并快照当时的版本与内容指纹", async () => {
    const { service, repo, audit } = makeService();
    const view = await service.install("browser", { scopeType: "user" }, SELF);

    expect(repo.rows).toHaveLength(1);
    expect(view.version).toBe("1.0.0");
    expect(view.contentHash).toBe("9f2c4d1e0b7a6c58a1d3e5f708192b3c");
    expect(view.scopeType).toBe("user");
    expect(view.scopeId).toBe("7");
    expect(view.installedBy).toBe("user:7|alice");
    expect(view.updateAvailable).toBe(false);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect((audit.log.mock.calls[0][0] as Row).action).toBe(
      "capability.install",
    );
  });

  it("同一作用域重复安装幂等：只有一行，返回同一个 id，且不重复写审计", async () => {
    const { service, repo, audit } = makeService();
    const first = await service.install("browser", { scopeType: "user" }, SELF);
    const second = await service.install(
      "browser",
      { scopeType: "user" },
      SELF,
    );

    expect(repo.rows).toHaveLength(1);
    expect(second.id).toBe(first.id);
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it("并发同时安装（save 抛 23505）：归因回既有行，不把并发当冲突抛给用户", async () => {
    const repo = makeInstallRepo();
    const { service } = makeService({ repo });
    // 先装一次，再把 findOne 的超前查询"遮住"（模拟两条请求同时读到空），
    // 第二条 save 就会撞上部分唯一索引。
    await service.install("browser", { scopeType: "user" }, SELF);
    repo.findOne.mockImplementationOnce(async () => null);

    const raced = await service.install("browser", { scopeType: "user" }, SELF);

    expect(repo.rows).toHaveLength(1);
    expect(raced.id).toBe(repo.rows[0].id);
  });

  it("卸载后再装能成功：旧行留痕、新行 active，行数 2 而 active 只有 1", async () => {
    const { service, repo } = makeService();
    const first = await service.install("browser", { scopeType: "user" }, SELF);
    const uninstalled = await service.uninstall(first.id, SELF);
    expect(uninstalled.uninstalledAt).toBeInstanceOf(Date);
    expect(repo.rows).toHaveLength(1);

    const again = await service.install("browser", { scopeType: "user" }, SELF);

    expect(repo.rows).toHaveLength(2);
    expect(again.id).not.toBe(first.id);
    const active = repo.rows.filter((row) => row.uninstalledAt === null);
    expect(active).toHaveLength(1);
    expect(active[0].id).toBe(again.id);
  });

  it("重复卸载幂等：不再写第二个卸载时刻，也不重复写审计", async () => {
    const { service, repo, audit } = makeService();
    const installed = await service.install(
      "browser",
      { scopeType: "user" },
      SELF,
    );
    const first = await service.uninstall(installed.id, SELF);
    const stamp = first.uninstalledAt as Date;
    const second = await service.uninstall(installed.id, SELF);

    expect(second.uninstalledAt).toEqual(stamp);
    // 写次数是「幂等」的直接证据：安装走整行 save 一次、卸载走条件 update 一次，
    // 第二次卸载既不 update 也不 save（ADR-026 之后卸载不再整行 save）。
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(repo.update).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls.map((call) => (call[0] as Row).action)).toEqual(
      ["capability.install", "capability.uninstall"],
    );
  });
});

describe("CapabilityInstallationService · 作用域越权（一律 404，不透露存在性）", () => {
  it("跨项目安装被拒：无项目访问权 → 404，且零写入", async () => {
    const { service, repo } = makeService({
      scope: makeScopePort({ canAccessProject: jest.fn(async () => false) }),
    });

    await expect(
      service.install(
        "browser",
        {
          scopeType: "project",
          scopeId: "0f7d2c1e-8a4b-4c6f-9d2e-1a2b3c4d5e6f",
        },
        SELF,
      ),
    ).rejects.toMatchObject({ errorCode: "CAPABILITY_INSTALL_SCOPE_DENIED" });
    expect(repo.rows).toHaveLength(0);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("有项目访问权时可装到项目作用域", async () => {
    const { service, repo } = makeService({
      scope: makeScopePort({ canAccessProject: jest.fn(async () => true) }),
    });
    const view = await service.install(
      "browser",
      { scopeType: "project", scopeId: "0f7d2c1e-8a4b-4c6f-9d2e-1a2b3c4d5e6f" },
      SELF,
    );
    expect(repo.rows).toHaveLength(1);
    expect(view.scopeType).toBe("project");
  });

  it("user 作用域不能代别人装（连 ADMIN 也不行），且零写入", async () => {
    const { service, repo } = makeService();
    await expect(
      service.install("browser", { scopeType: "user", scopeId: "99" }, ADMIN),
    ).rejects.toMatchObject({ errorCode: "CAPABILITY_INSTALL_SCOPE_DENIED" });
    expect(repo.rows).toHaveLength(0);
  });

  it("数字员工不在我的可见范围内 → 404；属主命中时放行", async () => {
    const employeeId = "2c9a1f3e-5b6d-4a7e-8f90-1a2b3c4d5e6f";
    const denied = makeService({
      scope: makeScopePort({
        findEmployee: jest.fn(async () => ({
          createdBy: "user:999|bob",
          projectId: null,
        })),
      }),
    });
    await expect(
      denied.service.install(
        "browser",
        { scopeType: "employee", scopeId: employeeId },
        SELF,
      ),
    ).rejects.toMatchObject({ errorCode: "CAPABILITY_INSTALL_SCOPE_DENIED" });
    expect(denied.repo.rows).toHaveLength(0);

    const allowed = makeService({
      scope: makeScopePort({
        findEmployee: jest.fn(async () => ({
          createdBy: "user:7|alice",
          projectId: null,
        })),
      }),
    });
    const view = await allowed.service.install(
      "browser",
      { scopeType: "employee", scopeId: employeeId },
      SELF,
    );
    expect(view.scopeType).toBe("employee");
    expect(allowed.repo.rows).toHaveLength(1);
  });

  it("员工所属项目可达时也算可见（不要求属主是本人）", async () => {
    const employeeId = "2c9a1f3e-5b6d-4a7e-8f90-1a2b3c4d5e6f";
    const projectId = "0f7d2c1e-8a4b-4c6f-9d2e-1a2b3c4d5e6f";
    const employee: EmployeeScopeRow = { createdBy: "user:999|bob", projectId };
    const { service, repo, scope } = makeService({
      scope: makeScopePort({
        findEmployee: jest.fn(async () => employee),
        canAccessProject: jest.fn(
          async (_userId, project) => project === projectId,
        ),
      }),
    });

    await service.install(
      "browser",
      { scopeType: "employee", scopeId: employeeId },
      SELF,
    );
    expect(repo.rows).toHaveLength(1);
    expect(scope.canAccessProject).toHaveBeenCalledWith(7, projectId);
  });

  it("卸载别人的安装 → 404，且不写卸载时刻", async () => {
    const repo = makeInstallRepo([
      {
        id: "row-x",
        capabilityId: "cap-1",
        version: "1.0.0",
        contentHash: null,
        scopeType: "user",
        scopeId: "99",
        installedBy: "user:99|bob",
        installedAt: new Date(Date.UTC(2026, 11, 1)),
        enabled: true,
        uninstalledAt: null,
      },
    ]);
    const { service } = makeService({ repo });

    await expect(service.uninstall("row-x", SELF)).rejects.toMatchObject({
      errorCode: "CAPABILITY_INSTALL_SCOPE_DENIED",
    });
    expect(repo.rows[0].uninstalledAt).toBeNull();
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("安装行不存在 → 404（与无权访问同一个码，不透露存在性）", async () => {
    const { service } = makeService();
    await expect(service.uninstall("row-missing", SELF)).rejects.toMatchObject({
      errorCode: "CAPABILITY_INSTALLATION_NOT_FOUND",
    });
  });
});

describe("CapabilityInstallationService · 版本与可见性", () => {
  it("看不见的能力装不了：沿用目录可见性的 404", async () => {
    const { service, repo } = makeService();
    await expect(
      service.install("no-such-cap", { scopeType: "user" }, SELF),
    ).rejects.toMatchObject({ errorCode: "CAPABILITY_NOT_FOUND" });
    expect(repo.rows).toHaveLength(0);
  });

  it("显式要一个不等于当前版本的号 → 409，不写行", async () => {
    const { service, repo } = makeService();
    await expect(
      service.install("browser", { scopeType: "user", version: "0.9.0" }, SELF),
    ).rejects.toMatchObject({
      errorCode: "CAPABILITY_INSTALL_VERSION_UNAVAILABLE",
    });
    expect(repo.rows).toHaveLength(0);
  });

  it("有更新时再装 = 就地升级：同一行改写版本与指纹，不产生第二行", async () => {
    // 安装行停在被安装时的版本，注册表已经推到新版本（模拟"发布方推了新版本"）。
    const repo = makeInstallRepo([
      {
        id: "row-old",
        capabilityId: "cap-2",
        version: "1.0.0",
        contentHash: "old-hash",
        scopeType: "user",
        scopeId: "7",
        installedBy: "user:7|alice",
        installedAt: new Date(Date.UTC(2026, 11, 5)),
        enabled: true,
        uninstalledAt: null,
      },
    ]);
    const { service, audit } = makeService({ repo });

    const view = await service.install("fetcher", { scopeType: "user" }, SELF);

    expect(repo.rows).toHaveLength(1);
    expect(view.id).toBe("row-old");
    expect(view.version).toBe("2.0.0");
    expect(view.latestVersion).toBe("2.0.0");
    expect(view.updateAvailable).toBe(false);
    // 指纹跟着升级走（安装当时那一份声明的快照，不是旧值也不是编出来的值）
    expect(repo.rows[0].contentHash).toBe("9f2c4d1e0b7a6c58a1d3e5f708192b3c");
    expect((audit.log.mock.calls[0][0] as Row).detail).toMatchObject({
      upgradedFrom: "1.0.0",
    });
  });

  it("显式要当前版本 = 省略版本（幂等，不因写法不同产生第二行）", async () => {
    const { service, repo } = makeService();
    await service.install("browser", { scopeType: "user" }, SELF);
    await service.install(
      "browser",
      { scopeType: "user", version: "1.0.0" },
      SELF,
    );
    expect(repo.rows).toHaveLength(1);
  });
});

describe("CapabilityInstallationService · 读面与三态", () => {
  it("非 ADMIN 不传作用域：只看自己的个人安装", async () => {
    const repo = makeInstallRepo();
    const { service } = makeService({ repo });
    await service.install("browser", { scopeType: "user" }, SELF);
    // 另一个人的安装行（用 ADMIN 装上别人的项目作用域不成立，故直接种一行）
    repo.rows.push({
      id: "row-other",
      capabilityId: "cap-1",
      version: "1.0.0",
      contentHash: null,
      scopeType: "project",
      scopeId: "0f7d2c1e-8a4b-4c6f-9d2e-1a2b3c4d5e6f",
      installedBy: "user:99|bob",
      installedAt: new Date(Date.UTC(2026, 11, 2)),
      enabled: true,
      uninstalledAt: null,
    });

    const mine = await service.list({}, SELF);
    expect(mine.total).toBe(1);
    expect(mine.items[0].scopeType).toBe("user");

    const admin = await service.list({}, ADMIN);
    expect(admin.total).toBe(2);
  });

  it('卸载过的行不出现在列表里（在装才是"我装了它"）', async () => {
    const { service } = makeService();
    const installed = await service.install(
      "browser",
      { scopeType: "user" },
      SELF,
    );
    await service.uninstall(installed.id, SELF);
    const page = await service.listMine(SELF);
    expect(page.total).toBe(0);
  });

  it("列表带能力投影：key/label/kind + 注册表当前版本 + 是否有更新", async () => {
    // 安装行里存的版本比当前版本旧（模拟"发布方推了新版本"）→ updateAvailable 由
    // 服务端用 canAutoUpdate 判定（npm 五源外部面才允许自动更新）。
    const repo = makeInstallRepo([
      {
        id: "row-old",
        capabilityId: "cap-2",
        version: "1.0.0",
        contentHash: null,
        scopeType: "user",
        scopeId: "7",
        installedBy: "user:7|alice",
        installedAt: new Date(Date.UTC(2026, 11, 3)),
        enabled: true,
        uninstalledAt: null,
      },
    ]);
    const { service } = makeService({ repo });

    const page = await service.listMine(SELF);
    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({
      capabilityKey: "fetcher",
      capabilityLabel: "Fetcher",
      version: "1.0.0",
      latestVersion: "2.0.0",
      updateAvailable: true,
    });
  });

  it('内建来源的新版本不算"有更新"（canAutoUpdate 只放行五源外部面）', async () => {
    const repo = makeInstallRepo([
      {
        id: "row-builtin",
        capabilityId: "cap-1",
        version: "0.9.0",
        contentHash: null,
        scopeType: "user",
        scopeId: "7",
        installedBy: "user:7|alice",
        installedAt: new Date(Date.UTC(2026, 11, 4)),
        enabled: true,
        uninstalledAt: null,
      },
    ]);
    const { service } = makeService({ repo });
    const page = await service.listMine(SELF);
    expect(page.items[0].updateAvailable).toBe(false);
  });
});

describe("CapabilityInstallationService · managed 策略钉住（安装 ≠ 授权）", () => {
  it("managed 且无背书：安装前 deny，安装后仍 deny", async () => {
    const managed = {
      ...CAP,
      id: "cap-managed",
      key: "managed-only",
      scope: { mode: "managed", guidance: "L2" },
      attestation: null,
    };
    const { service, repo, capRepo } = makeService({ caps: [managed] });

    expect(classifyCapabilityPermission(managed as never, "read")).toBe("deny");
    await service.install("managed-only", { scopeType: "user" }, SELF);
    expect(repo.rows).toHaveLength(1);
    // 安装行存在与否都不改变授权结论——hasManagedAuthorization 仍是唯一证据源。
    expect(classifyCapabilityPermission(managed as never, "read")).toBe("deny");
    // 安装服务从不写能力表：没有任何"安装即放行"的旁路。
    expect(capRepo.save).not.toHaveBeenCalled();
    expect(capRepo.update).not.toHaveBeenCalled();
  });
});
