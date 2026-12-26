import { Logger } from "@nestjs/common";
import { FindOperator } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { KbDocReviewService } from "../kb-doc-review.service";
import {
  KB_DOC_REVIEW_CYCLE_DAYS,
  type KbDocReviewStatus,
} from "../entities/kb-doc-review.entity";

/**
 * W6-8 知识库文档复审服务单测（假仓储 + 内存替身，未接真实 PG）。
 *
 * 覆盖：
 *  (a) review：默认把 dueAt 推进 now+90d 并回到 pending；advance=false 保留 reviewed 与 dueAt；
 *  (b) snooze：1/90 天边界精确推进 dueAt；0 / 91 / 非整数 → DOC_REVIEW_INVALID_DAYS；
 *      reviewed 记录延后 → DOC_REVIEW_INVALID_STATE；
 *  (c) 归属：非负责人改期 / 复审 / 延后 → DOC_REVIEW_FORBIDDEN；不存在 → DOC_REVIEW_NOT_FOUND；
 *      ADMIN 可操作他人记录；
 *  (d) list：非 ADMIN 只看自己负责的记录；overdue 过滤；管理员按负责人过滤；
 *  (e) ensure：已有记录跳过、重复调用幂等、唯一索引 23505 计入 skipped、未知文档 404；
 *  (f) W40-11 复审生效：通过后回写 `kb_docs.reviewedAt`，谓词是**单调性**
 *      （IS NULL 或更早才写）——可重复写、绝不回退，命中 0 行只 warn 不抛。
 */

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.now();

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

const DOC_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DOC_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DOC_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const DOC_D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

interface ReviewRow {
  id: string;
  docId: string;
  ownerUserId: string;
  dueAt: Date;
  status: KbDocReviewStatus;
  lastReviewedAt: Date | null;
  lastNotifiedAt: Date | null;
  notes: string | null;
  createdByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface DocRow {
  id: string;
  title: string;
  ownerUserId: number;
  archivedAt: Date | null;
  /** W40-11：人工复审通过时间（迁移 1790000000375 加的列）。 */
  reviewedAt: Date | null;
}

const past = new Date(BASE - 30 * DAY);
const future = new Date(BASE + 30 * DAY);

const seedReviews = (): ReviewRow[] => [
  {
    id: "r-1",
    docId: DOC_A,
    ownerUserId: String(ALICE.id),
    dueAt: past,
    status: "pending",
    lastReviewedAt: null,
    lastNotifiedAt: null,
    notes: null,
    createdByUserId: String(ADMIN.id),
    createdAt: past,
    updatedAt: past,
  },
  {
    id: "r-2",
    docId: DOC_B,
    ownerUserId: String(BOB.id),
    dueAt: past,
    status: "pending",
    lastReviewedAt: null,
    lastNotifiedAt: null,
    notes: null,
    createdByUserId: String(ADMIN.id),
    createdAt: past,
    updatedAt: past,
  },
  {
    id: "r-3",
    docId: DOC_C,
    ownerUserId: String(ALICE.id),
    dueAt: future,
    status: "reviewed",
    lastReviewedAt: past,
    lastNotifiedAt: null,
    notes: "归档前复审过",
    createdByUserId: String(ADMIN.id),
    createdAt: past,
    updatedAt: past,
  },
];

const seedDocs = (): DocRow[] => [
  {
    id: DOC_A,
    title: "考勤制度",
    ownerUserId: ALICE.id,
    archivedAt: null,
    reviewedAt: null,
  },
  {
    id: DOC_B,
    title: "报销流程",
    ownerUserId: BOB.id,
    archivedAt: null,
    reviewedAt: null,
  },
  {
    id: DOC_C,
    title: "入职指引",
    ownerUserId: ALICE.id,
    archivedAt: null,
    reviewedAt: null,
  },
  {
    id: DOC_D,
    title: "差旅标准",
    ownerUserId: ALICE.id,
    archivedAt: null,
    reviewedAt: null,
  },
];

function matchValue(cond: unknown, rowVal: unknown): boolean {
  if (cond instanceof FindOperator) {
    const value = cond.value as unknown;
    switch (cond.type) {
      case "in":
        return (value as unknown[]).includes(rowVal);
      case "isNull":
        return rowVal === null || rowVal === undefined;
      case "lessThan":
        return (
          rowVal instanceof Date &&
          value instanceof Date &&
          rowVal.getTime() < value.getTime()
        );
      case "lessThanOrEqual":
        return (
          rowVal instanceof Date &&
          value instanceof Date &&
          rowVal.getTime() <= value.getTime()
        );
      default:
        return false;
    }
  }
  return rowVal === cond;
}

function matchWhere(where: unknown, row: Record<string, unknown>): boolean {
  if (Array.isArray(where)) return where.some((w) => matchWhere(w, row));
  const conds = (where ?? {}) as Record<string, unknown>;
  return Object.entries(conds).every(([key, cond]) =>
    matchValue(cond, row[key]),
  );
}

function makeReviewsRepo(seed: ReviewRow[]) {
  const rows = seed.map((row) => ({ ...row }));
  const concurrentDocIds = new Set<string>();
  let seq = 0;

  const ordered = (list: ReviewRow[]): ReviewRow[] =>
    list
      .slice()
      .sort(
        (a, b) =>
          a.dueAt.getTime() - b.dueAt.getTime() ||
          a.createdAt.getTime() - b.createdAt.getTime(),
      );

  const filter = (where: unknown): ReviewRow[] =>
    ordered(rows.filter((row) => matchWhere(where, row as never)));

  return {
    rows,
    concurrentDocIds,
    find: jest.fn(
      async (
        opts: { where?: unknown; take?: number } = {},
      ): Promise<ReviewRow[]> => {
        const hit = filter(opts.where);
        return typeof opts.take === "number" ? hit.slice(0, opts.take) : hit;
      },
    ),
    findAndCount: jest.fn(
      async (
        opts: { where?: unknown; skip?: number; take?: number } = {},
      ): Promise<[ReviewRow[], number]> => {
        const hit = filter(opts.where);
        const start = opts.skip ?? 0;
        const end =
          typeof opts.take === "number" ? start + opts.take : undefined;
        return [hit.slice(start, end), hit.length];
      },
    ),
    count: jest.fn(
      async (opts: { where?: unknown } = {}): Promise<number> =>
        rows.filter((row) => matchWhere(opts.where, row as never)).length,
    ),
    findOne: jest.fn(
      async (opts: { where?: unknown } = {}): Promise<ReviewRow | null> =>
        rows.find((row) => matchWhere(opts.where, row as never)) ?? null,
    ),
    create: jest.fn((entity: Partial<ReviewRow>): ReviewRow => {
      seq += 1;
      const now = new Date();
      return {
        id: `review-new-${seq}`,
        createdAt: now,
        updatedAt: now,
        lastReviewedAt: null,
        lastNotifiedAt: null,
        notes: null,
        createdByUserId: null,
        ...entity,
      } as ReviewRow;
    }),
    insert: jest.fn(async (entity: ReviewRow) => {
      if (
        concurrentDocIds.has(entity.docId) ||
        rows.some((row) => row.docId === entity.docId)
      ) {
        throw Object.assign(new Error("duplicate key value"), {
          code: "23505",
        });
      }
      rows.push(entity);
      return { identifiers: [{ id: entity.id }] };
    }),
    update: jest.fn(async (where: unknown, patch: Record<string, unknown>) => {
      let affected = 0;
      for (const row of rows) {
        if (!matchWhere(where, row as never)) continue;
        Object.assign(row, patch);
        affected += 1;
      }
      return { affected };
    }),
  };
}

function makeDocsRepo(seed: DocRow[]) {
  return {
    rows: seed,
    find: jest.fn(
      async (
        opts: { where?: unknown; take?: number } = {},
      ): Promise<DocRow[]> => {
        const hit = seed.filter((doc) => matchWhere(opts.where, doc as never));
        return typeof opts.take === "number" ? hit.slice(0, opts.take) : hit;
      },
    ),
    // W40-11：复审通过后回写 `kb_docs.reviewedAt`，替身按同一 where 语义改行。
    update: jest.fn(async (where: unknown, patch: Record<string, unknown>) => {
      let affected = 0;
      for (const doc of seed) {
        if (!matchWhere(where, doc as never)) continue;
        Object.assign(doc, patch);
        affected += 1;
      }
      return { affected };
    }),
  };
}

function makeService(
  reviews = seedReviews(),
  docs = seedDocs(),
  withNotifications = false,
) {
  const reviewsRepo = makeReviewsRepo(reviews);
  const docsRepo = makeDocsRepo(docs);
  const audit = { log: jest.fn(async () => undefined) };
  const userNotification = {
    create: jest.fn(async (_input: unknown) => ({})),
  };
  const service = new KbDocReviewService(
    reviewsRepo as never,
    docsRepo as never,
    audit as never,
    withNotifications ? (userNotification as never) : null,
  );
  return { service, reviewsRepo, docsRepo, audit, userNotification };
}

describe("KbDocReviewService", () => {
  it("review 默认把 dueAt 推进 now+90d 并回到 pending", async () => {
    const { service, reviewsRepo, audit } = makeService();

    const before = Date.now();
    const view = await service.review(ALICE, "r-1");
    const after = Date.now();

    expect(view.status).toBe("pending");
    expect(view.lastReviewedAt).not.toBeNull();
    const due = view.dueAt.getTime();
    expect(due).toBeGreaterThanOrEqual(before + KB_DOC_REVIEW_CYCLE_DAYS * DAY);
    expect(due).toBeLessThanOrEqual(after + KB_DOC_REVIEW_CYCLE_DAYS * DAY);
    expect(reviewsRepo.rows.find((r) => r.id === "r-1")?.status).toBe(
      "pending",
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "doc_review.review" }),
    );
  });

  it("W40-11 复审生效：advance 两种取值都把 reviewedAt 写回 kb_docs（检索降权的事实源）", async () => {
    const docs = seedDocs();
    const { service, docsRepo } = makeService(seedReviews(), docs);

    const before = Date.now();
    await service.review(ALICE, "r-1");
    const after = Date.now();

    // 条件写形状：两条都带 id + reviewedAt 谓词（ADR-026）——
    // ① 补 NULL（存量未复审）② 只前进（周期复审要能重复写）。
    const whereOps = docsRepo.update.mock.calls
      .filter(([where]) => (where as { id: string }).id === DOC_A)
      .map(
        ([where]) =>
          (where as { reviewedAt: FindOperator<Date> }).reviewedAt.type,
      );
    expect(whereOps).toEqual(["isNull", "lessThan"]);
    for (const [where, patch] of docsRepo.update.mock.calls) {
      expect(where).toHaveProperty("id", DOC_A);
      expect(patch).toEqual({ reviewedAt: expect.any(Date) });
    }

    const stamped = docs.find((doc) => doc.id === DOC_A)?.reviewedAt;
    expect(stamped).toBeInstanceOf(Date);
    expect((stamped as Date).getTime()).toBeGreaterThanOrEqual(before);
    expect((stamped as Date).getTime()).toBeLessThanOrEqual(after);
    // 未涉及的另一篇文档不受影响（不是批量 UPDATE）。
    expect(docs.find((doc) => doc.id === DOC_B)?.reviewedAt).toBeNull();

    // advance=false（留痕终态）同样是「人工确认过」，也要写。
    await service.review(BOB, "r-2", false);
    expect(docs.find((doc) => doc.id === DOC_B)?.reviewedAt).toBeInstanceOf(
      Date,
    );
  });

  it("W40-11 复审可重复写：已有 200 天前的 reviewedAt 会被推进（不是 IS NULL 一次写死）", async () => {
    const docs = seedDocs();
    const stale = new Date(Date.now() - 200 * DAY);
    const target = docs.find((doc) => doc.id === DOC_A)!;
    target.reviewedAt = stale;
    const { service } = makeService(seedReviews(), docs);

    await service.review(ALICE, "r-1");

    const stamped = docs.find((doc) => doc.id === DOC_A)?.reviewedAt;
    expect(stamped).toBeInstanceOf(Date);
    expect((stamped as Date).getTime()).toBeGreaterThan(stale.getTime());
    expect((stamped as Date).getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it("W40-11 时间只进不退：库里已有更晚的 reviewedAt 时命中 0 行、让位并 warn（不抛、不回退）", async () => {
    const docs = seedDocs();
    const newer = new Date(Date.now() + 60 * 60 * 1000);
    docs.find((doc) => doc.id === DOC_A)!.reviewedAt = newer;
    const { service, docsRepo } = makeService(seedReviews(), docs);
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);

    let threw: unknown = null;
    let warned: string | undefined;
    try {
      await service.review(ALICE, "r-1");
      // mockRestore() 会清空调用记录，必须在 restore 之前把消息抠出来。
      warned = warn.mock.calls
        .map((args) => String(args[0]))
        .find((line) => line.includes("reviewedAt skipped"));
    } catch (err) {
      threw = err;
    } finally {
      warn.mockRestore();
    }

    // 复审记录本身已提交，元数据回写让位不许把 200 变成 500。
    expect(threw).toBeNull();
    // 两条条件写都执行了，但都没命中（isNull 不匹配、lessThan 不匹配更晚值）。
    expect(docsRepo.update).toHaveBeenCalledTimes(2);
    expect(docs.find((doc) => doc.id === DOC_A)?.reviewedAt?.getTime()).toBe(
      newer.getTime(),
    );
    // 让位不是静默：warn 带 docId 与 target 时间。
    expect(warned).toContain(`docId=${DOC_A}`);
    expect(warned).toContain("target=");
  });

  it("review advance=false 保留 reviewed 状态与原 dueAt", async () => {
    const { service, reviewsRepo } = makeService();
    const original = reviewsRepo.rows.find((r) => r.id === "r-1")!.dueAt;

    const view = await service.review(ALICE, "r-1", false);

    expect(view.status).toBe("reviewed");
    expect(view.dueAt.getTime()).toBe(original.getTime());
    expect(view.lastReviewedAt).not.toBeNull();
  });

  it("snooze 边界：1/90 天精确推进，0/91/非整数 → DOC_REVIEW_INVALID_DAYS", async () => {
    const { service, reviewsRepo } = makeService();
    const original = reviewsRepo.rows.find((r) => r.id === "r-1")!.dueAt;

    const once = await service.snooze(ALICE, "r-1", 1);
    expect(once.status).toBe("snoozed");
    expect(once.dueAt.getTime()).toBe(original.getTime() + DAY);

    const ninety = await service.snooze(ALICE, "r-1", 90);
    expect(ninety.dueAt.getTime()).toBe(original.getTime() + 91 * DAY);

    for (const days of [0, 91, 2.5, -1]) {
      await expect(service.snooze(ALICE, "r-1", days)).rejects.toMatchObject({
        errorCode: "DOC_REVIEW_INVALID_DAYS",
      });
    }
  });

  it("reviewed 记录延后 → DOC_REVIEW_INVALID_STATE", async () => {
    const { service } = makeService();
    await expect(service.snooze(ALICE, "r-3", 3)).rejects.toMatchObject({
      errorCode: "DOC_REVIEW_INVALID_STATE",
    });
  });

  it("非负责人改 / 复审 / 延后 → 403；不存在 → 404；ADMIN 可操作他人记录", async () => {
    const { service } = makeService();

    for (const call of [
      () => service.update(BOB, "r-1", { notes: "x" }),
      () => service.review(BOB, "r-1"),
      () => service.snooze(BOB, "r-1", 3),
    ]) {
      await expect(call()).rejects.toMatchObject({
        errorCode: "DOC_REVIEW_FORBIDDEN",
      });
    }

    await expect(
      service.update(ALICE, "review-missing", { notes: "x" }),
    ).rejects.toMatchObject({ errorCode: "DOC_REVIEW_NOT_FOUND" });

    const byAdmin = await service.review(ADMIN, "r-2");
    expect(byAdmin.status).toBe("pending");
  });

  it("list：非 ADMIN 只看自己负责；overdue 过滤；ADMIN 按负责人过滤", async () => {
    const { service } = makeService();

    const aliceList = await service.list(ALICE, { page: 1, pageSize: 20 });
    expect(aliceList.items.map((i) => i.id)).toEqual(["r-1", "r-3"]);
    expect(aliceList.items.every((i) => i.ownerUserId === "2")).toBe(true);
    expect(aliceList.items[0].docTitle).toBe("考勤制度");

    const aliceProbe = await service.list(ALICE, {
      page: 1,
      pageSize: 20,
      ownerUserId: "3",
    });
    expect(aliceProbe.items.every((i) => i.ownerUserId === "2")).toBe(true);

    const overdue = await service.list(ADMIN, {
      page: 1,
      pageSize: 20,
      overdue: true,
    });
    expect(overdue.items.map((i) => i.id)).toEqual(["r-1", "r-2"]);

    const byOwner = await service.list(ADMIN, {
      page: 1,
      pageSize: 20,
      ownerUserId: "3",
    });
    expect(byOwner.items.map((i) => i.id)).toEqual(["r-2"]);
  });

  it("ensure：已有记录跳过，重复调用幂等，23505 计入 skipped", async () => {
    const { service, reviewsRepo } = makeService();

    const first = await service.ensure(ADMIN, {});
    expect(first).toEqual({ created: 1, skipped: 3 });
    const created = reviewsRepo.rows.find((r) => r.docId === DOC_D);
    expect(created?.ownerUserId).toBe(String(ALICE.id));
    expect(created?.createdByUserId).toBe(String(ADMIN.id));
    expect(created!.dueAt.getTime()).toBeGreaterThanOrEqual(
      Date.now() + KB_DOC_REVIEW_CYCLE_DAYS * DAY - 1000,
    );

    const second = await service.ensure(ADMIN, {});
    expect(second).toEqual({ created: 0, skipped: 4 });

    const fresh = makeService([], seedDocs());
    fresh.reviewsRepo.concurrentDocIds.add(DOC_B);
    const racy = await fresh.service.ensure(ADMIN, {});
    expect(racy).toEqual({ created: 3, skipped: 1 });
    expect(fresh.reviewsRepo.rows.some((r) => r.docId === DOC_B)).toBe(false);
  });

  it("ensure：未知 / 已归档文档 → DOC_REVIEW_DOC_MISSING", async () => {
    const docs = seedDocs().map((doc) =>
      doc.id === DOC_C ? { ...doc, archivedAt: past } : doc,
    );
    const { service } = makeService([], docs);

    await expect(
      service.ensure(ADMIN, {
        docIds: ["eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"],
      }),
    ).rejects.toMatchObject({ errorCode: "DOC_REVIEW_DOC_MISSING" });

    await expect(
      service.ensure(ADMIN, { docIds: [DOC_C] }),
    ).rejects.toMatchObject({ errorCode: "DOC_REVIEW_DOC_MISSING" });

    const ok = await service.ensure(ADMIN, { docIds: [DOC_A] });
    expect(ok).toEqual({ created: 1, skipped: 0 });
  });

  it("runDueReminders：只提醒到期的 pending 且静默 7 天，回填 lastNotifiedAt", async () => {
    const now = new Date(BASE);
    const rows: ReviewRow[] = [
      // 到期且从未提醒 → 提醒
      { ...seedReviews()[0] },
      // 已复审 → 不提醒
      { ...seedReviews()[2], dueAt: past },
      // 到期但 1 天前刚提醒过 → 静默
      {
        ...seedReviews()[1],
        id: "r-4",
        lastNotifiedAt: new Date(now.getTime() - DAY),
      },
      // 到期且 8 天前提醒过 → 提醒
      {
        ...seedReviews()[1],
        id: "r-5",
        docId: DOC_D,
        lastNotifiedAt: new Date(now.getTime() - 8 * DAY),
      },

      // 未到期 → 不提醒
      {
        ...seedReviews()[0],
        id: "r-6",
        docId: DOC_D,
        dueAt: new Date(now.getTime() + DAY),
      },
    ];
    const { service, reviewsRepo, userNotification } = makeService(
      rows,
      seedDocs(),
      true,
    );

    const notified = await service.runDueReminders(now);

    expect(notified).toBe(2);
    expect(userNotification.create).toHaveBeenCalledTimes(2);
    const ids = userNotification.create.mock.calls.map(
      (call) => (call[0] as { payload: { reviewId: string } }).payload.reviewId,
    );
    expect(ids.sort()).toEqual(["r-1", "r-5"]);
    for (const id of ["r-1", "r-5"]) {
      const row = reviewsRepo.rows.find((r) => r.id === id)!;
      expect(row.lastNotifiedAt?.getTime()).toBe(now.getTime());
    }
    for (const id of ["r-4", "r-6"]) {
      const row = reviewsRepo.rows.find((r) => r.id === id)!;
      expect(row.lastNotifiedAt?.getTime()).not.toBe(now.getTime());
    }
  });

  it("runDueReminders：通知通道缺席时不回填 lastNotifiedAt", async () => {
    const now = new Date(BASE);
    const { service, reviewsRepo } = makeService(seedReviews(), seedDocs());

    const notified = await service.runDueReminders(now);

    expect(notified).toBe(0);
    expect(reviewsRepo.rows.every((row) => row.lastNotifiedAt === null)).toBe(
      true,
    );
  });
});
