/**
 * 轻量持久化契约（R16 范式：load(fallback) + start(getSnapshot) → disposer）。
 *
 * 约定：
 *   - 先 load 再 start：load 把已存快照读回（解析失败回落 fallback）；start 只记下启动基线、
 *     不立刻写回，因此不会因为「载入前的默认值」触发一次假保存把用户数据覆盖掉。
 *   - start 用节流轮询（默认 200ms）观察 getSnapshot 的变化并写回；返回 disposer，调用后停止写回。
 *   - flush 供调用方在关键动作（拖拽结束 / 卸载）时立即同步写回一次。
 *   - 无存储、storage 抛错（隐私模式 / 配额满）一律安全降级，不抛异常。
 */

export interface TabPersistenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface TabPersistenceOptions<T> {
  storage: TabPersistenceStorage | null | undefined;
  key: string;
  /** 轮询节流间隔（ms），默认 200；下限 16。 */
  tickMs?: number;
  serialize?: (snapshot: T) => string;
  /** 解析已存原文；抛错或返回 null/undefined 视为不可用 → 回落 fallback。 */
  parse?: (raw: string, fallback: T) => T | null | undefined;
}

export interface TabPersistence<T> {
  readonly key: string;
  load(fallback: T): T;
  start(getSnapshot: () => T): () => void;
  flush(getSnapshot: () => T): void;
}

export const TAB_PERSISTENCE_TICK_MS = 200;

/**
 * 浏览器存储适配器：每次调用时才去取 window[kind]，因此测试里 clear()/替换存储、
 * 以及隐私模式下 getter 抛错都不会在导入期崩；无 window（SSR）时全部安全空转。
 */
export function browserStorage(kind: 'localStorage' | 'sessionStorage'): TabPersistenceStorage {
  return {
    getItem(key: string): string | null {
      if (typeof window === 'undefined') return null;
      try {
        return window[kind].getItem(key);
      } catch {
        return null;
      }
    },
    setItem(key: string, value: string): void {
      if (typeof window === 'undefined') return;
      try {
        window[kind].setItem(key, value);
      } catch {
        /* 隐私模式或配额不足时静默降级为纯内存态 */
      }
    },
  };
}

export function createTabPersistence<T>(options: TabPersistenceOptions<T>): TabPersistence<T> {
  const { storage, key } = options;
  const tickMs = Math.max(16, options.tickMs ?? TAB_PERSISTENCE_TICK_MS);
  const serialize = options.serialize ?? ((snapshot: T): string => JSON.stringify(snapshot));
  const parse = options.parse;

  const readRaw = (): string | null => {
    if (!storage) return null;
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  };

  const writeRaw = (value: string): boolean => {
    if (!storage) return false;
    try {
      storage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  };

  const encode = (snapshot: T): string | null => {
    try {
      const raw = serialize(snapshot);
      return typeof raw === 'string' ? raw : null;
    } catch {
      return null;
    }
  };

  const load = (fallback: T): T => {
    const raw = readRaw();
    if (raw === null || raw === '') return fallback;
    try {
      if (parse) {
        const parsed = parse(raw, fallback);
        return parsed === null || parsed === undefined ? fallback : parsed;
      }
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  };

  const flush = (getSnapshot: () => T): void => {
    if (!storage) return;
    const encoded = encode(getSnapshot());
    if (encoded !== null) writeRaw(encoded);
  };

  const start = (getSnapshot: () => T): (() => void) => {
    if (!storage) return () => {};
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // 启动基线：只记不写，避免把「载入后的当前值」当成一次变更写回。
    let last = encode(getSnapshot());
    const tick = (): void => {
      if (disposed) return;
      const next = encode(getSnapshot());
      if (next !== null && next !== last && writeRaw(next)) last = next;
      timer = setTimeout(tick, tickMs);
    };
    timer = setTimeout(tick, tickMs);
    return () => {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
  };

  return { key, load, start, flush };
}
