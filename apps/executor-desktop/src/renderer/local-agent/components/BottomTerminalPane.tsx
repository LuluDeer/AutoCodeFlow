/**
 * 独立圆角底部终端面板（BottomTerminalPane）：
 * - 独立浮岛外观（rounded-xl + border-border-subtle + bg-panel），由父级驱动高度与拖拽。
 * - 支持「运行日志」（Electron 主进程日志流）与「会话命令」（当前会话工具/校验输出）双模式切换。
 * - 无 Electron 日志桥时优雅回退到会话命令输出或预览提示，支持自动滚底与清空。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ChevronDown, ChevronUp, ChevronsDownUp, ChevronsUpDown, Search, Terminal, Trash2, X } from 'lucide-react';
import { Badge, Button, IconButton, Input, cn } from '../../ui';
import type { LocalStep } from '../types';
import {
  findTerminalMatches,
  foldTerminalOutput,
  nextTerminalMatch,
  prevTerminalMatch,
  shouldAutoScroll,
  TERMINAL_AUTO_SCROLL_THRESHOLD,
  type TerminalFoldRow,
} from '../terminal-search';
import { terminalSearchT } from '../terminal-search-texts';

export type BottomTerminalMode = 'logs' | 'commands';

export interface BottomTerminalPaneProps {
  open: boolean;
  height: number;
  onClose: () => void;
  sessionSteps?: readonly LocalStep[];
  panelId?: string;
}

interface RawLogObject {
  line?: string;
  message?: string;
  level?: string;
  timestamp?: string;
}

type RawLogEntry = string | RawLogObject;

interface TerminalLogBridge {
  onLog?: (cb: (entry: RawLogEntry) => void) => (() => void) | void;
  onLogLine?: (cb: (line: string) => void) => (() => void) | void;
  getRecentLogs?: () => Promise<readonly RawLogEntry[] | { lines?: readonly RawLogEntry[] } | null | undefined>;
  getTodayLogs?: () => Promise<{ lines?: readonly string[]; date?: string } | null | undefined>;
}

interface TerminalLine {
  id: string;
  text: string;
  tone: 'default' | 'command' | 'warn' | 'error' | 'muted';
  seq?: number;
}

const MAX_RUNTIME_LINES = 800;

function readTerminalLogBridge(): TerminalLogBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { electronAPI?: TerminalLogBridge }).electronAPI;
  if (!api || typeof api !== 'object') return null;
  if (
    typeof api.onLog === 'function'
    || typeof api.onLogLine === 'function'
    || typeof api.getRecentLogs === 'function'
    || typeof api.getTodayLogs === 'function'
  ) {
    return api;
  }
  return null;
}

function formatRawLogEntry(entry: RawLogEntry): string {
  if (typeof entry === 'string') return entry;
  if (typeof entry.line === 'string' && entry.line.trim() !== '') return entry.line;
  const parts: string[] = [];
  if (entry.timestamp) parts.push(`[${entry.timestamp}]`);
  if (entry.level) parts.push(`[${entry.level.toUpperCase()}]`);
  if (entry.message) parts.push(entry.message);
  return parts.join(' ').trim();
}

function classifyLineTone(text: string): TerminalLine['tone'] {
  if (/^\s*\$ /.test(text)) return 'command';
  if (/\b(error|err|failed|exception|fatal)\b|失败|异常/i.test(text)) return 'error';
  if (/\b(warn|warning)\b|警告/i.test(text)) return 'warn';
  return 'default';
}

function shortTime(timestamp?: string): string {
  if (!timestamp) return '';
  const match = timestamp.match(/T(\d{2}:\d{2}:\d{2})/);
  if (match) return match[1];
  return timestamp.length > 19 ? timestamp.slice(11, 19) : timestamp;
}

function extractCommandLines(steps: readonly LocalStep[] | undefined): TerminalLine[] {
  if (!steps || steps.length === 0) return [];
  const lines: TerminalLine[] = [];

  for (const step of steps) {
    const isCommandStep = Boolean(
      step.toolPart
      || step.toolName
      || step.kind === 'tool'
      || step.kind === 'verify'
      || step.kind === 'trial',
    );
    if (!isCommandStep) continue;

    const toolLabel = step.toolPart?.tool || step.toolName || step.kind;
    const statusTag = step.toolPart?.status ? ` [${step.toolPart.status}]` : '';
    const timeTag = shortTime(step.timestamp);
    const prefix = timeTag ? `${timeTag} ` : '';
    const headerCmd = step.toolPart?.input?.trim() || step.summary.trim();

    lines.push({
      id: `step-${step.seq}-head`,
      text: `${prefix}$ ${toolLabel}${statusTag}${headerCmd ? ` — ${headerCmd}` : ''}`,
      tone: step.toolPart?.status === 'error' ? 'error' : 'command',
      seq: step.seq,
    });

    const bodyText = step.toolPart?.output ?? step.detail ?? '';
    if (bodyText.trim()) {
      const bodyLines = bodyText.split(/\r?\n/);
      for (let i = 0; i < bodyLines.length; i += 1) {
        const raw = bodyLines[i];
        lines.push({
          id: `step-${step.seq}-out-${i}`,
          text: `  ${raw}`,
          tone: step.toolPart?.status === 'error' ? 'error' : classifyLineTone(raw),
          seq: step.seq,
        });
      }
    }
  }

  return lines;
}

function lineToneClass(tone: TerminalLine['tone']): string {
  switch (tone) {
    case 'command':
      return 'text-sky-300';
    case 'error':
      return 'text-rose-400';
    case 'warn':
      return 'text-amber-300';
    case 'muted':
      return 'text-[var(--log-fg)]/60';
    default:
      return 'text-[var(--log-fg)]';
  }
}

interface TerminalOutputViewProps {
  rows: readonly TerminalFoldRow<TerminalLine>[];
  emptyMessage: string;
  matchIndices: ReadonlySet<number>;
  currentMatchLine: number;
  registerMatchNode: (lineIndex: number, node: HTMLDivElement | null) => void;
  onExpandFold: () => void;
}

function TerminalOutputView({
  rows,
  emptyMessage,
  matchIndices,
  currentMatchLine,
  registerMatchNode,
  onExpandFold,
}: TerminalOutputViewProps): React.JSX.Element {
  if (rows.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-[var(--log-fg)]/55">
        {emptyMessage}
      </div>
    );
  }
  return (
    <div className="space-y-0.5 whitespace-pre-wrap break-words">
      {rows.map((row) => {
        if (row.kind === 'group') {
          return (
            <Button
              key={row.group.id}
              type="button"
              variant="ghost"
              size="xs"
              data-testid="wb-terminal-fold-group"
              data-fold-count={row.group.count}
              onClick={onExpandFold}
              className="w-full justify-start border border-dashed border-border-default text-fg-muted"
            >
              <ChevronsUpDown className="size-3" aria-hidden="true" />
              {terminalSearchT('terminalSearch.folded', row.group.count)}
            </Button>
          );
        }
        const isMatch = matchIndices.has(row.lineIndex);
        const isCurrentMatch = isMatch && row.lineIndex === currentMatchLine;
        return (
          <div
            key={row.line.id}
            ref={isMatch ? (node) => registerMatchNode(row.lineIndex, node) : undefined}
            data-testid={isMatch ? 'wb-terminal-match' : undefined}
            data-current={isCurrentMatch ? 'true' : undefined}
            aria-current={isCurrentMatch ? 'true' : undefined}
            className={cn(
              'select-text rounded-sm',
              lineToneClass(row.line.tone),
              isMatch && 'bg-warning-soft/45',
              isCurrentMatch && 'bg-warning-soft/80 ring-1 ring-warning',
            )}
          >
            {row.line.text}
          </div>
        );
      })}
    </div>
  );
}

interface TerminalPaneHeaderProps {
  mode: BottomTerminalMode;
  displayedCount: number;
  searchOpen: boolean;
  foldCollapsed: boolean;
  canFold: boolean;
  searchTriggerRef: React.RefObject<HTMLButtonElement | null>;
  onSelectMode: (next: BottomTerminalMode) => void;
  onToggleSearch: () => void;
  onToggleFold: () => void;
  onClear: () => void;
  onClose: () => void;
}

function TerminalPaneHeader({
  mode,
  displayedCount,
  searchOpen,
  foldCollapsed,
  canFold,
  searchTriggerRef,
  onSelectMode,
  onToggleSearch,
  onToggleFold,
  onClear,
  onClose,
}: TerminalPaneHeaderProps): React.JSX.Element {
  return (
    <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border-subtle/80 bg-panel px-3 select-none">
      <div className="flex min-w-0 items-center gap-2">
        <Terminal className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
        <span className="truncate text-ui-xs font-semibold text-fg-primary">终端 / 运行输出</span>
        <div role="tablist" aria-label="终端输出模式" className="ml-1 inline-flex items-center rounded-md bg-subtle/70 p-0.5">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'logs'}
            data-testid="wb-terminal-mode-logs"
            onClick={() => onSelectMode('logs')}
            className={cn(
              'rounded px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
              mode === 'logs' ? 'bg-panel text-fg-primary shadow-2xs' : 'text-fg-muted hover:text-fg-primary',
            )}
          >
            运行日志
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'commands'}
            data-testid="wb-terminal-mode-commands"
            onClick={() => onSelectMode('commands')}
            className={cn(
              'rounded px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
              mode === 'commands' ? 'bg-panel text-fg-primary shadow-2xs' : 'text-fg-muted hover:text-fg-primary',
            )}
          >
            会话命令
          </button>
        </div>
        <span
          data-testid="wb-terminal-line-count"
          className="inline-flex shrink-0 items-center rounded-full border border-border-subtle bg-subtle/60 px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-fg-muted tabular-nums"
        >
          {displayedCount} 行
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <IconButton
          ref={searchTriggerRef}
          type="button"
          variant="ghost"
          size="sm"
          className="size-6 text-fg-muted hover:text-fg-primary"
          label={terminalSearchT(searchOpen ? 'terminalSearch.close' : 'terminalSearch.open')}
          title={terminalSearchT(searchOpen ? 'terminalSearch.close' : 'terminalSearch.open')}
          aria-expanded={searchOpen}
          data-testid="wb-terminal-search"
          onClick={onToggleSearch}
        >
          <Search className="size-3.5" />
        </IconButton>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="h-6 gap-1 px-1.5 text-fg-muted hover:text-fg-primary"
          disabled={!canFold}
          aria-pressed={foldCollapsed}
          title={terminalSearchT(foldCollapsed ? 'terminalSearch.unfold' : 'terminalSearch.fold')}
          data-testid="wb-terminal-fold-toggle"
          onClick={onToggleFold}
        >
          {foldCollapsed
            ? <ChevronsUpDown className="size-3" aria-hidden="true" />
            : <ChevronsDownUp className="size-3" aria-hidden="true" />}
          {terminalSearchT(foldCollapsed ? 'terminalSearch.unfold' : 'terminalSearch.fold')}
        </Button>
        <IconButton
          type="button"
          variant="ghost"
          size="sm"
          className="size-6 text-fg-muted hover:text-fg-primary"
          label="清空输出"
          title="清空输出"
          disabled={displayedCount === 0}
          data-testid="wb-terminal-clear"
          onClick={onClear}
        >
          <Trash2 className="size-3.5" />
        </IconButton>
        <IconButton
          type="button"
          variant="ghost"
          size="sm"
          className="size-6 text-fg-muted hover:text-fg-primary"
          label="关闭终端"
          title="关闭终端 (Ctrl+`)"
          data-testid="wb-terminal-close"
          onClick={onClose}
        >
          <X className="size-3.5" />
        </IconButton>
      </div>
    </header>
  );
}

interface TerminalSearchBarProps {
  value: string;
  result: ReturnType<typeof findTerminalMatches>;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onChange: (value: string) => void;
  onInputKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onStep: (direction: 1 | -1) => void;
  onClear: () => void;
}

function TerminalSearchBar({
  value,
  result,
  inputRef,
  onChange,
  onInputKeyDown,
  onStep,
  onClear,
}: TerminalSearchBarProps): React.JSX.Element {
  const matchNumber = result.count > 0 ? result.current + 1 : 0;
  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-border-subtle/80 bg-panel px-3 py-1">
      <Search className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
      <Input
        ref={inputRef}
        data-testid="wb-terminal-search-input"
        inputSize="sm"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onInputKeyDown}
        placeholder={terminalSearchT('terminalSearch.placeholder')}
        aria-label={terminalSearchT('terminalSearch.inputLabel')}
        autoComplete="off"
        spellCheck={false}
        className="min-w-0 flex-1 font-mono text-xs"
      />
      <Badge
        data-testid="wb-terminal-search-count"
        aria-live="polite"
        aria-label={terminalSearchT('terminalSearch.countAria', matchNumber, result.count)}
        tone={result.count > 0 ? 'info' : 'neutral'}
      >
        {terminalSearchT('terminalSearch.count', matchNumber, result.count)}
      </Badge>
      <IconButton
        type="button"
        variant="ghost"
        size="sm"
        className="size-6"
        label={terminalSearchT('terminalSearch.prev')}
        title={terminalSearchT('terminalSearch.prev')}
        disabled={result.count === 0}
        data-testid="wb-terminal-search-prev"
        onClick={() => onStep(-1)}
      >
        <ChevronUp className="size-3.5" />
      </IconButton>
      <IconButton
        type="button"
        variant="ghost"
        size="sm"
        className="size-6"
        label={terminalSearchT('terminalSearch.next')}
        title={terminalSearchT('terminalSearch.next')}
        disabled={result.count === 0}
        data-testid="wb-terminal-search-next"
        onClick={() => onStep(1)}
      >
        <ChevronDown className="size-3.5" />
      </IconButton>
      <IconButton
        type="button"
        variant="ghost"
        size="sm"
        className="size-6"
        label={terminalSearchT('terminalSearch.clear')}
        title={terminalSearchT('terminalSearch.clear')}
        data-testid="wb-terminal-search-clear"
        onClick={onClear}
      >
        <X className="size-3.5" />
      </IconButton>
    </div>
  );
}

function useTerminalViewTools(displayedLines: TerminalLine[], open: boolean, mode: BottomTerminalMode) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [matchCursor, setMatchCursor] = useState(0);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [foldCollapsed, setFoldCollapsed] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const autoScrollRef = useRef(true);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const searchReturnFocusRef = useRef<HTMLElement | null>(null);
  const matchNodeRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const searchResult = useMemo(
    () => findTerminalMatches(displayedLines, searchQuery, matchCursor),
    [displayedLines, searchQuery, matchCursor],
  );
  const currentMatchLine = searchResult.currentIndex;
  const matchIndices = useMemo(() => new Set(searchResult.indices), [searchResult.indices]);
  const foldView = useMemo(
    () => foldTerminalOutput(displayedLines, { collapsed: foldCollapsed && !searchOpen }),
    [displayedLines, foldCollapsed, searchOpen],
  );
  const canFold = foldView.groups.length > 0;

  const handleScroll = useCallback((): void => {
    const node = scrollRef.current;
    if (!node) return;
    const atBottomNow = shouldAutoScroll(
      node.scrollTop,
      node.scrollHeight,
      node.clientHeight,
      TERMINAL_AUTO_SCROLL_THRESHOLD,
    );
    autoScrollRef.current = atBottomNow;
    setIsAtBottom(atBottomNow);
  }, []);

  useEffect(() => {
    if (!open || !autoScrollRef.current) return;
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [open, mode, displayedLines.length, foldCollapsed, searchOpen]);

  useEffect(() => {
    if (!searchOpen) return;
    const input = searchInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [searchOpen]);

  useEffect(() => {
    if (!searchOpen || currentMatchLine < 0) return;
    const node = matchNodeRefs.current.get(currentMatchLine);
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'center' });
    }
  }, [searchOpen, currentMatchLine, searchResult.count]);

  const followBottom = useCallback((): void => {
    autoScrollRef.current = true;
    setIsAtBottom(true);
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, []);

  const handleToggleFold = useCallback((): void => {
    setFoldCollapsed((value) => !value);
  }, []);

  const registerMatchNode = useCallback((lineIndex: number, node: HTMLDivElement | null): void => {
    if (node) matchNodeRefs.current.set(lineIndex, node);
    else matchNodeRefs.current.delete(lineIndex);
  }, []);

  const openSearch = useCallback((): void => {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      searchReturnFocusRef.current = document.activeElement;
    }
    setSearchOpen(true);
  }, []);

  const closeSearch = useCallback((): void => {
    setSearchOpen(false);
    setSearchQuery('');
    setMatchCursor(0);
    const target = searchReturnFocusRef.current ?? searchTriggerRef.current;
    if (target) target.focus();
  }, []);

  const handlePaneKeyDown = useCallback((event: React.KeyboardEvent<HTMLElement>): void => {
    if (
      (event.ctrlKey || event.metaKey)
      && !event.altKey
      && !event.shiftKey
      && event.key.toLowerCase() === 'f'
    ) {
      event.preventDefault();
      openSearch();
      return;
    }
    if (searchOpen && event.key === 'Escape') {
      event.preventDefault();
      closeSearch();
    }
  }, [searchOpen, openSearch, closeSearch]);

  const handleSearchStep = useCallback((direction: 1 | -1): void => {
    setMatchCursor((cursor) => {
      if (searchResult.count === 0) return 0;
      return direction > 0
        ? nextTerminalMatch(cursor, searchResult.count)
        : prevTerminalMatch(cursor, searchResult.count);
    });
  }, [searchResult.count]);

  const handleSearchInputKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing || event.key !== 'Enter') return;
    event.preventDefault();
    handleSearchStep(event.shiftKey ? -1 : 1);
  }, [handleSearchStep]);

  const handleSearchInputChange = useCallback((value: string): void => {
    setSearchQuery(value);
    setMatchCursor(0);
  }, []);

  const handleClearSearch = useCallback((): void => {
    setSearchQuery('');
    setMatchCursor(0);
    searchInputRef.current?.focus();
  }, []);

  return {
    searchOpen,
    searchQuery,
    searchResult,
    currentMatchLine,
    matchIndices,
    foldView,
    canFold,
    foldCollapsed,
    isAtBottom,
    scrollRef,
    searchInputRef,
    searchTriggerRef,
    handleScroll,
    followBottom,
    handleToggleFold,
    registerMatchNode,
    openSearch,
    closeSearch,
    handlePaneKeyDown,
    handleSearchStep,
    handleSearchInputKeyDown,
    handleSearchInputChange,
    handleClearSearch,
  };
}

export function BottomTerminalPane({
  open,
  height,
  onClose,
  sessionSteps,
  panelId = 'localwb-bottom-terminal',
}: BottomTerminalPaneProps): React.JSX.Element | null {
  const [mode, setMode] = useState<BottomTerminalMode>('logs');
  const [runtimeLines, setRuntimeLines] = useState<TerminalLine[]>([]);
  const [hasBridge, setHasBridge] = useState<boolean>(() => readTerminalLogBridge() !== null);
  const [clearedCommandSeq, setClearedCommandSeq] = useState<number>(-1);

  const lineCounterRef = useRef(0);

  const appendRuntimeLine = useCallback((entry: RawLogEntry): void => {
    const formatted = formatRawLogEntry(entry);
    if (!formatted) return;
    const id = `rt-${++lineCounterRef.current}`;
    const item: TerminalLine = {
      id,
      text: formatted,
      tone: classifyLineTone(formatted),
    };
    setRuntimeLines((prev) => {
      const next = [...prev, item];
      return next.length > MAX_RUNTIME_LINES ? next.slice(next.length - MAX_RUNTIME_LINES) : next;
    });
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const bridge = readTerminalLogBridge();
    setHasBridge(bridge !== null);
    if (!bridge) return undefined;

    let cancelled = false;

    const loadInitial = async (): Promise<void> => {
      try {
        let initialRaw: readonly RawLogEntry[] = [];
        if (typeof bridge.getRecentLogs === 'function') {
          const res = await bridge.getRecentLogs();
          if (Array.isArray(res)) {
            initialRaw = res;
          } else if (res && typeof res === 'object' && 'lines' in res && Array.isArray(res.lines)) {
            initialRaw = res.lines;
          }
        } else if (typeof bridge.getTodayLogs === 'function') {
          const res = await bridge.getTodayLogs();
          if (res && Array.isArray(res.lines)) {
            initialRaw = res.lines;
          }
        }
        if (cancelled || initialRaw.length === 0) return;
        const sliced = initialRaw.slice(-MAX_RUNTIME_LINES);
        const mapped: TerminalLine[] = [];
        for (const entry of sliced) {
          const formatted = formatRawLogEntry(entry);
          if (!formatted) continue;
          mapped.push({
            id: `init-${++lineCounterRef.current}`,
            text: formatted,
            tone: classifyLineTone(formatted),
          });
        }
        if (mapped.length > 0) {
          setRuntimeLines((prev) => (prev.length > 0 ? prev : mapped));
        }
      } catch {
        // 忽略日志初始化异常，保持终端面板可用
      }
    };

    void loadInitial();

    let unsub: (() => void) | void;
    if (typeof bridge.onLog === 'function') {
      unsub = bridge.onLog((entry) => appendRuntimeLine(entry));
    } else if (typeof bridge.onLogLine === 'function') {
      unsub = bridge.onLogLine((line) => appendRuntimeLine(line));
    }

    return () => {
      cancelled = true;
      if (typeof unsub === 'function') unsub();
    };
  }, [open, appendRuntimeLine]);

  const allCommandLines = useMemo(() => extractCommandLines(sessionSteps), [sessionSteps]);

  const visibleCommandLines = useMemo(
    () => allCommandLines.filter((line) => (line.seq ?? 0) > clearedCommandSeq),
    [allCommandLines, clearedCommandSeq],
  );

  // 会话切换或步骤清空时重置命令清空水位
  useEffect(() => {
    const maxSeq = sessionSteps && sessionSteps.length > 0
      ? sessionSteps[sessionSteps.length - 1].seq
      : -1;
    if (maxSeq < clearedCommandSeq) {
      setClearedCommandSeq(-1);
    }
  }, [sessionSteps, clearedCommandSeq]);

  const displayedLines = useMemo<TerminalLine[]>(() => {
    if (mode === 'commands') return visibleCommandLines;
    if (runtimeLines.length > 0) return runtimeLines;
    if (!hasBridge && visibleCommandLines.length > 0) return visibleCommandLines;
    return [];
  }, [mode, runtimeLines, hasBridge, visibleCommandLines]);

  const {
    searchOpen, searchQuery, searchResult, currentMatchLine, matchIndices,
    foldView, canFold, foldCollapsed, isAtBottom, scrollRef, searchInputRef,
    searchTriggerRef, handleScroll, followBottom, handleToggleFold, registerMatchNode,
    openSearch, closeSearch, handlePaneKeyDown, handleSearchStep,
    handleSearchInputKeyDown, handleSearchInputChange, handleClearSearch,
  } = useTerminalViewTools(displayedLines, open, mode);

  const handleClear = useCallback((): void => {
    if (mode === 'logs' && (hasBridge || runtimeLines.length > 0)) {
      setRuntimeLines([]);
      return;
    }
    const maxSeq = allCommandLines.reduce((acc, item) => Math.max(acc, item.seq ?? 0), clearedCommandSeq);
    setClearedCommandSeq(maxSeq);
  }, [mode, hasBridge, runtimeLines.length, allCommandLines, clearedCommandSeq]);

  const handleSelectMode = useCallback((next: BottomTerminalMode): void => {
    followBottom();
    setMode(next);
  }, [followBottom]);

  if (!open) return null;

  const emptyMessage = mode === 'commands'
    ? '当前会话暂无命令或工具执行输出。执行任务或工具调用后会在此实时展示。'
    : hasBridge
      ? '暂无运行输出，等待执行器日志流…'
      : '未检测到 Electron 日志桥接（预览环境），暂无运行日志。可切换「会话命令」查看本会话工具输出。';

  return (
    <section
      id={panelId}
      data-testid="wb-bottom-terminal"
      aria-label="终端 / 运行输出"
      tabIndex={-1}
      onKeyDown={handlePaneKeyDown}
      className="relative rounded-xl border border-border-subtle bg-panel flex flex-col overflow-hidden shrink-0 shadow-2xs"
      style={{ height }}
    >
      <TerminalPaneHeader
        mode={mode}
        displayedCount={displayedLines.length}
        searchOpen={searchOpen}
        foldCollapsed={foldCollapsed}
        canFold={canFold}
        searchTriggerRef={searchTriggerRef}
        onSelectMode={handleSelectMode}
        onToggleSearch={() => (searchOpen ? closeSearch() : openSearch())}
        onToggleFold={handleToggleFold}
        onClear={handleClear}
        onClose={onClose}
      />

      {searchOpen ? (
        <TerminalSearchBar
          value={searchQuery}
          result={searchResult}
          inputRef={searchInputRef}
          onChange={handleSearchInputChange}
          onInputKeyDown={handleSearchInputKeyDown}
          onStep={handleSearchStep}
          onClear={handleClearSearch}
        />
      ) : null}

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        data-testid="wb-terminal-output"
        className="flex-1 min-h-0 overflow-y-auto bg-[var(--log-bg)] px-3 py-2 font-mono text-[11.5px] leading-[1.55] text-[var(--log-fg)]"
      >
        <TerminalOutputView
          rows={foldView.rows}
          emptyMessage={emptyMessage}
          matchIndices={matchIndices}
          currentMatchLine={currentMatchLine}
          registerMatchNode={registerMatchNode}
          onExpandFold={handleToggleFold}
        />
      </div>
      {displayedLines.length > 0 && !isAtBottom ? (
        <Button
          type="button"
          variant="secondary"
          size="xs"
          className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 gap-1 shadow-sm"
          data-testid="wb-terminal-scroll-bottom"
          onClick={followBottom}
        >
          <ArrowDown className="size-3" aria-hidden="true" />
          {terminalSearchT('terminalSearch.scrollBottom')}
        </Button>
      ) : null}
    </section>
  );
}

export default BottomTerminalPane;
