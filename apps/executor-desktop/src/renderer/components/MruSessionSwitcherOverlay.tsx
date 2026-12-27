// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1288 > 900、MruSessionSwitcherOverlay@L920 函数体 597 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 55 DESKTOP-4 — MRU Session & Workspace Switcher Overlay (R14 #7)
 *
 * Keyboard-first desktop power-user switcher (`Ctrl+Tab` / `Alt+Tab` hold-and-release
 * quick bounce AND `Cmd+Shift+P` / button instant fuzzy filter) covering recent
 * sessions, workspaces, executions, and playbooks.
 *
 * Pure helpers (`pushMruEntry`, `rankMruEntries`, `computeCycleIndex`, etc.) are
 * exported directly for deterministic unit testing and host state integration.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Clock,
  CornerDownLeft,
  FolderGit2,
  MessageSquare,
  Pin,
  PinOff,
  Search,
  Sparkles,
  Terminal,
  Workflow,
  X,
} from 'lucide-react';
import { getRendererLocale, type RendererLocale } from '../i18n';
import { cn, Kbd, shouldDismissOnEscape } from '../ui';
import './mru-session-switcher.css';

/* ============================================================================
 * 1. Public Domain Types & Constants
 * ========================================================================== */

export type MruEntryKind = 'session' | 'workspace' | 'execution' | 'playbook';
export type MruEntryStatus = 'running' | 'waiting-approval' | 'idle' | 'error';
export type MruCycleDirection = 'next' | 'prev' | 1 | -1;
export type MruOpenMode = 'search' | 'quick-switch';
export type MruHoldModifier = 'Control' | 'Alt' | 'Meta';
export type MruMatchedField = 'title' | 'workspace' | 'employee' | 'kind' | 'subtitle';

export interface MruEntry {
  /** Stable unique identifier (e.g. `session:s-1`, `workspace:/repo`, `execution:ex-9`, `playbook:oncall`). */
  id: string;
  /** Primary display title. */
  title: string;
  /** Resource kind badge & filter category. */
  kind: MruEntryKind;
  /** Live runtime/attention state for status indicator dot. */
  status?: MruEntryStatus;
  /** Associated workspace absolute/relative path (rendered as basename pill with full-path tooltip). */
  workspacePath?: string;
  /** Assigned digital employee display name, if applicable. */
  employeeName?: string;
  /** Optional secondary snippet or metadata subtitle. */
  subtitle?: string;
  /** Epoch ms of most recent visit/interaction. */
  lastUsedAt?: number;
  /** Pinned entries stay boosted at top and are protected from MRU tail eviction. */
  pinned?: boolean;
  /** Active streaming/live response output flag (boosted in ranking & displays live pulse). */
  activeStreaming?: boolean;
  /** Optional unread/pending approval counter. */
  pendingCount?: number;
  /** Optional host routing payload preserved verbatim on selection. */
  meta?: Record<string, string | number | boolean | undefined>;
}

export interface FuzzyFieldMatch {
  score: number;
  indices: number[];
}

export interface RankedMruEntry {
  entry: MruEntry;
  score: number;
  /** Sorted, deduplicated character indices within `entry.title` matched by the query. */
  titleMatchIndices: number[];
  /** Fields that contributed matches for the query. */
  matchedFields: MruMatchedField[];
}

export interface MruStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface MruSessionSwitcherOverlayProps {
  /** Controlled visibility flag. */
  open: boolean;
  /** Visibility change callback. */
  onOpenChange: (open: boolean) => void;
  /** MRU entries ordered most-recently-used first. */
  entries: readonly MruEntry[];
  /** Currently focused/active entry id (annotated with a subtle "Current" pill). */
  activeEntryId?: string;
  /** Invoked when the user selects an entry via click, Enter, or hold-and-release commit. */
  onSelect: (entry: MruEntry) => void;
  /** Optional pin/unpin handler. If omitted, local toggle state is maintained for preview/standalone use. */
  onTogglePin?: (entry: MruEntry) => void;
  /**
   * 'search' (`Cmd+Shift+P` / button): starts at index 0, closes on Enter/click/Esc.
   * 'quick-switch' (`Ctrl+Tab` / `Alt+Tab`): starts at index 1 (previous entry) when >= 2 items,
   * cycles via repeated Tab, and commits active item when the hold modifier key is released.
   */
  openMode?: MruOpenMode;
  /** Modifier key monitored for hold-and-release quick switching (defaults to 'Control'). */
  holdModifier?: MruHoldModifier;
  /** Optional locale override ('zh' | 'en'). Defaults to `getRendererLocale()`. */
  locale?: RendererLocale;
  /** Optional initial query applied when opening (primarily for deep links & tests). */
  initialQuery?: string;
  /** Optional clock override in epoch ms for deterministic relative timestamp rendering. */
  now?: number;
}

export const DEFAULT_MRU_MAX_ENTRIES = 30;
export const MRU_STORAGE_KEY = 'acf.desktop.mru-switcher.v1';

const VALID_KINDS = new Set<MruEntryKind>(['session', 'workspace', 'execution', 'playbook']);
const VALID_STATUSES = new Set<MruEntryStatus>(['running', 'waiting-approval', 'idle', 'error']);
const KIND_FILTER_ORDER: ReadonlyArray<MruEntryKind | 'all'> = [
  'all',
  'session',
  'workspace',
  'execution',
  'playbook',
];

const KIND_SEARCH_ALIASES: Record<MruEntryKind, readonly string[]> = {
  session: ['session', 'chat', 'thread', '会话', '对话'],
  workspace: ['workspace', 'repo', 'project', 'folder', '工作区', '项目', '仓库'],
  execution: ['execution', 'run', 'task', 'job', '执行', '运行', '任务'],
  playbook: ['playbook', 'runbook', 'sop', 'workflow', '剧本', '预案', '流程'],
};

const TITLE_ID = 'acf-mru-switcher-title';
const HINT_ID = 'acf-mru-switcher-hint';
const LISTBOX_ID = 'acf-mru-switcher-listbox';

/* ============================================================================
 * 2. Bilingual Copy (ZH / EN)
 * ========================================================================== */

interface SwitcherCopy {
  title: string;
  searchPlaceholder: string;
  searchAria: string;
  listboxAria: string;
  filterBarAria: string;
  clearQueryAria: string;
  holdReleaseHint: (mod: MruHoldModifier) => string;
  pinnedSection: string;
  recentSection: string;
  resultsSection: (count: number) => string;
  allKinds: string;
  kindLabel: Record<MruEntryKind, string>;
  statusLabel: Record<MruEntryStatus, string>;
  currentPill: string;
  streamingPill: string;
  approvalPill: (count?: number) => string;
  pinAria: (title: string) => string;
  unpinAria: (title: string) => string;
  emptyNoHistoryTitle: string;
  emptyNoHistoryHint: string;
  emptyNoMatchTitle: string;
  emptyNoMatchHint: (query: string) => string;
  clearFilterBtn: string;
  footerCycle: string;
  footerOpen: string;
  footerPin: string;
  footerClose: string;
  footerCount: (shown: number, total: number) => string;
}

const COPY: Record<RendererLocale, SwitcherCopy> = {
  zh: {
    title: '快速切换最近会话与工作区',
    searchPlaceholder: '搜索会话、工作区、数字员工、执行记录或剧本…',
    searchAria: '筛选最近使用的会话与工作区',
    listboxAria: '最近使用的项目列表',
    filterBarAria: '按类型筛选',
    clearQueryAria: '清空搜索词',
    holdReleaseHint: (mod) => `松开 ${mod === 'Control' ? 'Ctrl' : mod} 立即切换`,
    pinnedSection: '已置顶',
    recentSection: '最近使用',
    resultsSection: (count) => `匹配结果 (${count})`,
    allKinds: '全部',
    kindLabel: {
      session: '会话',
      workspace: '工作区',
      execution: '执行',
      playbook: '剧本',
    },
    statusLabel: {
      running: '运行中',
      'waiting-approval': '待审批',
      idle: '空闲',
      error: '异常',
    },
    currentPill: '当前',
    streamingPill: '输出中',
    approvalPill: (count) => (count && count > 1 ? `${count} 项待审批` : '待审批'),
    pinAria: (title) => `置顶 ${title}`,
    unpinAria: (title) => `取消置顶 ${title}`,
    emptyNoHistoryTitle: '暂无最近访问记录',
    emptyNoHistoryHint: '打开任意会话、工作区、执行记录或情景剧本后，会自动出现在此处供快速回跳。',
    emptyNoMatchTitle: '未找到匹配项',
    emptyNoMatchHint: (query) => (query ? `没有与「${query}」匹配的会话、工作区或剧本。` : '当前分类下暂无可切换项目。'),
    clearFilterBtn: '清空筛选',
    footerCycle: '切换',
    footerOpen: '打开',
    footerPin: '置顶',
    footerClose: '关闭',
    footerCount: (shown, total) => (shown === total ? `共 ${total} 项` : `${shown} / ${total}`),
  },
  en: {
    title: 'Quick Switch Recent Sessions & Workspaces',
    searchPlaceholder: 'Filter sessions, workspaces, employees, executions, or playbooks...',
    searchAria: 'Filter recent sessions and workspaces',
    listboxAria: 'Recent switcher entries',
    filterBarAria: 'Filter by category',
    clearQueryAria: 'Clear filter query',
    holdReleaseHint: (mod) => `Release ${mod === 'Control' ? 'Ctrl' : mod} to switch`,
    pinnedSection: 'Pinned',
    recentSection: 'Recent',
    resultsSection: (count) => (count === 1 ? '1 match' : `${count} matches`),
    allKinds: 'All',
    kindLabel: {
      session: 'Session',
      workspace: 'Workspace',
      execution: 'Execution',
      playbook: 'Playbook',
    },
    statusLabel: {
      running: 'Running',
      'waiting-approval': 'Waiting approval',
      idle: 'Idle',
      error: 'Error',
    },
    currentPill: 'Current',
    streamingPill: 'Live',
    approvalPill: (count) => (count && count > 1 ? `${count} approvals` : 'Approval'),
    pinAria: (title) => `Pin ${title}`,
    unpinAria: (title) => `Unpin ${title}`,
    emptyNoHistoryTitle: 'No recent items yet',
    emptyNoHistoryHint: 'Visited sessions, workspaces, executions, and playbooks appear here automatically for instant switching.',
    emptyNoMatchTitle: 'No matching entries',
    emptyNoMatchHint: (query) => (query ? `Nothing matches "${query}" across titles, workspaces, employees, or kinds.` : 'No entries in this category yet.'),
    clearFilterBtn: 'Clear filter',
    footerCycle: 'Cycle',
    footerOpen: 'Open',
    footerPin: 'Pin',
    footerClose: 'Close',
    footerCount: (shown, total) => (shown === total ? `${total} ${total === 1 ? 'item' : 'items'}` : `${shown} / ${total}`),
  },
};

/* ============================================================================
 * 3. Pure MRU Stack, Fuzzy Ranker, Cycle & Format Helpers
 * ========================================================================== */

function normalizeEntry(entry: MruEntry, fallbackPinned?: boolean): MruEntry {
  const kind: MruEntryKind = VALID_KINDS.has(entry.kind) ? entry.kind : 'session';
  const status: MruEntryStatus | undefined =
    entry.status && VALID_STATUSES.has(entry.status) ? entry.status : undefined;
  const lastUsedAt =
    typeof entry.lastUsedAt === 'number' && Number.isFinite(entry.lastUsedAt)
      ? entry.lastUsedAt
      : Date.now();
  const pinned =
    typeof entry.pinned === 'boolean'
      ? entry.pinned
      : typeof fallbackPinned === 'boolean'
        ? fallbackPinned
        : false;

  return {
    id: entry.id.trim(),
    title: entry.title.trim() || entry.id.trim(),
    kind,
    status,
    workspacePath: typeof entry.workspacePath === 'string' && entry.workspacePath.trim()
      ? entry.workspacePath.trim()
      : undefined,
    employeeName: typeof entry.employeeName === 'string' && entry.employeeName.trim()
      ? entry.employeeName.trim()
      : undefined,
    subtitle: typeof entry.subtitle === 'string' && entry.subtitle.trim()
      ? entry.subtitle.trim()
      : undefined,
    lastUsedAt,
    pinned,
    activeStreaming: Boolean(entry.activeStreaming),
    pendingCount:
      typeof entry.pendingCount === 'number' && Number.isFinite(entry.pendingCount) && entry.pendingCount > 0
        ? Math.floor(entry.pendingCount)
        : undefined,
    meta: entry.meta ? { ...entry.meta } : undefined,
  };
}

/**
 * Push a visited item to the top of the MRU stack:
 *  - Deduplicates by `entry.id`;
 *  - Moves the most-recently-visited entry to index `0`;
 *  - Preserves existing `pinned` flag if `entry.pinned` is omitted;
 *  - Enforces `maxEntries` by evicting the oldest UNPINNED entries from the tail
 *    first, guaranteeing pinned entries are never lost due to regular traffic.
 */
export function pushMruEntry(
  stack: readonly MruEntry[],
  entry: MruEntry,
  maxEntries: number = DEFAULT_MRU_MAX_ENTRIES,
): MruEntry[] {
  const limit = Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : DEFAULT_MRU_MAX_ENTRIES;
  if (limit === 0) return [];

  const cleanId = typeof entry?.id === 'string' ? entry.id.trim() : '';
  if (!cleanId) {
    return stack.map((item) => ({ ...item }));
  }

  let existingPinned: boolean | undefined;
  const rest: MruEntry[] = [];
  for (const item of stack) {
    if (!item || typeof item.id !== 'string') continue;
    const itemId = item.id.trim();
    if (!itemId) continue;
    if (itemId === cleanId) {
      if (existingPinned === undefined && item.pinned) {
        existingPinned = true;
      }
      continue;
    }
    rest.push({ ...item });
  }

  const pushed = normalizeEntry({ ...entry, id: cleanId }, existingPinned);
  const combined: MruEntry[] = [pushed, ...rest];

  // Evict oldest unpinned entries from the tail until within limit.
  // Never evict index 0 (just visited) and never evict pinned entries.
  for (let i = combined.length - 1; i >= 1 && combined.length > limit; i -= 1) {
    if (!combined[i].pinned) {
      combined.splice(i, 1);
    }
  }

  return combined;
}

/** Immutably toggles `pinned` on the matching entry id. */
export function toggleMruPin(stack: readonly MruEntry[], id: string): MruEntry[] {
  const cleanId = id.trim();
  if (!cleanId) return stack.map((item) => ({ ...item }));
  return stack.map((item) =>
    item.id === cleanId ? { ...item, pinned: !item.pinned } : { ...item },
  );
}

/** Immutably removes an entry by id. */
export function removeMruEntry(stack: readonly MruEntry[], id: string): MruEntry[] {
  const cleanId = id.trim();
  if (!cleanId) return stack.map((item) => ({ ...item }));
  return stack.filter((item) => item.id !== cleanId).map((item) => ({ ...item }));
}

function resolveDefaultStorage(): MruStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    /* ignore restricted storage environments */
  }
  return null;
}

/** Safely loads and sanitizes a persisted MRU stack from storage. */
export function loadMruStack(
  storage?: MruStorageLike | null,
  maxEntries: number = DEFAULT_MRU_MAX_ENTRIES,
): MruEntry[] {
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) return [];
  try {
    const raw = target.getItem(MRU_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const limit = Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : DEFAULT_MRU_MAX_ENTRIES;
    const seen = new Set<string>();
    const out: MruEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<MruEntry>;
      if (typeof rec.id !== 'string' || !rec.id.trim()) continue;
      const id = rec.id.trim();
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(
        normalizeEntry({
          id,
          title: typeof rec.title === 'string' ? rec.title : id,
          kind: rec.kind && VALID_KINDS.has(rec.kind) ? rec.kind : 'session',
          status: rec.status,
          workspacePath: rec.workspacePath,
          employeeName: rec.employeeName,
          subtitle: rec.subtitle,
          lastUsedAt: rec.lastUsedAt,
          pinned: Boolean(rec.pinned),
          activeStreaming: Boolean(rec.activeStreaming),
          pendingCount: rec.pendingCount,
          meta: rec.meta,
        }),
      );
    }
    for (let i = out.length - 1; i >= 0 && out.length > limit; i -= 1) {
      if (!out[i].pinned) out.splice(i, 1);
    }
    return out;
  } catch {
    return [];
  }
}

/** Persists the MRU stack to storage without throwing in private/SSR contexts. */
export function saveMruStack(
  stack: readonly MruEntry[],
  storage?: MruStorageLike | null,
  maxEntries: number = DEFAULT_MRU_MAX_ENTRIES,
): MruEntry[] {
  const limit = Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : DEFAULT_MRU_MAX_ENTRIES;
  const normalized = stack
    .filter((item): item is MruEntry => Boolean(item && typeof item.id === 'string' && item.id.trim()))
    .map((item) => normalizeEntry(item));
  for (let i = normalized.length - 1; i >= 0 && normalized.length > limit; i -= 1) {
    if (!normalized[i].pinned) normalized.splice(i, 1);
  }
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (target) {
    try {
      target.setItem(MRU_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      /* ignore quota / storage restrictions */
    }
  }
  return normalized;
}

/** Extracts clean basename from POSIX or Windows workspace paths. */
export function extractWorkspaceBasename(workspacePath?: string): string {
  if (!workspacePath) return '';
  const trimmed = workspacePath.trim();
  if (!trimmed) return '';
  const normalized = trimmed.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalized) return '/';
  if (/^[A-Za-z]:$/.test(normalized)) return `${normalized}/`;
  const lastSlash = normalized.lastIndexOf('/');
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
}

/** Compact relative timestamp formatter supporting EN & ZH. */
export function formatRelativeLastUsed(
  lastUsedAt?: number,
  now: number = Date.now(),
  locale: RendererLocale = 'en',
): string {
  if (typeof lastUsedAt !== 'number' || !Number.isFinite(lastUsedAt)) return '';
  const diffMs = Math.max(0, now - lastUsedAt);
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 45) return locale === 'zh' ? '刚刚' : 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return locale === 'zh' ? `${diffMin}分钟前` : `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return locale === 'zh' ? `${diffHr}小时前` : `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return locale === 'zh' ? `${diffDay}天前` : `${diffDay}d ago`;
  const diffWeek = Math.floor(diffDay / 7);
  if (diffWeek < 5) return locale === 'zh' ? `${diffWeek}周前` : `${diffWeek}w ago`;
  const diffMonth = Math.max(1, Math.floor(diffDay / 30));
  return locale === 'zh' ? `${diffMonth}个月前` : `${diffMonth}mo ago`;
}

const WORD_SEP_RE = /[\s/\\._:\-()[\]]/;

function isWordBoundary(text: string, index: number): boolean {
  if (index <= 0) return true;
  const prev = text[index - 1];
  const curr = text[index];
  if (WORD_SEP_RE.test(prev)) return true;
  // camelCase transition (e.g. "autoCode" -> 'C')
  if (prev >= 'a' && prev <= 'z' && curr >= 'A' && curr <= 'Z') return true;
  return false;
}

function makeRangeIndices(start: number, length: number): number[] {
  const out: number[] = new Array(length);
  for (let i = 0; i < length; i += 1) {
    out[i] = start + i;
  }
  return out;
}

/**
 * Deterministic single-field fuzzy scorer with strict relevance hierarchy:
 *   Exact (140) > Prefix (100–118) > Word-boundary substring (82–98) >
 *   Contiguous substring (64–80) > Optimal fuzzy subsequence (16–74).
 */
export function fuzzyScoreField(text: string, queryToken: string): FuzzyFieldMatch | null {
  const token = queryToken.trim().toLowerCase();
  if (!token) return null;
  if (!text) return null;

  const cappedText = text.length > 240 ? text.slice(0, 240) : text;
  const lower = cappedText.toLowerCase();
  const n = lower.length;
  const m = token.length;
  if (m > n) return null;

  // 1. Exact match
  if (lower === token) { // constant-time-exempt: 模糊搜索词与标题比较，非凭据
    return { score: 140, indices: makeRangeIndices(0, m) };
  }

  // 2. Prefix match
  if (lower.startsWith(token)) {
    const score = Math.max(100, 118 - Math.min(18, (n - m) * 0.4));
    return { score, indices: makeRangeIndices(0, m) };
  }

  // 3. Word-boundary contiguous match (search all occurrences for earliest boundary hit)
  let searchFrom = 0;
  let firstSubstringPos = -1;
  while (searchFrom <= n - m) {
    const pos = lower.indexOf(token, searchFrom);
    if (pos < 0) break;
    if (firstSubstringPos < 0) firstSubstringPos = pos;
    if (isWordBoundary(cappedText, pos)) {
      const score = Math.max(82, 98 - Math.min(16, pos * 0.35));
      return { score, indices: makeRangeIndices(pos, m) };
    }
    searchFrom = pos + 1;
  }

  // 4. Plain contiguous substring match
  if (firstSubstringPos >= 0) {
    const score = Math.max(64, 80 - Math.min(16, firstSubstringPos * 0.35));
    return { score, indices: makeRangeIndices(firstSubstringPos, m) };
  }

  // 5. Fast subsequence existence check before DP
  if (m > 64) return null;
  let ti = 0;
  for (let si = 0; si < n && ti < m; si += 1) {
    if (lower[si] === token[ti]) ti += 1; // constant-time-exempt: 模糊搜索词在标题中的字符匹配，非凭据
  }
  if (ti < m) return null;

  // 6. Optimal fuzzy subsequence via DP (prefers word boundaries & consecutive runs)
  const NEG_INF = -1e9;
  // dp[i * n + j] = best score matching token[0..i] ending at cappedText[j]
  const dp = new Float64Array(m * n);
  const prev = new Int16Array(m * n);
  dp.fill(NEG_INF);
  prev.fill(-1);

  for (let j = 0; j < n; j += 1) {
    if (lower[j] === token[0]) { // constant-time-exempt: 模糊搜索词在标题中的字符匹配，非凭据
      const boundaryBonus = isWordBoundary(cappedText, j) ? 14 : 0;
      dp[j] = 6 + boundaryBonus - Math.min(14, j * 0.4);
    }
  }

  for (let i = 1; i < m; i += 1) {
    const rowOffset = i * n;
    const prevRowOffset = (i - 1) * n;
    const targetChar = token[i];
    for (let j = i; j < n; j += 1) {
      if (lower[j] !== targetChar) continue;
      const boundaryBonus = isWordBoundary(cappedText, j) ? 14 : 0;
      let bestScore = NEG_INF;
      let bestPrev = -1;
      for (let k = i - 1; k < j; k += 1) {
        const prevScore = dp[prevRowOffset + k];
        if (prevScore <= NEG_INF / 2) continue;
        const gap = j - k - 1;
        const transition = gap === 0 ? 12 : -Math.min(12, gap * 1.25);
        const candidate = prevScore + 6 + boundaryBonus + transition;
        if (candidate > bestScore) {
          bestScore = candidate;
          bestPrev = k;
        }
      }
      dp[rowOffset + j] = bestScore;
      prev[rowOffset + j] = bestPrev;
    }
  }

  let bestEnd = -1;
  let bestRaw = NEG_INF;
  const lastRowOffset = (m - 1) * n;
  for (let j = m - 1; j < n; j += 1) {
    const val = dp[lastRowOffset + j];
    if (val > bestRaw) {
      bestRaw = val;
      bestEnd = j;
    }
  }

  if (bestEnd < 0 || bestRaw <= NEG_INF / 2) return null;

  const indices = new Array<number>(m);
  let cursor = bestEnd;
  for (let i = m - 1; i >= 0; i -= 1) {
    indices[i] = cursor;
    cursor = prev[i * n + cursor];
  }

  const span = indices[m - 1] - indices[0] + 1;
  const densityRatio = m / Math.max(m, span);
  const normalizedSubseq = 18 + Math.max(0, Math.min(54, bestRaw * 0.55 + densityRatio * 18));
  const clampedScore = Math.max(16, Math.min(74, normalizedSubseq));

  return { score: clampedScore, indices };
}

/**
 * Ranks and filters MRU entries by fuzzy subsequence & prefix match across:
 *   `title`, `workspacePath` (basename + full path), `employeeName`, `kind`
 *   (+ bilingual aliases), and `subtitle`.
 *
 * Boosts `pinned` and `activeStreaming` entries deterministically while
 * preserving MRU order on ties.
 */
export function rankMruEntries(
  entries: readonly MruEntry[],
  query: string,
  kindFilter: MruEntryKind | 'all' = 'all',
): RankedMruEntry[] {
  const filteredWithIdx: Array<{ entry: MruEntry; originalIndex: number }> = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry) continue;
    if (kindFilter !== 'all' && entry.kind !== kindFilter) continue;
    filteredWithIdx.push({ entry, originalIndex: i });
  }

  const tokens = query
    .trim()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);

  // Empty query: preserve MRU recency while boosting pinned & activeStreaming items.
  if (tokens.length === 0) {
    return filteredWithIdx
      .map(({ entry, originalIndex }) => {
        const recencyBase = 100 / (1 + originalIndex * 0.08);
        const pinnedBoost = entry.pinned ? 300 : 0;
        const streamingBoost = entry.activeStreaming ? 150 : 0;
        return {
          entry,
          originalIndex,
          score: Number((recencyBase + pinnedBoost + streamingBoost).toFixed(4)),
          titleMatchIndices: [] as number[],
          matchedFields: [] as MruMatchedField[],
        };
      })
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.originalIndex - b.originalIndex))
      .map(({ entry, score, titleMatchIndices, matchedFields }) => ({
        entry,
        score,
        titleMatchIndices,
        matchedFields,
      }));
  }

  const ranked: Array<RankedMruEntry & { originalIndex: number }> = [];

  for (const { entry, originalIndex } of filteredWithIdx) {
    const title = entry.title || entry.id;
    const wsPath = entry.workspacePath ?? '';
    const wsBase = extractWorkspaceBasename(wsPath);
    const employee = entry.employeeName ?? '';
    const subtitle = entry.subtitle ?? '';
    const kindTerms = KIND_SEARCH_ALIASES[entry.kind] ?? [entry.kind];

    let totalTokenScore = 0;
    let allTokensMatched = true;
    const titleIdxSet = new Set<number>();
    const fieldSet = new Set<MruMatchedField>();

    for (const token of tokens) {
      let bestTokenScore = 0;
      let bestField: MruMatchedField | null = null;

      const titleMatch = fuzzyScoreField(title, token);
      if (titleMatch) {
        const weighted = titleMatch.score * 1.35;
        for (const idx of titleMatch.indices) titleIdxSet.add(idx);
        fieldSet.add('title');
        if (weighted > bestTokenScore) {
          bestTokenScore = weighted;
          bestField = 'title';
        }
      }

      if (wsBase) {
        const baseMatch = fuzzyScoreField(wsBase, token);
        if (baseMatch) {
          const weighted = baseMatch.score * 1.12;
          fieldSet.add('workspace');
          if (weighted > bestTokenScore) {
            bestTokenScore = weighted;
            bestField = 'workspace';
          }
        }
      }

      if (wsPath) {
        const pathMatch = fuzzyScoreField(wsPath, token);
        if (pathMatch) {
          const weighted = pathMatch.score * 0.96;
          fieldSet.add('workspace');
          if (weighted > bestTokenScore) {
            bestTokenScore = weighted;
            bestField = 'workspace';
          }
        }
      }

      if (employee) {
        const empMatch = fuzzyScoreField(employee, token);
        if (empMatch) {
          const weighted = empMatch.score * 1.05;
          fieldSet.add('employee');
          if (weighted > bestTokenScore) {
            bestTokenScore = weighted;
            bestField = 'employee';
          }
        }
      }

      let bestKindScore = 0;
      for (const term of kindTerms) {
        const kindMatch = fuzzyScoreField(term, token);
        if (kindMatch) {
          const weighted = kindMatch.score * 0.82;
          if (weighted > bestKindScore) bestKindScore = weighted;
        }
      }
      if (bestKindScore > 0) {
        fieldSet.add('kind');
        if (bestKindScore > bestTokenScore) {
          bestTokenScore = bestKindScore;
          bestField = 'kind';
        }
      }

      if (subtitle) {
        const subMatch = fuzzyScoreField(subtitle, token);
        if (subMatch) {
          const weighted = subMatch.score * 0.72;
          fieldSet.add('subtitle');
          if (weighted > bestTokenScore) {
            bestTokenScore = weighted;
            bestField = 'subtitle';
          }
        }
      }

      if (!bestField || bestTokenScore <= 0) {
        allTokensMatched = false;
        break;
      }

      totalTokenScore += bestTokenScore;
    }

    if (!allTokensMatched) continue;

    const avgRelevance = totalTokenScore / tokens.length;
    const pinnedBoost = entry.pinned ? 42 : 0;
    const streamingBoost = entry.activeStreaming ? 24 : 0;
    const recencyTieBreak = 12 / (1 + originalIndex * 0.15);
    const finalScore = Number((avgRelevance + pinnedBoost + streamingBoost + recencyTieBreak).toFixed(4));

    ranked.push({
      entry,
      originalIndex,
      score: finalScore,
      titleMatchIndices: [...titleIdxSet].sort((a, b) => a - b),
      matchedFields: [...fieldSet],
    });
  }

  return ranked
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.originalIndex - b.originalIndex))
    .map(({ entry, score, titleMatchIndices, matchedFields }) => ({
      entry,
      score,
      titleMatchIndices,
      matchedFields,
    }));
}

/**
 * Wrap-around index cycler for `Ctrl+Tab` / `Ctrl+Shift+Tab` and `ArrowDown` / `ArrowUp`.
 * Returns `-1` when `length <= 0`.
 */
export function computeCycleIndex(
  currentIndex: number,
  length: number,
  direction: MruCycleDirection,
): number {
  if (!Number.isFinite(length) || length <= 0) return -1;
  const len = Math.floor(length);
  if (len === 1) return 0;
  const delta = direction === 'prev' || direction === -1 ? -1 : 1;
  if (!Number.isFinite(currentIndex) || currentIndex < 0) {
    return delta > 0 ? 0 : len - 1;
  }
  const normalized = Math.min(Math.floor(currentIndex), len - 1);
  return (normalized + delta + len) % len;
}

/** Computes initial highlighted index on open: quick-switch bounces straight to previous item (index 1). */
export function computeInitialSelectionIndex(length: number, openMode: MruOpenMode): number {
  if (!Number.isFinite(length) || length <= 0) return -1;
  if (openMode === 'quick-switch' && length > 1) return 1;
  return 0;
}

/** Generates a safe DOM id for `aria-activedescendant` option references. */
export function mruOptionId(entryId: string): string {
  return `acf-mru-opt-${entryId.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

/** Determines whether releasing a keyboard key commits the active quick-switch selection. */
export function shouldCommitOnModifierRelease(
  releasedKey: string,
  holdModifier: MruHoldModifier,
  holdReleaseArmed: boolean,
): boolean {
  if (!holdReleaseArmed) return false;
  if (holdModifier === 'Control') return releasedKey === 'Control';
  if (holdModifier === 'Alt') return releasedKey === 'Alt';
  if (holdModifier === 'Meta') return releasedKey === 'Meta';
  return false;
}

/* ============================================================================
 * 4. Rendering Helpers
 * ========================================================================== */

function renderHighlightedTitle(title: string, matchIndices: readonly number[]): React.ReactNode {
  if (matchIndices.length === 0) return title;
  const hitSet = new Set(matchIndices);
  const nodes: React.ReactNode[] = [];
  let runStart = 0;
  let runHit = hitSet.has(0);

  for (let i = 1; i <= title.length; i += 1) {
    const isHit = i < title.length ? hitSet.has(i) : !runHit;
    if (isHit !== runHit) {
      const slice = title.slice(runStart, i);
      nodes.push(
        runHit ? (
          <mark key={`${runStart}-${i}`} data-testid="mru-title-hit" className="acf-mru-match">
            {slice}
          </mark>
        ) : (
          <React.Fragment key={`${runStart}-${i}`}>{slice}</React.Fragment>
        ),
      );
      runStart = i;
      runHit = isHit;
    }
  }
  return nodes;
}

function KindIcon({ kind }: { kind: MruEntryKind }): React.JSX.Element {
  switch (kind) {
    case 'workspace':
      return <FolderGit2 className="size-3.5" aria-hidden="true" />;
    case 'execution':
      return <Terminal className="size-3.5" aria-hidden="true" />;
    case 'playbook':
      return <Workflow className="size-3.5" aria-hidden="true" />;
    case 'session':
    default:
      return <MessageSquare className="size-3.5" aria-hidden="true" />;
  }
}

function resolveVisualStatus(entry: MruEntry): MruEntryStatus {
  if (entry.status && VALID_STATUSES.has(entry.status)) return entry.status;
  if (entry.activeStreaming) return 'running';
  return 'idle';
}

/* ============================================================================
 * 5. MruSessionSwitcherOverlay Component
 * ========================================================================== */

export function MruSessionSwitcherOverlay({
  open,
  onOpenChange,
  entries,
  activeEntryId,
  onSelect,
  onTogglePin,
  openMode = 'search',
  holdModifier = 'Control',
  locale: localeOverride,
  initialQuery = '',
  now,
}: MruSessionSwitcherOverlayProps): React.JSX.Element | null {
  const locale: RendererLocale = localeOverride ?? getRendererLocale();
  const copy = COPY[locale];

  const [query, setQuery] = useState(initialQuery);
  const [kindFilter, setKindFilter] = useState<MruEntryKind | 'all'>('all');
  const [composing, setComposing] = useState(false);
  const [holdReleaseArmed, setHoldReleaseArmed] = useState<boolean>(openMode === 'quick-switch');
  const [activeHoldModifier, setActiveHoldModifier] = useState<MruHoldModifier>(holdModifier);
  const [localPinOverrides, setLocalPinOverrides] = useState<Record<string, boolean>>({});

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // Apply standalone local pin overrides only when host did not supply `onTogglePin`.
  const effectiveEntries = useMemo<MruEntry[]>(() => {
    if (typeof onTogglePin === 'function' || Object.keys(localPinOverrides).length === 0) {
      return [...entries];
    }
    return entries.map((item) =>
      Object.prototype.hasOwnProperty.call(localPinOverrides, item.id)
        ? { ...item, pinned: localPinOverrides[item.id] }
        : item,
    );
  }, [entries, onTogglePin, localPinOverrides]);

  const kindCounts = useMemo<Record<MruEntryKind | 'all', number>>(() => {
    const counts: Record<MruEntryKind | 'all', number> = {
      all: effectiveEntries.length,
      session: 0,
      workspace: 0,
      execution: 0,
      playbook: 0,
    };
    for (const item of effectiveEntries) {
      if (VALID_KINDS.has(item.kind)) {
        counts[item.kind] += 1;
      }
    }
    return counts;
  }, [effectiveEntries]);

  const ranked = useMemo(
    () => rankMruEntries(effectiveEntries, query, kindFilter),
    [effectiveEntries, query, kindFilter],
  );

  const [selectedIndex, setSelectedIndex] = useState<number>(() =>
    computeInitialSelectionIndex(ranked.length, openMode),
  );

  // Clamp active index safely whenever filtered list shrinks or grows.
  const safeSelectedIndex = useMemo(() => {
    if (ranked.length === 0) return -1;
    if (selectedIndex < 0) return 0;
    return Math.min(selectedIndex, ranked.length - 1);
  }, [ranked.length, selectedIndex]);

  const selectedRanked = safeSelectedIndex >= 0 ? ranked[safeSelectedIndex] : undefined;
  const selectedOptionId = selectedRanked ? mruOptionId(selectedRanked.entry.id) : undefined;

  // Keep latest callbacks/selection accessible to window keyup handler without stale closures.
  const commitStateRef = useRef({
    selectedEntry: selectedRanked?.entry,
    holdReleaseArmed,
    activeHoldModifier,
    onSelect,
    onOpenChange,
  });
  commitStateRef.current = {
    selectedEntry: selectedRanked?.entry,
    holdReleaseArmed,
    activeHoldModifier,
    onSelect,
    onOpenChange,
  };

  // Reset state, capture prior focus, and focus search input on open; restore focus on close.
  useEffect(() => {
    if (!open) {
      const restoreTarget = previousFocusRef.current;
      previousFocusRef.current = null;
      if (restoreTarget && typeof restoreTarget.focus === 'function') {
        restoreTarget.focus();
      }
      return undefined;
    }

    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      previousFocusRef.current = document.activeElement;
    }

    setQuery(initialQuery);
    setKindFilter('all');
    setComposing(false);
    const armed = openMode === 'quick-switch' && initialQuery.trim() === '';
    setHoldReleaseArmed(armed);
    setActiveHoldModifier(holdModifier);
    setSelectedIndex(computeInitialSelectionIndex(effectiveEntries.length, openMode));

    const focusInput = (): void => {
      inputRef.current?.focus();
    };
    if (typeof requestAnimationFrame === 'function') {
      const frame = requestAnimationFrame(focusInput);
      return () => cancelAnimationFrame(frame);
    }
    focusInput();
    return undefined;
  }, [open, openMode, holdModifier, initialQuery, effectiveEntries.length]);

  // Keep selected option scrolled into view when cycling with keyboard.
  useEffect(() => {
    if (!open || !selectedOptionId) return;
    const container = listRef.current;
    if (!container || typeof container.querySelector !== 'function') return;
    const activeNode = container.querySelector<HTMLElement>('[data-selected="true"]');
    if (activeNode && typeof activeNode.scrollIntoView === 'function') {
      activeNode.scrollIntoView({ block: 'nearest' });
    }
  }, [open, selectedOptionId]);

  const handleCommitEntry = useCallback(
    (entry: MruEntry): void => {
      setHoldReleaseArmed(false);
      onOpenChange(false);
      onSelect(entry);
    },
    [onOpenChange, onSelect],
  );

  const handleTogglePin = useCallback(
    (entry: MruEntry): void => {
      if (typeof onTogglePin === 'function') {
        onTogglePin(entry);
      } else {
        setLocalPinOverrides((prev) => ({
          ...prev,
          [entry.id]: !entry.pinned,
        }));
      }
    },
    [onTogglePin],
  );

  // Global window keydown (Escape fallback + Ctrl/Alt+Tab cycling) & keyup (hold-and-release commit).
  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;

    const handleWindowKeyUp = (event: KeyboardEvent): void => {
      const state = commitStateRef.current;
      if (!shouldCommitOnModifierRelease(event.key, state.activeHoldModifier, state.holdReleaseArmed)) {
        return;
      }
      if (state.selectedEntry) {
        setHoldReleaseArmed(false);
        state.onOpenChange(false);
        state.onSelect(state.selectedEntry);
      } else {
        setHoldReleaseArmed(false);
        state.onOpenChange(false);
      }
    };

    const handleWindowKeyDown = (event: KeyboardEvent): void => {
      if (shouldDismissOnEscape(event, true)) {
        event.preventDefault();
        setHoldReleaseArmed(false);
        commitStateRef.current.onOpenChange(false);
      }
    };

    window.addEventListener('keyup', handleWindowKeyUp);
    window.addEventListener('keydown', handleWindowKeyDown);
    return () => {
      window.removeEventListener('keyup', handleWindowKeyUp);
      window.removeEventListener('keydown', handleWindowKeyDown);
    };
  }, [open]);

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      setHoldReleaseArmed(false);
      onOpenChange(false);
      return;
    }

    // Ctrl+Tab / Alt+Tab / Shift+Tab cycling
    if (event.key === 'Tab') {
      event.preventDefault();
      if (ranked.length === 0) return;
      const direction: MruCycleDirection = event.shiftKey ? 'prev' : 'next';
      setSelectedIndex((prev) => computeCycleIndex(prev, ranked.length, direction));
      if (query.trim() === '') {
        if (event.ctrlKey) {
          setActiveHoldModifier('Control');
          setHoldReleaseArmed(true);
        } else if (event.altKey) {
          setActiveHoldModifier('Alt');
          setHoldReleaseArmed(true);
        }
      }
      return;
    }

    if (ranked.length === 0) return;

    if (event.key === 'ArrowDown' || (event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'n')) {
      event.preventDefault();
      setSelectedIndex((prev) => computeCycleIndex(prev, ranked.length, 'next'));
      return;
    }

    if (event.key === 'ArrowUp' || (event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'p')) {
      event.preventDefault();
      setSelectedIndex((prev) => computeCycleIndex(prev, ranked.length, 'prev'));
      return;
    }

    if (event.key === 'Home') {
      event.preventDefault();
      setSelectedIndex(0);
      return;
    }

    if (event.key === 'End') {
      event.preventDefault();
      setSelectedIndex(ranked.length - 1);
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      if (selectedRanked) {
        handleCommitEntry(selectedRanked.entry);
      }
      return;
    }

    if (event.altKey && event.key.toLowerCase() === 'p') {
      event.preventDefault();
      if (selectedRanked) {
        handleTogglePin(selectedRanked.entry);
      }
    }
  };

  if (!open) return null;

  const isFiltered = query.trim().length > 0 || kindFilter !== 'all';
  const showPinnedSplit = !isFiltered && ranked.some((item) => item.entry.pinned) && ranked.some((item) => !item.entry.pinned);
  const firstUnpinnedIndex = showPinnedSplit ? ranked.findIndex((item) => !item.entry.pinned) : -1;
  const referenceNow = now ?? Date.now();

  return (
    <div
      className="acf-mru-backdrop"
      data-testid="mru-switcher-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          setHoldReleaseArmed(false);
          onOpenChange(false);
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={TITLE_ID}
        aria-describedby={HINT_ID}
        data-testid="mru-switcher-dialog"
        data-open-mode={openMode}
        className="acf-mru-panel"
      >
        <h2 id={TITLE_ID} className="sr-only">
          {copy.title}
        </h2>
        <p id={HINT_ID} className="sr-only">
          {copy.searchPlaceholder}
        </p>

        {/* Top instant filter bar */}
        <div className="acf-mru-header">
          <Search className="acf-mru-search-icon size-4" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={LISTBOX_ID}
            aria-activedescendant={selectedOptionId}
            aria-label={copy.searchAria}
            data-testid="mru-switcher-input"
            value={query}
            placeholder={copy.searchPlaceholder}
            onChange={(event) => {
              const nextVal = event.target.value;
              setQuery(nextVal);
              setHoldReleaseArmed(false);
              setSelectedIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            className="acf-mru-input"
          />
          {holdReleaseArmed ? (
            <span className="acf-mru-hold-pill" data-testid="mru-hold-release-badge">
              {copy.holdReleaseHint(activeHoldModifier)}
            </span>
          ) : null}
          {query ? (
            <button
              type="button"
              aria-label={copy.clearQueryAria}
              data-testid="mru-clear-query"
              onClick={() => {
                setQuery('');
                setSelectedIndex(0);
                inputRef.current?.focus();
              }}
              className="acf-mru-clear-btn"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
          <Kbd>Esc</Kbd>
        </div>

        {/* Category filter chips */}
        <div
          role="toolbar"
          aria-label={copy.filterBarAria}
          className="acf-mru-filter-bar"
          data-testid="mru-kind-filters"
        >
          {KIND_FILTER_ORDER.map((kind) => {
            const count = kindCounts[kind];
            const active = kindFilter === kind;
            const label = kind === 'all' ? copy.allKinds : copy.kindLabel[kind];
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={active}
                data-active={active ? 'true' : 'false'}
                data-testid={`mru-filter-${kind}`}
                onClick={() => {
                  setKindFilter(kind);
                  setHoldReleaseArmed(false);
                  setSelectedIndex(0);
                  inputRef.current?.focus();
                }}
                className="acf-mru-filter-chip"
              >
                <span>{label}</span>
                {count > 0 ? <span className="acf-mru-filter-count">{count}</span> : null}
              </button>
            );
          })}
        </div>

        {/* Results listbox */}
        <div
          ref={listRef}
          id={LISTBOX_ID}
          role="listbox"
          aria-label={copy.listboxAria}
          data-testid="mru-switcher-listbox"
          className="acf-mru-list"
        >
          {ranked.length === 0 ? (
            <div className="acf-mru-empty" data-testid="mru-empty-state">
              <div className="acf-mru-empty-title">
                {effectiveEntries.length === 0 ? copy.emptyNoHistoryTitle : copy.emptyNoMatchTitle}
              </div>
              <div className="acf-mru-empty-hint">
                {effectiveEntries.length === 0
                  ? copy.emptyNoHistoryHint
                  : copy.emptyNoMatchHint(query.trim())}
              </div>
              {isFiltered ? (
                <button
                  type="button"
                  data-testid="mru-reset-filter"
                  onClick={() => {
                    setQuery('');
                    setKindFilter('all');
                    setSelectedIndex(0);
                    inputRef.current?.focus();
                  }}
                  className="acf-mru-empty-reset"
                >
                  {copy.clearFilterBtn}
                </button>
              ) : null}
            </div>
          ) : (
            <>
              {isFiltered ? (
                <div className="acf-mru-section-label">
                  <span>{copy.resultsSection(ranked.length)}</span>
                </div>
              ) : showPinnedSplit ? (
                <div className="acf-mru-section-label">
                  <span>{copy.pinnedSection}</span>
                </div>
              ) : (
                <div className="acf-mru-section-label">
                  <span>{ranked[0]?.entry.pinned ? copy.pinnedSection : copy.recentSection}</span>
                </div>
              )}

              {ranked.map((item, idx) => {
                const { entry, titleMatchIndices } = item;
                const isSelected = idx === safeSelectedIndex;
                const isCurrent = Boolean(activeEntryId && entry.id === activeEntryId);
                const visualStatus = resolveVisualStatus(entry);
                const statusText = copy.statusLabel[visualStatus];
                const showPulse = Boolean(entry.activeStreaming || visualStatus === 'running');
                const wsBasename = extractWorkspaceBasename(entry.workspacePath);
                const relativeTime = formatRelativeLastUsed(entry.lastUsedAt, referenceNow, locale);
                const optId = mruOptionId(entry.id);

                return (
                  <React.Fragment key={entry.id}>
                    {showPinnedSplit && idx === firstUnpinnedIndex ? (
                      <div className="acf-mru-section-label">
                        <span>{copy.recentSection}</span>
                      </div>
                    ) : null}
                    <div
                      id={optId}
                      role="option"
                      aria-selected={isSelected}
                      data-selected={isSelected ? 'true' : 'false'}
                      data-entry-id={entry.id}
                      data-entry-kind={entry.kind}
                      data-entry-pinned={entry.pinned ? 'true' : 'false'}
                      data-testid={`mru-option-${entry.id}`}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => handleCommitEntry(entry)}
                      className={cn('acf-mru-row')}
                    >
                      {/* Status dot */}
                      <span
                        className="acf-mru-status-wrap"
                        title={statusText}
                        aria-label={statusText}
                        data-testid={`mru-status-${entry.id}`}
                      >
                        {showPulse ? <span className="acf-mru-status-pulse" aria-hidden="true" /> : null}
                        <span
                          className="acf-mru-status-dot"
                          data-status={visualStatus}
                          aria-hidden="true"
                        />
                      </span>

                      {/* Kind icon */}
                      <span className="acf-mru-icon-box" data-kind={entry.kind} aria-hidden="true">
                        <KindIcon kind={entry.kind} />
                      </span>

                      {/* Title & compact metadata */}
                      <div className="acf-mru-main">
                        <div className="acf-mru-title-line">
                          <span className="acf-mru-title">
                            {renderHighlightedTitle(entry.title, titleMatchIndices)}
                          </span>
                          {isCurrent ? (
                            <span className="acf-mru-current-pill" data-testid={`mru-current-${entry.id}`}>
                              {copy.currentPill}
                            </span>
                          ) : null}
                          {entry.activeStreaming ? (
                            <span className="acf-mru-streaming-pill" data-testid={`mru-streaming-${entry.id}`}>
                              <Sparkles className="size-2.5" aria-hidden="true" />
                              {copy.streamingPill}
                            </span>
                          ) : null}
                          {visualStatus === 'waiting-approval' ? (
                            <span className="acf-mru-approval-pill" data-testid={`mru-approval-${entry.id}`}>
                              {copy.approvalPill(entry.pendingCount)}
                            </span>
                          ) : null}
                        </div>

                        <div className="acf-mru-meta-line">
                          <span
                            className="acf-mru-kind-badge"
                            data-kind={entry.kind}
                            data-testid={`mru-kind-${entry.id}`}
                          >
                            {copy.kindLabel[entry.kind]}
                          </span>
                          {wsBasename ? (
                            <span
                              className="acf-mru-ws-pill"
                              title={entry.workspacePath}
                              data-testid={`mru-workspace-${entry.id}`}
                            >
                              <FolderGit2 className="size-2.5 shrink-0" aria-hidden="true" />
                              <span className="acf-mru-ws-pill-text">{wsBasename}</span>
                            </span>
                          ) : null}
                          {entry.employeeName ? (
                            <span
                              className="acf-mru-employee-pill"
                              title={entry.employeeName}
                              data-testid={`mru-employee-${entry.id}`}
                            >
                              <Bot className="size-2.5 shrink-0" aria-hidden="true" />
                              <span className="acf-mru-employee-text">{entry.employeeName}</span>
                            </span>
                          ) : null}
                          {entry.subtitle ? (
                            <span className="acf-mru-subtitle" title={entry.subtitle}>
                              {entry.subtitle}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      {/* Relative timestamp + Pin toggle */}
                      <div className="acf-mru-trail">
                        {relativeTime ? (
                          <span className="acf-mru-time" data-testid={`mru-time-${entry.id}`}>
                            <Clock className="size-3" aria-hidden="true" />
                            <span>{relativeTime}</span>
                          </span>
                        ) : null}
                        <button
                          type="button"
                          aria-pressed={Boolean(entry.pinned)}
                          aria-label={entry.pinned ? copy.unpinAria(entry.title) : copy.pinAria(entry.title)}
                          title={entry.pinned ? copy.unpinAria(entry.title) : copy.pinAria(entry.title)}
                          data-pinned={entry.pinned ? 'true' : 'false'}
                          data-testid={`mru-pin-${entry.id}`}
                          onMouseDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            event.stopPropagation();
                            handleTogglePin(entry);
                          }}
                          className="acf-mru-pin-btn"
                        >
                          {entry.pinned ? (
                            <PinOff className="size-3.5" aria-hidden="true" />
                          ) : (
                            <Pin className="size-3.5" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>
                  </React.Fragment>
                );
              })}
            </>
          )}
        </div>

        {/* Keyboard-first footer legend */}
        <div className="acf-mru-footer">
          <div className="acf-mru-footer-hints">
            <span className="acf-mru-footer-hint">
              <Kbd>Ctrl+Tab</Kbd>
              <Kbd>↑↓</Kbd>
              <span>{copy.footerCycle}</span>
            </span>
            <span className="acf-mru-footer-hint">
              <Kbd>
                <CornerDownLeft className="size-2.5 inline" aria-hidden="true" />
              </Kbd>
              <span>{copy.footerOpen}</span>
            </span>
            <span className="acf-mru-footer-hint">
              <Kbd>Alt+P</Kbd>
              <span>{copy.footerPin}</span>
            </span>
            <span className="acf-mru-footer-hint">
              <Kbd>Esc</Kbd>
              <span>{copy.footerClose}</span>
            </span>
          </div>
          <span className="acf-mru-footer-count" data-testid="mru-footer-count">
            {copy.footerCount(ranked.length, effectiveEntries.length)}
          </span>
        </div>
      </div>
    </div>
  );
}

export default MruSessionSwitcherOverlay;
