/**
 * C15（Wave 29）员工会话**本机置顶** —— 渲染层纯函数（无 React / 无 IPC / 不碰 window）。
 *
 * 存储：localStorage `acf.employee.pinned.<employeeId>`，值 = sessionId 数组（JSON）。
 *   - 顺序 = 置顶先后（**尾部最新**）；上限 `SESSION_PIN_MAX = 50`，超出时 **FIFO 淘汰最旧**（丢头部）。
 *   - 按员工分键：不同员工的置顶互不串（同一员工换 key 只换后缀，不共用一条记录）。
 *
 * 容错（与 `notification-center-view.ts` 的已读水位同口径：**绝不抛**）：
 *   - 坏 JSON / 非数组 / 含非法项 / 数组长度超上限 → 视为**损坏**：回退空集，并尽力清理该键
 *     （有 removeItem 就删键，否则写回 `[]`），返回 `storage: 'corrupt'` 供 UI 给一行提示；
 *   - storage 缺失（调用方传 null）或 getItem/setItem 抛错（隐私模式 / 配额满 / 只读）
 *     → 退化到**本进程内存**（`storage: 'unavailable'`），页面不崩，只是不跨重启；
 *   - 空员工 id 一律不落盘（避免写出一条没有归属的共享键）。
 *
 * 本模块只做「集合 + 排序」，不写任何业务状态：置顶**不**改过滤/分页语义，
 * 也只影响渲染顺序（见 `reorderWithPins`）。
 */

export const SESSION_PIN_KEY_PREFIX = 'acf.employee.pinned.';
/** 每个员工的置顶集合上限（超出按 FIFO 淘汰最旧的置顶）。 */
export const SESSION_PIN_MAX = 50;
/** 单个 sessionId 的长度上限（UUID 远小于此；防手改脏数据撑爆存储）。 */
export const SESSION_PIN_ID_MAX = 120;

/** 调用方注入的存储（通常是 `window.localStorage`；测试里注入内存替身）。 */
export interface PinsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/**
 * 存储健康态：
 *  - `ok` 读写正常；
 *  - `unavailable` 没有持久化存储或读写抛错（已退化到内存）；
 *  - `corrupt` 键内内容非法，已回退空集并清理。
 */
export type PinsStorageState = 'ok' | 'unavailable' | 'corrupt';

/** 读置顶的结果快照。 */
export interface PinsSnapshot {
  employeeId: string;
  ids: string[];
  storage: PinsStorageState;
}

/** 切换置顶的结果：新集合 + 切换后是否置顶 + 是否真的落到持久化存储。 */
export interface PinToggleResult extends PinsSnapshot {
  pinned: boolean;
  persisted: boolean;
}

/** 解析出的集合 + 健康态（`parsePinnedIds` 的返回）。 */
export interface ParsedPinnedIds {
  ids: string[];
  storage: PinsStorageState;
}

/** localStorage 不可用时本进程内的兜底（与已读水位的 memory Map 同形态）。 */
const memoryPins = new Map<string, string[]>();

function normalizeEmployeeId(employeeId: unknown): string {
  return typeof employeeId === 'string' ? employeeId.trim() : '';
}

/** 归一单条 sessionId：非字符串 / 空白 / 超长 → null。 */
function normalizePinId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const id = value.trim();
  if (!id || id.length > SESSION_PIN_ID_MAX) return null;
  return id;
}

/** 存储键（导出供 selftest 断言命名稳定性；空 employeeId 只得到前缀）。 */
export function sessionPinStorageKey(employeeId: string): string {
  return `${SESSION_PIN_KEY_PREFIX}${normalizeEmployeeId(employeeId)}`;
}

/**
 * 集合归一：只留合法短字符串、去重（保留首次出现）、超上限保留**最新**的 max 条。
 * 非数组 → []（不抛）。
 */
export function normalizePinnedIds(
  ids: readonly unknown[] | null | undefined,
  max: number = SESSION_PIN_MAX,
): string[] {
  if (!Array.isArray(ids)) return [];
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : SESSION_PIN_MAX;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = normalizePinId(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out.length > limit ? out.slice(out.length - limit) : out;
}

/**
 * 解析 localStorage 原值为集合。
 * 空值 / 从未写过 → `{ ids: [], storage: 'ok' }`（不是损坏）；
 * 坏 JSON / 非数组 / 含非法项 / **长度超上限** → `{ ids: [], storage: 'corrupt' }`。
 */
export function parsePinnedIds(
  raw: unknown,
  max: number = SESSION_PIN_MAX,
): ParsedPinnedIds {
  if (typeof raw !== 'string' || raw.trim() === '') return { ids: [], storage: 'ok' };
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : SESSION_PIN_MAX;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ids: [], storage: 'corrupt' };
  }
  if (!Array.isArray(parsed)) return { ids: [], storage: 'corrupt' };
  // 超限不是本模块写出来的（写入侧永远夹到上限）：按损坏处理，回退空集。
  if (parsed.length > limit) return { ids: [], storage: 'corrupt' };
  for (const value of parsed) {
    if (!normalizePinId(value)) return { ids: [], storage: 'corrupt' };
  }
  return { ids: normalizePinnedIds(parsed, limit), storage: 'ok' };
}

/**
 * 读某员工的置顶集合（含健康态）。
 * `storage` 省略 / null ⇒ 只用内存兜底（`unavailable`）；传对象则尝试读，抛错同样兜底。
 */
export function readPinsState(
  employeeId: string,
  storage?: PinsStorage | null,
): PinsSnapshot {
  const id = normalizeEmployeeId(employeeId);
  if (!id) return { employeeId: '', ids: [], storage: 'ok' };
  const key = sessionPinStorageKey(id);
  const fromMemory = (): PinsSnapshot => ({
    employeeId: id,
    ids: [...(memoryPins.get(key) ?? [])],
    storage: 'unavailable',
  });
  if (storage === undefined || storage === null) return fromMemory();

  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return fromMemory();
  }

  const parsed = parsePinnedIds(raw);
  if (parsed.storage === 'corrupt') {
    // 清理：能删就删，删不掉就写空数组；都失败也不抛（UI 只拿到空集 + 提示）。
    try {
      if (typeof storage.removeItem === 'function') storage.removeItem(key);
      else storage.setItem(key, '[]');
    } catch {
      /* 忽略：清理失败不影响「回退空集」这个结论 */
    }
    memoryPins.set(key, []);
    return { employeeId: id, ids: [], storage: 'corrupt' };
  }

  memoryPins.set(key, parsed.ids);
  // 归一后与原文不同（手工改过 / 有重复项）⇒ 顺手写回归一结果（best-effort）。
  if (typeof raw === 'string' && raw !== JSON.stringify(parsed.ids)) {
    try {
      storage.setItem(key, JSON.stringify(parsed.ids));
    } catch {
      /* 忽略：写不回去也不影响本次读到的集合 */
    }
  }
  return { employeeId: id, ids: parsed.ids, storage: 'ok' };
}

/** 读某员工的置顶集合（只要 id 列表；存储问题一律回退空集/内存）。 */
export function readPins(employeeId: string, storage?: PinsStorage | null): string[] {
  return readPinsState(employeeId, storage).ids;
}

/**
 * 写某员工的置顶集合。返回 true 只在**真的写进调用方给的 storage** 时；
 * 空员工 id / 无 storage / 写抛错 → false（仍更新内存兜底，本次会话内有效）。
 */
export function writePins(
  employeeId: string,
  ids: readonly unknown[] | null | undefined,
  storage?: PinsStorage | null,
): boolean {
  const id = normalizeEmployeeId(employeeId);
  if (!id) return false;
  const key = sessionPinStorageKey(id);
  const normalized = normalizePinnedIds(ids);
  memoryPins.set(key, normalized);
  if (storage === undefined || storage === null) return false;
  try {
    storage.setItem(key, JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

/** 该会话是否在置顶集合里。 */
export function isPinned(
  pinnedIds: readonly unknown[] | null | undefined,
  sessionId: string,
): boolean {
  const sid = normalizePinId(sessionId);
  if (!sid || !Array.isArray(pinnedIds)) return false;
  return pinnedIds.some((value) => normalizePinId(value) === sid);
}

/**
 * 切换一条置顶：已置顶 → 移除（其余保持原顺序）；未置顶 → 追加到**尾部**（最新），
 * 超出上限按 FIFO 淘汰最旧的置顶。
 */
export function togglePin(
  employeeId: string,
  sessionId: string,
  storage?: PinsStorage | null,
): PinToggleResult {
  const id = normalizeEmployeeId(employeeId);
  const sid = normalizePinId(sessionId);
  if (!id || !sid) {
    const snapshot = readPinsState(id, storage);
    return { ...snapshot, pinned: false, persisted: false };
  }
  const before = readPinsState(id, storage);
  const nextIds = normalizePinnedIds(
    isPinned(before.ids, sid)
      ? before.ids.filter((pin) => pin !== sid)
      : [...before.ids, sid],
  );
  const persisted = writePins(id, nextIds, storage);
  return {
    employeeId: id,
    ids: nextIds,
    pinned: isPinned(nextIds, sid),
    persisted,
    storage: before.storage,
  };
}

/**
 * 清空某员工的全部置顶。返回 true 只在确实删掉/写空持久化键时；
 * 内存兜底一定被清空（无 storage / 写抛错时返回 false，UI 给降级提示）。
 */
export function clearPins(employeeId: string, storage?: PinsStorage | null): boolean {
  const id = normalizeEmployeeId(employeeId);
  if (!id) return false;
  const key = sessionPinStorageKey(id);
  memoryPins.delete(key);
  if (storage === undefined || storage === null) return false;
  try {
    if (typeof storage.removeItem === 'function') storage.removeItem(key);
    else storage.setItem(key, '[]');
    return true;
  } catch {
    return false;
  }
}

/**
 * 渲染排序：置顶项排最前，**组内保持传入的原相对顺序**；非置顶项同样保持原序。
 * 纯函数：不改入参、不新增/丢弃行；没有置顶（或置顶 id 一个都没命中）时返回原序副本。
 */
export function reorderWithPins<T extends { sessionId: string }>(
  items: readonly T[] | null | undefined,
  pinnedIds: readonly unknown[] | ReadonlySet<string> | null | undefined,
): T[] {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const pins =
    pinnedIds instanceof Set
      ? new Set(normalizePinnedIds([...pinnedIds]))
      : new Set(normalizePinnedIds(pinnedIds as readonly unknown[] | null | undefined));
  if (pins.size === 0) return [...list];

  const pinned: T[] = [];
  const rest: T[] = [];
  for (const item of list) {
    if (item && typeof item.sessionId === 'string' && pins.has(item.sessionId.trim())) pinned.push(item);
    else rest.push(item);
  }
  if (pinned.length === 0) return [...list];
  return [...pinned, ...rest];
}
