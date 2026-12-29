/**
 * R16：写操作的 `mutationId` 幂等缓存（进程内、有界）。
 *
 * 解决的是**同一次写请求的重试/并发**：同一 `mutationId` 在 TTL 窗口内并发或
 * 重试只执行一次写逻辑，返回同一份结果，不产生重复副作用。三条边界写清：
 *   · **进程内、不持久化**：进程重启/换副本后缓存为空，绝不承诺跨进程去重；
 *   · **不替代数据库 CAS**：数据库唯一索引/条件写仍是最终真相源（缓存只挡掉
 *     明显重复的执行；缓存未命中时写逻辑必须仍按原有 CAS 语义工作）；
 *   · **作用域隔离**：缓存键带 operation + subject + sessionId，跨用户/跨会话/
 *     跨操作绝不会命中同一份结果。
 *
 * 结果缓存有 TTL + 容量上限（LRU：命中后移到队尾，超出容量淘汰最久未使用）。
 * 失败不缓存（in-flight 结束后重试可重新执行）；in-flight 期间并发者共享同一个
 * Promise，因此「并发同一 mutationId」只有一次副作用。
 */
export interface MutationScope {
  /** 操作类型，如 `send_message` / `abort_session`。 */
  operation: string;
  /** 主体（用户）标识；无 viewer 的内部调用用 actor 兜底。 */
  subject: string;
  /** 会话/资源作用域。 */
  sessionId: string;
}

export interface MutationIdempotencyCacheOptions {
  /** 结果缓存 TTL（毫秒）；默认 60_000。 */
  ttlMs?: number;
  /** 结果缓存最大条数（LRU 淘汰）；默认 512。 */
  maxEntries?: number;
  /** 时钟注入（单测用）。 */
  now?: () => number;
}

export const MUTATION_IDEMPOTENCY_DEFAULT_TTL_MS = 60_000;
export const MUTATION_IDEMPOTENCY_DEFAULT_MAX_ENTRIES = 512;

export function mutationIdempotencyKey(
  scope: MutationScope,
  mutationId: string,
): string {
  return `${scope.operation}\u0000${scope.subject}\u0000${scope.sessionId}\u0000${mutationId}`;
}

/** 归一化客户端 mutationId：非字符串/空白 ⇒ null（按未提供处理）。 */
export function normalizeMutationId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** 主体标识：有登录主体用 `user:<id>`，否则退回 actor（内部可信调用）。 */
export function mutationSubject(
  viewer: { id?: unknown } | null | undefined,
  actor: string,
): string {
  return viewer && viewer.id !== undefined && viewer.id !== null
    ? `user:${String(viewer.id)}`
    : `actor:${actor}`;
}

/** 组装带作用域隔离的缓存键（operation + subject + sessionId + mutationId）。 */
export function mutationScope(
  operation: string,
  sessionId: string,
  viewer: { id?: unknown } | null | undefined,
  actor: string,
): MutationScope {
  return { operation, sessionId, subject: mutationSubject(viewer, actor) };
}

interface CachedMutationResult {
  value: unknown;
  expiresAt: number;
}

export class MutationIdempotencyCache {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly results = new Map<string, CachedMutationResult>();
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(options: MutationIdempotencyCacheOptions = {}) {
    this.ttlMs =
      Number.isFinite(options.ttlMs) && Number(options.ttlMs) > 0
        ? Number(options.ttlMs)
        : MUTATION_IDEMPOTENCY_DEFAULT_TTL_MS;
    this.maxEntries =
      Number.isFinite(options.maxEntries) && Number(options.maxEntries) > 0
        ? Math.trunc(Number(options.maxEntries))
        : MUTATION_IDEMPOTENCY_DEFAULT_MAX_ENTRIES;
    this.now = options.now ?? Date.now;
  }

  /** 已缓存结果条数（含尚未清理的过期条目）。 */
  get size(): number {
    return this.results.size;
  }

  /** 正在执行中的 mutationId 数。 */
  get inflightSize(): number {
    return this.inflight.size;
  }

  /** 取未过期的缓存结果；过期即删并返回 undefined。 */
  get(key: string): unknown {
    return this.read(key)?.value;
  }

  /** 同一 key 并发/重试只执行一次 fn；成功结果按 TTL 缓存，失败不缓存。 */
  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const cached = this.read(key);
    if (cached) return cached.value as T;
    const running = this.inflight.get(key);
    if (running) return running as Promise<T>;
    const promise = Promise.resolve()
      .then(fn)
      .then((value) => {
        this.store(key, value);
        return value;
      })
      .finally(() => {
        this.inflight.delete(key);
      });
    this.inflight.set(key, promise);
    return promise as Promise<T>;
  }

  clear(): void {
    this.results.clear();
    this.inflight.clear();
  }

  /** 读未过期条目并把它移到队尾（LRU）；过期即删并返回 null。 */
  private read(key: string): CachedMutationResult | null {
    const entry = this.results.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.results.delete(key);
      return null;
    }
    this.results.delete(key);
    this.results.set(key, entry);
    return entry;
  }

  private store(key: string, value: unknown): void {
    this.results.delete(key);
    this.results.set(key, { value, expiresAt: this.now() + this.ttlMs });
    while (this.results.size > this.maxEntries) {
      const oldest = this.results.keys().next().value;
      if (oldest === undefined) break;
      this.results.delete(oldest);
    }
  }
}

/**
 * 统一的写面包装：mutationId 缺省/空白 ⇒ 直接执行（老调用方行为逐字不变）；
 * 否则走 cache.run（同 key 并发/重试只执行一次 fn）。
 */
export function runIdempotentMutation<T>(
  cache: MutationIdempotencyCache,
  scope: MutationScope,
  mutationId: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const normalized = normalizeMutationId(mutationId);
  if (!normalized) return fn();
  return cache.run(mutationIdempotencyKey(scope, normalized), fn);
}
