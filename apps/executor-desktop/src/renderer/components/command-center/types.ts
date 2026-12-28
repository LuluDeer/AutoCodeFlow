import type * as React from 'react';
import type { ThemeMode } from '../../theme/theme-mode';

export type PaletteTab = 'workbench' | 'status' | 'logs' | 'history' | 'apps' | 'console' | 'config' | 'employee';
export type Scope = 'all' | 'actions' | 'tasks' | 'files';

export interface TranscriptLine {
  role?: string;
  content?: string;
  text?: string;
}

/** 会话投影：前四字段是必需契约，其余是可选增强，缺字段一律静默降级。 */
export interface CommandSession {
  id: string;
  title: string;
  workspaceRoot?: string;
  status?: string;
  updatedAt?: string | number;
  transcript?: string | readonly (string | TranscriptLine)[];
  messages?: readonly (string | TranscriptLine)[];
  goal?: string;
  summary?: string;
  lastMessage?: string;
  changedFiles?: readonly string[];
  files?: readonly string[];
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeTab: PaletteTab;
  themeMode: ThemeMode;
  onSelectTab: (tab: PaletteTab) => void;
  onNewWorkbenchSession: () => void;
  onCycleTheme: () => void;
  onToggleSidebar: () => void;
  sessions?: readonly CommandSession[];
  onOpenSession?: (sessionId: string) => void;
  onOpenFile?: (path: string) => void;
  /** Optional extra static actions injected by shell wrapper (e.g. Playbooks, Offline SOP). */
  extraActions?: readonly PaletteEntry[];
  /** Optional zero-token NL intent resolver injected by shell wrapper. */
  resolveIntentEntries?: (query: string) => readonly PaletteEntry[];
  /** Optional shortcut strip rendered directly below the palette search input. */
  renderBelowInput?: (ctx: { query: string; closePalette: () => void }) => React.ReactNode;
}

export type EntryGroup =
  | 'change'
  | 'suggested'
  | 'nav'
  | 'panels'
  | 'configure'
  | 'action'
  | 'task'
  | 'file'
  | 'execution'
  | 'transcript';

export interface PaletteEntry {
  id: string;
  group: EntryGroup;
  scope: Exclude<Scope, 'all'>;
  label: string;
  detail?: string;
  /** 仅 transcript 命中详情设置：按该字面词高亮 detail；其它组/历史项不设置。 */
  detailQuery?: string;
  keywords: string;
  shortcut?: string;
  active?: boolean;
  icon: React.ComponentType<{ className?: string }>;
  onSelect: () => void;
}

export interface FileEntry {
  path: string;
  label: string;
  root?: string;
}

export interface HistoryEntry {
  id: string;
  label: string;
  query: string;
  scope: Scope;
}

export interface TranscriptHit {
  sessionId: string;
  title: string;
  snippet: string;
}
