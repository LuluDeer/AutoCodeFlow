/**
 * S5 工作台可输入终端 UI 底座：textarea 输入 / pre 输出，不引 xterm 等新依赖。
 * bridge 经 typeof 守卫读取；缺桥只显示降级文案，不发 IPC、不崩。
 * R5：一个 pane 内维护最多 4 个 tab；每个 tab 有独立 id / registry state / PTY，
 * 卸载只 detach（registry 保活），关闭 tab 才 release，关闭最后一个 tab 才 onClose。
 *
 * 接线契约（签名不得更改）：
 *   interface TerminalSessionPaneProps { sessionId; workspaceRoot; active; onClose; height? }
 *   export default function TerminalSessionPane(props): React.JSX.Element
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, Square, Trash2, X } from 'lucide-react';
import { Button, IconButton, cn } from '../../ui';
import {
  appendTerminalHistory, appendTerminalLine, navigateTerminalHistory,
  terminalSessionKey, terminalSessionRegistry as defaultRegistry,
  type TerminalSessionRegistry, type TerminalScrollLine, type TerminalSessionState,
} from '../terminalSessionRegistry';
import {
  makeTabTerminalSessionId, parseTabTerminalSessionId,
  TERMINAL_TAB_MAX_INDEX, TERMINAL_TAB_MIN_INDEX,
} from '../terminal-session-id';
import { terminalT, type TerminalTextKey } from '../terminal-texts';

interface TerminalDataPayload { sessionId: string; data: string }
interface TerminalBridge {
  createTerminalSession?: (input: { sessionId: string; workspaceRoot: string }) => Promise<{
    ok: boolean; sessionId?: string; error?: string;
  }>;
  writeTerminal?: (sessionId: string, data: string) => Promise<unknown>;
  resizeTerminal?: (sessionId: string, cols: number, rows: number) => Promise<unknown>;
  killTerminal?: (sessionId: string) => Promise<unknown>;
  onTerminalData?: (cb: (payload: TerminalDataPayload) => void) => (() => void) | void;
}

export interface TerminalSessionPaneProps {
  sessionId: string;
  workspaceRoot: string;
  active: boolean;
  onClose(): void;
  height?: number;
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

export function TerminalSessionPane({
  sessionId, workspaceRoot, active, onClose, height = 260, registry = defaultRegistry,
}: PropsInternal): React.JSX.Element {
  const t = useCallback((k: TerminalTextKey, ...args: (string | number | boolean)[]) => terminalT(k, ...args), []);
  const makeLabel = useCallback((index: number) => t('terminal.tab.label', index), [t]);

  const [tabs, setTabs] = useState<TerminalTab[]>(() => [{
    id: sessionId,
    index: TERMINAL_TAB_MIN_INDEX,
    label: makeLabel(TERMINAL_TAB_MIN_INDEX),
    draft: '',
    historyIndex: null,
    draftBeforeHistory: '',
  }]);
  const [activeTabId, setActiveTabId] = useState(sessionId);

  const sessionsRef = useRef(new Map<string, TerminalSessionState>());
  const lineSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const activeTabIdRef = useRef(activeTabId);
  const tabsRef = useRef(tabs);
  const pendingCreateRef = useRef(new Set<string>());
  const attachedRef = useRef(new Set<string>());
  const outputRef = useRef<HTMLPreElement | null>(null);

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
    setActiveTabId(id);
    setLines([...state.lines]);
    setError(state.error);
  }, [stateFor]);

  const handleNewTab = useCallback(() => {
    const usedIndices = new Set<number>();
    for (const tab of tabsRef.current) {
      usedIndices.add(parseTabTerminalSessionId(tab.id)?.index ?? TERMINAL_TAB_MIN_INDEX);
    }
    const nextIndex = [2, 3, 4].find((index) => !usedIndices.has(index));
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
    setTabs((prev) => [...prev, {
      id: fullId,
      index: nextIndex,
      label: makeLabel(nextIndex),
      draft: '',
      historyIndex: null,
      draftBeforeHistory: '',
    }]);
    setActiveTabId(fullId);
    setLines([]);
    setError(null);
  }, [makeLabel, sessionId, stateFor, t]);

  const handleCloseTab = useCallback((id: string, event?: React.MouseEvent) => {
    event?.stopPropagation();
    const current = tabsRef.current;
    const index = current.findIndex((tab) => tab.id === id);
    if (index < 0) return;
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
      onClose(); // 只有最后一个 tab 关闭才收起整个终端面板
      return;
    }
    const next = remaining[Math.min(index, remaining.length - 1)];
    const nextState = stateFor(next.id);
    setTabs(remaining);
    setActiveTabId(next.id);
    setLines([...nextState.lines]);
    setError(nextState.error);
  }, [onClose, registry, stateFor, workspaceRoot]);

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
    setTabs((prev) => prev.map((tab) => (
      tab.id === tabId ? { ...tab, draft: '', historyIndex: null, draftBeforeHistory: '' } : tab
    )));
    pushLineFor(tabId, `$ ${command}`, 'input');
    void Promise.resolve(bridge.writeTerminal(state.liveSessionId, `${command}\n`)).catch((reason: unknown) => {
      if (mountedRef.current) setError(formatData(reason) || t('terminal.command.failed'));
    });
  }, [active, pushLineFor, stateFor, t]);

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
    const tabId = activeTabIdRef.current;
    const tab = tabsRef.current.find((candidate) => candidate.id === tabId);
    if (!tab) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const direction = event.key === 'ArrowUp' ? -1 : 1;
      const result = navigateTerminalHistory(stateFor(tabId).history, tab.historyIndex, direction);
      let draftBeforeHistory = tab.draftBeforeHistory;
      if (result.index !== null && tab.historyIndex === null && direction === -1) draftBeforeHistory = tab.draft;
      if (result.index === null && direction === 1) draftBeforeHistory = '';
      const nextDraft = result.text ?? (direction === 1 ? '' : draftBeforeHistory);
      setTabs((prev) => prev.map((candidate) => (
        candidate.id === tabId
          ? { ...candidate, historyIndex: result.index, draft: nextDraft, draftBeforeHistory }
          : candidate
      )));
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send(tab.draft);
    } else if (event.key === 'c' && event.ctrlKey) {
      event.preventDefault();
      interrupt();
    }
  }, [interrupt, send, stateFor]);

  const handleClear = useCallback(() => {
    const state = stateFor(activeTabIdRef.current);
    state.lines = [];
    setLines([]);
  }, [stateFor]);

  const handleClose = useCallback(() => { handleCloseTab(activeTabIdRef.current); }, [handleCloseTab]);

  const lineText = (line: { kind: string }) =>
    line.kind === 'input' ? 'text-info' : line.kind === 'system' ? 'text-fg-muted' : undefined;
  return (
    <section data-testid="wb-terminal-session" data-session-id={sessionId} data-active-tab-id={activeTab.id}
      data-active={String(active)} aria-label={t('terminal.title')} style={{ height }}
      className="flex min-h-0 flex-col overflow-hidden rounded-card border border-border-subtle bg-panel"
      onKeyDown={(event) => event.stopPropagation()}>
      <header className="shrink-0 border-b border-border-subtle px-2 py-1 text-ui-xs text-fg-muted select-none">
        <div data-testid="wb-terminal-tabs" role="tablist" aria-label={t('terminal.tabs')}
          className="flex min-w-0 items-center gap-1">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {tabs.map((tab) => {
              const selected = tab.id === activeTab.id;
              return (
                <div key={tab.id} data-active={String(selected)}
                  className={cn('flex shrink-0 items-center rounded-sm', selected && 'bg-elevated shadow-xs')}>
                  <Button role="tab" aria-selected={selected} variant="ghost" size="xs"
                    data-testid="wb-terminal-tab" data-tab-id={tab.id} data-active={String(selected)}
                    onClick={() => handleSelectTab(tab.id)}
                    className={cn('h-6 max-w-[140px] gap-1 px-2', selected && 'text-fg-primary')}>
                    <span className="truncate">{tab.label}</span>
                  </Button>
                  {tabs.length > 1 ? (
                    <IconButton label={t('terminal.tab.close')} variant="ghost" size="sm"
                      data-testid="wb-terminal-tab-close" data-tab-id={tab.id}
                      onClick={(event) => handleCloseTab(tab.id, event)} className="h-6 w-6">
                      <X aria-hidden="true" />
                    </IconButton>
                  ) : null}
                </div>
              );
            })}
            <IconButton label={t('terminal.tab.new')} variant="ghost" size="sm"
              data-testid="wb-terminal-tab-new" className="h-6 w-6"
              disabled={tabs.length >= TERMINAL_TAB_MAX_INDEX} onClick={handleNewTab}>
              <Plus aria-hidden="true" />
            </IconButton>
          </div>
          <span className="ml-1 shrink-0 font-mono tabular-nums text-fg-subtle">{t('terminal.lines', lines.length)}</span>
        </div>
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
              onChange={(event) => setLineNumbers(event.target.checked)} className="size-3" />
            {t('terminal.lineNumbers')}
          </label>
          <IconButton label={t('terminal.ctrlc')} data-testid="wb-terminal-ctrlc" size="sm" variant="ghost" onClick={interrupt}><Square aria-hidden="true" /></IconButton>
          <IconButton label={t('terminal.clear')} data-testid="wb-terminal-clear" size="sm" variant="ghost" onClick={handleClear}><Trash2 aria-hidden="true" /></IconButton>
          <IconButton label={t('terminal.close')} data-testid="wb-terminal-close" size="sm" variant="danger" onClick={handleClose}><X aria-hidden="true" /></IconButton>
        </div>
      </header>
      {error ? <p data-testid="wb-terminal-error" className="shrink-0 border-b border-border-subtle px-3 py-1 text-ui-xs text-danger">{error}</p> : null}
      <pre ref={outputRef} data-testid="wb-terminal-output" aria-live="polite"
        className={cn('min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all bg-app px-3 py-2', 'font-mono text-ui-xs leading-relaxed text-fg-primary')}>
        {bridgeMissing ? (
          <span data-testid="wb-terminal-bridge-missing" className="text-warning">{t('terminal.bridge.missing')}</span>
        ) : lines.length === 0 ? (
          <span className="text-fg-muted">{t('terminal.noOutput')}</span>
        ) : lines.map((line, index) => (
          <span key={line.id} className="block">
            {lineNumbers ? <span className="mr-2 text-fg-subtle tabular-nums">{String(index + 1).padStart(4, ' ')}</span> : null}
            <span className={lineText(line)}>{line.text}</span>
          </span>
        ))}
      </pre>
      <textarea data-testid="wb-terminal-input" aria-label={t('terminal.placeholder')} placeholder={t('terminal.placeholder')}
        value={activeTab.draft} disabled={bridgeMissing || !active} spellCheck={false} rows={2}
        onChange={(event) => {
          const value = event.target.value;
          setTabs((prev) => prev.map((tab) => (
            tab.id === activeTab.id
              ? { ...tab, draft: value, historyIndex: null, draftBeforeHistory: value }
              : tab
          )));
        }}
        onKeyDown={handleKeyDown}
        className="shrink-0 resize-none border-t border-border-subtle bg-surface px-3 py-2 font-mono text-ui-xs text-fg-primary outline-none placeholder:text-fg-subtle focus:border-border-default" />
    </section>
  );
}

export default TerminalSessionPane;
