/**
 * R38 / P1-1：评价 + 收藏的**服务层**用例。
 *
 * 验收级别：**单测 / 内存替身**（假仓储实现 PG 的唯一索引与条件 UPDATE 语义，
 * 不起 Nest、不连真库）。它证明的是"同用户唯一 / 平均分口径 / 幂等 / 不泄露
 * 存在性"这几条分支逻辑，**不**证明迁移 DDL 能在真 PG 上建起来、也不证明
 * 索引真的生效——那留给集成阶段。
 *
 * 反证清单（对应 P1-1 的单测口径）：
 *   · 本人二次评价走**条件 UPDATE**，不产生第二行、不丢 createdAt；
 *   · 平均分对**全部**评价行求值，与分页无关；
 *   · 收藏/取消收藏幂等（重复点星标不新增行、不抛冲突）；
 *   · 不可见能力按 404 处理且**零写入**（不泄露存在性）；
 *   · 他人评价删除一律 404，ADMIN 可删。
 */
jest.mock("@nestjs/common", () => {
  const noop =
    () =>
    (..._args: unknown[]): void =>
      undefined;
  // 服务在审计写失败分支里用 Logger.warn；给一个不打印的替身避免用例输出噪声。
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
    Index: deco,
    In: (values: unknown[]) => ({ __op: "in", values }),
    IsNull: () => ({ __op: "isNull" }),
    Like: (value: unknown) => ({ __op: "like", value }),
    ILike: (value: unknown) => ({ __op: "ilike", value }),
    Raw: () => ({ __op: "raw" }),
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

jest.mock("../../capability/dto/create-capability.dto", () => ({
  CAPABILITY_KINDS: ["skill", "mcp", "agent", "provider", "template"],
  CAPABILITY_VISIBILITIES: ["global", "project", "private"],
}));

jest.mock("../dto/upsert-review.dto", () => ({
  REVIEW_RATING_MIN: 1,
  REVIEW_RATING_MAX: 5,
  REVIEW_COMMENT_MAX_LENGTH: 500,
}));
jest.mock("../dto/review-view.dto", () => ({}));
jest.mock("../dto/favorite-view.dto", () => ({}));
jest.mock("../dto/review-summary-batch.dto", () => ({}));

jest.mock("../../audit/audit.service", () => ({
  AuditService: class AuditService {},
}));

// 只借 DI 元数据：真实 CapabilityService 带审计/总线/探测一整条依赖链。
jest.mock("../../capability/capability.service", () => ({
  CapabilityService: class CapabilityService {},
}));

import { CapabilitySocialService } from "../capability-social.service";
import type { SocialActor } from "../capability-social.service";
import { canViewCapability } from "../../capability/capability-visibility";
import type {
  CapabilityViewer,
  CapabilityVisibilityRow,
} from "../../capability/capability-visibility";

type Row = Record<string, any>;

interface Op {
  __op: string;
  values?: unknown[];
}

const isOp = (value: unknown): value is Op =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Op).__op === "string";

/** where：对象内 AND、数组内 OR（typeorm 语义），支持等值 / In。 */
function matchWhere(row: Row, where: unknown): boolean {
  if (where === undefined) return true;
  if (Array.isArray(where)) return where.some((one) => matchWhere(row, one));
  return Object.entries(where as Record<string, unknown>).every(
    ([column, cond]) => {
      if (!isOp(cond)) return row[column] === cond;
      if (cond.__op === "in") return (cond.values ?? []).includes(row[column]);
      throw new Error(`unsupported operator ${cond.__op}`);
    },
  );
}

/** PG 23505 + 约束名（服务据此把"已经存在"归因回幂等出口）。 */
function clashError(constraint: string): Error {
  const err = new Error(
    "duplicate key value violates unique constraint",
  ) as Error & {
    code: string;
    constraint: string;
  };
  err.code = "23505";
  err.constraint = constraint;
  return err;
}

const REVIEW_UQ = "ux_capability_review_capability_user";
const FAVORITE_UQ = "ux_capability_favorite_capability_user";

/**
 * 评价表假仓储：`insert` 真的执行 UNIQUE (capabilityId, userId)，
 * `update` 按 PG 语义处理"criteria 全匹配才命中，返回 affected"。
 */
function makeReviewRepo(seed: Row[] = []) {
  const rows: Row[] = seed.map((row) => ({ ...row }));
  let seq = rows.length;
  const insert = jest.fn(async (input: Row) => {
    const clash = rows.some(
      (row) =>
        row.capabilityId === input.capabilityId && row.userId === input.userId,
    );
    if (clash) throw clashError(REVIEW_UQ);
    seq += 1;
    const at = new Date(Date.UTC(2026, 11, 24, 0, 0, seq));
    rows.push({
      id: `review-${seq}`,
      comment: null,
      createdAt: at,
      updatedAt: at,
      ...input,
    });
    return { identifiers: [{ id: `review-${seq}` }] };
  });
  const update = jest.fn(async (criteria: unknown, partial: Row) => {
    let affected = 0;
    rows.forEach((row, index) => {
      if (!matchWhere(row, criteria)) return;
      rows[index] = { ...row, ...partial };
      affected += 1;
    });
    return { affected };
  });
  return {
    rows,
    insert,
    update,
    findOne: jest.fn(
      async (args: { where: unknown }) =>
        rows.find((row) => matchWhere(row, args.where)) ?? null,
    ),
    findAndCount: jest.fn(
      async (args: { where: unknown; skip?: number; take?: number }) => {
        const matched = rows.filter((row) => matchWhere(row, args.where));
        const sorted = [...matched].sort((a, b) => {
          const at = (a.createdAt as Date).getTime();
          const bt = (b.createdAt as Date).getTime();
          return bt - at || String(b.id).localeCompare(String(a.id));
        });
        const skip = args.skip ?? 0;
        const take = args.take ?? sorted.length;
        return [sorted.slice(skip, skip + take), matched.length];
      },
    ),
    find: jest.fn(
      async (args: { where: unknown; select?: Record<string, unknown> }) => {
        const matched = rows.filter((row) => matchWhere(row, args.where));
        return args.select
          ? matched.map((row) =>
              Object.fromEntries(
                Object.entries(row).filter(([key]) => args.select![key]),
              ),
            )
          : matched;
      },
    ),
    delete: jest.fn(async (criteria: unknown) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matchWhere(rows[i], criteria)) rows.splice(i, 1);
      }
      return { affected: before - rows.length };
    }),
  };
}

/** 收藏表假仓储：`insert` 执行 UNIQUE (capabilityId, userId)，`delete` 幂等。 */
function makeFavoriteRepo(seed: Row[] = [], caps: Row[] = []) {
  const rows: Row[] = seed.map((row) => ({ ...row }));
  let seq = rows.length;

  /** QB 替身：回放 where/andWhere 条件，按归属键 + 可见性在内存过滤（与 SQL 同口径）。 */
  const makeQueryBuilder = () => {
    const conditions: Array<{
      cond: string;
      params?: Record<string, unknown>;
    }> = [];
    const qb: Record<string, unknown> = {};
    const chain = () => qb;
    Object.assign(qb, {
      innerJoin: chain,
      where: (cond: string, params?: Record<string, unknown>) => {
        conditions.push({ cond, params });
        return qb;
      },
      andWhere: (cond: string, params?: Record<string, unknown>) => {
        conditions.push({ cond, params });
        return qb;
      },
      orderBy: chain,
      addOrderBy: chain,
      skip: chain,
      take: chain,
      getManyAndCount: async () => {
        const params = conditions.reduce(
          (acc, c) => ({ ...acc, ...(c.params ?? {}) }),
          {} as Record<string, unknown>,
        );
        const viewer: CapabilityViewer = {};
        if (typeof params.idPrefix === "string") {
          const m = /^user:(\d+)\|/.exec(params.idPrefix);
          if (m) viewer.id = Number(m[1]);
        }
        if (typeof params.username === "string")
          viewer.username = params.username;
        const matched = rows.filter((row) => row.userId === params.userId);
        const visible = matched.filter((fav) => {
          const cap = caps.find((c) => c.id === fav.capabilityId);
          return (
            !!cap && canViewCapability(cap as CapabilityVisibilityRow, viewer)
          );
        });
        const sorted = [...visible].sort((a, b) => {
          const at = (a.createdAt as Date).getTime();
          const bt = (b.createdAt as Date).getTime();
          return bt - at || String(b.id).localeCompare(String(a.id));
        });
        return [sorted, sorted.length];
      },
    });
    return qb;
  };

  return {
    rows,
    insert: jest.fn(async (input: Row) => {
      const clash = rows.some(
        (row) =>
          row.capabilityId === input.capabilityId &&
          row.userId === input.userId,
      );
      if (clash) throw clashError(FAVORITE_UQ);
      seq += 1;
      rows.push({
        id: `fav-${seq}`,
        createdAt: new Date(Date.UTC(2026, 11, 24, 0, 0, seq)),
        ...input,
      });
      return { identifiers: [{ id: `fav-${seq}` }] };
    }),
    find: jest.fn(async (args: { where: unknown; order?: unknown }) => {
      const matched = rows.filter((row) => matchWhere(row, args.where));
      return [...matched].sort((a, b) => {
        const at = (a.createdAt as Date).getTime();
        const bt = (b.createdAt as Date).getTime();
        return bt - at || String(b.id).localeCompare(String(a.id));
      });
    }),
    createQueryBuilder: jest.fn(makeQueryBuilder),
    delete: jest.fn(async (criteria: unknown) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matchWhere(rows[i], criteria)) rows.splice(i, 1);
      }
      return { affected: before - rows.length };
    }),
  };
}

function makeCapRepo(caps: Row[]) {
  return {
    find: jest.fn(async (args: { where: unknown }) =>
      caps.filter((cap) => matchWhere(cap, args.where)),
    ),
  };
}

function makeUserRepo(users: Row[]) {
  return {
    find: jest.fn(async (args: { where: unknown }) =>
      users.filter((user) => matchWhere(user, args.where)),
    ),
  };
}

const notFoundError = (): Error => {
  const err = new Error("CAPABILITY_NOT_FOUND") as Error & {
    errorCode: string;
  };
  err.errorCode = "CAPABILITY_NOT_FOUND";
  return err;
};

/** 目录读面替身：可见性判定复用真实 `canViewCapability`（与生产同口径）。 */
function makeCapabilityService(caps: Row[]) {
  const byKey = new Map(caps.map((cap) => [cap.key, cap]));
  return {
    findVisibleByKey: jest.fn(
      async (key: string, viewer?: CapabilityViewer | null) => {
        const cap = byKey.get(key);
        if (
          !cap ||
          !canViewCapability(cap as CapabilityVisibilityRow, viewer)
        ) {
          throw notFoundError();
        }
        return cap;
      },
    ),
  };
}

const CAP_GLOBAL: Row = {
  id: "cap-1",
  key: "browser",
  label: "Browser",
  kind: "skill",
  visibility: "global",
  createdBy: null,
  owner: null,
};

/** 别人的 private 能力：ALICE 看不见，故对她的全部写面/读面都应 404。 */
const CAP_PRIVATE_OTHER: Row = {
  id: "cap-9",
  key: "hidden",
  label: "Hidden",
  kind: "mcp",
  visibility: "private",
  createdBy: "user:99|bob",
  owner: null,
};

const ALICE: SocialActor = { userId: 7, username: "alice", isAdmin: false };
const BOB: SocialActor = { userId: 8, username: "bob", isAdmin: false };
const ADMIN: SocialActor = { userId: 1, username: "root", isAdmin: true };

function build(options: {
  reviews?: Row[];
  favorites?: Row[];
  capabilities?: Row[];
  caps?: Row[];
  users?: Row[];
}) {
  const reviewRepo = makeReviewRepo(options.reviews ?? []);
  const seedCaps = options.caps ??
    options.capabilities ?? [CAP_GLOBAL, CAP_PRIVATE_OTHER];
  const favoriteRepo = makeFavoriteRepo(options.favorites ?? [], seedCaps);
  const capRepo = makeCapRepo(seedCaps);
  const userRepo = makeUserRepo(
    options.users ?? [
      { id: 7, username: "alice" },
      { id: 8, username: "bob" },
    ],
  );
  const audit = { log: jest.fn(async () => undefined) };
  const capabilities = makeCapabilityService(
    options.capabilities ?? [CAP_GLOBAL, CAP_PRIVATE_OTHER],
  );
  const svc = new CapabilitySocialService(
    reviewRepo as never,
    favoriteRepo as never,
    capRepo as never,
    userRepo as never,
    capabilities as never,
    audit as never,
  );
  return {
    svc,
    reviewRepo,
    favoriteRepo,
    capRepo,
    userRepo,
    audit,
    capabilities,
  };
}

describe("CapabilitySocialService · 评价（R38 / P1-1）", () => {
  it("同一用户二次评价走条件 UPDATE：不新增行、保留 createdAt、写审计", async () => {
    const createdAt = new Date(Date.UTC(2026, 11, 20, 8, 0, 0));
    const { svc, reviewRepo, audit } = build({
      reviews: [
        {
          id: "review-1",
          capabilityId: "cap-1",
          userId: ALICE.userId,
          rating: 2,
          comment: "不太好用",
          createdAt,
          updatedAt: createdAt,
        },
      ],
    });

    const view = await svc.upsertReview(
      "browser",
      { rating: 5, comment: "  其实很好用  " },
      ALICE,
    );

    expect(reviewRepo.rows).toHaveLength(1);
    expect(reviewRepo.insert).not.toHaveBeenCalled();
    expect(reviewRepo.update).toHaveBeenCalledWith(
      { capabilityId: "cap-1", userId: ALICE.userId },
      expect.objectContaining({ rating: 5, comment: "其实很好用" }),
    );
    expect(view).toMatchObject({
      id: "review-1",
      rating: 5,
      comment: "其实很好用",
      userName: "alice",
      createdAt,
    });
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "capability.review.upsert",
        resourceId: "cap-1",
        detail: expect.objectContaining({ mode: "update", rating: 5 }),
      }),
    );
  });

  it("首次评价走 INSERT（条件 UPDATE 命中 0 行后才插入）", async () => {
    const { svc, reviewRepo } = build({});

    const view = await svc.upsertReview(
      "browser",
      { rating: 4, comment: "   " },
      ALICE,
    );

    expect(reviewRepo.rows).toHaveLength(1);
    expect(reviewRepo.insert).toHaveBeenCalledTimes(1);
    expect(reviewRepo.rows[0]).toMatchObject({
      capabilityId: "cap-1",
      userId: ALICE.userId,
      rating: 4,
      comment: null,
    });
    expect(view.comment).toBeNull();
    expect(view.userName).toBe("alice");
  });

  it("平均分对全部行求值，与分页无关；userName 由 users 补，缺名字回落匿名", async () => {
    const at = (h: number): Date => new Date(Date.UTC(2026, 11, 20, h, 0, 0));
    const { svc } = build({
      reviews: [
        {
          id: "review-1",
          capabilityId: "cap-1",
          userId: 7,
          rating: 5,
          comment: "赞",
          createdAt: at(3),
          updatedAt: at(3),
        },
        {
          id: "review-2",
          capabilityId: "cap-1",
          userId: 8,
          rating: 4,
          comment: null,
          createdAt: at(2),
          updatedAt: at(2),
        },
        {
          id: "review-3",
          capabilityId: "cap-1",
          userId: 3,
          rating: 4,
          comment: null,
          createdAt: at(1),
          updatedAt: at(1),
        },
      ],
    });

    const page = await svc.listReviews("browser", 1, 1, { id: ALICE.userId });

    expect(page.items).toHaveLength(1);
    expect(page.total).toBe(3);
    expect(page.summary).toEqual({ count: 3, averageRating: 4.33 });
    // 第三行属于已被删除的账号（userRepo 里没有 id=3）⇒ 回落「匿名」。
    const all = await svc.listReviews("browser", 1, 20, { id: ALICE.userId });
    expect(all.items.map((item) => item.userName)).toEqual([
      "alice",
      "bob",
      "匿名",
    ]);
  });

  it("他人评价删除一律 404 且不删行；ADMIN 可删", async () => {
    const at = new Date(Date.UTC(2026, 11, 20, 8, 0, 0));
    const { svc, reviewRepo } = build({
      reviews: [
        {
          id: "review-1",
          capabilityId: "cap-1",
          userId: BOB.userId,
          rating: 3,
          comment: null,
          createdAt: at,
          updatedAt: at,
        },
      ],
    });

    await expect(
      svc.removeReview("browser", "review-1", ALICE),
    ).rejects.toMatchObject({ errorCode: "CAPABILITY_NOT_FOUND" });
    expect(reviewRepo.rows).toHaveLength(1);
    expect(reviewRepo.delete).not.toHaveBeenCalled();

    await svc.removeReview("browser", "review-1", ADMIN);
    expect(reviewRepo.rows).toHaveLength(0);
  });
});

describe("CapabilitySocialService · 收藏（R38 / P1-1）", () => {
  it("收藏幂等：重复收藏不新增行、不抛冲突；取消收藏幂等", async () => {
    const { svc, favoriteRepo } = build({});

    await expect(svc.favorite("browser", ALICE)).resolves.toEqual({
      favorited: true,
    });
    await expect(svc.favorite("browser", ALICE)).resolves.toEqual({
      favorited: true,
    });
    expect(favoriteRepo.rows).toHaveLength(1);

    await expect(svc.unfavorite("browser", ALICE)).resolves.toEqual({
      favorited: false,
    });
    await expect(svc.unfavorite("browser", ALICE)).resolves.toEqual({
      favorited: false,
    });
    expect(favoriteRepo.rows).toHaveLength(0);
  });

  it("我的收藏：按可见性过滤（private 他人能力静默消失），total 与 items 同口径", async () => {
    const at = (h: number): Date => new Date(Date.UTC(2026, 11, 20, h, 0, 0));
    const { svc } = build({
      favorites: [
        {
          id: "fav-1",
          capabilityId: "cap-1",
          userId: ALICE.userId,
          createdAt: at(2),
        },
        {
          id: "fav-2",
          capabilityId: "cap-9",
          userId: ALICE.userId,
          createdAt: at(1),
        },
      ],
    });

    const page = await svc.listMyFavorites(ALICE, 1, 20);

    expect(page.total).toBe(1);
    expect(page.items).toEqual([
      expect.objectContaining({
        key: "browser",
        label: "Browser",
        kind: "skill",
      }),
    ]);
  });

  it("不可见能力一律 404，且零写入（评价/收藏三条写路径都不得落库）", async () => {
    const { svc, reviewRepo, favoriteRepo } = build({});
    const viewer = { id: ALICE.userId, username: ALICE.username };

    await expect(
      svc.upsertReview("hidden", { rating: 5 }, ALICE),
    ).rejects.toMatchObject({ errorCode: "CAPABILITY_NOT_FOUND" });
    await expect(svc.favorite("hidden", ALICE)).rejects.toMatchObject({
      errorCode: "CAPABILITY_NOT_FOUND",
    });
    await expect(
      svc.listReviews("hidden", 1, 20, viewer),
    ).rejects.toMatchObject({ errorCode: "CAPABILITY_NOT_FOUND" });
    await expect(
      svc.listReviews("missing", 1, 20, viewer),
    ).rejects.toMatchObject({ errorCode: "CAPABILITY_NOT_FOUND" });

    expect(reviewRepo.insert).not.toHaveBeenCalled();
    expect(reviewRepo.update).not.toHaveBeenCalled();
    expect(favoriteRepo.insert).not.toHaveBeenCalled();
    expect(reviewRepo.rows).toHaveLength(0);
    expect(favoriteRepo.rows).toHaveLength(0);
  });

  it("批量摘要：只返回可见能力，平均分对全部评价行求值（与分页无关）", async () => {
    const at = (h: number): Date => new Date(Date.UTC(2026, 11, 20, h, 0, 0));
    const { svc } = build({
      reviews: [
        {
          id: "r1",
          capabilityId: "cap-1",
          userId: 7,
          rating: 5,
          comment: null,
          createdAt: at(2),
          updatedAt: at(2),
        },
        {
          id: "r2",
          capabilityId: "cap-1",
          userId: 8,
          rating: 3,
          comment: null,
          createdAt: at(1),
          updatedAt: at(1),
        },
      ],
    });

    const out = await svc.reviewSummaryByKeys(["browser", "hidden"], {
      id: ALICE.userId,
      username: ALICE.username,
    });

    expect(out).toEqual([{ key: "browser", count: 2, averageRating: 4 }]);
  });
});
