/**
 * 右侧 inspector：能力解锁状态 + 当前会话状态 + 审批双入口 + 工作区文件树 + provider 摘要。
 * Round2 C-UI：文件树勾选注入上下文；审批与 Timeline 共用同一个 ApprovalList。
 */
import React, { useState } from 'react';
import {
  buildMarkdownReport,
  changedPathsOf,
  formatClock,
  formatDiff,
  hasChange,
  providerLabel,
  workspaceBasename,
} from '../view-model';
import type { LocalApproval, LocalProviderView, LocalSession, WorkspaceFileEntry } from '../types';
import { exportMarkdown, hasRevealBridge, revealWorkspacePath } from '../api';
import { t, StatusChip } from './shared';
import { lt } from '../texts';
import { tResult } from '../texts-result';
import { ctxCost, ctxNumber, tCtx } from '../texts-context';
import { tRevert } from '../texts-revert';
import { useInjectedContextSnapshot } from './useWorkspaceFileContext';

export interface SessionInspectorProps {
  activeSession: LocalSession | null;
  /** 仅用于只读计数镜像；可执行审批卡片唯一渲染在 Timeline。 */
  approvals: LocalApproval[];
  selectedProvider: LocalProviderView | null;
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
}

export default function SessionInspector({
  activeSession,
  approvals,
  selectedProvider,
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
}: SessionInspectorProps): React.JSX.Element {
  const injected = useInjectedContextSnapshot();
  const [fileFilter, setFileFilter] = useState<'all' | 'changed'>('all');
  const [exportFeedback, setExportFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [revealFeedback, setRevealFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  /** 本会话可审计的 edit 改动（与 StepRow 的 hasChange 判据同源）。 */
  const changes = (activeSession?.steps ?? [])
    .filter(hasChange)
    .map((step) => ({ step, diff: formatDiff(step.toolPart?.change) }));
  const changedSet = new Set(changedPathsOf(activeSession?.steps ?? []));
  const visibleFiles = fileFilter === 'changed'
    ? workspaceFiles.filter((entry) => changedSet.has(entry.path))
    : workspaceFiles;
  const revealReady = hasRevealBridge();

  async function onExportMarkdown(): Promise<void> {
    if (!activeSession) return;
    setExportFeedback(null);
    const result = exportMarkdown(activeSession, buildMarkdownReport(activeSession));
    setExportFeedback(result.ok
      ? { tone: 'ok', text: tResult('result.md.ok') }
      : { tone: 'error', text: tResult('result.md.fail') });
  }

  async function onReveal(path: string): Promise<void> {
    if (!activeSession || !revealReady) return;
    setRevealFeedback(null);
    const result = await revealWorkspacePath({ sessionId: activeSession.id, relPath: path });
    setRevealFeedback(result.ok
      ? { tone: 'ok', text: `${tResult('result.files.revealOk')} · ${path}` }
      : { tone: 'error', text: `${tResult('result.files.openDirFail')}${result.error ? `：${result.error}` : ''}` });
  }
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
            <div className="localwb-result-export">
              <button
                type="button"
                className="btn btn-sm btn-outline"
                data-testid="inspector-export-markdown"
                onClick={() => void onExportMarkdown()}
              >
                {tResult('result.md.button')}
              </button>
              {exportFeedback ? (
                <span
                  className={`localwb-result-export-feedback is-${exportFeedback.tone}`}
                  role={exportFeedback.tone === 'error' ? 'alert' : 'status'}
                  data-testid="inspector-export-feedback"
                >{exportFeedback.text}</span>
              ) : null}
            </div>
          </section>

          {/* 审批可执行卡片唯一渲染在 Timeline；这里只留计数镜像，杜绝三栏重复。 */}
          <section
            className="localwb-inspector-block localwb-approvals-summary"
            data-testid="inspector-approvals-summary"
          >
            <h3>{t('localWb.inspector.approvals')}</h3>
            <p className="localwb-inspector-hint" data-testid="inspector-approval-count">
              {approvals.length === 0
                ? tRevert('ia.approvals.none')
                : tRevert('ia.approvals.count', approvals.length)}
            </p>
          </section>

          {/* 只读清单：不做任何可执行回退；操作统一到 Timeline 的 step 行内菜单。 */}
          <section
            className="localwb-inspector-block localwb-revert-summary is-readonly"
            data-testid="inspector-revert-summary"
          >
            <h3>{tRevert('revert.summary.title')} · {changes.length}</h3>
            <p className="localwb-inspector-hint">{tRevert('ia.revert.summary.readonly')}</p>
            {changes.length === 0 ? (
              <p className="localwb-empty">{tRevert('revert.summary.empty')}</p>
            ) : (
              <ul className="localwb-revert-list">
                {changes.map(({ step, diff }) => (
                  <li key={step.seq} className="localwb-revert-row" data-step-seq={step.seq}>
                    <span className="localwb-revert-label">
                      {tRevert('revert.summary.seq', step.seq, diff.path)}
                    </span>
                    {diff.redacted || diff.truncated ? (
                      <span className="localwb-diff-hint" title={tRevert('revert.disabled.title')}>
                        {tRevert('revert.disabled.title')}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="localwb-inspector-block localwb-usage">
            <h3>{tCtx('ctx.usage.title')}</h3>
            {(() => {
              // UX 走查 2026-11-29：无 token/成本数据的步骤不再渲染整行「—」占位，
              // 全部缺失时与空会话同款空态，避免 inspector 被占位符刷屏。
              const usageSteps = activeSession.steps.filter((step) => step.usage
                && (step.usage.promptTokens != null || step.usage.completionTokens != null
                  || step.usage.totalTokens != null || step.usage.costUsd != null));
              return usageSteps.length === 0 ? (
                <p className="localwb-empty">{tCtx('ctx.usage.empty')}</p>
              ) : (
                <ul className="localwb-usage-list">
                  {usageSteps.map((step) => (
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
              );
            })()}
          </section>

          <section className="localwb-inspector-block localwb-files">
            <h3>
              {lt('localWb2.files.title')}
              <button type="button" className="btn btn-sm btn-outline" onClick={onRefreshFiles}>
                {lt('localWb2.files.refresh')}
              </button>
            </h3>
            <div className="localwb-file-filter" role="group" aria-label={tResult('result.files.changed')}>
              <button
                type="button"
                className={`btn btn-xs ${fileFilter === 'all' ? 'btn-primary' : 'btn-outline'}`}
                data-testid="file-filter-all"
                aria-pressed={fileFilter === 'all'}
                onClick={() => setFileFilter('all')}
              >{tResult('result.files.all')}</button>
              <button
                type="button"
                className={`btn btn-xs ${fileFilter === 'changed' ? 'btn-primary' : 'btn-outline'}`}
                data-testid="file-filter-changed"
                aria-pressed={fileFilter === 'changed'}
                onClick={() => setFileFilter('changed')}
              >{tResult('result.files.changed')}</button>
            </div>
            {filesError ? <p className="localwb-alert is-error" role="alert">{filesError}</p> : null}
            {filesLoading ? <p className="localwb-empty">{lt('localWb2.files.loading')}</p> : null}
            {!filesError && !filesLoading && visibleFiles.length === 0 ? (
              <p className="localwb-empty" data-testid="file-filter-empty">
                {fileFilter === 'changed' ? tResult('result.files.changedEmpty') : lt('localWb2.files.empty')}
              </p>
            ) : null}
            <div className="localwb-file-tree">
              {visibleFiles.map((entry) => (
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
                  <button
                    type="button"
                    className="btn btn-xs btn-outline localwb-file-reveal"
                    data-testid="file-open-dir"
                    data-path={entry.path}
                    disabled={!revealReady}
                    title={revealReady ? undefined : tResult('result.files.noBridge')}
                    onClick={() => void onReveal(entry.path)}
                  >{tResult('result.files.openDir')}</button>
                </label>
              ))}
            </div>
            {revealFeedback ? (
              <p
                className={`localwb-result-reveal-feedback is-${revealFeedback.tone}`}
                role={revealFeedback.tone === 'error' ? 'alert' : 'status'}
                data-testid="file-open-dir-feedback"
              >{revealFeedback.text}</p>
            ) : null}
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
