/**
 * 多 Key 池缓存保活亲和（Key-Pool Session Affinity）与 TTFT/TPS 响应速度评分器。
 *
 * 职责边界（纯内存数据结构与纯函数，无 DB/Redis I/O）：
 *  1. `KeyPoolAffinityStore`：有界 LRU + TTL 粘性映射 `(providerId, stickyKey) -> keyFingerprint`。
 *     - 默认 TTL 5 分钟（对齐主流厂商 Prompt Cache 驻留窗口），默认上限 5,000 条防止高基数会话内存膨胀；
 *     - 支持 5 种亲和模式：`cache_auto` | `session` | `turn` | `off` | `strict`。
 *  2. `KeyResponsivenessTracker` + `scoreKeyResponsiveness`：
 *     - 按 `(providerId, keyFingerprint)` 维护轻量级 EWMA 首 token 延迟（`ttftMs`）、
 *       生成吞吐（`tps`）与调用延迟（`latencyMs`），为 `fastest` 池策略提供可解释的连续评分。
 */

export const KEY_POOL_AFFINITY_MODES = [
  "cache_auto",
  "session",
  "turn",
  "off",
  "strict",
] as const;

export type KeyPoolAffinityMode = (typeof KEY_POOL_AFFINITY_MODES)[number];

/** 默认亲和 TTL：5 分钟，匹配上游 Prompt Cache 热驻留窗口。 */
export const DEFAULT_KEY_AFFINITY_TTL_MS = 5 * 60 * 1_000;
/** `turn` 模式默认短窗口：60 秒（覆盖单轮工具调用链）。 */
export const DEFAULT_TURN_AFFINITY_TTL_MS = 60 * 1_000;
/** 有界 LRU 最大条目数，防高基数 sessionId 无界增长。 */
export const DEFAULT_KEY_AFFINITY_MAX_ENTRIES = 5_000;

/** EWMA 平滑系数默认值（0 < alpha <= 1，兼顾响应灵敏度与抗单次毛刺）。 */
export const DEFAULT_RESPONSIVENESS_ALPHA = 0.3;
/** 响应指标过期时间（15 分钟无样本自动恢复冷启动评分，便于故障后探测恢复）。 */
export const DEFAULT_RESPONSIVENESS_STALE_TTL_MS = 15 * 60 * 1_000;
/** 响应指标缓存上限。 */
export const DEFAULT_RESPONSIVENESS_MAX_ENTRIES = 5_000;

const MIN_TTFT_MS = 1;
const MAX_TTFT_MS = 600_000;
const MIN_TPS = 0.01;
const MAX_TPS = 100_000;

export function normalizeAffinityMode(
  raw: unknown,
  fallback: KeyPoolAffinityMode = "cache_auto",
): KeyPoolAffinityMode {
  if (typeof raw !== "string") return fallback;
  const v = raw.trim().toLowerCase();
  return (KEY_POOL_AFFINITY_MODES as readonly string[]).includes(v)
    ? (v as KeyPoolAffinityMode)
    : fallback;
}

export interface KeyAffinityEntry {
  providerId: string;
  stickyKey: string;
  fingerprint: string;
  mode: KeyPoolAffinityMode;
  updatedAt: number;
  expiresAt: number;
}

export interface KeyPoolAffinityStoreOptions {
  /** 默认 TTL（毫秒），缺省 5 分钟。 */
  ttlMs?: number;
  /** `turn` 模式 TTL（毫秒），缺省 min(ttlMs, 60_000)。 */
  turnTtlMs?: number;
  /** 最大条目数，缺省 5,000。 */
  maxEntries?: number;
  /** 可选时钟源（默认 `Date.now`）。 */
  now?: () => number;
}

export interface KeyPoolAffinityStats {
  size: number;
  maxEntries: number;
  ttlMs: number;
  hits: number;
  misses: number;
  evictions: number;
}

function compositeKey(partA: string, partB: string): string {
  return `${partA}\u0000${partB}`;
}

/**
 * 有界 LRU + TTL 的 `(providerId, stickyKey) -> keyFingerprint` 亲和存储。
 *
 * 利用 JS `Map` 的插入顺序实现 O(1) 命中提升与 O(1) 最久未用淘汰。
 */
export class KeyPoolAffinityStore {
  private readonly entries = new Map<string, KeyAffinityEntry>();
  private readonly ttlMs: number;
  private readonly turnTtlMs: number;
  private readonly maxEntries: number;
  private readonly clock: () => number;
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(options: KeyPoolAffinityStoreOptions = {}) {
    this.ttlMs =
      typeof options.ttlMs === "number" &&
      Number.isFinite(options.ttlMs) &&
      options.ttlMs > 0
        ? Math.floor(options.ttlMs)
        : DEFAULT_KEY_AFFINITY_TTL_MS;
    const rawTurnTtl =
      typeof options.turnTtlMs === "number" &&
      Number.isFinite(options.turnTtlMs) &&
      options.turnTtlMs > 0
        ? Math.floor(options.turnTtlMs)
        : DEFAULT_TURN_AFFINITY_TTL_MS;
    this.turnTtlMs = Math.min(this.ttlMs, rawTurnTtl);
    this.maxEntries =
      typeof options.maxEntries === "number" &&
      Number.isFinite(options.maxEntries) &&
      options.maxEntries >= 1
        ? Math.floor(options.maxEntries)
        : DEFAULT_KEY_AFFINITY_MAX_ENTRIES;
    this.clock = options.now ?? Date.now;
  }

  /** 读取未过期的亲和条目并刷新 LRU 位置；过期条目顺手清理。 */
  get(
    providerId: string,
    stickyKey: string,
    now: number = this.clock(),
  ): KeyAffinityEntry | null {
    const pid = providerId.trim();
    const sk = stickyKey.trim();
    if (!pid || !sk) {
      this.misses += 1;
      return null;
    }
    const key = compositeKey(pid, sk);
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses += 1;
      return null;
    }
    if (entry.expiresAt <= now) {
      this.entries.delete(key);
      this.misses += 1;
      return null;
    }
    // 命中提升至 MRU 尾部
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits += 1;
    return entry;
  }

  /** 便捷读取未过期的绑定 Key 指纹。 */
  getFingerprint(
    providerId: string,
    stickyKey: string,
    now: number = this.clock(),
  ): string | null {
    return this.get(providerId, stickyKey, now)?.fingerprint ?? null;
  }

  /** 写入/刷新亲和绑定；`mode === 'off'` 为空操作；超容量时优先清过期再 LRU 淘汰。 */
  set(
    providerId: string,
    stickyKey: string,
    fingerprint: string,
    opts?: {
      mode?: KeyPoolAffinityMode;
      ttlMs?: number;
      now?: number;
    },
  ): void {
    const pid = providerId.trim();
    const sk = stickyKey.trim();
    const fp = fingerprint.trim();
    const mode = opts?.mode ?? "cache_auto";
    if (!pid || !sk || !fp || mode === "off") return;

    const now = opts?.now ?? this.clock();
    const effectiveTtlMs =
      typeof opts?.ttlMs === "number" &&
      Number.isFinite(opts.ttlMs) &&
      opts.ttlMs > 0
        ? Math.floor(opts.ttlMs)
        : mode === "turn"
          ? this.turnTtlMs
          : this.ttlMs;

    const key = compositeKey(pid, sk);
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      this.evictIfFull(now);
    }

    this.entries.set(key, {
      providerId: pid,
      stickyKey: sk,
      fingerprint: fp,
      mode,
      updatedAt: now,
      expiresAt: now + effectiveTtlMs,
    });
  }

  /** 删除单条粘性绑定。 */
  delete(providerId: string, stickyKey: string): boolean {
    const pid = providerId.trim();
    const sk = stickyKey.trim();
    if (!pid || !sk) return false;
    return this.entries.delete(compositeKey(pid, sk));
  }

  /** 清除某 provider 下全部（或指定指纹的）亲和条目。 */
  invalidateProvider(providerId: string, fingerprint?: string): number {
    const pid = providerId.trim();
    const fp = typeof fingerprint === "string" ? fingerprint.trim() : "";
    if (!pid) return 0;
    let removed = 0;
    for (const [k, entry] of this.entries.entries()) {
      if (entry.providerId !== pid) continue;
      if (fp && entry.fingerprint !== fp) continue;
      this.entries.delete(k);
      removed += 1;
    }
    return removed;
  }

  /** 主动清扫所有已过期条目。 */
  pruneExpired(now: number = this.clock()): number {
    let removed = 0;
    for (const [k, entry] of this.entries.entries()) {
      if (entry.expiresAt <= now) {
        this.entries.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }

  stats(): KeyPoolAffinityStats {
    return {
      size: this.entries.size,
      maxEntries: this.maxEntries,
      ttlMs: this.ttlMs,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }

  private evictIfFull(now: number): void {
    // 先尝试顺手扫掉队首连续过期条目，减少不必要的活条目驱逐
    for (const [k, entry] of this.entries.entries()) {
      if (entry.expiresAt <= now) {
        this.entries.delete(k);
      } else {
        break;
      }
      if (this.entries.size < this.maxEntries) return;
    }
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
      this.evictions += 1;
    }
  }
}

// ── EWMA TTFT & TPS 响应速度追踪与评分 ───────────────────────────────────────

export interface KeyResponsivenessSample {
  /** 首 token / 首字节延迟（毫秒，越小越快）。 */
  ttftMs?: number | null;
  /** 本次调用耗时（毫秒，无显式 ttftMs 时作为延迟参考）。 */
  latencyMs?: number | null;
  /** 输出生成速率（tokens / sec，越大越快）。 */
  tps?: number | null;
  /** 输出 token 数（配合 generationDurationMs 或 latencyMs 自动推算 tps）。 */
  outputTokens?: number | null;
  /** 生成阶段耗时（毫秒，配合 outputTokens 计算 tps）。 */
  generationDurationMs?: number | null;
  /** 采样时间戳（毫秒，默认当前时钟）。 */
  now?: number;
}

export interface KeyResponsivenessSnapshot {
  providerId: string;
  fingerprint: string;
  ewmaTtftMs: number | null;
  ewmaTps: number | null;
  ewmaLatencyMs: number | null;
  sampleCount: number;
  lastUpdatedAt: number;
}

export interface KeyResponsivenessScoreOptions {
  /** TTFT 参考中点（毫秒，默认 1,000ms，该值处得分为 0.5）。 */
  referenceTtftMs?: number;
  /** TPS 参考中点（tokens/s，默认 50 tok/s，该值处得分为 0.5）。 */
  referenceTps?: number;
  /** TTFT 权重（默认 0.6）。 */
  ttftWeight?: number;
  /** TPS 权重（默认 0.4）。 */
  tpsWeight?: number;
  /** 未测量（冷启动）Key 默认分数（默认 0.55，保证新 Key 获得自然探测机会又不压过极快热 Key）。 */
  coldStartScore?: number;
}

export interface KeyResponsivenessTrackerOptions {
  /** EWMA 平滑系数（默认 0.3）。 */
  alpha?: number;
  /** 样本陈旧过期时间（默认 15 分钟）。 */
  staleTtlMs?: number;
  /** 最大追踪条目数（默认 5,000）。 */
  maxEntries?: number;
  /** 可选时钟源（默认 `Date.now`）。 */
  now?: () => number;
}

function clampFinite(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.min(max, Math.max(min, value));
}

function ewma(prev: number | null, next: number, alpha: number): number {
  return prev === null ? next : alpha * next + (1 - alpha) * prev;
}

function deriveTps(sample: KeyResponsivenessSample): number | null {
  const direct = clampFinite(sample.tps, MIN_TPS, MAX_TPS);
  if (direct !== null) return direct;

  const tokens =
    typeof sample.outputTokens === "number" &&
    Number.isFinite(sample.outputTokens) &&
    sample.outputTokens > 0
      ? sample.outputTokens
      : null;
  if (tokens === null) return null;

  const genMs = clampFinite(
    sample.generationDurationMs,
    MIN_TTFT_MS,
    MAX_TTFT_MS,
  );
  const durMs =
    genMs ?? clampFinite(sample.latencyMs, MIN_TTFT_MS, MAX_TTFT_MS);
  if (durMs === null) return null;

  return clampFinite((tokens / durMs) * 1_000, MIN_TPS, MAX_TPS);
}

/**
 * 计算单把 Key 的综合响应速度评分（区间 `(0, 1]`，**分值越高表示越快**）。
 *
 * - TTFT 项：`refTtft / (refTtft + ttftMs)`（单调递减，低延迟趋近 1）；
 * - TPS 项：`tps / (tps + refTps)`（单调递增，高吞吐趋近 1）；
 * - 无真实 `ewmaTtftMs` 时降级使用 `ewmaLatencyMs`；两者均缺席时返回 `coldStartScore`。
 */
export function scoreKeyResponsiveness(
  snapshot: KeyResponsivenessSnapshot | null | undefined,
  options: KeyResponsivenessScoreOptions = {},
): number {
  const coldStartScore =
    typeof options.coldStartScore === "number" &&
    Number.isFinite(options.coldStartScore) &&
    options.coldStartScore > 0 &&
    options.coldStartScore <= 1
      ? options.coldStartScore
      : 0.55;

  if (!snapshot) return coldStartScore;

  const refTtft =
    typeof options.referenceTtftMs === "number" &&
    Number.isFinite(options.referenceTtftMs) &&
    options.referenceTtftMs > 0
      ? options.referenceTtftMs
      : 1_000;
  const refTps =
    typeof options.referenceTps === "number" &&
    Number.isFinite(options.referenceTps) &&
    options.referenceTps > 0
      ? options.referenceTps
      : 50;

  const effectiveTtft =
    clampFinite(snapshot.ewmaTtftMs, MIN_TTFT_MS, MAX_TTFT_MS) ??
    clampFinite(snapshot.ewmaLatencyMs, MIN_TTFT_MS, MAX_TTFT_MS);
  const effectiveTps = clampFinite(snapshot.ewmaTps, MIN_TPS, MAX_TPS);

  const ttftScore =
    effectiveTtft !== null ? refTtft / (refTtft + effectiveTtft) : null;
  const tpsScore =
    effectiveTps !== null ? effectiveTps / (effectiveTps + refTps) : null;

  if (ttftScore !== null && tpsScore !== null) {
    const rawTtftW =
      typeof options.ttftWeight === "number" &&
      Number.isFinite(options.ttftWeight) &&
      options.ttftWeight >= 0
        ? options.ttftWeight
        : 0.6;
    const rawTpsW =
      typeof options.tpsWeight === "number" &&
      Number.isFinite(options.tpsWeight) &&
      options.tpsWeight >= 0
        ? options.tpsWeight
        : 0.4;
    const totalW = rawTtftW + rawTpsW;
    if (totalW <= 0) return ttftScore;
    return (rawTtftW * ttftScore + rawTpsW * tpsScore) / totalW;
  }
  if (ttftScore !== null) return ttftScore;
  if (tpsScore !== null) return tpsScore;
  return coldStartScore;
}

/**
 * 轻量级进程内 `(providerId, keyFingerprint)` EWMA 响应速度追踪器。
 */
export class KeyResponsivenessTracker {
  private readonly metrics = new Map<string, KeyResponsivenessSnapshot>();
  private readonly alpha: number;
  private readonly staleTtlMs: number;
  private readonly maxEntries: number;
  private readonly clock: () => number;

  constructor(options: KeyResponsivenessTrackerOptions = {}) {
    this.alpha =
      typeof options.alpha === "number" &&
      Number.isFinite(options.alpha) &&
      options.alpha > 0 &&
      options.alpha <= 1
        ? options.alpha
        : DEFAULT_RESPONSIVENESS_ALPHA;
    this.staleTtlMs =
      typeof options.staleTtlMs === "number" &&
      Number.isFinite(options.staleTtlMs) &&
      options.staleTtlMs > 0
        ? Math.floor(options.staleTtlMs)
        : DEFAULT_RESPONSIVENESS_STALE_TTL_MS;
    this.maxEntries =
      typeof options.maxEntries === "number" &&
      Number.isFinite(options.maxEntries) &&
      options.maxEntries >= 1
        ? Math.floor(options.maxEntries)
        : DEFAULT_RESPONSIVENESS_MAX_ENTRIES;
    this.clock = options.now ?? Date.now;
  }

  /** 记录一次成功调用的 TTFT / 延迟 / 吞吐样本，更新 EWMA。 */
  record(
    providerId: string,
    fingerprint: string,
    sample: KeyResponsivenessSample,
  ): KeyResponsivenessSnapshot | null {
    const pid = providerId.trim();
    const fp = fingerprint.trim();
    if (!pid || !fp) return null;

    const ttft = clampFinite(sample.ttftMs, MIN_TTFT_MS, MAX_TTFT_MS);
    const latency = clampFinite(sample.latencyMs, MIN_TTFT_MS, MAX_TTFT_MS);
    const tps = deriveTps(sample);
    if (ttft === null && latency === null && tps === null) return null;

    const now = sample.now ?? this.clock();
    const key = compositeKey(pid, fp);
    const existing = this.metrics.get(key);
    const isFresh =
      existing !== undefined && now - existing.lastUpdatedAt <= this.staleTtlMs;

    const prev = isFresh ? existing : null;
    const next: KeyResponsivenessSnapshot = {
      providerId: pid,
      fingerprint: fp,
      ewmaTtftMs:
        ttft !== null
          ? ewma(prev?.ewmaTtftMs ?? null, ttft, this.alpha)
          : (prev?.ewmaTtftMs ?? null),
      ewmaTps:
        tps !== null
          ? ewma(prev?.ewmaTps ?? null, tps, this.alpha)
          : (prev?.ewmaTps ?? null),
      ewmaLatencyMs:
        latency !== null
          ? ewma(prev?.ewmaLatencyMs ?? null, latency, this.alpha)
          : (prev?.ewmaLatencyMs ?? null),
      sampleCount: (prev?.sampleCount ?? 0) + 1,
      lastUpdatedAt: now,
    };

    if (this.metrics.has(key)) {
      this.metrics.delete(key);
    } else if (this.metrics.size >= this.maxEntries) {
      const oldestKey = this.metrics.keys().next().value;
      if (oldestKey !== undefined) this.metrics.delete(oldestKey);
    }
    this.metrics.set(key, next);
    return { ...next };
  }

  /** 读取单把 Key 当前有效的 EWMA 快照（过期视作冷启动返回 null）。 */
  getSnapshot(
    providerId: string,
    fingerprint: string,
    now: number = this.clock(),
  ): KeyResponsivenessSnapshot | null {
    const pid = providerId.trim();
    const fp = fingerprint.trim();
    if (!pid || !fp) return null;
    const key = compositeKey(pid, fp);
    const existing = this.metrics.get(key);
    if (!existing) return null;
    if (now - existing.lastUpdatedAt > this.staleTtlMs) {
      this.metrics.delete(key);
      return null;
    }
    return { ...existing };
  }

  /** 清除某 provider 下全部（或指定指纹的）响应指标。 */
  invalidateProvider(providerId: string, fingerprint?: string): number {
    const pid = providerId.trim();
    const fp = typeof fingerprint === "string" ? fingerprint.trim() : "";
    if (!pid) return 0;
    let removed = 0;
    for (const [k, snap] of this.metrics.entries()) {
      if (snap.providerId !== pid) continue;
      if (fp && snap.fingerprint !== fp) continue;
      this.metrics.delete(k);
      removed += 1;
    }
    return removed;
  }

  size(): number {
    return this.metrics.size;
  }

  clear(): void {
    this.metrics.clear();
  }
}
