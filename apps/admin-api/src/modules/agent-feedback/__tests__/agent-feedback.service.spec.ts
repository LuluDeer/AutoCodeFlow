import { FindOperator } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { FEEDBACK_REASON_TAGS } from "../agent-feedback.constants";
import {
  AgentFeedbackService,
  sanitizeFeedbackComment,
} from "../agent-feedback.service";

/**
 * W6-4 AI 回答反馈服务单测（假仓储 + 内存替身，未接真实 PG）。
 *
 * 覆盖：
 *  (a) 同一 (sessionId, messageRef, userId) 重复提交改更新，只留一行；
 *  (b) 非法 rating / 非法 reason / 不成对的 sessionId+messageRef → 400；
 *  (c) 统计聚合：总量 / 好评率 / 按天 / 按员工 / 按模型 / 差评原因；
 *  (d) 非管理员看统计 / 最近反馈 → 403；
 *  (e) 非本人删除 → 404；本人删除成功；
 *  (f) 评论截断与脱敏是确定性纯函数。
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

interface FeedbackRow {
  id: string;
  sessionId: string | null;
  messageRef: string | null;
  rating: "up" | "down";
  reasonTags: string[];
  comment: string | null;
  userId: string;
  employeeId: string | null;
  model: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const matchField = (whereVal: unknown, rowVal: unknown): boolean => {
  if (whereVal instanceof FindOperator) {
    if (whereVal.type === "between") {
      const [from, to] = whereVal.value as [Date, Date];
      const at = rowVal instanceof Date ? rowVal : new Date(String(rowVal));
      return at.getTime() >= from.getTime() && at.getTime() <= to.getTime();
    }
    if (whereVal.type === "in") {
      return (whereVal.value as unknown[]).includes(rowVal);
    }
    return rowVal === whereVal.value;
  }
  if (Array.isArray(whereVal)) return whereVal.includes(rowVal);
  return rowVal === whereVal;
};

const matchEq = (
  where: Record<string, unknown>,
  row: Record<string, unknown>,
): boolean =>
  Object.keys(where).every((k) =>
    where[k] === undefined ? true : matchField(where[k], row[k]),
  );

interface FindArgs {
  where?: Record<string, unknown>;
  order?: Record<string, "ASC" | "DESC">;
  take?: number;
}

function makeRepo(source: FeedbackRow[] = []) {
  const rows = source.map((r) => ({ ...r, reasonTags: [...r.reasonTags] }));
  const applyOrder = (list: FeedbackRow[], order?: FindArgs["order"]) => {
    if (!order) return list;
    const [key, dir] = Object.entries(order)[0] ?? [];
    if (!key) return list;
    return list.slice().sort((a, b) => {
      const av = a[key as keyof FeedbackRow];
      const bv = b[key as keyof FeedbackRow];
      const delta =
        av instanceof Date && bv instanceof Date
          ? av.getTime() - bv.getTime()
          : String(av).localeCompare(String(bv));
      return dir === "DESC" ? -delta : delta;
    });
  };
  return {
    rows,
    create: jest.fn((input: Partial<FeedbackRow>) => ({
      ...input,
      id: `fb-${rows.length + 1}`,
    })),
    insert: jest.fn(async (entity: Partial<FeedbackRow> & { id: string }) => {
      const now = new Date("2026-12-24T00:00:00Z");
      rows.push({
        sessionId: null,
        messageRef: null,
        rating: "up",
        reasonTags: [],
        comment: null,
        userId: "0",
        employeeId: null,
        model: null,
        ...entity,
        id: entity.id,
        createdAt: now,
        updatedAt: now,
      } as FeedbackRow);
      return { identifiers: [{ id: entity.id }] };
    }),
    find: jest.fn(async ({ where = {}, order, take }: FindArgs = {}) => {
      const filtered = rows.filter((r) =>
        matchEq(where, r as unknown as Record<string, unknown>),
      );
      const ordered = applyOrder(filtered, order);
      return take === undefined ? ordered : ordered.slice(0, take);
    }),
    findOne: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.find((r) =>
          matchEq(where, r as unknown as Record<string, unknown>),
        ) ?? null,
    ),
    findOneOrFail: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.find((r) =>
          matchEq(where, r as unknown as Record<string, unknown>),
        ) ?? { id: "missing" },
    ),
    update: jest.fn(
      async (
        where: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        let affected = 0;
        rows.forEach((r) => {
          if (!matchEq(where, r as unknown as Record<string, unknown>)) return;
          Object.assign(r, patch, { updatedAt: new Date() });
          affected += 1;
        });
        return { affected };
      },
    ),
    delete: jest.fn(async (where: Record<string, unknown>) => {
      const idx = rows.findIndex((r) =>
        matchEq(where, r as unknown as Record<string, unknown>),
      );
      if (idx >= 0) rows.splice(idx, 1);
      return { affected: idx >= 0 ? 1 : 0 };
    }),
  };
}

const makeService = (rows: FeedbackRow[] = []) => {
  const repo = makeRepo(rows);
  const service = new AgentFeedbackService(repo as never);
  return { service, repo };
};

const row = (patch: Partial<FeedbackRow>): FeedbackRow => ({
  id: `fb-${Math.random().toString(36).slice(2, 8)}`,
  sessionId: null,
  messageRef: null,
  rating: "up",
  reasonTags: [],
  comment: null,
  userId: String(ALICE.id),
  employeeId: null,
  model: null,
  createdAt: new Date("2026-12-01T10:00:00Z"),
  updatedAt: new Date("2026-12-01T10:00:00Z"),
  ...patch,
});

describe("AgentFeedbackService", () => {
  it("同一会话同一条消息重复提交改为更新，只留一行", async () => {
    const { service, repo } = makeService();

    const first = await service.submit(ALICE, {
      rating: "up",
      sessionId: "sess-1",
      messageRef: "msg-1",
    });
    expect(first.rating).toBe("up");

    const second = await service.submit(ALICE, {
      rating: "down",
      reasonTags: ["slow"],
      comment: "  太慢了  ",
      sessionId: "sess-1",
      messageRef: "msg-1",
    });
    expect(second.id).toBe(first.id);
    expect(second.rating).toBe("down");
    expect(second.comment).toBe("太慢了");
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].reasonTags).toEqual(["slow"]);
  });

  it("同一消息不同用户各自一条；自由反馈不做去重", async () => {
    const { service, repo } = makeService();

    await service.submit(ALICE, {
      rating: "up",
      sessionId: "sess-1",
      messageRef: "msg-1",
    });
    await service.submit(BOB, {
      rating: "down",
      sessionId: "sess-1",
      messageRef: "msg-1",
    });
    await service.submit(ALICE, { rating: "up" });
    await service.submit(ALICE, { rating: "down" });

    expect(repo.rows).toHaveLength(4);
    expect(
      repo.rows.filter(
        (r) => r.sessionId === "sess-1" && r.messageRef === "msg-1",
      ),
    ).toHaveLength(2);
  });

  it("非法 rating / 非法 reason / 未成对的会话与消息一律 400", async () => {
    const { service } = makeService();

    await expect(
      service.submit(ALICE, { rating: "meh" as never }),
    ).rejects.toMatchObject({ errorCode: "AGENT_FEEDBACK_INVALID_RATING" });

    await expect(
      service.submit(ALICE, {
        rating: "down",
        reasonTags: ["bogus" as never],
      }),
    ).rejects.toMatchObject({ errorCode: "AGENT_FEEDBACK_INVALID_REASON" });

    await expect(
      service.submit(ALICE, {
        rating: "up",
        sessionId: "sess-1",
      }),
    ).rejects.toMatchObject({ errorCode: "AGENT_FEEDBACK_PAIR_INVALID" });
  });

  it("原因去重且超过上限 5 项拒绝（白名单只有 9 个，重复仍算一项）", async () => {
    const { service, repo } = makeService();

    const saved = await service.submit(ALICE, {
      rating: "down",
      reasonTags: ["slow", "slow", "verbose"],
    });
    expect(saved.reasonTags).toEqual(["slow", "verbose"]);
    expect(repo.rows).toHaveLength(1);

    await expect(
      service.submit(ALICE, {
        rating: "down",
        reasonTags: [
          "irrelevant",
          "incorrect",
          "slow",
          "verbose",
          "format",
          "other",
        ] as never,
      }),
    ).rejects.toMatchObject({ errorCode: "AGENT_FEEDBACK_INVALID_REASON" });
  });

  it("W15-4 新增 security / stability / cost 机器码可提交并落库，other 保持最后", async () => {
    const { service, repo } = makeService();

    const saved = await service.submit(ALICE, {
      rating: "down",
      reasonTags: ["security", "stability", "cost"],
    });
    expect(saved.reasonTags).toEqual(["security", "stability", "cost"]);
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].reasonTags).toEqual(["security", "stability", "cost"]);

    expect(FEEDBACK_REASON_TAGS).toEqual([
      "irrelevant",
      "incorrect",
      "slow",
      "verbose",
      "format",
      "security",
      "stability",
      "cost",
      "other",
    ]);
  });

  it("统计聚合：总量 / 好评率 / 按天 / 按员工 / 按模型 / 差评原因", async () => {
    const employeeA = "11111111-1111-4111-8111-111111111111";
    const employeeB = "22222222-2222-4111-8222-222222222222";
    const { service } = makeService([
      row({
        rating: "up",
        employeeId: employeeA,
        model: "model-a",
        createdAt: new Date("2026-12-01T09:00:00Z"),
      }),
      row({
        rating: "down",
        reasonTags: ["slow", "verbose"],
        employeeId: employeeA,
        model: "model-a",
        createdAt: new Date("2026-12-01T11:00:00Z"),
      }),
      row({
        rating: "up",
        employeeId: employeeB,
        model: "model-b",
        createdAt: new Date("2026-12-02T09:00:00Z"),
      }),
      row({
        rating: "down",
        reasonTags: ["slow"],
        employeeId: null,
        model: null,
        createdAt: new Date("2026-12-02T10:00:00Z"),
      }),
    ]);

    const stats = await service.stats(ADMIN, {
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-02T23:59:59Z",
    });

    expect(stats.total).toBe(4);
    expect(stats.up).toBe(2);
    expect(stats.down).toBe(2);
    expect(stats.positiveRate).toBe(50);

    expect(stats.dailyTrend.map((d) => d.date)).toEqual([
      "2026-12-01",
      "2026-12-02",
    ]);
    expect(stats.dailyTrend[0]).toMatchObject({ total: 2, up: 1, down: 1 });
    expect(stats.dailyTrend[1]).toMatchObject({ total: 2, up: 1, down: 1 });

    expect(stats.byEmployee).toEqual([
      { employeeId: employeeA, total: 2, up: 1, down: 1, positiveRate: 50 },
      { employeeId: employeeB, total: 1, up: 1, down: 0, positiveRate: 100 },
      { employeeId: null, total: 1, up: 0, down: 1, positiveRate: 0 },
    ]);

    expect(stats.byModel[0]).toEqual({
      model: "model-a",
      total: 2,
      up: 1,
      down: 1,
      positiveRate: 50,
    });
    expect(stats.byModel.map((m) => m.model)).toEqual([
      "model-a",
      "model-b",
      null,
    ]);

    expect(stats.byReason).toEqual([
      { reason: "slow", count: 2 },
      { reason: "verbose", count: 1 },
    ]);
  });

  it("统计按员工 / 模型过滤，只统计窗口内数据", async () => {
    const employeeA = "11111111-1111-4111-8111-111111111111";
    const employeeB = "22222222-2222-4111-8222-222222222222";
    const { service } = makeService([
      row({ employeeId: employeeA, model: "model-a", rating: "up" }),
      row({ employeeId: employeeB, model: "model-b", rating: "down" }),
      row({
        employeeId: employeeA,
        model: "model-a",
        rating: "up",
        createdAt: new Date("2026-11-01T00:00:00Z"),
      }),
    ]);

    const byEmployee = await service.stats(ADMIN, {
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-31T00:00:00Z",
      employeeId: employeeA,
    });
    expect(byEmployee.total).toBe(1);
    expect(byEmployee.byEmployee).toEqual([
      { employeeId: employeeA, total: 1, up: 1, down: 0, positiveRate: 100 },
    ]);

    const byModel = await service.stats(ADMIN, {
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-31T00:00:00Z",
      model: "model-b",
    });
    expect(byModel.total).toBe(1);
    expect(byModel.byModel).toEqual([
      { model: "model-b", total: 1, up: 0, down: 1, positiveRate: 0 },
    ]);
  });

  it("结束时间早于开始时间 → 400", async () => {
    const { service } = makeService();
    await expect(
      service.stats(ADMIN, {
        from: "2026-12-10T00:00:00Z",
        to: "2026-12-01T00:00:00Z",
      }),
    ).rejects.toMatchObject({ errorCode: "AGENT_FEEDBACK_RANGE_INVALID" });
  });

  it("非管理员看统计 / 最近反馈 → 403", async () => {
    const { service } = makeService([row({ rating: "down" })]);

    await expect(service.stats(ALICE, {})).rejects.toMatchObject({
      errorCode: "AGENT_FEEDBACK_FORBIDDEN",
    });
    await expect(service.recent(ALICE, {})).rejects.toMatchObject({
      errorCode: "AGENT_FEEDBACK_FORBIDDEN",
    });
  });

  it("最近反馈：rating 过滤、按时间倒序、评论脱敏截断", async () => {
    const longComment = `联系 alice@example.com 手机 13800138000 IP 10.0.0.1 ${"字".repeat(600)}`;
    const { service } = makeService([
      row({
        rating: "down",
        comment: longComment,
        createdAt: new Date("2026-12-02T00:00:00Z"),
      }),
      row({
        rating: "up",
        createdAt: new Date("2026-12-01T00:00:00Z"),
      }),
    ]);

    const recent = await service.recent(ADMIN, { limit: 10 });
    expect(recent.items.map((i) => i.rating)).toEqual(["down", "up"]);

    const down = recent.items[0];
    expect(down.comment).not.toContain("alice@example.com");
    expect(down.comment).not.toContain("13800138000");
    expect(down.comment).not.toContain("10.0.0.1");
    expect(down.comment).toContain("[email]");
    expect(down.comment).toContain("[phone]");
    expect(down.comment).toContain("[ip]");
    expect(down.commentTruncated).toBe(true);
    expect([...(down.comment ?? "")]).toHaveLength(500);

    const onlyDown = await service.recent(ADMIN, { limit: 10, rating: "down" });
    expect(onlyDown.items).toHaveLength(1);
    expect(onlyDown.items[0].rating).toBe("down");
  });

  it("我的反馈按当前用户隔离，可按会话过滤", async () => {
    const { service } = makeService([
      row({ userId: String(ALICE.id), sessionId: "sess-1" }),
      row({ userId: String(ALICE.id), sessionId: "sess-2" }),
      row({ userId: String(BOB.id), sessionId: "sess-1" }),
    ]);

    const all = await service.mine(ALICE, {});
    expect(all.items).toHaveLength(2);
    expect(all.items.every((i) => i.userId === String(ALICE.id))).toBe(true);

    const scoped = await service.mine(ALICE, { sessionId: "sess-1" });
    expect(scoped.items).toHaveLength(1);
    expect(scoped.items[0].sessionId).toBe("sess-1");
  });

  it("删除本人反馈成功；非本人 / 不存在 → 404", async () => {
    const own = row({ userId: String(ALICE.id) });
    const other = row({ userId: String(BOB.id) });
    const { service, repo } = makeService([own, other]);

    await service.remove(ALICE, own.id);
    expect(repo.rows.find((r) => r.id === own.id)).toBeUndefined();

    await expect(service.remove(ALICE, other.id)).rejects.toMatchObject({
      errorCode: "AGENT_FEEDBACK_NOT_FOUND",
    });
    await expect(service.remove(ALICE, "fb-missing")).rejects.toMatchObject({
      errorCode: "AGENT_FEEDBACK_NOT_FOUND",
    });
  });
});

describe("sanitizeFeedbackComment", () => {
  it("空值返回 null，不编造占位", () => {
    expect(sanitizeFeedbackComment(null)).toEqual({
      text: null,
      truncated: false,
    });
    expect(sanitizeFeedbackComment("   ")).toEqual({
      text: null,
      truncated: false,
    });
  });

  it("未超长时不截断，脱敏仍生效", () => {
    const result = sanitizeFeedbackComment(
      "报文里带了 user@corp.example 和 13912345678",
    );
    expect(result.truncated).toBe(false);
    expect(result.text).toBe("报文里带了 [email] 和 [phone]");
  });

  it("按 Unicode 码点截断，代理对不被切半", () => {
    const text = "🙂".repeat(600);
    const result = sanitizeFeedbackComment(text);
    expect(result.truncated).toBe(true);
    expect([...(result.text ?? "")]).toHaveLength(500);
    expect(result.text).toBe("🙂".repeat(500));
  });
});
