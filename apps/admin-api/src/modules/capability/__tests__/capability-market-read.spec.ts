/**
 * R38 / P0-1 + P0-3：目录读面（可见性/过滤/分页/详情）与内容指纹的**服务层**用例。
 *
 * 验收级别：**单测 / 内存替身**。这里用"能读懂 typeorm 操作符替身"的假仓储把
 * `findAndCount` 的 where 真跑一遍（而不是只断言"收到了一次查询"），于是
 * "低权限用户看不到私有/他项目能力"是**行为**结论；真 PG 上的索引与 SQL 语义
 * （jsonb ->> 'type'、ILIKE）不在本级别结论内，留给真进程集成。
 *
 * 反证清单（对应 gap-skill-marketplace.md §8 的单测口径）：
 *   · 非 ADMIN 列表里**没有**别人的私有行与 project 行；ADMIN 有；
 *   · 详情对"别人的私有 / project / 不存在"一律 404（不靠列表藏）；
 *   · 指纹写入时派生、内容三列变更时重算、客户端直传 400；
 *   · resolve/dump 附加 contentHash，且 resolve 的**全量对账**语义未被可见性收窄。
 */
jest.mock("@nestjs/common", () => {
  class HttpException extends Error {}
  class NotFoundException extends HttpException {}
  const noop =
    () =>
    (..._args: unknown[]): void =>
      undefined;
  return {
    Injectable: noop,
    Optional: noop,
    NotFoundException,
    HttpException,
    Logger: class {
      log(): void {}
      warn(): void {}
      error(): void {}
    },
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
    Column: deco,
    CreateDateColumn: deco,
    Entity: deco,
    Index: deco,
    PrimaryGeneratedColumn: deco,
    UpdateDateColumn: deco,
    In: (values: unknown[]) => ({ __op: "in", values }),
    Like: (pattern: string) => ({ __op: "like", pattern }),
    ILike: (pattern: string) => ({ __op: "ilike", pattern }),
    Raw: (fn: (alias: string) => string, params?: Record<string, unknown>) => ({
      __op: "raw",
      fn,
      params,
    }),
  };
});

jest.mock("../../../common/errors/app-error", () => ({
  AppError: class AppError extends Error {
    errorCode: string;
    params: unknown;
    constructor(code: string, params?: unknown) {
      super(code);
      this.errorCode = code;
      this.params = params;
    }
  },
}));

jest.mock("../../audit/audit.service", () => ({
  AuditService: class AuditService {},
  escapeLikePattern: (input: string) =>
    input.replace(/\\/g, "\\\\").replace(/[%_]/g, "\\$&"),
}));

jest.mock("../../users/entities/user.entity", () => ({
  UserRole: { ADMIN: "admin", USER: "user" },
}));

jest.mock("../dto/create-capability.dto", () => ({
  CAPABILITY_KINDS: ["skill", "mcp", "agent", "provider", "template"],
  CAPABILITY_VISIBILITIES: ["global", "project", "private"],
}));

import { CapabilityService } from "../capability.service";
import { capabilityContentHash } from "../capability-content-hash";

type Row = Record<string, unknown>;

interface Operator {
  __op: string;
  values?: unknown[];
  pattern?: string;
  params?: Record<string, unknown>;
}

const isOperator = (v: unknown): v is Operator =>
  typeof v === "object" &&
  v !== null &&
  typeof (v as Operator).__op === "string";

/** LIKE/ILIKE 模式 → 正则：`\%`/`\_` 是字面量，`%`/`_` 才是通配。 */
function likeToRegExp(pattern: string, flags: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "\\") {
      out += pattern[i + 1]?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") ?? "";
      i += 1;
    } else if (ch === "%") {
      out += ".*";
    } else if (ch === "_") {
      out += ".";
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`, flags);
}

function matchOperator(row: Row, column: string, op: Operator): boolean {
  const value = row[column];
  switch (op.__op) {
    case "in":
      return (op.values ?? []).includes(value);
    case "like":
      return (
        typeof value === "string" &&
        likeToRegExp(op.pattern ?? "", "").test(value)
      );
    case "ilike":
      return (
        typeof value === "string" &&
        likeToRegExp(op.pattern ?? "", "i").test(value)
      );
    case "raw": {
      // 唯一支持形态：jsonb 子键 `source ->> 'type' = :sourceType`。
      const source = row.source as Row | undefined;
      return source?.type === op.params?.sourceType;
    }
    default:
      return false;
  }
}

/** 单个 where 对象 = 列间 AND；数组 = 元素间 OR（typeorm 语义）。 */
function matchWhere(row: Row, where: unknown): boolean {
  if (where === undefined) return true;
  if (Array.isArray(where)) {
    return where.length === 0 || where.some((one) => matchWhere(row, one));
  }
  const entries = Object.entries(where as Record<string, unknown>);
  return entries.every(([column, cond]) =>
    isOperator(cond) ? matchOperator(row, column, cond) : row[column] === cond,
  );
}

interface FindArgs {
  where: unknown;
  order: Record<string, "ASC" | "DESC">;
  skip: number;
  take: number;
}

interface FakeRepo {
  rows: Row[];
  find: jest.Mock;
  findAndCount: jest.Mock;
  findOne: jest.Mock;
  create: jest.Mock;
  save: jest.Mock;
  remove: jest.Mock;
  createQueryBuilder: jest.Mock;
  lastSet: Row | null;
}

function sortRows(rows: Row[], order: Record<string, "ASC" | "DESC">): Row[] {
  const [key, dir] = Object.entries(order)[0] ?? ["createdAt", "DESC"];
  const sign = dir === "ASC" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = a[key] as Date | string;
    const bv = b[key] as Date | string;
    const at = av instanceof Date ? av.getTime() : String(av);
    const bt = bv instanceof Date ? bv.getTime() : String(bv);
    if (at === bt) return 0;
    return at < bt ? -sign : sign;
  });
}

function makeRepo(seed: Row[]): FakeRepo {
  const rows: Row[] = [...seed];
  const repo: FakeRepo = {
    rows,
    find: jest.fn(async () => [...rows]),
    findAndCount: jest.fn(async (args: FindArgs) => {
      const hit = rows.filter((row) => matchWhere(row, args.where));
      const page = sortRows(hit, args.order).slice(
        args.skip,
        args.skip + args.take,
      );
      return [page, hit.length];
    }),
    findOne: jest.fn(
      async ({ where }: { where: { id?: string; key?: string } }) =>
        rows.find((r) =>
          where.id !== undefined ? r.id === where.id : r.key === where.key,
        ) ?? null,
    ),
    create: jest.fn((data: Row) => ({ id: "cap-new", ...data })),
    save: jest.fn(async (entity: Row) => {
      rows.push(entity);
      return entity;
    }),
    remove: jest.fn(async (entity: Row) => entity),
    createQueryBuilder: jest.fn(),
    lastSet: null,
  };
  // ADR-026 条件写替身：只记录 SET 列并返回 affected=1（乐观锁语义由既有 spec 覆盖）。
  repo.createQueryBuilder.mockImplementation(() => {
    const builder: Record<string, unknown> = {};
    builder.update = jest.fn(() => builder);
    builder.set = jest.fn((set: Row) => {
      repo.lastSet = set;
      return builder;
    });
    builder.where = jest.fn(() => builder);
    builder.andWhere = jest.fn(() => builder);
    builder.execute = jest.fn(async () => ({ affected: 1 }));
    return builder;
  });
  return repo;
}

const ALICE = { id: 7, username: "alice", role: "user" };
const ADMIN = { id: 1, username: "root", role: "admin" };

const seedRow = (over: Row = {}): Row => ({
  id: "cap-1",
  key: "browser",
  kind: "skill",
  label: "Browser",
  description: null,
  version: "1.0.0",
  source: { type: "builtin" },
  visibility: "private",
  scope: { mode: "supervised", guidance: "L2" },
  manifest: { name: "browser" },
  enabled: true,
  createdBy: null,
  contentHash: null,
  owner: null,
  backer: null,
  versionPin: null,
  attestation: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-02T00:00:00Z"),
  ...over,
});

/** 四行夹具：global / 我的私有 / 别人的私有 / project 行。 */
const FIXTURE: Row[] = [
  seedRow({
    id: "cap-g",
    key: "glob",
    visibility: "global",
    createdAt: new Date("2026-01-04T00:00:00Z"),
  }),
  seedRow({
    id: "cap-a",
    key: "mine",
    createdBy: "user:7|alice",
    createdAt: new Date("2026-01-03T00:00:00Z"),
  }),
  seedRow({
    id: "cap-b",
    key: "other",
    createdBy: "user:8|bob",
    createdAt: new Date("2026-01-02T00:00:00Z"),
  }),
  seedRow({
    id: "cap-p",
    key: "proj",
    visibility: "project",
    createdAt: new Date("2026-01-01T00:00:00Z"),
  }),
];

const keysOf = (rows: Row[]): string[] =>
  rows.map((r) => r.key as string).sort();
const svcOf = (repo: FakeRepo) => new CapabilityService(repo as never, null);

describe("CapabilityService.list（R38 / P0-1 目录读面）", () => {
  it("非 ADMIN：只见 global + 自己的 private（别人的私有与 project 行不返回）", async () => {
    const repo = makeRepo(FIXTURE);
    const page = await svcOf(repo).list(
      { page: 1, pageSize: 20 } as never,
      ALICE,
    );
    expect(keysOf(page.list as unknown as Row[])).toEqual(["glob", "mine"]);
    expect(page.total).toBe(2);
    // 反证必须点名：这两条不能被"看不见"以外的任何方式带出来。
    expect(keysOf(page.list as unknown as Row[])).not.toContain("other");
    expect(keysOf(page.list as unknown as Row[])).not.toContain("proj");
    expect(page.items).toBe(page.list);
  });

  it("ADMIN：不收窄，四行全在（治理面读者）", async () => {
    const repo = makeRepo(FIXTURE);
    const page = await svcOf(repo).list(
      { page: 1, pageSize: 20 } as never,
      ADMIN,
    );
    expect(keysOf(page.list as unknown as Row[])).toEqual([
      "glob",
      "mine",
      "other",
      "proj",
    ]);
    expect(page.total).toBe(4);
  });

  it("分页下推到 SQL：skip/take + 稳定全序（createdAt DESC, id DESC）", async () => {
    const repo = makeRepo(FIXTURE);
    const page = await svcOf(repo).list(
      { page: 2, pageSize: 2 } as never,
      ADMIN,
    );
    expect(repo.findAndCount).toHaveBeenCalledTimes(1);
    const args = repo.findAndCount.mock.calls[0][0] as FindArgs;
    expect(args.skip).toBe(2);
    expect(args.take).toBe(2);
    expect(args.order).toEqual({ createdAt: "DESC", id: "DESC" });
    expect(page.total).toBe(4);
    expect(page.totalPages).toBe(2);
  });

  it("缺省分页：page=1 / pageSize=20（DTO 缺省同值）", async () => {
    const repo = makeRepo(FIXTURE);
    const page = await svcOf(repo).list(undefined, ALICE);
    const args = repo.findAndCount.mock.calls[0][0] as FindArgs;
    expect(args.skip).toBe(0);
    expect(args.take).toBe(20);
    expect(page.page).toBe(1);
    expect(page.pageSize).toBe(20);
  });

  it("q：key/label/description 大小写不敏感命中（只在可见集合内）", async () => {
    const repo = makeRepo([
      seedRow({
        id: "c1",
        key: "glob-1",
        visibility: "global",
        label: "Browser Power",
      }),
      seedRow({
        id: "c2",
        key: "glob-2",
        visibility: "global",
        description: "browser helper",
      }),
      seedRow({
        id: "c3",
        key: "glob-3",
        visibility: "global",
        label: "Shell",
      }),
      seedRow({
        id: "c4",
        key: "secret",
        createdBy: "user:8|bob",
        label: "browser secret",
      }),
    ]);
    const page = await svcOf(repo).list({ q: "BROWSER" } as never, ALICE);
    expect(keysOf(page.list as unknown as Row[])).toEqual(["glob-1", "glob-2"]);
  });

  it("kind / sourceType 过滤下推到查询条件", async () => {
    const repo = makeRepo([
      seedRow({
        id: "m1",
        key: "mcp-1",
        visibility: "global",
        kind: "mcp",
        source: { type: "git" },
      }),
      seedRow({
        id: "s1",
        key: "sk-1",
        visibility: "global",
        kind: "skill",
        source: { type: "builtin" },
      }),
    ]);
    const svc = svcOf(repo);
    const byKind = await svc.list({ kind: "mcp" } as never, ADMIN);
    expect(keysOf(byKind.list as unknown as Row[])).toEqual(["mcp-1"]);
    const bySource = await svc.list({ sourceType: "git" } as never, ADMIN);
    expect(keysOf(bySource.list as unknown as Row[])).toEqual(["mcp-1"]);
  });

  it("?visibility=private 不会放宽：非 ADMIN 仍只看自己的私有行", async () => {
    const repo = makeRepo(FIXTURE);
    const page = await svcOf(repo).list(
      { visibility: "private" } as never,
      ALICE,
    );
    expect(keysOf(page.list as unknown as Row[])).toEqual(["mine"]);
  });
});

describe("CapabilityService.findVisibleByKey（R38 / P0-1 详情面）", () => {
  it("可见：global 与自己的私有行都能按 key 取到", async () => {
    const svc = svcOf(makeRepo(FIXTURE));
    await expect(svc.findVisibleByKey("glob", ALICE)).resolves.toMatchObject({
      key: "glob",
    });
    await expect(svc.findVisibleByKey("mine", ALICE)).resolves.toMatchObject({
      key: "mine",
    });
  });

  it("反证：别人的私有行 404（不是 403，不泄露'有这个东西'）", async () => {
    const svc = svcOf(makeRepo(FIXTURE));
    await expect(svc.findVisibleByKey("other", ALICE)).rejects.toMatchObject({
      errorCode: "CAPABILITY_NOT_FOUND",
    });
  });

  it("反证：project 行对非 ADMIN 404（无项目归属列时 fail-closed）", async () => {
    const svc = svcOf(makeRepo(FIXTURE));
    await expect(svc.findVisibleByKey("proj", ALICE)).rejects.toMatchObject({
      errorCode: "CAPABILITY_NOT_FOUND",
    });
    await expect(svc.findVisibleByKey("proj", ADMIN)).resolves.toMatchObject({
      key: "proj",
    });
  });

  it("不存在与不可见同一错误码（不区分，避免枚举探测）", async () => {
    const svc = svcOf(makeRepo(FIXTURE));
    await expect(svc.findVisibleByKey("nope", ADMIN)).rejects.toMatchObject({
      errorCode: "CAPABILITY_NOT_FOUND",
    });
  });
});

describe("CapabilityService 内容指纹（R38 / P0-3）", () => {
  const createDto = (over: Row = {}): Row => ({
    key: "browser",
    kind: "skill",
    label: "Browser",
    visibility: "private",
    manifest: { name: "browser", version: "1.0.0" },
    scope: { mode: "supervised", guidance: "L2" },
    source: { type: "builtin" },
    ...over,
  });

  it("create：指纹由服务端派生（= 纯函数值），不接受请求体指定", async () => {
    const repo = makeRepo([]);
    const saved = await svcOf(repo).create(createDto() as never);
    const expected = capabilityContentHash({
      manifest: { name: "browser", version: "1.0.0" },
      scope: { mode: "supervised", guidance: "L2" },
      source: { type: "builtin" },
    });
    expect((saved as unknown as Row).contentHash).toBe(expected);
  });

  it("create：客户端直传 contentHash ⇒ VALIDATION_FAILED（语义闸在 service）", async () => {
    const repo = makeRepo([]);
    await expect(
      svcOf(repo).create(createDto({ contentHash: "a".repeat(64) }) as never),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("update：manifest 变更 ⇒ 指纹重算（用合并后的三列，不是请求体片段）", async () => {
    const repo = makeRepo([seedRow()]);
    const before = capabilityContentHash(seedRow());
    const updated = await svcOf(repo).update(
      "cap-1",
      { manifest: { name: "browser", version: "1.0.1" } } as never,
      { id: 1, username: "root", role: "admin" } as never,
    );
    const next = (repo.lastSet as Row).contentHash as string;
    const expected = capabilityContentHash({
      manifest: { name: "browser", version: "1.0.1" },
      scope: seedRow().scope,
      source: seedRow().source,
    });
    expect(next).toBe(expected);
    expect(next).not.toBe(before);
    expect((updated as unknown as Row).key).toBe("browser");
  });

  it("update：非内容字段（enabled）不重算指纹（背书/运营状态不是内容）", async () => {
    const repo = makeRepo([seedRow()]);
    await svcOf(repo).update(
      "cap-1",
      { enabled: false } as never,
      {
        id: 1,
        username: "root",
        role: "admin",
      } as never,
    );
    const set = repo.lastSet as Row;
    expect("contentHash" in set).toBe(false);
    expect(set.enabled).toBe(false);
  });

  it("update：PATCH 直传 contentHash ⇒ VALIDATION_FAILED，且不落库", async () => {
    const repo = makeRepo([seedRow()]);
    await expect(
      svcOf(repo).update("cap-1", { contentHash: "a".repeat(64) } as never),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(repo.createQueryBuilder).not.toHaveBeenCalled();
  });

  it("resolve：附加 contentHash，且对账仍是**全量**（别人的私有能力也能解析）", async () => {
    const secret = seedRow({
      id: "cap-b",
      key: "secret-cap",
      visibility: "private",
      createdBy: "user:8|bob",
    });
    const repo = makeRepo([secret]);
    const res = await svcOf(repo).resolveFor({
      key: "secret-cap",
      layers: [{ name: "managed", config: {} }],
    } as never);
    expect(res.key).toBe("secret-cap");
    expect(res.contentHash).toBe(capabilityContentHash(secret));
  });

  it("dump：三栏契约不动，指纹只作为附加字段出现", async () => {
    const repo = makeRepo([seedRow()]);
    const out = await svcOf(repo).dumpFor("browser");
    expect(Object.keys(out).sort()).toEqual(["contentHash", "dump", "key"]);
    expect(Array.isArray(out.dump)).toBe(true);
    expect(out.contentHash).toBe(capabilityContentHash(seedRow()));
  });
});
