/**
 * 会话栏排序 / 未读 / 分组归属纯函数：从 SessionRail.tsx 原样外提，行为不变。
 * 只依赖类型（运行时无 import），既有 selftest 的固定依赖表无需改动。
 */
import type { RailGroup, RailSession, RailSortMode } from './rail-organization';

export interface StoredOrganization {
  groups: RailGroup[];
  membership: Record<string, string | null>;
  order: Record<string, number>;
}

type ReadStored = <T>(key: string, fallback: T) => T;

export function loadOrganization(readStored: ReadStored): StoredOrganization {
  const groups = readStored<RailGroup[]>('acf-wb-rail-groups-v1', []);
  const membership = readStored<Record<string, string | null>>('acf-wb-rail-membership-v1', {});
  const order = readStored<Record<string, number>>('acf-wb-rail-order-v1', {});
  return {
    groups: Array.isArray(groups) ? groups.filter((g) => g && typeof g.id === 'string').slice(0, 64) : [],
    membership: membership && typeof membership === 'object' ? membership : {},
    order: order && typeof order === 'object' ? order : {},
  };
}

export function timeOf(iso: string | undefined): number {
  const ms = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : 0;
}

export function unreadAtOf(item: RailSession): string | null {
  return typeof item.unreadAt === 'string' && item.unreadAt !== '' ? item.unreadAt : null;
}

export function isUnread(item: RailSession, cleared: Record<string, string>): boolean {
  const marker = unreadAtOf(item);
  return marker !== null && cleared[item.id] !== marker;
}

export function groupIdOf(item: RailSession, membership: Record<string, string | null>): string | null {
  return membership[item.id] !== undefined ? membership[item.id] : (item.groupId ?? null);
}

export function projectKeyOfSession(item: RailSession): string {
  const name = (item.workspaceRoot || '').split(/[\\/]/).filter(Boolean).pop() || '—';
  const hash = typeof item.workspaceHash === 'string' && /^[0-9a-f]{6}$/i.test(item.workspaceHash)
    ? item.workspaceHash.toLowerCase()
    : '';
  return hash ? `${name}#${hash}` : name;
}

export function reconcileOrder(sessions: readonly RailSession[], stored: Record<string, number>): Record<string, number> {
  const ids = new Set(sessions.map((item) => item.id));
  const next: Record<string, number> = {};
  for (const [id, value] of Object.entries(stored)) if (ids.has(id) && Number.isFinite(value)) next[id] = value;
  let min = 0;
  for (const value of Object.values(next)) min = Math.min(min, value);
  for (const item of sessions) if (!(item.id in next)) { min -= 1; next[item.id] = min; }
  return next;
}

export function sortSessions(sessions: readonly RailSession[], sort: RailSortMode, order: Record<string, number>): RailSession[] {
  const sorted = [...sessions].sort((a, b) => {
    if (sort === 'created') return timeOf(b.createdAt) - timeOf(a.createdAt);
    if (sort === 'manual') return (order[a.id] ?? 0) - (order[b.id] ?? 0);
    return timeOf(b.updatedAt) - timeOf(a.updatedAt);
  });
  return [...sorted.filter((item) => item.pinned === true), ...sorted.filter((item) => item.pinned !== true)];
}

export function moveIds(ids: readonly string[], fromId: string, beforeId: string | null): string[] | null {
  const list = [...ids];
  const from = list.indexOf(fromId);
  if (from < 0) return null;
  const [moved] = list.splice(from, 1);
  const target = beforeId === null ? list.length : list.indexOf(beforeId);
  if (target < 0) return null;
  list.splice(target, 0, moved);
  return list;
}

export function sameOrder(a: Record<string, number>, b: Record<string, number>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/**
 * R33 PERF：渲染期 `id → 会话` 索引。原实现 `renderRow` 每渲染一行都
 * `railSessions.find(...)` 一遍（O(S) × S 行 = O(S²)）；这里一次建表 O(S)，
 * 查找 O(1)。同 id 重复时保留第一个，与 `Array#find` 的语义一致。
 */
export function railSessionIndex(sessions: readonly RailSession[]): Map<string, RailSession> {
  const index = new Map<string, RailSession>();
  for (const session of sessions) {
    if (!index.has(session.id)) index.set(session.id, session);
  }
  return index;
}
