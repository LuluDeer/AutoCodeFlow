/**
 * 工作区分组顺序纯函数（R15）。
 *
 * 顺序只存在本地 `acf-wb-workspace-order`，不新增 IPC：
 *   · 读：坏 JSON / 非数组 / 混入非字符串 / 重复项 / 尾随分隔符 ⇒ 安全回落；
 *   · 用：只重排当前真实存在的 workspace root，没登记过的新工作区按原顺序追加末尾；
 *   · 写：拖拽 / 键盘移动后的「当前可见完整顺序」由调用方整表写回。
 *
 * 运行时零 import（只有类型不需要），沿用 session-rail-ordering.ts 的形状，
 * 既有 selftest 的固定依赖表只需注入本模块本身。
 */

/** localStorage 键；与 `acf-wb-rail-order-v1`（会话行顺序）刻意分开。 */
export const WORKSPACE_ORDER_STORAGE_KEY = 'acf-wb-workspace-order';

/** 防御性上限：顺序表只服务于侧栏分组，超出部分丢弃而不是无限增长。 */
export const WORKSPACE_ORDER_MAX_KEYS = 128;

/**
 * 工作区拖拽携带的自有 MIME：与 session-row 的 `text/plain`（会话 id）隔离，
 * 会话行 drop 读不到本类型 ⇒ 两种拖拽互不误触。
 */
export const WORKSPACE_DRAG_MIME = 'application/x-acf-workspace-root';

export type WorkspaceDropPosition = 'before' | 'after';
export type WorkspaceEdge = 'start' | 'end';

/** 与 `projectBucketsInline` 的 normalizeRoot 同口径：去首尾空白、去尾随分隔符。 */
export function normalizeWorkspaceKey(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.replace(/[\\/]+$/, '');
}

/**
 * 把任意持久化值归一成「去重后的 workspace root 数组」。
 * 字符串输入按 JSON 解析（localStorage 原样的坏值不会抛错）；其余非数组一律 []。
 */
export function normalizeWorkspaceOrder(raw: unknown): string[] {
  let value: unknown = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const key = normalizeWorkspaceKey(entry);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= WORKSPACE_ORDER_MAX_KEYS) break;
  }
  return out;
}

/**
 * 按 order 重排分组；order 里没出现的分组保持原有相对顺序追加在末尾。
 * 不修改入参，重复 key 只保留第一次出现。
 */
export function applyWorkspaceOrder<T extends { key: string }>(
  items: readonly T[],
  order: unknown,
): T[] {
  const list: readonly T[] = Array.isArray(items) ? items : [];
  const rank = new Map<string, number>();
  normalizeWorkspaceOrder(order).forEach((key, index) => rank.set(key, index));
  const known: T[] = [];
  const fresh: T[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item.key !== 'string') continue;
    const key = normalizeWorkspaceKey(item.key);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (rank.has(key)) known.push(item);
    else fresh.push(item);
  }
  known.sort((a, b) => (
    (rank.get(normalizeWorkspaceKey(a.key)) ?? 0) - (rank.get(normalizeWorkspaceKey(b.key)) ?? 0)
  ));
  return [...known, ...fresh];
}

/**
 * 把 fromKey 挪到 toKey 的上方/下方。目标不存在或两者相同时不猜位置（原样返回）。
 * fromKey 不在表里（新工作区首次拖动）时按「插入到 toKey 旁边」处理。
 */
export function moveWorkspaceInOrder(
  order: readonly string[],
  fromKey: unknown,
  toKey: unknown,
  position: WorkspaceDropPosition = 'before',
): string[] {
  const list = normalizeWorkspaceOrder(Array.isArray(order) ? order : []);
  const from = normalizeWorkspaceKey(fromKey);
  const to = normalizeWorkspaceKey(toKey);
  if (!from || !to || from === to) return list;
  const rest = list.filter((key) => key !== from);
  const targetIndex = rest.indexOf(to);
  if (targetIndex < 0) return list;
  const insertAt = position === 'after' ? targetIndex + 1 : targetIndex;
  return [...rest.slice(0, insertAt), from, ...rest.slice(insertAt)];
}

/** 上移/下移一格（±1）；首尾再移是空操作（返回等值新数组，方便显式写回）。 */
export function moveWorkspaceByOffset(
  order: readonly string[],
  key: unknown,
  offset: number,
): string[] {
  const list = normalizeWorkspaceOrder(Array.isArray(order) ? order : []);
  const target = normalizeWorkspaceKey(key);
  const index = list.indexOf(target);
  if (!target || index < 0 || !Number.isFinite(offset) || offset === 0) return list;
  const step = offset > 0 ? 1 : -1;
  const nextIndex = Math.max(0, Math.min(list.length - 1, index + step));
  if (nextIndex === index) return list;
  const next = [...list];
  next.splice(index, 1);
  next.splice(nextIndex, 0, target);
  return next;
}

/** Home / End：挪到首/尾；已在端点时原样返回。 */
export function moveWorkspaceToEdge(
  order: readonly string[],
  key: unknown,
  edge: WorkspaceEdge,
): string[] {
  const list = normalizeWorkspaceOrder(Array.isArray(order) ? order : []);
  const target = normalizeWorkspaceKey(key);
  const index = list.indexOf(target);
  if (!target || index < 0) return list;
  const nextIndex = edge === 'end' ? list.length - 1 : 0;
  if (nextIndex === index) return list;
  const next = [...list];
  next.splice(index, 1);
  next.splice(nextIndex, 0, target);
  return next;
}

/**
 * 指针在目标分组头的上半区 → 上方（before），下半区 → 下方（after）。
 * 坏几何（NaN/负高度）安全回落为 before。
 */
export function workspaceDropPosition(
  clientY: number,
  top: number,
  height: number,
): WorkspaceDropPosition {
  if (!Number.isFinite(clientY) || !Number.isFinite(top) || !Number.isFinite(height) || height <= 0) {
    return 'before';
  }
  return clientY - top > height / 2 ? 'after' : 'before';
}
