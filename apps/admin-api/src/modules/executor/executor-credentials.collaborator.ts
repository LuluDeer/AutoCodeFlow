import { Logger } from "@nestjs/common";
import * as bcrypt from "bcrypt";
import { createHash, timingSafeEqual } from "crypto";
import type { Repository } from "typeorm";
import { normalizeDeviceFingerprint } from "./executor-fingerprint.util";
import type { Executor } from "./entities/executor.entity";

/**
 * 执行器**凭据面**协作者（T1-B1b）。
 *
 * ## 职责边界（为什么是这一段）
 *
 * 本类只负责「一份呈现出来的凭据，能证明什么」：
 *
 * - **令牌校验**：per-executor bcrypt 哈希 OR 机队级共享令牌（timing-safe）
 * - **行归属解析**：这个凭据属于哪一行（回调面需要它做行身份判定）
 * - **回调 HMAC 密钥**：按地址/行 id 取候选哈希（同址多行时逐个试）
 * - **派生缓存**：校验正缓存 / 已签发令牌缓存的有界写入与逐出
 *
 * ## 刻意**不**收进来的东西（以及原因）
 *
 * | 留在 Facade | 原因 |
 * |---|---|
 * | `onModuleInit` / `broadcastTokenEviction` / `flushLocalTokenCaches` / `evictLocalTokenCaches` | **生命周期与跨实例 pub/sub 语义**：它们是 `ExecutorTokenCacheSyncService` 的回调与 Nest 模块装配，不是令牌业务逻辑。把生命周期搬进业务协作者是「拆分反而更乱」的典型。 |
 * | `resolveExecutorRow` | **被 3 处 spec 直接 spy**（`executor.service.spec.ts:9934/9955/9972` 的 `jest.spyOn(svcAny, "resolveExecutorRow")`）⇒ 必须留在 Facade，本类经 `resolveRow` 回调调用。被 spy 的私有方法是 Facade 必须保留的最小集，**不为搬干净去改 spec**。 |
 * | `getSharedToken` | 机队级共享令牌的**唯一解析入口**（DB-first + systemConfig 回退），被 application/task/本模块多处注入消费 ⇒ 留 Facade，本类经 `getSharedToken` 回调使用。 |
 * | `getInstallCmd` | 语义是「**凭据分发面**」（生成带明文 secret 的安装命令 + 高危审计），不是凭据校验；搬进来会把 `audit` 依赖带进本类 = 边界污染。 |
 * | `authenticateMachineRequest` | 86 行，核心是「自报行 id 的采纳规则」，需要 `resolveExecutorRow`；留在 Facade。 |
 * | `rotateToken` / `issueToken` | 签发动作同时改 DB（`repo.update tokenHash`）且与注册流程耦合（`issueTokenForDuplicateRegister`）；留在 Facade。 |
 *
 * ## 三个缓存 Map 为什么**按引用**共享（这不是省事）
 *
 * `tokenValidationCache` / `issuedTokenCache`（以及 Facade 侧的
 * `callbackSecretCache`）由 **Facade 持有**，本类接收**同一对象引用**并只做
 * 原地 mutate。
 *
 * **原因**：既有 spec 通过**私有字段**断言缓存语义——
 * - `executor.service.spec.ts:1575 / 1692 / 3935 / 3956`（`(svc as any).issuedTokenCache`）
 * - `executor.service.spec.ts:6415`（`(service as any).tokenValidationCache`）
 * - `security.spec.ts:481`（`(service as any).tokenValidationCache.keys()`）
 * - `:6776`（`(svc as any).callbackSecretCache.has(...)`）
 *
 * 若把 Map 的定义搬进本类，上述 8 处断言全部失效 ⇒ 必须改 spec。共享引用让
 * 「spec 读 Facade 上的字段」与「协作者改同一份数据」同时成立，**零 spec 改动**。
 *
 * ⚠️ **硬约束**：本类**不得重新赋值**这两个字段（不许 `this.x = new Map()`）。
 * 缓存实例的所有权在 Facade；本类只 mutate。构造函数只在**未传入**时才创建
 * 一个空 Map（便于独立单测），传入则原样使用。
 *
 * > **已知技术债（登记，本轮不做）**：「spec 通过私有字段断言缓存」本身是坏味道。
 * > 正确的收敛方向是「缓存行为通过 public API 的副作用断言」（例如
 * > `validateTokenByAddress` 命中后不再走 bcrypt 可由调用次数观测）。这是
 * > B1b 的已知尾巴，后续单独一轮清偿。
 */

/** 缓存条目：校验正缓存（键 = sha256(address|token) 的单向哈希）。 */
interface TokenValidationEntry {
  address: string;
  cachedAt: number;
  /**
   * 该凭据**归属的行 id**（C1，api-perf 审计 P0）。
   *
   * 为什么这条也能缓：`authenticateAnyRowCredential` 与
   * `resolveCredentialExecutorId` 回答的是同一件事的两个投影（「有效吗」/
   * 「属于哪一行」），而 bcrypt 命中行本身就是**唯一**能回答后者的信息。
   * 不缓它就等于把已被丢掉的行 id 丢掉后再花一次 187ms 重新算一遍——
   * 正是本次 P0 要消除的重复计算。
   *
   * 可选：`authenticateMachineRequest`（能带指纹的面）走的是
   * `rememberTokenValidation(cacheKey, address, now)` 三参调用，不传该字段
   * （它只消费「有效吗」）。缺省 = **未知**，不等于 null：
   * `null` 表示「已知没有行身份」（共享令牌），`undefined` 表示「没算过」。
   */
  executorId?: string | null;
}

/** 缓存条目：已签发令牌（键 = 定位身份，即指纹优先）。 */
interface IssuedTokenEntry {
  token: string;
  startupId: string | null;
  issuedAt: number;
  address: string;
}

/**
 * 「同址任一行凭据」的认证结果（C1，api-perf 审计 P0）。
 *
 * 两个字段是**同一次** bcrypt 命中的两个投影，刻意合并返回：
 * 回调面原本先 `validateTokenByAddressAnyRow` 再
 * `resolveCredentialExecutorId`，两次调用各自查库 + 各自跑一遍完整 bcrypt
 * 循环（cost 12 ≈ 187 ms，实测见 api-perf.md C1）⇒ 同一请求付两遍成本。
 *
 * `executorId` 的语义与 `resolveCredentialExecutorId` **逐字节一致**：
 * - per-executor 行令牌命中 → 首个命中行的 id；
 * - 共享/机队级令牌命中 → `null`（共享令牌不绑定任何行）；
 * - 无效 → `null`（且 `valid:false`）。
 */
export interface AnyRowCredentialResult {
  valid: boolean;
  executorId: string | null;
}

/** 协作者依赖（全部最小面；不含整个 service）。 */
export interface ExecutorCredentialsDeps {
  /** 执行器仓库（按 id / address / deviceFingerprint 取行与 tokenHash）。 */
  repo: Repository<Executor>;
  /** 日志（**必须是 Facade 的实例**——既有 spec spy 的是它）。 */
  logger: Logger;
  /** 共享令牌解析（Facade 的 `getSharedToken`；DB-first）。 */
  getSharedToken: () => Promise<string>;
  /** 行解析（Facade 的 `resolveExecutorRow`；指纹优先/地址兜底，歧义 fail-closed）。 */
  resolveRow: (
    address: string,
    deviceFingerprint?: string | null,
    opts?: { withTokenHash?: boolean; reportedExecutorId?: string | null },
  ) => Promise<Executor | null>;
  /**
   * 窗口键派生（Facade 的 `tokenCacheIdentityKey`）。
   * 留在 Facade 是因为它同时服务 `callbackSecretCache` 与 `issuedTokenCache`，
   * 属「缓存键口径」这一横切关注点。
   */
  identityKey: (address: string, deviceFingerprint?: string | null) => string;
  /**
   * 校验正缓存（**Facade 持有，按引用传入**；本类只 mutate，不得重新赋值）。
   * 缺省时自建一个空 Map（仅供独立单测使用）。
   */
  tokenValidationCache?: Map<string, TokenValidationEntry>;
  /**
   * 已签发令牌缓存（**Facade 持有，按引用传入**；本类只 mutate）。
   * 缺省时自建一个空 Map（仅供独立单测使用）。
   */
  issuedTokenCache?: Map<string, IssuedTokenEntry>;
  /**
   * 回调密钥正缓存（**Facade 持有，按引用传入**；本类只 mutate）。
   * 缺省时自建一个空 Map（仅供独立单测使用）。
   */
  callbackSecretCache?: Map<
    string,
    { hash: string; cachedAt: number; address: string }
  >;
  /** 校验正缓存 TTL（ms）。值来自 Facade 的静态常量，保持单一事实源。 */
  tokenCacheTtlMs: number;
  /** 校验正缓存条目上限。 */
  tokenCacheMax: number;
  /** 已签发令牌缓存 TTL（ms）。 */
  tokenIssueCacheTtlMs: number;
  /** 已签发令牌缓存条目上限。 */
  tokenIssueCacheMax: number;
  /** 同地址候选行上限（防病态数据把验签退化成 O(全表)）。 */
  maxCallbackSecretCandidates: number;
}

export class ExecutorCredentials {
  private readonly repo: Repository<Executor>;
  private readonly logger: Logger;
  private readonly getSharedToken: () => Promise<string>;
  private readonly resolveRow: ExecutorCredentialsDeps["resolveRow"];
  private readonly identityKey: ExecutorCredentialsDeps["identityKey"];
  /**
   * ⚠️ 这两个 Map 的**所有权在 Facade**（见类头注）。本类只做原地 mutate：
   * `set` / `delete` / 遍历，**绝不重新赋值**——重新赋值会让 Facade 持有旧引用
   * 而本类往新 Map 写，两边看到不同的缓存（且 spec 的私有字段断言会读到空）。
   */
  private readonly tokenValidationCache: Map<string, TokenValidationEntry>;
  private readonly issuedTokenCache: Map<string, IssuedTokenEntry>;
  private readonly callbackSecretCache: Map<
    string,
    { hash: string; cachedAt: number; address: string }
  >;
  private readonly tokenCacheTtlMs: number;
  private readonly tokenCacheMax: number;
  private readonly tokenIssueCacheTtlMs: number;
  private readonly tokenIssueCacheMax: number;
  private readonly maxCallbackSecretCandidates: number;

  constructor(deps: ExecutorCredentialsDeps) {
    this.repo = deps.repo;
    this.logger = deps.logger;
    this.getSharedToken = deps.getSharedToken;
    this.resolveRow = deps.resolveRow;
    this.identityKey = deps.identityKey;
    // 只在**未传入**时创建；传入则原样使用（共享引用语义）。
    this.tokenValidationCache = deps.tokenValidationCache ?? new Map();
    this.issuedTokenCache = deps.issuedTokenCache ?? new Map();
    this.callbackSecretCache = deps.callbackSecretCache ?? new Map();
    this.tokenCacheTtlMs = deps.tokenCacheTtlMs;
    this.tokenCacheMax = deps.tokenCacheMax;
    this.tokenIssueCacheTtlMs = deps.tokenIssueCacheTtlMs;
    this.tokenIssueCacheMax = deps.tokenIssueCacheMax;
    this.maxCallbackSecretCandidates = deps.maxCallbackSecretCandidates;
  }

  /**
   * 自报行 id 的合法形态（uuid 文本；长度上限防病态输入）。
   * 非法/缺省 → null（等同于未上报，行为与引入工单 11 前一致）。
   */
  static normalizeReportedExecutorId(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 64) return null;
    return /^[0-9a-fA-F-]+$/.test(trimmed) ? trimmed : null;
  }

  /**
   * 共享令牌比对（timing-safe；未配置即不可用，与既有语义一致）。
   *
   * 公开而非 private：Facade 的 `authenticateMachineRequest` 仍在本机保留
   * （它依赖被 spy 的 `resolveExecutorRow`），需要直接调用本方法。
   *
   * ⚠️ 本方法**只做转发**，实现放在 private `compareSharedTokenImpl`：
   * `isSharedToken` 也要做同一次比对，而 **public self-call** 会让 Facade 上的
   * spy 拦不到那次调用（既有实现级断言静默失效）。这与
   * `task-version.collaborator` 的 `renameDependencyAlias` /
   * `renameDependencyAliasImpl` 是同一个先例。
   */
  async compareSharedToken(presented: string): Promise<boolean> {
    return this.compareSharedTokenImpl(presented);
  }

  /** `compareSharedToken` 的真正实现（同簇内部调用走这里，见上方说明）。 */
  private async compareSharedTokenImpl(presented: string): Promise<boolean> {
    const shared = await this.getSharedToken();
    if (shared.length === 0) return false;
    const sharedBuf = Buffer.from(shared, "utf8");
    const presentedBuf = Buffer.from(presented, "utf8");
    // timingSafeEqual 对长度不等会抛错，故先比长度（长度本身不是秘密）。
    if (sharedBuf.length !== presentedBuf.length) return false;
    return timingSafeEqual(sharedBuf, presentedBuf);
  }

  /**
   * 是否为集群共享令牌（SEC-R3-1/2，审计 P1）。
   *
   * 共享令牌证明「某台合法执行器」，不证明「你就是某一行」——调用方在
   * **凭据外发/私有数据读取**面必须据此收紧。空串/未配置恒 false。
   */
  async isSharedToken(presented?: string | null): Promise<boolean> {
    if (!presented) return false;
    return this.compareSharedTokenImpl(presented);
  }

  /**
   * 按 id 校验令牌：per-executor bcrypt 哈希优先，回退机队级共享令牌。
   */
  async validateExecutorToken(id: string, presented: string): Promise<boolean> {
    const executor = await this.repo
      .createQueryBuilder("e")
      .addSelect("e.tokenHash")
      .where("e.id = :id", { id })
      .getOne();
    if (!executor) return false;
    if (executor.tokenHash) {
      return bcrypt.compare(presented, executor.tokenHash);
    }
    const shared = await this.getSharedToken();
    if (shared.length === 0) return false;
    // SEC-FIX: use timingSafeEqual to prevent timing attacks on shared token comparison
    const sharedBuf = Buffer.from(shared, "utf8");
    const presentedBuf = Buffer.from(presented, "utf8");
    if (sharedBuf.length !== presentedBuf.length) return false;
    return timingSafeEqual(sharedBuf, presentedBuf);
  }

  /**
   * ADR-017 阶段 3：**同地址任一行**匹配即通过（用于执行回调等「只带地址、
   * 无法携带指纹」的机器面）。
   *
   * 与 `validateTokenByAddress` 的分工：后者用于**能带指纹**的面（心跳/注册/
   * pull/config），指纹优先、同址多行无指纹时 fail-closed——因为那些面要
   * **定位到具体一行**去做副作用。本方法用于**只做凭据校验、不需要定位行**的
   * 面（回调上报）。逐个试全部候选既不会误拒合法执行器，也不放宽任何判定
   * （每个候选都走完整 bcrypt/共享 token 比对）。
   *
   * C1（api-perf 审计 P0）：实现已收敛到 `authenticateAnyRowCredential`，
   * 本方法退化为它的**布尔投影**（不再自己跑 bcrypt）。
   */
  async validateTokenByAddressAnyRow(
    address: string,
    presented: string,
  ): Promise<boolean> {
    // ALLOW: 同协作类的两个投影复用同一次解析；Facade 转发同名方法，实现级 spy 仍打在 service 层，语义逐字不变。
    const result = await this.authenticateAnyRowCredential(address, presented);
    return result.valid;
  }

  /**
   * C1（api-perf 审计 P0）：**同址任一行**凭据的「一次解析、两个答案」。
   *
   * ## 为什么必须合并
   *
   * 回调批处理（`execution-callback.controller`）原本对每个唯一地址先调
   * `validateTokenByAddressAnyRow`（1 次查库 + 逐候选 bcrypt），紧接着调
   * `resolveCredentialExecutorId`（**同样的**查库 + **同样的** bcrypt 循环）。
   * 单次 `bcrypt.compare(cost 12)` 实测 ≈187 ms，libuv 线程池默认 4 ⇒ 单请求
   * 374 ms 线程池占用，≈10 req/s 就把全进程的 fs/dns/zlib/S3 一起堵住
   * （详见 `docs/archive/audits/2026-12-01-optimization/api-perf.md` C1）。
   *
   * 两件事其实是**同一次命中**的两个投影：命中行同时回答了「有效吗」和
   * 「属于哪一行」。合并后每请求 1 次 bcrypt；正缓存命中时 0 次。
   *
   * ## 语义（与两个旧方法逐字节一致）
   *
   * 1. 空地址/空凭据 → `{valid:false, executorId:null}`（不查库、不比 bcrypt）；
   * 2. 正缓存命中且未超 `tokenCacheTtlMs` → 直接返回（`executorId` 取自条目）；
   * 3. 未命中 → **一次**查库（同址候选，`addSelect tokenHash`，限
   *    `maxCallbackSecretCandidates` 条）→ 逐行 bcrypt；首个命中 →
   *    `{valid:true, executorId:row.id}`；
   * 4. 无行命中 → 回退共享令牌（`timingSafeEqual`；空配置即不可用）→
   *    成功 `{valid:true, executorId:null}`（共享令牌不绑定任何行）；
   * 5. 只有**成功**才写 `tokenValidationCache`（positive-only，与
   *    `validateTokenByAddress` 的既有先例一致：失败态缓存会掩盖「管理员刚
   *    修好凭据」的场景）。
   *
   * ## 缓存键与跨面共存（必须看懂，否则会引入静默的行身份降级）
   *
   * 键 = `sha256(`${address}|${presented}`)`——与 `authenticateMachineRequest`
   * 无指纹时的键**同形**（那里是 `sha256(identityKey|token)`，而
   * `identityKey` 无指纹时就等于 address），故两张面共用同一条缓存条目。
   * 这是**有意的**：同一份凭据的有效性不因「哪个面问的」而不同，共享可让
   * 心跳写入的正结果直接省掉回调侧那 187 ms。
   *
   * 代价是两面对 `executorId` 的**知识量不同**（机器面只算「有效吗」），
   * 于是有两条护栏：
   * - 命中但条目里 `executorId === undefined`（= 只知道有效、没算过归属行）
   *   → 视为 **miss**，重新解析一次并回填行 id。否则回调面会拿这个条目返回
   *   `executorId:null`，把「凭据归属行」静默降级成地址判据。
   * - `rememberTokenValidation` 的 `executorId` 缺省（undefined）时**保留**
   *   已有条目的行 id（见该方法注释），避免心跳把回调回填的行 id 冲掉。
   */
  async authenticateAnyRowCredential(
    address: string,
    presented: string,
  ): Promise<AnyRowCredentialResult> {
    if (!address || !presented) {
      return { valid: false, executorId: null };
    }
    // 键口径 = sha256(address|token)：原始令牌绝不落地（与 tokenValidationCache
    // 的既有约定一致——见 executor.service.ts 里 TOKEN_CACHE 的类注释）。
    const cacheKey = createHash("sha256")
      .update(`${address}|${presented}`)
      .digest("hex");
    const entry = this.tokenValidationCache.get(cacheKey);
    // `executorId === undefined` ⇒ 该条目只证明了「有效」，没算过归属行
    //（机器面写入）⇒ 不能拿它回答本方法的第二个问题，按 miss 处理。
    if (
      entry !== undefined &&
      entry.executorId !== undefined &&
      Date.now() - entry.cachedAt < this.tokenCacheTtlMs
    ) {
      return { valid: true, executorId: entry.executorId };
    }

    const rows = await this.repo
      .createQueryBuilder("e")
      .addSelect("e.tokenHash")
      .where("e.address = :address", { address })
      .limit(this.maxCallbackSecretCandidates)
      .getMany();
    for (const row of rows) {
      if (!row.tokenHash) continue;
      // 每个候选都走完整比对；任一命中即持有该地址上某台的凭据。
      if (await bcrypt.compare(presented, row.tokenHash)) {
        // ALLOW: F-5 正缓存写入复用本类既有方法；调用方是内部解析路径，Facade spy 拦不到但不改变缓存语义。
        this.rememberTokenValidation(cacheKey, address, Date.now(), row.id);
        return { valid: true, executorId: row.id };
      }
    }

    // 回退共享 token（与原实现同序：per-executor 优先，共享兜底）。
    const shared = await this.getSharedToken();
    if (shared.length > 0) {
      const sharedBuf = Buffer.from(shared, "utf8");
      const presentedBuf = Buffer.from(presented, "utf8");
      // timingSafeEqual 对长度不等会抛错，故先比长度（长度本身不是秘密）。
      if (
        sharedBuf.length === presentedBuf.length &&
        timingSafeEqual(sharedBuf, presentedBuf)
      ) {
        // 显式 null：共享令牌**证明**了「没有行身份可判」，与 undefined
        //（没算过）必须区分，否则上面那条护栏会把它误判成 miss。
        // ALLOW: 同上：共享令牌成功写入显式 null 行身份，复用本类既有正缓存方法。
        this.rememberTokenValidation(cacheKey, address, Date.now(), null);
        return { valid: true, executorId: null };
      }
    }
    return { valid: false, executorId: null };
  }

  /**
   * ADR-017 阶段 3（协议 v6，方案 C 补口）：按**回调自报的指纹**解析行 id。
   *
   * 语义（**刻意极简**）：规范化 → 缺省/非法返回 null（不抛错，回调主链不能
   * 因可选字段的形态问题失败）→ 按 deviceFingerprint 命中行则返回其 id。
   * **不做鉴权判定**：指纹是自报值，本方法只回答「这个自报值对应哪一行」。
   */
  async resolveExecutorIdByFingerprint(
    deviceFingerprint?: string | null,
  ): Promise<string | null> {
    const fp = normalizeDeviceFingerprint(deviceFingerprint);
    if (!fp) return null;
    const row = await this.repo.findOne({
      where: { deviceFingerprint: fp },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  /**
   * ADR-017 阶段 3（复查补口）：解析**所持凭据属于哪一行**。
   *
   * 与 `validateTokenByAddressAnyRow` 的分工：后者只回答「能不能通过」，本方法
   * 回答「属于哪一行」。无任何行使 per-executor 令牌匹配（共享令牌、或已轮换/
   * 无效）→ 返回 `null`，语义是「没有行身份可判」而非「校验失败」。
   *
   * C1（api-perf 审计 P0）：实现已收敛到 `authenticateAnyRowCredential`，
   * 本方法退化为它的 `executorId` 投影（**不再**自己查库/跑 bcrypt）。
   * 注意：共享令牌路径仍返回 `null`（语义不变）。
   */
  async resolveCredentialExecutorId(
    address: string,
    presented: string,
  ): Promise<string | null> {
    // ALLOW: resolveCredentialExecutorId 与 validate 共用一次解析；Facade 转发同名方法，语义逐字不变。
    const result = await this.authenticateAnyRowCredential(address, presented);
    return result.executorId;
  }

  /**
   * ADR-017 阶段 3：**同地址全部行的**回调密钥候选（去重、非空）。
   *
   * 为什么需要「全部」而不是「第一行」：pull 模式允许同地址多行并存，而
   * `task_executions.executorAddress` 只记地址、不记行身份——按地址取第一行会
   * 拿到**别人的** tokenHash ⇒ 合法执行器的 v1 HMAC 验签失败 → 401 → 执行卡在
   * RUNNING 直到 stale sweep。试全部候选**不降低安全性**（每个候选都仍须通过
   * 完整签名校验，且候选来自同一地址、数量受同址行数约束）。
   */
  async getCallbackSecretCandidatesByAddress(
    address: string,
  ): Promise<string[]> {
    if (!address) return [];
    const rows = await this.repo
      .createQueryBuilder("e")
      .addSelect("e.tokenHash")
      .where("e.address = :address", { address })
      // 同址并存的合法行数很小（真实碰撞场景是 2~3 台）；设上限防病态数据
      // 让回调验签退化成 O(全表)。
      .limit(this.maxCallbackSecretCandidates)
      .getMany();
    if (rows.length > 1) {
      this.logger.debug(
        `Callback secret resolution for "${address}" returned ${rows.length} ` +
          `candidate rows (pull-mode duplicate address); all candidates are ` +
          `tried, ownership is proven by the HMAC match.`,
      );
    }
    const hashes = rows
      .map((r) => r.tokenHash)
      .filter((h): h is string => typeof h === "string" && h.length > 0);
    return [...new Set(hashes)];
  }

  /**
   * ADR-017 阶段 3：按 `executors.id` 取回调密钥候选——注册响应回显用。
   *
   * 不缓存：register 是启动/低频路径，单次 DB 查询可忽略（也免去 rotateToken
   * 对 id 键的额外驱逐逻辑）。
   */
  async getCallbackSecretById(id: string): Promise<string | null> {
    const executor = await this.repo
      .createQueryBuilder("e")
      .addSelect("e.tokenHash")
      .where("e.id = :id", { id })
      .getOne();
    return executor?.tokenHash ?? null;
  }

  /**
   * N26 (round-8)：按地址取**单条**回调密钥（缓存版）。
   *
   * 与 `getCallbackSecretCandidatesByAddress` 的区别：本方法只取**一条**
   * （指纹优先定位到的行），供「已知是哪一行」的面使用；同址多行且无指纹时
   * 返回 null（fail-closed，调用方继续试共享密钥）。正结果缓存
   * `tokenCacheTtlMs`（与令牌校验正缓存同 TTL）。
   */
  async getCallbackSecretByAddress(
    address: string,
    deviceFingerprint?: string | null,
  ): Promise<string | null> {
    const now = Date.now();
    // 缓存键 = 定位身份（指纹优先），与 validateTokenByAddress /
    // issuedTokenCache 同口径（共用 Facade 的 identityKey）。
    const cacheKey = this.identityKey(address, deviceFingerprint);
    const cached = this.callbackSecretCache.get(cacheKey);
    if (cached && now - cached.cachedAt < this.tokenCacheTtlMs) {
      return cached.hash;
    }
    const executor = await this.resolveRow(address, deviceFingerprint, {
      withTokenHash: true,
    });
    const hash = executor?.tokenHash ?? null;
    if (hash) {
      this.callbackSecretCache.set(cacheKey, { hash, cachedAt: now, address });
    } else {
      this.callbackSecretCache.delete(cacheKey);
    }
    return hash;
  }

  /** 逐出某 address 在回调密钥正缓存里的全部条目（rotate/remove 用）。 */
  evictCallbackSecretsFor(address: string): void {
    for (const [k, entry] of this.callbackSecretCache) {
      if (entry.address === address) this.callbackSecretCache.delete(k);
    }
  }

  /**
   * F-5: store a successful validation, evicting expired/oldest entries.
   *
   * C1（api-perf 审计 P0）：新增可选第 4 参 `executorId`，把「这份凭据属于
   * 哪一行」一并存进条目，回调面据此省掉第二次 bcrypt。
   *
   * 缺省语义（**这条是有意设计的，别改成三元里的 `?? null`**）：
   * - `executorId === undefined`（缺省，如 `authenticateMachineRequest` 的三参
   *   调用）⇒ **保留**已有条目的行 id。机器面每次心跳成功都会重写本键
   *   （`cachedAt` 刷新），若把行 id 冲成 undefined/ null，回调面下一步就会被
   *   迫重新跑 bcrypt 且可能把行身份降级成地址判据——同一 (address, token)
   *   被两个面交替写，谁后写谁说了算会变成竞态。
   * - `executorId === null`（共享令牌：**已知**没有行身份）⇒ 显式覆盖为 null。
   * - `executorId === "<row id>"` ⇒ 覆盖为该行。
   */
  rememberTokenValidation(
    cacheKey: string,
    address: string,
    now: number,
    executorId?: string | null,
  ): void {
    if (this.tokenValidationCache.size >= this.tokenCacheMax) {
      for (const [k, entry] of this.tokenValidationCache) {
        if (now - entry.cachedAt >= this.tokenCacheTtlMs) {
          this.tokenValidationCache.delete(k);
        }
      }
      while (this.tokenValidationCache.size >= this.tokenCacheMax) {
        const oldest = this.tokenValidationCache.keys().next().value;
        if (oldest === undefined) break;
        this.tokenValidationCache.delete(oldest);
      }
    }
    const entry: TokenValidationEntry = { address, cachedAt: now };
    const resolvedExecutorId =
      executorId !== undefined
        ? executorId
        : this.tokenValidationCache.get(cacheKey)?.executorId;
    // 只在**有值**时写入字段：既有 spec 用 `toEqual({address, cachedAt})`
    // 断言条目形态，多一个 `executorId: undefined` 会让严格断言变脆。
    if (resolvedExecutorId !== undefined) entry.executorId = resolvedExecutorId;
    this.tokenValidationCache.set(cacheKey, entry);
  }

  /**
   * 逐出某 address 在 F-5 正缓存里的全部条目。
   *
   * 为什么必须存在：键是 sha256(address|token) 单向哈希，无法按地址前缀删除，
   * 只能按值里的 address 扫描。不驱逐会让 rotateToken 之后旧 token 仍命中正缓存
   * ⇒「撤销凭据」出现最长 TTL 的失效窗口。
   */
  evictTokenValidationsFor(address: string): void {
    for (const [k, entry] of this.tokenValidationCache) {
      if (entry.address === address) this.tokenValidationCache.delete(k);
    }
  }

  /**
   * N34 (round-9): store an issued plaintext token, evicting expired/oldest
   * entries past the cap. An OVERWRITE of an existing key skips eviction
   * entirely (the map does not grow): R10's rotateToken seeding and
   * issueToken's startupId refinement both write the same key, and the
   * second write must not evict an unrelated executor's entry.
   */
  rememberIssuedToken(
    identityKey: string,
    entry: {
      token: string;
      startupId: string | null;
      issuedAt: number;
      address: string;
    },
  ): void {
    if (
      !this.issuedTokenCache.has(identityKey) &&
      this.issuedTokenCache.size >= this.tokenIssueCacheMax
    ) {
      for (const [k, v] of this.issuedTokenCache) {
        if (entry.issuedAt - v.issuedAt >= this.tokenIssueCacheTtlMs) {
          this.issuedTokenCache.delete(k);
        }
      }
      while (this.issuedTokenCache.size >= this.tokenIssueCacheMax) {
        const oldest = this.issuedTokenCache.keys().next().value;
        if (oldest === undefined) break;
        this.issuedTokenCache.delete(oldest);
      }
    }
    this.issuedTokenCache.set(identityKey, entry);
  }
}
