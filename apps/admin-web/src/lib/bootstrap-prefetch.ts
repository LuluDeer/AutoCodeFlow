/**
 * 启动预取（R4 范式：prefetchInitialBootstrap + takePrefetchedBootstrap 一次消费即清）。
 *
 * 首屏真正缺的那一份 bootstrap 数据是「当前登录用户档案」——MainLayout 的
 * useShellProfileSync 在 user.role 未知时会 GET /auth/profile（决定菜单角色门与
 * RequireAdmin 的 role 判定）。这里在应用启动时提前发起该请求（不阻塞渲染），
 * 首个消费方 take() 命中就直接用；命中不到（未登录 / 过期 / 已被消费 / 失败）
 * 返回 null，由调用方回退正常请求。
 */
import { authApi } from '../api/auth';
import { useAuthStore, type AuthUser } from '../store/auth';

export interface BootstrapPrefetchOptions<T> {
  fetch: () => Promise<T>;
  /** 注入时钟，便于测试。 */
  now?: () => number;
  /** 预取结果可被消费的窗口（毫秒）；超过窗口 take() 返回 null。 */
  ttlMs?: number;
}

export interface BootstrapPrefetch<T> {
  /** 发起（或复用未过期、未消费的）预取；不阻塞调用方。 */
  prefetch: () => Promise<T> | null;
  /** 取走预取结果（一次消费即清）；无缓存或已过期返回 null。 */
  take: () => Promise<T> | null;
}

/** 预取结果可被消费的默认窗口。 */
export const BOOTSTRAP_PREFETCH_TTL_MS = 30_000;

interface PrefetchEntry<T> {
  promise: Promise<T>;
  startedAt: number;
}

export function createBootstrapPrefetch<T>(
  options: BootstrapPrefetchOptions<T>,
): BootstrapPrefetch<T> {
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? BOOTSTRAP_PREFETCH_TTL_MS;
  let entry: PrefetchEntry<T> | null = null;

  const isExpired = (candidate: PrefetchEntry<T>): boolean =>
    now() - candidate.startedAt >= ttlMs;

  const prefetch = (): Promise<T> | null => {
    if (entry && !isExpired(entry)) return entry.promise;
    const startedAt = now();
    let raw: Promise<T>;
    try {
      raw = Promise.resolve(options.fetch());
    } catch (err) {
      entry = null;
      return Promise.reject(err);
    }
    const guarded = raw.catch((err: unknown) => {
      // 失败不缓存：清掉这次预取，下一次 prefetch / take 可以重新发请求。
      if (entry && entry.promise === guarded) entry = null;
      throw err;
    });
    // 预取可能没有消费方（例如角色已持久化）：吞掉未处理拒绝，避免 unhandledrejection。
    guarded.catch(() => undefined);
    entry = { promise: guarded, startedAt };
    return guarded;
  };

  const take = (): Promise<T> | null => {
    const current = entry;
    if (!current) return null;
    entry = null;
    if (isExpired(current)) return null;
    return current.promise;
  };

  return { prefetch, take };
}

const profilePrefetch = createBootstrapPrefetch<AuthUser>({
  fetch: () => authApi.me(),
});

/**
 * 应用启动时调用一次（main.tsx）：只在「已登录且角色尚未知」时预取——
 * 这两个条件不同时满足时，首屏本来也不会打 /auth/profile。
 */
export function prefetchBootstrap(): void {
  const { token, user } = useAuthStore.getState();
  if (!token || user?.role) return;
  void profilePrefetch.prefetch()?.catch(() => undefined);
}

/** 首屏消费方（useShellProfileSync）调用：命中就用预取；未命中返回 null 走正常请求。 */
export function takePrefetchedBootstrap(): Promise<AuthUser> | null {
  return profilePrefetch.take();
}

/** 仅测试用：清掉模块级单例里残留的预取条目。 */
export function __resetBootstrapPrefetchForTest(): void {
  profilePrefetch.take();
}

