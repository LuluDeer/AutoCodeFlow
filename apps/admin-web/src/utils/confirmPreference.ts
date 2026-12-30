/**
 * R93-G3 · 「不再询问」确认偏好（R16 interface-confirm-preference 范式）。
 *
 * 规则：
 *   · 未知按问：偏好缺失 / 不完整 / 该 key 没记过 → shouldAskConfirm 返回 true（照常询问）；
 *   · 只有**完整设置快照**（{version, entries} 形状齐全且条目均为 boolean）才允许显示
 *     「不再询问」勾选（canOfferDontAskAgain）；存储损坏 → null → 不给勾选（仍照常询问）；
 *   · 写偏好失败必须报错（rememberDontAskAgain 返回 ok:false，由调用方 toast）——不静默。
 *
 * 纯函数 + 显式注入 storage（不直接摸 window），便于单测。
 */
export const CONFIRM_PREFERENCE_KEY = 'acf.confirm-preference.v1';
export const CONFIRM_PREFERENCE_VERSION = 1;

export interface ConfirmPreferenceSnapshot {
  version: number;
  entries: Record<string, boolean>;
}

export interface ConfirmPreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 完整快照判定：version 匹配 + entries 为普通对象 + 每个条目都是 boolean。 */
export function isCompleteConfirmSnapshot(value: unknown): value is ConfirmPreferenceSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (rec.version !== CONFIRM_PREFERENCE_VERSION) return false;
  const entries = rec.entries;
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return false;
  return Object.values(entries as Record<string, unknown>).every((v) => typeof v === 'boolean');
}

/** 只有完整快照才允许给「不再询问」勾选。 */
export function canOfferDontAskAgain(pref: ConfirmPreferenceSnapshot | null | undefined): boolean {
  return isCompleteConfirmSnapshot(pref);
}

/** 该不该问：只有显式记过「不再询问」（entry === true）才不问；其余一律照常问。 */
export function shouldAskConfirm(
  pref: ConfirmPreferenceSnapshot | null | undefined,
  key: string,
): boolean {
  if (!isCompleteConfirmSnapshot(pref)) return true;
  if (typeof key !== 'string' || !key.trim()) return true;
  return pref.entries[key] !== true;
}

/** 浏览器 localStorage 适配（懒取 window；抛错返回 null → 按「未知」处理）。 */
export function defaultConfirmPreferenceStorage(): ConfirmPreferenceStorage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** 读偏好：存储为空 → 完整空快照；坏 JSON / 形状不完整 / 读失败 → null（未知）。 */
export function readConfirmPreference(
  storage: ConfirmPreferenceStorage | null | undefined,
): ConfirmPreferenceSnapshot | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(CONFIRM_PREFERENCE_KEY);
  } catch {
    return null;
  }
  if (raw === null || raw === '') {
    return { version: CONFIRM_PREFERENCE_VERSION, entries: {} };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isCompleteConfirmSnapshot(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export interface RememberConfirmResult {
  ok: boolean;
  snapshot?: ConfirmPreferenceSnapshot;
}

/** 记下「不再询问」：写失败返回 ok:false（调用方必须 toast，不许静默）。 */
export function rememberDontAskAgain(
  storage: ConfirmPreferenceStorage | null | undefined,
  key: string,
): RememberConfirmResult {
  if (!storage || typeof key !== 'string' || !key.trim()) return { ok: false };
  const current = readConfirmPreference(storage);
  const base: ConfirmPreferenceSnapshot = current ?? {
    version: CONFIRM_PREFERENCE_VERSION,
    entries: {},
  };
  const next: ConfirmPreferenceSnapshot = {
    version: CONFIRM_PREFERENCE_VERSION,
    entries: { ...base.entries, [key]: true },
  };
  try {
    storage.setItem(CONFIRM_PREFERENCE_KEY, JSON.stringify(next));
    return { ok: true, snapshot: next };
  } catch {
    return { ok: false };
  }
}
