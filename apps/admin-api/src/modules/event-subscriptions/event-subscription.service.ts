import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { ConfigService } from "@nestjs/config";
import { IsNull, Repository } from "typeorm";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { createHash } from "node:crypto";
// D3-B-P1-3: webhook 订阅改向审计落证（@Optional 同 application.service——
// 既有单测装配未提供时降级为仅日志）。
import { AuditService } from "../audit/audit.service";
import { assertSafeHttpUrl } from "../../common/utils/safe-http.util";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
// A2-B: 属主校验的运行时证据落点
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import { EventSubscription } from "./entities/event-subscription.entity";
import { EventSubscriptionDeadLetter } from "./entities/event-subscription-dead-letter.entity";
import {
  CreateEventSubscriptionDto,
  UpdateEventSubscriptionDto,
} from "./dto/event-subscription.dto";
import {
  generateSubscriptionSecret,
  isSubscribableEvent,
  MAX_EVENT_SUBSCRIPTIONS,
  SECRET_MASK,
  validateEventFilter,
} from "./event-subscription.util";
// LANG-ERR-01: 用户可见报错改为稳定错误码（文案由前端按用户语言渲染）。
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";

/**
 * C5（api-perf.md P1）: 订阅快照缓存的**失效通道**。
 *
 * ## 为什么是「模块级注册表 + 回调」而不是构造器注入 dispatcher
 *
 * 两个服务在同一个 Nest 模块（`event-subscription.module.ts`），而
 * dispatcher 本来就构造器注入本 service（`subService.recordDeliverySuccess` /
 * `recordDeliveryFailure`）。若本 service 再反向构造器注入 dispatcher：
 *   · TS 层就是 `import` 环——`design:paramtypes` 在模块求值序的不利侧会拿到
 *     `undefined`，Nest 解析期报错（机理与先例逐字见
 *     outbound-event-dispatcher.service.ts 类头 FEAT-19 注释）；
 *   · Nest 层即使改 `forwardRef` 也是解析期环，代码库已明确否定这条路
 *     （outbox ↔ outbound 两个令牌别名就是为此改走 ModuleRef 懒取的）。
 *
 * 所以方向做成**单向**：本文件不 import dispatcher 的任何符号；dispatcher 在
 * `onModuleInit` 里把自己注册进来，`onModuleDestroy` 里注销。写路径只对着
 * 这个 Set 广播「快照失效了」，**不关心**有没有人注册（单测里 dispatcher
 * 缺席 ⇒ 跳过，语义等价于「没有缓存要失效」）。
 *
 * 注册表是模块级的（不是实例字段）：同一进程可能装配多个 dispatcher 实例
 * （Nest testing module 一个、真机一个；测试里还会反复重建）——用实例字段
 * 会让「最后一个赢」，前一个实例的缓存永远不被失效。
 */
export interface SubscriptionSnapshotInvalidator {
  invalidateCache(): void;
}

const snapshotInvalidators = new Set<SubscriptionSnapshotInvalidator>();

/** dispatcher 在 onModuleInit 注册（幂等：Set 去重）。 */
export function registerSubscriptionSnapshotInvalidator(
  invalidator: SubscriptionSnapshotInvalidator,
): void {
  snapshotInvalidators.add(invalidator);
}

/** dispatcher 在 onModuleDestroy 注销（幂等）。 */
export function unregisterSubscriptionSnapshotInvalidator(
  invalidator: SubscriptionSnapshotInvalidator,
): void {
  snapshotInvalidators.delete(invalidator);
}

/**
 * 广播「enabled 订阅快照已变更」。**写路径落库之后**调用。
 *
 * 语义要求（任务书）：禁用订阅后**下一次派发立即不命中**，不得等 TTL——
 * 这就是本函数存在的理由，不是优化项。
 *
 * 逐实例兜底：某个 invalidator 抛错不影响其它实例，也不影响写路径本身
 * （缓存失效最多退化回 TTL 上界，绝不因为缓存问题让 CRUD 失败）。
 */
function invalidateSubscriptionSnapshots(reason: string): void {
  for (const invalidator of snapshotInvalidators) {
    try {
      invalidator.invalidateCache();
    } catch (err: unknown) {
      // 不抛：写路径已落库，快照失效失败只会退化成「最多 TTL 后生效」。
      // 用 console 之外的既有 Logger 实例代价太高（模块级函数无 DI），故
      // 由调用方把 reason 带进日志不一定到达——这里保持静默兜底，靠调用点
      // 的 logger 记录写路径本身的结果。
      void err;
      void reason;
    }
  }
}

/** 单次一键批量重放最多处理的死信条数（按最新在前）。 */
export const MAX_BATCH_REPLAY_DEAD_LETTERS = 50;

/**
 * FEAT-07: 出站事件订阅 CRUD。
 *
 * 鉴权模型（与平台既有「ADMIN 写面 + 属主可见」形态对齐）：
 * - 建订阅：任何已登录用户可建（userId 记创建者）；非 ADMIN 传 userId=false
 *   归一为自己；ADMIN 可建系统级订阅（userId=null，全体管理员可见可管）。
 * - 列表：ADMIN 看全部；普通用户只看自己的（含系统级，便于排障）。
 * - 单条/更新/删除/死信：ADMIN 或属主（userId 命中）。
 * - secret 永不出读端点（固定占位符）；create 响应一次性回显明文（若用户
 *   未自带 secret）——与「secret 只在创建时可见」的平台惯例一致。
 */
@Injectable()
export class EventSubscriptionService {
  private readonly logger = new Logger(EventSubscriptionService.name);

  constructor(
    @InjectRepository(EventSubscription)
    private readonly subRepo: Repository<EventSubscription>,
    @InjectRepository(EventSubscriptionDeadLetter)
    private readonly deadLetterRepo: Repository<EventSubscriptionDeadLetter>,
    private readonly config: ConfigService,
    // D3-B-P1-3: 审计落证（@Optional 同上——存量 spec 未提供时降级）。
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * ARCH-31（2026-09-13）: SSRF 私网豁免开关（创建/更新校验与出站复核共用）。
   * 默认 false = 既有姿态零变化；true 放行 loopback/restricted/private-lan，
   * link-local 云元数据恒拒（语义见 assertSafeHttpUrl opts 注记）。
   */
  private ssrfOpts(): { allowPrivateNetwork: boolean } {
    return {
      allowPrivateNetwork:
        this.config.get<boolean>("eventWebhook.allowPrivateNetwork") === true,
    };
  }

  private isAdmin(user: AuthUser): boolean {
    return user.role === "admin";
  }

  /** D3-B-P1-3: URL 哈希（不落明文 webhook URL，仅落 SHA-256 前 12 字符用于改向比对）。 */
  private urlHash(url: string): string {
    return createHash("sha256").update(url).digest("hex").slice(0, 12);
  }

  /** D3-B-P1-3: best-effort 审计落证（fail-open，审计故障不阻断主链）。 */
  private async writeAudit(payload: {
    user: AuthUser;
    action: string;
    resourceId: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: payload.user.id,
        username: payload.user.username,
        action: payload.action,
        resource: "event_subscription",
        resourceId: payload.resourceId,
        detail: payload.detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${payload.action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /** ADMIN/属主校验；不命中抛 403（防订阅 id 枚举语义与 404 混淆）。 */
  private assertCanManage(sub: EventSubscription, user: AuthUser): void {
    // A2-B: 先落证再判定（同 task/application 的属主守卫）。
    recordOwnershipAssertion("event-subscription", "write");
    if (this.isAdmin(user)) return;
    if (sub.userId !== null && sub.userId === user.id) return;
    throw new AppError(ErrorCode.EVENT_SUBSCRIPTION_NOT_OWNER);
  }

  /**
   * O-2（SEC-NEW）: EVENT_WEBHOOK_ALLOW_PRIVATE_NETWORK=true 时，任何登录用户
   * 都能让平台向内网 endpoint 发签名 webhook（内网盲探/信息泄露面）。开启该
   * 开关即选择「webhook 可达内网」，故创建/更新订阅收窄为仅 ADMIN 可写——
   * 普通用户仍可读（列表/详情），私网开关的信任半径收回到管理员。
   */
  private assertPrivateNetworkWriteAllowed(user: AuthUser): void {
    if (
      this.config.get<boolean>("eventWebhook.allowPrivateNetwork") === true &&
      !this.isAdmin(user)
    ) {
      throw new AppError(
        ErrorCode.EVENT_SUBSCRIPTION_PRIVATE_NETWORK_REQUIRES_ADMIN,
      );
    }
  }

  /**
   * C5: 写路径落库后的快照失效钩子。
   *
   * 任何改动「哪些订阅 enabled / 它们的 url / secret / eventTypes」的写操作
   * 都必须调它——否则派发侧会继续用最长 TTL(30s) 的旧快照：典型症状是
   * 「管理员禁用了订阅，webhook 还在发」。create / update / remove 是当前
   * **全部**写路径（secret 轮换与 eventTypes 改集走同一个 update）。
   */
  private invalidateDispatcherSnapshot(reason: string): void {
    invalidateSubscriptionSnapshots(reason);
  }

  async create(
    dto: CreateEventSubscriptionDto,
    user: AuthUser,
  ): Promise<{ subscription: EventSubscription; generatedSecret?: string }> {
    this.assertPrivateNetworkWriteAllowed(user);
    // SSRF 深校验（DNS 解析逐地址拒内网）——形状校验已在 DTO 层完成。
    await assertSafeHttpUrl(dto.url, this.ssrfOpts());

    const count = await this.subRepo.count();
    if (count >= MAX_EVENT_SUBSCRIPTIONS) {
      throw new AppError(ErrorCode.EVENT_SUBSCRIPTION_TOO_MANY, {
        max: MAX_EVENT_SUBSCRIPTIONS,
      });
    }

    // 事件名最终防线：DTO @IsIn 已挡，这里兜底（service 可被绕过 controller 调）。
    for (const t of dto.eventTypes) {
      if (!isSubscribableEvent(t)) {
        throw new AppError(ErrorCode.EVENT_SUBSCRIPTION_EVENT_TYPE_UNKNOWN, {
          eventType: t,
        });
      }
    }

    let secret = dto.secret;
    let generatedSecret: string | undefined;
    if (!secret) {
      generatedSecret = generateSubscriptionSecret();
      secret = generatedSecret;
    }
    // W16-5：写入前做完整 DSL 校验（白名单 / 上限），非法抛 EVENT_FILTER_INVALID。
    const filter = validateEventFilter(dto.filter);

    const sub = await this.subRepo.save(
      this.subRepo.create({
        // 非 ADMIN 一律挂自己名下；ADMIN 未传/false 时建系统级（userId=null）。
        userId: this.isAdmin(user) ? null : user.id,
        eventTypes: [...new Set(dto.eventTypes)],
        url: dto.url,
        secret,
        enabled: true,
        filter,
      }),
    );
    this.logger.log(
      `Event subscription created id=${sub.id} events=[${sub.eventTypes.join(",")}] by user=${user.id}`,
    );
    // C5: 新订阅立刻可派发（否则最长 30s 内事件不会发给它）。
    this.invalidateDispatcherSnapshot("create");
    // D3-B-P1-3: 创建落证（URL 哈希，不落密钥明文）。
    await this.writeAudit({
      user,
      action: "subscription.create",
      resourceId: sub.id,
      detail: { urlHash: this.urlHash(sub.url), eventTypes: sub.eventTypes },
    });
    // 一次性回显：仅当服务端代生成时把明文 secret 带回给调用方。
    return {
      subscription: this.mask(sub),
      ...(generatedSecret ? { generatedSecret } : {}),
    };
  }

  async findAll(user: AuthUser): Promise<EventSubscription[]> {
    const rows = this.isAdmin(user)
      ? await this.subRepo.find({ order: { createdAt: "DESC" }, take: 500 })
      : await this.subRepo.find({
          // TypeORM 1.x：where 里的 `null` 字面量不再编译成 `IS NULL`，而是按
          // invalidWhereValuesBehavior 默认 **抛错**（0.3.x 是静默 IS NULL）。
          // 系统级订阅的 userId 列本就是 NULL，故必须显式写 IsNull()；否则普通
          // 用户拉取订阅列表恒 500（管理员走上面的分支，因此只有非管理员复现）。
          where: [{ userId: user.id }, { userId: IsNull() }],
          order: { createdAt: "DESC" },
          take: 500,
        });
    return rows.map((r) => this.mask(r));
  }

  async findOne(id: string, user: AuthUser): Promise<EventSubscription> {
    const sub = await this.subRepo.findOne({ where: { id } });
    if (!sub)
      throw new AppError(ErrorCode.EVENT_SUBSCRIPTION_NOT_FOUND, { id });
    this.assertCanManage(sub, user);
    return this.mask(sub);
  }

  async update(
    id: string,
    dto: UpdateEventSubscriptionDto,
    user: AuthUser,
  ): Promise<EventSubscription> {
    const sub = await this.subRepo.findOne({ where: { id } });
    if (!sub)
      throw new AppError(ErrorCode.EVENT_SUBSCRIPTION_NOT_FOUND, { id });
    this.assertCanManage(sub, user);
    // D3-B-P1-3: 捕获改向前 URL 哈希（用于比对改向）。
    const oldUrlHash = this.urlHash(sub.url);
    // O-2: 私网开关开启时更新（含改 URL）同样收窄为 ADMIN。
    if (dto.url !== undefined && dto.url !== sub.url) {
      this.assertPrivateNetworkWriteAllowed(user);
      await assertSafeHttpUrl(dto.url, this.ssrfOpts());
      sub.url = dto.url;
    }
    if (dto.eventTypes !== undefined) {
      for (const t of dto.eventTypes) {
        if (!isSubscribableEvent(t)) {
          throw new AppError(ErrorCode.EVENT_SUBSCRIPTION_EVENT_TYPE_UNKNOWN, {
            eventType: t,
          });
        }
      }
      sub.eventTypes = [...new Set(dto.eventTypes)];
    }
    if (dto.secret !== undefined) sub.secret = dto.secret;
    if (dto.enabled !== undefined) sub.enabled = dto.enabled;
    // W16-5：create/update 均校验；传 null 即清空过滤条件。
    const nextFilter = validateEventFilter(dto.filter);
    const filterChanged = dto.filter !== undefined;
    if (filterChanged) sub.filter = nextFilter;

    // R64（ADR-026 规则 4）：只写本次 PATCH 真正带来的列，**不整行回写**。
    //
    // `sub` 是上面 findOne 的快照；整行 save 会把 `consecutiveFailures` / `lastFailureAt` /
    // `lastFailureError` 也按旧值写回 —— 而这三列的主人是 `recordDeliveryFailure`（DB 内**原子
    // 自增**）。于是「管理员改一次 URL / 关一次开关」就会把并发投递失败攒起来的计数清零，
    // 让一个**正在持续失败**的订阅重新看起来是健康的，自动禁用阈值也就永远攒不满。
    const subPatch: Record<string, unknown> = {};
    if (dto.url !== undefined) subPatch.url = sub.url;
    if (dto.eventTypes !== undefined) subPatch.eventTypes = sub.eventTypes;
    if (dto.secret !== undefined) subPatch.secret = sub.secret;
    if (dto.enabled !== undefined) subPatch.enabled = sub.enabled;
    if (filterChanged) subPatch.filter = nextFilter;
    // adr-026-exempt: patch 只含 dto 显式带来的列（url/eventTypes/secret/enabled/filter），
    // 没有一列来自快照——这正是本次改动的目的（不覆盖并发失败计数/最后失败信息）。
    // 不加状态谓词：enabled 是管理台的**绝对目标值**（显式意图），不是「读到的旧值」。
    if (Object.keys(subPatch).length > 0) {
      await this.subRepo.update({ id }, subPatch);
      Object.assign(sub, subPatch);
      // C5: 落库后立刻作废派发侧快照——`enabled=false` 的下一次派发必须
      // 立即不命中（不得等 TTL）。url/secret/eventTypes 的改动同理（旧快照
      // 会让派发继续打到旧地址/用旧密钥签名）。
      this.invalidateDispatcherSnapshot("update");
    }
    const saved = sub;
    // D3-B-P1-3: 更新落证（新旧 URL 哈希，不落密钥明文）。
    await this.writeAudit({
      user,
      action: "subscription.update",
      resourceId: id,
      detail: {
        oldUrlHash,
        newUrlHash: this.urlHash(saved.url),
        urlChanged: oldUrlHash !== this.urlHash(saved.url),
      },
    });
    return this.mask(saved);
  }

  async remove(id: string, user: AuthUser): Promise<void> {
    const sub = await this.subRepo.findOne({ where: { id } });
    if (!sub)
      throw new AppError(ErrorCode.EVENT_SUBSCRIPTION_NOT_FOUND, { id });
    this.assertCanManage(sub, user);
    await this.subRepo.delete(id);
    // C5: 删除后立刻作废派发侧快照（否则旧快照仍会向该 url 投递最长 30s）。
    this.invalidateDispatcherSnapshot("remove");
    // D3-B-P1-3: 删除落证。
    await this.writeAudit({
      user,
      action: "subscription.delete",
      resourceId: id,
      detail: { urlHash: this.urlHash(sub.url) },
    });
    // dead_letters 由 FK ON DELETE CASCADE 级联清理。
  }

  /**
   * 死信列表（属主/ADMIN）。分页上限由 DTO 拦 + service 双重截断（DEP-01 先例）。
   */
  async listDeadLetters(
    id: string,
    user: AuthUser,
    page = 1,
    limit = 20,
  ): Promise<{ data: EventSubscriptionDeadLetter[]; total: number }> {
    const sub = await this.subRepo.findOne({ where: { id } });
    if (!sub)
      throw new AppError(ErrorCode.EVENT_SUBSCRIPTION_NOT_FOUND, { id });
    this.assertCanManage(sub, user);
    const safeLimit = clampPageSize(limit);
    // PAGINATION-BOUNDS: DTO 的 @Max(10000) 只守 HTTP 入口；直调 service 的
    // 路径（内部调用/脚本）同样要封顶，否则 page 大数会生成深 OFFSET +
    // findAndCount 全量 COUNT，且 (page-1)*limit 越过 int32。两侧都钳；
    // 口径统一在 pagination-bounds.util（本处是该口径的原始参考实现）。
    const safePage = clampPage(page);
    const [data, total] = await this.deadLetterRepo.findAndCount({
      where: { subscriptionId: id },
      order: { createdAt: "DESC" },
      take: safeLimit,
      skip: (safePage - 1) * safeLimit,
    });
    return { data, total };
  }

  /**
   * 取一行死信（属主/ADMIN 校验后返回订阅与死信，供 replay 流程）。
   *
   * ⚠ **本方法的订阅行必须显式带出 `secret`**：`secret` 是 `select: false` 列
   * （entity:57），而 replay 走 `OutboundEventDispatcher.replayDeadLetter` →
   * `deliverOnce` → `createHmac("sha256", sub.secret)` —— **用订阅当前的 url/secret
   * 重新签名**。漏了 addSelect ⇒ `sub.secret` 是 undefined ⇒ HMAC 抛
   * ERR_INVALID_ARG_TYPE ⇒ **重放永远失败**（且失败原因被 `error` 吞成一段
   * 文本，运维看不出是「密钥没取到」）。
   *
   * 注意：本方法返回的订阅**不会**回给调用方（controller 只回 `{ok, error}`），
   * 明文 secret 不出这一层。
   */
  async getDeadLetterForReplay(
    id: string,
    deadLetterId: string,
    user: AuthUser,
  ): Promise<{
    subscription: EventSubscription;
    deadLetter: EventSubscriptionDeadLetter;
  }> {
    // `addSelect` = 默认全列 + 额外带出 secret（`find({select})` 是「只选这些列」，
    // 逐列列举更易漏；先例同 application.service.findByNameWithSecret）。
    const sub = await this.subRepo
      .createQueryBuilder("sub")
      .addSelect("sub.secret")
      .where("sub.id = :id", { id })
      .getOne();
    if (!sub)
      throw new AppError(ErrorCode.EVENT_SUBSCRIPTION_NOT_FOUND, { id });
    this.assertCanManage(sub, user);
    const deadLetter = await this.deadLetterRepo.findOne({
      where: { id: deadLetterId, subscriptionId: id },
    });
    if (!deadLetter) {
      throw new AppError(ErrorCode.EVENT_SUBSCRIPTION_DEAD_LETTER_NOT_FOUND, {
        deadLetterId,
      });
    }
    return { subscription: sub, deadLetter };
  }

  /**
   * 批量重放死信前置查询（属主/ADMIN 校验 + 显式带出 `sub.secret` + 最近最多 50 条死信）。
   *
   * 同 `getDeadLetterForReplay`：
   * - `addSelect("sub.secret")` 确保每条死信用当前 url/secret 正确签名；
   * - `assertCanManage(sub, user)` 同步落 `event-subscription:write` 证据，满足
   *   `@WriteGuard("event-subscription", { scope: "ownership" })` 的 A2-B 运行时强制；
   * - 返回的 `subscription` 仅传给 dispatcher 使用，controller 只向调用方回
   *   `{ attempted, succeeded, failed }`，明文 secret 绝不出这一层。
   */
  async getDeadLettersForBatchReplay(
    id: string,
    user: AuthUser,
    limit = MAX_BATCH_REPLAY_DEAD_LETTERS,
  ): Promise<{
    subscription: EventSubscription;
    deadLetters: EventSubscriptionDeadLetter[];
  }> {
    const sub = await this.subRepo
      .createQueryBuilder("sub")
      .addSelect("sub.secret")
      .where("sub.id = :id", { id })
      .getOne();
    if (!sub)
      throw new AppError(ErrorCode.EVENT_SUBSCRIPTION_NOT_FOUND, { id });
    this.assertCanManage(sub, user);
    const parsedLimit = Number.isFinite(limit)
      ? Math.floor(limit)
      : MAX_BATCH_REPLAY_DEAD_LETTERS;
    const safeLimit = Math.max(
      1,
      Math.min(MAX_BATCH_REPLAY_DEAD_LETTERS, parsedLimit),
    );
    const deadLetters = await this.deadLetterRepo.find({
      where: { subscriptionId: id },
      order: { createdAt: "DESC" },
      take: safeLimit,
    });
    return { subscription: sub, deadLetters };
  }

  /** 批量重放审计落证（best-effort fail-open，仅记录计数，不落明文 URL/密钥）。 */
  async recordBatchReplayAudit(
    subscriptionId: string,
    user: AuthUser,
    result: { attempted: number; succeeded: number; failed: number },
  ): Promise<void> {
    await this.writeAudit({
      user,
      action: "subscription.deadLetter.replayAll",
      resourceId: subscriptionId,
      detail: result,
    });
  }

  async deleteDeadLetter(deadLetterId: string): Promise<void> {
    await this.deadLetterRepo.delete(deadLetterId);
    // D3-B-P1-3: 死信清理落证（系统路径，无操作人）。
    if (this.audit) {
      try {
        await this.audit.log({
          action: "subscription.deadLetter.delete",
          resource: "event_subscription_dead_letter",
          resourceId: deadLetterId,
        });
      } catch (err: unknown) {
        this.logger.warn(
          `Audit write failed: ` +
            (err instanceof Error ? err.message : String(err)),
        );
      }
    }
  }

  async recordDeliveryFailure(
    sub: EventSubscription,
    error: string,
  ): Promise<void> {
    // NETOPT-1⑨: 原「快照 += 1 后 save」是读-改-写——并发事件同时失败时各自
    // 基于同一快照写回相同值，consecutiveFailures 丢更新（实体无
    // @VersionColumn，save 无乐观锁保护）。改 DB 内原子自增的条件 UPDATE；
    // 列名为 camelCase（实体属性即列名），raw 表达式需带引号防小写折叠。
    // adr-026-exempt: 计数器列（consecutiveFailures 用 DB 内原子自增 + lastFailure* 两列），
    // 不是状态/凭据/生命周期字段；并发下最坏是多记或少记一次失败计数，重试逻辑按阈值判定，不自愈风险。
    await this.subRepo.update(
      { id: sub.id },
      {
        consecutiveFailures: () => '"consecutiveFailures" + 1',
        lastFailureAt: new Date(),
        lastFailureError: error.slice(0, 512),
      },
    );
  }

  /**
   * R7 · task-31②：**批量**失败计数——一条 `UPDATE … WHERE id IN (…)` 聚合
   * W 个订阅的 `consecutiveFailures + 1`。
   *
   * 与单订阅 `recordDeliveryFailure` 逐条对齐：
   * · 每行仍是 **DB 内原子自增**（`"consecutiveFailures" + 1`），并发事件不丢更新
   *   （与 NETOPT-1⑨ 修复同一形态，见上方注释）；
   * · `lastFailureAt` / `lastFailureError`（截 512）逐行写入同一值——终败事件对
   *   同批订阅使用的本就是同一个 error 串；时间戳由「每个订阅各自 new Date()」
   *   变成「整批一个时刻」（相差 ≤ 数 ms，不构成语义差别）；
   * · `@UpdateDateColumn` 由 TypeORM 的 UpdateQueryBuilder 自动补
   *   `updatedAt = CURRENT_TIMESTAMP`，与 `Repository.update()` 同一条构造路径。
   *
   * 失败粒度：单语句整批原子。调用方（dispatcher）捕获后降级到逐订阅
   * `recordDeliveryFailure`，保留旧的「单条失败不影响其他订阅」语义。
   */
  async recordDeliveryFailures(
    subscriptionIds: readonly string[],
    error: string,
  ): Promise<void> {
    if (subscriptionIds.length === 0) return;
    // adr-026-exempt: 计数器列（consecutiveFailures 用 DB 内原子自增 + lastFailure* 两列），
    // 不是状态/凭据/生命周期字段；批量版与单订阅版写同一组列。
    await this.subRepo
      .createQueryBuilder()
      .update(EventSubscription)
      .set({
        consecutiveFailures: () => '"consecutiveFailures" + 1',
        lastFailureAt: new Date(),
        lastFailureError: error.slice(0, 512),
      })
      .where('"id" IN (:...ids)', { ids: [...subscriptionIds] })
      .execute();
  }

  async recordDeliverySuccess(sub: EventSubscription): Promise<void> {
    if (sub.consecutiveFailures === 0) return;
    // NETOPT-1⑨: 快照 save 同样有丢更新窗口（快照 2 与 DB 3 并发时写回 2，
    // 把别人的失败计数抹掉）——改显式 UPDATE 0。热路径守卫保持快照判断：
    // 快照为 0 时大概率 DB 也是 0，免一次写库。
    // adr-026-exempt: 同上——清零计数器与两个 lastFailure* 列；快照为 0 时已提前 return，
    // 这里的并发窗口只影响一次计数展示，不影响投递/禁用等生命周期。
    await this.subRepo.update(
      { id: sub.id },
      { consecutiveFailures: 0, lastFailureAt: null, lastFailureError: null },
    );
  }

  /** 读面脱敏：secret 永不出 API。 */
  private mask(sub: EventSubscription): EventSubscription {
    return { ...sub, secret: SECRET_MASK };
  }
}
