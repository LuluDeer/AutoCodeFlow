// ALLOW: Wave 44–58 功能与测试集中本文件（TerminalSessionPane@L567 函数体 376 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * S5 工作台可输入终端 UI 底座：textarea 输入 / pre 输出，不引 xterm 等新依赖。
 * bridge 经 typeof 守卫读取；缺桥只显示降级文案，不发 IPC、不崩。
 * R5：一个 pane 内维护最多 4 个 tab；每个 tab 有独立 id / registry state / PTY，
 * 卸载只 detach（registry 保活），关闭 tab 才 release，关闭最后一个 tab 才 onClose。
 * R28：tab 列表 + activeTabId 按 [sessionId, workspaceRoot] 存入内存 registry，
 * 收起 / 全屏 / 切会话卸载重开后恢复；关闭最后 tab 只清 tab 元数据，不碰其它 PTY。
 *
 * 接线契约（签名不得更改）：
 *   interface TerminalSessionPaneProps { sessionId; workspaceRoot; active; onClose; height? }
 *   export default function TerminalSessionPane(props): React.JSX.Element
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Layers, Plus, Square, Trash2, X } from 'lucide-react';
import { Button, IconButton, cn } from '../../ui';
import {
  appendTerminalHistory, appendTerminalLine, navigateTerminalHistory,
  terminalSessionKey, terminalSessionRegistry as defaultRegistry,
  type TerminalSessionRegistry, type TerminalScrollLine, type TerminalSessionState,
  type TerminalTabSnapshot,
} from '../terminalSessionRegistry';
import {
  makeTabTerminalSessionId, parseTabTerminalSessionId,
  TERMINAL_TAB_MAX_INDEX, TERMINAL_TAB_MIN_INDEX,
} from '../terminal-session-id';
import { terminalT, type TerminalTextKey } from '../terminal-texts';
import {
  loadTerminalFontSize, subscribeTerminalFontSize,
} from '../terminal-preferences';
import {
  buildTerminalCopyAllText, clipboardWriteSucceeded, outputSelectionText,
  selectionText, terminalCopyKeyAction, textareaSelectionText,
} from '../terminal-clipboard';
import {
  TerminalSessionOutputLines, TerminalSessionSearchBar, TerminalSessionSearchToggle,
  useTerminalSessionSearch,
} from './TerminalSessionSearchBar';
import {
  TerminalSendToAgentBar,
  type TerminalAgentPayload,
} from './TerminalSendToAgentBar';
import {
  TerminalBlockTimelineRail,
  type TerminalCommandBlockSnapshot,
} from './TerminalBlockTimelineRail';

interface TerminalDataPayload { sessionId: string; data: string }
interface TerminalBridge {
  createTerminalSession?: (input: { sessionId: string; workspaceRoot: string }) => Promise<{
    ok: boolean; sessionId?: string; error?: string;
  }>;
  writeTerminal?: (sessionId: string, data: string) => Promise<unknown>;
  resizeTerminal?: (sessionId: string, cols: number, rows: number) => Promise<unknown>;
  killTerminal?: (sessionId: string) => Promise<unknown>;
  onTerminalData?: (cb: (payload: TerminalDataPayload) => void) => (() => void) | void;
  writeClipboardText?: (text: string) => Promise<unknown>;
  terminalBlocks?: (sessionId: string) => Promise<{ ok?: boolean; data?: unknown }>;
  localAgent?: {
    terminalBlocks?: (sessionId: string) => Promise<{ ok?: boolean; data?: unknown }>;
  };
}

function readTerminalBlocksFn(
  bridge: TerminalBridge | null,
): ((sessionId: string) => Promise<{ ok?: boolean; data?: unknown }>) | null {
  if (typeof bridge?.localAgent?.terminalBlocks === 'function') {
    return bridge.localAgent.terminalBlocks;
  }
  if (typeof bridge?.terminalBlocks === 'function') {
    return bridge.terminalBlocks;
  }
  return null;
}

export interface TerminalSessionPaneProps {
  sessionId: string;
  workspaceRoot: string;
  active: boolean;
  onClose(): void;
  height?: number;
  onSendToAgent?: (payload: TerminalAgentPayload) => void;
}
interface PropsInternal extends TerminalSessionPaneProps {
  /** 仅 selftest 注入；生产走默认单例。 */
  registry?: TerminalSessionRegistry;
}

interface TerminalTab {
  id: string;
  index: number;
  label: string;
  draft: string;
  historyIndex: number | null;
  draftBeforeHistory: string;
}

function defaultTerminalTabs(
  sessionId: string,
  makeLabel: (index: number) => string,
): { tabs: TerminalTab[]; activeTabId: string } {
  return {
    tabs: [{
      id: sessionId,
      index: TERMINAL_TAB_MIN_INDEX,
      label: makeLabel(TERMINAL_TAB_MIN_INDEX),
      draft: '',
      historyIndex: null,
      draftBeforeHistory: '',
    }],
    activeTabId: sessionId,
  };
}

/**
 * R28：从 registry 快照恢复 tab 列表 + activeTabId。
 * 逐项校验属主（只接受当前 base session 的合法 id）、去重、上限 4；
 * 坏值/空列表回落「默认单 tab」，activeTabId 不在列表时回退首个。
 */
export function restoreTerminalTabs(
  snapshot: TerminalTabSnapshot | undefined,
  sessionId: string,
  makeLabel: (index: number) => string,
): { tabs: TerminalTab[]; activeTabId: string } {
  if (!snapshot || !Array.isArray(snapshot.tabs)) return defaultTerminalTabs(sessionId, makeLabel);
  const seen = new Set<string>();
  const tabs: TerminalTab[] = [];
  for (const record of snapshot.tabs) {
    if (tabs.length >= TERMINAL_TAB_MAX_INDEX) break;
    if (!record || typeof record.id !== 'string' || seen.has(record.id)) continue;
    const parsed = parseTabTerminalSessionId(record.id);
    if (!parsed || parsed.baseSessionId !== sessionId) continue;
    seen.add(record.id);
    tabs.push({
      id: record.id,
      index: parsed.index,
      label: makeLabel(parsed.index),
      draft: typeof record.draft === 'string' ? record.draft : '',
      historyIndex: typeof record.historyIndex === 'number' && Number.isInteger(record.historyIndex) && record.historyIndex >= 0
        ? record.historyIndex : null,
      draftBeforeHistory: typeof record.draftBeforeHistory === 'string' ? record.draftBeforeHistory : '',
    });
  }
  if (tabs.length === 0) return defaultTerminalTabs(sessionId, makeLabel);
  const activeTabId = tabs.some((tab) => tab.id === snapshot.activeTabId) ? snapshot.activeTabId : tabs[0].id;
  return { tabs, activeTabId };
}

function snapshotTerminalTabs(tabs: readonly TerminalTab[], activeTabId: string): TerminalTabSnapshot {
  return {
    activeTabId,
    tabs: tabs.map((tab) => ({
      id: tab.id,
      index: tab.index,
      draft: tab.draft,
      historyIndex: tab.historyIndex,
      draftBeforeHistory: tab.draftBeforeHistory,
    })),
  };
}

function nextTerminalTabIndex(tabs: readonly TerminalTab[]): number | undefined {
  const usedIndices = new Set<number>();
  for (const tab of tabs) {
    usedIndices.add(parseTabTerminalSessionId(tab.id)?.index ?? TERMINAL_TAB_MIN_INDEX);
  }
  return [2, 3, 4].find((index) => !usedIndices.has(index));
}

function updateTerminalTabDraft(tabs: readonly TerminalTab[], tabId: string, value: string): TerminalTab[] {
  return tabs.map((tab) => (
    tab.id === tabId
      ? { ...tab, draft: value, historyIndex: null, draftBeforeHistory: value }
      : tab
  ));
}

function updateTerminalTabHistory(
  tabs: readonly TerminalTab[],
  tabId: string,
  nextDraft: string,
  index: number | null,
  draftBeforeHistory: string,
): TerminalTab[] {
  return tabs.map((candidate) => (
    candidate.id === tabId
      ? { ...candidate, historyIndex: index, draft: nextDraft, draftBeforeHistory }
      : candidate
  ));
}

function readBridge(): TerminalBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { electronAPI?: TerminalBridge }).electronAPI;
  return api && typeof api === 'object' ? api : null;
}
const formatData = (data: unknown): string => (typeof data === 'string' ? data : data == null ? '' : String(data));
/** 按行切开数据事件：兼容 \r\n / \r，保留末尾无换行的末行。 */
const splitLines = (data: string): string[] => data.replace(/\r\n?/g, '\n').split('\n')
  .filter((line, i, all) => line !== '' || i < all.length - 1);

function useTerminalSessionRuntime({
  active,
  workspaceRoot,
  tabSignature,
  lines,
  tabsRef,
  activeTabIdRef,
  mountedRef,
  sessionsRef,
  pendingCreateRef,
  attachedRef,
  outputRef,
  stateFor,
  pushLineFor,
  t,
  setError,
  setBridgeMissing,
}: {
  active: boolean;
  workspaceRoot: string;
  tabSignature: string;
  lines: readonly TerminalScrollLine[];
  tabsRef: React.RefObject<TerminalTab[]>;
  activeTabIdRef: React.RefObject<string>;
  mountedRef: React.RefObject<boolean>;
  sessionsRef: React.RefObject<Map<string, TerminalSessionState>>;
  pendingCreateRef: React.RefObject<Set<string>>;
  attachedRef: React.RefObject<Set<string>>;
  outputRef: React.RefObject<HTMLPreElement | null>;
  stateFor: (id: string) => TerminalSessionState;
  pushLineFor: (tabId: string, text: string, kind: TerminalScrollLine['kind']) => void;
  t: (key: TerminalTextKey, ...args: (string | number | boolean)[]) => string;
  setError: React.Dispatch<React.SetStateAction<string | null>>;
  setBridgeMissing: React.Dispatch<React.SetStateAction<boolean>>;
}): void {
  // 挂载/会话切换：所有 tab 都 attach 保活；卸载只 detach，不丢 registry 数据。
  useEffect(() => {
    mountedRef.current = true;
    for (const tab of tabsRef.current) {
      if (attachedRef.current.has(tab.id)) continue;
      stateFor(tab.id).attached += 1;
      attachedRef.current.add(tab.id);
    }
    return () => {
      mountedRef.current = false;
      for (const id of attachedRef.current) {
        const state = sessionsRef.current.get(terminalSessionKey(id, workspaceRoot));
        if (state) state.attached = Math.max(0, state.attached - 1);
      }
      attachedRef.current.clear();
    };
  }, [mountedRef, sessionsRef, stateFor, tabSignature, tabsRef, workspaceRoot, attachedRef]);

  // 数据事件按 liveSessionId 路由到对应 tab；非活动 tab 只写 registry，不串台。
  useEffect(() => {
    if (!active) return undefined;
    const bridge = readBridge();
    if (typeof bridge?.onTerminalData !== 'function') return undefined;
    let disposed = false;
    const off = bridge.onTerminalData((payload) => {
      if (disposed || !payload) return;
      const liveId = typeof payload.sessionId === 'string' ? payload.sessionId : '';
      if (!liveId) return;
      const target = tabsRef.current.find((tab) => stateFor(tab.id).liveSessionId === liveId);
      if (!target) return;
      for (const line of splitLines(formatData(payload.data))) pushLineFor(target.id, line, 'output');
    });
    return () => { disposed = true; if (typeof off === 'function') off(); };
  }, [active, pushLineFor, stateFor, tabsRef]);

  // 创建：默认 tab 仍用原 sessionId；新 tab 用 fullId；已有 liveSessionId 不重复创建。
  useEffect(() => {
    const bridge = readBridge();
    const create = bridge?.createTerminalSession;
    setBridgeMissing(typeof create !== 'function');
    if (!active || !create) return undefined;
    let disposed = false;
    for (const tab of tabsRef.current) {
      const state = stateFor(tab.id);
      if (state.liveSessionId || pendingCreateRef.current.has(tab.id)) continue;
      pendingCreateRef.current.add(tab.id);
      void Promise.resolve(create({ sessionId: tab.id, workspaceRoot })).then((result) => {
        pendingCreateRef.current.delete(tab.id);
        if (disposed || !mountedRef.current) return;
        if (!result || !result.ok) {
          state.error = result?.error ?? t('terminal.bridge.failed');
          if (activeTabIdRef.current === tab.id) setError(state.error);
          return;
        }
        state.liveSessionId = result.sessionId ?? tab.id;
        state.error = null;
        if (activeTabIdRef.current === tab.id) setError(null);
        pushLineFor(tab.id, t('terminal.session.started', state.liveSessionId), 'system');
      }).catch((reason: unknown) => {
        pendingCreateRef.current.delete(tab.id);
        if (disposed || !mountedRef.current) return;
        state.error = formatData(reason) || t('terminal.bridge.failed');
        if (activeTabIdRef.current === tab.id) setError(state.error);
      });
    }
    return () => { disposed = true; };
  }, [active, mountedRef, pendingCreateRef, pushLineFor, stateFor, tabSignature, t, workspaceRoot, activeTabIdRef, tabsRef, setBridgeMissing]);

  useEffect(() => {
    if (!active) return;
    const node = outputRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [active, lines, outputRef]);
}

function TerminalSessionTabs({
  tabs, activeTabId, lineCount, t, onSelect, onCloseTab, onNew, panelId,
}: {
  tabs: readonly TerminalTab[];
  activeTabId: string;
  lineCount: number;
  t: (key: TerminalTextKey, ...args: (string | number | boolean)[]) => string;
  onSelect: (id: string) => void;
  onCloseTab: (id: string, event?: React.MouseEvent) => void;
  onNew: () => void;
  panelId: string;
}): React.JSX.Element {
  const tabDomId = (id: string): string => `${panelId}-tab-${id}`;
  const onTabsKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (tabs.length === 0) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
    if (buttons.length === 0) return;
    const index = buttons.indexOf(event.target as HTMLElement);
    let next = -1;
    if (event.key === 'ArrowRight') next = index < 0 ? 0 : (index + 1) % buttons.length;
    else if (event.key === 'ArrowLeft') next = index < 0 ? buttons.length - 1 : (index - 1 + buttons.length) % buttons.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    if (next < 0) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect(tabs[next].id);
    buttons[next]?.focus();
  };
  return (
    <div data-testid="wb-terminal-tabs" role="tablist" aria-label={t('terminal.tabs')} onKeyDown={onTabsKeyDown}
      className="flex min-w-0 items-center gap-1">
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {tabs.map((tab) => {
          const selected = tab.id === activeTabId;
          return (
            <div key={tab.id} data-active={String(selected)}
              className={cn('flex shrink-0 items-center rounded-sm', selected && 'bg-elevated shadow-xs')}>
              <Button role="tab" id={tabDomId(tab.id)} aria-controls={panelId}
                aria-selected={selected} tabIndex={selected ? 0 : -1} variant="ghost" size="xs"
                data-testid="wb-terminal-tab" data-tab-id={tab.id} data-active={String(selected)}
                onClick={() => onSelect(tab.id)}
                className={cn('h-6 max-w-[140px] gap-1 px-2', selected && 'text-fg-primary')}>
                <span className="truncate">{tab.label}</span>
              </Button>
              {tabs.length > 1 ? (
                <IconButton label={t('terminal.tab.close')} variant="ghost" size="sm"
                  data-testid="wb-terminal-tab-close" data-tab-id={tab.id}
                  onClick={(event) => onCloseTab(tab.id, event)} className="h-6 w-6">
                  <X aria-hidden="true" />
                </IconButton>
              ) : null}
            </div>
          );
        })}
        <IconButton label={t('terminal.tab.new')} variant="ghost" size="sm"
          data-testid="wb-terminal-tab-new" className="h-6 w-6"
          disabled={tabs.length >= TERMINAL_TAB_MAX_INDEX} onClick={onNew}>
          <Plus aria-hidden="true" />
        </IconButton>
      </div>
      <span className="ml-1 shrink-0 font-mono tabular-nums text-fg-subtle">{t('terminal.lines', lineCount)}</span>
    </div>
  );
}

type TerminalCopyNoticeState =
  | { kind: 'done'; count: number; truncated: boolean }
  | { kind: 'failed' };

/** R29：终端剪贴板交互（选区优先复制 / 复制全部 / 失败提示）抽成 hook，压主组件体量。 */
function useTerminalClipboard({
  lines, outputRef, mountedRef, onPaneKeyDown,
}: {
  lines: readonly TerminalScrollLine[];
  outputRef: React.RefObject<HTMLPreElement | null>;
  mountedRef: React.RefObject<boolean>;
  onPaneKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
}) {
  const [copyNotice, setCopyNotice] = useState<TerminalCopyNoticeState | null>(null);

  const readSelection = useCallback((): { any: string; output: string } => {
    if (typeof window === 'undefined' || typeof window.getSelection !== 'function') {
      return { any: '', output: '' };
    }
    let selection: Selection | null = null;
    try {
      selection = window.getSelection();
    } catch {
      return { any: '', output: '' };
    }
    return {
      any: selectionText(selection),
      output: outputSelectionText(selection, outputRef.current),
    };
  }, [outputRef]);

  /** 复用既有 writeClipboardText 桥；缺桥 / 拒绝 / 异常一律失败反馈，不伪造成功。 */
  const copyTextToClipboard = useCallback(async (text: string, truncated = false): Promise<void> => {
    const bridge = readBridge();
    const write = bridge?.writeClipboardText;
    if (typeof write !== 'function' || !text) {
      if (mountedRef.current) setCopyNotice({ kind: 'failed' });
      return;
    }
    try {
      const result = await write.call(bridge, text);
      if (!mountedRef.current) return;
      setCopyNotice(clipboardWriteSucceeded(result)
        ? { kind: 'done', count: text.length, truncated }
        : { kind: 'failed' });
    } catch {
      if (mountedRef.current) setCopyNotice({ kind: 'failed' });
    }
  }, [mountedRef]);

  /** 输出区选区走桥复制并 preventDefault；textarea 自身选区交回浏览器原生复制。 */
  const resolveCopyAction = useCallback((
    event: React.KeyboardEvent<HTMLElement>,
    draft: string,
    textarea: HTMLTextAreaElement | null | undefined,
  ): 'copy' | 'interrupt' | 'none' => {
    const selection = readSelection();
    const inputSelection = textareaSelectionText(draft, textarea);
    const action = terminalCopyKeyAction(event, selection.any || inputSelection);
    if (action === 'copy' && selection.output) {
      event.preventDefault();
      void copyTextToClipboard(selection.output);
    }
    return action;
  }, [copyTextToClipboard, readSelection]);

  const handleCopyAll = useCallback(() => {
    const result = buildTerminalCopyAllText(lines);
    if (!result.text) {
      setCopyNotice({ kind: 'failed' });
      return;
    }
    void copyTextToClipboard(result.text, result.truncated);
  }, [copyTextToClipboard, lines]);

  const handlePaneKeyDown = useCallback((event: React.KeyboardEvent<HTMLElement>) => {
    const selection = readSelection();
    if (selection.output && terminalCopyKeyAction(event, selection.any) === 'copy') {
      event.preventDefault();
      void copyTextToClipboard(selection.output);
      return;
    }
    onPaneKeyDown(event);
  }, [copyTextToClipboard, onPaneKeyDown, readSelection]);

  return { copyNotice, setCopyNotice, resolveCopyAction, handleCopyAll, handlePaneKeyDown };
}

function TerminalCopyNotice({
  notice, t,
}: {
  notice: TerminalCopyNoticeState | null;
  t: (key: TerminalTextKey, ...args: (string | number | boolean)[]) => string;
}): React.JSX.Element | null {
  if (!notice) return null;
  return (
    <p data-testid="wb-terminal-copy-notice" role="status" aria-live="polite"
      className={cn('shrink-0 border-b border-border-subtle px-3 py-1 text-ui-xs',
        notice.kind === 'failed' ? 'text-danger' : 'text-fg-muted')}>
      {notice.kind === 'failed'
        ? t('terminal.copy.failed')
        : t(notice.truncated ? 'terminal.copy.doneTruncated' : 'terminal.copy.done', notice.count)}
    </p>
  );
}

interface TerminalSessionHeaderProps {
  t: (key: TerminalTextKey, ...args: (string | number | boolean)[]) => string;
  tabs: readonly TerminalTab[];
  activeTabId: string;
  lineCount: number;
  panelId: string;
  session: TerminalSessionState;
  workspaceRoot: string;
  lineNumbers: boolean;
  onLineNumbersChange: (value: boolean) => void;
  searchOpen: boolean;
  onToggleSearch: () => void;
  hasBlocksBridge?: boolean;
  blocksOpen?: boolean;
  blockCount?: number;
  failedBlockCount?: number;
  onToggleBlocks?: () => void;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string, event?: React.MouseEvent) => void;
  onNewTab: () => void;
  onCopyAll: () => void;
  onInterrupt: () => void;
  onClear: () => void;
  onClose: () => void;
}

function TerminalSessionHeader({
  t, tabs, activeTabId, lineCount, session, workspaceRoot, lineNumbers, onLineNumbersChange, panelId,
  searchOpen, onToggleSearch, hasBlocksBridge, blocksOpen, blockCount = 0, failedBlockCount = 0, onToggleBlocks,
  onSelectTab, onCloseTab, onNewTab, onCopyAll, onInterrupt, onClear, onClose,
}: TerminalSessionHeaderProps): React.JSX.Element {
  const isEn = t('terminal.title') === 'Terminal';
  const blocksLabel = isEn ? 'Command blocks' : '命令块时间线';
  return (
    <header className="shrink-0 border-b border-border-subtle px-2 py-1 text-ui-xs text-fg-muted select-none">
      <TerminalSessionTabs
        tabs={tabs} activeTabId={activeTabId} lineCount={lineCount} t={t} panelId={panelId}
        onSelect={onSelectTab} onCloseTab={onCloseTab} onNew={onNewTab}
      />
      <div className="mt-0.5 flex h-7 items-center gap-2">
        <span className="font-semibold text-fg-primary">{t('terminal.title')}</span>
        <span data-testid="wb-terminal-cwd" className="min-w-0 truncate font-mono" title={session.cwd ?? workspaceRoot}>
          {t('terminal.cwd')}: {session.cwd ?? workspaceRoot}
        </span>
        <span data-testid="wb-terminal-pid" className="shrink-0 font-mono tabular-nums">
          {t('terminal.pid')}: {session.pid ?? t('terminal.pid.unknown')}
        </span>
        <label className="ml-auto inline-flex shrink-0 items-center gap-1 cursor-pointer">
          <input type="checkbox" data-testid="wb-terminal-line-numbers" checked={lineNumbers}
            onChange={(event) => onLineNumbersChange(event.target.checked)} className="size-3" />
          {t('terminal.lineNumbers')}
        </label>
        {hasBlocksBridge && onToggleBlocks ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-testid="wb-terminal-blocks-toggle"
            aria-pressed={blocksOpen}
            title={blocksLabel}
            onClick={onToggleBlocks}
            className={cn(
              'h-6 gap-1 px-1.5 font-mono transition-colors duration-fast motion-reduce:transition-none',
              blocksOpen && 'bg-accent-soft text-fg-primary',
              failedBlockCount > 0 && !blocksOpen && 'text-danger',
            )}
          >
            <Layers className="size-3 shrink-0" aria-hidden="true" />
            <span className="tabular-nums">{blockCount}</span>
          </Button>
        ) : null}
        <IconButton label={t('terminal.copy.all')} title={t('terminal.copy.all')} data-testid="wb-terminal-copy-all"
          size="sm" variant="ghost" disabled={lineCount === 0} onClick={onCopyAll}><Copy aria-hidden="true" /></IconButton>
        <TerminalSessionSearchToggle open={searchOpen} onToggle={onToggleSearch} />
        <IconButton label={t('terminal.ctrlc')} data-testid="wb-terminal-ctrlc" size="sm" variant="ghost" onClick={onInterrupt}><Square aria-hidden="true" /></IconButton>
        <IconButton label={t('terminal.clear')} data-testid="wb-terminal-clear" size="sm" variant="ghost" onClick={onClear}><Trash2 aria-hidden="true" /></IconButton>
        <IconButton label={t('terminal.close')} data-testid="wb-terminal-close" size="sm" variant="danger" onClick={onClose}><X aria-hidden="true" /></IconButton>
      </div>
    </header>
  );
}

export function TerminalSessionPane({
  sessionId, workspaceRoot, active, onClose, height = 260, onSendToAgent, registry = defaultRegistry,
}: PropsInternal): React.JSX.Element {
  const t = useCallback((k: TerminalTextKey, ...args: (string | number | boolean)[]) => terminalT(k, ...args), []);
  const makeLabel = useCallback((index: number) => t('terminal.tab.label', index), [t]);

  // R28：tab 列表 + activeTabId 按 [base sessionId, workspaceRoot] 存于内存 registry；
  // 收起 / 全屏 / 切会话导致的卸载重开都从这里恢复。
  const tabStateKey = terminalSessionKey(sessionId, workspaceRoot);
  const [tabs, setTabs] = useState<TerminalTab[]>(() => (
    restoreTerminalTabs(registry.getTabs(tabStateKey), sessionId, makeLabel).tabs
  ));
  const [activeTabId, setActiveTabId] = useState<string>(() => (
    restoreTerminalTabs(registry.getTabs(tabStateKey), sessionId, makeLabel).activeTabId
  ));

  const sessionsRef = useRef(new Map<string, TerminalSessionState>());
  const lineSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const activeTabIdRef = useRef(activeTabId);
  const tabsRef = useRef(tabs);
  const pendingCreateRef = useRef(new Set<string>());
  const attachedRef = useRef(new Set<string>());
  const outputRef = useRef<HTMLPreElement | null>(null);
  const writeAttemptRef = useRef(0);

  const persistTabs = useCallback((nextTabs: TerminalTab[], nextActiveTabId: string) => {
    tabsRef.current = nextTabs;
    activeTabIdRef.current = nextActiveTabId;
    registry.saveTabs(tabStateKey, snapshotTerminalTabs(nextTabs, nextActiveTabId));
  }, [registry, tabStateKey]);

  const stateFor = useCallback((id: string): TerminalSessionState => {
    const key = terminalSessionKey(id, workspaceRoot);
    let state = sessionsRef.current.get(key);
    if (!state) {
      state = registry.ensure(key);
      sessionsRef.current.set(key, state);
    }
    return state;
  }, [registry, workspaceRoot]);

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];
  const session = stateFor(activeTab.id);
  if (lineSeqRef.current === 0) lineSeqRef.current = session.lines.length;
  tabsRef.current = tabs;
  activeTabIdRef.current = activeTab.id;
  const tabSignature = tabs.map((tab) => tab.id).join('\u0000');

  const [lines, setLines] = useState<TerminalScrollLine[]>(() => [...session.lines]);
  const [error, setError] = useState<string | null>(session.error);
  const [bridgeMissing, setBridgeMissing] = useState(false);
  const [lineNumbers, setLineNumbers] = useState(false);
  const [terminalFontSize, setTerminalFontSize] = useState(loadTerminalFontSize);
  const [commandBlocks, setCommandBlocks] = useState<TerminalCommandBlockSnapshot[]>([]);
  const [hasBlocksBridge, setHasBlocksBridge] = useState(false);
  const [blocksOpen, setBlocksOpen] = useState(false);
  const [blocksDismissed, setBlocksDismissed] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => subscribeTerminalFontSize(setTerminalFontSize), []);

  // Wave 58 DESKTOP-3: Safely pull Wave 57 OSC 133 command blocks when bridge is present.
  const refreshCommandBlocks = useCallback(async (): Promise<void> => {
    const fetchBlocks = readTerminalBlocksFn(readBridge());
    if (!fetchBlocks) {
      setHasBlocksBridge(false);
      return;
    }
    setHasBlocksBridge(true);
    const tabId = activeTabIdRef.current;
    const liveId = stateFor(tabId).liveSessionId || tabId;
    if (!liveId) return;
    try {
      const res = await fetchBlocks(liveId);
      if (!mountedRef.current || activeTabIdRef.current !== tabId) return;
      if (res && res.ok !== false && Array.isArray(res.data)) {
        setCommandBlocks(res.data as TerminalCommandBlockSnapshot[]);
      }
    } catch {
      /* keep previous command blocks cleanly if bridge fails transiently */
    }
  }, [stateFor]);

  useEffect(() => {
    if (!active) return undefined;
    const fetchBlocks = readTerminalBlocksFn(readBridge());
    if (!fetchBlocks) {
      setHasBlocksBridge(false);
      return undefined;
    }
    void refreshCommandBlocks();
    return undefined;
  }, [active, activeTab.id, session.liveSessionId, lines.length, refreshCommandBlocks]);

  // 命中结果只从「当前 tab 的 lines + 该 tab 的 query/current」派生（hook 内 useMemo）。
  const {
    activeSearch, result: searchResult, matchIndices: searchMatchIndices, searchInputRef,
    removeTabSearch, openSearch, closeSearch, toggleSearch, handleSearchChange,
    handleSearchInputKeyDown, stepSearch, registerMatchNode, handlePaneKeyDown: handleSearchPaneKeyDown,
  } = useTerminalSessionSearch({
    lines, tabId: activeTab.id, tabIdRef: activeTabIdRef, textareaRef, outputRef,
  });
  const {
    copyNotice, setCopyNotice, resolveCopyAction, handleCopyAll, handlePaneKeyDown,
  } = useTerminalClipboard({ lines, outputRef, mountedRef, onPaneKeyDown: handleSearchPaneKeyDown });

  const pushLineFor = useCallback((tabId: string, text: string, kind: TerminalScrollLine['kind']) => {
    if (!text) return;
    const state = stateFor(tabId);
    lineSeqRef.current += 1;
    state.lines = appendTerminalLine(state.lines, text, kind, lineSeqRef.current);
    if (activeTabIdRef.current === tabId) setLines([...state.lines]);
  }, [stateFor]);

  // 保活回写：重新挂载恢复 error / scrollback；cwd/pid/liveSessionId 由 bridge 阶段写在 state 上。
  useEffect(() => {
    const state = stateFor(activeTab.id);
    state.error = error;
    state.lines = [...lines];
  }, [activeTab.id, error, lines, stateFor]);

  useTerminalSessionRuntime({
    active, workspaceRoot, tabSignature, lines,
    tabsRef, activeTabIdRef, mountedRef, sessionsRef, pendingCreateRef, attachedRef, outputRef,
    stateFor, pushLineFor, t, setError, setBridgeMissing,
  });

  const handleSelectTab = useCallback((id: string) => {
    if (id === activeTabIdRef.current) return;
    const target = tabsRef.current.find((tab) => tab.id === id);
    if (!target) return;
    const state = stateFor(id);
    persistTabs(tabsRef.current, id);
    setActiveTabId(id);
    setLines([...state.lines]);
    setError(state.error);
  }, [persistTabs, stateFor]);

  const handleNewTab = useCallback(() => {
    const nextIndex = nextTerminalTabIndex(tabsRef.current);
    if (!nextIndex) {
      setError(t('terminal.tab.limit'));
      return;
    }
    const fullId = makeTabTerminalSessionId(sessionId, nextIndex);
    if (!fullId || tabsRef.current.some((tab) => tab.id === fullId)) {
      setError(t('terminal.tab.limit'));
      return;
    }
    stateFor(fullId);
    const nextTabs = [...tabsRef.current, {
      id: fullId,
      index: nextIndex,
      label: makeLabel(nextIndex),
      draft: '',
      historyIndex: null,
      draftBeforeHistory: '',
    }];
    setTabs(nextTabs);
    persistTabs(nextTabs, fullId);
    setActiveTabId(fullId);
    setLines([]);
    setError(null);
  }, [makeLabel, persistTabs, sessionId, stateFor, t]);

  const handleCloseTab = useCallback((id: string, event?: React.MouseEvent) => {
    event?.stopPropagation();
    const current = tabsRef.current;
    const index = current.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    removeTabSearch(id);
    const state = stateFor(id);
    const bridge = readBridge();
    if (state.liveSessionId && typeof bridge?.killTerminal === 'function') {
      void Promise.resolve(bridge.killTerminal(state.liveSessionId)).catch(() => undefined);
    }
    const key = terminalSessionKey(id, workspaceRoot);
    registry.release(key);
    sessionsRef.current.delete(key);
    pendingCreateRef.current.delete(id);
    attachedRef.current.delete(id);

    const remaining = current.filter((tab) => tab.id !== id);
    if (remaining.length === 0) {
      registry.releaseTabs(tabStateKey);
      onClose(); // 只有最后一个 tab 关闭才收起整个终端面板
      return;
    }
    const next = remaining[Math.min(index, remaining.length - 1)];
    const nextState = stateFor(next.id);
    setTabs(remaining);
    persistTabs(remaining, next.id);
    setActiveTabId(next.id);
    setLines([...nextState.lines]);
    setError(nextState.error);
  }, [onClose, persistTabs, registry, stateFor, tabStateKey, workspaceRoot]);

  const send = useCallback((raw: string) => {
    const command = typeof raw === 'string' ? raw.trim() : '';
    if (!command || !active) return;
    const tabId = activeTabIdRef.current;
    const state = stateFor(tabId);
    const bridge = readBridge();
    if (typeof bridge?.writeTerminal !== 'function' || !state.liveSessionId) {
      setError(t('terminal.bridge.missing'));
      return;
    }
    state.history = appendTerminalHistory(state.history, command);
    const nextTabs = tabsRef.current.map((tab) => (
      tab.id === tabId ? { ...tab, draft: '', historyIndex: null, draftBeforeHistory: '' } : tab
    ));
    setTabs(nextTabs);
    persistTabs(nextTabs, activeTabIdRef.current);
    pushLineFor(tabId, `$ ${command}`, 'input');
    // 新命令开始即清掉上一条命令的失败提示；只让最新一次写入的失败播报，避免乱序残留。
    const writeAttempt = writeAttemptRef.current + 1;
    writeAttemptRef.current = writeAttempt;
    setError(null);
    void Promise.resolve(bridge.writeTerminal(state.liveSessionId, `${command}\n`)).catch((reason: unknown) => {
      if (mountedRef.current && writeAttempt === writeAttemptRef.current) {
        setError(formatData(reason) || t('terminal.command.failed'));
      }
    });
  }, [active, persistTabs, pushLineFor, stateFor, t]);

  const interrupt = useCallback(() => {
    const state = stateFor(activeTabIdRef.current);
    const bridge = readBridge();
    if (state.liveSessionId && typeof bridge?.writeTerminal === 'function') {
      void Promise.resolve(bridge.writeTerminal(state.liveSessionId, '\u0003')).catch(() => undefined);
    }
    pushLineFor(activeTabIdRef.current, '^C', 'input');
  }, [pushLineFor, stateFor]);

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation(); // 终端按键不冒到工作台 Composer
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      openSearch();
      return;
    }
    const tabId = activeTabIdRef.current;
    const tab = tabsRef.current.find((candidate) => candidate.id === tabId);
    if (!tab) return;
    const copyAction = resolveCopyAction(event, tab.draft, event.currentTarget ?? textareaRef.current);
    if (copyAction === 'copy') return; // 输出区选区已走桥复制；textarea 选区交回浏览器原生复制
    if (copyAction === 'interrupt') {
      event.preventDefault();
      interrupt();
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const direction = event.key === 'ArrowUp' ? -1 : 1;
      const result = navigateTerminalHistory(stateFor(tabId).history, tab.historyIndex, direction);
      let draftBeforeHistory = tab.draftBeforeHistory;
      if (result.index !== null && tab.historyIndex === null && direction === -1) draftBeforeHistory = tab.draft;
      if (result.index === null && direction === 1) draftBeforeHistory = '';
      const nextDraft = result.text ?? (direction === 1 ? '' : draftBeforeHistory);
      const nextTabs = updateTerminalTabHistory(
        tabsRef.current, tabId, nextDraft, result.index, draftBeforeHistory,
      );
      setTabs(nextTabs);
      persistTabs(nextTabs, activeTabIdRef.current);
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send(tab.draft);
    }
  }, [interrupt, openSearch, persistTabs, resolveCopyAction, send, stateFor]);

  const handleClear = useCallback(() => {
    const state = stateFor(activeTabIdRef.current);
    state.lines = [];
    setLines([]);
  }, [stateFor]);

  const handleClose = useCallback(() => { handleCloseTab(activeTabIdRef.current); }, [handleCloseTab]);
  const terminalPanelId = `wb-terminal-session-${sessionId}-panel`;
  const failedBlockCount = commandBlocks.filter((block) => block.status === 'failed').length;
  const showBlocksRail = hasBlocksBridge && (blocksOpen || (!blocksDismissed && commandBlocks.length > 0));
  const handleToggleBlocks = useCallback(() => {
    setBlocksOpen((prev) => {
      const currentlyOpen = prev || (!blocksDismissed && commandBlocks.length > 0);
      if (currentlyOpen) {
        setBlocksDismissed(true);
        return false;
      }
      setBlocksDismissed(false);
      void refreshCommandBlocks();
      return true;
    });
  }, [blocksDismissed, commandBlocks.length, refreshCommandBlocks]);

  return (
    <section data-testid="wb-terminal-session" data-session-id={sessionId} data-active-tab-id={activeTab.id}
      data-active={String(active)} aria-label={t('terminal.title')} style={{ height }}
      className="flex min-h-0 flex-col overflow-hidden rounded-card border border-border-subtle bg-panel"
      onKeyDown={handlePaneKeyDown}>
      <TerminalSessionHeader
        t={t} tabs={tabs} activeTabId={activeTab.id} lineCount={lines.length}
        panelId={terminalPanelId} session={session} workspaceRoot={workspaceRoot} lineNumbers={lineNumbers}
        onLineNumbersChange={setLineNumbers} searchOpen={activeSearch.open}
        onToggleSearch={toggleSearch}
        hasBlocksBridge={hasBlocksBridge}
        blocksOpen={showBlocksRail}
        blockCount={commandBlocks.length}
        failedBlockCount={failedBlockCount}
        onToggleBlocks={handleToggleBlocks}
        onSelectTab={handleSelectTab} onCloseTab={handleCloseTab}
        onNewTab={handleNewTab} onCopyAll={handleCopyAll} onInterrupt={interrupt}
        onClear={handleClear} onClose={handleClose}
      />
      {activeSearch.open ? (
        <TerminalSessionSearchBar
          query={activeSearch.query} result={searchResult} inputRef={searchInputRef}
          onChange={handleSearchChange} onInputKeyDown={handleSearchInputKeyDown}
          onStep={stepSearch} onClose={closeSearch}
        />
      ) : null}
      {error ? <p role="alert" data-testid="wb-terminal-error" className="shrink-0 border-b border-border-subtle px-3 py-1 text-ui-xs text-danger">{error}</p> : null}
      <TerminalCopyNotice notice={copyNotice} t={t} />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <pre ref={outputRef} data-testid="wb-terminal-output" aria-live="polite" tabIndex={-1}
          id={terminalPanelId} role="tabpanel"
          aria-labelledby={`${terminalPanelId}-tab-${activeTab.id}`}
          style={{ fontSize: `${terminalFontSize}px` }}
          className={cn('min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all bg-app px-3 py-2', 'font-mono leading-relaxed text-fg-primary')}>
          {bridgeMissing ? (
            <span data-testid="wb-terminal-bridge-missing" className="text-warning">{t('terminal.bridge.missing')}</span>
          ) : lines.length === 0 ? (
            <span className="text-fg-muted">{t('terminal.noOutput')}</span>
          ) : (
            <TerminalSessionOutputLines
              lines={lines} lineNumbers={lineNumbers} highlight={activeSearch.open}
              matchIndices={searchMatchIndices} currentIndex={searchResult.currentIndex}
              query={activeSearch.query} registerMatchNode={registerMatchNode}
            />
          )}
        </pre>
        {showBlocksRail ? (
          <TerminalBlockTimelineRail
            blocks={commandBlocks}
            sessionId={session.liveSessionId ?? activeTab.id}
            tabLabel={activeTab.label}
            onRefreshBlocks={() => { void refreshCommandBlocks(); }}
            onClose={() => {
              setBlocksOpen(false);
              setBlocksDismissed(true);
            }}
            disabled={bridgeMissing || !active}
            className="w-72 shrink-0 border-l border-border-subtle"
          />
        ) : null}
      </div>
      <TerminalSendToAgentBar
        lines={lines}
        outputRef={outputRef}
        tabLabel={activeTab.label}
        onSendToAgent={onSendToAgent}
        disabled={bridgeMissing || !active}
      />
      <textarea ref={textareaRef} data-testid="wb-terminal-input" aria-label={t('terminal.placeholder')} placeholder={t('terminal.placeholder')}
        value={activeTab.draft} disabled={bridgeMissing || !active} spellCheck={false} rows={2}
        style={{ fontSize: `${terminalFontSize}px` }}
        onChange={(event) => {
          const value = event.target.value;
          const nextTabs = updateTerminalTabDraft(tabsRef.current, activeTab.id, value);
          setTabs(nextTabs);
          persistTabs(nextTabs, activeTabIdRef.current);
        }}
        // 粘贴走 textarea 原生 onPaste：不 preventDefault、不新增读剪贴板 IPC，value 仍由 onChange 接管。
        onPaste={() => { setCopyNotice(null); }}
        onKeyDown={handleKeyDown}
        className="shrink-0 resize-none border-t border-border-subtle bg-surface px-3 py-2 font-mono text-fg-primary outline-none placeholder:text-fg-subtle focus:border-border-default" />
    </section>
  );
}

export default TerminalSessionPane;
