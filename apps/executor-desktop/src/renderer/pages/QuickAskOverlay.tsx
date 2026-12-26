/**
 * Wave 42 DESK-1：Quick-Ask / Spotlight 悬浮启动器（渲染层）。
 *
 * 由 App.tsx 在 `#quick-ask` 路由下整窗挂载（见交付说明 wiring snippet）：
 *  · 目标选择：已授权数字员工（既有 employeeList IPC）或 本地 Agent；
 *  · 1-click「附加剪贴板」chip（acfConsole:quickAskClipboardRead，≤8KB）；
 *  · 单输入框：Enter 提交、Esc 隐藏、Pin 置顶按钮；
 *  · 流式回答预览：数字员工复用 employee-stream-client，本地 Agent 复用事件+轮询；
 *  · 回答区「复制」与「在桌面打开」（Expand in Desk → 主窗聚焦 + 打开会话）。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Clipboard, Copy, ExternalLink, Pin, PinOff, Sparkles, X } from 'lucide-react';
import { Button, Input, Kbd, NativeSelect, Spinner, StatusDot } from '../ui';
import {
  copyQuickAskText,
  describeQuickAskStatus,
  executeQuickAskTurn,
  expandQuickAskInDesk,
  hideQuickAskWindow,
  isQuickAskBridgeAvailable,
  quickAskErrorMessage,
  readQuickAskClipboard,
  readStoredQuickAskTarget,
  resetQuickAskTurn,
  storeQuickAskTarget,
  stopEmployeeWatch,
  stopLocalWatch,
  toggleQuickAskPin,
  type QuickAskStatusTone,
  type QuickAskTargetSelection,
  type QuickAskTurnContext,
} from '../quick-ask-api';
import { employeeErrorMessage, listMyEmployees } from '../employee/api';
import type { EmployeeView } from '../employee/model';
import type { EmployeeStreamClientSubscription } from '../employee/employee-stream-client';
import type { EmployeeStreamState } from '../employee/employee-stream-merge';

interface QuickAskCopy {
  title: string;
  targetLabel: string;
  localAgent: string;
  loadingEmployees: string;
  employeesError: string;
  attachClipboard: string;
  clipboardAttached: string;
  clipboardTruncated: string;
  removeClipboard: string;
  clipboardEmpty: string;
  clipboardError: string;
  placeholder: string;
  ask: string;
  pin: string;
  pinned: string;
  pinError: string;
  copy: string;
  copied: string;
  copyError: string;
  expand: string;
  expandError: string;
  previewEmpty: string;
  running: string;
  waitingApproval: string;
  done: string;
  failed: string;
  submitHint: string;
  bridgeUnavailable: string;
}

const COPY: Record<'zh' | 'en', QuickAskCopy> = {
  zh: {
    title: 'Quick Ask', targetLabel: '提问对象', localAgent: '本地 Agent',
    loadingEmployees: '加载数字员工…', employeesError: '数字员工不可用，仍可使用本地 Agent',
    attachClipboard: '附加剪贴板', clipboardAttached: '已附加剪贴板', clipboardTruncated: '已截断至 8 KB',
    removeClipboard: '移除剪贴板', clipboardEmpty: '剪贴板为空', clipboardError: '读取剪贴板失败',
    placeholder: '输入问题，Enter 提交…', ask: '提问', pin: '置顶', pinned: '已置顶', pinError: '置顶切换失败',
    copy: '复制', copied: '已复制', copyError: '复制失败', expand: '在桌面打开', expandError: '打开桌面失败',
    previewEmpty: '回答会在这里流式显示。Enter 提交 · Esc 隐藏。',
    running: '生成中…', waitingApproval: '等待在桌面审批', done: '已完成', failed: '失败',
    submitHint: 'Enter 提交 · Esc 隐藏', bridgeUnavailable: 'Quick-Ask IPC 桥不可用',
  },
  en: {
    title: 'Quick Ask', targetLabel: 'Ask target', localAgent: 'Local Agent',
    loadingEmployees: 'Loading digital employees…', employeesError: 'Digital employees unavailable — Local Agent still works',
    attachClipboard: 'Attach Clipboard', clipboardAttached: 'Clipboard attached', clipboardTruncated: 'truncated to 8 KB',
    removeClipboard: 'Remove clipboard', clipboardEmpty: 'Clipboard is empty', clipboardError: 'Failed to read clipboard',
    placeholder: 'Ask anything — press Enter to send…', ask: 'Ask', pin: 'Pin', pinned: 'Pinned', pinError: 'Failed to toggle pin',
    copy: 'Copy', copied: 'Copied', copyError: 'Copy failed', expand: 'Expand in Desk', expandError: 'Failed to expand in Desk',
    previewEmpty: 'Answers stream here. Enter to ask · Esc to hide.',
    running: 'Working…', waitingApproval: 'Waiting for approval in Desk', done: 'Done', failed: 'Failed',
    submitHint: 'Enter to ask · Esc to hide', bridgeUnavailable: 'Quick-Ask IPC bridge unavailable',
  },
};

type ClipboardAttachment = { text: string; truncated: boolean };

function resolveCopy(): QuickAskCopy {
  try {
    const lang = typeof navigator !== 'undefined' ? navigator.language.toLowerCase() : 'zh';
    return lang.startsWith('zh') ? COPY.zh : COPY.en;
  } catch {
    return COPY.zh;
  }
}

function QuickAskHeader({
  pinned,
  copy,
  shortcutLabel,
  onTogglePin,
}: {
  pinned: boolean;
  copy: QuickAskCopy;
  shortcutLabel: string;
  onTogglePin: () => void;
}): React.ReactElement {
  return (
    <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-3 [-webkit-app-region:drag]">
      <div className="flex min-w-0 items-center gap-2">
        <Sparkles className="size-4 text-accent" aria-hidden="true" />
        <span className="text-sm font-semibold tracking-tight">{copy.title}</span>
        <Kbd className="shrink-0">{shortcutLabel}</Kbd>
      </div>
      <div className="flex items-center gap-1 [-webkit-app-region:no-drag]">
        <Button
          type="button"
          variant={pinned ? 'subtle' : 'ghost'}
          size="xs"
          aria-pressed={pinned}
          aria-label={pinned ? copy.pinned : copy.pin}
          data-testid="quick-ask-pin"
          onClick={onTogglePin}
        >
          {pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
          <span>{pinned ? copy.pinned : copy.pin}</span>
        </Button>
      </div>
    </header>
  );
}

function QuickAskControls({
  target,
  employees,
  employeesLoading,
  employeesError,
  clipboard,
  clipboardBusy,
  copy,
  onTargetChange,
  onAttachClipboard,
  onRemoveClipboard,
}: {
  target: QuickAskTargetSelection;
  employees: EmployeeView[];
  employeesLoading: boolean;
  employeesError: string | null;
  clipboard: ClipboardAttachment | null;
  clipboardBusy: boolean;
  copy: QuickAskCopy;
  onTargetChange: (event: React.ChangeEvent<HTMLSelectElement>) => void;
  onAttachClipboard: () => void;
  onRemoveClipboard: () => void;
}): React.ReactElement {
  const selectedValue = target.kind === 'employee' ? `employee:${target.employeeId}` : 'local';
  return (
    <>
      <div className="flex items-center gap-2">
        <label htmlFor="quick-ask-target" className="shrink-0 text-xs font-medium text-fg-muted">
          {copy.targetLabel}
        </label>
        <NativeSelect
          id="quick-ask-target"
          selectSize="sm"
          aria-label={copy.targetLabel}
          data-testid="quick-ask-target"
          className="min-w-0 flex-1"
          value={selectedValue}
          onChange={onTargetChange}
        >
          <option value="local">{copy.localAgent}</option>
          {employees.map((employee) => (
            <option key={employee.employeeId} value={`employee:${employee.employeeId}`}>
              {employee.title ? `${employee.name} · ${employee.title}` : employee.name}
            </option>
          ))}
        </NativeSelect>
        {clipboard ? (
          <span className="flex min-w-0 max-w-[52%] items-center gap-1 rounded-full border border-border-subtle bg-subtle px-2 py-0.5 text-xs text-fg-secondary">
            <Clipboard className="size-3 shrink-0 text-accent" aria-hidden="true" />
            <span className="truncate">
              {clipboard.truncated
                ? `${copy.clipboardAttached} · ${copy.clipboardTruncated}`
                : `${copy.clipboardAttached} · ${clipboard.text.length}`}
            </span>
            <button
              type="button"
              aria-label={copy.removeClipboard}
              data-testid="quick-ask-clipboard-remove"
              className="ml-0.5 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-fg-muted hover:bg-muted hover:text-fg-primary"
              onClick={onRemoveClipboard}
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </span>
        ) : (
          <Button
            type="button"
            variant="subtle"
            size="xs"
            data-testid="quick-ask-attach-clipboard"
            loading={clipboardBusy}
            onClick={onAttachClipboard}
          >
            <Clipboard aria-hidden="true" />
            <span>{copy.attachClipboard}</span>
          </Button>
        )}
      </div>
      {(employeesError || employeesLoading) && (
        <p className="text-xs text-fg-subtle" data-testid="quick-ask-employees-hint">
          {employeesLoading ? copy.loadingEmployees : copy.employeesError}
        </p>
      )}
    </>
  );
}

function QuickAskPromptRow({
  inputRef,
  prompt,
  running,
  canSubmit,
  copy,
  onPromptChange,
  onKeyDown,
  onSubmit,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  prompt: string;
  running: boolean;
  canSubmit: boolean;
  copy: QuickAskCopy;
  onPromptChange: (value: string) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onSubmit: () => void;
}): React.ReactElement {
  return (
    <div className="flex items-center gap-2">
      <Input
        ref={inputRef}
        id="quick-ask-input"
        data-testid="quick-ask-input"
        inputSize="md"
        className="min-w-0 flex-1"
        autoFocus
        spellCheck={false}
        value={prompt}
        placeholder={copy.placeholder}
        onChange={(event) => onPromptChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <Button
        type="button"
        variant="primary"
        size="md"
        data-testid="quick-ask-submit"
        loading={running}
        disabled={!canSubmit}
        onClick={onSubmit}
      >
        {copy.ask}
      </Button>
    </div>
  );
}

function QuickAskPreview({
  answer,
  running,
  statusLabel,
  statusTone,
  statusPulse,
  copied,
  expanding,
  copy,
  onCopy,
  onExpand,
}: {
  answer: string;
  running: boolean;
  statusLabel: string;
  statusTone: QuickAskStatusTone;
  statusPulse: boolean;
  copied: boolean;
  expanding: boolean;
  copy: QuickAskCopy;
  onCopy: () => void;
  onExpand: () => void;
}): React.ReactElement {
  return (
    <section
      aria-label="Answer preview"
      data-testid="quick-ask-preview"
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border-subtle bg-elevated"
    >
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-2.5">
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
          {statusLabel ? (
            <>
              <StatusDot tone={statusTone} pulse={statusPulse} />
              <span className="truncate">{statusLabel}</span>
            </>
          ) : (
            <span className="truncate">Quick Ask</span>
          )}
          {running && <Spinner size="xs" label={copy.running} />}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-testid="quick-ask-copy"
            disabled={!answer.trim()}
            onClick={onCopy}
          >
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span>{copied ? copy.copied : copy.copy}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-testid="quick-ask-expand"
            loading={expanding}
            onClick={onExpand}
          >
            <ExternalLink aria-hidden="true" />
            <span>{copy.expand}</span>
          </Button>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2" data-testid="quick-ask-answer">
        {answer ? (
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg-primary">
            {answer}
          </p>
        ) : (
          <p className="text-xs leading-relaxed text-fg-subtle">{copy.previewEmpty}</p>
        )}
      </div>
    </section>
  );
}

function useEmployeeDirectory(
  targetInitializedRef: { current: boolean },
  setTarget: React.Dispatch<React.SetStateAction<QuickAskTargetSelection>>,
): { employees: EmployeeView[]; employeesLoading: boolean; employeesError: string | null } {
  const [employees, setEmployees] = useState<EmployeeView[]>([]);
  const [employeesLoading, setEmployeesLoading] = useState(true);
  const [employeesError, setEmployeesError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void listMyEmployees()
      .then((page) => {
        if (!alive) return;
        const items = Array.isArray(page?.items) ? page.items : [];
        setEmployees(items);
        setEmployeesError(null);
        setEmployeesLoading(false);
        if (targetInitializedRef.current) return;
        targetInitializedRef.current = true;
        const stored = readStoredQuickAskTarget();
        if (stored?.kind === 'employee' && items.some((item) => item.employeeId === stored.employeeId)) {
          setTarget(stored);
        } else if (stored?.kind === 'local') {
          setTarget({ kind: 'local' });
        }
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setEmployees([]);
        setEmployeesLoading(false);
        setEmployeesError(employeeErrorMessage(err));
        targetInitializedRef.current = true;
      });
    return () => { alive = false; };
  }, [targetInitializedRef, setTarget]);
  return { employees, employeesLoading, employeesError };
}

export default function QuickAskOverlay(): React.ReactElement {
  const copy = useMemo(resolveCopy, []);
  const [prompt, setPrompt] = useState('');
  const [target, setTarget] = useState<QuickAskTargetSelection>({ kind: 'local' });
  const [clipboard, setClipboard] = useState<ClipboardAttachment | null>(null);
  const [clipboardBusy, setClipboardBusy] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState('idle');
  const [answer, setAnswer] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [expanding, setExpanding] = useState(false);
  const [employeeSessionId, setEmployeeSessionId] = useState<string | null>(null);
  const [localSessionId, setLocalSessionId] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const targetInitializedRef = useRef(false);
  const statusRef = useRef('idle');
  const employeeSessionRef = useRef<string | null>(null);
  const employeeBaselineRef = useRef(-1);
  const employeeStateRef = useRef<EmployeeStreamState | null>(null);
  const employeeSubRef = useRef<EmployeeStreamClientSubscription | null>(null);
  const employeePollRef = useRef<number | null>(null);
  const localSessionRef = useRef<string | null>(null);
  const localBaselineRef = useRef(-1);
  const localUnsubRef = useRef<(() => void) | null>(null);
  const localPollRef = useRef<number | null>(null);
  const lastPromptRef = useRef('');

  const bridgeAvailable = useMemo(() => isQuickAskBridgeAvailable(), []);
  const ctx = useMemo<QuickAskTurnContext>(
    () => ({
      setAnswer, setStatus, setRunning, mountedRef, statusRef,
      employeeSessionRef, employeeBaselineRef, employeeStateRef, employeeSubRef, employeePollRef,
      localSessionRef, localBaselineRef, localUnsubRef, localPollRef,
    }),
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopEmployeeWatch(ctx);
      stopLocalWatch(ctx);
    };
  }, [ctx]);

  // 窗口显示 / 聚焦时把焦点交还输入框（预创建隐藏窗口首次唤起即可打字）。
  useEffect(() => {
    const focusInput = (): void => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.select();
    };
    focusInput();
    window.addEventListener('focus', focusInput);
    return () => window.removeEventListener('focus', focusInput);
  }, []);

  // Esc 隐藏（输入框失焦时也生效）。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      void hideQuickAskWindow();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const { employees, employeesLoading, employeesError } = useEmployeeDirectory(
    targetInitializedRef,
    setTarget,
  );

  const resetConversation = useCallback((): void => {
    resetQuickAskTurn(ctx);
    lastPromptRef.current = '';
    setEmployeeSessionId(null);
    setLocalSessionId(null);
    setNotice(null);
    setCopied(false);
  }, [ctx]);

  const composedMessage = useMemo(() => {
    const typed = prompt.trim();
    const clipBlock = clipboard?.text.trim() ?? '';
    if (!clipBlock) return typed;
    return typed ? `${typed}\n\n${clipBlock}` : clipBlock;
  }, [clipboard, prompt]);

  const handleSubmit = useCallback(async (): Promise<void> => {
    if (running) return;
    const typed = prompt.trim();
    const message = composedMessage.trim();
    if (!message) return;
    lastPromptRef.current = typed;
    setNotice(null);
    setCopied(false);
    setRunning(true);
    setAnswer('');
    statusRef.current = 'running';
    setStatus('running');
    try {
      await executeQuickAskTurn(ctx, target, message);
      if (!mountedRef.current) return;
      if (employeeSessionRef.current) setEmployeeSessionId(employeeSessionRef.current);
      if (localSessionRef.current) setLocalSessionId(localSessionRef.current);
      setPrompt('');
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      if (employeeSessionRef.current) setEmployeeSessionId(employeeSessionRef.current);
      if (localSessionRef.current) setLocalSessionId(localSessionRef.current);
      setNotice(quickAskErrorMessage(err));
    }
  }, [composedMessage, ctx, prompt, running, target]);

  const handleAttachClipboard = useCallback(async (): Promise<void> => {
    if (clipboardBusy) return;
    setClipboardBusy(true);
    setNotice(null);
    const result = await readQuickAskClipboard();
    if (!mountedRef.current) return;
    setClipboardBusy(false);
    if (!result.ok) {
      setNotice(result.error ?? copy.clipboardError);
      return;
    }
    if (!result.text.trim()) {
      setNotice(copy.clipboardEmpty);
      return;
    }
    setClipboard({ text: result.text, truncated: result.truncated });
    inputRef.current?.focus();
  }, [clipboardBusy, copy.clipboardEmpty, copy.clipboardError]);

  const handleTogglePin = useCallback(async (): Promise<void> => {
    setNotice(null);
    const result = await toggleQuickAskPin();
    if (!mountedRef.current) return;
    if (!result.ok) {
      setNotice(result.error ?? copy.pinError);
      return;
    }
    setPinned(result.pinned);
  }, [copy.pinError]);

  const handleCopy = useCallback(async (): Promise<void> => {
    if (!answer.trim()) return;
    const result = await copyQuickAskText(answer);
    if (!mountedRef.current) return;
    if (!result.ok) {
      setNotice(result.error ?? copy.copyError);
      return;
    }
    setNotice(null);
    setCopied(true);
    window.setTimeout(() => { if (mountedRef.current) setCopied(false); }, 1500);
  }, [answer, copy.copyError]);

  const handleExpand = useCallback(async (): Promise<void> => {
    if (expanding) return;
    setExpanding(true);
    setNotice(null);
    const promptText = lastPromptRef.current.trim();
    const payload = target.kind === 'employee' && target.employeeId
      ? {
          target: 'employee' as const,
          employeeId: target.employeeId,
          ...(employeeSessionId ? { sessionId: employeeSessionId } : {}),
          ...(promptText ? { prompt: promptText } : {}),
        }
      : {
          target: 'local' as const,
          ...(localSessionId ? { sessionId: localSessionId } : {}),
          ...(promptText ? { prompt: promptText } : {}),
        };
    const result = await expandQuickAskInDesk(payload);
    if (!mountedRef.current) return;
    setExpanding(false);
    if (!result.ok) setNotice(result.error ?? copy.expandError);
  }, [copy.expandError, employeeSessionId, expanding, localSessionId, target]);

  const handleTargetChange = useCallback(
    (event: React.ChangeEvent<HTMLSelectElement>): void => {
      const value = event.target.value;
      let next: QuickAskTargetSelection = { kind: 'local' };
      if (value.startsWith('employee:')) {
        const employeeId = value.slice('employee:'.length);
        if (employeeId) next = { kind: 'employee', employeeId };
      }
      setTarget(next);
      storeQuickAskTarget(next);
      resetConversation();
      inputRef.current?.focus();
    },
    [resetConversation],
  );

  const handleInputKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>): void => {
      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
      event.preventDefault();
      void handleSubmit();
    },
    [handleSubmit],
  );

  const statusView = describeQuickAskStatus(status, running, copy);
  const shortcutLabel = useMemo(() => {
    try {
      return /mac/i.test(navigator.platform) ? '⌘⇧Space' : 'Ctrl+Shift+Space';
    } catch {
      return 'Ctrl+Shift+Space';
    }
  }, []);

  return (
    <div
      data-testid="quick-ask-overlay"
      className="flex h-screen w-screen flex-col overflow-hidden rounded-xl border border-border-default bg-surface text-fg-primary shadow-2xl"
    >
      <QuickAskHeader
        pinned={pinned}
        copy={copy}
        shortcutLabel={shortcutLabel}
        onTogglePin={() => void handleTogglePin()}
      />
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
        <QuickAskControls
          target={target}
          employees={employees}
          employeesLoading={employeesLoading}
          employeesError={employeesError}
          clipboard={clipboard}
          clipboardBusy={clipboardBusy}
          copy={copy}
          onTargetChange={handleTargetChange}
          onAttachClipboard={() => void handleAttachClipboard()}
          onRemoveClipboard={() => {
            setClipboard(null);
            inputRef.current?.focus();
          }}
        />
        {!bridgeAvailable && (
          <p className="text-xs text-warning" data-testid="quick-ask-bridge-hint">
            {copy.bridgeUnavailable}
          </p>
        )}
        <QuickAskPromptRow
          inputRef={inputRef}
          prompt={prompt}
          running={running}
          canSubmit={composedMessage.trim() !== '' && !running}
          copy={copy}
          onPromptChange={setPrompt}
          onKeyDown={handleInputKeyDown}
          onSubmit={() => void handleSubmit()}
        />
        {notice && (
          <p role="status" className="truncate text-xs text-fg-secondary" data-testid="quick-ask-notice">
            {notice}
          </p>
        )}
        <QuickAskPreview
          answer={answer}
          running={running}
          statusLabel={statusView.label}
          statusTone={statusView.tone}
          statusPulse={statusView.pulse}
          copied={copied}
          expanding={expanding}
          copy={copy}
          onCopy={() => void handleCopy()}
          onExpand={() => void handleExpand()}
        />
        <div className="flex shrink-0 items-center justify-between text-[11px] text-fg-subtle">
          <span>{copy.submitHint}</span>
          {running && <span>{copy.running}</span>}
        </div>
      </div>
    </div>
  );
}