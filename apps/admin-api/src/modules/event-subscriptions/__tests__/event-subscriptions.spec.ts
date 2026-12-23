/**
 * FEAT-07: 出站事件订阅——util 纯函数 + 派发器行为 + CRUD 服务。
 *
 * 覆盖：
 * - 签名格式与 applications 发版 webhook 先例逐字节一致
 *   （sha256= + hex(HMAC-SHA256(secret, `${timestamp}.${rawBody}`))）。
 * - 过滤只发订阅的事件类型；enabled=false 不发。
 * - 单次首投（ARCH-31 #8：重试/退避/死信归 outbox 扫描器统一持有）。
 * - replay 成功删行 / 失败保行。
 * - CRUD：url SSRF 拒内网、secret 脱敏、属主校验。
 */
import { Test } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import { getRepositoryToken } from "@nestjs/typeorm";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { createHmac } from "node:crypto";
import { UserRole } from "../../../modules/users/entities/user.entity";
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import { DOMAIN_EVENTS } from "../../../common/events/domain-events";
import { EventSubscription } from "../entities/event-subscription.entity";
import { EventSubscriptionDeadLetter } from "../entities/event-subscription-dead-letter.entity";
import { EventSubscriptionService } from "../event-subscription.service";
import { AuditService } from "../../audit/audit.service";
import {
  OutboundEventDispatcher,
  OutboundEventDispatcher as Dispatcher,
  OUTBOX_DISPATCHER_TOKEN,
} from "../outbound-event-dispatcher.service";
import {
  isSubscribableEvent,
  subscriptionMatches,
  SUBSCRIBABLE_EVENTS,
} from "../event-subscription.util";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";

jest.mock("axios", () => ({
  __esModule: true,
  default: { post: jest.fn().mockResolvedValue({ status: 200 }) },
}));
jest.mock("../../../common/utils/safe-http.util", () => ({
  ...jest.requireActual("../../../common/utils/safe-http.util"),
  assertSafeHttpUrl: jest
    .fn()
    .mockResolvedValue(new URL("https://x.example.com")),
  // F-3（SEC-NEW）：出站派发现走 assertAndPinHttpUrl——mock 一个
  // pinned:false 的直连目标（原 hostname 不变、无自定义 agent），
  // 使 URL 断言与签名断言与既有行为逐字节一致。
  assertAndPinHttpUrl: jest.fn().mockResolvedValue({
    url: new URL("https://ci.example.com/hooks"),
    pinnedIp: "93.184.216.34",
    pinned: false,
  }),
  pinnedAxiosConfig: jest.requireActual("../../../common/utils/safe-http.util")
    .pinnedAxiosConfig,
}));

// 工厂 mock 带 __esModule+default（ts-jest 无 esModuleInterop 的既有先例，
// app-deployment.service.spec.ts 同款）；requireMock 拿同一实例。
import axios from "axios";
const axiosPost = axios.post as unknown as jest.Mock;
const assertSafe = jest.requireMock("../../../common/utils/safe-http.util")
  .assertSafeHttpUrl as unknown as jest.Mock;
const assertAndPin = jest.requireMock("../../../common/utils/safe-http.util")
  .assertAndPinHttpUrl as unknown as jest.Mock;
/** F-3: 每次测试新对象，防跨用例引用被改写。 */
function pinTarget(): { url: URL; pinnedIp: string; pinned: false } {
  return {
    url: new URL("https://ci.example.com/hooks"),
    pinnedIp: "93.184.216.34",
    pinned: false,
  };
}

const adminUser: AuthUser = {
  id: 1,
  username: "admin",
  email: "a@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const plainUser: AuthUser = {
  id: 7,
  username: "u7",
  email: "u7@x",
  role: UserRole.USER,
  isActive: true,
};

function makeSub(
  overrides: Partial<EventSubscription> = {},
): EventSubscription {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    userId: 7,
    eventTypes: ["execution.failed"],
    url: "https://ci.example.com/hooks",
    secret: "s3cret-s3cret-s3cret-1234",
    enabled: true,
    consecutiveFailures: 0,
    lastFailureAt: null,
    lastFailureError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as EventSubscription;
}

function makeDl(
  overrides: Partial<EventSubscriptionDeadLetter> = {},
): EventSubscriptionDeadLetter {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    subscriptionId: "11111111-1111-4111-8111-111111111111",
    eventType: "execution.failed",
    payload: { event: "execution.failed", occurredAt: "t", data: {} },
    error: "boom",
    attempts: 3,
    createdAt: new Date(),
    ...overrides,
  } as EventSubscriptionDeadLetter;
}

describe("FEAT-07 event-subscription.util", () => {
  it("subscriptionMatches 只命中订阅的事件名；空集不命中", () => {
    expect(subscriptionMatches(["execution.failed"], "execution.failed")).toBe(
      true,
    );
    expect(
      subscriptionMatches(["execution.failed"], "execution.completed"),
    ).toBe(false);
    expect(subscriptionMatches([], "execution.failed")).toBe(false);
    expect(subscriptionMatches(null, "execution.failed")).toBe(false);
  });

  it("可订阅事件目录含六类事件（含已发布但此前无消费方的 killed/online）", () => {
    expect(SUBSCRIBABLE_EVENTS).toContain("execution.failed");
    expect(SUBSCRIBABLE_EVENTS).toContain("executor.offline");
    expect(SUBSCRIBABLE_EVENTS).toContain("deployment.completed");
    expect(SUBSCRIBABLE_EVENTS).toContain("execution.completed");
    // 反证：两者早有 emit 点和完整 payload，旧目录缺项 ⇒ 出站侧死事件。
    expect(SUBSCRIBABLE_EVENTS).toContain("execution.killed");
    expect(SUBSCRIBABLE_EVENTS).toContain("executor.online");
  });

  it("isSubscribableEvent 接受 killed/online（订阅 CRUD 与派发过滤同一口径）", () => {
    expect(isSubscribableEvent("execution.killed")).toBe(true);
    expect(isSubscribableEvent("executor.online")).toBe(true);
  });
});

describe("FEAT-07 OutboundEventDispatcher", () => {
  const subRepoMock = {
    find: jest.fn().mockResolvedValue([]),
    save: jest.fn(),
    create: jest.fn((x) => x),
    delete: jest.fn(),
    // 订阅快照走 QueryBuilder 显式 addSelect("sub.secret")——secret 是
    // `select: false` 列（entity），默认读面不带出明文，需要明文的路径必须
    // 显式要（见 outbound-event-dispatcher.service.ts 的三处订阅查询）。
    // getMany 回落到 find 的 fixture ⇒ 既有用例按 find 打桩的写法不变。
    createQueryBuilder: jest.fn(() => ({
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getMany: jest.fn(() => subRepoMock.find()),
      getOne: jest.fn(() => Promise.resolve(subRepoMock.find()[0] ?? null)),
    })),
  };
  const dlRepoMock = {
    save: jest.fn().mockImplementation((x) => Promise.resolve(x)),
    create: jest.fn((x) => x),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
    findAndCount: jest.fn().mockResolvedValue([[], 0]),
  };
  const subServiceMock = {
    recordDeliveryFailure: jest.fn().mockResolvedValue(undefined),
    recordDeliverySuccess: jest.fn().mockResolvedValue(undefined),
    deleteDeadLetter: jest.fn().mockResolvedValue(undefined),
  };

  let dispatcher: Dispatcher;
  let bus: DomainEventBus;

  beforeEach(async () => {
    jest.clearAllMocks();
    axiosPost.mockResolvedValue({ status: 200 });
    assertSafe.mockResolvedValue(new URL("https://ci.example.com/hooks"));
    assertAndPin.mockResolvedValue(pinTarget());
    const moduleRef = await Test.createTestingModule({
      providers: [
        OutboundEventDispatcher,
        DomainEventBus,
        { provide: EventSubscriptionService, useValue: subServiceMock },
        {
          provide: getRepositoryToken(EventSubscription),
          useValue: subRepoMock,
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue(false) },
        },
        {
          provide: getRepositoryToken(EventSubscriptionDeadLetter),
          useValue: dlRepoMock,
        },
      ],
    }).compile();
    dispatcher = moduleRef.get(OutboundEventDispatcher);
    bus = moduleRef.get(DomainEventBus);
    dispatcher.onModuleInit();
  });

  afterEach(() => {
    dispatcher.onModuleDestroy();
  });

  it("签名格式与 applications webhook 先例逐字节一致（header 名 + sha256= 前缀 + timestamp.rawBody）", async () => {
    subRepoMock.find.mockResolvedValue([makeSub()]);
    const payload = {
      executionId: "e1",
      status: "failed",
      failureReason: "script_error",
    };
    bus.emit(DOMAIN_EVENTS.EXECUTION_FAILED, payload);
    await Promise.resolve();
    await Promise.resolve();
    expect(axiosPost).toHaveBeenCalledTimes(1);
    const [url, body, config] = axiosPost.mock.calls[0];
    expect(url).toBe("https://ci.example.com/hooks");
    expect(config.headers["X-AutoCodeFlow-Event"]).toBe("execution.failed");
    // PK-14: 信封体与 HTTP 头均携带 schemaVersion（= EVENT_SCHEMA_VERSION）。
    expect(JSON.parse(body).schemaVersion).toBe(1);
    expect(config.headers["X-AutoCodeFlow-Event-Version"]).toBe("1");
    const ts = config.headers["X-AutoCodeFlow-Timestamp"];
    expect(String(Number(ts))).toBe(ts);
    const expected =
      "sha256=" +
      createHmac("sha256", "s3cret-s3cret-s3cret-1234")
        .update(
          Buffer.concat([Buffer.from(`${ts}.`), Buffer.from(body, "utf8")]),
        )
        .digest("hex");
    expect(config.headers["X-Hub-Signature-256"]).toBe(expected);
    // 先例同款输入：`${timestamp}.${rawBody}` 拼接（application.controller.ts L291-295）。
    expect(JSON.parse(body).data).toEqual(payload);
  });

  it("过滤：只发订阅的类型；未订阅事件不出站", async () => {
    subRepoMock.find.mockResolvedValue([makeSub()]);
    bus.emit(DOMAIN_EVENTS.EXECUTION_COMPLETED, { executionId: "e2" });
    await Promise.resolve();
    await Promise.resolve();
    expect(axiosPost).not.toHaveBeenCalled();
    bus.emit(DOMAIN_EVENTS.EXECUTION_FAILED, { executionId: "e3" });
    await Promise.resolve();
    await Promise.resolve();
    expect(axiosPost).toHaveBeenCalledTimes(1);
  });

  it("enabled=false 的订阅不出站（查询侧 where enabled=true 契约）", async () => {
    // 派发器把 enabled 过滤下推到仓库查询（now 走 QueryBuilder：
    // .where("sub.enabled = true")），mock 仓库不执行 where——这里断言查询契约
    // 本身 + 空结果不出站。
    subRepoMock.find.mockResolvedValue([]);
    bus.emit(DOMAIN_EVENTS.EXECUTION_FAILED, {});
    await Promise.resolve();
    await Promise.resolve();
    expect(subRepoMock.createQueryBuilder).toHaveBeenCalledWith("sub");
    const qb = subRepoMock.createQueryBuilder.mock.results[0]?.value as {
      where: jest.Mock;
    };
    expect(qb.where).toHaveBeenCalledWith("sub.enabled = true");
    expect(axiosPost).not.toHaveBeenCalled();
  });

  // FEAT-19 补强：快速路径与 outbox 兜底行的收口语义。
  // 背景：事件到达既走内存快速路径、又落 outbox 兜底行；兜底行只有被收口或由
  // 补投扫描投递后才结清——不收口就是**每次成功事件都必然被再投一遍**。
  describe("快速路径收口 outbox 行", () => {
    const outboxMock = {
      enqueue: jest.fn().mockResolvedValue("row-1"),
      markFastPathDelivered: jest.fn().mockResolvedValue(true),
    };

    /** 用带 outbox 令牌的独立 testing module（默认模块刻意不提供该令牌）。 */
    async function makeWithOutbox(): Promise<Dispatcher> {
      const mod = await Test.createTestingModule({
        providers: [
          OutboundEventDispatcher,
          DomainEventBus,
          { provide: EventSubscriptionService, useValue: subServiceMock },
          {
            provide: getRepositoryToken(EventSubscription),
            useValue: subRepoMock,
          },
          {
            provide: ConfigService,
            useValue: { get: jest.fn().mockReturnValue(false) },
          },
          {
            provide: getRepositoryToken(EventSubscriptionDeadLetter),
            useValue: dlRepoMock,
          },
          { provide: OUTBOX_DISPATCHER_TOKEN, useValue: outboxMock },
        ],
      }).compile();
      const d = mod.get(OutboundEventDispatcher);
      d.onModuleInit();
      return d;
    }

    beforeEach(() => {
      outboxMock.enqueue.mockReset().mockResolvedValue("row-1");
      outboxMock.markFastPathDelivered.mockReset().mockResolvedValue(true);
    });

    it("全部订阅投递成功 → 收口该 outbox 行（不再等补投扫描，重复投递收敛）", async () => {
      subRepoMock.find.mockResolvedValue([makeSub()]);
      axiosPost.mockResolvedValue({ status: 200 });
      const d = await makeWithOutbox();
      try {
        // 直接 await 私有 dispatch：整条链路（enqueue → 扇出 → 收口）确定性收敛，
        // 不依赖微任务计数的时序假设。
        await (
          d as unknown as { dispatch: (e: string, p: unknown) => Promise<void> }
        ).dispatch(DOMAIN_EVENTS.EXECUTION_FAILED, { executionId: "e9" });
        expect(outboxMock.enqueue).toHaveBeenCalled();
        expect(outboxMock.markFastPathDelivered).toHaveBeenCalledWith("row-1");
      } finally {
        d.onModuleDestroy();
      }
    });

    it("有订阅终败（死信）→ **不**收口（该行必须留给扫描重试）", async () => {
      subRepoMock.find.mockResolvedValue([makeSub()]);
      axiosPost.mockRejectedValue(new Error("hook 500"));
      const d = await makeWithOutbox();
      try {
        // 直接 await 私有 dispatch：整条链路（enqueue → 扇出 → 收口）确定性收敛，
        // 不依赖微任务计数的时序假设。
        await (
          d as unknown as { dispatch: (e: string, p: unknown) => Promise<void> }
        ).dispatch(DOMAIN_EVENTS.EXECUTION_FAILED, { executionId: "e9" });
        expect(outboxMock.markFastPathDelivered).not.toHaveBeenCalled();
      } finally {
        d.onModuleDestroy();
      }
    });

    it("enqueue 落库失败（返回 null）→ 不触发收口且不外抛", async () => {
      subRepoMock.find.mockResolvedValue([makeSub()]);
      axiosPost.mockResolvedValue({ status: 200 });
      outboxMock.enqueue.mockResolvedValue(null);
      const d = await makeWithOutbox();
      try {
        // 直接 await 私有 dispatch：整条链路（enqueue → 扇出 → 收口）确定性收敛，
        // 不依赖微任务计数的时序假设。
        await (
          d as unknown as { dispatch: (e: string, p: unknown) => Promise<void> }
        ).dispatch(DOMAIN_EVENTS.EXECUTION_FAILED, { executionId: "e9" });
        expect(outboxMock.markFastPathDelivered).not.toHaveBeenCalled();
      } finally {
        d.onModuleDestroy();
      }
    });
  });

  it("deliverToSubscribers：全成功返回目标/成功聚合", async () => {
    subRepoMock.find.mockResolvedValue([
      makeSub(),
      makeSub({ id: "33333333-3333-4333-8333-333333333333" }),
    ]);
    const result = await dispatcher.deliverToSubscribers("execution.failed", {
      event: "execution.failed",
      occurredAt: "t",
      data: {},
    });
    expect(result).toEqual({
      targetCount: 2,
      deliveredCount: 2,
      deadLetteredCount: 0,
    });
  });

  it("deliverToSubscribers：无目标返回零聚合", async () => {
    subRepoMock.find.mockResolvedValue([
      makeSub({ eventTypes: ["executor.offline"] }),
    ]);
    await expect(
      dispatcher.deliverToSubscribers("execution.failed", {
        event: "execution.failed",
        occurredAt: "t",
        data: {},
      }),
    ).resolves.toEqual({
      targetCount: 0,
      deliveredCount: 0,
      deadLetteredCount: 0,
    });
  });

  it("首投失败：单次尝试即交棒（无进程内重试、无进程内死信）", async () => {
    // ARCH-31 #8：快速路径只投一次——重试/退避/死信全部归 outbox 扫描器
    // （租约 + attempts 机制，跨进程崩溃安全）。行保持 open 由扫描器接管。
    subRepoMock.find.mockResolvedValue([makeSub()]);
    axiosPost.mockRejectedValue(new Error("connect ECONNREFUSED"));
    bus.emit(DOMAIN_EVENTS.EXECUTION_FAILED, { executionId: "e4" });
    for (let i = 0; i < 10 && axiosPost.mock.calls.length < 1; i++) {
      await Promise.resolve();
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(axiosPost).toHaveBeenCalledTimes(1);
    // 无进程内死信：终败死信由扫描器终态时统一落运维面（deadLetterToSubscribers）
    expect(dlRepoMock.save).not.toHaveBeenCalled();
    expect(subServiceMock.recordDeliveryFailure).not.toHaveBeenCalled();
  });

  it("deliverToSubscribers：全可靠死信返回 deadLettered 聚合", async () => {
    jest.useFakeTimers();
    try {
      subRepoMock.find.mockResolvedValue([makeSub()]);
      axiosPost.mockRejectedValue(new Error("down"));
      const resultPromise = dispatcher.deliverToSubscribers(
        "execution.failed",
        {
          event: "execution.failed",
          occurredAt: "t",
          data: {},
        },
      );
      // 单次投递语义（ARCH-31 #8）：失败不进程内死信，交给扫描器重试。
      await expect(resultPromise).resolves.toEqual({
        targetCount: 1,
        deliveredCount: 0,
        deadLetteredCount: 0,
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("成功派发后清零失败统计（仅在有过失败时）", async () => {
    subRepoMock.find.mockResolvedValue([makeSub({ consecutiveFailures: 2 })]);
    bus.emit(DOMAIN_EVENTS.EXECUTION_FAILED, {});
    // dispatch → deliverOnce(axios) → recordDeliverySuccess 链路跨多个微任务拍。
    for (
      let i = 0;
      i < 10 && subServiceMock.recordDeliverySuccess.mock.calls.length < 1;
      i++
    ) {
      await Promise.resolve();
    }
    expect(axiosPost).toHaveBeenCalledTimes(1);
    expect(subServiceMock.recordDeliverySuccess).toHaveBeenCalledWith(
      expect.objectContaining({ consecutiveFailures: 2 }),
    );
  });

  it("出站前 SSRF 复核拒绝（确定性失败→交棒扫描器，无进程内死信）", async () => {
    // F-3: 出站复核现走 assertAndPinHttpUrl（校验 + pin 一体）。
    assertAndPin.mockRejectedValue(
      new BadRequestException("URL host 127.0.0.1 is on the deny list"),
    );
    subRepoMock.find.mockResolvedValue([
      makeSub({ url: "http://127.0.0.1:9999/hook" }),
    ]);
    bus.emit(DOMAIN_EVENTS.EXECUTION_FAILED, {});
    // ARCH-31 #8：确定性失败单次首投即止——axios 绝不发出、快速路径不写死信
    // （终败死信由扫描器终态时统一落运维面）。
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
    }
    expect(axiosPost).not.toHaveBeenCalled();
    expect(dlRepoMock.save).not.toHaveBeenCalled();
  });

  it("replay 成功：以订阅当前 url/secret 重签一次，死信删除", async () => {
    const sub = makeSub();
    const dl = makeDl();
    await dispatcher.replayDeadLetter(sub, dl);
    expect(axiosPost).toHaveBeenCalledTimes(1);
    expect(subServiceMock.deleteDeadLetter).toHaveBeenCalledWith(dl.id);
  });

  it("replay 失败：返回 error 且死信保留", async () => {
    axiosPost.mockRejectedValue(new Error("boom again"));
    const res = await dispatcher.replayDeadLetter(makeSub(), makeDl());
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("boom again");
    expect(subServiceMock.deleteDeadLetter).not.toHaveBeenCalled();
    expect(subServiceMock.recordDeliveryFailure).toHaveBeenCalled();
  });

  it("模块销毁：bus 监听器全部退订", () => {
    expect(bus.listenerCount(DOMAIN_EVENTS.EXECUTION_FAILED)).toBe(1);
    expect(bus.listenerCount(DOMAIN_EVENTS.EXECUTOR_OFFLINE)).toBe(1);
    expect(bus.listenerCount(DOMAIN_EVENTS.DEPLOYMENT_COMPLETED)).toBe(1);
    // A2A P0-2：新四条也必须真的挂上监听——只在目录里加名字、忘了 subscribe，
    // 订阅方能建订阅、CRUD 也通过校验，但一条都不会发（死事件）。
    expect(bus.listenerCount(DOMAIN_EVENTS.AGENT_SESSION_FINISHED)).toBe(1);
    expect(bus.listenerCount(DOMAIN_EVENTS.AGENT_SESSION_ESCALATED)).toBe(1);
    expect(bus.listenerCount(DOMAIN_EVENTS.ORCH_NODE_RUN_COMPLETED)).toBe(1);
    expect(bus.listenerCount(DOMAIN_EVENTS.ORCH_RUN_FINISHED)).toBe(1);
    dispatcher.onModuleDestroy();
    expect(bus.listenerCount(DOMAIN_EVENTS.EXECUTION_FAILED)).toBe(0);
    expect(bus.listenerCount(DOMAIN_EVENTS.EXECUTOR_OFFLINE)).toBe(0);
    expect(bus.listenerCount(DOMAIN_EVENTS.DEPLOYMENT_COMPLETED)).toBe(0);
    expect(bus.listenerCount(DOMAIN_EVENTS.AGENT_SESSION_FINISHED)).toBe(0);
    expect(bus.listenerCount(DOMAIN_EVENTS.AGENT_SESSION_ESCALATED)).toBe(0);
    expect(bus.listenerCount(DOMAIN_EVENTS.ORCH_NODE_RUN_COMPLETED)).toBe(0);
    expect(bus.listenerCount(DOMAIN_EVENTS.ORCH_RUN_FINISHED)).toBe(0);
  });
});

describe("FEAT-07 EventSubscriptionService", () => {
  const subRepoMock = {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn(),
    save: jest.fn().mockImplementation((x) => Promise.resolve(x)),
    create: jest.fn((x) => x),
    count: jest.fn().mockResolvedValue(0),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
    // R64：update() 改列级写 —— 假仓储需要 update，且按真实语义把 patch 落到 findOne 的行上
    // （永远返回 affected=1 的替身会让「不覆盖并发失败计数」这条路径在测试里不存在）。
    update: jest.fn(async (where: any, patch: any) => {
      const row = await (subRepoMock as any).findOne({ where });
      if (!row) return { affected: 0 };
      Object.assign(row, patch);
      return { affected: 1 };
    }),
    // getDeadLetterForReplay 走 QueryBuilder 显式 addSelect("sub.secret")
    // （replay 要用订阅**当前** url/secret 重新签名；secret 是 select:false 列）。
    // getOne 回落到 findOne 的 fixture ⇒ 既有按 findOne 打桩的写法不变。
    createQueryBuilder: jest.fn(() => ({
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getOne: jest.fn(() => Promise.resolve(subRepoMock.findOne())),
    })),
  };
  const dlRepoMock = {
    findAndCount: jest.fn().mockResolvedValue([[], 0]),
    findOne: jest.fn(),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
    save: jest.fn().mockImplementation((x) => Promise.resolve(x)),
    create: jest.fn((x) => x),
  };

  let svc: EventSubscriptionService;
  let warnSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(async () => {
    jest.clearAllMocks();
    assertSafe.mockResolvedValue(new URL("https://ci.example.com/hooks"));
    const moduleRef = await Test.createTestingModule({
      providers: [
        EventSubscriptionService,
        {
          provide: getRepositoryToken(EventSubscription),
          useValue: subRepoMock,
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue(false) },
        },
        {
          provide: getRepositoryToken(EventSubscriptionDeadLetter),
          useValue: dlRepoMock,
        },
      ],
    }).compile();
    svc = moduleRef.get(EventSubscriptionService);
    const logger = (svc as unknown as { logger: { warn: unknown } }).logger;
    warnSpy = jest
      .spyOn(logger as { warn: (...a: unknown[]) => unknown }, "warn")
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("create：url 走 assertSafeHttpUrl（内网 url 被 SSRF 守卫拒绝）", async () => {
    assertSafe.mockRejectedValue(
      new BadRequestException("URL host 10.0.0.5 is on the deny list"),
    );
    await expect(
      svc.create(
        { url: "http://10.0.0.5:8080/hook", eventTypes: ["execution.failed"] },
        plainUser,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it("create：未传 secret 时生成并在响应一次性回显；读面脱敏", async () => {
    const { subscription, generatedSecret } = await svc.create(
      { url: "https://ci.example.com/hooks", eventTypes: ["execution.failed"] },
      plainUser,
    );
    expect(generatedSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(subscription.secret).toBe("******");
    // 非 ADMIN：userId 挂创建者
    expect((subscription as { userId?: number }).userId).toBe(plainUser.id);
  });

  it("create：事件名白名单兜底拒绝", async () => {
    await expect(
      svc.create(
        {
          url: "https://ci.example.com/hooks",
          eventTypes: ["not.an.event" as never],
        },
        adminUser,
      ),
    ).rejects.toThrow(/未知的事件类型/);
  });

  it("listDeadLetters：非属主非 ADMIN 抛 403", async () => {
    subRepoMock.findOne.mockResolvedValue(makeSub({ userId: 99 }));
    await expect(
      svc.listDeadLetters(makeSub().id, plainUser, 1, 20),
    ).rejects.toThrow(ForbiddenException);
  });

  it("PAGINATION-BOUNDS: listDeadLetters 直调超大 page 也钳到 10000，offset 不越 int32", async () => {
    subRepoMock.findOne.mockResolvedValue(makeSub({ userId: plainUser.id }));
    await svc.listDeadLetters(makeSub().id, plainUser, 99999999, 100);
    expect(dlRepoMock.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: (10000 - 1) * 100,
        take: 100,
      }),
    );
    // 反证：钳制前的 (99999999-1)*100 远大于 2^31-1（PG int32 OFFSET）。
    expect((99999999 - 1) * 100).toBeGreaterThan(2 ** 31 - 1);
  });

  it("getDeadLetterForReplay：死信不属于该订阅时 404", async () => {
    subRepoMock.findOne.mockResolvedValue(makeSub({ userId: plainUser.id }));
    dlRepoMock.findOne.mockResolvedValue(null);
    await expect(
      svc.getDeadLetterForReplay(makeSub().id, "nope", plainUser),
    ).rejects.toThrow(/不存在/);
  });

  it("R64: update 不得把并发投递失败攒的计数清零（列级写）", async () => {
    const row: any = {
      id: "sub-1",
      url: "https://ci.example.com/hooks",
      eventTypes: ["execution.failed"],
      secret: "s",
      enabled: true,
      createdBy: 1,
      // recordDeliveryFailure 用 DB 内原子自增写的三列：
      consecutiveFailures: 4,
      lastFailureAt: new Date("2026-10-20T01:00:00.000Z"),
      lastFailureError: "connect ECONNREFUSED",
    };
    subRepoMock.findOne.mockResolvedValue(row);

    await svc.update("sub-1", { enabled: false } as any, adminUser);

    // 本次 PATCH 的列生效
    expect(row.enabled).toBe(false);
    // 关键：失败计数三列**原样保留** —— 整行 save 会把它们按快照写回（快照里也是 4，
    // 看似无害；真正的场景是并发投递失败把计数推到 5 之后，这里一次 PATCH 就把它打回 4，
    // 于是一个持续失败的订阅重新看起来健康、自动禁用阈值永远攒不满）。
    expect(row.consecutiveFailures).toBe(4);
    expect(row.lastFailureError).toBe("connect ECONNREFUSED");
    // 写面只有 dto 带来的那一列
    const [, patch] = (subRepoMock as any).update.mock.calls[0];
    expect(Object.keys(patch)).toEqual(["enabled"]);
    expect(subRepoMock.save).not.toHaveBeenCalled();
  });
  it("update：url 变更时再次 SSRF 校验", async () => {
    subRepoMock.findOne.mockResolvedValue(makeSub({ userId: plainUser.id }));
    await svc.update(
      makeSub().id,
      { url: "https://new.example.com/hook" },
      plainUser,
    );
    expect(assertSafe).toHaveBeenCalledWith("https://new.example.com/hook", {
      allowPrivateNetwork: false,
    });
  });

  // ── TypeORM 1.x null-in-where 回归锁（e2e-full case 40 实证）─────────────
  // TypeORM 1.x 起，where 里的 `null` **字面量**不再编译成 `IS NULL`，而是按
  // invalidWhereValuesBehavior 默认直接抛
  // "Null value encountered in property ... To match with SQL NULL, the
  //  IsNull() operator must be used"。系统级订阅的 userId 列本就是 NULL，
  // 故非管理员分支必须显式 IsNull()；退回字面量 null 会让普通用户拉订阅
  // 列表恒 500（管理员走另一分支，故只在非管理员侧复现）。
  //
  // 反证（本用例的价值所在）：把源码的 IsNull() 改回 null 字面量 → 本用例转红。
  // 之所以此前漏网：controller spec 把 findAll 整个 mock 掉了，真正的 TypeORM
  // 调用从未被执行——本用例改从**仓储层**断言，绕开该盲区。
  it("findAll：非管理员用 IsNull() 匹配系统级订阅（TypeORM 1.x 下 null 字面量会抛错）", async () => {
    await svc.findAll(plainUser);
    expect(subRepoMock.find).toHaveBeenCalledTimes(1);
    const arg = subRepoMock.find.mock.calls[0][0] as {
      where: Array<Record<string, unknown>>;
    };
    expect(arg.where).toEqual([
      { userId: plainUser.id },
      { userId: expect.objectContaining({ _type: "isNull" }) },
    ]);
  });

  it("findAll：管理员不加 where（全量可见），且不做 IsNull 匹配", async () => {
    await svc.findAll(adminUser);
    const arg = subRepoMock.find.mock.calls[0][0] as {
      where?: unknown;
    };
    expect(arg.where).toBeUndefined();
  });
});

/**
 * ARCH-31 真机回归锁（test:arch31-outbox-dup 实证暴露）：
 * OutboundEventDispatcher 经 OUTBOUND_DISPATCHER_TOKEN useFactory 别名后挂在
 * 两个 provider wrapper 下，Nest 生命周期曾对其 onModuleInit 调用两次 → 总线
 * 监听器翻倍 → 每个出站事件被派发两次、outbox 行双写。此处锁定幂等契约：
 * 同一实例重复 init 只注册一轮监听器，destroy 后清空。
 */
describe("OutboundEventDispatcher 生命周期幂等（双 wrapper 回归锁）", () => {
  const makeDispatcher = () => {
    const bus = new DomainEventBus();
    const dispatcher = new OutboundEventDispatcher(
      bus,
      {} as never,
      { get: () => null } as never,
      { get: () => false } as never,
      { find: jest.fn().mockResolvedValue([]) } as never,
      {} as never,
    );
    return { bus, dispatcher };
  };

  it("重复 onModuleInit 只注册一轮监听器，destroy 后清空", () => {
    const { bus, dispatcher } = makeDispatcher();
    dispatcher.onModuleInit();
    // 双 wrapper 形态下 Nest 会对同一实例再调一次
    dispatcher.onModuleInit();

    for (const ev of [
      DOMAIN_EVENTS.EXECUTION_COMPLETED,
      DOMAIN_EVENTS.EXECUTION_FAILED,
      DOMAIN_EVENTS.EXECUTOR_OFFLINE,
      DOMAIN_EVENTS.DEPLOYMENT_COMPLETED,
    ]) {
      expect(bus.listenerCount(ev)).toBe(1);
    }

    dispatcher.onModuleDestroy();
    for (const ev of [
      DOMAIN_EVENTS.EXECUTION_COMPLETED,
      DOMAIN_EVENTS.EXECUTION_FAILED,
      DOMAIN_EVENTS.EXECUTOR_OFFLINE,
      DOMAIN_EVENTS.DEPLOYMENT_COMPLETED,
    ]) {
      expect(bus.listenerCount(ev)).toBe(0);
    }
  });
});

// NETOPT-1⑨: recordDeliveryFailure/Success 从「快照读-改-写 save」改为
// DB 内条件 UPDATE——并发事件下快照写回会丢更新/抹掉他人计数。
describe("NETOPT-1⑨ recordDelivery* 原子化（真实 EventSubscriptionService）", () => {
  const subRepo = {
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    save: jest.fn(),
  };
  const dlRepo = { findAndCount: jest.fn().mockResolvedValue([[], 0]) };
  let svc: EventSubscriptionService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        EventSubscriptionService,
        { provide: getRepositoryToken(EventSubscription), useValue: subRepo },
        {
          provide: getRepositoryToken(EventSubscriptionDeadLetter),
          useValue: dlRepo,
        },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();
    svc = moduleRef.get(EventSubscriptionService);
  });

  it("失败统计走 DB 内原子自增（表达式 UPDATE），不再 save 快照", async () => {
    const sub = makeSub({ consecutiveFailures: 3 });
    await svc.recordDeliveryFailure(sub, "boom ".repeat(200));
    expect(subRepo.save).not.toHaveBeenCalled();
    expect(subRepo.update).toHaveBeenCalledTimes(1);
    const [criteria, patch] = subRepo.update.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
    ];
    expect(criteria).toEqual({ id: sub.id });
    // consecutiveFailures 是 TypeORM 表达式形态（函数），非具体数值——
    // 自增在 DB 侧完成，并发不丢更新
    expect(typeof patch.consecutiveFailures).toBe("function");
    // lastFailureError 仍截 512
    expect(String(patch.lastFailureError)).toHaveLength(512);
    expect(patch.lastFailureAt).toBeInstanceOf(Date);
  });

  it("成功重置走显式 UPDATE 0（快照 >0 时），且快照为 0 时不写库", async () => {
    const sub = makeSub({ consecutiveFailures: 2 });
    await svc.recordDeliverySuccess(sub);
    expect(subRepo.update).toHaveBeenCalledWith(
      { id: sub.id },
      { consecutiveFailures: 0, lastFailureAt: null, lastFailureError: null },
    );
    expect(subRepo.save).not.toHaveBeenCalled();

    subRepo.update.mockClear();
    await svc.recordDeliverySuccess(makeSub({ consecutiveFailures: 0 }));
    expect(subRepo.update).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// D3-B-P1-3: webhook 订阅改向审计落证（红→绿回归）。
// 装配 mock AuditService，断言 create/update/remove 落对应 action，
// detail 只含 URL 哈希（不落明文 URL / 密钥）。
// ---------------------------------------------------------------------------
describe("FEAT-07 EventSubscriptionService — D3-B-P1-3 审计落证", () => {
  const subRepo = {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn(),
    save: jest.fn().mockImplementation((x) => Promise.resolve(x)),
    create: jest.fn((x) => x),
    count: jest.fn().mockResolvedValue(0),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
    update: jest.fn(async (where: any, patch: any) => {
      const row = await (subRepo as any).findOne({ where });
      if (!row) return { affected: 0 };
      Object.assign(row, patch);
      return { affected: 1 };
    }),
  };
  const dlRepo = {
    findAndCount: jest.fn().mockResolvedValue([[], 0]),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  let svc: EventSubscriptionService;
  let audit: { log: jest.Mock };

  beforeEach(async () => {
    jest.clearAllMocks();
    assertSafe.mockResolvedValue(new URL("https://ci.example.com/hooks"));
    audit = { log: jest.fn().mockResolvedValue(undefined) };
    const moduleRef = await Test.createTestingModule({
      providers: [
        EventSubscriptionService,
        { provide: getRepositoryToken(EventSubscription), useValue: subRepo },
        {
          provide: getRepositoryToken(EventSubscriptionDeadLetter),
          useValue: dlRepo,
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue(false) },
        },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();
    svc = moduleRef.get(EventSubscriptionService);
  });

  it("create：落证 subscription.create（detail 含 urlHash，不含明文 URL/密钥）", async () => {
    await svc.create(
      { url: "https://ci.example.com/hooks", eventTypes: ["execution.failed"] },
      adminUser,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: adminUser.id,
        username: adminUser.username,
        action: "subscription.create",
        resource: "event_subscription",
      }),
    );
    const call = audit.log.mock.calls[0][0];
    expect(call.detail.urlHash).toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(call.detail)).not.toContain("ci.example.com");
  });

  it("update：落证 subscription.update（detail 含 oldUrlHash/newUrlHash，改向可比对）", async () => {
    const sub = makeSub({ url: "https://old.example.com/hook" });
    subRepo.findOne.mockResolvedValue(sub);
    await svc.update(
      sub.id,
      { url: "https://new.example.com/hook", eventTypes: ["execution.failed"] },
      adminUser,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "subscription.update",
        resourceId: sub.id,
      }),
    );
    const call = audit.log.mock.calls[0][0];
    expect(call.detail.oldUrlHash).toMatch(/^[0-9a-f]{12}$/);
    expect(call.detail.newUrlHash).toMatch(/^[0-9a-f]{12}$/);
    expect(call.detail.urlChanged).toBe(true);
  });

  it("remove：落证 subscription.delete", async () => {
    const sub = makeSub();
    subRepo.findOne.mockResolvedValue(sub);
    await svc.remove(sub.id, adminUser);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "subscription.delete",
        resourceId: sub.id,
      }),
    );
  });

  it("deleteDeadLetter：落证 subscription.deadLetter.delete", async () => {
    await svc.deleteDeadLetter("dl-1");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "subscription.deadLetter.delete",
        resource: "event_subscription_dead_letter",
        resourceId: "dl-1",
      }),
    );
  });
});
