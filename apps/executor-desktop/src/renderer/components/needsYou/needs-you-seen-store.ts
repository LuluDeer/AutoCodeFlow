/**
 * R16：待我处理显式已读的本地持久化（按「会话::item」水位键）。
 *
 * 纪律：打开列表不写水位；只有显式「标记已读 / 全部已读」触发 onSeenChange 后才落盘。
 * 存储不可用（私密模式 / 配额）时静默退回空水位，不抛错。
 */
import { NEEDS_YOU_SEEN_MAX, markNeedsYouSeen } from './needs-you-model';

export const NEEDS_YOU_SEEN_STORAGE_KEY = 'acf.needs-you.seen.v1';

export interface NeedsYouSeenStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function defaultNeedsYouStorage(): NeedsYouSeenStorage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readNeedsYouSeen(storage: NeedsYouSeenStorage | null | undefined = defaultNeedsYouStorage()): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(NEEDS_YOU_SEEN_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const ids = parsed.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '');
    return markNeedsYouSeen(null, ids, NEEDS_YOU_SEEN_MAX);
  } catch {
    return [];
  }
}

export function writeNeedsYouSeen(
  seen: readonly string[],
  storage: NeedsYouSeenStorage | null | undefined = defaultNeedsYouStorage(),
): void {
  if (!storage) return;
  try {
    const bounded = markNeedsYouSeen(null, seen, NEEDS_YOU_SEEN_MAX);
    storage.setItem(NEEDS_YOU_SEEN_STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    /* 存储不可用：已读状态保留在内存态，不伪造持久化成功 */
  }
}
