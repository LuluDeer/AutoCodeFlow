import { Test } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import { getRepositoryToken } from "@nestjs/typeorm";
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import { EventSubscription } from "../entities/event-subscription.entity";
import { EventSubscriptionDeadLetter } from "../entities/event-subscription-dead-letter.entity";
import { EventSubscriptionService } from "../event-subscription.service";
import {
  OUTBOUND_DISPATCHER_CLOCK,
  OutboundEventDispatcher,
} from "../outbound-event-dispatcher.service";

/**
 * Round 7 · task-31 ②：终败死信落运维面的**语句数**（逐订阅 save + 逐订阅计数）。
 *
 * ## 量化口径（修复前 / 修复后同口径）
 *
 * 只数 `deadLetterToSubscribers` 自己发起的写语句：
 *   · 死信落库：旧 `deadLetterRepo.save(create(...))` **每个订阅 1 条**；
 *     新 `deadLetterRepo.insert(rows)` **每 500 个订阅 1 条**
 *   · 失败计数：旧 `recordDeliveryFailure` **每个订阅 1 条** `UPDATE`；
 *     新 `recordDeliveryFailures` **整批 1 条** `UPDATE`
 *
 * 修复前：
 *   W=2   → 2 + 2 = **4**
 *   W=300 → 300 + 300 = **600**
 * 修复后：
 *   W=0   → **0**（无匹配订阅直接返回）
 *   W=1   → 1（insert）+ 1（聚合 UPDATE）= **2**
 *   W=300 → 1 + 1 = **2**（>500 才按 chunk 递增）
 *
 * 反证：把任一环改回逐订阅循环 ⇒ W=300 的用例立刻红（300 vs 2）。
 *
 * ## 为什么替身要真的「按行数计语句」
 *
 * 断言的是**到达数据库的语句数**（而不是 mock 的调用形态），所以替身把
 * `save` / `insert` / `createQueryBuilder().update()…execute()` 全部计入同一个
 * 计数器——生产代码换成任何「每订阅一次」的写法都会让计数线性增长。
 */

const SECRET = "s3cret-s3cret-s3cret-1234";

let seed = 0;
function makeSub(
  overrides: Partial<EventSubscription> = {},
): EventSubscription {
  seed += 1;
  return {
    id: `22222222-2222-4222-8222-${String(seed).padStart(12, "0")}`,
    userId: 7,
    eventTypes: ["execution.failed"],
    url: "https://ci.example.com/hooks",
    secret: SECRET,
    enabled: true,
    consecutiveFailures: 0,
    lastFailureAt: null,
    lastFailureError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as EventSubscription;
}

interface Counters {
  /** 到达数据库的语句数。 */
  statements: number;
  /** 死信 insert/save 语句数。 */
  deadLetterWrites: number;
  /** 失败计数 UPDATE 语句数。 */
  failureUpdates: number;
}

function makeSubRepo(counters: Counters) {
  const state = { rows: [] as EventSubscription[] };
  const repo = {
    state,
    find: jest.fn(async () => state.rows.map((r) => ({ ...r }))),
    findOne: jest.fn(async () => null),
    update: jest.fn(async () => {
      counters.statements += 1;
      counters.failureUpdates += 1;
      return { affected: 1 };
    }),
    save: jest.fn(async (row: EventSubscription) => row),
    create: jest.fn((row: Partial<EventSubscription>) => row),
    createQueryBuilder: jest.fn(() => {
      const qb: Record<string, jest.Mock> = {
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        execute: jest.fn(async () => {
          counters.statements += 1;
          counters.failureUpdates += 1;
          return { affected: state.rows.length };
        }),
        getMany: jest.fn(async () =>
          state.rows.filter((r) => r.enabled === true).map((r) => ({ ...r })),
        ),
      };
      return qb;
    }),
  };
  return repo;
}

function makeDlRepo(counters: Counters) {
  return {
    create: jest.fn((row: Partial<EventSubscriptionDeadLetter>) => row),
    save: jest.fn(async (row: unknown) => {
      counters.statements += 1;
      counters.deadLetterWrites += 1;
      return row;
    }),
    insert: jest.fn(async (rows: unknown[]) => {
      counters.statements += 1;
      counters.deadLetterWrites += 1;
      return { identifiers: rows.map(() => ({})) };
    }),
    delete: jest.fn(async () => ({ affected: 1 })),
    findAndCount: jest.fn(async () => [[], 0]),
  };
}

async function makeDispatcher(counters: Counters, subs: EventSubscription[]) {
  const subRepo = makeSubRepo(counters);
  subRepo.state.rows = subs;
  const dlRepo = makeDlRepo(counters);
  const moduleRef = await Test.createTestingModule({
    providers: [
      OutboundEventDispatcher,
      EventSubscriptionService,
      DomainEventBus,
      { provide: getRepositoryToken(EventSubscription), useValue: subRepo },
      {
        provide: getRepositoryToken(EventSubscriptionDeadLetter),
        useValue: dlRepo,
      },
      { provide: ConfigService, useValue: { get: jest.fn(() => false) } },
      {
        provide: OUTBOUND_DISPATCHER_CLOCK,
        useValue: { now: () => 1_000_000 },
      },
    ],
  }).compile();
  const dispatcher = moduleRef.get(OutboundEventDispatcher);
  dispatcher.onModuleInit();
  return { dispatcher, moduleRef, subRepo, dlRepo };
}

const payloadOf = (event = "execution.failed") =>
  ({ event, occurredAt: "t", data: {} }) as never;

const callDeadLetter = (dispatcher: OutboundEventDispatcher, attempts = 20) =>
  dispatcher.deadLetterToSubscribers(
    "execution.failed",
    payloadOf(),
    "connect ECONNREFUSED 127.0.0.1:9",
    attempts,
  );

describe("Round 7 · task-31 ② deadLetterToSubscribers：W 个订阅的语句数（恒定 vs 2W）", () => {
  it("W=0：无匹配订阅 → 0 条写语句", async () => {
    const counters: Counters = {
      statements: 0,
      deadLetterWrites: 0,
      failureUpdates: 0,
    };
    const { dispatcher, moduleRef } = await makeDispatcher(counters, []);
    try {
      await expect(callDeadLetter(dispatcher)).resolves.toEqual({
        targetCount: 0,
        deadLetteredCount: 0,
      });
      expect(counters).toEqual({
        statements: 0,
        deadLetterWrites: 0,
        failureUpdates: 0,
      });
    } finally {
      dispatcher.onModuleDestroy();
      await moduleRef.close();
    }
  });

  it("W=1：1 条 insert + 1 条聚合 UPDATE = 2", async () => {
    const counters: Counters = {
      statements: 0,
      deadLetterWrites: 0,
      failureUpdates: 0,
    };
    const { dispatcher, moduleRef } = await makeDispatcher(counters, [
      makeSub(),
    ]);
    try {
      await expect(callDeadLetter(dispatcher)).resolves.toEqual({
        targetCount: 1,
        deadLetteredCount: 1,
      });
      expect(counters).toEqual({
        statements: 2,
        deadLetterWrites: 1,
        failureUpdates: 1,
      });
    } finally {
      dispatcher.onModuleDestroy();
      await moduleRef.close();
    }
  });

  it("W=2：仍然 2 条（旧实现 4 条）", async () => {
    const counters: Counters = {
      statements: 0,
      deadLetterWrites: 0,
      failureUpdates: 0,
    };
    const { dispatcher, moduleRef } = await makeDispatcher(counters, [
      makeSub(),
      makeSub(),
    ]);
    try {
      await expect(callDeadLetter(dispatcher)).resolves.toEqual({
        targetCount: 2,
        deadLetteredCount: 2,
      });
      // 旧实现：2×save + 2×recordDeliveryFailure = 4；新实现：1 insert + 1 UPDATE。
      expect(counters).toEqual({
        statements: 2,
        deadLetterWrites: 1,
        failureUpdates: 1,
      });
    } finally {
      dispatcher.onModuleDestroy();
      await moduleRef.close();
    }
  });

  it("W=300：仍然 2 条（旧实现 600 条）——语句数不随订阅数增长", async () => {
    const counters: Counters = {
      statements: 0,
      deadLetterWrites: 0,
      failureUpdates: 0,
    };
    const subs = Array.from({ length: 300 }, () => makeSub());
    const { dispatcher, moduleRef } = await makeDispatcher(counters, subs);
    try {
      await expect(callDeadLetter(dispatcher)).resolves.toEqual({
        targetCount: 300,
        deadLetteredCount: 300,
      });
      // 反证：任一环退回逐订阅循环 ⇒ deadLetterWrites 或 failureUpdates = 300。
      expect(counters).toEqual({
        statements: 2,
        deadLetterWrites: 1,
        failureUpdates: 1,
      });
    } finally {
      dispatcher.onModuleDestroy();
      await moduleRef.close();
    }
  });
});

describe("Round 7 · task-31 ② 失败回退：批量写失败时逐订阅兜底（不丢死信、不漏计数）", () => {
  it("批量 insert 失败 → 逐订阅 save 兜底，落库条数与旧实现相同", async () => {
    const counters: Counters = {
      statements: 0,
      deadLetterWrites: 0,
      failureUpdates: 0,
    };
    const { dispatcher, moduleRef, dlRepo } = await makeDispatcher(counters, [
      makeSub(),
      makeSub(),
      makeSub(),
    ]);
    // 失败的批量语句**也是**一条到达数据库的语句（真实 PG 里它确实发了）。
    dlRepo.insert.mockImplementationOnce(async () => {
      counters.statements += 1;
      counters.deadLetterWrites += 1;
      throw new Error("batch insert exploded");
    });
    try {
      const result = await callDeadLetter(dispatcher);
      // 3 条死信全部落库（1 次批量失败 + 3 次逐行兜底）
      expect(result).toEqual({ targetCount: 3, deadLetteredCount: 3 });
      expect(counters.deadLetterWrites).toBe(4);
      // 兜底是逐行 insert（3 次）+ 失败的批量 insert（1 次）
      expect(dlRepo.insert).toHaveBeenCalledTimes(4);
    } finally {
      dispatcher.onModuleDestroy();
      await moduleRef.close();
    }
  });

  it("聚合计数 UPDATE 失败 → 逐订阅 recordDeliveryFailure 兜底，每行仍 +1", async () => {
    const counters: Counters = {
      statements: 0,
      deadLetterWrites: 0,
      failureUpdates: 0,
    };
    const { dispatcher, moduleRef, subRepo } = await makeDispatcher(counters, [
      makeSub(),
      makeSub(),
    ]);
    // 第一次 execute（批量 UPDATE）失败，随后逐订阅走 Repository.update。
    subRepo.createQueryBuilder.mockImplementationOnce(() => {
      const qb: Record<string, jest.Mock> = {
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getMany: jest.fn(async () => subRepo.state.rows.map((r) => ({ ...r }))),
      };
      return qb;
    });
    subRepo.createQueryBuilder.mockImplementationOnce(() => ({
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn(async () => {
        throw new Error("aggregate update exploded");
      }),
    }));
    try {
      const result = await callDeadLetter(dispatcher);
      expect(result).toEqual({ targetCount: 2, deadLetteredCount: 2 });
      // 兜底路径：每个订阅一条 Repository.update（计数语义不变）
      expect(subRepo.update).toHaveBeenCalledTimes(2);
    } finally {
      dispatcher.onModuleDestroy();
      await moduleRef.close();
    }
  });
});
