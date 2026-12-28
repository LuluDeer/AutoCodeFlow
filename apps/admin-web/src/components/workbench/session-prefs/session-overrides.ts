/**
 * R40-S8：员工会话本地置顶 / 归档 / 重命名的纯函数模型（无 React 依赖）。
 *
 * 持久化形状（按 sessionId 索引）：
 * ```ts
 * { [sessionId]: { pinned?: boolean; archived?: boolean; customTitle?: string } }
 * ```
 *
 * 语义边界：
 * - 只改本地视图投影，不产生任何请求、不改 API 类型、不动服务端返回顺序；
 * - 坏值 / 非对象 / 未知字段一律剔除；整条记录三个字段都空时删除；
 * - 排序：置顶优先，同组内保持调用方传入的原始相对顺序（稳定排序）；
 * - 归档会话默认隐藏，`applySessionOverrides` 把它们单独分到 `archived` 桶，
 *   由视图层决定是否在「已归档」分组展示。
 */
import { sessionFallbackTitle } from '../../../pages/workbench/format';
import type { WorkbenchSessionListItem } from '../../../pages/workbench/types-public';
import { safeReadJson, safeWriteJson, scopedStorageKey } from './storage';

const STORAGE_KEY = 'acf.workbench.session-overrides.v1';

export interface SessionOverride {
  pinned?: boolean;
  archived?: boolean;
  /** 自定义显示名；留空/纯空白表示恢复默认名（不落库）。 */
  customTitle?: string;
}

export type SessionOverrideMap = Record<string, SessionOverride>;

/** 列表行的视图投影：默认标题 + 覆盖态 + 自定义标题。 */
export interface SessionView<T extends WorkbenchSessionListItem> {
  item: T;
  displayTitle: string;
  pinned: boolean;
  archived: boolean;
  customTitle?: string;
}

/** 归一化单条覆盖记录；非法 → null。 */
export function normalizeOverride(raw: unknown): SessionOverride | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const pinned = typeof record.pinned === 'boolean' ? record.pinned : undefined;
  const archived =
    typeof record.archived === 'boolean' ? record.archived : undefined;
  const title =
    typeof record.customTitle === 'string' ? record.customTitle.trim() : '';
  const customTitle = title || undefined;
  if (
    pinned === undefined &&
    archived === undefined &&
    customTitle === undefined
  )
    return null;
  return {
    ...(pinned !== undefined ? { pinned } : {}),
    ...(archived !== undefined ? { archived } : {}),
    ...(customTitle !== undefined ? { customTitle } : {}),
  };
}

/** 归一化整份持久化映射；坏值 / 非对象 → 空映射。 */
export function normalizeOverrides(raw: unknown): SessionOverrideMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: SessionOverrideMap = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof id !== 'string' || !id) continue;
    const normalized = normalizeOverride(value);
    if (normalized) out[id] = normalized;
  }
  return out;
}

/** 读取本地覆盖映射；JSON 损坏 / 不可用 → 空映射。 */
export function loadOverrides(): SessionOverrideMap {
  return normalizeOverrides(safeReadJson(scopedStorageKey(STORAGE_KEY)));
}

/** 写回本地覆盖映射；写入异常静默。 */
export function saveOverrides(map: SessionOverrideMap): void {
  safeWriteJson(scopedStorageKey(STORAGE_KEY), map);
}

function emptyOverride(record: SessionOverride | undefined): boolean {
  return (
    record === undefined ||
    (record.pinned !== true && record.archived !== true && !record.customTitle)
  );
}

/** 切换置顶；返回新映射（不改源对象）。取消置顶时摘除该字段。 */
export function togglePinned(
  map: SessionOverrideMap,
  sessionId: string,
): SessionOverrideMap {
  const current = map[sessionId];
  const next: SessionOverride = { ...(current ?? {}) };
  if (current?.pinned === true) delete next.pinned;
  else next.pinned = true;
  const result: SessionOverrideMap = { ...map, [sessionId]: next };
  if (emptyOverride(result[sessionId])) delete result[sessionId];
  return result;
}

/** 切换归档；返回新映射（不改源对象）。取消归档时摘除该字段。 */
export function toggleArchived(
  map: SessionOverrideMap,
  sessionId: string,
): SessionOverrideMap {
  const current = map[sessionId];
  const next: SessionOverride = { ...(current ?? {}) };
  if (current?.archived === true) delete next.archived;
  else next.archived = true;
  const result: SessionOverrideMap = { ...map, [sessionId]: next };
  if (emptyOverride(result[sessionId])) delete result[sessionId];
  return result;
}

/**
 * 设置自定义显示名；`title` 为 null / 空串 → 清除自定义名（恢复默认名）。
 * 记录清空后从映射中摘除。
 */
export function setCustomTitle(
  map: SessionOverrideMap,
  sessionId: string,
  title: string | null,
): SessionOverrideMap {
  const normalized = title?.trim() || undefined;
  const current = map[sessionId];
  const next: SessionOverride = { ...(current ?? {}) };
  if (normalized) next.customTitle = normalized;
  else delete next.customTitle;
  const result: SessionOverrideMap = { ...map, [sessionId]: next };
  if (emptyOverride(result[sessionId])) delete result[sessionId];
  return result;
}

/**
 * 把覆盖态投影到会话列表：
 * - `visible`：未归档，置顶行排在前面（稳定保持原相对顺序）；
 * - `archived`：归档桶，由视图层按开关决定是否展示。
 * 不 mutate 入参，不重排时间/标题口径——原有排序规则由调用方在传入前完成。
 */
export function applySessionOverrides<T extends WorkbenchSessionListItem>(
  items: readonly T[],
  overrides: SessionOverrideMap,
): { visible: SessionView<T>[]; archived: SessionView<T>[] } {
  const views: SessionView<T>[] = items.map((item) => {
    const record = overrides[item.sessionId];
    const customTitle = record?.customTitle?.trim() || undefined;
    return {
      item,
      displayTitle: customTitle ?? sessionFallbackTitle(item),
      pinned: record?.pinned === true,
      archived: record?.archived === true,
      ...(customTitle ? { customTitle } : {}),
    };
  });
  const archived = views.filter((view) => view.archived);
  const visible = views.filter((view) => !view.archived);
  // ES2019+ Array.prototype.sort 稳定：未置顶行保持原始相对顺序。
  visible.sort((a, b) => Number(b.pinned) - Number(a.pinned));
  return { visible, archived };
}

/** 统计归档会话数（用于「显示已归档」徽标）。 */
export function countArchived<T extends WorkbenchSessionListItem>(
  items: readonly T[],
  overrides: SessionOverrideMap,
): number {
  return items.filter((item) => overrides[item.sessionId]?.archived === true)
    .length;
}
