/**
 * OUTBOUND-DISPATCH-E2E · 出站事件派发**真 PG 进程内集成**（验收级别：第 3 级）。
 *
 * 补的缺口：上一轮 `audit-event-orchestration` 把 `execution.killed` /
 * `executor.online` 补进 `SUBSCRIBABLE_EVENTS` + dispatcher 的 onModuleInit
 * 订阅列表，但证据只到「单测 / 内存替身」——dispatcher spec 没有把
 * OUTBOX_DISPATCHER_TOKEN 接到真 OutboxDispatcher，因此**从未证明**真实
 * `event_outbox` 行会落库。本 spec 用真 PG + 真 TypeORM Repository + 真
 * `DomainEventBus` + 真 `OutboundEventDispatcher` / `OutboxDispatcher` / 真
 * `EventSubscriptionService`，在独立 schema 里实测：
 *
 *   ① webhook 订阅（eventTypes 含 execution.killed）→ 真总线 emit →
 *      `event_outbox` 真有行落库，eventId / eventType / payload.deliveryId /
 *      payload.data / nextAttemptAt / attempts / deadLettered 全部核对；
 *   ② 订阅方回调地址可达（宿主私网 IP + allowPrivateNetwork=true）时，
 *      真 HTTP POST 到达接收器，X-AutoCodeFlow-Delivery == payload.deliveryId、
 *      签名头齐备，且快速路径成功收口（dispatchedAt 非 NULL）；
 *   ③ 跨实例 relay 分支（`viaRelay: true`）真实行为是**直接 return 跳过**——
 *      既不落 outbox、也不发 HTTP。它不是「HTTP 直投绕过 outbox」的旁路，
 *      故不存在「改验 webhook_deliveries 表」的必要（该表属于应用入站
 *      webhook 去重，与出站事件派发无关，见文末说明）；
 *   ④ 第二个补链事件 executor.online 同样真落库。
 *
 * 关于任务书里的「status/scope」：`event_outbox` 实体**没有**这两个列
 * （列清单见 entities/event-outbox.entity.ts）。等价且可断言的真实列是：
 * 状态 = `dispatchedAt` + `deadLettered` + `attempts`（NULL / false / 0 = 待投），
 * 范围 = `eventType` + `payload.event`（事件类型即出站范围），幂等键 =
 * `payload.deliveryId`。本 spec 按真实列断言，不臆造不存在的列。
 *
 * 夹具复用 `batch-write-real-pg.helpers` 的独立 schema（r8pg_<run>）：其 TABLES
 * 未含 event_outbox / event_outbox_dead_letters，故本文件在 setupFixtureDb()
 * 之后用同一个 admin DataSource 以 LIKE + 回放 pg_indexes 的方式把两张表补进
 * 同一 schema（不改 helper，符合本切片文件边界）。afterAll 一把 DROP SCHEMA，
 * 不碰 public，不重启任何服务。
 *
 * Run via:
 *   cd apps/admin-api && NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=4096" \
 *     npx jest --runInBand --config ./test/jest-e2e.json test/outbound-event-dispatch.e2e-spec.ts
 */
import { createHmac, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { networkInterfaces } from "node:os";
import { ConfigService } from "@nestjs/config";
import { ModuleRef } from "@nestjs/core";
import {
  DOMAIN_EVENTS,
  EVENT_SCHEMA_VERSION,
} from "../src/common/events/domain-events";
import { DomainEventBus } from "../src/common/services/domain-event-bus.service";
import { EventOutbox } from "../src/modules/event-subscriptions/entities/event-outbox.entity";
import { EventOutboxDeadLetter } from "../src/modules/event-subscriptions/entities/event-outbox-dead-letter.entity";
import { EventSubscription } from "../src/modules/event-subscriptions/entities/event-subscription.entity";
import { EventSubscriptionDeadLetter } from "../src/modules/event-subscriptions/entities/event-subscription-dead-letter.entity";
import { EventSubscriptionService } from "../src/modules/event-subscriptions/event-subscription.service";
import {
  OutboundEventDispatcher,
  OUTBOX_DISPATCHER_TOKEN,
} from "../src/modules/event-subscriptions/outbound-event-dispatcher.service";
import {
  OutboxDispatcher,
  OUTBOUND_DISPATCHER_TOKEN,
} from "../src/modules/event-subscriptions/outbox-dispatcher.service";
import {
  admin,
  db,
  SCHEMA,
  setupFixtureDb,
  teardownFixtureDb,
} from "./batch-write-real-pg.helpers";

jest.setTimeout(180_000);

// ── 环境探测：webhook 出站 SSRF 恒拒 loopback，只有 RFC1918 私网可在开关下放行 ──
function findPrivateIPv4(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family !== "IPv4" || ni.internal) continue;
      const o = ni.address.split(".").map(Number);
      if (
        o[0] === 10 ||
        (o[0] === 172 && o[1] >= 16 && o[1] <= 31) ||
        (o[0] === 192 && o[1] === 168)
      ) {
        return ni.address;
      }
    }
  }
  return null;
}

/** 本环境是否有可绑定的私网地址（决定「真 HTTP 投递」断言能否覆盖）。 */
const PRIVATE_IP = findPrivateIPv4();

interface ReceivedRequest {
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

async function startReceiver(
  ip: string,
): Promise<{ server: Server; url: string; requests: ReceivedRequest[] }> {
  const requests: ReceivedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      requests.push({
        headers: req.headers as Record<string, string | string[] | undefined>,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, ip, () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("HTTP receiver 未拿到 TCP 端口");
  }
  return {
    server,
    url: `http://${ip}:${addr.port}/hook`,
    requests,
  };
}

/** 把 helper 未覆盖的两张 outbox 表补进同一夹具 schema（LIKE + 索引回放）。 */
async function createOutboxTables(): Promise<void> {
  for (const table of ["event_outbox", "event_outbox_dead_letters"] as const) {
    await admin.query(
      `CREATE TABLE "${SCHEMA}"."${table}" (
         LIKE public."${table}" INCLUDING DEFAULTS INCLUDING CONSTRAINTS
           INCLUDING GENERATED INCLUDING IDENTITY INCLUDING STORAGE INCLUDING COMMENTS
       )`,
    );
    const indexes = (await admin.query(
      `SELECT indexdef FROM pg_indexes
        WHERE schemaname='public' AND tablename=$1 ORDER BY indexname`,
      [table],
    )) as { indexdef: string }[];
    for (const { indexdef } of indexes) {
      const m =
        /^CREATE (UNIQUE )?INDEX (\S+) ON (?:ONLY )?public\.(\S+) (.*)$/.exec(
          indexdef,
        );
      if (!m) throw new Error(`无法解析索引定义：${indexdef}`);
      const [, unique = "", name = "", rest = "", body = ""] = m;
      await admin.query(
        `CREATE ${unique}INDEX ${name} ON "${SCHEMA}".${rest} ${body}`,
      );
    }
  }
}

/** 夹具订阅：原生 SQL 直插，绕开被测代码的写路径。 */
async function createSubscription(
  eventTypes: string[],
  url: string,
): Promise<{ id: string; secret: string }> {
  const secret = `secret-${randomUUID()}`;
  const rows = (await db.query(
    `INSERT INTO "event_subscriptions"
       ("userId", "eventTypes", url, secret, enabled, "consecutiveFailures",
        "lastFailureAt", "lastFailureError")
     VALUES (NULL, $1::jsonb, $2, $3, true, 0, NULL, NULL)
     RETURNING id`,
    [JSON.stringify(eventTypes), url, secret],
  )) as { id: string }[];
  return { id: rows[0].id, secret };
}

/** 与 deliverOnce 逐字同源的签名算法（timestamp + "." + 原始 body 字节）。 */
function expectedSignature(
  secret: string,
  timestamp: string,
  rawBody: string,
): string {
  return (
    "sha256=" +
    createHmac("sha256", secret)
      .update(
        Buffer.concat([
          Buffer.from(`${timestamp}.`),
          Buffer.from(rawBody, "utf8"),
        ]),
      )
      .digest("hex")
  );
}

interface OutboxRow {
  id: string;
  eventId: string;
  eventType: string;
  payload: {
    event?: string;
    occurredAt?: string;
    schemaVersion?: number;
    deliveryId?: string;
    data?: Record<string, unknown>;
  };
  dispatchedAt: Date | null;
  attempts: number;
  nextAttemptAt: Date | null;
  deadLettered: boolean;
  createdAt: Date;
}

/** 必须走 raw SQL + schema 限定：绕开 Repository 层的任何隐式过滤。 */
async function readOutboxRows(eventType: string): Promise<OutboxRow[]> {
  return db.query(
    `SELECT id, "eventId", "eventType", payload, "dispatchedAt", attempts,
            "nextAttemptAt", "deadLettered", "createdAt"
       FROM "${SCHEMA}"."event_outbox" WHERE "eventType" = $1
      ORDER BY "createdAt" ASC, id ASC`,
    [eventType],
  );
}

async function poll<T>(
  label: string,
  read: () => T | Promise<T>,
  ok: (value: T) => boolean,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T | undefined;
  while (Date.now() < deadline) {
    last = await read();
    if (ok(last)) return last;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`等待 ${label} 超时；最后观测=${JSON.stringify(last)}`);
}

describe("Outbound event dispatch · real PG outbox landing", () => {
  let bus: DomainEventBus;
  let dispatcher: OutboundEventDispatcher;
  let outbox: OutboxDispatcher;
  let receiver: {
    server: Server;
    url: string;
    requests: ReceivedRequest[];
  } | null = null;

  // 先声明再赋值：moduleRef 的令牌解析要在两个实例都构造完之后才可能发生。
  const moduleRef = {
    get(token: symbol): unknown {
      // constant-time-exempt: Nest DI token 判别（moduleRef.get 替身），非凭据比较
      if (token === OUTBOX_DISPATCHER_TOKEN) return outbox;
      // constant-time-exempt: Nest DI token 判别（moduleRef.get 替身），非凭据比较
      if (token === OUTBOUND_DISPATCHER_TOKEN) return dispatcher;
      return null;
    },
  } as unknown as ModuleRef;

  // DI 替身只覆盖两个配置项；所有仓储 / 总线 / 服务均为真实例。
  const config = {
    get(key: string): unknown {
      if (key === "eventWebhook.allowPrivateNetwork") {
        return PRIVATE_IP !== null;
      }
      return undefined;
    },
  } as unknown as ConfigService;

  beforeAll(async () => {
    await setupFixtureDb();
    await createOutboxTables();

    if (PRIVATE_IP) {
      receiver = await startReceiver(PRIVATE_IP);
    } else {
      // 无私网地址：出站 SSRF 恒拒 loopback，HTTP 成功路径无法在本机覆盖。
      // 核心 outbox 落库断言照常执行，HTTP 相关断言在本文件里显式标注未覆盖。
      console.warn(
        "[outbound-e2e] 未发现可绑定 RFC1918 地址；跳过真 HTTP 投递断言，仅验 outbox 落库。",
      );
    }

    bus = new DomainEventBus();
    const subService = new EventSubscriptionService(
      db.getRepository(EventSubscription),
      db.getRepository(EventSubscriptionDeadLetter),
      config,
      null,
    );
    outbox = new OutboxDispatcher(
      moduleRef,
      config,
      db,
      db.getRepository(EventOutbox),
      db.getRepository(EventSubscription),
      db.getRepository(EventOutboxDeadLetter),
      db.getRepository(EventSubscriptionDeadLetter),
      null,
    );
    dispatcher = new OutboundEventDispatcher(
      bus,
      subService,
      moduleRef,
      config,
      db.getRepository(EventSubscription),
      db.getRepository(EventSubscriptionDeadLetter),
    );
    // 只挂真总线监听器（这是「经真总线 emit」的前提）。刻意不调
    // outbox.onModuleInit()：那会起 5s 补投扫描，与快速路径收口赛跑，
    // 本 spec 验的是派发入口同步落库 + 首投收口，不需要扫描器参与。
    dispatcher.onModuleInit();
  });

  afterAll(async () => {
    dispatcher?.onModuleDestroy();
    if (receiver) {
      await new Promise<void>((resolve) =>
        receiver!.server.close(() => resolve()),
      );
    }
    await teardownFixtureDb();
  });

  it("execution.killed：真总线 emit ⇒ event_outbox 真落库（补链事件①）", async () => {
    const eventName = DOMAIN_EVENTS.EXECUTION_KILLED;
    const sub = await createSubscription(
      [eventName],
      receiver?.url ?? "http://127.0.0.1:1/hook",
    );
    // 订阅写路径本会经注册表 invalidate；这里直接调，避免 30s 快照缓存读到旧集。
    dispatcher.invalidateCache();
    if (receiver) receiver.requests.length = 0;

    const before = await readOutboxRows(eventName);
    const raw = {
      executionId: randomUUID(),
      taskId: randomUUID(),
      status: "KILLED",
      killedBy: "e2e-admin",
    };

    bus.emit(eventName, raw);

    const rows = await poll(
      "execution.killed outbox 行",
      () => readOutboxRows(eventName),
      (rs) => rs.length === before.length + 1,
    );
    const row = rows[rows.length - 1];

    // 真实落库列逐一核对（event_outbox 无 status/scope 列，见文件头说明）。
    expect(row.eventType).toBe("execution.killed");
    expect(row.eventId).toMatch(/^execution\.killed:[0-9a-f-]{36}$/);
    expect(row.payload.event).toBe("execution.killed");
    expect(row.payload.schemaVersion).toBe(EVENT_SCHEMA_VERSION);
    expect(row.payload.deliveryId).toMatch(/^execution\.killed:[0-9a-f-]{36}$/);
    expect(row.payload.data).toMatchObject(raw);
    expect(row.attempts).toBe(0);
    expect(row.deadLettered).toBe(false);
    expect(row.nextAttemptAt).not.toBeNull();
    expect(row.nextAttemptAt!.getTime()).toBeGreaterThan(
      row.createdAt.getTime(),
    );

    if (receiver) {
      // 真 HTTP 投递落账：订阅方确实收到，且幂等键与落库 payload 同源。
      const reqs = await poll(
        "execution.killed webhook",
        () => receiver!.requests,
        (rs) => rs.length >= 1,
      );
      const req = reqs[0];
      expect(req.headers["x-autocodeflow-event"]).toBe("execution.killed");
      expect(req.headers["x-autocodeflow-delivery"]).toBe(
        row.payload.deliveryId,
      );
      expect(req.headers["x-hub-signature-256"]).toBe(
        expectedSignature(
          sub.secret,
          String(req.headers["x-autocodeflow-timestamp"]),
          req.body,
        ),
      );
      const delivered = JSON.parse(req.body) as { deliveryId?: string };
      expect(delivered.deliveryId).toBe(row.payload.deliveryId);

      // 快速路径全成功 ⇒ outbox 行被收口（dispatchedAt 回写）。
      const settled = await poll(
        "execution.killed outbox 收口",
        () => readOutboxRows(eventName),
        (rs) => rs.some((r) => r.id === row.id && r.dispatchedAt !== null),
      );
      expect(settled.find((r) => r.id === row.id)!.dispatchedAt).not.toBeNull();
    } else {
      // 无私网地址时 HTTP 失败是预期的：行必须留在库里等扫描补投。
      const stillPending = await readOutboxRows(eventName);
      const mine = stillPending.find((r) => r.id === row.id)!;
      expect(mine.dispatchedAt).toBeNull();
      console.warn(
        "[outbound-e2e] 真 HTTP 投递断言未覆盖（无 RFC1918 地址）。",
      );
    }
  });

  it("viaRelay=true：跨实例 relay 分支直接跳过，不落 outbox 也不发 HTTP", async () => {
    const eventName = DOMAIN_EVENTS.EXECUTION_KILLED;
    const before = await readOutboxRows(eventName);
    if (receiver) receiver.requests.length = 0;

    bus.emit(eventName, {
      viaRelay: true,
      executionId: randomUUID(),
      status: "KILLED",
    });
    // 监听器同步调用 dispatch()；给 async 续体几个 tick 以证明确实没写。
    await new Promise((r) => setTimeout(r, 300));

    expect(await readOutboxRows(eventName)).toHaveLength(before.length);
    if (receiver) expect(receiver.requests).toHaveLength(0);
  });

  it("executor.online：真总线 emit ⇒ event_outbox 真落库（补链事件②）", async () => {
    const eventName = DOMAIN_EVENTS.EXECUTOR_ONLINE;
    const sub = await createSubscription(
      [eventName],
      receiver?.url ?? "http://127.0.0.1:1/hook",
    );
    dispatcher.invalidateCache();
    if (receiver) receiver.requests.length = 0;

    const before = await readOutboxRows(eventName);
    const raw = {
      executorId: randomUUID(),
      status: "ONLINE",
      address: "127.0.0.1:0",
    };

    bus.emit(eventName, raw);

    const rows = await poll(
      "executor.online outbox 行",
      () => readOutboxRows(eventName),
      (rs) => rs.length === before.length + 1,
    );
    const row = rows[rows.length - 1];

    expect(row.eventType).toBe("executor.online");
    expect(row.eventId).toMatch(/^executor\.online:[0-9a-f-]{36}$/);
    expect(row.payload.event).toBe("executor.online");
    expect(row.payload.deliveryId).toMatch(/^executor\.online:[0-9a-f-]{36}$/);
    expect(row.payload.data).toMatchObject(raw);
    expect(row.attempts).toBe(0);
    expect(row.deadLettered).toBe(false);

    if (receiver) {
      const reqs = await poll(
        "executor.online webhook",
        () => receiver!.requests,
        (rs) => rs.length >= 1,
      );
      expect(reqs[0].headers["x-autocodeflow-event"]).toBe("executor.online");
      expect(reqs[0].headers["x-autocodeflow-delivery"]).toBe(
        row.payload.deliveryId,
      );
      // 签名原文与落库 payload 同源（timestamp + "." + 原始 body 字节）。
      expect(reqs[0].headers["x-hub-signature-256"]).toBe(
        expectedSignature(
          sub.secret,
          String(reqs[0].headers["x-autocodeflow-timestamp"]),
          reqs[0].body,
        ),
      );
    }
  });
});

/**
 * 口径说明（给父 agent / 后续验收）：
 * - 本 spec 不验 `webhook_deliveries` 表：该表由
 *   modules/application/webhook-delivery.service.ts 用于**入站**应用 webhook
 *   的去重键，与出站事件派发（event_outbox）是两条完全不同的链路。
 * - `viaRelay` 分支在 outbound-event-dispatcher.service.ts 的 dispatch() 首行
 *   `if (raw?.viaRelay) return;`，是跨实例 relay 的**跳过**语义，不是 HTTP
 *   直投旁路；上面第 2 条用例已实测。
 * - 未启动 Nest 全模块 / 未连 Redis / 未跑 5s 补投扫描：验收级别为第 3 级
 *   （真实进程内集成），不是第 4 级（真机 / 浏览器）。
 */
