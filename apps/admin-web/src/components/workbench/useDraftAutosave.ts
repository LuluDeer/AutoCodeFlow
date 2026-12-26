/**
 * UX-WORKBENCH-POWERKEYS：工作台输入框草稿防抖抗丢 Hook（localStorage 持久化）。
 *
 * ── 核心能力 ──────────────────────────────────────────────────────────────────
 *   1. 按 sessionKey（'new' 或 sessionId）隔离存储，350ms 防抖落盘，避免每次击键同步写盘；
 *   2. 切换会话 / 页面卸载（unmount / pagehide / beforeunload）前自动 flush 未落盘草稿，
 *      防止 350ms 窗口内切会话或刷新丢字；
 *   3. 切回已有草稿的会话时自动恢复并返回 { restoredDraft, dismissRestored, clearDraft, saveDraft }；
 *   4. 内置 30 条 LRU 上限（读/写均刷新 lastAccessedAt）与 7 天 TTL 自动淘汰；
 *   5. 全路径 try/catch 容错：无痕模式禁用、JSON 损坏、QuotaExceededError 均安全降级不抛错。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

export const DRAFT_AUTOSAVE_STORAGE_KEY = 'acf.workbench.drafts.v1';
export const DRAFT_AUTOSAVE_DEBOUNCE_MS = 350;
export const DRAFT_AUTOSAVE_MAX_ENTRIES = 30;
export const DRAFT_AUTOSAVE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 单条草稿保护上限（避免极端粘贴撑爆 localStorage 配额）。 */
export const DRAFT_AUTOSAVE_MAX_CHARS = 100_000;

export type DraftStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface PersistedDraftEntry {
  text: string;
  updatedAt: number;
  lastAccessedAt: number;
}

interface PersistedDraftStore {
  version: 1;
  entries: Record<string, PersistedDraftEntry>;
}

export interface DraftStoreConfig {
  storageKey?: string;
  maxEntries?: number;
  ttlMs?: number;
  now?: () => number;
  storage?: DraftStorageLike | null;
}

export interface UseDraftAutosaveOptions extends DraftStoreConfig {
  /** 防抖延迟（ms，默认 350）。 */
  debounceMs?: number;
  /** 是否启用自动保存与恢复（默认 true）。 */
  enabled?: boolean;
  /** 挂载或切回会话恢复出非空草稿时的可选回调。 */
  onRestore?: (draft: string, sessionKey: string) => void;
}

export interface UseDraftAutosaveResult {
  /** 当前会话恢复出的草稿内容；无草稿或已 dismissRestored 时为 null。 */
  restoredDraft: string | null;
  /** 关闭恢复提示状态，但保留 localStorage 中草稿。 */
  dismissRestored: () => void;
  /** 取消未落盘防抖、立即清除指定（默认当前）会话草稿并重置 restoredDraft。 */
  clearDraft: (targetSessionKey?: string | null) => void;
  /** 防抖（默认 350ms）持久化当前会话草稿；传入空/纯空白时在落盘时清除记录。 */
  saveDraft: (text: string) => void;
  /** 立即将尚未落盘的防抖草稿刷入存储。 */
  flushDraft: () => void;
  /** 归一化后的当前会话键（'new' 或 trim 后的 sessionId）。 */
  sessionKey: string;
}

/** 将会话标识归一化为稳定草稿键（空值统一归入 'new'）。 */
export function normalizeDraftSessionKey(sessionKey: string | null | undefined): string {
  if (typeof sessionKey !== 'string') return 'new';
  const trimmed = sessionKey.trim();
  return trimmed.length > 0 ? trimmed : 'new';
}

function resolveStorage(override?: DraftStorageLike | null): DraftStorageLike | null {
  if (override !== undefined) return override;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function sanitizePositiveInt(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback;
}

/**
 * 纯函数：执行 7 天 TTL 过滤 + 30 条 LRU 裁剪，返回清洗后的条目映射与是否发生变更。
 */
export function pruneDraftEntries(
  rawEntries: Record<string, unknown>,
  nowMs: number,
  maxEntries = DRAFT_AUTOSAVE_MAX_ENTRIES,
  ttlMs = DRAFT_AUTOSAVE_TTL_MS,
): { entries: Record<string, PersistedDraftEntry>; mutated: boolean } {
  const validPairs: Array<[string, PersistedDraftEntry]> = [];
  let mutated = false;

  for (const [key, value] of Object.entries(rawEntries)) {
    if (!key || !value || typeof value !== 'object') {
      mutated = true;
      continue;
    }
    const candidate = value as Partial<PersistedDraftEntry>;
    const text = typeof candidate.text === 'string' ? candidate.text : '';
    const updatedAt = typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
      ? candidate.updatedAt
      : Number.NaN;
    const lastAccessedAt =
      typeof candidate.lastAccessedAt === 'number' && Number.isFinite(candidate.lastAccessedAt)
        ? candidate.lastAccessedAt
        : updatedAt;

    if (
      text.trim().length === 0 ||
      !Number.isFinite(updatedAt) ||
      nowMs - updatedAt >= ttlMs
    ) {
      mutated = true;
      continue;
    }

    const boundedText =
      text.length > DRAFT_AUTOSAVE_MAX_CHARS ? text.slice(0, DRAFT_AUTOSAVE_MAX_CHARS) : text;
    if (boundedText.length !== text.length || lastAccessedAt !== candidate.lastAccessedAt) {
      mutated = true;
    }

    validPairs.push([
      key,
      {
        text: boundedText,
        updatedAt,
        lastAccessedAt,
      },
    ]);
  }

  const cap = Math.max(1, sanitizePositiveInt(maxEntries, DRAFT_AUTOSAVE_MAX_ENTRIES));
  if (validPairs.length > cap) {
    mutated = true;
    validPairs.sort(([, a], [, b]) => {
      if (b.lastAccessedAt !== a.lastAccessedAt) return b.lastAccessedAt - a.lastAccessedAt;
      return b.updatedAt - a.updatedAt;
    });
    validPairs.length = cap;
  }

  const entries: Record<string, PersistedDraftEntry> = {};
  for (const [k, entry] of validPairs) {
    entries[k] = entry;
  }
  return { entries, mutated };
}

function readRawStore(
  storage: DraftStorageLike | null,
  storageKey: string,
  nowMs: number,
  maxEntries: number,
  ttlMs: number,
): { entries: Record<string, PersistedDraftEntry>; mutated: boolean } {
  if (!storage) return { entries: {}, mutated: false };
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return { entries: {}, mutated: false };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { entries: {}, mutated: true };
    }
    const candidate = parsed as { version?: unknown; entries?: unknown };
    const rawEntries =
      candidate.entries && typeof candidate.entries === 'object' && !Array.isArray(candidate.entries)
        ? (candidate.entries as Record<string, unknown>)
        : null;
    if (!rawEntries) {
      return { entries: {}, mutated: true };
    }
    return pruneDraftEntries(rawEntries, nowMs, maxEntries, ttlMs);
  } catch {
    return { entries: {}, mutated: false };
  }
}

function writeRawStore(
  storage: DraftStorageLike | null,
  storageKey: string,
  entries: Record<string, PersistedDraftEntry>,
  preferredKey?: string,
): boolean {
  if (!storage) return false;
  const keys = Object.keys(entries);
  if (keys.length === 0) {
    try {
      storage.removeItem(storageKey);
      return true;
    } catch {
      return false;
    }
  }

  const serialize = (map: Record<string, PersistedDraftEntry>) =>
    JSON.stringify({ version: 1, entries: map } satisfies PersistedDraftStore);

  try {
    storage.setItem(storageKey, serialize(entries));
    return true;
  } catch {
    // QuotaExceededError 等写入异常：尝试仅保留最近半数/当前条目后二次落盘，仍失败则静默降级
    try {
      const sorted = Object.entries(entries).sort(([, a], [, b]) => {
        if (b.lastAccessedAt !== a.lastAccessedAt) return b.lastAccessedAt - a.lastAccessedAt;
        return b.updatedAt - a.updatedAt;
      });
      const halfCap = Math.max(1, Math.floor(sorted.length / 2));
      const trimmed: Record<string, PersistedDraftEntry> = {};
      for (const [k, v] of sorted.slice(0, halfCap)) {
        trimmed[k] = v;
      }
      if (preferredKey && entries[preferredKey] && !trimmed[preferredKey]) {
        trimmed[preferredKey] = entries[preferredKey];
      }
      storage.setItem(storageKey, serialize(trimmed));
      return true;
    } catch {
      if (preferredKey && entries[preferredKey]) {
        try {
          storage.setItem(storageKey, serialize({ [preferredKey]: entries[preferredKey] }));
          return true;
        } catch {
          return false;
        }
      }
      return false;
    }
  }
}

/** 读取并刷新指定会话草稿的 LRU 访问时间；无有效记录或过期返回 null。 */
export function readPersistedDraft(
  sessionKey: string | null | undefined,
  config: DraftStoreConfig = {},
): string | null {
  const key = normalizeDraftSessionKey(sessionKey);
  const storage = resolveStorage(config.storage);
  if (!storage) return null;

  const storageKey = config.storageKey ?? DRAFT_AUTOSAVE_STORAGE_KEY;
  const maxEntries = sanitizePositiveInt(config.maxEntries, DRAFT_AUTOSAVE_MAX_ENTRIES);
  const ttlMs = sanitizePositiveInt(config.ttlMs, DRAFT_AUTOSAVE_TTL_MS);
  const nowMs = (config.now ?? Date.now)();

  const { entries, mutated } = readRawStore(storage, storageKey, nowMs, maxEntries, ttlMs);
  const hit = entries[key];
  if (!hit) {
    if (mutated) {
      writeRawStore(storage, storageKey, entries);
    }
    return null;
  }

  // 命中后刷新 lastAccessedAt，维持真正的 LRU 顺序
  entries[key] = { ...hit, lastAccessedAt: nowMs };
  writeRawStore(storage, storageKey, entries, key);
  return hit.text;
}

/** 写入或删除指定会话草稿（含 TTL 清理 + LRU 裁剪），永不抛错。 */
export function writePersistedDraft(
  sessionKey: string | null | undefined,
  text: string,
  config: DraftStoreConfig = {},
): boolean {
  const key = normalizeDraftSessionKey(sessionKey);
  const storage = resolveStorage(config.storage);
  if (!storage) return false;

  const storageKey = config.storageKey ?? DRAFT_AUTOSAVE_STORAGE_KEY;
  const maxEntries = sanitizePositiveInt(config.maxEntries, DRAFT_AUTOSAVE_MAX_ENTRIES);
  const ttlMs = sanitizePositiveInt(config.ttlMs, DRAFT_AUTOSAVE_TTL_MS);
  const nowMs = (config.now ?? Date.now)();

  const { entries } = readRawStore(storage, storageKey, nowMs, maxEntries, ttlMs);

  if (typeof text !== 'string' || text.trim().length === 0) {
    if (key in entries) {
      delete entries[key];
    }
    return writeRawStore(storage, storageKey, entries);
  }

  const boundedText =
    text.length > DRAFT_AUTOSAVE_MAX_CHARS ? text.slice(0, DRAFT_AUTOSAVE_MAX_CHARS) : text;
  entries[key] = {
    text: boundedText,
    updatedAt: nowMs,
    lastAccessedAt: nowMs,
  };

  const pruned = pruneDraftEntries(entries, nowMs, maxEntries, ttlMs);
  return writeRawStore(storage, storageKey, pruned.entries, key);
}

/** 删除指定会话的持久化草稿，永不抛错。 */
export function removePersistedDraft(
  sessionKey: string | null | undefined,
  config: DraftStoreConfig = {},
): boolean {
  return writePersistedDraft(sessionKey, '', config);
}

export function useDraftAutosave(
  sessionKey: string | null | undefined,
  options: UseDraftAutosaveOptions = {},
): UseDraftAutosaveResult {
  const normalizedKey = normalizeDraftSessionKey(sessionKey);
  const {
    debounceMs = DRAFT_AUTOSAVE_DEBOUNCE_MS,
    maxEntries = DRAFT_AUTOSAVE_MAX_ENTRIES,
    ttlMs = DRAFT_AUTOSAVE_TTL_MS,
    storageKey = DRAFT_AUTOSAVE_STORAGE_KEY,
    enabled = true,
    onRestore,
    now,
    storage,
  } = options;

  const configRef = useRef<DraftStoreConfig>({
    storageKey,
    maxEntries,
    ttlMs,
    now,
    storage,
  });
  configRef.current = { storageKey, maxEntries, ttlMs, now, storage };

  const onRestoreRef = useRef(onRestore);
  onRestoreRef.current = onRestore;

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const debounceMsRef = useRef(debounceMs);
  debounceMsRef.current = debounceMs;

  const activeKeyRef = useRef(normalizedKey);
  const prevKeyRef = useRef(normalizedKey);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<{ key: string; text: string } | null>(null);

  const [restoredDraft, setRestoredDraft] = useState<string | null>(() => {
    if (!enabled) return null;
    return readPersistedDraft(normalizedKey, configRef.current);
  });

  // 首次挂载若存在已恢复草稿，通知可选 onRestore 回调一次
  const initialNotifiedRef = useRef(false);
  useEffect(() => {
    if (initialNotifiedRef.current) return;
    initialNotifiedRef.current = true;
    if (enabled && restoredDraft !== null) {
      onRestoreRef.current?.(restoredDraft, normalizedKey);
    }
  }, [enabled, normalizedKey, restoredDraft]);

  const cancelPendingTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const flushDraft = useCallback(() => {
    cancelPendingTimer();
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (!pending || !enabledRef.current) return;
    writePersistedDraft(pending.key, pending.text, configRef.current);
  }, [cancelPendingTimer]);

  // 切换 sessionKey 时：先同步 flush 上一会话未落盘防抖草稿，再读取目标会话草稿
  useEffect(() => {
    activeKeyRef.current = normalizedKey;
    if (prevKeyRef.current === normalizedKey) {
      if (!enabled) {
        setRestoredDraft(null);
      }
      return;
    }

    flushDraft();
    prevKeyRef.current = normalizedKey;

    if (!enabled) {
      setRestoredDraft(null);
      return;
    }

    const loaded = readPersistedDraft(normalizedKey, configRef.current);
    setRestoredDraft(loaded);
    if (loaded !== null) {
      onRestoreRef.current?.(loaded, normalizedKey);
    }
  }, [enabled, flushDraft, normalizedKey]);

  // 页面刷新 / 隐藏 / 卸载时同步 flush，防止 350ms 防抖窗口内丢失输入
  useEffect(() => {
    if (typeof window === 'undefined') {
      return () => {
        flushDraft();
      };
    }
    const handleFlush = () => {
      flushDraft();
    };
    window.addEventListener('pagehide', handleFlush);
    window.addEventListener('beforeunload', handleFlush);
    return () => {
      window.removeEventListener('pagehide', handleFlush);
      window.removeEventListener('beforeunload', handleFlush);
      flushDraft();
    };
  }, [flushDraft]);

  const saveDraft = useCallback(
    (text: string) => {
      if (!enabledRef.current) return;
      const targetKey = activeKeyRef.current;
      cancelPendingTimer();
      pendingRef.current = { key: targetKey, text };
      const delay = sanitizePositiveInt(debounceMsRef.current, DRAFT_AUTOSAVE_DEBOUNCE_MS);
      if (delay === 0) {
        flushDraft();
        return;
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        const pending = pendingRef.current;
        pendingRef.current = null;
        if (!pending || !enabledRef.current) return;
        writePersistedDraft(pending.key, pending.text, configRef.current);
      }, delay);
    },
    [cancelPendingTimer, flushDraft],
  );

  const dismissRestored = useCallback(() => {
    setRestoredDraft(null);
  }, []);

  const clearDraft = useCallback(
    (targetSessionKey?: string | null) => {
      const targetKey =
        targetSessionKey === undefined
          ? activeKeyRef.current
          : normalizeDraftSessionKey(targetSessionKey);

      if (pendingRef.current && pendingRef.current.key === targetKey) {
        cancelPendingTimer();
        pendingRef.current = null;
      }

      removePersistedDraft(targetKey, configRef.current);

      if (targetKey === activeKeyRef.current) {
        setRestoredDraft(null);
      }
    },
    [cancelPendingTimer],
  );

  return {
    restoredDraft,
    dismissRestored,
    clearDraft,
    saveDraft,
    flushDraft,
    sessionKey: normalizedKey,
  };
}

export default useDraftAutosave;
