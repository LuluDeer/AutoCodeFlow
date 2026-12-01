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
  failureCardOf,
  formatClock,
  isActiveStatus,
  recoveryNotice,
  redactResultText,
  stallHintOf,
} from '../view-model';
import {
  StatusChip,
  StepRow,
  StepActionMenu,
  RewindScopePicker,
  RewindFeedback,
  rewindRequestOf,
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
import { lt } from '../texts';
import { tSession } from '../texts-session';
import { tDiag } from '../texts-diag';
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
  const [rewindTarget, setRewindTarget] = useState<RewindCheckpoint | null>(null);
  const [rewindBusy, setRewindBusy] = useState(false);
  const [rewindResult, setRewindResult] = useState<RewindResult | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [newCount, setNewCount] = useState(0);
  const [approvalCursor, setApprovalCursor] = useState(0);
  const [receipt, setReceipt] = useState<{ decision: 'grant' | 'deny'; scope: string; at: string; title: string } | null>(null);
  const scrollRef = usePaneRef<HTMLDivElement | null>(null);
  const approvalsAnchorRef = usePaneRef<HTMLDivElement | null>(null);
  const prevTurnCountRef = usePaneRef(0);

  const forkBridgeOk = api.hasForkBridge();
  const rewindBridgeOk = hasRewindBridge();
  const turns = conversationTurns(activeSession);
  const pendingItems = approvals.filter((item) => item.status === 'pending');
  const pendingApproval = pendingItems.length > 0;
  const primaryApproval = pendingItems.length > 0
    ? pendingItems[approvalCursor % pendingItems.length]
    : null;
  const active = isActiveStatus(activeSession.status);
  const failureCard = failureCardOf(activeSession);
  const stall = stallHintOf(activeSession);
  const notice = recoveryNotice(activeSession);
  const relaunchable = canRelaunch(activeSession) && !busy;

  usePaneEffect(() => {
    setExecutionOpen(false);
    setForkError(null);
    setRewindResult(null);
    setRewindTarget(null);
    setApprovalCursor(0);
    setReceipt(null);
    setAtBottom(true);
    setNewCount(0);
    prevTurnCountRef.current = 0;
  }, [activeSession.id]);

  usePaneEffect(() => {
    const previous = prevTurnCountRef.current;
    prevTurnCountRef.current = turns.length;
    if (turns.length > previous && !atBottom) setNewCount((value) => value + turns.length - previous);
  }, [turns.length, atBottom]);

  usePaneEffect(() => {
    if (atBottom && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [turns.length, approvals.length, atBottom]);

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

  function jumpToApprovals(): void {
    const anchor = approvalsAnchorRef.current;
    if (!anchor) return;
    anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
    anchor.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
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
    setForkError(null);
    try {
      await api.forkSession({ id: activeSession.id, targetStepId: stepId });
    } catch (err) {
      setForkError(ipcErrorMessage(err) || tSession('localWb3.fork.failed'));
    } finally {
      setForkBusy(false);
    }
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
          {relaunchable ? (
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
          {error ? (
            <ConversationNotice
              tone="error"
              title={error}
              ctaLabel={t('localWb.action.dismiss')}
              onCta={onDismissError}
            />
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
              description={tDiag(failureCard.hintKey)}
              technical={[
                `${tDiag(failureCard.stageKey)} · ${tDiag('diag.failure.root')}：${failureCard.rootCause}`,
                activeSession.error
                  ? `${tDiag('diag.failure.original')}：${redactResultText(activeSession.error, 600)}`
                  : '',
              ].filter(Boolean).join('\n')}
              ctaLabel={tDiag(failureCard.cta === 'config' ? 'diag.failure.gotoConfig' : 'diag.failure.relaunch')}
              onCta={failureCard.cta === 'config' ? onOpenConfig : onRelaunch}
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
          {forkError ? <ConversationNotice tone="error" title={forkError} /> : null}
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

          {active && !pendingApproval ? (
            <div className="wb-msg is-working" role="status" aria-live="polite">
              <span className="wb-working-dots" aria-hidden="true"><i /><i /><i /></span>
              <span>{lt('localWb4.conversation.working')}</span>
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
            {selectedPaths.map((path) => (
              <button key={path} type="button" className="wb-file-chip" title={path} onClick={() => onRemoveFile(path)}>
                <Icon name="doc" className="icon-xs" />
                <span>{path}</span>
                <span aria-hidden="true">×</span>
              </button>
            ))}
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
          <button type="button" className="btn btn-sm btn-primary" disabled={!canSend || busy} aria-busy={busy} onClick={onSend}>
            <Icon name="arrow-up" className="icon-xs" />
            {busy ? lt('localWb2.action.sending') : lt('localWb.action.send')}
          </button>
          <button type="button" className="btn btn-sm btn-outline" disabled={!canCancel} onClick={onCancel}>
            {lt('localWb.action.cancel')}
          </button>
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
