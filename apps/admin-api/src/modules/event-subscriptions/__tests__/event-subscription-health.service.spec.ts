import { DataSource } from "typeorm";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../common/guards/ownership-assertion.store";
import { EventSubscription } from "../entities/event-subscription.entity";
import { EventOutbox } from "../entities/event-outbox.entity";
import { EventSubscriptionDeadLetter } from "../entities/event-subscription-dead-letter.entity";
import {
  EventSubscriptionService,
  MAX_BATCH_REPLAY_DEAD_LETTERS,
} from "../event-subscription.service";
import {
  EventSubscriptionHealthService,
  MAX_HEALTH_ERROR_LENGTH,
  RECENT_HEALTH_SAMPLE_LIMIT,
  buildHealthSummary,
  classifySubscriptionHealthStatus,
  computeSuccessRate24h,
  sanitizeHealthError,
} from "../event-subscription-health.service";

const NOW = new Date("2026-12-26T18:00:00.000Z");

const adminUser: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const ownerUser: AuthUser = {
  id: 7,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const otherUser: AuthUser = {
  id: 9,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

function makeSub(
  overrides: Partial<EventSubscription> = {},
): EventSubscription {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    userId: ownerUser.id,
    eventTypes: ["execution.failed"],
    filter: null,
    url: "https://hooks.example.com/events",
    secret: undefined as unknown as string,
    enabled: true,
    consecutiveFailures: 0,
    lastFailureAt: null,
    lastFailureError: null,
    createdAt: new Date("2026-12-20T00:00:00.000Z"),
    updatedAt: new Date("2026-12-20T00:00:00.000Z"),
    ...overrides,
  };
}

function makeQueryBuilderMock<T>(opts: {
  rawMany?: unknown[];
  many?: T[];
  one?: T | null;
}) {
  const qb: Record<string, jest.Mock> = {
    select: jest.fn(),
    addSelect: jest.fn(),
    distinctOn: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    setParameter: jest.fn(),
    groupBy: jest.fn(),
    orderBy: jest.fn(),
    addOrderBy: jest.fn(),
    take: jest.fn(),
    getRawMany: jest.fn().mockResolvedValue(opts.rawMany ?? []),
    getMany: jest.fn().mockResolvedValue(opts.many ?? []),
    getOne: jest.fn().mockResolvedValue(opts.one ?? null),
  };
  for (const key of Object.keys(qb)) {
    if (key !== "getRawMany" && key !== "getMany" && key !== "getOne") {
      qb[key].mockReturnValue(qb);
    }
  }
  return qb;
}

describe("EventSubscriptionHealthService — 纯函数口径与脱敏", () => {
  it("computeSuccessRate24h：无样本返回 null，有样本返回 0–100 保留至多两位小数", () => {
    expect(computeSuccessRate24h(0, 0)).toBeNull();
    expect(computeSuccessRate24h(10, 0)).toBe(100);
    expect(computeSuccessRate24h(0, 3)).toBe(0);
    expect(computeSuccessRate24h(1, 2)).toBe(33.33);
    expect(computeSuccessRate24h(19, 1)).toBe(95);
  });

  it("classifySubscriptionHealthStatus 覆盖 idle / failing / degraded / healthy 全部边界", () => {
    expect(
      classifySubscriptionHealthStatus({
        delivered24h: 0,
        failed24h: 0,
        pendingCount: 0,
        retryingCount: 0,
        consecutiveFailures: 0,
        successRate24h: null,
      }),
    ).toBe("idle");

    expect(
      classifySubscriptionHealthStatus({
        delivered24h: 50,
        failed24h: 0,
        pendingCount: 1,
        retryingCount: 0,
        consecutiveFailures: 0,
        successRate24h: 100,
      }),
    ).toBe("healthy");

    // 在途重试 -> degraded
    expect(
      classifySubscriptionHealthStatus({
        delivered24h: 50,
        failed24h: 0,
        pendingCount: 2,
        retryingCount: 1,
        consecutiveFailures: 0,
        successRate24h: 100,
      }),
    ).toBe("degraded");

    // 24h 成功率 < 95% 且 >= 50% -> degraded
    expect(
      classifySubscriptionHealthStatus({
        delivered24h: 9,
        failed24h: 1,
        pendingCount: 0,
        retryingCount: 0,
        consecutiveFailures: 0,
        successRate24h: 90,
      }),
    ).toBe("degraded");

    // 连续失败 >= 3 -> failing
    expect(
      classifySubscriptionHealthStatus({
        delivered24h: 100,
        failed24h: 1,
        pendingCount: 0,
        retryingCount: 0,
        consecutiveFailures: 3,
        successRate24h: 99.01,
      }),
    ).toBe("failing");

    // 24h 死信新增 >= 3 -> failing
    expect(
      classifySubscriptionHealthStatus({
        delivered24h: 100,
        failed24h: 3,
        pendingCount: 0,
        retryingCount: 0,
        consecutiveFailures: 0,
        successRate24h: 97.09,
      }),
    ).toBe("failing");

    // 24h 成功率 < 50% -> failing
    expect(
      classifySubscriptionHealthStatus({
        delivered24h: 1,
        failed24h: 2,
        pendingCount: 0,
        retryingCount: 0,
        consecutiveFailures: 1,
        successRate24h: 33.33,
      }),
    ).toBe("failing");
  });

  it("sanitizeHealthError 脱敏凭据后截断至 ≤ 300 字符", () => {
    expect(sanitizeHealthError(null)).toBeNull();
    expect(sanitizeHealthError("   ")).toBeNull();

    const secretInput =
      "HTTP 500 Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123456 " +
      "postgres://app:supersecret@db:5432/prod " +
      "x".repeat(400);
    const out = sanitizeHealthError(secretInput);
    expect(out).not.toBeNull();
    expect(out!.length).toBeLessThanOrEqual(MAX_HEALTH_ERROR_LENGTH);
    expect(out).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(out).not.toContain("supersecret");
    expect(out).toContain("[REDACTED]");
  });

  it("buildHealthSummary 精确统计状态分布与积压/死信总量", () => {
    const summary = buildHealthSummary([
      {
        subscriptionId: "s1",
        url: "https://a.example.com",
        enabled: true,
        eventTypes: ["execution.failed"],
        status: "healthy",
        lastDeliveredAt: NOW.toISOString(),
        lastFailedAt: null,
        lastError: null,
        pendingCount: 2,
        retryingCount: 0,
        deadLetterCount: 0,
        delivered24h: 10,
        failed24h: 0,
        successRate24h: 100,
        consecutiveFailures: 0,
      },
      {
        subscriptionId: "s2",
        url: "https://b.example.com",
        enabled: false,
        eventTypes: ["execution.failed"],
        status: "failing",
        lastDeliveredAt: null,
        lastFailedAt: NOW.toISOString(),
        lastError: "502 Bad Gateway",
        pendingCount: 0,
        retryingCount: 0,
        deadLetterCount: 4,
        delivered24h: 0,
        failed24h: 4,
        successRate24h: 0,
        consecutiveFailures: 4,
      },
    ]);
    expect(summary).toEqual({
      totalSubscriptions: 2,
      enabledSubscriptions: 1,
      healthyCount: 1,
      degradedCount: 0,
      failingCount: 1,
      idleCount: 0,
      totalPendingCount: 2,
      totalRetryingCount: 0,
      totalDeadLetterCount: 4,
    });
  });
});

describe("EventSubscriptionHealthService — 聚合与权限口径", () => {
  it("普通用户列表仅查询本人拥有订阅（userId = user.id），不返回系统级或他人订阅", async () => {
    const subRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
    };
    const outboxRepo = { createQueryBuilder: jest.fn() };
    const deadLetterRepo = {
      createQueryBuilder: jest.fn(),
      count: jest.fn(),
      find: jest.fn(),
    };
    const svc = new EventSubscriptionHealthService(
      subRepo as never,
      outboxRepo as never,
      deadLetterRepo as never,
    );

    const res = await svc.getHealthList(ownerUser, undefined, NOW);
    expect(subRepo.find).toHaveBeenCalledWith({
      where: { userId: ownerUser.id },
      order: { createdAt: "DESC" },
      take: 500,
    });
    expect(res.summary.totalSubscriptions).toBe(0);
    expect(res.items).toEqual([]);
  });

  it("管理员列表查看全部订阅，聚合 SQL 结果并支持 status 筛选同时保持全局 summary", async () => {
    const subHealthy = makeSub({
      id: "11111111-1111-4111-8111-111111111111",
      userId: null,
      eventTypes: ["execution.completed"],
      enabled: true,
    });
    const subFailing = makeSub({
      id: "22222222-2222-4222-8222-222222222222",
      userId: ownerUser.id,
      eventTypes: ["execution.failed"],
      enabled: true,
      consecutiveFailures: 3,
      lastFailureAt: new Date("2026-12-26T17:50:00.000Z"),
      lastFailureError: "HTTP 503 with token=my-secret-value-123",
    });
    const subDisabled = makeSub({
      id: "33333333-3333-4333-8333-333333333333",
      userId: ownerUser.id,
      eventTypes: ["execution.failed"],
      enabled: false,
    });

    const subRepo = {
      find: jest.fn().mockResolvedValue([subHealthy, subFailing, subDisabled]),
      findOne: jest.fn(),
    };
    const dlStatsQb = makeQueryBuilderMock({
      rawMany: [
        {
          subscriptionId: subFailing.id,
          deadLetterCount: "5",
          failed24h: "4",
          lastDeadLetterAt: new Date("2026-12-26T17:45:00.000Z"),
        },
      ],
    });
    const dlLatestQb = makeQueryBuilderMock({
      rawMany: [
        {
          subscriptionId: subFailing.id,
          error: "older dead letter error",
        },
      ],
    });
    const deadLetterRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValueOnce(dlStatsQb)
        .mockReturnValueOnce(dlLatestQb),
      count: jest.fn().mockResolvedValue(0),
      find: jest.fn(),
    };

    const obPendingQb = makeQueryBuilderMock({
      rawMany: [
        {
          eventType: "execution.failed",
          pendingCount: "3",
          retryingCount: "2",
        },
      ],
    });
    const obDispatchedQb = makeQueryBuilderMock({
      rawMany: [
        {
          eventType: "execution.completed",
          delivered24h: "20",
          lastDeliveredAt: new Date("2026-12-26T17:55:00.000Z"),
        },
        {
          eventType: "execution.failed",
          delivered24h: "1",
          lastDeliveredAt: new Date("2026-12-26T16:00:00.000Z"),
        },
      ],
    });
    const outboxRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValueOnce(obPendingQb)
        .mockReturnValueOnce(obDispatchedQb),
    };

    const svc = new EventSubscriptionHealthService(
      subRepo as never,
      outboxRepo as never,
      deadLetterRepo as never,
    );

    const res = await svc.getHealthList(adminUser, { status: "failing" }, NOW);
    expect(subRepo.find).toHaveBeenCalledWith({
      where: {},
      order: { createdAt: "DESC" },
      take: 500,
    });

    // summary 统计筛选前的全部可见订阅（healthy=2: subHealthy + subDisabled(有1条delivered24h且停用不计pending), failing=1）
    expect(res.summary.totalSubscriptions).toBe(3);
    expect(res.summary.enabledSubscriptions).toBe(2);
    expect(res.summary.failingCount).toBe(1);
    expect(res.summary.healthyCount).toBe(2);
    expect(res.summary.totalPendingCount).toBe(3);
    expect(res.summary.totalRetryingCount).toBe(2);
    expect(res.summary.totalDeadLetterCount).toBe(5);

    // items 按 status=failing 筛选后只剩 subFailing
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      subscriptionId: subFailing.id,
      status: "failing",
      pendingCount: 3,
      retryingCount: 2,
      deadLetterCount: 5,
      delivered24h: 1,
      failed24h: 4,
      successRate24h: 20,
      consecutiveFailures: 3,
      lastDeliveredAt: "2026-12-26T16:00:00.000Z",
      lastFailedAt: "2026-12-26T17:50:00.000Z",
    });
    expect(res.items[0].lastError).toContain("[REDACTED]");
    expect(res.items[0].lastError).not.toContain("my-secret-value-123");
  });

  it("跨人访问或访问系统订阅的 :id/health 抛 403 EVENT_SUBSCRIPTION_NOT_OWNER，不存在抛 404", async () => {
    const subRepo = {
      findOne: jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(makeSub({ userId: ownerUser.id }))
        .mockResolvedValueOnce(makeSub({ userId: null })),
    };
    const svc = new EventSubscriptionHealthService(
      subRepo as never,
      {} as never,
      {} as never,
    );

    await expect(
      svc.getSubscriptionHealth(
        "99999999-9999-4999-8999-999999999999",
        adminUser,
      ),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EVENT_SUBSCRIPTION_NOT_FOUND,
    });

    await expect(
      svc.getSubscriptionHealth(
        "11111111-1111-4111-8111-111111111111",
        otherUser,
      ),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EVENT_SUBSCRIPTION_NOT_OWNER,
    });

    await expect(
      svc.getSubscriptionHealth(
        "11111111-1111-4111-8111-111111111111",
        ownerUser,
      ),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EVENT_SUBSCRIPTION_NOT_OWNER,
    });
  });

  it("带 filter DSL 的订阅仅统计匹配过滤条件的 outbox 事件", async () => {
    const filteredSub = makeSub({
      id: "44444444-4444-4444-8444-444444444444",
      userId: ownerUser.id,
      eventTypes: ["execution.failed"],
      filter: {
        all: [{ field: "data.taskId", op: "eq", values: ["42"] }],
      },
    });
    const subRepo = { find: jest.fn().mockResolvedValue([filteredSub]) };
    const deadLetterRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValueOnce(makeQueryBuilderMock({ rawMany: [] }))
        .mockReturnValueOnce(makeQueryBuilderMock({ rawMany: [] })),
      count: jest.fn().mockResolvedValue(0),
    };
    const pendingRows: EventOutbox[] = [
      {
        id: "ob-p1",
        eventId: "execution.failed:p1",
        eventType: "execution.failed",
        payload: {
          event: "execution.failed",
          occurredAt: NOW.toISOString(),
          data: { taskId: 42 },
        },
        dispatchedAt: null,
        attempts: 1,
        nextAttemptAt: new Date(NOW.getTime() + 10_000),
        leaseUntil: null,
        leaseToken: null,
        deadLettered: false,
        createdAt: new Date(NOW.getTime() - 5_000),
      },
      {
        id: "ob-p2",
        eventId: "execution.failed:p2",
        eventType: "execution.failed",
        payload: {
          event: "execution.failed",
          occurredAt: NOW.toISOString(),
          data: { taskId: 99 },
        },
        dispatchedAt: null,
        attempts: 2,
        nextAttemptAt: new Date(NOW.getTime() + 10_000),
        leaseUntil: null,
        leaseToken: null,
        deadLettered: false,
        createdAt: new Date(NOW.getTime() - 4_000),
      },
    ];
    const dispatchedRows: EventOutbox[] = [
      {
        id: "ob-d1",
        eventId: "execution.failed:d1",
        eventType: "execution.failed",
        payload: {
          event: "execution.failed",
          occurredAt: NOW.toISOString(),
          data: { taskId: 42 },
        },
        dispatchedAt: new Date(NOW.getTime() - 60_000),
        attempts: 0,
        nextAttemptAt: null,
        leaseUntil: null,
        leaseToken: null,
        deadLettered: false,
        createdAt: new Date(NOW.getTime() - 61_000),
      },
      {
        id: "ob-d2",
        eventId: "execution.failed:d2",
        eventType: "execution.failed",
        payload: {
          event: "execution.failed",
          occurredAt: NOW.toISOString(),
          data: { taskId: 99 },
        },
        dispatchedAt: new Date(NOW.getTime() - 30_000),
        attempts: 0,
        nextAttemptAt: null,
        leaseUntil: null,
        leaseToken: null,
        deadLettered: false,
        createdAt: new Date(NOW.getTime() - 31_000),
      },
    ];
    const outboxRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValueOnce(makeQueryBuilderMock({ many: pendingRows }))
        .mockReturnValueOnce(makeQueryBuilderMock({ many: dispatchedRows })),
    };

    const svc = new EventSubscriptionHealthService(
      subRepo as never,
      outboxRepo as never,
      deadLetterRepo as never,
    );
    const res = await svc.getHealthList(ownerUser, undefined, NOW);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      subscriptionId: filteredSub.id,
      status: "degraded",
      pendingCount: 1,
      retryingCount: 1,
      delivered24h: 1,
      failed24h: 0,
      successRate24h: 100,
      lastDeliveredAt: new Date(NOW.getTime() - 60_000).toISOString(),
    });
  });

  it("getSubscriptionHealth 合并 outbox 与死信样本，按时间倒序截断 10 条并脱敏错误", async () => {
    const sub = makeSub({
      id: "11111111-1111-4111-8111-111111111111",
      userId: ownerUser.id,
      eventTypes: ["execution.failed"],
    });
    const subRepo = { findOne: jest.fn().mockResolvedValue(sub) };

    const deadLetters: EventSubscriptionDeadLetter[] = Array.from(
      { length: 6 },
      (_, idx) => ({
        id: `dl-${idx}`,
        subscriptionId: sub.id,
        eventType: "execution.failed",
        payload: {
          event: "execution.failed",
          occurredAt: NOW.toISOString(),
          deliveryId: `execution.failed:dl-${idx}`,
          data: {},
        },
        error: `connect ETIMEDOUT Authorization: Bearer secret-tok-${idx}`,
        attempts: 20,
        createdAt: new Date(NOW.getTime() - idx * 60_000),
      }),
    );

    const outboxSamples: EventOutbox[] = Array.from(
      { length: 6 },
      (_, idx) => ({
        id: `ob-${idx}`,
        eventId: `execution.failed:ob-${idx}`,
        eventType: "execution.failed",
        payload: {
          event: "execution.failed",
          occurredAt: NOW.toISOString(),
          data: {},
        },
        dispatchedAt:
          idx === 0 ? null : new Date(NOW.getTime() - idx * 60_000 - 30_000),
        attempts: idx === 0 ? 2 : 0,
        nextAttemptAt: idx === 0 ? new Date(NOW.getTime() + 30_000) : null,
        leaseUntil: null,
        leaseToken: null,
        deadLettered: false,
        createdAt: new Date(NOW.getTime() - idx * 60_000 - 30_000),
      }),
    );

    const deadLetterRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValueOnce(
          makeQueryBuilderMock({
            rawMany: [
              {
                subscriptionId: sub.id,
                deadLetterCount: "6",
                failed24h: "6",
                lastDeadLetterAt: deadLetters[0].createdAt,
              },
            ],
          }),
        )
        .mockReturnValueOnce(
          makeQueryBuilderMock({
            rawMany: [{ subscriptionId: sub.id, error: deadLetters[0].error }],
          }),
        ),
      find: jest.fn().mockResolvedValue(deadLetters),
      count: jest.fn().mockResolvedValue(1),
    };

    const outboxRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValueOnce(
          makeQueryBuilderMock({
            rawMany: [
              {
                eventType: "execution.failed",
                pendingCount: "1",
                retryingCount: "1",
              },
            ],
          }),
        )
        .mockReturnValueOnce(
          makeQueryBuilderMock({
            rawMany: [
              {
                eventType: "execution.failed",
                delivered24h: "5",
                lastDeliveredAt: outboxSamples[1].dispatchedAt,
              },
            ],
          }),
        )
        .mockReturnValueOnce(makeQueryBuilderMock({ many: outboxSamples })),
    };

    const svc = new EventSubscriptionHealthService(
      subRepo as never,
      outboxRepo as never,
      deadLetterRepo as never,
    );

    const detail = await svc.getSubscriptionHealth(sub.id, ownerUser, NOW);
    expect(detail.recentEvents).toHaveLength(RECENT_HEALTH_SAMPLE_LIMIT);
    expect(detail.recentEvents[0].id).toBe("dl-0");
    expect(detail.recentEvents[0].source).toBe("dead_letter");
    expect(detail.recentEvents[0].outcome).toBe("dead_letter");
    expect(detail.recentEvents[0].error).toContain("[REDACTED]");
    expect(detail.recentEvents[0].error).not.toContain("secret-tok-0");
    expect(detail.recentEvents[1].id).toBe("ob-0");
    expect(detail.recentEvents[1].outcome).toBe("retrying");
    expect(detail.recentEvents[1].nextAttemptAt).toBe(
      new Date(NOW.getTime() + 30_000).toISOString(),
    );
    // 严格降序排列
    for (let i = 1; i < detail.recentEvents.length; i++) {
      expect(
        Date.parse(detail.recentEvents[i - 1].occurredAt),
      ).toBeGreaterThanOrEqual(Date.parse(detail.recentEvents[i].occurredAt));
    }
  });

  it("真实 TypeORM 离线元数据编译校验：健康查询 SQL 合法且绝不选取 secret 列", async () => {
    const ds = new DataSource({
      type: "postgres",
      entities: [EventSubscription, EventOutbox, EventSubscriptionDeadLetter],
    });
    // 离线构建元数据（不连库），验证 TypeORM 生成的真实 PG SQL

    await (ds as any).buildMetadatas();

    const subSql = ds
      .getRepository(EventSubscription)
      .createQueryBuilder("sub")
      .where("sub.userId = :userId", { userId: 7 })
      .getSql();
    expect(subSql).not.toContain('"secret"');

    const dlStatsSql = ds
      .getRepository(EventSubscriptionDeadLetter)
      .createQueryBuilder("dl")
      .select("dl.subscriptionId", "subscriptionId")
      .addSelect("COUNT(*)", "deadLetterCount")
      .addSelect(
        'SUM(CASE WHEN "dl"."createdAt" >= :since24h THEN 1 ELSE 0 END)',
        "failed24h",
      )
      .addSelect('MAX("dl"."createdAt")', "lastDeadLetterAt")
      .where("dl.subscriptionId IN (:...subscriptionIds)", {
        subscriptionIds: ["11111111-1111-4111-8111-111111111111"],
      })
      .setParameter("since24h", NOW)
      .groupBy("dl.subscriptionId")
      .getSql();
    expect(dlStatsSql).toContain('GROUP BY "dl"."subscriptionId"');

    const dlLatestSql = ds
      .getRepository(EventSubscriptionDeadLetter)
      .createQueryBuilder("dl")
      .select("dl.subscriptionId", "subscriptionId")
      .addSelect("dl.error", "error")
      .distinctOn(["dl.subscriptionId"])
      .where("dl.subscriptionId IN (:...subscriptionIds)", {
        subscriptionIds: ["11111111-1111-4111-8111-111111111111"],
      })
      .orderBy("dl.subscriptionId", "ASC")
      .addOrderBy("dl.createdAt", "DESC")
      .addOrderBy("dl.id", "DESC")
      .getSql();
    expect(dlLatestSql).toContain('DISTINCT ON ("dl"."subscriptionId")');

    const obPendingSql = ds
      .getRepository(EventOutbox)
      .createQueryBuilder("ob")
      .select("ob.eventType", "eventType")
      .addSelect("COUNT(*)", "pendingCount")
      .addSelect(
        'SUM(CASE WHEN "ob"."attempts" >= 1 THEN 1 ELSE 0 END)',
        "retryingCount",
      )
      .where("ob.dispatchedAt IS NULL")
      .andWhere("ob.deadLettered = false")
      .andWhere("ob.eventType IN (:...eventTypes)", {
        eventTypes: ["execution.failed"],
      })
      .groupBy("ob.eventType")
      .getSql();
    expect(obPendingSql).toContain('"ob"."dispatchedAt" IS NULL');
    expect(obPendingSql).toContain('"ob"."deadLettered" = false');
  });
});

describe("EventSubscriptionService.getDeadLettersForBatchReplay — 归属落证与上限钳制", () => {
  it("显式 addSelect secret、落 event-subscription:write 证，并将 limit 封顶在 50", async () => {
    const sub = makeSub({ secret: "real-secret-hex" });
    const qb = makeQueryBuilderMock({ one: sub });
    const subRepo = { createQueryBuilder: jest.fn().mockReturnValue(qb) };
    const deadLetterRepo = {
      find: jest.fn().mockResolvedValue([{ id: "dl-1" }]),
    };
    const svc = new EventSubscriptionService(
      subRepo as never,
      deadLetterRepo as never,
      { get: jest.fn() } as never,
    );

    await runOwnershipScope(async () => {
      const res = await svc.getDeadLettersForBatchReplay(
        sub.id,
        ownerUser,
        999,
      );
      expect(hasOwnershipAssertion("event-subscription", "write")).toBe(true);
      expect(qb.addSelect).toHaveBeenCalledWith("sub.secret");
      expect(deadLetterRepo.find).toHaveBeenCalledWith({
        where: { subscriptionId: sub.id },
        order: { createdAt: "DESC" },
        take: MAX_BATCH_REPLAY_DEAD_LETTERS,
      });
      expect(res.subscription.secret).toBe("real-secret-hex");
      expect(res.deadLetters).toHaveLength(1);
    });
  });

  it("非属主调用抛 403 且同样落证；不存在抛 404", async () => {
    const qb = makeQueryBuilderMock({ one: makeSub({ userId: ownerUser.id }) });
    const subRepo = { createQueryBuilder: jest.fn().mockReturnValue(qb) };
    const svc = new EventSubscriptionService(
      subRepo as never,
      { find: jest.fn() } as never,
      { get: jest.fn() } as never,
    );

    await runOwnershipScope(async () => {
      await expect(
        svc.getDeadLettersForBatchReplay(
          "11111111-1111-4111-8111-111111111111",
          otherUser,
        ),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.EVENT_SUBSCRIPTION_NOT_OWNER,
      });
      expect(hasOwnershipAssertion("event-subscription", "write")).toBe(true);
    });

    qb.getOne.mockResolvedValueOnce(null);
    await expect(
      svc.getDeadLettersForBatchReplay(
        "99999999-9999-4999-8999-999999999999",
        adminUser,
      ),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.EVENT_SUBSCRIPTION_NOT_FOUND,
    });
  });
});
