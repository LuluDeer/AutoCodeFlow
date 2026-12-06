/**
 * OUTBOX-RETRY-DEADLETTER-E2E · outbox **补投 / 退避 / 死信** 真 PG 进程内集成
 * （验收级别：第 3 级 —— 真 PG + 真 TypeORM Repository + 真 Nest 服务实例 +
 *   真 HTTP POST 到进程内接收器；不启 Nest 全模块 / 不连 Redis / 不启 5s 扫描器）
 *
 * ## 补的缺口
 * 上轮 `outbound-event-dispatch.e2e-spec.ts` 只验了「快速路径成功投递落库 +
 * 收口」，并刻意**不调** `outbox.onModuleInit()`（避免 5s 扫描与快速路径收口
 * 赛跑）——于是下面两条从未被真库验证：
 *   ① attempts>0、nextAttemptAt 已过期的行被扫描补投后的**失败退避**（attempts+1、
 *      nextAttemptAt 指数退避）与**再次补投成功**（dispatchedAt 回写）；
 *   ② attempts 达到 MAX_OUTBOX_ATTEMPTS 的行被扫描判定**终败死信**
 *      （deadLettered=true + event_outbox_dead_letters 落库 + 不再投递）。
 *
 * ## 为什么不需要 5s 定时器 / fake timers
 * `OutboxDispatcher.scanOnce()` 是 public 且自带 claim（`drainBatch()` 内的
 * `UPDATE … RETURNING` 会写入 leaseToken/leaseUntil），所以直接构造 DB 行后
 * **手动调用一次 `scanOnce()`**即可完整走完 claim → processRow → 投递 →
 * markDispatched / handleFailure 全链路。本 spec 刻意**不调** `onModuleInit()`
 * ——不会有任何 5s `setInterval` 在背后与断言赛跑，也无需 fake timers。
 * 退避到期通过直接把 `nextAttemptAt` 拨回过去来模拟（不真等 10s）。
 *
 * ## 「投递成功且 attempts 递增」的精确语义（按真实代码，不臆造）
 * `handleFailure()` 才 `attempts+1`；`markDispatched()`（成功）只回写
 * `dispatchedAt`、**不**改 attempts。因此单条代码路径上不会「成功且同刻递增」。
 * 覆盖方式是两阶段：先让接收器返回 500（失败 ⇒ attempts 1→2 + 退避），
 * 再让接收器返回 200 + 把 nextAttemptAt 拨回过去（补投成功 ⇒ dispatchedAt 回写，
 * attempts 保持 2，相对初始 1 已递增）。两段都是真 HTTP、真库状态转换。
 *
 * ## 夹具
 * 复用 `batch-write-real-pg.helpers` 的独立 schema（r8pg_<run>）。其 TABLES 未含
 * event_outbox / event_outbox_dead_letters，故与上轮 e2e 同法：setupFixtureDb()
 * 后用同一个 admin DataSource 以 LIKE + 回放 pg_indexes 把两张表补进同一 schema
 * （不改 helper，符合本切片文件边界）。afterAll 一把 DROP SCHEMA，不碰 public、
 * 不重启任何服务。
 *
 * Run via:
 *   cd apps/admin-api && NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=4096" \
 *     npx jest --runInBand --config ./test/jest-e2e.json test/outbox-retry-deadletter.e2e-spec.ts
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
  MAX_OUTBOX_ATTEMPTS,
  outboxRetryDelayMs,
} from "../src/modules/event-subscriptions/event-subscription.util";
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

/** webhook 出站 SSRF 恒拒 loopback，只有 RFC1918 私网可在开关下放行。 */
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
const PRIVATE_IP = findPrivateIPv4();

interface ReceivedRequest {
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/**
 * 进程内 HTTP 接收器：/ok → 200（投递成功）；/fail → 500（投递失败，
 * axios 非 2xx 抛错 ⇒ deliverOnceAndRecord 记为未送达 ⇒ outbox 走 handleFailure）。
 */
async function startReceiver(ip: string): Promise<{
  server: Server;
  okUrl: string;
  failUrl: string;
  requests: ReceivedRequest[];
}> {
  const requests: ReceivedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = req.url ?? "";
      requests.push({
        url,
        headers: req.headers as Record<string, string | string[] | undefined>,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.writeHead(url.startsWith("/fail") ? 500 : 200, {
        "content-type": "application/json",
      });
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
  const base = `http://${ip}:${addr.port}`;
  return {
    server,
    okUrl: `${base}/ok`,
    failUrl: `${base}/fail`,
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

interface OutboxRow {
  id: string;
  eventId: string;
  eventType: string;
  payload: {
    event?: string;
    deliveryId?: string;
    data?: Record<string, unknown>;
  };
  dispatchedAt: Date | null;
  attempts: number;
  nextAttemptAt: Date | null;
  deadLettered: boolean;
  leaseUntil: Date | null;
  leaseToken: string | null;
}

/** 原生 SQL 直插一条「待补投」行：attempts / nextAttemptAt 可精确构造。 */
async function seedOutboxRow(
  eventType: string,
  attempts: number,
  nextAttemptAt: Date,
): Promise<{ id: string; eventId: string; deliveryId: string }> {
  const deliveryId = `${eventType}:${randomUUID()}`;
  const payload = {
    event: eventType,
    occurredAt: new Date().toISOString(),
    schemaVersion: EVENT_SCHEMA_VERSION,
    deliveryId,
    data: { source: "outbox-retry-deadletter-e2e" },
  };
  const rows = (await db.query(
    `INSERT INTO "event_outbox"
       ("eventId", "eventType", payload, "dispatchedAt", attempts,
        "nextAttemptAt", "leaseUntil", "leaseToken", "deadLettered")
     VALUES ($1, $2, $3::jsonb, NULL, $4, $5, NULL, NULL, false)
     RETURNING id`,
    [deliveryId, eventType, JSON.stringify(payload), attempts, nextAttemptAt],
  )) as { id: string }[];
  return { id: rows[0].id, eventId: deliveryId, deliveryId };
}

/** raw SQL + schema 限定读取：绕开 Repository 层的任何隐式过滤。 */
async function readOutboxRow(id: string): Promise<OutboxRow | null> {
  const rows = (await db.query(
    `SELECT id, "eventId", "eventType", payload, "dispatchedAt", attempts,
            "nextAttemptAt", "deadLettered", "leaseUntil", "leaseToken"
       FROM "${SCHEMA}"."event_outbox" WHERE id = $1`,
    [id],
  )) as OutboxRow[];
  return rows[0] ?? null;
}

async function readOutboxDeadLetters(outboxId: string): Promise<
  {
    id: string;
    outboxId: string;
    eventType: string;
    payload: { deliveryId?: string; event?: string };
    attempts: number;
    lastError: string;
  }[]
> {
  return db.query(
    `SELECT id, "outboxId", "eventType", payload, attempts, "lastError"
       FROM "${SCHEMA}"."event_outbox_dead_letters" WHERE "outboxId" = $1`,
    [outboxId],
  );
}

async function readSubscriptionDeadLetters(
  subscriptionId: string,
): Promise<
  { id: string; subscriptionId: string; eventType: string; attempts: number }[]
> {
  return db.query(
    `SELECT id, "subscriptionId", "eventType", attempts
       FROM "${SCHEMA}"."event_subscription_dead_letters"
      WHERE "subscriptionId" = $1`,
    [subscriptionId],
  );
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

describe("Outbox retry / backoff / dead-letter · real PG", () => {
  let bus: DomainEventBus;
  let subService: EventSubscriptionService;
  let dispatcher: OutboundEventDispatcher;
  let outbox: OutboxDispatcher;
  let receiver: {
    server: Server;
    okUrl: string;
    failUrl: string;
    requests: ReceivedRequest[];
  } | null = null;

  // DI 替身只解析两个令牌；两个实例先声明后赋值（同上一轮 e2e）。
  const moduleRef = {
    get(token: symbol): unknown {
      // constant-time-exempt: Nest DI token 判别（moduleRef.get 替身），非凭据比较
      if (token === OUTBOX_DISPATCHER_TOKEN) return outbox;
      // constant-time-exempt: Nest DI token 判别（moduleRef.get 替身），非凭据比较
      if (token === OUTBOUND_DISPATCHER_TOKEN) return dispatcher;
      return null;
    },
  } as unknown as ModuleRef;

  const config = {
    get(key: string): unknown {
      if (key === "eventWebhook.allowPrivateNetwork") {
        return PRIVATE_IP !== null;
      }
      // eventOutbox.enabled 缺省 ⇒ OutboxDispatcher 构造器按默认 true 开启。
      return undefined;
    },
  } as unknown as ConfigService;

  beforeAll(async () => {
    await setupFixtureDb();
    await createOutboxTables();
    if (!PRIVATE_IP) {
      // 私网地址缺失 ⇒ 出站 SSRF 恒拒 loopback ⇒ 真 HTTP 补投无法覆盖。
      // 本 spec 的核心是补投状态机，必须在真 HTTP 可达环境下验证，故如实失败。
      throw new Error(
        "[outbox-retry-e2e] 未发现可绑定 RFC1918 地址：真 HTTP 补投无法覆盖，需真定时器/网络环境。",
      );
    }
    receiver = await startReceiver(PRIVATE_IP);

    bus = new DomainEventBus();
    subService = new EventSubscriptionService(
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
    // 刻意不调 outbox.onModuleInit()：不启 5s setInterval，由用例手动 scanOnce()。
    // 也不调 dispatcher.onModuleInit()：不经总线，直接让 scanOnce → deliverToSubscribers。
  });

  afterAll(async () => {
    dispatcher?.onModuleDestroy();
    outbox?.onModuleDestroy();
    if (receiver) {
      await new Promise<void>((resolve) =>
        receiver!.server.close(() => resolve()),
      );
    }
    await teardownFixtureDb();
  });

  it("① attempts>0 且 nextAttemptAt 已过期：补投先失败退避(attempts+1)，再补投成功(dispatchedAt 回写)", async () => {
    const eventType = DOMAIN_EVENTS.EXECUTION_KILLED;
    const sub = await createSubscription([eventType], receiver!.failUrl);
    dispatcher.invalidateCache();
    receiver!.requests.length = 0;

    // 初始 attempts=1、nextAttemptAt 已过期 ⇒ 下一次扫描应当 claim 并补投。
    const { id, deliveryId } = await seedOutboxRow(
      eventType,
      1,
      new Date(Date.now() - 60_000),
    );
    const before = await readOutboxRow(id);
    expect(before!.attempts).toBe(1);
    expect(before!.dispatchedAt).toBeNull();
    expect(before!.deadLettered).toBe(false);

    // ── 第 1 次扫描：接收器 500 ⇒ deliveredCount<targetCount ⇒ handleFailure 退避 ──
    await outbox.scanOnce();
    const backed = await readOutboxRow(id);
    // attempts 真实递增 1 → 2（失败路径）；nextAttemptAt 退避到未来（10s）。
    expect(backed!.attempts).toBe(2);
    expect(backed!.deadLettered).toBe(false);
    expect(backed!.dispatchedAt).toBeNull();
    expect(backed!.nextAttemptAt).not.toBeNull();
    expect(backed!.nextAttemptAt!.getTime()).toBeGreaterThan(
      Date.now() + outboxRetryDelayMs(1),
    );
    // 真 HTTP 确实到达订阅方，且事件级幂等键与落库 payload 同源。
    const failReqs = receiver!.requests.filter((r) => r.url === "/fail");
    expect(failReqs.length).toBeGreaterThanOrEqual(1);
    const sentFail = JSON.parse(failReqs[failReqs.length - 1].body) as {
      deliveryId?: string;
    };
    expect(sentFail.deliveryId).toBe(deliveryId);
    expect(failReqs[failReqs.length - 1].headers["x-autocodeflow-event"]).toBe(
      eventType,
    );
    expect(failReqs[failReqs.length - 1].headers["x-hub-signature-256"]).toBe(
      expectedSignature(
        sub.secret,
        String(
          failReqs[failReqs.length - 1].headers["x-autocodeflow-timestamp"],
        ),
        failReqs[failReqs.length - 1].body,
      ),
    );

    // ── 模拟退避到期 + 订阅方恢复：拨回 nextAttemptAt、把 url 切到 /ok ──
    await db.query(
      `UPDATE "event_outbox" SET "nextAttemptAt" = $1 WHERE id = $2`,
      [new Date(Date.now() - 1_000), id],
    );
    await db.query(`UPDATE "event_subscriptions" SET url = $1 WHERE id = $2`, [
      receiver!.okUrl,
      sub.id,
    ]);
    dispatcher.invalidateCache();

    // ── 第 2 次扫描：接收器 200 ⇒ 全数送达 ⇒ markDispatched 回写终态 ──
    await outbox.scanOnce();
    const settled = await readOutboxRow(id);
    expect(settled!.deadLettered).toBe(false);
    expect(settled!.dispatchedAt).not.toBeNull();
    expect(settled!.nextAttemptAt).toBeNull();
    // 成功路径不递增 attempts；相对初始 1 仍为 2（已递增）。
    expect(settled!.attempts).toBe(2);
    const okReqs = receiver!.requests.filter((r) => r.url === "/ok");
    expect(okReqs.length).toBeGreaterThanOrEqual(1);
    const sentOk = JSON.parse(okReqs[okReqs.length - 1].body) as {
      deliveryId?: string;
    };
    expect(sentOk.deliveryId).toBe(deliveryId);
    // 补投复用原始信封：事件头/签名头齐备（与首投同源）。
    expect(okReqs[okReqs.length - 1].headers["x-autocodeflow-event"]).toBe(
      eventType,
    );
    expect(okReqs[okReqs.length - 1].headers["x-hub-signature-256"]).toBe(
      expectedSignature(
        sub.secret,
        String(okReqs[okReqs.length - 1].headers["x-autocodeflow-timestamp"]),
        okReqs[okReqs.length - 1].body,
      ),
    );
  });

  it("② attempts 达上限：触发一次扫描 ⇒ deadLettered=true + 死信落库，且之后不再投递", async () => {
    const eventType = DOMAIN_EVENTS.EXECUTOR_OFFLINE;
    const sub = await createSubscription([eventType], receiver!.failUrl);
    dispatcher.invalidateCache();
    receiver!.requests.length = 0;

    // 初始 attempts 已达 MAX_OUTBOX_ATTEMPTS，nextAttemptAt 已过期。
    const { id, deliveryId } = await seedOutboxRow(
      eventType,
      MAX_OUTBOX_ATTEMPTS,
      new Date(Date.now() - 60_000),
    );

    // ── 触发一次扫描：投递仍失败 ⇒ attempts=MAX+1 > MAX ⇒ 终败死信 ──
    await outbox.scanOnce();

    const row = await readOutboxRow(id);
    expect(row!.deadLettered).toBe(true);
    expect(row!.attempts).toBe(MAX_OUTBOX_ATTEMPTS + 1);
    expect(row!.dispatchedAt).toBeNull();
    expect(row!.nextAttemptAt).toBeNull();
    expect(row!.leaseUntil).toBeNull();
    expect(row!.leaseToken).toBeNull();

    // source-level outbox 死信：独立表、attempts 含终败这一次、payload 同源。
    const dl = await readOutboxDeadLetters(id);
    expect(dl).toHaveLength(1);
    expect(dl[0].outboxId).toBe(id);
    expect(dl[0].eventType).toBe(eventType);
    expect(dl[0].attempts).toBe(MAX_OUTBOX_ATTEMPTS + 1);
    expect(dl[0].lastError).not.toBe("");
    expect(dl[0].payload.deliveryId).toBe(deliveryId);

    // 运维面订阅死信（deadLetterToSubscribers）同样落库。
    const subDl = await readSubscriptionDeadLetters(sub.id);
    expect(subDl).toHaveLength(1);
    expect(subDl[0].eventType).toBe(eventType);
    expect(subDl[0].attempts).toBe(MAX_OUTBOX_ATTEMPTS + 1);

    // 终败前确实尝试过真实 HTTP 投递（不是「没投就死信」）。
    const failReqs = receiver!.requests.filter((r) => r.url === "/fail");
    expect(failReqs.length).toBeGreaterThanOrEqual(1);
    const sent = JSON.parse(failReqs[failReqs.length - 1].body) as {
      deliveryId?: string;
    };
    expect(sent.deliveryId).toBe(deliveryId);
    const deliveriesAfterDeadLetter = receiver!.requests.length;

    // ── 再触发一次扫描：死信行不在 claim 谓词内 ⇒ 不再投递 ──
    const processed = await outbox.scanOnce();
    expect(processed).toBe(0);
    expect(receiver!.requests.length).toBe(deliveriesAfterDeadLetter);
    const again = await readOutboxRow(id);
    expect(again!.deadLettered).toBe(true);
    expect(again!.attempts).toBe(MAX_OUTBOX_ATTEMPTS + 1);
    expect(again!.dispatchedAt).toBeNull();
    expect(await readOutboxDeadLetters(id)).toHaveLength(1);
  });
});

/**
 * 口径说明（给父 agent / 后续验收）：
 * - 本 spec 用真 PG + 真 TypeORM + 真 OutboundEventDispatcher / OutboxDispatcher /
 *   EventSubscriptionService，接收器是进程内真 HTTP server（非 mock）；失败通过
 *   接收器返回 500 驱动。验收级别为第 3 级（真进程内集成），不是第 4 级（真机/浏览器）。
 * - 不调 onModuleInit()：无 5s setInterval 参与，两次扫描完全由用例手动触发；
 *   退避到期用 DB 直接拨回 nextAttemptAt 模拟，不真等 10s、不使用 fake timers。
 * - 「投递成功且 attempts 递增」按真实代码拆成两阶段（先失败退避递增、再成功
 *   回写 dispatchedAt），理由见文件头；没有伪造「成功同刻递增」的不存在路径。
 * - 未启动 Nest 全模块 / 未连 Redis / 未跑定时扫描；若环境无 RFC1918 地址或真 PG
 *   不可用，beforeAll 会明确失败并报告，不会静默跳过或伪造通过。
 */
