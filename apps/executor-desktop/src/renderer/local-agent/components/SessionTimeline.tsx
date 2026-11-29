/**
 * 中间时间线：步骤列表 + 审批 pending 卡片 + 发送/取消消息输入。
 * 从 LocalWorkbench.tsx 原样拆出，DOM/CSS/i18n 行为不变；状态与回调全部显式 props。
 */
import React, { useState } from 'react';
import Icon from '../../components/Icon';
import * as api from '../api';
import { ipcErrorMessage } from '../../ipc-error';
import type { LocalApproval, LocalSession, LocalStep } from '../types';
import { canRelaunch, failureCardOf, recoveryNotice, stallHintOf } from '../view-model';
import {
  t, ApprovalList, StepRow, StatusChip, StepActionMenu,
  RewindScopePicker, RewindFeedback,
  rewindRequestOf,
  type CfgText, type Decision, type DecisionExtras, type RewindCheckpoint,
} from './shared';
import {
  callRewindToCheckpoint, hasRewindBridge,
  type RewindResult, type RewindScope,
} from '../rewind-bridge';
import { lt } from '../texts';
import { tSession } from '../texts-session';
import { tDiag } from '../texts-diag';

export interface FirstRunGuide {
  providerDone: boolean;
  workspaceDone: boolean;
  execDone: boolean;
  goalDone: boolean;
}

export interface SessionTimelineProps {
  activeSession: LocalSession | null;
  /** 空态文案取决于是否已有会话：sessions.length === 0 ? noSessions : noDetail。 */
  sessionsCount: number;
  /** 无可用模型时空态展示「去配置」按钮。 */
  modelsCount: number;
  /** 首次打开且无会话：分步引导卡（每步可点击执行）。 */
  guide: FirstRunGuide;
  guideGoal: string;
  onGuideGoalChange: (value: string) => void;
  onGuideAction: (step: 1 | 2 | 3 | 4) => void;
  onGuideCreate: () => void;
  steps: LocalStep[];
  approvals: LocalApproval[];
  detailError: string | null;
  message: string;
  busy: boolean;
  actingKey: string | null;
  expanded: boolean;
  canSend: boolean;
  canCancel: boolean;
  /** composer 已选工作区文件（勾选来自 Inspector）。 */
  selectedPaths: string[];
  onToggleExpanded: () => void;
  onRetryDetail: () => void;
  onDecide: (key: string, decision: Decision, extras?: DecisionExtras) => void;
  onMessageChange: (value: string) => void;
  onRemoveFile: (path: string) => void;
  onSend: () => void;
  onCancel: () => void;
  onOpenConfig: () => void;
  /** 终态会话「重新发起」：复用 sendMessage 开新轮，成功后由页面刷新。 */
  onRelaunch: () => void;
  /**
   * checkpoint 回退成功且产生新会话（both/conversation）时的接线点：
   * lead 在此刷新会话列表并选中 result.sessionId。不传时本组件仍原位显示结果。
   */
  onRewindComplete?: (result: RewindResult) => void;
}

export default function SessionTimeline({
  activeSession,
  sessionsCount,
  modelsCount,
  steps,
  approvals,
  detailError,
  message,
  busy,
  actingKey,
  expanded,
  canSend,
  canCancel,
  selectedPaths,
  onToggleExpanded,
  onRetryDetail,
  onDecide,
  onMessageChange,
  onRemoveFile,
  onSend,
  onCancel,
  onOpenConfig,
  onRelaunch,
  onRewindComplete,
}: SessionTimelineProps): React.JSX.Element {
  const [forkBusy, setForkBusy] = useState(false);
  const [forkError, setForkError] = useState<string | null>(null);
  const [rewindTarget, setRewindTarget] = useState<RewindCheckpoint | null>(null);
  const [rewindBusy, setRewindBusy] = useState(false);
  const [rewindResult, setRewindResult] = useState<RewindResult | null>(null);
  const forkBridgeOk = api.hasForkBridge();
  const rewindBridgeOk = hasRewindBridge();
  const notice = recoveryNotice(activeSession);
  const failureCard = failureCardOf(activeSession);
  const stall = stallHintOf(activeSession);
  const relaunchable = canRelaunch(activeSession) && !busy;

  /** 分支重试：service 端已自动起跑；列表刷新/选中新会话由 localAgent 事件订阅完成。 */
  async function handleFork(stepId: string): Promise<void> {
    const id = activeSession?.id;
    if (!id || !stepId || forkBusy || !forkBridgeOk) return;
    setForkBusy(true);
    setForkError(null);
    try {
      await api.forkSession({ id, targetStepId: stepId });
    } catch (err) {
      setForkError(ipcErrorMessage(err) || tSession('localWb3.fork.failed'));
    } finally {
      setForkBusy(false);
    }
  }

  /** checkpoint 回退：scope 弹层确认后才发 IPC；失败结果（含 failed[]）原位上屏。 */
  async function runRewind(scope: RewindScope): Promise<void> {
    const payload = rewindRequestOf(activeSession?.id, rewindTarget, scope);
    if (!payload || rewindBusy || !rewindBridgeOk) return;
    setRewindBusy(true);
    setRewindResult(null);
    const result = await callRewindToCheckpoint(payload);
    setRewindBusy(false);
    setRewindTarget(null);
    setRewindResult(result);
    // 会话型回退产生新会话：交给 lead 刷新列表并选中；workspace 只保留原位反馈。
    if (result.ok && result.sessionId) onRewindComplete?.(result);
  }

  return (
    <main className="localwb-center" data-testid="wb-timeline" aria-label={t('localWb.timeline.title')}>
      {!activeSession ? (
        sessionsCount === 0 ? (
          <section
            className="localwb-empty is-guide"
            data-testid="first-run-guide"
            aria-label={tSession('localWb3.guide.title')}
          >
            {/* ONE-LINE-START：原 4 步大卡 + 第二输入框已删除；唯一输入框在
                SessionRail，四步状态收敛为它下方一行（first-run-inline-guide）。
                E2E 锚点 first-run-guide 保留，但不再占首屏。 */}
            <p>{tSession('localWb3.guide.ready')}</p>
            <p>{tSession('localWb3.wizard.offlineHint')}</p>
          </section>
        ) : (
          <div className="localwb-empty is-center">
            <Icon name="bot" className="localwb-empty-icon" />
            <p>{t('localWb.empty.noDetail')}</p>
            {modelsCount === 0 ? (
              <button type="button" className="btn btn-sm btn-primary" onClick={onOpenConfig}>
                {t('localWb.empty.gotoConfig')}
              </button>
            ) : null}
          </div>
        )
      ) : (
        <>
          <div className="localwb-timeline-head">
            <div className="localwb-timeline-heading">
              <StatusChip status={activeSession.status} text={t(`localWb.status.${activeSession.status}`)} />
              <strong>{activeSession.title || activeSession.goal}</strong>
              <span className="localwb-timeline-count">{t('localWb.timeline.steps', steps.length)}</span>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-outline"
              aria-expanded={expanded}
              onClick={onToggleExpanded}
            >
              {expanded ? t('localWb.timeline.collapse') : t('localWb.timeline.expand')}
            </button>
            {relaunchable ? (
              <button
                type="button"
                className="btn btn-sm btn-outline"
                data-testid="timeline-relaunch"
                onClick={onRelaunch}
              >
                {lt('localWb2.relaunch.button')}
              </button>
            ) : null}
          </div>

          {failureCard ? (
            /* UX 走查 2026-11-29：原 flex 横排把「已做 N 步 / 可重试」等标签挤成
               竖排断行；改为标题行 + 自适应定义网格 + 整行根因，窄窗不再挤压。 */
            <section className="localwb-alert is-error localwb-failure" data-testid="failure-card" role="alert">
              <div className="localwb-failure-head">
                <strong>{tDiag('diag.failure.title')}</strong>
                <button
                  type="button"
                  className="btn btn-sm btn-outline"
                  data-testid="failure-cta"
                  onClick={failureCard.cta === 'config' ? onOpenConfig : onRelaunch}
                >
                  {tDiag(failureCard.cta === 'config' ? 'diag.failure.gotoConfig' : 'diag.failure.relaunch')}
                </button>
              </div>
              <dl className="localwb-failure-grid">
                <div>
                  <dt>{tDiag('diag.failure.stage')}</dt>
                  <dd>{tDiag(failureCard.stageKey)}</dd>
                </div>
                <div>
                  <dt>{tDiag('diag.failure.step')}</dt>
                  <dd>
                    {failureCard.stepSeq
                      ? tDiag('diag.failure.stepValue', failureCard.stepSeq)
                      : tDiag('diag.failure.noStep')}
                  </dd>
                </div>
                <div><dd>{tDiag('diag.failure.steps', failureCard.stepCount)}</dd></div>
                <div>
                  <dd>
                    {failureCard.retryable
                      ? tDiag('diag.failure.retryable')
                      : tDiag('diag.failure.notRetryable')}
                  </dd>
                </div>
              </dl>
              <div className="localwb-failure-root" title={tDiag(failureCard.hintKey)}>
                {tDiag('diag.failure.root')}：{failureCard.rootCause}
              </div>
            </section>
          ) : null}
          {stall ? (
            <section className="localwb-alert is-warn" data-testid="stall-card" role="alert">
              <strong>{tDiag('diag.stall.title')}</strong>
              <span>{tDiag('diag.stall.hint', stall.minutes)}</span>
              <button
                type="button"
                className="btn btn-sm btn-outline"
                data-testid="stall-cancel"
                onClick={onCancel}
              >
                {tDiag('diag.stall.cancel')}
              </button>
            </section>
          ) : null}

          {detailError ? (
            <div className="localwb-alert is-error" role="alert">
              <span>{detailError}</span>
              <button type="button" className="btn btn-sm btn-outline" onClick={onRetryDetail}>
                {t('localWb.action.retry')}
              </button>
            </div>
          ) : null}
          {activeSession.error && activeSession.status !== 'cancelled'
            && !(failureCard && failureCard.rootCause === activeSession.error.trim().slice(0, 200)) ? (
            <div className="localwb-alert is-error" role="alert">{activeSession.error}</div>
          ) : null}
          {activeSession.status === 'cancelled' ? (
            <div className="localwb-alert is-muted" data-testid="cancelled-notice" role="status">
              {t('localWb.status.cancelled')} · {activeSession.error || '用户取消'}
            </div>
          ) : null}
          {notice === 'interrupted' ? (
            <div className="localwb-alert is-error" data-testid="recovery-notice" role="alert">
              <span>{lt('localWb2.recovery.interrupted')}</span>
            </div>
          ) : null}
          {forkError ? (
            <div className="localwb-alert is-error" role="alert">{forkError}</div>
          ) : null}

          {/* 审批唯一入口：Inspector 只保留计数镜像，不在两处渲染可执行卡片。 */}
          <div data-testid="timeline-approvals">
            <ApprovalList items={approvals} actingKey={actingKey} onDecide={onDecide} />
          </div>
          <RewindFeedback result={rewindResult} />

          <div className="localwb-timeline">
            {steps.length === 0 ? (
              <div className="localwb-empty">{t('localWb.timeline.empty')}</div>
            ) : expanded ? (
              steps.map((step) => (
                <div
                  className="localwb-step-item"
                  data-step-id={step.stepId ?? ''}
                  key={step.stepId ?? `${step.seq}-${step.timestamp}`}
                >
                  <StepRow
                    step={step}
                    texts={t as CfgText}
                    sessionId={activeSession?.id}
                    actions={(
                      /* 三按钮收敛为一个行内入口；scope 在选择「回退到此处」后才展开。
                         UX 走查 2026-11-29：菜单从卡片外的孤行移入卡片头右侧。 */
                      <StepActionMenu
                        step={step}
                        sessionId={activeSession?.id}
                        forkReady={forkBridgeOk}
                        forkBusy={forkBusy}
                        rewindReady={rewindBridgeOk}
                        rewindBusy={rewindBusy}
                        onFork={(stepId) => { void handleFork(stepId); }}
                        onRewind={(checkpoint) => {
                          setRewindResult(null);
                          setRewindTarget(checkpoint);
                        }}
                      />
                    )}
                  />
                </div>
              ))
            ) : null}
          </div>

          <footer className="localwb-composer">
            {selectedPaths.length > 0 ? (
              <div className="localwb-composer-files">
                <span>{lt('localWb2.files.selected')}</span>
                {selectedPaths.map((path) => (
                  <button
                    key={path}
                    type="button"
                    className="localwb-file-chip"
                    title={lt('localWb2.files.remove')}
                    aria-label={`${lt('localWb2.files.remove')}: ${path}`}
                    onClick={() => onRemoveFile(path)}
                  >
                    {path} <span aria-hidden="true">×</span>
                  </button>
                ))}
              </div>
            ) : null}
            <textarea
              value={message}
              rows={2}
              placeholder={t('localWb.composer.placeholder')}
              disabled={!activeSession || busy}
              onChange={(e) => onMessageChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  onSend();
                }
              }}
            />
            <div className="localwb-composer-actions">
              <button type="button" className="btn btn-sm btn-primary" disabled={!canSend} onClick={onSend}>
                <Icon name="terminal" className="icon-xs" /> {t('localWb.action.send')}
              </button>
              <button type="button" className="btn btn-sm btn-outline" disabled={!canCancel} onClick={onCancel}>
                {t('localWb.action.cancel')}
              </button>
              <span className="localwb-composer-hint">
                {approvals.some((a) => a.status === 'pending')
                  ? t('localWb.composer.awaitingApproval')
                  : t('localWb.composer.hint')}
              </span>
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
        </>
      )}
    </main>
  );
}
