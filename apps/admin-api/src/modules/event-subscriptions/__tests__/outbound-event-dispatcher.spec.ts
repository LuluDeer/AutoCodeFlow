/**
 * C5（api-perf.md P1）· 出站派发器的三件事，逐条钉死：
 *
 *   ① **订阅快照缓存**：50 个事件只读一次订阅表（`createQueryBuilder` 计数 == 1）。
 *      旧实现是「每个终态事件整表读一次」⇒ 本用例在旧实现下红（50 次）。
 *   ② **有界并发**：20 个订阅、投递全挂起 ⇒ 同时在飞 ≤ 8，全部结束后计数 == 20。
 *   ③ **invalidate**：dispatch 一次 → 走 service 写路径 `setEnabled(id,false)`
 *      → 再 dispatch ⇒ 目标订阅数 0，且订阅表查询次数 +1。
 *      这条钉的是「禁用**立即**生效，不等 TTL」——没有 invalidate 的实现会**红**
 *      （第二次派发命中旧快照，仍会向已禁用的订阅投递）。
 *   ④ **secret 仍正确**：`deliverOnceAndRecord` 收到的 `sub.secret` 非空，且
 *      写进 `X-Hub-Signature-256` 的 HMAC 与按同一 secret 独立重算的值逐字节相等。
 *
 * ## 为什么这四条必须是「行为」而不是「源码文本」
 *
 * 缓存/并发/失效三件事都**不改变对外语义**（发出去的请求长什么样没变），
 * 所以只有断言**可观测副作用**（DB 查询次数、在飞峰值、目标数、签名值）
 * 才能守住它们。`event-subscription.credential-column.spec.ts` 已用源码文本
 * 钉住「三处订阅查询都带 addSelect」这条静态不变式；本文件不重复，只从运行时
 * 证明 secret 真的走到了签名里。
 *
 * ## clock 注入
 *
 * TTL 是 30s；本文件**不睡觉**：`OUTBOUND_DISPATCHER_CLOCK` 提供手推假时钟，
 * 需要「TTL 到期」时把 `now` 往前拨即可。生产装配不提供该 provider
 * （缺省 `Date.now`）。
 */
import { Test } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import { getRepositoryToken } from "@nestjs/typeorm";
import { createHmac } from "node:crypto";
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import { DOMAIN_EVENTS } from "../../../common/events/domain-events";
import { UserRole } from "../../users/entities/user.entity";
import { EventSubscription } from "../entities/event-subscription.entity";
import { EventSubscriptionDeadLetter } from "../entities/event-subscription-dead-letter.entity";
import { EventSubscriptionService } from "../event-subscription.service";
import {
  isDeterministicDeliveryFailure,
  OUTBOUND_DISPATCHER_CLOCK,
  OUTBOUND_DELIVERY_CONCURRENCY,
  OutboundEventDispatcher,
  SUBSCRIPTION_SNAPSHOT_TTL_MS,
  type DispatcherClock,
} from "../outbound-event-dispatcher.service";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";

jest.mock("axios", () => ({
  __esModule: true,
  default: { post: jest.fn().mockResolvedValue({ status: 200 }) },
}));
jest.mock("../../../common/utils/safe-http.util", () => ({
  ...jest.requireActual("../../../common/utils/safe-http.util"),
  assertSafeHttpUrl: jest
    .fn()
    .mockResolvedValue(new URL("https://x.example.com")),
  assertAndPinHttpUrl: jest.fn().mockResolvedValue({
    url: new URL("https://ci.example.com/hooks"),
    pinnedIp: "93.184.216.34",
    pinned: false,
  }),
  pinnedAxiosConfig: jest.requireActual("../../../common/utils/safe-http.util")
    .pinnedAxiosConfig,
}));

import axios from "axios";
const axiosPost = axios.post as unknown as jest.Mock;

const adminUser: AuthUser = {
  id: 1,
  username: "admin",
  email: "a@x",
  role: UserRole.ADMIN,
  isActive: true,
};

/** 明文密钥（固定值 ⇒ HMAC 可在用例里独立重算比对）。 */
const SECRET = "s3cret-s3cret-s3cret-1234";

let subIdSeed = 0;
function makeSub(
  overrides: Partial<EventSubscription> = {},
): EventSubscription {
  subIdSeed += 1;
  return {
    id: `11111111-1111-4111-8111-${String(subIdSeed).padStart(12, "0")}`,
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

/**
 * 订阅仓储替身。
 *
 * 两处刻意「比真 TypeORM 更严」：
 *   · `getMany()` **真的按 enabled 过滤**（真实 SQL 里是 `where sub.enabled = true`）。
 *     不这么做，「禁用后目标数 0」就会由 mock 的懒惰而不是实现来保证。
 *   · `getMany()` 返回**每行一个新对象**（TypeORM 每次查询都产出新实体）。
 *     若返回同一批引用，service 写路径改 `enabled` 会顺手改掉缓存里的那份，
 *     于是「invalidate 生效」与「缓存根本没失效」在测试里长得一样。
 */
function makeSubRepo() {
  const state = {
    rows: [] as EventSubscription[],
    /** `createQueryBuilder("sub")` 的调用次数 = 订阅表被读的次数（缓存证据）。 */
    qbCalls: 0,
    /** 每次查询的 where 子句（钉住 enabled 谓词没被缓存顺手抹掉）。 */
    whereArgs: [] as string[],
  };
  const repo = {
    state,
    find: jest.fn(async () => state.rows.map((r) => ({ ...r }))),
    findOne: jest.fn(async ({ where }: { where?: { id?: string } } = {}) => {
      const row = state.rows.find((r) => r.id === where?.id) ?? null;
      return row ? { ...row } : null;
    }),
    count: jest.fn(async () => state.rows.length),
    // save 必须**真的落表**：create 用例要证明「新建订阅后下一个事件立即
    // 投给它」，替身不插行就只是在测替身。
    save: jest.fn(async (row: EventSubscription) => {
      const next = { ...row };
      if (!next.id) next.id = makeSub().id;
      next.enabled = next.enabled ?? true;
      next.consecutiveFailures = next.consecutiveFailures ?? 0;
      const existing = state.rows.findIndex((r) => r.id === next.id);
      if (existing >= 0) state.rows[existing] = next;
      else state.rows.push(next);
      return { ...next };
    }),
    create: jest.fn((row: Partial<EventSubscription>) => row),
    // TypeORM 的 `delete()` 两种调用形态都接受：`delete(id)` 与 `delete({id})`。
    delete: jest.fn(async (criteria: { id?: string } | string) => {
      const target = typeof criteria === "string" ? criteria : criteria?.id;
      state.rows = state.rows.filter((r) => r.id !== target);
      return { affected: 1 };
    }),
    update: jest.fn(
      async (where: { id?: string }, patch: Record<string, unknown>) => {
        const row = state.rows.find((r) => r.id === where?.id);
        if (!row) return { affected: 0 };
        Object.assign(row, patch);
        return { affected: 1 };
      },
    ),
    // 派发侧唯一订阅读入口（dispatch / deliverToSubscribers /
    // deadLetterToSubscribers 三处都是 createQueryBuilder("sub").addSelect(...)）。
    createQueryBuilder: jest.fn((_alias?: string) => {
      state.qbCalls += 1;
      const qb = {
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn((clause: string) => {
          state.whereArgs.push(clause);
          return qb;
        }),
        getMany: jest.fn(async () =>
          state.rows.filter((r) => r.enabled === true).map((r) => ({ ...r })),
        ),
        getOne: jest.fn(async () =>
          state.rows[0] ? { ...state.rows[0] } : null,
        ),
      };
      return qb;
    }),
  };
  return repo;
}

/** 死信仓储替身（本文件只走成功路径，故极简）。 */
function makeDlRepo() {
  return {
    save: jest.fn(async (x: unknown) => x),
    create: jest.fn((x: unknown) => x),
    delete: jest.fn(async () => ({ affected: 1 })),
    findAndCount: jest.fn(async () => [[], 0]),
  };
}

interface Harness {
  dispatcher: OutboundEventDispatcher;
  bus: DomainEventBus;
  svc: EventSubscriptionService;
  subRepo: ReturnType<typeof makeSubRepo>;
  dlRepo: ReturnType<typeof makeDlRepo>;
  clock: { now: number };
  destroy(): Promise<void>;
}

/**
 * 装配：**真** EventSubscriptionService + **真** OutboundEventDispatcher，仓储打桩。
 *
 * 用真 service（而不是把 subService 整个 mock 掉）是本文件的关键选择：①
 * 说明里的 invalidate 语义发生在 service 写路径**落库之后**，mock 掉的
 * service 根本证明不了那条接线；② recordDeliverySuccess 的早退分支
 * （consecutiveFailures === 0）是真实的。
 */
async function makeHarness(): Promise<Harness> {
  const subRepo = makeSubRepo();
  const dlRepo = makeDlRepo();
  const clock = { now: 1_000_000 };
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
        useValue: { now: () => clock.now } satisfies DispatcherClock,
      },
    ],
  }).compile();
  const dispatcher = moduleRef.get(OutboundEventDispatcher);
  const svc = moduleRef.get(EventSubscriptionService);
  dispatcher.onModuleInit();
  return {
    dispatcher,
    bus: moduleRef.get(DomainEventBus),
    svc,
    subRepo,
    dlRepo,
    clock,
    async destroy() {
      dispatcher.onModuleDestroy();
      await moduleRef.close();
    },
  };
}

/**
 * 任务书里的 `setEnabled(id, false)`。
 *
 * 本仓没有独立的 `setEnabled` 方法：`enabled` 的唯一写路径是
 * `EventSubscriptionService.update({ enabled })`（controller 的 PATCH 也走它）。
 * 这里就是那条写路径的薄封装——不是替身，真的落库、真的广播失效。
 */
async function setEnabled(
  svc: EventSubscriptionService,
  id: string,
  enabled: boolean,
): Promise<void> {
  await svc.update(id, { enabled } as never, adminUser);
}

/** 直接 await 私有 dispatch：整条链路确定性收敛，不依赖微任务计数的时序假设。 */
function dispatch(
  dispatcher: OutboundEventDispatcher,
  eventName: string,
  payload: unknown,
): Promise<void> {
  return (
    dispatcher as unknown as {
      dispatch: (e: string, p: unknown) => Promise<void>;
    }
  ).dispatch(eventName, payload);
}

/** 让出事件循环，使挂起的 worker / promise 链有机会推进。 */
async function flush(times = 1): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** 等到某个条件成立（或推进上限），失败时由后续断言给出可读差异。 */
async function until(predicate: () => boolean, maxTicks = 200): Promise<void> {
  for (let i = 0; i < maxTicks; i += 1) {
    if (predicate()) return;
    await flush();
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  axiosPost.mockResolvedValue({ status: 200 });
});

describe("C5 ①· 订阅快照缓存：50 个事件只读一次订阅表", () => {
  it("连续 dispatch 50 个事件 ⇒ createQueryBuilder 恰好 1 次（旧实现 50 次 ⇒ 红）", async () => {
    const h = await makeHarness();
    try {
      h.subRepo.state.rows = [makeSub()];

      for (let i = 0; i < 50; i += 1) {
        await dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {
          executionId: `e-${i}`,
        });
      }

      // 核心判据：整表读只发生一次（不是 50 次）。
      expect(h.subRepo.state.qbCalls).toBe(1);
      // 50 个事件仍然个个投递（缓存没有吞掉事件），且每一发都真的签上了名
      // （缓存把 `secret` 丢掉时这里会炸在 "sha256=..." 的形状断言上，而不是
      // 静静发出一个空签名）。
      expect(axiosPost).toHaveBeenCalledTimes(50);
      for (const [, , config] of axiosPost.mock.calls) {
        expect(String(config.headers["X-Hub-Signature-256"])).toMatch(
          /^sha256=[0-9a-f]{64}$/,
        );
      }
      // 缓存不得顺手抹掉 enabled 谓词（否则「禁用即生效」就没人保证了）。
      expect(h.subRepo.state.whereArgs).toEqual(["sub.enabled = true"]);
    } finally {
      await h.destroy();
    }
  });

  it("TTL 到期后重新读表（30s 上界仍然存在，不是无限期缓存）", async () => {
    const h = await makeHarness();
    try {
      h.subRepo.state.rows = [makeSub()];
      await dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {});
      expect(h.subRepo.state.qbCalls).toBe(1);

      // 差 1ms 到期：仍走缓存
      h.clock.now += SUBSCRIPTION_SNAPSHOT_TTL_MS - 1;
      await dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {});
      expect(h.subRepo.state.qbCalls).toBe(1);

      // 已过期：重读
      h.clock.now += 1;
      await dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {});
      expect(h.subRepo.state.qbCalls).toBe(2);
    } finally {
      await h.destroy();
    }
  });

  it("DB 读失败：fail-open 不外抛、**不写空缓存**（下一次事件立刻重读并正常投递）", async () => {
    const h = await makeHarness();
    try {
      h.subRepo.state.rows = [makeSub()];
      const realQb = h.subRepo.createQueryBuilder;
      h.subRepo.createQueryBuilder = jest.fn(() => ({
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getMany: jest.fn(async () => {
          throw new Error("db down");
        }),
        getOne: jest.fn(async () => null),
      })) as never;

      // 读失败：不抛（fail-open），也不投递
      await expect(
        dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {}),
      ).resolves.toBeUndefined();
      expect(axiosPost).not.toHaveBeenCalled();

      // 恢复：下一次事件必须**重读**（若失败被缓存成空快照，这里会 0 次投递）
      h.subRepo.createQueryBuilder = realQb;
      await dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {});
      expect(axiosPost).toHaveBeenCalledTimes(1);
    } finally {
      await h.destroy();
    }
  });
});

describe("C5 ②· 有界并发：同时在飞 ≤ 8", () => {
  it("20 个订阅、投递全挂起 ⇒ 峰值 ≤ 8，全部完成后总调用 == 20", async () => {
    const h = await makeHarness();
    try {
      h.subRepo.state.rows = Array.from({ length: 20 }, (_, i) =>
        makeSub({
          eventTypes: ["execution.failed"],
          url: `https://ci.example.com/hooks/${i}`,
        }),
      );

      let inFlight = 0;
      let peak = 0;
      const release: Array<() => void> = [];
      axiosPost.mockImplementation(() => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        return new Promise((resolve) => {
          release.push(() => {
            inFlight -= 1;
            resolve({ status: 200 });
          });
        });
      });

      const done = dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {});

      // 第一批 worker 起满后必须停下来（不再把剩下 12 个也发出去）
      await until(
        () => axiosPost.mock.calls.length >= OUTBOUND_DELIVERY_CONCURRENCY,
      );
      await flush(5);
      expect(axiosPost).toHaveBeenCalledTimes(OUTBOUND_DELIVERY_CONCURRENCY);
      expect(peak).toBe(OUTBOUND_DELIVERY_CONCURRENCY);

      // 逐个放行：每放行一个，才允许下一个出发 ⇒ 峰值恒定 ≤ 8
      while (release.length > 0) {
        const next = release.shift();
        next?.();
        await flush(2);
      }
      await done;

      expect(peak).toBeLessThanOrEqual(OUTBOUND_DELIVERY_CONCURRENCY);
      expect(axiosPost).toHaveBeenCalledTimes(20);
      expect(inFlight).toBe(0);
    } finally {
      await h.destroy();
    }
  });

  it("总预算耗尽 ⇒ 未完成的订阅按失败计入（交 outbox 扫描，不进程内补偿）", async () => {
    // 预算 = 15s，本用例不能让真 15s 跑完 ⇒ 只假造预算计时器（setImmediate 保持
    // 真实，否则 flush() 与 promise 链一起被冻住）。
    jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
    const h = await makeHarness();
    const release: Array<() => void> = [];
    try {
      h.subRepo.state.rows = Array.from({ length: 20 }, () => makeSub());
      axiosPost.mockImplementation(
        () =>
          new Promise((resolve) =>
            release.push(() => resolve({ status: 200 })),
          ),
      );

      const pending = h.dispatcher.deliverToSubscribers("execution.failed", {
        event: "execution.failed",
        occurredAt: "t",
        data: {},
      } as never);
      await flush(3);
      // 第一批已发出但全部挂住（进度卡在并发上限）
      expect(axiosPost).toHaveBeenCalledTimes(OUTBOUND_DELIVERY_CONCURRENCY);

      jest.advanceTimersByTime(15_000);
      await flush(1);

      // 预算到点即收敛：未投完的目标计为失败（delivered 0 ≠ target 20）⇒
      // 调用方（outbox 扫描）看到 aggregate 未结清 ⇒ 该行保持可重试。
      await expect(pending).resolves.toEqual({
        targetCount: 20,
        deliveredCount: 0,
        deadLetteredCount: 0,
      });
    } finally {
      // 放行在飞请求（否则悬挂 promise 泄漏到后续用例）
      for (const r of release) r();
      await flush(2);
      jest.useRealTimers();
      await h.destroy();
    }
  });
});

describe("C5 ③· invalidate：禁用订阅后下一次派发立即不命中", () => {
  it("dispatch → setEnabled(false) → dispatch ⇒ 目标 0、查询次数 +1（缓存未失效 ⇒ 红）", async () => {
    const h = await makeHarness();
    try {
      const sub = makeSub();
      h.subRepo.state.rows = [sub];

      await dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {});
      expect(axiosPost).toHaveBeenCalledTimes(1);
      expect(h.subRepo.state.qbCalls).toBe(1);
      // 快照已经在缓存里（下一个事件本会直接用它）
      expect(
        (h.dispatcher as unknown as { snapshot: EventSubscription[] | null })
          .snapshot,
      ).toHaveLength(1);

      // 管理台停用（service 写路径 → 落库 → 广播失效）
      await setEnabled(h.svc, sub.id, false);

      // ① 失效是**立即**的：缓存当场被清空（不是等 TTL 被替换）
      expect(
        (h.dispatcher as unknown as { snapshot: EventSubscription[] | null })
          .snapshot,
      ).toBeNull();

      await dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {});

      // ② 不再投递：禁用立即生效（30s 内本用例根本不会到 TTL）
      expect(axiosPost).toHaveBeenCalledTimes(1);
      // ③ 且确实重新读了表（证明命中路径被打断，不是「恰好过期」）
      expect(h.subRepo.state.qbCalls).toBe(2);
    } finally {
      await h.destroy();
    }
  });

  it("TTL 未到也能失效：把时钟往回拨到「刚刚缓存」，禁用仍然立即生效", async () => {
    // 反向钉子：若实现把 invalidate 写成「只是把 snapshotAt 归零」
    // （依赖 TTL 判定来间接生效），这条在时钟被拨回后就会漏投。
    const h = await makeHarness();
    try {
      const sub = makeSub();
      h.subRepo.state.rows = [sub];
      h.clock.now += 10_000; // 缓存写入时刻
      await dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {});
      expect(axiosPost).toHaveBeenCalledTimes(1);

      await setEnabled(h.svc, sub.id, false);
      h.clock.now -= 10_000; // 回到缓存写入那一刻：TTL 完全没到

      await dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {});
      expect(axiosPost).toHaveBeenCalledTimes(1);
      expect(h.subRepo.state.qbCalls).toBe(2);
    } finally {
      await h.destroy();
    }
  });

  it("create 也失效快照：新建订阅后下一个事件立即投给它（不等 TTL）", async () => {
    const h = await makeHarness();
    try {
      h.subRepo.state.rows = [];
      await dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {});
      expect(axiosPost).not.toHaveBeenCalled();
      expect(h.subRepo.state.qbCalls).toBe(1);

      // 建一条订阅：真 service 走 assertSafeHttpUrl（已打桩）+ save
      await h.svc.create(
        {
          url: "https://ci.example.com/hooks",
          eventTypes: ["execution.failed"],
        },
        adminUser,
      );

      await dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {});
      expect(axiosPost).toHaveBeenCalledTimes(1);
      expect(h.subRepo.state.qbCalls).toBe(2);
    } finally {
      await h.destroy();
    }
  });
});

describe("C5 ④· secret 仍然正确地带到签名里", () => {
  it("deliverOnceAndRecord 收到的 sub.secret 非空，且 HMAC 与独立重算逐字节相等", async () => {
    const h = await makeHarness();
    try {
      h.subRepo.state.rows = [makeSub({ secret: SECRET })];
      // recordDeliverySuccess 拿到的是派发器实际使用的那个 sub 对象
      // （safeRecordSuccess 把同一个 sub 传进来）⇒ 用它的 secret 做断言。
      const recordSpy = jest.spyOn(h.svc, "recordDeliverySuccess");

      // 两拍：第 1 个事件走「未命中 → 读表」，第 2 个走「命中 → 缓存」。
      // 两条路径的 secret 都要在——缓存若把 `select: false` 的列弄丢，
      // 第二拍的 HMAC 会直接抛 ERR_INVALID_ARG_TYPE（不是静默错签）。
      await dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {
        executionId: "e-secret-1",
      });
      await dispatch(h.dispatcher, DOMAIN_EVENTS.EXECUTION_FAILED, {
        executionId: "e-secret-2",
      });
      expect(h.subRepo.state.qbCalls).toBe(1);
      expect(axiosPost).toHaveBeenCalledTimes(2);

      // (a) 两次派发手里的 sub.secret 都非空（缓存没让 secret 掉队）
      expect(recordSpy.mock.calls).toHaveLength(2);
      for (const call of recordSpy.mock.calls) {
        const deliveredSub = call[0] as EventSubscription;
        expect(deliveredSub.secret).toBe(SECRET);
        expect(deliveredSub.secret.length).toBeGreaterThan(0);
      }

      // (b) 两次发出去的签名都 = sha256= + hex(HMAC-SHA256(secret, `${ts}.${rawBody}`))
      for (const [url, body, config] of axiosPost.mock.calls) {
        const ts = config.headers["X-AutoCodeFlow-Timestamp"];
        const expected =
          "sha256=" +
          createHmac("sha256", SECRET)
            .update(
              Buffer.concat([
                Buffer.from(`${ts}.`),
                Buffer.from(String(body), "utf8"),
              ]),
            )
            .digest("hex");
        expect(url).toBe("https://ci.example.com/hooks");
        expect(config.headers["X-AutoCodeFlow-Event"]).toBe("execution.failed");
        expect(config.headers["X-Hub-Signature-256"]).toBe(expected);
      }
    } finally {
      await h.destroy();
    }
  });

  describe("反证：已发布事件必须有出站消费方（execution.killed / executor.online）", () => {
    it("execution.killed 经总线 emit 后投递给订阅方（旧实现未订阅 ⇒ 本用例红）", async () => {
      const h = await makeHarness();
      try {
        h.subRepo.state.rows = [makeSub({ eventTypes: ["execution.killed"] })];

        h.bus.emit(DOMAIN_EVENTS.EXECUTION_KILLED, {
          executionId: "exec-kill-contract-1",
          taskId: "task-contract-1",
          taskName: "kill-contract",
          status: "killed",
          failureReason: "KILLED",
          finishedAt: "2026-12-06T00:00:00.000Z",
        });
        await until(() => axiosPost.mock.calls.length === 1);

        expect(axiosPost).toHaveBeenCalledTimes(1);
        const [url, body, config] = axiosPost.mock.calls[0];
        expect(url).toBe("https://ci.example.com/hooks");
        expect(config.headers["X-AutoCodeFlow-Event"]).toBe("execution.killed");
        expect(JSON.parse(String(body)).data.executionId).toBe(
          "exec-kill-contract-1",
        );
      } finally {
        await h.destroy();
      }
    });

    it("executor.online 经总线 emit 后投递给订阅方（旧实现死事件 ⇒ 本用例红）", async () => {
      const h = await makeHarness();
      try {
        h.subRepo.state.rows = [makeSub({ eventTypes: ["executor.online"] })];

        h.bus.emit(DOMAIN_EVENTS.EXECUTOR_ONLINE, {
          executorId: "executor-contract-1",
          appName: "app-contract",
          address: "http://10.0.0.5:8080",
          occurredAt: "2026-12-06T00:00:00.000Z",
        });
        await until(() => axiosPost.mock.calls.length === 1);

        expect(axiosPost).toHaveBeenCalledTimes(1);
        const [, body, config] = axiosPost.mock.calls[0];
        expect(config.headers["X-AutoCodeFlow-Event"]).toBe("executor.online");
        expect(JSON.parse(String(body)).data.executorId).toBe(
          "executor-contract-1",
        );
      } finally {
        await h.destroy();
      }
    });
  });
});

describe("P1 反证：确定性失败分类与聚合标志", () => {
  it("isDeterministicDeliveryFailure：SSRF AppError/4xx 为真；408/429/5xx/网络错误为 false", () => {
    // SSRF 码对外 status=500：必须靠 errorCode 自有属性判别（instanceof AppError
    // 恒 false——构造时原型被改成了 InternalServerErrorException.prototype）。
    const ssrf = new AppError(ErrorCode.EVENT_OUTBOUND_SSRF_BLOCKED);
    expect(ssrf instanceof AppError).toBe(false);
    expect(ssrf.getStatus()).toBe(500);
    expect(isDeterministicDeliveryFailure(ssrf)).toBe(true);
    for (const status of [400, 401, 403, 404, 409, 410, 422]) {
      expect(isDeterministicDeliveryFailure({ response: { status } })).toBe(
        true,
      );
    }
    for (const status of [408, 429, 500, 502, 503, 504]) {
      expect(isDeterministicDeliveryFailure({ response: { status } })).toBe(
        false,
      );
    }
    expect(isDeterministicDeliveryFailure({ code: "ECONNREFUSED" })).toBe(
      false,
    );
    expect(isDeterministicDeliveryFailure(new Error("down"))).toBe(false);
  });

  it("deliverToSubscribers：SSRF 失败带 deterministicFailureCount=1；transient 失败不带该字段", async () => {
    const h = await makeHarness();
    try {
      h.subRepo.state.rows = [makeSub()];
      axiosPost.mockRejectedValueOnce(
        new AppError(ErrorCode.EVENT_OUTBOUND_SSRF_BLOCKED),
      );
      await expect(
        h.dispatcher.deliverToSubscribers("execution.failed", {
          event: "execution.failed",
          occurredAt: "t",
          data: {},
        } as never),
      ).resolves.toEqual({
        targetCount: 1,
        deliveredCount: 0,
        deadLetteredCount: 0,
        deterministicFailureCount: 1,
      });

      // 反证：网络错误是 transient，不得被标成确定性（否则会被立即死信）。
      axiosPost.mockRejectedValueOnce({ code: "ECONNREFUSED" });
      await expect(
        h.dispatcher.deliverToSubscribers("execution.failed", {
          event: "execution.failed",
          occurredAt: "t",
          data: {},
        } as never),
      ).resolves.toEqual({
        targetCount: 1,
        deliveredCount: 0,
        deadLetteredCount: 0,
      });
    } finally {
      await h.destroy();
    }
  });
});
