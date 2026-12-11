/** ALLOW: 对话流、审批队列、滚动跟随与执行详情折叠集中在本组件，拆分属独立重构任务。 */
/**
 * 会话主区（产品级重构）：对话流优先，不是步骤日志。
 * 会话头（标题/状态/详情入口）+ 对话消息卡 + 最高优先级审批卡 + 折叠执行过程 +
 * 固定 composer。工具调用、步骤编号、diff、回退/分叉只在「执行过程」展开后出现。
 */
import React, { useState } from 'react';
import Icon from '../../components/Icon';
import * as api from '../api';
import { ipcErrorMessage } from '../../ipc-error';
import type { LocalApproval, LocalSession, LocalStep } from '../types';
import {
  canRelaunch,
  changedPathsOf,
  conclusionCopyText,
  deriveRunStage,
  failureCardOf,
  failureRootCauseExcerpt,
  formatClock,
  formatRunElapsed,
  isActiveStatus,
  isConclusionStep,
  isTerminalStatus,
  recoveryNotice,
  redactResultText,
  resumeQueueHint,
  stallHintOf,
} from '../view-model';
import { useNowTicker } from '../../time-tick';
import {
  StatusChip,
  StepRow,
  StepActionMenu,
  RewindScopePicker,
  RewindFeedback,
  rewindCheckpoints,
  rewindRequestOf,
  useDialogFocus,
  t,
  type CfgText,
  type Decision,
  type DecisionExtras,
  type RewindCheckpoint,
} from './shared';
import {
  callRewindToCheckpoint,
  hasRewindBridge,
  type RewindResult,
  type RewindScope,
} from '../rewind-bridge';
import { lt, type LtKey } from '../texts';
import { tSession } from '../texts-session';
import { tDiag } from '../texts-diag';
import { tCtx } from '../texts-context';
import { hasRevertBridge, tRevert } from '../texts-revert';
import { useInjectedContextSnapshot } from './useWorkspaceFileContext';
import {
  getActionErrorSnapshot,
  getConversationFileBridge,
  type ActionErrorHint,
} from './useLocalWorkbenchController';
import {
  ConversationMessage,
  ConversationApprovalCard,
  ConversationNotice,
} from './ConversationStep';

const reactHooks = React as unknown as {
  useRef?: typeof React.useRef;
  useEffect?: typeof React.useEffect;
};
const usePaneRef: typeof React.useRef = reactHooks.useRef ?? ((value: unknown) => ({ current: value })) as typeof React.useRef;
const usePaneEffect: typeof React.useEffect = reactHooks.useEffect ?? (() => undefined);

/** useNowTicker 只要求「存在 running 行」才走每秒时钟；这里仅借它驱动重渲染。 */
const STAGE_TICKER_RECORDS = [{ status: 'running', startTime: 0 }];

/** GAP-04：错误恢复计划里的 hint 档位 → 文案键（pane 只做映射，不做分类判断）。 */
const ACTION_ERROR_HINT_KEY: Record<ActionErrorHint, LtKey> = {
  permission: 'localWb4.error.hint.permission',
  provider: 'localWb4.error.hint.provider',
  validation: 'localWb4.error.hint.validation',
  generic: 'localWb4.error.hint.generic',
};

export interface ConversationPaneProps {
  activeSession: LocalSession;
  steps: LocalStep[];
  approvals: LocalApproval[];
  detailError: string | null;
  error: string | null;
  onDismissError: () => void;
  message: string;
  busy: boolean;
  actingKey: string | null;
  canSend: boolean;
  canCancel: boolean;
  selectedPaths: string[];
  onDecide: (key: string, decision: Decision, extras?: DecisionExtras) => void;
  onMessageChange: (value: string) => void;
  onRemoveFile: (path: string) => void;
  onSend: () => void;
  onCancel: () => void;
  onOpenConfig: () => void;
  onRelaunch: () => void;
  onRetryDetail: () => void;
  onToggleInspector: () => void;
  onRewindComplete?: (result: RewindResult) => void;
}

function conversationTurns(session: LocalSession): Array<{ role: 'user' | 'assistant'; step: LocalStep }> {
  const turns: Array<{ role: 'user' | 'assistant'; step: LocalStep }> = [];
  const ordered = Array.isArray(session.steps) ? [...session.steps].sort((a, b) => a.seq - b.seq) : [];
  for (const step of ordered) {
    if (step.kind === 'user' || step.kind === 'assistant') turns.push({ role: step.kind, step });
  }
  if (turns.length === 0 && session.goal) {
    turns.push({
      role: 'user',
      step: { seq: 0, kind: 'user', summary: session.goal, timestamp: session.createdAt },
    });
  }
  return turns;
}

export default function ConversationPane({
  activeSession,
  steps,
  approvals,
  detailError,
  error,
  onDismissError,
  message,
  busy,
  actingKey,
  canSend,
  canCancel,
  selectedPaths,
  onDecide,
  onMessageChange,
  onRemoveFile,
  onSend,
  onCancel,
  onOpenConfig,
  onRelaunch,
  onRetryDetail,
  onToggleInspector,
  onRewindComplete,
}: ConversationPaneProps): React.JSX.Element {
  const [executionOpen, setExecutionOpen] = useState(false);
  const [forkBusy, setForkBusy] = useState(false);
  const [forkError, setForkError] = useState<string | null>(null);
  /** GAP-04：记住本次分叉的 stepId，错误卡才能原位重开同一个 fork。 */
  const [forkStepId, setForkStepId] = useState<string | null>(null);
  const [rewindTarget, setRewindTarget] = useState<RewindCheckpoint | null>(null);
  const [rewindBusy, setRewindBusy] = useState(false);
  const [rewindResult, setRewindResult] = useState<RewindResult | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [newCount, setNewCount] = useState(0);
  const [approvalCursor, setApprovalCursor] = useState(0);
  const [receipt, setReceipt] = useState<{ decision: 'grant' | 'deny'; scope: string; at: string; title: string } | null>(null);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const scrollRef = usePaneRef<HTMLDivElement | null>(null);
  const approvalsAnchorRef = usePaneRef<HTMLDivElement | null>(null);
  const prevTurnCountRef = usePaneRef(0);
  const filePickerRef = usePaneRef<HTMLDivElement | null>(null);
  const addFileRef = usePaneRef<HTMLButtonElement | null>(null);
  // GAP-03：文件弹层的键盘闭环——首个复选框优先聚焦，Tab 圈闭，Esc 关闭并归还到 wb-add-file。
  const filePickerFocus = useDialogFocus({
    open: filePickerOpen,
    onClose: () => setFilePickerOpen(false),
    containerRef: filePickerRef,
    returnFocusRef: addFileRef,
    initialFocusSelector: 'input[type="checkbox"]:not([disabled])',
  });

  const forkBridgeOk = api.hasForkBridge();
  const rewindBridgeOk = hasRewindBridge();
  const turns = conversationTurns(activeSession);
  const pendingItems = approvals.filter((item) => item.status === 'pending');
  const firstApprovalKey = pendingItems[0]?.key ?? '';
  const pendingApproval = pendingItems.length > 0;
  const primaryApproval = pendingItems.length > 0
    ? pendingItems[approvalCursor % pendingItems.length]
    : null;
  const active = isActiveStatus(activeSession.status);
  // FV-05：运行期不再只显示一句静态文案；阶段从最后一条非对话 step 派生。
  // queued 已有独立排队提示、待审批已有主卡，故沿用旧可见性条件，避免重复。
  const workingStage = active && activeSession.status !== 'queued' && !pendingApproval
    ? deriveRunStage(activeSession)
    : null;
  const stageNow = useNowTicker(workingStage?.sinceMs !== undefined, STAGE_TICKER_RECORDS);
  const stagedElapsed = workingStage?.sinceMs !== undefined
    ? formatRunElapsed(Math.max(stageNow, Date.now()) - workingStage.sinceMs)
    : '';
  const queueHint = resumeQueueHint(activeSession);
  const failureCard = failureCardOf(activeSession);
  const stall = stallHintOf(activeSession);
  const notice = recoveryNotice(activeSession);
  const relaunchable = canRelaunch(activeSession) && !busy;
  const changedPaths = changedPathsOf(steps);
  const conclusionStep = [...steps].reverse().find((step) => isConclusionStep(step)) ?? null;
  const resultActionsVisible = activeSession.status === 'succeeded' && !pendingApproval;
  const copyBridgeReady = typeof api.hasClipboardBridge === 'function' && api.hasClipboardBridge();
  const rewindPoint = rewindCheckpoints(steps).find((point) => !point.disabled) ?? null;
  const canUndoHere = rewindBridgeOk && hasRevertBridge() && Boolean(activeSession.id) && Boolean(rewindPoint);
  const undoDisabledReason = rewindBridgeOk && hasRevertBridge() && activeSession.id
    ? tRevert('change.entry.noCheckpoint')
    : tRevert('change.entry.unsupported');
  const fileBridge = getConversationFileBridge();
  const injected = useInjectedContextSnapshot();
  // 快照与 error 文案不一致时（例如组件单测只注入了旧桥方法）退化为旧版单 CTA 错误卡：
  // 绝不借用上一次操作的 retry 闭包。
  const actionErrorSnapshot = error && typeof getActionErrorSnapshot === 'function'
    ? getActionErrorSnapshot()
    : null;
  const recoveryPlan = error && actionErrorSnapshot?.info.message === error
    ? actionErrorSnapshot.plan
    : null;

  usePaneEffect(() => {
    setExecutionOpen(false);
    setForkError(null);
    setForkStepId(null);
    setRewindResult(null);
    setRewindTarget(null);
    setApprovalCursor(0);
    setReceipt(null);
    setFilePickerOpen(false);
    setCopyFeedback(null);
    setAtBottom(true);
    setNewCount(0);
    prevTurnCountRef.current = 0;
  }, [activeSession.id]);

  usePaneEffect(() => {
    const previous = prevTurnCountRef.current;
    prevTurnCountRef.current = turns.length;
    if (turns.length > previous && !atBottom) setNewCount((value) => value + turns.length - previous);
  }, [turns.length, atBottom]);

  /**
   * 默认定位分两支：大窗/无审批保持「滚到底」；小窗有待审批时把审批卡顶部对齐视口顶部，
   * 否则标题/操作标题会被滚出视口，只剩允许/拒绝按钮（WB-06）。
   * 短视口分支不依赖 atBottom，避免用户手动滚动时被拉回；但消息/审批数变化会重新对齐，
   * 因为详情回填时消息数是分两次到位的。
   */
  usePaneEffect(() => {
    if (pendingApproval && approvalsViewportTooShort()) return;
    const node = scrollRef.current;
    if (node && atBottom) node.scrollTop = node.scrollHeight;
  }, [turns.length, approvals.length, atBottom, pendingApproval, activeSession.id, firstApprovalKey]);

  usePaneEffect(() => {
    if (!pendingApproval || !approvalsViewportTooShort()) return;
    setAtBottom(false);
    // 详情回填与消息高度计算分多帧完成；连续几帧把审批卡拉到视口顶部，
    // 避免先对齐后又被新增消息顶下去（800×600 实测过这个竞态）。
    if (typeof requestAnimationFrame !== 'function') {
      alignApprovalsTop();
      return;
    }
    let frame = 0;
    let tries = 0;
    const settle = (): void => {
      const node = scrollRef.current;
      const anchor = approvalsAnchorRef.current;
      if (!node || !anchor) return;
      const card = anchor.querySelector<HTMLElement>('.wb-approval-card') ?? anchor;
      if (typeof card.getBoundingClientRect !== 'function') return;
      const delta = card.getBoundingClientRect().top - node.getBoundingClientRect().top;
      if (Math.abs(delta) > 8 && tries < 12) {
        node.scrollTop = Math.max(0, node.scrollTop + delta);
        tries += 1;
        frame = requestAnimationFrame(settle);
      }
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [turns.length, approvals.length, pendingApproval, activeSession.id, firstApprovalKey]);

  /**
   * REG-04：窗口从大缩到 800×600 时，审批卡不会因 turns/approvals 数组变化重新对齐，
   * 可能被 composer 截断。观察对话滚动区尺寸，仅在「有待审批 && 视口过短」时重跑
   * alignApprovalsTop()；大窗/无审批保持原行为，不改变滚动位置。
   */
  usePaneEffect(() => {
    if (!pendingApproval) return undefined;
    const node = scrollRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (!pendingApproval || !approvalsViewportTooShort()) return;
      setAtBottom(false);
      if (typeof requestAnimationFrame !== 'function') {
        alignApprovalsTop();
        return;
      }
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => alignApprovalsTop());
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    };
  }, [pendingApproval, activeSession.id, firstApprovalKey]);

  function handleScroll(event: React.UIEvent<HTMLDivElement>): void {
    const node = event.currentTarget;
    const bottom = node.scrollHeight - node.scrollTop - node.clientHeight <= 32;
    setAtBottom(bottom);
    if (bottom) setNewCount(0);
  }

  function jumpToLatest(): void {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
    setAtBottom(true);
    setNewCount(0);
  }

  /** 小视口判据：审批卡自身高度已接近/超过对话区可视高度时，滚到底必然把标题顶出视口。 */
  function approvalsViewportTooShort(): boolean {
    const node = scrollRef.current;
    const anchor = approvalsAnchorRef.current;
    // 主判据：对话区可视高度不足 320px（800×600 档实测 245px）时审批卡与 composer
    // 无法同屏，「滚到底」会把标题/操作标题顶出视口。大窗保持原行为。
    // 不用 window.innerHeight：真机 BrowserWindow 内容尺寸与渲染窗口高度不一致。
    if (node && node.clientHeight > 0 && node.clientHeight < 320) return true;
    if (!node || !anchor || typeof anchor.getBoundingClientRect !== 'function') return false;
    const card = anchor.querySelector<HTMLElement>('.wb-approval-card') ?? anchor;
    const height = typeof card.getBoundingClientRect === 'function' ? card.getBoundingClientRect().height : 0;
    return node.clientHeight > 0 && height + 24 > node.clientHeight;
  }

  /** 把审批卡顶部对齐对话区顶部（视口内），只改几何属性，不引入主题令牌。 */
  function alignApprovalsTop(): void {
    const node = scrollRef.current;
    const anchor = approvalsAnchorRef.current;
    if (!node || !anchor || typeof anchor.getBoundingClientRect !== 'function') return;
    const card = anchor.querySelector<HTMLElement>('.wb-approval-card') ?? anchor;
    const cardTop = typeof card.getBoundingClientRect === 'function' ? card.getBoundingClientRect().top : 0;
    const nodeTop = typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect().top : 0;
    node.scrollTop = Math.max(0, node.scrollTop + (cardTop - nodeTop));
  }

  function jumpToApprovals(): void {
    const anchor = approvalsAnchorRef.current;
    if (!anchor) return;
    if (approvalsViewportTooShort()) alignApprovalsTop();
    else anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
    anchor.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
  }

  function injectedStatusOf(path: string): { label: string; detail: string } {
    const file = injected.files.find((entry) => entry.path === path);
    if (!file) return { label: tCtx('ctx.files.reading'), detail: '' };
    if (file.failed) return { label: tCtx('ctx.files.failed'), detail: file.error ?? '' };
    if (file.omitted) return { label: tCtx('ctx.files.omitted'), detail: '' };
    return { label: tCtx('ctx.files.ready'), detail: file.truncated ? tCtx('ctx.files.truncated') : '' };
  }

  function scopeText(scope: string): string {
    return scope === 'session'
      ? lt('localWb2.approval.session')
      : scope === 'workspace' ? lt('localWb2.approval.workspace') : lt('localWb2.approval.once');
  }

  function handleDecide(key: string, decision: 'grant' | 'deny', extras?: DecisionExtras): void {
    const item = approvals.find((entry) => entry.key === key);
    onDecide(key, decision, extras);
    if (item) {
      setReceipt({ decision, scope: extras?.scope ?? item.scope ?? 'once', at: new Date().toISOString(), title: item.title });
      setApprovalCursor(0);
    }
  }

  async function handleFork(stepId: string): Promise<void> {
    if (!stepId || forkBusy || !forkBridgeOk) return;
    setForkBusy(true);
    setForkStepId(stepId);
    setForkError(null);
    try {
      await api.forkSession({ id: activeSession.id, targetStepId: stepId });
    } catch (err) {
      setForkError(ipcErrorMessage(err) || tSession('localWb3.fork.failed'));
    } finally {
      setForkBusy(false);
    }
  }

  async function handleCopyConclusion(): Promise<void> {
    if (!conclusionStep) return;
    if (!copyBridgeReady) {
      setCopyFeedback({ tone: 'error', text: tDiag('diag.result.copyUnavailable') });
      return;
    }
    setCopyFeedback(null);
    const result = await api.copyConclusionText(conclusionCopyText(conclusionStep, activeSession.error));
    setCopyFeedback(result.ok
      ? { tone: 'ok', text: tDiag('diag.result.copyOk') }
      : { tone: 'error', text: `${tDiag('diag.result.copyFail')}${result.error ? `：${result.error}` : ''}` });
  }

  async function runRewind(scope: RewindScope): Promise<void> {
    const payload = rewindRequestOf(activeSession.id, rewindTarget, scope);
    if (!payload || rewindBusy || !rewindBridgeOk) return;
    setRewindBusy(true);
    setRewindResult(null);
    const result = await callRewindToCheckpoint(payload);
    setRewindBusy(false);
    setRewindTarget(null);
    setRewindResult(result);
    if (result.ok && result.sessionId) onRewindComplete?.(result);
  }

  return (
    <div className="wb-conversation-wrap">
      <header className="wb-session-head" data-testid="wb-session-head">
        <div className="wb-session-head-main">
          <StatusChip status={activeSession.status} text={t(`localWb.status.${activeSession.status}`)} />
          <strong className="wb-session-title" title={activeSession.title || activeSession.goal}>
            {activeSession.title || activeSession.goal}
          </strong>
        </div>
        <div className="wb-session-head-actions">
          {relaunchable && !failureCard ? (
            <button type="button" className="btn btn-xs btn-outline" data-testid="timeline-relaunch" onClick={onRelaunch}>
              <Icon name="refresh" className="icon-xs" />
              {lt('localWb2.relaunch.button')}
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-xs btn-outline"
            data-testid="wb-inspector-toggle"
            aria-label={lt('localWb4.action.details')}
            onClick={onToggleInspector}
          >
            <Icon name="eye" className="icon-xs" />
            {lt('localWb4.action.details')}
          </button>
        </div>
      </header>

      <div className="wb-conversation-scroll" ref={scrollRef} onScroll={handleScroll}>
        <div className="wb-conversation" data-testid="wb-conversation">
          {queueHint ? (
            <div className="wb-hint wb-hint-pending wb-queue-hint" data-testid="wb-queue-hint" role="status" aria-live="polite">
              <Icon name="clock" className="icon-xs" />
              <span>{t(`localWb.status.${activeSession.status}`)} · {queueHint.text}</span>
            </div>
          ) : null}
          {error ? (
            recoveryPlan ? (
              <ConversationNotice
                tone="error"
                title={error}
                description={recoveryPlan.hint ? lt(ACTION_ERROR_HINT_KEY[recoveryPlan.hint]) : undefined}
                testId="wb-action-error"
                actions={[
                  ...recoveryPlan.actions.map((kind) => kind === 'retry'
                    ? {
                      label: lt('localWb4.action.retry'),
                      testId: 'wb-action-error-retry',
                      onClick: () => actionErrorSnapshot?.retry?.(),
                    }
                    : {
                      label: lt('localWb4.action.openConfig'),
                      testId: 'wb-action-error-config',
                      onClick: onOpenConfig,
                    }),
                  {
                    label: t('localWb.action.dismiss'),
                    testId: 'wb-action-error-dismiss',
                    onClick: onDismissError,
                  },
                ]}
              />
            ) : (
              <ConversationNotice
                tone="error"
                title={error}
                ctaLabel={t('localWb.action.dismiss')}
                onCta={onDismissError}
              />
            )
          ) : null}
          {detailError ? (
            <ConversationNotice
              tone="warn"
              title={lt('localWb4.notice.detail')}
              description={detailError}
              ctaLabel={t('localWb.action.retry')}
              onCta={onRetryDetail}
            />
          ) : null}

          {failureCard ? (
            <ConversationNotice
              tone="error"
              title={lt('localWb4.notice.failed')}
              description={failureRootCauseExcerpt(failureCard.hint) || tDiag(failureCard.hintKey)}
              technical={[
                `${tDiag(failureCard.stageKey)} · ${tDiag('diag.failure.steps', failureCard.stepCount)}`,
                `${tDiag('diag.failure.root')}：${failureCard.rootCause ? redactResultText(failureCard.rootCause, 600) : '—'}`,
              ].filter(Boolean).join('\n')}
              ctaLabel={failureCard.cta
                ? tDiag(failureCard.cta === 'config' ? 'diag.failure.gotoConfig' : 'diag.failure.relaunch')
                : undefined}
              onCta={failureCard.cta
                ? (failureCard.cta === 'config' ? onOpenConfig : onRelaunch)
                : undefined}
              testId="failure-card"
            />
          ) : stall ? (
            <ConversationNotice
              tone="warn"
              title={lt('localWb4.notice.stalled')}
              description={tDiag('diag.stall.hint', stall.minutes)}
              ctaLabel={tDiag('diag.stall.cancel')}
              onCta={onCancel}
              testId="stall-card"
            />
          ) : notice === 'interrupted' ? (
            <ConversationNotice tone="warn" title={lt('localWb2.recovery.interrupted')} />
          ) : null}
          {forkError ? (
            <ConversationNotice
              tone="error"
              title={forkError}
              testId="wb-fork-error"
              actions={[
                ...(forkStepId ? [{
                  label: lt('localWb4.action.retry'),
                  testId: 'wb-fork-error-retry',
                  onClick: () => { void handleFork(forkStepId); },
                }] : []),
                {
                  label: t('localWb.action.dismiss'),
                  testId: 'wb-fork-error-dismiss',
                  onClick: () => setForkError(null),
                },
              ]}
            />
          ) : null}
          <RewindFeedback result={rewindResult} />

          {turns.map(({ role, step }) => (
            <ConversationMessage
              key={`turn-${step.seq}-${step.timestamp}`}
              role={role}
              text={step.summary}
              detail={step.detail}
              time={step.timestamp}
            />
          ))}

          {/* 结果 action row：完成态固定给「查看产物 / 复制结论」，两个按钮都有真实桥回调。 */}
          {resultActionsVisible ? (
            <div
              className="wb-hint wb-result-actions"
              data-testid="wb-result-actions"
              role="group"
              aria-label={tDiag('diag.result.aria')}
            >
              <button
                type="button"
                className="btn btn-xs btn-outline"
                data-testid="wb-result-view-artifacts"
                onClick={onToggleInspector}
              >
                <Icon name="eye" className="icon-xs" />
                {tDiag('diag.result.viewArtifacts')}
              </button>
              <button
                type="button"
                className="btn btn-xs btn-outline"
                data-testid="wb-result-copy"
                disabled={!copyBridgeReady || !conclusionStep}
                onClick={() => void handleCopyConclusion()}
              >
                <Icon name="doc" className="icon-xs" />
                {tDiag('diag.result.copy')}
              </button>
              {copyFeedback ? (
                <span
                  className={`wb-feedback is-${copyFeedback.tone}`}
                  role={copyFeedback.tone === 'error' ? 'alert' : 'status'}
                  data-testid="wb-result-copy-feedback"
                >{copyFeedback.text}</span>
              ) : null}
            </div>
          ) : null}

          {/* WB-05：有文件改动时直接在最后一条消息下方给轻量入口，不必先展开执行过程。 */}
          {changedPaths.length > 0 ? (
            <div className="wb-hint wb-changes-entry" data-testid="wb-changes-entry" role="group" aria-label={tRevert('revert.summary.title')}>
              <span>{tRevert('change.entry.count', changedPaths.length)}</span>
              <button type="button" className="btn btn-xs btn-ghost" data-testid="wb-changes-view" onClick={() => setExecutionOpen(true)}>
                {tRevert('change.entry.view')}
              </button>
              {canUndoHere && rewindPoint ? (
                <button
                  type="button"
                  className="btn btn-xs btn-outline"
                  data-testid="wb-changes-undo"
                  onClick={() => { setRewindResult(null); setRewindTarget(rewindPoint); }}
                >
                  {tRevert('rewind.button')}
                </button>
              ) : (
                <span title={undoDisabledReason}>{undoDisabledReason}</span>
              )}
            </div>
          ) : null}

          {/* 顺序契约：会话头 → 对话消息 → 审批主卡 → 执行过程折叠 → composer。
              审批卡移到对话消息之后；data-testid 保持不变供 Inspector 跳转与 e2e 定位。 */}
          <div
            className="wb-approvals-anchor"
            data-testid="timeline-approvals"
            ref={approvalsAnchorRef}
            role="region"
            aria-label={lt('localWb4.aria.approvals')}
            tabIndex={-1}
          >
            {primaryApproval ? (
              <ConversationApprovalCard item={primaryApproval} actingKey={actingKey} onDecide={handleDecide} />
            ) : null}
            {pendingItems.length > 1 ? (
              <div className="wb-approval-queue" role="status">
                <span>{lt('localWb4.approval.queue', pendingItems.length - 1)} · {pendingItems[(approvalCursor + 1) % pendingItems.length]?.title}</span>
                <button type="button" className="btn btn-xs btn-outline" onClick={() => setApprovalCursor((v) => v + 1)}>
                  {lt('localWb4.approval.queueNext')}
                </button>
              </div>
            ) : null}
            {receipt && !pendingApproval ? (
              <div className="wb-approval-receipt" role="status">
                {lt('localWb4.approval.receipt', scopeText(receipt.scope), formatClock(receipt.at))} · {receipt.title}
              </div>
            ) : null}
          </div>

          {workingStage ? (
            <div
              className="wb-msg is-working"
              data-testid="wb-working"
              data-stage={workingStage.kind}
              role="status"
              aria-live="polite"
              aria-atomic="false"
            >
              <span className="wb-working-dots" aria-hidden="true"><i /><i /><i /></span>
              <span className="wb-working-stage">{tDiag(workingStage.labelKey)}</span>
              {stagedElapsed ? (
                <span className="wb-working-elapsed" aria-hidden="true"> · {stagedElapsed}</span>
              ) : null}
            </div>
          ) : null}

          <details className="wb-execution" data-testid="wb-execution-details" open={executionOpen}>
            <summary
              className="wb-execution-toggle"
              onClick={(e) => {
                e.preventDefault();
                setExecutionOpen((v) => !v);
              }}
            >
              <Icon name="expand" className="icon-xs" />
              <span>{executionOpen ? lt('localWb4.execution.hide') : lt('localWb4.execution.view', steps.length)}</span>
            </summary>
            <div className="wb-execution-list">
              {steps.length === 0 ? (
                <p className="wb-hint">{t('localWb.timeline.empty')}</p>
              ) : (
                steps.map((step) => (
                  <div className="wb-execution-step" key={step.stepId ?? `${step.seq}-${step.timestamp}`} data-step-id={step.stepId ?? ''}>
                    <StepRow
                      step={step}
                      texts={t as CfgText}
                      sessionId={activeSession.id}
                      actions={(
                        <StepActionMenu
                          step={step}
                          sessionId={activeSession.id}
                          forkReady={forkBridgeOk}
                          forkBusy={forkBusy}
                          rewindReady={rewindBridgeOk}
                          rewindBusy={rewindBusy}
                          onFork={(stepId) => { void handleFork(stepId); }}
                          onRewind={(checkpoint) => { setRewindResult(null); setRewindTarget(checkpoint); }}
                        />
                      )}
                    />
                  </div>
                ))
              )}
            </div>
          </details>
        </div>
      </div>

      {!atBottom && newCount > 0 ? (
        <button type="button" className="wb-jump-latest" onClick={jumpToLatest}>
          {lt('localWb4.conversation.backToLatest')} · {lt('localWb4.conversation.newMessages', newCount)}
        </button>
      ) : null}

      <footer className="wb-composer" aria-busy={busy}>
        {selectedPaths.length > 0 ? (
          <div className="wb-composer-files">
            {selectedPaths.map((path) => {
              const status = injectedStatusOf(path);
              return (
                <button
                  key={path}
                  type="button"
                  className="wb-file-chip"
                  title={path}
                  aria-label={`${lt('localWb2.files.remove')}：${path}`}
                  onClick={() => onRemoveFile(path)}
                >
                  <Icon name="doc" className="icon-xs" />
                  <span>{path}</span>
                  <span className="wb-file-chip-status" title={status.detail || undefined}>{status.label}</span>
                  <span aria-hidden="true">×</span>
                </button>
              );
            })}
          </div>
        ) : null}
        <textarea
          className="wb-composer-input"
          rows={2}
          value={message}
          placeholder={t('localWb.composer.placeholder')}
          disabled={!activeSession || busy}
          aria-label={lt('localWb4.composer.label')}
          onChange={(e) => onMessageChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              onSend();
            }
          }}
        />
        <div className="wb-composer-actions">
          <span className="wb-hint" role="status" aria-live="polite">
            {pendingApproval ? (
              <span className="wb-hint-pending">
                {t('localWb.composer.awaitingApproval')}
                <button type="button" className="btn btn-xs btn-outline" onClick={jumpToApprovals}>{lt('localWb4.composer.jumpApproval')}</button>
              </span>
            ) : lt('localWb4.composer.hint')}
          </span>
          <div style={{ position: 'relative' }}>
            <button
              ref={addFileRef}
              type="button"
              className="btn btn-xs btn-ghost"
              data-testid="wb-add-file"
              aria-haspopup="dialog"
              aria-expanded={filePickerOpen}
              onClick={() => {
                const next = !filePickerOpen;
                setFilePickerOpen(next);
                if (next) fileBridge?.refreshFiles();
              }}
            >
              <Icon name="doc" className="icon-xs" />
              {lt('localWb2.files.add')}
            </button>
            {filePickerOpen ? (
              <div
                ref={filePickerRef}
                className="localwb-step-action-popover wb-file-picker"
                data-testid="wb-file-picker"
                role="dialog"
                aria-modal="true"
                aria-label={lt('localWb2.files.title')}
                onKeyDown={filePickerFocus.onKeyDown}
                style={{ top: 'auto', bottom: 'calc(100% + 8px)', right: 'auto', left: 0, width: 'min(320px, 88vw)' }}
              >
                <div className="wb-inspector-head">
                  <strong>{lt('localWb2.files.title')}</strong>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    aria-label={lt('localWb2.files.closePicker')}
                    onClick={() => setFilePickerOpen(false)}
                  >
                    <Icon name="close" className="icon-xs" />
                  </button>
                </div>
                {fileBridge?.filesError ? <p className="wb-alert is-error" role="alert">{fileBridge.filesError}</p> : null}
                {fileBridge?.filesLoading ? <p className="wb-hint">{lt('localWb2.files.loading')}</p> : null}
                {fileBridge && !fileBridge.filesError && !fileBridge.filesLoading && fileBridge.workspaceFiles.length === 0 ? (
                  <p className="wb-state-card is-inline">{lt('localWb2.files.empty')}</p>
                ) : null}
                <div className="wb-file-tree">
                  {(fileBridge?.workspaceFiles ?? []).map((entry) => (
                    <div className="wb-file-item" key={entry.path}>
                      <input
                        type="checkbox"
                        checked={(fileBridge?.selectedPaths ?? []).includes(entry.path)}
                        aria-label={entry.path}
                        onChange={() => fileBridge?.toggleFile(entry.path)}
                      />
                      <span className="wb-file-name" title={entry.path}>{entry.path}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
          <button type="button" className="btn btn-sm btn-primary" disabled={!canSend || busy} aria-busy={busy} onClick={onSend}>
            <Icon name="arrow-up" className="icon-xs" />
            {busy ? lt('localWb2.action.sending') : lt('localWb.action.send')}
          </button>
          {isTerminalStatus(activeSession.status) ? null : (
            <button type="button" className="btn btn-sm btn-outline" disabled={!canCancel} onClick={onCancel}>
              {lt('localWb.action.cancel')}
            </button>
          )}
        </div>
      </footer>

      {rewindTarget ? (
        <RewindScopePicker
          checkpoint={rewindTarget}
          bridgeReady={rewindBridgeOk}
          busy={rewindBusy}
          onConfirm={(scope) => { void runRewind(scope); }}
          onCancel={() => setRewindTarget(null)}
        />
      ) : null}
    </div>
  );
}
