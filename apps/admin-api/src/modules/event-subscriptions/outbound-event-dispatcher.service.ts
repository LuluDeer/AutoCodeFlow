/**
 * FEAT-07: 出站事件派发器。
 *
 * 接入形态（ADR-011）：注册 domain bus 监听器消费事件，主链零改动。
 * 总线 fail-open（监听器抛错不影响 emit 方），本派发器内部再逐订阅兜底：
 * 任何单订阅的签名/HTTP/落库失败都不影响其他订阅，更不影响事件源。
 *
 * 签名约定（与 applications 发版 webhook 入站校验逐字节一致，订阅方按此校验）：
 * - POST url，Content-Type: application/json
 * - X-AutoCodeFlow-Event: 事件名（如 execution.failed）
 * - X-AutoCodeFlow-Timestamp: 毫秒时间戳（订阅方应校验 ±5min 窗）
 * - X-Hub-Signature-256: "sha256=" + hex(HMAC-SHA256(secret, `${timestamp}.${rawBody}`))
 *   ——注意签名输入是 `${timestamp}.` 前缀拼接**原始请求体字节**，与
 *   application.controller.ts webhook 端点的 expected 计算完全一致。
 *
 * at-least-once 决策（FEAT-19 升级为跨进程 outbox 兜底）：事件到达即
 * ① 同步落一行 event_outbox（OutboxDispatcher.enqueue，写成功即事件"已接收"
 * ——进程重启不丢，OutboxDispatcher 周期扫描补投，at-least-once，订阅方幂等），
 * ② 内存快照待发订阅列表走**单次首投**。
 *
 * ARCH-31 #8 收口（2026-09-27）：快速路径不再做进程内重试（原 3 次尝试 +
 * setTimeout 退避的 pendingTimers 是纯实例状态——崩溃丢重试、与扫描器并存
 * 时有重复投递窗口）。首投失败即把行留给 outbox 扫描器：重试/退避/死信全部
 * 归扫描器的租约 + attempts 机制（跨进程、崩溃安全）。终败时扫描器负责把
 * 订阅死信（运维面，可重放）与独立 outbox 死信（归档）都写齐。
 */
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { InjectRepository } from "@nestjs/typeorm";
import { createHmac, randomUUID } from "node:crypto";
import axios from "axios";
import { Repository } from "typeorm";
import { ConfigService } from "@nestjs/config";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import {
  DOMAIN_EVENTS,
  DomainEventName,
  EVENT_SCHEMA_VERSION,
} from "../../common/events/domain-events";
import {
  assertAndPinHttpUrl,
  PinnedHttpTarget,
  pinnedAxiosConfig,
} from "../../common/utils/safe-http.util";
import { EventSubscription } from "./entities/event-subscription.entity";
import { EventSubscriptionDeadLetter } from "./entities/event-subscription-dead-letter.entity";
import {
  EventSubscriptionService,
  registerSubscriptionSnapshotInvalidator,
  unregisterSubscriptionSnapshotInvalidator,
} from "./event-subscription.service";
import {
  buildEventPayload,
  OUTBOUND_TIMEOUT_MS,
  SUBSCRIBABLE_EVENTS,
  subscriptionMatches,
} from "./event-subscription.util";
// LANG-ERR-01（后端错误码化）：用户面抛出统一走 AppError（带稳定码，前端按
// 用户语言渲染）。⚠️ 本文件的两处抛点原为**裸 Error**（对外 500，落
// event_outbox_dead_letters.lastError 供运维面消费），迁码时 status 取 500
// 保持对外状态码不变。
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";

/**
 * FEAT-19 依赖方向说明：OutboxDispatcher（补投方）复用本类派发面；本类对
 * OutboxDispatcher 只经令牌引用（OUTBOX_DISPATCHER_TOKEN，刻意不 import 其
 * 模块——循环依赖会让 TS 的 design:paramtypes 在模块求值序的不利侧拿到
 * undefined，Nest 解析报错；先例/机理见 task.service↔executor.service 的
 * forwardRef 注释）。**令牌不做构造器注入**（useFactory 别名互相等对方实体
 * 会在 DI graph 上成解析期环，Nest 挂死）——改经 ModuleRef 运行时懒取，
 * 首次用到 enqueue 才解析；令牌缺席按 null 降级（FEAT-07 原行为）。
 */
export const OUTBOX_DISPATCHER_TOKEN = Symbol("OUTBOX_DISPATCHER_TOKEN");

/**
 * C5: 时钟注入令牌（`@Optional`）。缺席 ⇒ `Date.now`。
 *
 * 存在的唯一理由是可测性：TTL 判定要能「把时间往前推 30s」而不真睡 30s，
 * 且不能让假定时器与 axios/DB 桩的微任务交互变成时序脆测。生产装配**不**
 * 提供该 provider。
 */
export const OUTBOUND_DISPATCHER_CLOCK = Symbol("OUTBOUND_DISPATCHER_CLOCK");

/** OutboxDispatcher 的结构最小面（本类消费的入口），避免 import 其模块。 */
export interface OutboxDispatcherLike {
  /**
   * 落一行 outbox（跨进程兜底）。返回**行 id**（落库失败/未启用时 null）——
   * 快速路径全成功后用它收口该行，避免补投扫描再投一遍。
   */
  enqueue(
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<string | null>;
  /**
   * 快速路径收口：把该行标记为已投递（`dispatchedAt`）。条件 UPDATE 保证
   * 「无活跃租约」才收口——补投扫描正在处理这一行时不抢（此时重复投递仍是
   * at-least-once 的既定语义）。可选：老实现缺席时退化为「照旧可能重复」。
   */
  markFastPathDelivered?(rowId: string): Promise<boolean>;
}

/**
 * 确定性投递失败判别（P1：避免 SSRF/4xx 被当 transient 退避 20 次 ≈100min）。
 *
 * 覆盖两类不可重试错误：
 * - SSRF 守卫拒绝（含无效 URL）：`deliverOnce` 抛
 *   `AppError(EVENT_OUTBOUND_SSRF_BLOCKED)`。⚠️ AppError 构造时把原型改成了
 *   `InternalServerErrorException.prototype`（status=500），故 `instanceof AppError`
 *   恒为 false——只能按 `errorCode` **自有属性**判别。
 * - 订阅方 4xx（400/401/403/404/409/410/422…）：请求本身不会被重试修好。
 *   408（请求超时）与 429（限流）保留为 transient，仍交 outbox 退避重试。
 */
export function isDeterministicDeliveryFailure(err: unknown): boolean {
  if (
    (err as { errorCode?: unknown } | null | undefined)?.errorCode ===
    ErrorCode.EVENT_OUTBOUND_SSRF_BLOCKED
  ) {
    return true;
  }
  const status = (err as { response?: { status?: unknown } } | null | undefined)
    ?.response?.status;
  return (
    typeof status === "number" &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    status !== 429
  );
}

/**
 * Aggregate outcome of one outbox redelivery pass.  A dead letter counts as
 * settled only when its persistence succeeded; persistence failures remain
 * explicitly visible to the outbox caller so the source row stays retryable.
 */
export interface DeliveryAggregate {
  targetCount: number;
  deliveredCount: number;
  /**
   * ARCH-31 #8 单次投递语义下本调用**不再产生**死信（终败死信由扫描器
   * 经 deadLetterToSubscribers 落运维面）——恒为 0，保留字段仅为扫描器
   * 聚合消费面的接口稳定。
   */
  deadLetteredCount: number;
  /**
   * 本轮因确定性失败（SSRF/无效 URL/订阅方 4xx）未投达的订阅数。
   * 仅在 >0 时出现，保持既有聚合返回形状稳定（多处 `toEqual` 精确断言）。
   * 扫描器据此立即终败该行，而不是把不可重试错误退避 20 次。
   */
  deterministicFailureCount?: number;
}

// ─── C5（P1，api-perf.md）: 订阅快照缓存 / 有界并发 / 单次派发预算 ──────────────

/**
 * 订阅快照缓存 TTL（毫秒）。
 *
 * 缓存值 =「**全部 enabled 订阅**的快照」。为什么这个键是安全的：`enabled`
 * 的每一次翻转都发生在 `EventSubscriptionService` 的写路径里（create /
 * update / remove），而那条路径现在就显式调 `invalidateCache()`（见
 * `event-subscription.service.ts` 的 `invalidateSubscriptionSnapshot()` 调用
 * 点）——TTL 只是「别的进程改了表」这种跨实例场景的兜底上界，不是正确性
 * 的唯一保证。单实例内禁用订阅后**下一次派发立刻不命中**（不需要等 TTL）。
 */
export const SUBSCRIPTION_SNAPSHOT_TTL_MS = 30_000;

/**
 * 单个事件的出站投递并发上限（信号量）。
 *
 * 扇出维度是「一个事件 × N 订阅」——订阅之间天然无序依赖，故并行正确；
 * 限的是**同时在飞的 POST 数**，防事件风暴时进程内并发 HTTP 无界膨胀
 * （api-perf.md C5 的原问题）。
 */
export const OUTBOUND_DELIVERY_CONCURRENCY = 8;

/**
 * 单次派发（一个事件 → N 订阅）的**墙钟总预算**（毫秒）。
 *
 * 超预算还没投完的订阅按失败处理——不重试、不进程内补偿，直接留给 outbox
 * 扫描器（保持 ARCH-31 #8 的「部分失败交扫描重试」语义）。单请求超时仍是
 * `OUTBOUND_TIMEOUT_MS`(10s)；总预算比它宽，只约束「订阅数 × 慢下游」的
 * 长尾，不替代单请求超时。
 */
export const OUTBOUND_DISPATCH_BUDGET_MS = 15_000;

/**
 * 可注入时钟（C5 测试用：TTL 到期不靠真 `setTimeout` 睡觉）。
 *
 * 生产路径恒用 `Date.now`；spec 提供 `{ now: () => fakeNow }` 即可精确推进
 * 缓存年龄，避免「等 30s 才过期」的慢测试或假定时器与网络桩的交互。
 */
export interface DispatcherClock {
  now(): number;
}

/** 生产默认时钟（`Date.now`）。 */
const SYSTEM_CLOCK: DispatcherClock = { now: () => Date.now() };

@Injectable()
export class OutboundEventDispatcher implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboundEventDispatcher.name);
  /** 在途重试 timer 句柄（模块销毁时统一 clearTimeout，优雅关闭）。 */
  private readonly busListeners: Array<
    [DomainEventName, (p: unknown) => unknown]
  > = [];
  /** outbox 兜底面懒解析缓存：undefined=未解析，null=缺席。 */
  private resolvedOutbox: OutboxDispatcherLike | null | undefined;

  // ─── C5: 订阅快照缓存（键固定为「enabled 订阅快照」，见 SUBSCRIPTION_SNAPSHOT_TTL_MS）──
  /** 缓存值：逐字等价于原 `createQueryBuilder("sub").addSelect("sub.secret")` 的行数组。 */
  private snapshot: EventSubscription[] | null = null;
  /** 快照写入时刻（clock.now()，毫秒）。 */
  private snapshotAt = 0;
  /** 在途读（single-flight）：并发事件共用同一次 DB 读，避免缓存击穿时 N 次全表读。 */
  private snapshotInFlight: Promise<EventSubscription[]> | null = null;
  /**
   * 失效代数：`invalidateCache()` 自增。在途读返回时若代数已变 ⇒ 丢弃结果
   * 不写缓存（否则一次早于失效发起的慢查询会把刚失效的旧快照又装回去，
   * 「禁用后立即生效」就被破坏）。
   */
  private snapshotEpoch = 0;
  /** 时钟（spec 可注入；构造器第 7 参数，`@Optional` 缺席即 Date.now）。 */
  private readonly clock: DispatcherClock;

  constructor(
    private readonly bus: DomainEventBus,
    private readonly subService: EventSubscriptionService,
    private readonly moduleRef: ModuleRef,
    private readonly config: ConfigService,
    @InjectRepository(EventSubscription)
    private readonly subRepo: Repository<EventSubscription>,
    @InjectRepository(EventSubscriptionDeadLetter)
    private readonly deadLetterRepo: Repository<EventSubscriptionDeadLetter>,
    @Optional()
    @Inject(OUTBOUND_DISPATCHER_CLOCK)
    clock?: DispatcherClock | null,
  ) {
    this.clock = clock ?? SYSTEM_CLOCK;
  }

  // ─── C5: 订阅快照缓存（命中零 DB 查询）─────────────────────────────────────

  /**
   * 取「全部 enabled 订阅」的快照：命中缓存零 DB 查询；未命中才整表读一次。
   *
   * 返回**原样**的 `EventSubscription[]`（id/url/eventTypes/consecutiveFailures
   * + 明文 `secret`）——调用方（dispatch / deliverToSubscribers /
   * deadLetterToSubscribers）的既有语义一字不变。
   *
   * ⚠️ 返回的数组与其中的对象**是缓存里的同一份引用**：调用方必须只读。
   * 现状三处调用方都只做 `filter` + 读字段（`deliverOnce` 只读 url/secret，
   * `recordDeliverySuccess` 只读 id/consecutiveFailures），没有一处回写。
   *
   * ## 为什么参数是「取数函数」而不是把查询搬进来
   *
   * 三处订阅查询的**取数列契约**（`addSelect("sub.secret")`）被
   * `event-subscription.credential-column.spec.ts` ② 按源码处数钉住
   * （`createQueryBuilder("sub")` 的处数 == `addSelect("sub.secret")` 的处数）。
   * 把三条查询合并成一条会让那条不变式失去对象——"这个文件里每条订阅快照
   * 查询都带明文 secret" 就不再能被静态检查看见。所以缓存只负责**去重执行**，
   * 不负责改写取列：每处调用点保留自己那条完整、可被审计的查询文本。
   *
   * ## 读失败
   * **不上抛**（由调用方维持各自原有语义：dispatch 记日志后 return；
   * deliverToSubscribers 抛 AppError 让 outbox 退避）。失败时**不写空缓存**
   * ——否则一次 DB 抖动会被缓存成「30s 内没有任何订阅」。
   *
   * 方法刻意**非 async**：未命中时直接把仓储的 Promise 交回调用方，await 的
   * 微任务拍数与改动前「直接 await getMany()」完全一致（既有用例按拍数断言，
   * 多余的一层 async 帧会让它们变成时序脆测）。
   */
  private loadEnabledSubscriptions(
    fetch: () => Promise<EventSubscription[]>,
  ): Promise<EventSubscription[]> {
    if (
      this.snapshot &&
      this.clock.now() - this.snapshotAt < SUBSCRIPTION_SNAPSHOT_TTL_MS
    ) {
      return Promise.resolve(this.snapshot);
    }
    // single-flight：缓存空窗期内的并发事件共用同一次读（否则事件风暴时
    // 「缓存未命中」本身又变成 N 次全表读——正是本次要消掉的那件事）。
    if (this.snapshotInFlight) return this.snapshotInFlight;
    const epoch = this.snapshotEpoch;
    const pending = fetch();
    this.snapshotInFlight = pending;
    // 缓存写入挂在**旁路**（不 await、不改返回值）：调用方 await 的仍是原始
    // 那条查询，拍数不变。`.then` 在本函数返回前注册 ⇒ 一定先于调用方的 await
    // 续体执行 ⇒ 调用方恢复时快照已就位。
    pending
      .then((rows) => {
        // 失效发生在本次读发起之后 ⇒ 结果可能已陈旧，丢弃不缓存（否则一次
        // 早于失效发起的慢查询会把刚失效的旧快照又装回去）。
        if (epoch === this.snapshotEpoch) {
          this.snapshot = rows;
          this.snapshotAt = this.clock.now();
        }
      })
      .catch(() => {
        // 失败不缓存；错误由调用方 await 的那个 promise 自行呈现。
      })
      .finally(() => {
        if (this.snapshotInFlight === pending) this.snapshotInFlight = null;
      });
    return pending;
  }

  /**
   * 作废订阅快照：下一次派发**重新读表**（不等 TTL）。
   *
   * 由 `EventSubscriptionService` 的写路径（create / update / remove）在落库
   * **之后**调用（经 {@link registerSubscriptionSnapshotInvalidator} 注册进来，
   * 见 event-subscription.service.ts 的注释：两服务同模块，service 单向 import
   * 本文件会成环，故走「service 侧模块级注册表 + dispatcher 注册回调」）。
   */
  invalidateCache(): void {
    this.snapshotEpoch += 1;
    this.snapshot = null;
    this.snapshotAt = 0;
    // 在途读不取消（它自己会看到 epoch 变化并丢弃结果），但不再复用它——
    // 下一次调用要发起**新**的读，否则「刚失效」会被旧的在途读填回旧值。
    this.snapshotInFlight = null;
  }

  /**
   * 运行时懒取 outbox 兜底面（见类头注释：构造器注入令牌会成解析期环）。
   * 经 ModuleRef 解析 OUTBOX_DISPATCHER_TOKEN（模块 useFactory 别名到真实
   * OutboxDispatcher）；令牌缺席/取不到时按 null 降级（FEAT-07 原行为）。
   */
  private getOutbox(): OutboxDispatcherLike | null {
    if (this.resolvedOutbox === undefined) {
      try {
        this.resolvedOutbox =
          this.moduleRef?.get<OutboxDispatcherLike>(OUTBOX_DISPATCHER_TOKEN, {
            strict: false,
          }) ?? null;
      } catch {
        this.resolvedOutbox = null;
      }
    }
    return this.resolvedOutbox;
  }

  onModuleInit(): void {
    // 幂等护栏：本实例经 OUTBOUND_DISPATCHER_TOKEN useFactory 别名后在同一
    // 模块的 provider 表里挂了两个 wrapper，Nest 生命周期迭代器对每个暴露
    // onModuleInit 的 wrapper 都会调一次——重复 init 会把总线监听器注册翻倍
    // （后果：每个出站事件被派发两次、outbox 行双写，test:arch31-outbox-dup
    // 真机实证）。二次 init 在此短路。
    if (this.busListeners.length > 0) return;
    // C5: 把 `invalidateCache` 注册进 service 侧注册表（写路径落库后调用）。
    // 方向是 service → dispatcher 的**回调**，不是 import：service 单向 import
    // 本文件会在模块求值期成环（TS design:paramtypes 在不利侧拿到 undefined，
    // 先例见本文件头 FEAT-19 注释）。注册表是模块级 Set ⇒ 多实例安全。
    registerSubscriptionSnapshotInvalidator(this);
    this.subscribe(DOMAIN_EVENTS.EXECUTION_COMPLETED);
    this.subscribe(DOMAIN_EVENTS.EXECUTION_FAILED);
    // 管理员 kill 终态：与 failed 同为 ExecutionTerminalEventPayload，经 dispatch()
    // 的 viaRelay 守卫去重（否则多副本双投）。此前只 emit 不订阅，emitKilledEvent
    // 载荷注释承诺的「FEAT-07 出站派发器可复用」从未兑现。
    this.subscribe(DOMAIN_EVENTS.EXECUTION_KILLED);
    // FEAT-07 补的发布点：executor.service 三路 OFFLINE 翻转 /
    // app-deployment.service 心跳确认 RUNNING 落库后 emit。总线同刻无发布点
    // 时订阅是纯 no-op，发布点补上即自动生效。
    this.subscribe(DOMAIN_EVENTS.EXECUTOR_OFFLINE);
    // NETOPT-G P1-6：executor.online 与 offline 同形对称，发布点刻意只在真实
    // 跃迁 emit（避免 30s 心跳打爆 outbox）；缺此订阅则它是无消费方的死事件。
    this.subscribe(DOMAIN_EVENTS.EXECUTOR_ONLINE);
    this.subscribe(DOMAIN_EVENTS.DEPLOYMENT_COMPLETED);
    // A2A P0-2：agent / orchestration 事件（目录见 event-subscription.util.ts）。
    // 少了这四行，SUBSCRIBABLE_EVENTS 里新增的名字就是**死事件**——订阅方能建
    // 订阅、CRUD 也会通过校验，但派发器根本没在总线挂监听，永远不发一条。
    // 事件量最大的是 node.run.completed（高并发图下每节点一条）：不为它开新队列，
    // 一律走下面同一条 dispatch → outbox → 逐订阅兜底链路，上限由
    // MAX_EVENT_SUBSCRIPTIONS 与扫描器的租约/attempts 机制收口。
    this.subscribe(DOMAIN_EVENTS.AGENT_SESSION_FINISHED);
    this.subscribe(DOMAIN_EVENTS.AGENT_SESSION_ESCALATED);
    this.subscribe(DOMAIN_EVENTS.ORCH_NODE_RUN_COMPLETED);
    this.subscribe(DOMAIN_EVENTS.ORCH_RUN_FINISHED);
    // W3-7（R39 残余）：gate / merge / script-sop 三条发布点。少了这三行，
    // 目录里新增的名字同样是死事件——订阅方能建订阅、校验通过，但派发器没挂监听。
    this.subscribe(DOMAIN_EVENTS.ORCH_GATE_DECIDED);
    this.subscribe(DOMAIN_EVENTS.ORCH_MERGE_DECIDED);
    this.subscribe(DOMAIN_EVENTS.ORCH_TASK_COMPLETED);
  }

  onModuleDestroy(): void {
    unregisterSubscriptionSnapshotInvalidator(this);
    this.invalidateCache();
    for (const [event, listener] of this.busListeners) {
      this.bus.off(event, listener);
    }
    this.busListeners.length = 0;
  }

  private subscribe(eventName: DomainEventName): void {
    const listener = (payload: unknown): void => {
      // dispatchAsync 内部全程兜底（逐订阅 try/catch），此处再包一层保险丝。
      try {
        this.dispatch(eventName, payload);
      } catch (err: unknown) {
        this.logger.error(
          `Outbound dispatch setup for "${eventName}" failed (fail-open): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    };
    this.bus.on(eventName, listener);
    this.busListeners.push([eventName, listener]);
  }

  /** 事件入口：落 outbox（跨进程兜底）→ 快照匹配订阅 → 每订阅独立派发（含重试）。 */
  private async dispatch(
    eventName: DomainEventName,
    raw: unknown,
  ): Promise<void> {
    // 第四轮审计（A3）: 跨实例 relay 补发的载荷跳过——outbox 行与首投在起源
    // 实例本地 emit 时已执行，多副本下不跳过 = 双份 webhook（viaRelay 契约见
    // execution-events-relay.service.ts）。
    if ((raw as { viaRelay?: boolean } | null)?.viaRelay) return;
    if (!(SUBSCRIBABLE_EVENTS as readonly string[]).includes(eventName)) return;
    const occurredAt = new Date().toISOString();
    // R183：**事件级幂等键**，在**投递之前**生成一次，并**写进 payload**。
    //
    // ## 为什么写进 payload（而不是只放 HTTP 头 / 只放签名原文）
    // 出站是 at-least-once：快速路径 + outbox 补投、租约超时重投、部分失败重试 ——
    // 同一事件会被投多次。而此前信封里**没有任何稳定去重字段**：`occurredAt` 是
    // **每次投递重新生成**的 ⇒ 订阅方无法区分「重复投递」与「新事件」。
    //
    // 把 id 放进 payload 有三个好处：
    // ① outbox 落库存的是**同一个 payload** ⇒ 补投路径
    //    （`deliverToSubscribers(row.eventType, row.payload)`）**自动**带上同一个 id，
    //    **不需要**再给投递链加参数（改动面最小、不会漏传）；
    // ② HTTP 头与信封体**同源**（都从 payload 读）⇒ 不会出现两者不一致；
    // ③ 旧订阅方忽略未知字段即可（向后兼容）。
    const deliveryId = `${eventName}:${randomUUID()}`;
    const payload = buildEventPayload(
      eventName,
      (raw ?? {}) as Record<string, unknown>,
      occurredAt,
      deliveryId,
    );
    // FEAT-19: 先落 outbox 再走内存快速路径——落库成功即事件"已接收"，
    // 进程重启后由 OutboxDispatcher 扫描补投（at-least-once；落库失败仅记
    // 日志 fail-open，快速路径照常）。
    //
    // 收口（本轮）：快速路径**全部订阅都投递成功**时，把 outbox 行标记为已
    // 投递——否则补投扫描必然再投一遍（不是"可能重复"，而是**每次成功事件都
    // 重复投一次**，订阅方平白承担双倍流量）。部分失败/死信时**不收口**：
    // 这一行必须留给扫描重试，代价是已成功的订阅会再收一次（at-least-once
    // 的既定语义，订阅方仍需幂等）。收口本身是旁路 best-effort，失败只记日志。
    const outbox = this.getOutbox();
    let outboxRowId: string | null = null;
    if (outbox) {
      outboxRowId = await outbox.enqueue(
        eventName,
        payload as unknown as Record<string, unknown>,
      );
    }
    let subs: EventSubscription[];
    try {
      // C5: 走「enabled 订阅快照」缓存（命中零 DB 查询；未命中才整表读一次）。
      //
      // `secret` 是 `select: false` 列（entity:57）⇒ **必须显式 addSelect**。
      //
      // 漏了会怎样（**实测**，不是推测）：`sub.secret` 是 `undefined`
      // ⇒ `createHmac("sha256", undefined)` **抛 `ERR_INVALID_ARG_TYPE`**
      // ⇒ 该次派发**整体失败**（不是「算出错误签名」）。
      // ⚠ 但**失败的表现形式仍难定位**：平台侧只看到「投递失败 / 接收方拒绝」，
      // 下游看到的是验签不通过——**没人看到那个 TypeError**（它被投递失败包住了）。
      // ⇒ 所以「显式 addSelect」这件事必须**在代码里写出来**，不能靠运行时兜底。
      //
      // 用 QueryBuilder（不是 `find({select})`）的理由：`addSelect` 是**默认全列 +
      // 额外带出这一列**，而 `find({select})` 是**只选列里写的那几个**——这里
      // 需要 id/url/eventTypes/consecutiveFailures 同时在场（recordDeliverySuccess
      // 要 consecutiveFailures），逐列列举反而更易漏。
      subs = await this.loadEnabledSubscriptions(() =>
        this.subRepo
          .createQueryBuilder("sub")
          .addSelect("sub.secret")
          .where("sub.enabled = true")
          .getMany(),
      );
    } catch (err: unknown) {
      // 订阅表读失败：出站是旁路，fail-open 吞掉（总线已是 fail-open，双保险）。
      // ⚠️ 失败**不写缓存**（loadEnabledSubscriptions 里保证），下一次事件重试读表。
      this.logger.error(
        `Outbound dispatch "${eventName}": failed to load subscriptions (skip): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return;
    }
    const targets = subs.filter((s) =>
      subscriptionMatches(s.eventTypes, eventName, s.filter, payload),
    );
    if (targets.length === 0) return;
    this.logger.log(
      `Outbound event "${eventName}" → ${targets.length} subscription(s)`,
    );
    // ARCH-31 #8：首投一次，不进程内重试——失败即交棒 outbox 扫描器
    // （重试/退避/死信的单一事实源，跨进程崩溃安全）。
    // C5: Promise.all 全量并行 → 有界并发（信号量上限 8）+ 单次派发总预算。
    const { deliveredCount } = await this.deliverToTargets(
      targets,
      eventName,
      payload,
    );
    // 全部订阅都投递成功才收口 outbox 行（部分失败必须留给扫描重试）
    if (outboxRowId && deliveredCount === targets.length) {
      try {
        await outbox?.markFastPathDelivered?.(outboxRowId);
      } catch (err: unknown) {
        this.logger.warn(
          `Outbox fast-path settle failed for row ${outboxRowId} (scan will redeliver): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    } else {
      this.logger.warn(
        `Outbound event "${eventName}": ${targets.length - deliveredCount}/${
          targets.length
        } delivery failed on fast path — outbox scanner owns retries`,
      );
    }
  }

  /**
   * C5: 一个事件 → N 订阅的**有界并发**投递（信号量上限
   * {@link OUTBOUND_DELIVERY_CONCURRENCY}）+ 单次派发**总预算**
   * {@link OUTBOUND_DISPATCH_BUDGET_MS}。
   *
   * ## 为什么扇出维度可以并行
   * 并发单元是「一个事件 × 一个订阅」——订阅之间没有任何次序依赖（各自独立
   * 的 url/secret/失败统计），所以并行是天然正确的。这一点与「同一订阅内的
   * 事件顺序」无关：该顺序由调用时序决定（一个事件一次 dispatch，事件之间
   * 本就并发），本次改动**没有**引入「同一订阅的多次投递被重排」的新语义。
   *
   * ## 预算语义
   * 超过总预算仍未完成的订阅：**不再等待**，按失败计入（`delivered=false`）
   * ⇒ 该 outbox 行不收口 ⇒ 由扫描器重试（ARCH-31 #8 的「部分失败留给扫描
   * 重试」原语义，逐字保留）。在飞请求不主动 abort：单请求自身有
   * `OUTBOUND_TIMEOUT_MS`(10s) 上限，让它自然结束即可；abort 会把
   * 「已发出、可能已被订阅方处理」的请求变成不确定态，反而更难对账。
   */
  private async deliverToTargets(
    targets: EventSubscription[],
    eventName: string,
    payload: ReturnType<typeof buildEventPayload>,
  ): Promise<{
    deliveredCount: number;
    budgetExceeded: number;
    deterministicFailureCount: number;
  }> {
    const outcomes = new Array<boolean>(targets.length).fill(false);
    const settled = new Array<boolean>(targets.length).fill(false);
    let deterministicFailureCount = 0;
    let cursor = 0;
    let completed = 0;
    let budgetExceeded = 0;
    let resolveAll: () => void = () => undefined;
    const allDone = new Promise<void>((resolve) => {
      resolveAll = resolve;
    });
    const workerCount = Math.min(OUTBOUND_DELIVERY_CONCURRENCY, targets.length);
    for (let i = 0; i < workerCount; i += 1) {
      void (async () => {
        while (cursor < targets.length) {
          const idx = cursor;
          cursor += 1;
          const result = await this.deliverOnceAndRecord(
            targets[idx],
            eventName,
            payload,
          );
          outcomes[idx] = result.ok;
          if (result.deterministic) deterministicFailureCount += 1;
          settled[idx] = true;
          completed += 1;
          if (completed === targets.length) resolveAll();
        }
      })();
    }
    // 预算计时器 unref：不因一个待判定的派发预算而拖住进程退出（优雅关闭
    // 由 onModuleDestroy 负责；这里只是「谁先到」的竞速闸）。
    let budgetTimer: NodeJS.Timeout | null = null;
    const budgetHit = new Promise<"budget">((resolve) => {
      budgetTimer = setTimeout(
        () => resolve("budget"),
        OUTBOUND_DISPATCH_BUDGET_MS,
      );
      budgetTimer.unref?.();
    });
    try {
      await Promise.race([allDone, budgetHit]);
    } finally {
      if (budgetTimer) clearTimeout(budgetTimer);
    }
    // 预算耗尽时把**未落定**的订阅记为失败：它们的 outcomes 保持 false，
    // 于是「全部成功才收口 outbox 行」的既有判断自然不成立 ⇒ 该行留给扫描器重试。
    for (let i = 0; i < targets.length; i += 1) {
      if (!settled[i]) budgetExceeded += 1;
    }
    if (budgetExceeded > 0) {
      this.logger.warn(
        `Outbound event "${eventName}": dispatch budget ${OUTBOUND_DISPATCH_BUDGET_MS}ms exceeded — ` +
          `${budgetExceeded}/${targets.length} subscription(s) unresolved, leaving them to the outbox scanner`,
      );
    }
    return {
      deliveredCount: outcomes.filter(Boolean).length,
      budgetExceeded,
      deterministicFailureCount,
    };
  }

  /** 首投一次 + 成功统计；失败吞掉交调用方聚合（重试归 outbox 扫描器）。 */
  private async deliverOnceAndRecord(
    sub: EventSubscription,
    eventName: string,
    payload: ReturnType<typeof buildEventPayload>,
  ): Promise<{ ok: boolean; deterministic: boolean }> {
    try {
      // 只把 deliverOnce 的失败计入投递结果：safeRecordSuccess 内部已 fail-open，
      // 它的 DB 抖动是 transient 统计问题，不得被误标成确定性投递失败（P1）。
      await this.deliverOnce(sub, eventName, payload);
    } catch (err: unknown) {
      const deterministic = isDeterministicDeliveryFailure(err);
      this.logger.warn(
        `Outbound delivery failed for subscription ${sub.id} (${eventName})${
          deterministic ? " [deterministic — not retryable]" : ""
        }: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { ok: false, deterministic };
    }
    await this.safeRecordSuccess(sub);
    return { ok: true, deterministic: false };
  }

  /** 单次投递：SSRF 复核（订阅 url 可能被并发 PATCH，出站前再验一次）→ 签名 POST。 */
  private async deliverOnce(
    sub: EventSubscription,
    eventName: string,
    payload: ReturnType<typeof buildEventPayload>,
  ): Promise<void> {
    let pinned: PinnedHttpTarget;
    try {
      // ARCH-31（2026-09-13）: 出站前 SSRF 复核带私网豁免开关（与订阅创建/
      // 更新校验同源 eventWebhook.allowPrivateNetwork——开关关闭时内网 url
      // 在创建面就会被拒，此处兜底并发 PATCH 进来的内网地址）。
      // F-3（SEC-NEW）: 复核同时把目标 pin 到校验通过的 IP（Host/SNI 保留），
      // 关闭 DNS rebinding 窗口。
      pinned = await assertAndPinHttpUrl(sub.url, {
        allowPrivateNetwork:
          this.config.get<boolean>("eventWebhook.allowPrivateNetwork") === true,
      });
    } catch (err: unknown) {
      // 订阅 url 被 SSRF 拒：确定性失败，重试无意义，直接终败。
      throw new AppError(ErrorCode.EVENT_OUTBOUND_SSRF_BLOCKED, {
        message: err instanceof Error ? err.message : String(err),
      });
    }
    const body = JSON.stringify(payload);
    const timestamp = Date.now().toString();
    const signature =
      "sha256=" +
      createHmac("sha256", sub.secret)
        .update(
          Buffer.concat([
            Buffer.from(`${timestamp}.`),
            Buffer.from(body, "utf8"),
          ]),
        )
        .digest("hex");
    const pinCfg = pinnedAxiosConfig(pinned);
    // 原始 URL 原样传给 axios（new URL 归一化会加尾部斜杠，破坏订阅方 URL 的
    // 字节级契约）；pin 由 pinCfg 的 agent.lookup 完成。
    await axios.post(sub.url, body, {
      timeout: OUTBOUND_TIMEOUT_MS,
      // 与 notification WebhookChannel 同纪律：禁 3xx 跟随——首跳是唯一经
      // SSRF 校验的地址，302 可把请求重定向到内网/元数据端点。
      maxRedirects: 0,
      headers: {
        "Content-Type": "application/json",
        "X-AutoCodeFlow-Event": eventName,
        // R183：**事件级幂等键**（与信封体 `deliveryId` **同值**）。
        // 放头里是为了让订阅方**不必先解 body** 就能做去重（网关/中间件常在这一层
        // 就丢弃重复）；与 body 同源（都从 payload 读）⇒ 不可能不一致。
        // ⚠️ 只在**拿到稳定 id** 时才发（outbox 不可用的降级路径没有）——
        // 发一个每次新生成的值比不发更糟：订阅方会以为可去重而**永远去不了重**。
        ...(payload.deliveryId
          ? { "X-AutoCodeFlow-Delivery": payload.deliveryId }
          : {}),
        // PK-14: 载荷 schema 主版本（与信封体 schemaVersion 同值），订阅方
        // 据此在 HTTP 头层快速识别载荷形状演进，无需先解 body。
        "X-AutoCodeFlow-Event-Version": String(
          payload.schemaVersion ?? EVENT_SCHEMA_VERSION,
        ),
        "X-AutoCodeFlow-Timestamp": timestamp,
        "X-Hub-Signature-256": signature,
      },
      ...pinCfg,
      // axios 接收 string body 时按原样发送，避免二次序列化差异破坏签名。
      transformRequest: [(data) => data],
    });
  }

  private async safeRecordSuccess(sub: EventSubscription): Promise<void> {
    try {
      await this.subService.recordDeliverySuccess(sub);
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to reset failure stats for subscription ${sub.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  // ─── FEAT-19: outbox 补投复用的派发面 ──────────────────────────────────────

  /**
   * 给定事件与完整出站信封，对当前 enabled 订阅中匹配该事件的每一订阅执行
   * **单次**派发（签名/SSRF 复核/超时纪律与快速路径同源）。
   *
   * OutboxDispatcher 扫描补投时调用（ARCH-31 #8：重试节奏由扫描器的
   * 租约 + attempts 机制统一持有，本方法不再做进程内退避/死信）。失败不
   * 外抛、计入 deliveredCount 缺口——由 outbox 侧行退避重试；终败死信
   * 由扫描器经 deadLetterToSubscribers 落运维面。本方法拒绝（reject）仅当
   * 订阅快照读取失败（DB 抖动等），由 outbox 侧行退避重试。
   */
  async deliverToSubscribers(
    eventName: string,
    payload: ReturnType<typeof buildEventPayload>,
  ): Promise<DeliveryAggregate> {
    let subs: EventSubscription[];
    try {
      // 同 dispatch()：走「enabled 订阅快照」缓存（命中零 DB 查询）。secret 是
      // `select: false` 列，必须显式 addSelect，否则补投路径的签名全失效
      // （详见 dispatch() 处逐字注释）。
      subs = await this.loadEnabledSubscriptions(() =>
        this.subRepo
          .createQueryBuilder("sub")
          .addSelect("sub.secret")
          .where("sub.enabled = true")
          .getMany(),
      );
    } catch (err: unknown) {
      throw new AppError(ErrorCode.EVENT_OUTBOUND_SUBSCRIPTIONS_LOAD_FAILED, {
        eventName,
        message: err instanceof Error ? err.message : String(err),
      });
    }
    const targets = subs.filter((s) =>
      subscriptionMatches(s.eventTypes, eventName, s.filter, payload),
    );
    if (targets.length === 0) {
      return { targetCount: 0, deliveredCount: 0, deadLetteredCount: 0 };
    }
    // C5: 与快速路径同款有界并发 + 总预算（补投不再一次性打满下游）。
    const { deliveredCount, deterministicFailureCount } =
      await this.deliverToTargets(targets, eventName, payload);
    return {
      targetCount: targets.length,
      deliveredCount,
      deadLetteredCount: 0,
      // 仅确定性失败时附带：保持既有聚合形状稳定（多处 `toEqual` 精确断言）。
      ...(deterministicFailureCount > 0 ? { deterministicFailureCount } : {}),
    };
  }

  /**
   * 终败死信落运维面（OutboxDispatcher 扫描在行终态时调用，ARCH-31 #8）：
   * 对当前匹配该事件的每个 enabled 订阅写一条 event_subscription_dead_letters
   * （运维死信列表 + 手动重放的数据源）并累计失败统计。逐订阅 fail-open：
   * 单条失败只记日志，不影响其他订阅与行终态（独立 outbox 死信已由扫描器
   * 先行落库归档）。
   */
  async deadLetterToSubscribers(
    eventName: string,
    payload: ReturnType<typeof buildEventPayload>,
    error: string,
    attempts: number,
  ): Promise<{ targetCount: number; deadLetteredCount: number }> {
    let subs: EventSubscription[];
    try {
      // 同 dispatch()：走「enabled 订阅快照」缓存（命中零 DB 查询）。
      // 这条路径**不签名**（只落死信 + 累计失败统计），但 secret 仍被显式带出：
      // 保持三处订阅查询的取数列**完全一致**，避免「哪条路径带 secret、哪条不带」
      // 这种靠记忆的差异——将来若有人给本路径加上重签名，secret 已在手上。
      subs = await this.loadEnabledSubscriptions(() =>
        this.subRepo
          .createQueryBuilder("sub")
          .addSelect("sub.secret")
          .where("sub.enabled = true")
          .getMany(),
      );
    } catch (err: unknown) {
      this.logger.error(
        `Terminal dead-letter "${eventName}": failed to load subscriptions (operator surface missed): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { targetCount: 0, deadLetteredCount: 0 };
    }
    const targets = subs.filter((s) =>
      subscriptionMatches(s.eventTypes, eventName, s.filter, payload),
    );
    if (targets.length === 0) {
      return { targetCount: 0, deadLetteredCount: 0 };
    }
    // ── R7 · task-31②：批量 insert + 一条聚合失败计数 ──────────────────────
    //
    // 旧实现逐订阅 `save(create(...))` + `recordDeliveryFailure(...)` ⇒ W 个订阅
    // 2W 条语句（终败路径上的扇出放大）。现改为：
    //   ① 整批 `insert(rows)`（单条多值 INSERT；>500 按 chunk，先例
    //      `recordCancelledDependentExecutions`）；`save(create())` 与 `insert()`
    //      都走同一条 InsertQueryBuilder：`@PrimaryGeneratedColumn("uuid")` 的 id
    //      都在客户端生成、`@CreateDateColumn` 都靠库端 DEFAULT now() ⇒ 落库行逐字
    //      相同（该等价性已有同仓先例注释，见 task.service.ts 的 G2 批量建行）。
    //   ② 一次 `recordDeliveryFailures(ids, error)`（单条 UPDATE，逐行原子 +1）。
    //
    // 逐订阅 fail-open 的保留：任何 chunk 失败都**降级回逐行 insert**（失败路径才付
    // W 条语句，成功路径恒为 1 条）；计数更新失败也降级回逐订阅
    // `recordDeliveryFailure`，单条失败只记日志、不影响其他订阅。
    //
    // 如实登记的不等价点：
    // · 成功路径的原子性从「逐行」变成「逐 chunk」——一条坏行会让该 chunk 的其余
    //   死信一起失败（随后逐行回退把它们逐条补上，最终落库集合与旧实现相同，
    //   只是多了一轮失败日志）；`deadLetteredCount` 仍按「真正落库的行数」计。
    // · 同批死信的 `createdAt` 由库端 now() 在同一语句里填充 ⇒ 时间戳相同（旧实现
    //   逐行 now() 相差微秒级）。死信列表按 createdAt DESC 展示同一事件的多条记录，
    //   并列顺序无业务含义。
    const CHUNK = 500;
    const rows = targets.map((sub) =>
      this.deadLetterRepo.create({
        subscriptionId: sub.id,
        eventType: eventName,
        payload: payload as unknown as Record<string, unknown>,
        error: error.slice(0, 1024),
        attempts,
      }),
    );
    let deadLettered = 0;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK);
      try {
        await this.deadLetterRepo.insert(chunk);
        deadLettered += chunk.length;
      } catch (err: unknown) {
        this.logger.error(
          `Failed to persist ${chunk.length} dead letter row(s) for "${eventName}" as one batch; falling back to per-subscription writes: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        for (const row of chunk) {
          try {
            // 单行 insert（不是 save）：创建路径、无前置状态可覆盖，且
            // `save(<整行变量>)` 会命中 ADR-026 判据 D（整行回写基线）。
            await this.deadLetterRepo.insert([row]);
            deadLettered += 1;
          } catch (rowErr: unknown) {
            this.logger.error(
              `Failed to persist dead letter for subscription ${row.subscriptionId}: ${
                rowErr instanceof Error ? rowErr.message : String(rowErr)
              }`,
            );
          }
        }
      }
    }
    try {
      await this.subService.recordDeliveryFailures(
        targets.map((sub) => sub.id),
        error.slice(0, 1024),
      );
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to update failure stats for ${targets.length} subscription(s) as one batch; falling back to per-subscription updates: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      for (const sub of targets) {
        try {
          await this.subService.recordDeliveryFailure(
            sub,
            error.slice(0, 1024),
          );
        } catch (rowErr: unknown) {
          this.logger.warn(
            `Failed to update failure stats for subscription ${sub.id}: ${
              rowErr instanceof Error ? rowErr.message : String(rowErr)
            }`,
          );
        }
      }
    }
    return { targetCount: targets.length, deadLetteredCount: deadLettered };
  }

  // ─── replay（controller 经 service 校验属主后调用）──────────────────────────
  /**
   * 手动重放一行死信：以订阅当前 url/secret 重新签名派发**一次**（不自动重试
   * ——人工动作，失败原因直接返回给调用方）。成功返回 true；失败返回错误
   * 文本且死信保留（供再次重放）。
   */
  async replayDeadLetter(
    subscription: EventSubscription,
    deadLetter: EventSubscriptionDeadLetter,
  ): Promise<{ ok: boolean; error?: string }> {
    const payload = deadLetter.payload as unknown as ReturnType<
      typeof buildEventPayload
    >;
    try {
      await this.deliverOnce(subscription, deadLetter.eventType, payload);
    } catch (err: unknown) {
      const error = (err instanceof Error ? err.message : String(err)).slice(
        0,
        1024,
      );
      await this.subService
        .recordDeliveryFailure(subscription, error)
        .catch((): undefined => undefined);
      return { ok: false, error };
    }
    try {
      await this.subService.recordDeliverySuccess(subscription);
    } catch {
      /* stats best-effort */
    }
    await this.subService.deleteDeadLetter(deadLetter.id);
    return { ok: true };
  }
}
