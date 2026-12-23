/**
 * R22：有会话终端（TerminalSessionPane）的本地输出搜索控制条 + 头部开关按钮。
 *
 * 搜索状态（query/current/open）按 tab 存于本模块的 hook；命中结果由当前 tab 的
 * lines 用 useMemo 派生（新输出到达计数随之更新）。高亮把一行切成普通 / 命中片段后
 * 用 React 文本节点渲染，不拼 innerHTML。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { Badge, IconButton, Input, cn } from '../../ui';
import {
  findTerminalMatches, nextTerminalMatch, prevTerminalMatch, type TerminalMatchResult,
} from '../terminal-search';
import { terminalSearchT } from '../terminal-search-texts';

/** R22：每个 tab 独立的搜索状态（query/current/open）；切 tab 不串。 */
export interface TerminalTabSearchState {
  open: boolean;
  query: string;
  cursor: number;
}

export const EMPTY_TERMINAL_TAB_SEARCH: TerminalTabSearchState = { open: false, query: '', cursor: 0 };

/** 当前命中滚到可视区；无 scrollIntoView 时退回 scrollTop（老 WebView / 测试替身）。 */
export function scrollTerminalSessionMatch(node: HTMLElement | null, container: HTMLElement | null): void {
  if (!node) return;
  if (typeof node.scrollIntoView === 'function') {
    node.scrollIntoView({ block: 'center' });
    return;
  }
  if (!container) return;
  const top = typeof node.offsetTop === 'number' ? node.offsetTop : 0;
  container.scrollTop = Math.max(0, top - Math.floor((container.clientHeight || 0) / 2));
}

export interface TerminalSearchSegment {
  text: string;
  match: boolean;
}

function escapeTerminalSearchWord(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 把一行按 query 切成「普通 / 命中」片段，供 React 文本节点安全渲染。
 * 口径与 terminal-search.ts 的 normalizeTerminalSearchText 一致：trim + 连续空白折叠 +
 * ASCII 大小写不敏感 + 字面子串（query 里的正则元字符没有特殊含义）。
 * 无 query / 无命中时返回单段原文，拼回去必须与原文逐字符相等。
 */
export function sliceTerminalSearchSegments(text: string, query: string): TerminalSearchSegment[] {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || text.length === 0) return [{ text, match: false }];
  const pattern = new RegExp(words.map(escapeTerminalSearchWord).join('\\s+'), 'gi');
  const segments: TerminalSearchSegment[] = [];
  let cursor = 0;
  let match = pattern.exec(text);
  while (match !== null) {
    if (match[0].length === 0) {
      pattern.lastIndex += 1;
      match = pattern.exec(text);
      continue;
    }
    if (match.index > cursor) segments.push({ text: text.slice(cursor, match.index), match: false });
    segments.push({ text: match[0], match: true });
    cursor = match.index + match[0].length;
    match = pattern.exec(text);
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), match: false });
  return segments.length > 0 ? segments : [{ text, match: false }];
}

export interface UseTerminalSessionSearchOptions {
  lines: readonly { text: string }[];
  tabId: string;
  tabIdRef: React.RefObject<string>;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  outputRef: React.RefObject<HTMLPreElement | null>;
}

/** 搜索状态、派生结果与全部交互回调；Pane 只保留接线，不承载搜索函数体。 */
export function useTerminalSessionSearch({
  lines, tabId, tabIdRef, textareaRef, outputRef,
}: UseTerminalSessionSearchOptions) {
  const [searchByTab, setSearchByTab] = useState<Record<string, TerminalTabSearchState>>({});
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const matchNodeRefs = useRef<Map<number, HTMLElement>>(new Map());
  const activeSearch = searchByTab[tabId] ?? EMPTY_TERMINAL_TAB_SEARCH;
  const result = useMemo(
    () => findTerminalMatches(lines, activeSearch.query, activeSearch.cursor),
    [lines, activeSearch.query, activeSearch.cursor],
  );
  const matchIndices = useMemo(() => new Set(result.indices), [result.indices]);

  const removeTabSearch = useCallback((id: string) => {
    setSearchByTab((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);
  const patchTabSearch = useCallback((id: string, update: Partial<TerminalTabSearchState>) => {
    setSearchByTab((prev) => ({ ...prev, [id]: { ...(prev[id] ?? EMPTY_TERMINAL_TAB_SEARCH), ...update } }));
  }, []);
  const openSearch = useCallback(() => {
    patchTabSearch(tabIdRef.current, { open: true });
    searchInputRef.current?.focus(); // 已打开时再按 Ctrl+F 直接回到输入框
  }, [patchTabSearch, tabIdRef]);
  const closeSearch = useCallback(() => {
    patchTabSearch(tabIdRef.current, { open: false });
    textareaRef.current?.focus();
  }, [patchTabSearch, tabIdRef, textareaRef]);
  const toggleSearch = useCallback(() => {
    if (activeSearch.open) closeSearch();
    else openSearch();
  }, [activeSearch.open, closeSearch, openSearch]);
  const handleSearchChange = useCallback((value: string) => {
    patchTabSearch(tabIdRef.current, { query: value, cursor: 0 });
  }, [patchTabSearch, tabIdRef]);
  const stepSearch = useCallback((direction: 1 | -1) => {
    if (result.count === 0) return;
    setSearchByTab((prev) => {
      const id = tabIdRef.current;
      const current = prev[id] ?? EMPTY_TERMINAL_TAB_SEARCH;
      const cursor = direction > 0
        ? nextTerminalMatch(result.current, result.count)
        : prevTerminalMatch(result.current, result.count);
      return { ...prev, [id]: { ...current, cursor } };
    });
  }, [result.count, result.current, tabIdRef]);
  const handleSearchInputKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent?.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      stepSearch(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSearch();
    }
  }, [closeSearch, stepSearch]);
  const registerMatchNode = useCallback((lineIndex: number, node: HTMLElement | null) => {
    if (node) matchNodeRefs.current.set(lineIndex, node);
    else matchNodeRefs.current.delete(lineIndex);
  }, []);
  const handlePaneKeyDown = useCallback((event: React.KeyboardEvent<HTMLElement>) => {
    event.stopPropagation();
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      openSearch();
      return;
    }
    if (activeSearch.open && event.key === 'Escape') {
      event.preventDefault();
      closeSearch();
    }
  }, [activeSearch.open, closeSearch, openSearch]);

  useEffect(() => {
    if (!activeSearch.open) return;
    searchInputRef.current?.focus();
    searchInputRef.current?.select?.();
  }, [activeSearch.open, tabId]);
  useEffect(() => {
    if (!activeSearch.open || result.currentIndex < 0) return;
    scrollTerminalSessionMatch(matchNodeRefs.current.get(result.currentIndex) ?? null, outputRef.current);
  }, [activeSearch.open, tabId, result.currentIndex, result.count, result.indices, outputRef]);

  return {
    activeSearch, result, matchIndices, searchInputRef, removeTabSearch, openSearch, closeSearch,
    toggleSearch, handleSearchChange, handleSearchInputKeyDown, stepSearch, registerMatchNode,
    handlePaneKeyDown,
  };
}

function terminalSessionLineText(line: { kind: string }): string | undefined {
  return line.kind === 'input' ? 'text-info' : line.kind === 'system' ? 'text-fg-muted' : undefined;
}

export interface TerminalSessionOutputLinesProps {
  lines: readonly { id: string; text: string; kind: string }[];
  lineNumbers: boolean;
  highlight: boolean;
  matchIndices: ReadonlySet<number>;
  currentIndex: number;
  query: string;
  registerMatchNode: (index: number, node: HTMLElement | null) => void;
}

/** 只对当前 tab 的 lines 做安全切片渲染；当前命中行带 data-current / aria-current。 */
export function TerminalSessionOutputLines({
  lines, lineNumbers, highlight, matchIndices, currentIndex, query, registerMatchNode,
}: TerminalSessionOutputLinesProps): React.JSX.Element[] {
  return lines.map((line, index) => {
    const isMatch = highlight && matchIndices.has(index);
    const isCurrent = isMatch && currentIndex === index;
    return (
      <span
        key={line.id}
        data-testid={isMatch ? 'wb-terminal-match' : undefined}
        data-current={isCurrent ? 'true' : undefined}
        aria-current={isCurrent ? 'true' : undefined}
        ref={isMatch ? (node) => registerMatchNode(index, node) : undefined}
        className={cn('block rounded-sm', isMatch && 'bg-warning-soft/45',
          isCurrent && 'bg-warning-soft/80 ring-1 ring-warning')}
      >
        {lineNumbers ? <span className="mr-2 text-fg-subtle tabular-nums">{String(index + 1).padStart(4, ' ')}</span> : null}
        <span className={terminalSessionLineText(line)}>
          {isMatch ? sliceTerminalSearchSegments(line.text, query).map((segment, segmentIndex) => (
            segment.match
              ? <mark key={segmentIndex} className="rounded-sm bg-warning-soft text-fg-primary">{segment.text}</mark>
              : segment.text
          )) : line.text}
        </span>
      </span>
    );
  });
}

export interface TerminalSessionSearchToggleProps {
  open: boolean;
  onToggle(): void;
}

/** 头部搜索开关：aria-label/title 随开关切换，供按钮打开搜索（也可再点关闭）。 */
export function TerminalSessionSearchToggle({
  open,
  onToggle,
}: TerminalSessionSearchToggleProps): React.JSX.Element {
  const label = terminalSearchT(open ? 'terminalSearch.close' : 'terminalSearch.open');
  return (
    <IconButton
      label={label}
      title={label}
      data-testid="wb-terminal-search-toggle"
      aria-pressed={open}
      size="sm"
      variant="ghost"
      onClick={onToggle}
    >
      <Search aria-hidden="true" />
    </IconButton>
  );
}

export interface TerminalSessionSearchBarProps {
  query: string;
  result: TerminalMatchResult;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onChange(value: string): void;
  onInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void;
  onStep(direction: 1 | -1): void;
  onClose(): void;
}

/** 当前 tab 的搜索条：输入框、current/total 计数、上一条/下一条、关闭。 */
export function TerminalSessionSearchBar({
  query,
  result,
  inputRef,
  onChange,
  onInputKeyDown,
  onStep,
  onClose,
}: TerminalSessionSearchBarProps): React.JSX.Element {
  const total = result.count;
  const current = total > 0 ? result.current + 1 : 0;
  const noMatches = query.trim().length > 0 && total === 0;
  return (
    <div
      data-testid="wb-terminal-search-bar"
      className="flex shrink-0 items-center gap-1 border-b border-border-subtle/80 bg-panel px-3 py-1"
    >
      <Search className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
      <Input
        ref={inputRef}
        data-testid="wb-terminal-search-input"
        inputSize="sm"
        value={query}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onInputKeyDown}
        placeholder={terminalSearchT('terminalSearch.placeholder')}
        aria-label={terminalSearchT('terminalSearch.inputLabel')}
        autoComplete="off"
        spellCheck={false}
        className="min-w-0 flex-1 font-mono text-xs"
      />
      {noMatches ? (
        <span data-testid="wb-terminal-search-empty" className="shrink-0 text-ui-xs text-fg-muted">
          {terminalSearchT('terminalSearch.noMatches')}
        </span>
      ) : null}
      <Badge
        data-testid="wb-terminal-search-count"
        aria-live="polite"
        aria-label={terminalSearchT('terminalSearch.countAria', current, total)}
        tone={total > 0 ? 'info' : 'neutral'}
      >
        {terminalSearchT('terminalSearch.count', current, total)}
      </Badge>
      <IconButton
        type="button"
        variant="ghost"
        size="sm"
        className="size-6"
        label={terminalSearchT('terminalSearch.prev')}
        title={terminalSearchT('terminalSearch.prev')}
        disabled={total === 0}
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
        disabled={total === 0}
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
        label={terminalSearchT('terminalSearch.close')}
        title={terminalSearchT('terminalSearch.close')}
        data-testid="wb-terminal-search-close"
        onClick={onClose}
      >
        <X className="size-3.5" />
      </IconButton>
    </div>
  );
}
