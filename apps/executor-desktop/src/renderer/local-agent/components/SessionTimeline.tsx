/**
 * 中间时间线：步骤列表 + 审批 pending 卡片 + 发送/取消消息输入。
 * 从 LocalWorkbench.tsx 原样拆出，DOM/CSS/i18n 行为不变；状态与回调全部显式 props。
 */
import React from 'react';
import Icon from '../../components/Icon';
import type { LocalApproval, LocalSession, LocalStep } from '../types';
import { canRelaunch, recoveryNotice } from '../view-model';
import { t, ApprovalList, StepRow, StatusChip, type CfgText, type Decision, type DecisionExtras } from './shared';
import { lt } from '../texts';
import { tSession } from '../texts-session';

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
}

export default function SessionTimeline({
  activeSession,
  sessionsCount,
  modelsCount,
  guide,
  guideGoal,
  onGuideGoalChange,
  onGuideAction,
  onGuideCreate,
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
}: SessionTimelineProps): React.JSX.Element {
  const notice = recoveryNotice(activeSession);
  const relaunchable = canRelaunch(activeSession) && !busy;
  return (
    <main className="localwb-center" aria-label={t('localWb.timeline.title')}>
      {!activeSession ? (
        sessionsCount === 0 ? (
          <section className="localwb-empty is-guide" aria-label={tSession('localWb3.guide.title')}>
            <h2>{tSession('localWb3.guide.title')}</h2>
            <p>{tSession('localWb3.guide.subtitle')}</p>
            <ol className="localwb-guide-steps">
              {([1, 2, 3, 4] as const).map((step) => {
                const done = step === 1 ? guide.providerDone
                  : step === 2 ? guide.workspaceDone
                    : step === 3 ? guide.execDone
                      : guide.goalDone;
                const actionKey = step === 1 ? 'localWb3.guide.goConfig'
                  : step === 2 ? 'localWb3.guide.pick'
                    : step === 3 ? 'localWb3.guide.enableExec'
                      : 'localWb3.guide.step4Detail';
                return (
                  <li key={step} data-step={step} data-done={done ? 'true' : 'false'}>
                    <button type="button" onClick={() => onGuideAction(step)} disabled={done}>
                      <span aria-hidden="true" className="localwb-guide-check">{done ? '✓' : '○'}</span>
                      <strong>{tSession(`localWb3.guide.step${step}`)}</strong>
                      <small>{tSession(`localWb3.guide.step${step}Detail`)}</small>
                      <em>{done ? tSession('localWb3.guide.done') : tSession(actionKey)}</em>
                    </button>
                  </li>
                );
              })}
            </ol>
            <div className="localwb-guide-create">
              <textarea
                id="localwb-guide-goal"
                rows={2}
                value={guideGoal}
                placeholder={tSession('localWb3.guide.goalPlaceholder')}
                onChange={(e) => onGuideGoalChange(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={!guideGoal.trim() || busy}
                onClick={onGuideCreate}
              >
                {tSession('localWb3.guide.create')}
              </button>
            </div>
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
              <button type="button" className="btn btn-sm btn-outline" onClick={onRelaunch}>
                {lt('localWb2.relaunch.button')}
              </button>
            ) : null}
          </div>

          {detailError ? (
            <div className="localwb-alert is-error" role="alert">
              <span>{detailError}</span>
              <button type="button" className="btn btn-sm btn-outline" onClick={onRetryDetail}>
                {t('localWb.action.retry')}
              </button>
            </div>
          ) : null}
          {activeSession.error ? (
            <div className="localwb-alert is-error" role="alert">{activeSession.error}</div>
          ) : null}
          {notice ? (
            <div className="localwb-alert is-error" role="alert">
              <span>
                {lt(notice === 'interrupted' ? 'localWb2.recovery.interrupted' : 'localWb2.recovery.stalled')}
              </span>
            </div>
          ) : null}

          <ApprovalList items={approvals} actingKey={actingKey} onDecide={onDecide} />

          <div className="localwb-timeline">
            {steps.length === 0 ? (
              <div className="localwb-empty">{t('localWb.timeline.empty')}</div>
            ) : expanded ? (
              steps.map((step) => <StepRow key={`${step.seq}-${step.timestamp}`} step={step} texts={t as CfgText} />)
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
              <span className="localwb-composer-hint">{t('localWb.composer.hint')}</span>
            </div>
          </footer>
        </>
      )}
    </main>
  );
}
