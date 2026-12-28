/**
 * Wave 56 DESKTOP-2 — Multi-Workspace Layout Presets Bar & Quick Switcher (R14 #5 / R9)
 *
 * Compact desktop workstation layout switcher allowing instant 1-click or
 * keyboard-driven switching between 4 curated pane layouts (`focus_chat`,
 * `code_diff`, `terminal_ops`, `full_monitor`), with optional per-workspace
 * layout persistence & pin indicator.
 *
 * Pure engine helpers (`buildWorkspaceLayoutSnapshot`, `resolvePresetByShortcutIndex`,
 * `loadWorkspaceLayoutPreset`, `saveWorkspaceLayoutPreset`, `inferWorkspaceLayoutPreset`,
 * `matchLayoutPresetShortcut`, etc.) are exported directly so both host shells
 * (`LocalWorkbenchShell`) and Node selftests consume a single source of truth.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  FileDiff,
  LayoutDashboard,
  MessageSquare,
  Pin,
  PinOff,
  Terminal,
} from 'lucide-react';
import { getRendererLocale, type RendererLocale } from '../i18n';
import { cn } from '../ui';
import './workspace-layout-presets.css';

/* ============================================================================
 * 1. Public Domain Types & Constants
 * ========================================================================== */

export type WorkspaceLayoutPresetId =
  | 'focus_chat'
  | 'code_diff'
  | 'terminal_ops'
  | 'full_monitor';

/**
 * Matches `InspectorTab` in `SessionInspector.tsx` verbatim (kept as a local
 * literal union so this component stays decoupled from `local-agent/`).
 */
export type WorkspaceInspectorTab =
  | 'overview'
  | 'execution'
  | 'files'
  | 'artifacts'
  | 'approvals'
  | 'subagents';

export type WorkspaceInspectorSubView = 'files' | 'git' | 'activity';

export type WorkspaceDrawerState = 'none' | 'inspector';

export type WorkspaceLayoutPresetIconName =
  | 'MessageSquare'
  | 'FileDiff'
  | 'Terminal'
  | 'LayoutDashboard';

export type WorkspaceLayoutShortcutStyle = 'alt' | 'ctrl-alt' | 'cmd-shift' | 'meta';

/**
 * Concrete pane state snapshot matching `LocalWorkbenchShell.tsx` & `dock-layout.ts`
 * state names and width/height bounds:
 *  - `railWidth`: [RAIL_WIDTH_MIN=220, RAIL_WIDTH_MAX=340], default 256
 *  - `inspectorWidth`: [300, 680] (files/git default 420, overview default 360)
 *  - `terminalHeight`: [TERMINAL_HEIGHT_MIN=150, TERMINAL_HEIGHT_MAX=420], default 220
 */
export interface WorkspaceLayoutSnapshot {
  presetId: WorkspaceLayoutPresetId;
  /** Maps directly to `sidebarCollapsed` in `LocalWorkbenchShell`. */
  sidebarCollapsed: boolean;
  /** Target sidebar rail width when expanded (px). */
  railWidth: number;
  /** Maps directly to `inspectorDrawer` (`drawer === 'inspector'`). */
  inspectorOpen: boolean;
  /** Maps directly to `drawer` (`'none' | 'inspector'`) in `LocalWorkbenchShell`. */
  drawer: WorkspaceDrawerState;
  /** Target `SessionInspector` tab when `inspectorOpen` is true; `null` when hidden. */
  inspectorTab: WorkspaceInspectorTab | null;
  /** Target docked inspector width (px), within `DOCK_WIDTH_PRESETS` bounds. */
  inspectorWidth: number;
  /** Optional sub-focus hint for the inspector tab (`'git'` in `code_diff`, `'activity'` in `full_monitor`). */
  inspectorSubView: WorkspaceInspectorSubView | null;
  /** Maps directly to `terminalOpen` in `LocalWorkbenchShell`. */
  terminalOpen: boolean;
  /** Target bottom terminal dock height (px). */
  terminalHeight: number;
}

export interface WorkspaceLayoutPresetMeta {
  readonly id: WorkspaceLayoutPresetId;
  readonly shortcutIndex: 1 | 2 | 3 | 4;
  readonly iconName: WorkspaceLayoutPresetIconName;
  readonly snapshot: Readonly<WorkspaceLayoutSnapshot>;
}

export interface LiveWorkbenchPaneState {
  sidebarCollapsed: boolean;
  inspectorOpen: boolean;
  inspectorTab?: WorkspaceInspectorTab | null;
  terminalOpen: boolean;
}

export interface WorkspaceLayoutStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface WorkspaceLayoutShortcutEventLike {
  key?: string;
  code?: string;
  keyCode?: number;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  target?: unknown;
}

export interface WorkspaceLayoutPresetCopy {
  label: string;
  shortLabel: string;
  description: string;
}

export interface WorkspaceLayoutPresetTexts {
  groupLabel: string;
  presets: Readonly<Record<WorkspaceLayoutPresetId, WorkspaceLayoutPresetCopy>>;
  formatPresetAriaLabel: (label: string, shortcutHint: string) => string;
  formatPresetTooltip: (
    label: string,
    description: string,
    shortcutHint: string,
    pinned: boolean,
  ) => string;
  pinToWorkspace: (workspaceName: string | null) => string;
  unpinFromWorkspace: (workspaceName: string | null) => string;
  pinnedBadgeLabel: string;
}

export interface UseWorkspaceLayoutPresetShortcutsOptions {
  /** Whether the window keydown listener is active. */
  enabled: boolean;
  /** Called when a valid conflict-safe shortcut triggers a preset selection. */
  onSelect: (presetId: WorkspaceLayoutPresetId, snapshot: WorkspaceLayoutSnapshot) => void;
}

export interface WorkspaceLayoutPresetBarProps {
  /** Currently active preset id, or `null` when user is in a custom manual layout. */
  activePreset: WorkspaceLayoutPresetId | null;
  /** Invoked when the user selects a preset via click, radiogroup arrow key, or global shortcut. */
  onSelectPreset: (presetId: WorkspaceLayoutPresetId, snapshot: WorkspaceLayoutSnapshot) => void;
  /** Active workspace path used for per-workspace pin state and persistence. */
  workspacePath?: string | null;
  /** Optional explicit workspace label (defaults to basename of `workspacePath`). */
  workspaceName?: string | null;
  /** Controlled per-workspace pin flag; when omitted, reflects persisted storage for `workspacePath`. */
  pinned?: boolean;
  /** Invoked when user toggles the per-workspace pin indicator button. */
  onTogglePin?: (
    presetId: WorkspaceLayoutPresetId,
    nextPinned: boolean,
    workspacePath: string | null,
  ) => void;
  /** Show the per-workspace pin button (defaults to `true` when `workspacePath` or `onTogglePin` is provided). */
  showPinIndicator?: boolean;
  /** Show truncated workspace basename next to the pin button (default `false`). */
  showWorkspaceName?: boolean;
  /** Automatically write/clear persistence on select/pin when `true` (default `false`). */
  autoPersist?: boolean;
  /** Attach conflict-safe global keyboard shortcuts (`Alt+1..4` / `Ctrl+Alt+1..4` / `Cmd+Shift+1..4`). */
  enableKeyboardShortcuts?: boolean;
  /** Show inline shortcut keycaps (`⌥1`..`⌥4` / `Alt+1`..`4`) inside pills (default `true`). */
  showShortcuts?: boolean;
  /** Visual shortcut hint style (default `'alt'`). */
  shortcutStyle?: WorkspaceLayoutShortcutStyle;
  /** Icon-focused compact density hiding pill text labels while retaining tooltips & ARIA labels. */
  compact?: boolean;
  /** Rendering mode: `'bar'` (inline segmented bar, default) or `'menu'` (single compact dropdown button for calm titlebars). */
  variant?: 'bar' | 'menu';
  /** Bar vertical size: `'sm'` (28px, WorkbenchHeader-native) or `'md'` (32px, toolbar). Default `'sm'`. */
  size?: 'sm' | 'md';
  /** Explicit locale override (defaults to `getRendererLocale()`). */
  locale?: RendererLocale;
  /** Explicit macOS platform override for deterministic shortcut glyph rendering. */
  isMac?: boolean;
  /** Optional injected storage adapter for deterministic tests. */
  storage?: WorkspaceLayoutStorageLike | null;
  /** Additional CSS class on root wrapper. */
  className?: string;
  /** Root `data-testid` (default `'workspace-layout-preset-bar'`). */
  testId?: string;
}

export const WORKSPACE_LAYOUT_PRESET_STORAGE_KEY = 'acf.desktop.workspaceLayoutPresets.v1';
export const WORKSPACE_LAYOUT_PRESET_EVENT = 'acf:apply-workspace-layout-preset';
export const DEFAULT_WORKSPACE_LAYOUT_PRESET: WorkspaceLayoutPresetId = 'full_monitor';
export const DEFAULT_WORKSPACE_KEY = '__default__';
export const MAX_PERSISTED_WORKSPACE_PRESETS = 64;
const MAX_STORED_JSON_LENGTH = 32_768;

const SNAPSHOT_TABLE: Readonly<Record<WorkspaceLayoutPresetId, Readonly<WorkspaceLayoutSnapshot>>> = Object.freeze({
  focus_chat: Object.freeze({
    presetId: 'focus_chat',
    sidebarCollapsed: true,
    railWidth: 256,
    inspectorOpen: false,
    drawer: 'none',
    inspectorTab: null,
    inspectorWidth: 360,
    inspectorSubView: null,
    terminalOpen: false,
    terminalHeight: 220,
  }),
  code_diff: Object.freeze({
    presetId: 'code_diff',
    sidebarCollapsed: false,
    railWidth: 224,
    inspectorOpen: true,
    drawer: 'inspector',
    inspectorTab: 'files',
    inspectorWidth: 460,
    inspectorSubView: 'git',
    terminalOpen: false,
    terminalHeight: 220,
  }),
  terminal_ops: Object.freeze({
    presetId: 'terminal_ops',
    sidebarCollapsed: true,
    railWidth: 256,
    inspectorOpen: true,
    drawer: 'inspector',
    inspectorTab: 'files',
    inspectorWidth: 380,
    inspectorSubView: 'files',
    terminalOpen: true,
    terminalHeight: 300,
  }),
  full_monitor: Object.freeze({
    presetId: 'full_monitor',
    sidebarCollapsed: false,
    railWidth: 256,
    inspectorOpen: true,
    drawer: 'inspector',
    inspectorTab: 'overview',
    inspectorWidth: 360,
    inspectorSubView: 'activity',
    terminalOpen: true,
    terminalHeight: 220,
  }),
});

export const WORKSPACE_LAYOUT_PRESETS: readonly WorkspaceLayoutPresetMeta[] = Object.freeze([
  Object.freeze({
    id: 'focus_chat',
    shortcutIndex: 1,
    iconName: 'MessageSquare',
    snapshot: SNAPSHOT_TABLE.focus_chat,
  }),
  Object.freeze({
    id: 'code_diff',
    shortcutIndex: 2,
    iconName: 'FileDiff',
    snapshot: SNAPSHOT_TABLE.code_diff,
  }),
  Object.freeze({
    id: 'terminal_ops',
    shortcutIndex: 3,
    iconName: 'Terminal',
    snapshot: SNAPSHOT_TABLE.terminal_ops,
  }),
  Object.freeze({
    id: 'full_monitor',
    shortcutIndex: 4,
    iconName: 'LayoutDashboard',
    snapshot: SNAPSHOT_TABLE.full_monitor,
  }),
]);

export const WORKSPACE_LAYOUT_PRESET_IDS: readonly WorkspaceLayoutPresetId[] = Object.freeze(
  WORKSPACE_LAYOUT_PRESETS.map((preset) => preset.id),
);

const PRESET_ID_SET: ReadonlySet<string> = new Set(WORKSPACE_LAYOUT_PRESET_IDS);

/* ============================================================================
 * 2. Pure Layout Preset Engine & Persistence Helpers
 * ========================================================================== */

export function isWorkspaceLayoutPresetId(value: unknown): value is WorkspaceLayoutPresetId {
  return typeof value === 'string' && PRESET_ID_SET.has(value);
}

/**
 * Normalizes a workspace path into a canonical map key across POSIX & Windows
 * paths (unified slashes, trimmed whitespace, stripped trailing slash).
 * Empty / missing paths collapse to `DEFAULT_WORKSPACE_KEY`.
 */
export function normalizeWorkspaceLayoutKey(workspacePath?: string | null): string {
  if (typeof workspacePath !== 'string') return DEFAULT_WORKSPACE_KEY;
  const trimmed = workspacePath.trim();
  if (!trimmed) return DEFAULT_WORKSPACE_KEY;
  const unified = trimmed.replace(/\\/g, '/');
  if (unified === '/' || /^[A-Za-z]:\/?$/.test(unified)) {
    return unified.endsWith('/') ? unified : `${unified}/`;
  }
  const stripped = unified.replace(/\/+$/, '');
  return stripped || DEFAULT_WORKSPACE_KEY;
}

/** Extracts a concise display basename from a workspace path. */
export function workspaceDisplayNameOf(workspacePath?: string | null): string | null {
  if (typeof workspacePath !== 'string') return null;
  const normalized = normalizeWorkspaceLayoutKey(workspacePath);
  if (normalized === DEFAULT_WORKSPACE_KEY) return null;
  if (normalized === '/' || /^[A-Za-z]:\/$/.test(normalized)) return normalized;
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? null;
}

/** Maps a 1-based shortcut slot (`1..4`) to its curated layout preset id. */
export function resolvePresetByShortcutIndex(index: number): WorkspaceLayoutPresetId | null {
  if (!Number.isInteger(index) || index < 1 || index > WORKSPACE_LAYOUT_PRESETS.length) {
    return null;
  }
  return WORKSPACE_LAYOUT_PRESETS[index - 1]?.id ?? null;
}

/**
 * Builds a fresh, mutable pane snapshot for the given layout preset.
 * Unknown runtime values fall back safely to `DEFAULT_WORKSPACE_LAYOUT_PRESET`.
 */
export function buildWorkspaceLayoutSnapshot(
  presetId: WorkspaceLayoutPresetId,
): WorkspaceLayoutSnapshot {
  const safeId = isWorkspaceLayoutPresetId(presetId) ? presetId : DEFAULT_WORKSPACE_LAYOUT_PRESET;
  return { ...SNAPSHOT_TABLE[safeId] };
}

/**
 * Infers which curated preset matches the current live workbench pane visibility,
 * or returns `null` when the user has arranged a custom layout manually.
 */
export function inferWorkspaceLayoutPreset(
  state: LiveWorkbenchPaneState,
): WorkspaceLayoutPresetId | null {
  if (state.sidebarCollapsed && !state.inspectorOpen && !state.terminalOpen) {
    return 'focus_chat';
  }
  if (!state.sidebarCollapsed && state.inspectorOpen && !state.terminalOpen && state.inspectorTab === 'files') {
    return 'code_diff';
  }
  if (state.sidebarCollapsed && state.inspectorOpen && state.terminalOpen) {
    return 'terminal_ops';
  }
  if (!state.sidebarCollapsed && state.inspectorOpen && state.terminalOpen) {
    return 'full_monitor';
  }
  return null;
}

interface PersistedPresetRecord {
  presetId: WorkspaceLayoutPresetId;
  updatedAt: number;
}

function resolveStorage(storage?: WorkspaceLayoutStorageLike | null): WorkspaceLayoutStorageLike | null {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function readPersistedMap(storage?: WorkspaceLayoutStorageLike | null): Record<string, PersistedPresetRecord> {
  const target = resolveStorage(storage);
  if (!target) return {};
  try {
    const raw = target.getItem(WORKSPACE_LAYOUT_PRESET_STORAGE_KEY);
    if (!raw || raw.length > MAX_STORED_JSON_LENGTH) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, PersistedPresetRecord> = {};
    for (const [rawKey, val] of Object.entries(parsed as Record<string, unknown>)) {
      const key = rawKey === DEFAULT_WORKSPACE_KEY ? DEFAULT_WORKSPACE_KEY : normalizeWorkspaceLayoutKey(rawKey);
      if (isWorkspaceLayoutPresetId(val)) {
        out[key] = { presetId: val, updatedAt: 0 };
      } else if (val && typeof val === 'object' && !Array.isArray(val)) {
        const rec = val as Record<string, unknown>;
        if (isWorkspaceLayoutPresetId(rec.presetId)) {
          const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt)
            ? rec.updatedAt
            : 0;
          out[key] = { presetId: rec.presetId, updatedAt };
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writePersistedMap(
  map: Record<string, PersistedPresetRecord>,
  storage?: WorkspaceLayoutStorageLike | null,
): boolean {
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    const entries = Object.entries(map);
    if (entries.length === 0 && typeof target.removeItem === 'function') {
      target.removeItem(WORKSPACE_LAYOUT_PRESET_STORAGE_KEY);
      return true;
    }
    // Bound persisted workspace entries to avoid unbounded localStorage growth.
    entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    const bounded = Object.fromEntries(entries.slice(0, MAX_PERSISTED_WORKSPACE_PRESETS));
    target.setItem(WORKSPACE_LAYOUT_PRESET_STORAGE_KEY, JSON.stringify(bounded));
    return true;
  } catch {
    return false;
  }
}

/** Loads the persisted layout preset for a specific workspace (or `null` if unset). */
export function loadWorkspaceLayoutPreset(
  workspacePath?: string | null,
  storage?: WorkspaceLayoutStorageLike | null,
): WorkspaceLayoutPresetId | null {
  const key = normalizeWorkspaceLayoutKey(workspacePath);
  const map = readPersistedMap(storage);
  return map[key]?.presetId ?? null;
}

/** Persists a layout preset for a specific workspace path (with bounded LRU cap). */
export function saveWorkspaceLayoutPreset(
  workspacePath: string | null | undefined,
  presetId: WorkspaceLayoutPresetId,
  storage?: WorkspaceLayoutStorageLike | null,
  now: number = Date.now(),
): boolean {
  if (!isWorkspaceLayoutPresetId(presetId)) return false;
  const key = normalizeWorkspaceLayoutKey(workspacePath);
  const map = readPersistedMap(storage);
  const safeNow = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  map[key] = { presetId, updatedAt: safeNow };
  return writePersistedMap(map, storage);
}

/** Removes the persisted layout preset for a specific workspace path. */
export function clearWorkspaceLayoutPreset(
  workspacePath?: string | null,
  storage?: WorkspaceLayoutStorageLike | null,
): boolean {
  const key = normalizeWorkspaceLayoutKey(workspacePath);
  const map = readPersistedMap(storage);
  if (!Object.prototype.hasOwnProperty.call(map, key)) return true;
  delete map[key];
  return writePersistedMap(map, storage);
}

/** Returns a sanitized workspacePath -> presetId dictionary of all saved entries. */
export function listSavedWorkspaceLayoutPresets(
  storage?: WorkspaceLayoutStorageLike | null,
): Record<string, WorkspaceLayoutPresetId> {
  const map = readPersistedMap(storage);
  const result: Record<string, WorkspaceLayoutPresetId> = {};
  for (const [key, rec] of Object.entries(map)) {
    result[key] = rec.presetId;
  }
  return result;
}

/* ============================================================================
 * 3. Keyboard Shortcut Matching & ARIA Radiogroup Navigation Helpers
 * ========================================================================== */

/** Returns true when keyboard focus is inside a text input / editable surface. */
export function isEditableKeyboardTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable === true) return true;
  if (typeof el.getAttribute === 'function') {
    const role = el.getAttribute('role');
    if (role === 'textbox' || role === 'combobox' || role === 'searchbox') return true;
    const ce = el.getAttribute('contenteditable');
    if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
  }
  if (typeof el.closest === 'function') {
    if (el.closest('[contenteditable="true"], [role="textbox"]')) return true;
  }
  return false;
}

function extractShortcutDigit(event: WorkspaceLayoutShortcutEventLike): number | null {
  // Prefer physical key `code` so macOS Option+1..4 (`¡`, `™`, `£`, `¢`) resolves cleanly.
  if (typeof event.code === 'string') {
    const codeMatch = /^(?:Digit|Numpad)([1-4])$/.exec(event.code);
    if (codeMatch?.[1]) return Number(codeMatch[1]);
  }
  if (typeof event.key === 'string' && /^[1-4]$/.test(event.key)) {
    return Number(event.key);
  }
  return null;
}

/**
 * Resolves a conflict-safe layout preset keyboard shortcut:
 *  - Accepts `Alt+1..4`, `Ctrl+Alt+1..4`, `Cmd+Alt+1..4`, and `Cmd+Shift+1..4`.
 *  - Deliberately ignores bare `Cmd+1..4` / `Ctrl+1..4` (reserved by `workbench-shortcuts.ts`
 *    desktop tab switches & browser tab switching).
 *  - Ignores IME composition, repeated keydown, defaultPrevented events, and editable targets.
 */
export function matchLayoutPresetShortcut(
  event: WorkspaceLayoutShortcutEventLike | null | undefined,
): WorkspaceLayoutPresetId | null {
  if (!event) return null;
  if (event.defaultPrevented === true || event.repeat === true) return null;
  if (event.isComposing === true || event.keyCode === 229) return null;
  if (isEditableKeyboardTarget(event.target)) return null;

  const alt = event.altKey === true;
  const ctrl = event.ctrlKey === true;
  const meta = event.metaKey === true;
  const shift = event.shiftKey === true;

  const isAltChord = alt && !shift && !(ctrl && meta);
  const isCmdShiftChord = meta && shift && !alt && !ctrl;
  if (!isAltChord && !isCmdShiftChord) return null;

  const digit = extractShortcutDigit(event);
  if (digit === null) return null;
  return resolvePresetByShortcutIndex(digit);
}

/** Formats concise keycap hint text for a preset slot (`1..4`). */
export function formatPresetShortcutHint(
  index: number,
  isMac: boolean,
  style: WorkspaceLayoutShortcutStyle = 'alt',
): string {
  if (!Number.isInteger(index) || index < 1 || index > 4) return '';
  if (style === 'meta') {
    return isMac ? `⌘${index}` : `Ctrl+${index}`;
  }
  if (style === 'ctrl-alt') {
    return isMac ? `⌃⌥${index}` : `Ctrl+Alt+${index}`;
  }
  if (style === 'cmd-shift') {
    return isMac ? `⌘⇧${index}` : `Ctrl+Alt+${index}`;
  }
  return isMac ? `⌥${index}` : `Alt+${index}`;
}

/** Formats WAI-ARIA `aria-keyshortcuts` token for a preset slot (`1..4`). */
export function formatPresetAriaKeyShortcut(
  index: number,
  style: WorkspaceLayoutShortcutStyle = 'alt',
): string {
  if (!Number.isInteger(index) || index < 1 || index > 4) return '';
  if (style === 'meta') return `Meta+${index}`;
  if (style === 'ctrl-alt') return `Control+Alt+${index}`;
  if (style === 'cmd-shift') return `Meta+Shift+${index}`;
  return `Alt+${index}`;
}

/** Pure WAI-ARIA radiogroup keyboard index computation (wraps at ends). */
export function computeRadioFocusIndex(
  currentIndex: number,
  key: string,
  total: number,
): number | null {
  if (total <= 0) return null;
  const clamped = Math.min(total - 1, Math.max(0, currentIndex));
  if (key === 'ArrowRight' || key === 'ArrowDown') return (clamped + 1) % total;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (clamped - 1 + total) % total;
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  return null;
}

/* ============================================================================
 * 4. Bilingual UI Copy (zh / en)
 * ========================================================================== */

const TEXTS_ZH: WorkspaceLayoutPresetTexts = {
  groupLabel: '工作区布局预设',
  presets: {
    focus_chat: {
      label: '专注对话',
      shortLabel: '专注',
      description: '收起侧栏、右侧检查器与底部终端，专注对话与规划',
    },
    code_diff: {
      label: '代码审查',
      shortLabel: '审查',
      description: '紧凑侧栏并展开文件与 Git 差异面板，隐藏终端',
    },
    terminal_ops: {
      label: '终端运维',
      shortLabel: '运维',
      description: '收起侧栏，展开文件面板与扩高底部终端进行实时排障',
    },
    full_monitor: {
      label: '全景监控',
      shortLabel: '全景',
      description: '同时展开侧栏、概览检查器与底部终端的完整工作台视图',
    },
  },
  formatPresetAriaLabel: (label, shortcutHint) => `${label}（${shortcutHint}）`,
  formatPresetTooltip: (label, description, shortcutHint, pinned) =>
    pinned
      ? `${label} · ${description}（${shortcutHint}）· 已为当前工作区固定此布局`
      : `${label} · ${description}（${shortcutHint}）`,
  pinToWorkspace: (ws) => (ws ? `将当前布局固定到工作区「${ws}」` : '固定当前布局到工作区'),
  unpinFromWorkspace: (ws) => (ws ? `取消工作区「${ws}」的布局固定` : '取消工作区布局固定'),
  pinnedBadgeLabel: '已为当前工作区固定此布局',
};

const TEXTS_EN: WorkspaceLayoutPresetTexts = {
  groupLabel: 'Workspace layout presets',
  presets: {
    focus_chat: {
      label: 'Focus Chat',
      shortLabel: 'Focus',
      description: 'Collapse sidebar, inspector, and terminal for distraction-free chat',
    },
    code_diff: {
      label: 'Code Diff',
      shortLabel: 'Diff',
      description: 'Compact sidebar with wide Files & Git diff inspector, terminal hidden',
    },
    terminal_ops: {
      label: 'Terminal Ops',
      shortLabel: 'Ops',
      description: 'Collapse sidebar with Files inspector and expanded terminal dock',
    },
    full_monitor: {
      label: 'Full Monitor',
      shortLabel: 'Monitor',
      description: 'Open sidebar, Overview inspector, and terminal dock for full monitoring',
    },
  },
  formatPresetAriaLabel: (label, shortcutHint) => `${label} (${shortcutHint})`,
  formatPresetTooltip: (label, description, shortcutHint, pinned) =>
    pinned
      ? `${label} · ${description} (${shortcutHint}) · Pinned for current workspace`
      : `${label} · ${description} (${shortcutHint})`,
  pinToWorkspace: (ws) => (ws ? `Pin current layout to workspace "${ws}"` : 'Pin current layout to workspace'),
  unpinFromWorkspace: (ws) => (ws ? `Unpin layout for workspace "${ws}"` : 'Unpin workspace layout'),
  pinnedBadgeLabel: 'Pinned for current workspace',
};

export function getWorkspaceLayoutPresetTexts(
  locale?: RendererLocale,
): WorkspaceLayoutPresetTexts {
  const resolved = locale ?? getRendererLocale();
  return resolved === 'zh' ? TEXTS_ZH : TEXTS_EN;
}

/* ============================================================================
 * 5. Global Conflict-Safe Keyboard Shortcut Hook
 * ========================================================================== */

export function useWorkspaceLayoutPresetShortcuts({
  enabled,
  onSelect,
}: UseWorkspaceLayoutPresetShortcutsOptions): void {
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return undefined;
    const handleKeyDown = (event: KeyboardEvent): void => {
      const presetId = matchLayoutPresetShortcut(event);
      if (!presetId) return;
      event.preventDefault();
      onSelectRef.current(presetId, buildWorkspaceLayoutSnapshot(presetId));
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled]);
}

/* ============================================================================
 * 6. Component Rendering Helpers & WorkspaceLayoutPresetBar
 * ========================================================================== */

function detectIsMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? nav.platform ?? nav.userAgent ?? '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

function renderPresetIcon(iconName: WorkspaceLayoutPresetIconName): React.JSX.Element {
  switch (iconName) {
    case 'MessageSquare':
      return <MessageSquare className="acf-layout-preset-icon" aria-hidden="true" />;
    case 'FileDiff':
      return <FileDiff className="acf-layout-preset-icon" aria-hidden="true" />;
    case 'Terminal':
      return <Terminal className="acf-layout-preset-icon" aria-hidden="true" />;
    case 'LayoutDashboard':
      return <LayoutDashboard className="acf-layout-preset-icon" aria-hidden="true" />;
  }
}

function WorkspaceLayoutPresetMenuWrapper({
  activePreset,
  isPinned,
  groupLabel,
  activeLabel,
  testId,
  className,
  open,
  onToggle,
  onClose,
  children,
}: {
  activePreset: WorkspaceLayoutPresetId | null;
  isPinned: boolean;
  groupLabel: string;
  activeLabel: string;
  testId: string;
  className?: string;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const activeMeta = activePreset
    ? WORKSPACE_LAYOUT_PRESETS.find((item) => item.id === activePreset) ?? null
    : null;

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && containerRef.current?.contains(event.target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose, open]);

  return (
    <div
      ref={containerRef}
      className={cn('app-no-drag relative inline-flex items-center', className)}
      data-testid={testId}
      data-active-preset={activePreset ?? 'custom'}
      data-workspace-pinned={isPinned ? 'true' : 'false'}
    >
      <button
        type="button"
        data-testid="workspace-layout-preset-menu-trigger"
        aria-label={`${groupLabel}: ${activeLabel}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`${groupLabel} · ${activeLabel}`}
        onClick={onToggle}
        className={cn(
          'relative inline-flex h-7 min-h-[var(--control-h-sm)] items-center gap-1 rounded-md px-2 text-ui-xs font-medium transition-colors duration-fast motion-reduce:transition-none cursor-pointer select-none',
          open
            ? 'bg-card-selected text-fg-primary'
            : 'text-fg-muted hover:bg-menu-hover hover:text-fg-primary',
        )}
      >
        {renderPresetIcon(activeMeta?.iconName ?? 'LayoutDashboard')}
        <ChevronDown className="size-3 shrink-0 opacity-75" aria-hidden="true" />
        {isPinned ? (
          <span className="absolute right-1 top-1 size-1.5 rounded-full bg-accent" aria-hidden="true" />
        ) : null}
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label={groupLabel}
          data-testid="workspace-layout-preset-menu"
          className="app-no-drag absolute right-0 top-full z-40 mt-1 rounded-xl border border-border-default bg-popover p-1.5 shadow-lg"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

export function WorkspaceLayoutPresetBar({
  activePreset,
  onSelectPreset,
  workspacePath = null,
  workspaceName,
  pinned,
  onTogglePin,
  showPinIndicator,
  showWorkspaceName = false,
  autoPersist = false,
  enableKeyboardShortcuts = false,
  showShortcuts = true,
  shortcutStyle = 'alt',
  compact = false,
  variant = 'bar',
  size = 'sm',
  locale,
  isMac,
  storage,
  className,
  testId = 'workspace-layout-preset-bar',
}: WorkspaceLayoutPresetBarProps): React.JSX.Element {
  const texts = useMemo(() => getWorkspaceLayoutPresetTexts(locale), [locale]);
  const resolvedIsMac = useMemo(
    () => (typeof isMac === 'boolean' ? isMac : detectIsMacPlatform()),
    [isMac],
  );
  const resolvedWorkspaceName = useMemo(
    () => (workspaceName?.trim() ? workspaceName.trim() : workspaceDisplayNameOf(workspacePath)),
    [workspaceName, workspacePath],
  );
  const normalizedWorkspacePath = useMemo(() => {
    if (typeof workspacePath !== 'string' || !workspacePath.trim()) return null;
    return normalizeWorkspaceLayoutKey(workspacePath);
  }, [workspacePath]);

  const [persistedPreset, setPersistedPreset] = useState<WorkspaceLayoutPresetId | null>(() =>
    loadWorkspaceLayoutPreset(workspacePath, storage),
  );

  useEffect(() => {
    setPersistedPreset(loadWorkspaceLayoutPreset(workspacePath, storage));
  }, [workspacePath, storage]);

  const radioRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = useCallback((): void => setMenuOpen(false), []);

  const handleSelect = useCallback(
    (presetId: WorkspaceLayoutPresetId): void => {
      const snapshot = buildWorkspaceLayoutSnapshot(presetId);
      if (autoPersist) {
        if (saveWorkspaceLayoutPreset(workspacePath, presetId, storage)) {
          setPersistedPreset(presetId);
        }
      }
      onSelectPreset(presetId, snapshot);
      if (variant === 'menu') setMenuOpen(false);
    },
    [autoPersist, onSelectPreset, storage, variant, workspacePath],
  );

  useWorkspaceLayoutPresetShortcuts({
    enabled: enableKeyboardShortcuts,
    onSelect: (presetId) => handleSelect(presetId),
  });

  const handleRadioKeyDown = useCallback(
    (index: number, event: React.KeyboardEvent<HTMLButtonElement>): void => {
      const nextIndex = computeRadioFocusIndex(index, event.key, WORKSPACE_LAYOUT_PRESETS.length);
      if (nextIndex === null) return;
      event.preventDefault();
      const targetPreset = WORKSPACE_LAYOUT_PRESETS[nextIndex];
      if (!targetPreset) return;
      radioRefs.current[nextIndex]?.focus();
      handleSelect(targetPreset.id);
    },
    [handleSelect],
  );

  const shouldRenderPin = showPinIndicator ?? Boolean(normalizedWorkspacePath || onTogglePin);
  const isPinned = typeof pinned === 'boolean'
    ? pinned
    : Boolean(activePreset && persistedPreset === activePreset);
  const pinnedPresetId: WorkspaceLayoutPresetId | null = typeof pinned === 'boolean'
    ? (pinned ? activePreset : null)
    : persistedPreset;

  const handlePinClick = useCallback((): void => {
    const targetPreset = activePreset ?? DEFAULT_WORKSPACE_LAYOUT_PRESET;
    const nextPinned = !isPinned;
    if (autoPersist || !onTogglePin) {
      if (nextPinned) {
        if (saveWorkspaceLayoutPreset(workspacePath, targetPreset, storage)) {
          setPersistedPreset(targetPreset);
        }
      } else if (clearWorkspaceLayoutPreset(workspacePath, storage)) {
        setPersistedPreset(null);
      }
    }
    onTogglePin?.(targetPreset, nextPinned, normalizedWorkspacePath);
  }, [activePreset, autoPersist, isPinned, normalizedWorkspacePath, onTogglePin, storage, workspacePath]);

  const activeIndex = activePreset
    ? WORKSPACE_LAYOUT_PRESETS.findIndex((item) => item.id === activePreset)
    : -1;
  const focusableIndex = activeIndex >= 0 ? activeIndex : 0;

  const pinTooltip = isPinned
    ? texts.unpinFromWorkspace(resolvedWorkspaceName)
    : texts.pinToWorkspace(resolvedWorkspaceName);
  const effectiveCompact = variant === 'menu' ? false : compact;

  const barNode = (
    <div
      className={cn(
        'acf-layout-preset-bar',
        size === 'md' && 'is-md',
        effectiveCompact && 'is-compact',
        variant === 'bar' && className,
      )}
      data-testid={variant === 'bar' ? testId : `${testId}-inner`}
      data-active-preset={activePreset ?? 'custom'}
      data-workspace-pinned={isPinned ? 'true' : 'false'}
    >
      <div
        className="acf-layout-preset-group"
        role="radiogroup"
        aria-label={texts.groupLabel}
      >
        {WORKSPACE_LAYOUT_PRESETS.map((preset, index) => {
          const copy = texts.presets[preset.id];
          const isActive = activePreset === preset.id;
          const isPresetPinned = Boolean(shouldRenderPin && pinnedPresetId === preset.id);
          const shortcutHint = formatPresetShortcutHint(
            preset.shortcutIndex,
            resolvedIsMac,
            shortcutStyle,
          );
          const ariaShortcut = formatPresetAriaKeyShortcut(
            preset.shortcutIndex,
            shortcutStyle,
          );
          const tooltipText = texts.formatPresetTooltip(
            copy.label,
            copy.description,
            shortcutHint,
            isPresetPinned,
          );
          const ariaLabel = texts.formatPresetAriaLabel(copy.label, shortcutHint);
          const visibleLabel = size === 'md' ? copy.label : copy.shortLabel;

          return (
            <button
              key={preset.id}
              ref={(node) => {
                radioRefs.current[index] = node;
              }}
              type="button"
              role="radio"
              aria-checked={isActive}
              aria-label={ariaLabel}
              aria-keyshortcuts={ariaShortcut}
              tabIndex={index === focusableIndex ? 0 : -1}
              title={tooltipText}
              data-testid={`workspace-layout-preset-${preset.id}`}
              data-preset-id={preset.id}
              data-active={isActive ? 'true' : 'false'}
              data-workspace-pinned={isPresetPinned ? 'true' : 'false'}
              className="acf-layout-preset-pill"
              onClick={() => handleSelect(preset.id)}
              onKeyDown={(event) => handleRadioKeyDown(index, event)}
            >
              {renderPresetIcon(preset.iconName)}
              {!effectiveCompact ? (
                <span className="acf-layout-preset-label">{visibleLabel}</span>
              ) : null}
              {isPresetPinned ? (
                <span
                  className="acf-layout-preset-pin-dot"
                  data-testid={`workspace-layout-preset-pin-dot-${preset.id}`}
                  aria-hidden="true"
                />
              ) : null}
              {showShortcuts && !effectiveCompact ? (
                <kbd
                  className="acf-layout-preset-kbd"
                  data-testid={`workspace-layout-shortcut-${preset.shortcutIndex}`}
                  aria-hidden="true"
                >
                  {shortcutHint}
                </kbd>
              ) : null}
            </button>
          );
        })}
      </div>

      {shouldRenderPin ? (
        <>
          <span className="acf-layout-preset-divider" aria-hidden="true" />
          <button
            type="button"
            className="acf-layout-preset-pin-btn"
            data-testid="workspace-layout-pin-btn"
            data-pinned={isPinned ? 'true' : 'false'}
            aria-pressed={isPinned}
            aria-label={pinTooltip}
            title={pinTooltip}
            onClick={handlePinClick}
          >
            {isPinned ? (
              <PinOff className="acf-layout-preset-pin-icon" aria-hidden="true" />
            ) : (
              <Pin className="acf-layout-preset-pin-icon" aria-hidden="true" />
            )}
            {showWorkspaceName && resolvedWorkspaceName ? (
              <span className="acf-layout-preset-ws-name">{resolvedWorkspaceName}</span>
            ) : null}
          </button>
        </>
      ) : null}
    </div>
  );

  if (variant === 'menu') {
    return (
      <WorkspaceLayoutPresetMenuWrapper
        activePreset={activePreset}
        isPinned={isPinned}
        groupLabel={texts.groupLabel}
        activeLabel={activePreset ? texts.presets[activePreset].shortLabel : texts.groupLabel}
        testId={testId}
        className={className}
        open={menuOpen}
        onToggle={() => setMenuOpen((prev) => !prev)}
        onClose={closeMenu}
      >
        {barNode}
      </WorkspaceLayoutPresetMenuWrapper>
    );
  }

  return barNode;
}

export default WorkspaceLayoutPresetBar;
