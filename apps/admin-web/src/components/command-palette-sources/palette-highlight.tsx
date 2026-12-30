/**
 * UX-OPT-4: CommandPalette 关键词高亮、跨分组快跳与最近访问 LRU 工具集。
 *
 * 设计要点：
 * 1. `PaletteHighlightText` 大小写不敏感匹配并着色 `<mark className="acf-palette-hit">`。
 *    当文本被拆分为多段时，使用读屏友好的完整文本层（`.acf-palette-hl-sr`）+
 *    `aria-hidden` 视觉高亮层，保证读屏整句播报且不破坏精确文本查询。
 * 2. 最近访问记录按当前用户隔离并做 `adminOnly` 门控，LRU 上限 6 条，
 *    在无痕模式 / 存储异常 / 脏数据场景下静默降级为空数组。
 */
import { Fragment } from 'react';
import type { EntityKind } from '../palette-sections';
import { PALETTE_RECENT_ITEMS } from '../palette-limits';

export interface HighlightSegment {
  text: string;
  hit: boolean;
}

export interface PaletteHighlightTextProps {
  text: string;
  query: string;
}

export interface PaletteRecentEntry {
  key: string;
  kind: EntityKind;
  id: string;
  title: string;
  description?: string;
  to: string;
  adminOnly?: boolean;
  visitedAt: number;
}

export const RECENT_STORAGE_PREFIX = 'acf:command-palette:recent:v1:';
export const MAX_RECENT_ITEMS = PALETTE_RECENT_ITEMS;

const VALID_RECENT_KINDS = new Set<EntityKind>([
  'page',
  'employee',
  'session',
  'runPreset',
  'pendingApproval',
  'task',
  'execution',
  'executor',
  'application',
]);

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 大小写不敏感拆分文本与命中片段，保留原文大小写。 */
export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  const needle = query.trim();
  if (!text || !needle) return text ? [{ text, hit: false }] : [];
  const regex = new RegExp(escapeRegExp(needle), 'gi');
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null = regex.exec(text);

  while (match !== null) {
    const start = match.index;
    const hitText = match[0];
    if (!hitText) break;
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), hit: false });
    }
    segments.push({ text: hitText, hit: true });
    cursor = start + hitText.length;
    match = regex.exec(text);
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), hit: false });
  }
  return segments;
}

/** 渲染关键词命中高亮片段；无命中时零额外 DOM 开销。 */
export function PaletteHighlightText({ text, query }: PaletteHighlightTextProps) {
  const segments = splitHighlightSegments(text, query);
  const hasHit = segments.some((seg) => seg.hit);
  if (!hasHit) return <>{text}</>;
  if (segments.length === 1 && segments[0].hit) {
    return <mark className="acf-palette-hit">{segments[0].text}</mark>;
  }
  return (
    <span className="acf-palette-hl">
      <span className="acf-palette-hl-sr">{text}</span>
      <span aria-hidden="true">
        {segments.map((seg, idx) =>
          seg.hit ? (
            <mark key={idx} className="acf-palette-hit">
              {seg.text}
            </mark>
          ) : (
            <Fragment key={idx}>{seg.text}</Fragment>
          ),
        )}
      </span>
    </span>
  );
}

/** 计算 Tab / Shift+Tab 跨分组快跳的下一分组首项索引。 */
export function computeNextGroupIndex(
  groupStarts: readonly number[],
  activeIndex: number,
  direction: 1 | -1,
): number {
  if (groupStarts.length === 0) return 0;
  if (groupStarts.length === 1) return groupStarts[0];

  let currentGroup = 0;
  for (let i = 0; i < groupStarts.length; i += 1) {
    if (groupStarts[i] <= activeIndex) {
      currentGroup = i;
    } else {
      break;
    }
  }
  const nextGroup = (currentGroup + direction + groupStarts.length) % groupStarts.length;
  return groupStarts[nextGroup];
}

export function recentStorageKey(userId: string | number | undefined): string {
  return `${RECENT_STORAGE_PREFIX}${userId ?? 'anon'}`;
}

function getSafeStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isValidRecentEntry(raw: unknown): raw is PaletteRecentEntry {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.key === 'string' &&
    obj.key.length > 0 &&
    typeof obj.kind === 'string' &&
    VALID_RECENT_KINDS.has(obj.kind as EntityKind) &&
    typeof obj.id === 'string' &&
    obj.id.length > 0 &&
    typeof obj.title === 'string' &&
    obj.title.length > 0 &&
    typeof obj.to === 'string' &&
    obj.to.length > 0 &&
    typeof obj.visitedAt === 'number' &&
    Number.isFinite(obj.visitedAt)
  );
}

function readRawRecentVisits(userId: string | number | undefined): PaletteRecentEntry[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(recentStorageKey(userId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidRecentEntry).slice(0, MAX_RECENT_ITEMS);
  } catch {
    return [];
  }
}

/** 读取当前用户可见的最近访问记录（过滤 adminOnly，最多 6 条）。 */
export function readRecentVisits(
  userId: string | number | undefined,
  isAdmin: boolean,
): PaletteRecentEntry[] {
  return readRawRecentVisits(userId)
    .filter((entry) => !entry.adminOnly || isAdmin)
    .slice(0, MAX_RECENT_ITEMS);
}

/** 写入一条最近访问记录（按 to / key 去重并置顶，LRU 最多 6 条）。 */
export function recordRecentVisit(
  userId: string | number | undefined,
  entry: Omit<PaletteRecentEntry, 'visitedAt'> & { visitedAt?: number },
  isAdmin: boolean,
): PaletteRecentEntry[] {
  if (!VALID_RECENT_KINDS.has(entry.kind) || !entry.to || !entry.title) {
    return readRecentVisits(userId, isAdmin);
  }
  const normalized: PaletteRecentEntry = {
    ...entry,
    visitedAt: entry.visitedAt ?? Date.now(),
  };
  const existing = readRawRecentVisits(userId).filter(
    (item) => item.to !== normalized.to && item.key !== normalized.key,
  );
  const next = [normalized, ...existing].slice(0, MAX_RECENT_ITEMS);

  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.setItem(recentStorageKey(userId), JSON.stringify(next));
    } catch {
      /* 隐私模式或配额不足时静默降级 */
    }
  }
  return next.filter((item) => !item.adminOnly || isAdmin);
}

/** 清空当前用户的最近访问记录。 */
export function clearRecentVisits(userId: string | number | undefined): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.removeItem(recentStorageKey(userId));
  } catch {
    /* 静默降级 */
  }
}
