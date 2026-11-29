/**
 * 右侧 inspector：能力解锁状态 + 当前会话状态 + 审批双入口 + 工作区文件树 + provider 摘要。
 * Round2 C-UI：文件树勾选注入上下文；审批与 Timeline 共用同一个 ApprovalList。
 */
import React from 'react';
import { canRelaunch, formatClock, providerLabel, recoveryNotice, workspaceBasename } from '../view-model';
import type { LocalApproval, LocalProviderView, LocalSession, WorkspaceFileEntry } from '../types';
import { t, ApprovalList, StatusChip, type Decision, type DecisionExtras } from './shared';
import { lt } from '../texts';
import { ctxCost, ctxNumber, tCtx } from '../texts-context';
import { useInjectedContextSnapshot } from './useWorkspaceFileContext';

export interface SessionInspectorProps {
  activeSession: LocalSession | null;
  approvals: LocalApproval[];
  selectedProvider: LocalProviderView | null;
  actingKey: string | null;
  onDecide: (key: string, decision: Decision, extras?: DecisionExtras) => void;
  relayReady: boolean;
  onOpenConfig: () => void;
  workspaceFiles: WorkspaceFileEntry[];
  selectedPaths: string[];
  filesError: string | null;
  filesLoading: boolean;
  filePreview: { path: string; content: string; size: number } | null;
  previewError: string | null;
  onToggleFile: (path: string) => void;
  onPreviewFile: (path: string) => void;
  onRefreshFiles: () => void;
  /** 终态会话「重新发起」：复用 sendMessage 开新轮，成功后由页面刷新。 */
  onRelaunch: () => void;
}

export default function SessionInspector({
  activeSession,
  approvals,
  selectedProvider,
  actingKey,
  onDecide,
  relayReady,
  onOpenConfig,
  workspaceFiles,
  selectedPaths,
  filesError,
  filesLoading,
  filePreview,
  previewError,
  onToggleFile,
  onPreviewFile,
  onRefreshFiles,
  onRelaunch,
}: SessionInspectorProps): React.JSX.Element {
  const notice = recoveryNotice(activeSession);
  const injected = useInjectedContextSnapshot();
  const ctxFlagOf = (path: string): string => {
    const file = injected.files.find((item) => item.path === path);
    if (!file) return '';
    if (file.failed) return tCtx('ctx.files.failed');
    if (file.omitted) return tCtx('ctx.files.omitted');
    if (file.truncated) return tCtx('ctx.files.truncated');
    return '';
  };
  return (
    <aside className="localwb-inspector" aria-label={t('localWb.inspector.title')}>
      <h2 className="localwb-inspector-title">{t('localWb.inspector.title')}</h2>

      <section className="localwb-inspector-block localwb-capability" aria-live="polite">
        <h3>{lt('localWb2.capability.title')}</h3>
        <p className={`localwb-capability-state is-${relayReady ? 'unlocked' : 'offline'}`}>
          {relayReady ? lt('localWb2.capability.connected') : lt('localWb2.capability.offline')}
        </p>
        {relayReady ? (
          <p className="localwb-capability-detail">{lt('localWb2.capability.connectedDetail')}</p>
        ) : (
          <button type="button" className="btn btn-sm btn-outline" onClick={onOpenConfig}>
            {lt('localWb2.capability.configure')}
          </button>
        )}
      </section>

      {!activeSession ? (
        <div className="localwb-empty">{t('localWb.inspector.empty')}</div>
      ) : (
        <>
          <section className="localwb-inspector-block">
            <h3>{t('localWb.inspector.state')}</h3>
            <dl className="localwb-kv">
              <div><dt>{t('localWb.inspector.status')}</dt><dd><StatusChip status={activeSession.status} text={t(`localWb.status.${activeSession.status}`)} /></dd></div>
              <div><dt>{t('localWb.inspector.model')}</dt><dd>{activeSession.model}</dd></div>
              <div><dt>{t('localWb.inspector.created')}</dt><dd>{formatClock(activeSession.createdAt)}</dd></div>
              <div><dt>{t('localWb.inspector.updated')}</dt><dd>{formatClock(activeSession.updatedAt)}</dd></div>
            </dl>
            {canRelaunch(activeSession) ? (
              <button type="button" className="btn btn-sm btn-outline" onClick={onRelaunch}>
                {lt('localWb2.relaunch.button')}
              </button>
            ) : null}
          </section>

          {notice ? (
            <section className="localwb-inspector-block">
              <p className="localwb-alert is-error" role="alert">
                {lt(notice === 'interrupted' ? 'localWb2.recovery.interrupted' : 'localWb2.recovery.stalled')}
              </p>
            </section>
          ) : null}

          <section className="localwb-inspector-block">
            <h3>{t('localWb.inspector.approvals')}</h3>
            {approvals.length === 0 ? (
              <p className="localwb-empty">{t('localWb.empty.noApprovals')}</p>
            ) : (
              <ApprovalList items={approvals} actingKey={actingKey} onDecide={onDecide} />
            )}
          </section>

          <section className="localwb-inspector-block localwb-usage">
            <h3>{tCtx('ctx.usage.title')}</h3>
            {activeSession.steps.length === 0 ? (
              <p className="localwb-empty">{tCtx('ctx.usage.empty')}</p>
            ) : (
              <ul className="localwb-usage-list">
                {activeSession.steps.map((step) => (
                  <li key={step.seq} className="localwb-usage-row" data-step-seq={step.seq}>
                    <span className="localwb-usage-step">#{step.seq} {step.kind}</span>
                    <span className="localwb-usage-tokens">
                      {tCtx('ctx.usage.tokens',
                        ctxNumber(step.usage?.promptTokens),
                        ctxNumber(step.usage?.completionTokens),
                        ctxNumber(step.usage?.totalTokens))}
                    </span>
                    <span className="localwb-usage-cost">{tCtx('ctx.usage.cost', ctxCost(step.usage?.costUsd))}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="localwb-inspector-block localwb-files">
            <h3>
              {lt('localWb2.files.title')}
              <button type="button" className="btn btn-sm btn-outline" onClick={onRefreshFiles}>
                {lt('localWb2.files.refresh')}
              </button>
            </h3>
            {filesError ? <p className="localwb-alert is-error" role="alert">{filesError}</p> : null}
            {filesLoading ? <p className="localwb-empty">{lt('localWb2.files.loading')}</p> : null}
            {!filesError && !filesLoading && workspaceFiles.length === 0 ? (
              <p className="localwb-empty">{lt('localWb2.files.empty')}</p>
            ) : null}
            <div className="localwb-file-tree">
              {workspaceFiles.map((entry) => (
                <label key={entry.path} className="localwb-file-item">
                  <input
                    type="checkbox"
                    checked={selectedPaths.includes(entry.path)}
                    onChange={() => onToggleFile(entry.path)}
                  />
                  <button
                    type="button"
                    className="localwb-file-name"
                    title={entry.path}
                    onClick={() => void onPreviewFile(entry.path)}
                  >
                    {entry.path}
                  </button>
                  {ctxFlagOf(entry.path) ? (
                    <span className="localwb-file-ctx-flag">{ctxFlagOf(entry.path)}</span>
                  ) : null}
                </label>
              ))}
            </div>
            <p className="localwb-inspector-hint" data-ctx="pending-summary">
              {tCtx('ctx.files.pending', injected.files.length, injected.totalChars)}
            </p>
            {injected.lastSent ? (
              <p className="localwb-inspector-hint" data-ctx="injected-summary">
                {tCtx('ctx.files.injected', injected.lastSent.count, injected.lastSent.chars)}
                {injected.lastSent.truncatedCount > 0
                  ? ` · ${injected.lastSent.truncatedCount} ${tCtx('ctx.files.truncated')}`
                  : ''}
              </p>
            ) : null}
            <p className="localwb-inspector-hint">{lt('localWb2.files.previewHint')}</p>
            {previewError ? <p className="localwb-alert is-error" role="alert">{previewError}</p> : null}
            {filePreview ? (
              <div className="localwb-file-preview">
                <strong>{lt('localWb2.files.preview')} · {filePreview.path}</strong>
                <pre>{filePreview.content}</pre>
              </div>
            ) : null}
          </section>

          <section className="localwb-inspector-block">
            <h3>{t('localWb.inspector.workspace')}</h3>
            <p className="localwb-inspector-value" title={workspaceBasename(activeSession.workspaceRoot)}>
              {workspaceBasename(activeSession.workspaceRoot)}
            </p>
            <p className="localwb-inspector-hint">{t('localWb.inspector.workspaceHint')}</p>
          </section>

          <section className="localwb-inspector-block">
            <h3>{t('localWb.inspector.provider')}</h3>
            {selectedProvider ? (
              <dl className="localwb-kv">
                <div><dt>{t('localWb.inspector.providerName')}</dt><dd>{providerLabel(selectedProvider)}</dd></div>
                <div><dt>{t('localWb.inspector.providerUrl')}</dt><dd>{selectedProvider.baseUrlMasked || '—'}</dd></div>
                <div><dt>{t('localWb.inspector.providerKey')}</dt><dd>{selectedProvider.apiKeyMasked ? t('localWb.inspector.keyReady') : t('localWb.inspector.keyMissing')}</dd></div>
              </dl>
            ) : (
              <p className="localwb-empty">{t('localWb.empty.noProvider')}</p>
            )}
          </section>
        </>
      )}
    </aside>
  );
}
