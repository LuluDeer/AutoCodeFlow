/**
 * 会话详情抽屉（产品级重构）：默认不显示，只在会话头/顶栏点「会话详情」时以抽屉出现。
 * 承载模型/时间/文件上下文/审批记录/导出 Markdown 等高级信息；不渲染第二套可执行审批。
 */
import React, { useCallback, useState } from 'react';
import Icon from '../../components/Icon';
import {
  buildMarkdownReport,
  changedPathsOf,
  formatClock,
  hasChange,
} from '../view-model';
import type { LocalApproval, LocalProviderView, LocalSession, WorkspaceFileEntry } from '../types';
import { exportMarkdown, hasRevealBridge, revealWorkspacePath } from '../api';
import { t, StatusChip } from './shared';
import { lt } from '../texts';
import { tResult } from '../texts-result';
import { ctxCost, ctxNumber, tCtx } from '../texts-context';
import { tRevert } from '../texts-revert';
import { useInjectedContextSnapshot } from './useWorkspaceFileContext';

function focusableIn(root: HTMLElement): HTMLElement[] {
  const selector = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';
  return Array.from(root.querySelectorAll<HTMLElement>(selector))
    .filter((el) => !el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true');
}

let focusBeforeInspectorDrawer: HTMLElement | null = null;

export interface SessionInspectorProps {
  activeSession: LocalSession | null;
  approvals: LocalApproval[];
  selectedProvider: LocalProviderView | null;
  relayReady: boolean;
  loading: boolean;
  panelId?: string;
  drawerOpen?: boolean;
  onClose?: () => void;
  onFocusApprovals?: () => void;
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
  loading,
  panelId,
  drawerOpen = true,
  onClose,
  onFocusApprovals,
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

  // 「本会话改动」和文件树的「仅本次改动」共用 changedPathsOf，避免计数与路径两套口径。
  const changedPaths = changedPathsOf(activeSession?.steps ?? []);
  const changeSteps = (activeSession?.steps ?? [])
    .filter(hasChange)
    .map((step) => ({ step, path: step.toolPart?.change?.path ?? '' }));
  const changedSet = new Set(changedPaths);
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

  function handleDrawerKey(event: React.KeyboardEvent<HTMLElement>): void {
    if (!drawerOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose?.();
      return;
    }
    if (event.key !== 'Tab') return;
    const node = event.currentTarget;
    const items = focusableIn(node);
    if (items.length === 0) {
      event.preventDefault();
      node.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const handlePanelRef = useCallback((node: HTMLElement | null): void => {
    if (!node) {
      // 卸载时归还焦点。关闭时 LocalWorkbench 会在 effect 里解除主区 inert；
      // 提交阶段同步 focus 会被仍处于 inert 的祖先吞掉，延后到下一帧再归还。
      const target = focusBeforeInspectorDrawer;
      focusBeforeInspectorDrawer = null;
      if (target?.isConnected) {
        window.requestAnimationFrame(() => {
          if (target.isConnected) target.focus();
        });
      }
      return;
    }
    if (drawerOpen) {
      if (!node.contains(document.activeElement)) {
        const active = document.activeElement;
        focusBeforeInspectorDrawer = active instanceof HTMLElement ? active : null;
        node.focus();
      }
    }
  }, [drawerOpen]);

  const panelProps = {
    id: panelId,
    ref: handlePanelRef,
    tabIndex: drawerOpen ? -1 : undefined,
    role: drawerOpen ? 'dialog' : undefined,
    'aria-modal': drawerOpen ? true : undefined,
    'aria-label': lt('localWb4.action.details'),
    onKeyDown: drawerOpen ? handleDrawerKey : undefined,
  } as const;

  return (
    <aside {...panelProps} className="wb-inspector" data-testid="wb-inspector" aria-busy={loading ? true : undefined}>
      <div className="wb-inspector-head">
        <h2 className="wb-inspector-title">{lt('localWb4.action.details')}</h2>
        <button type="button" className="btn btn-xs btn-ghost" aria-label={lt('localWb4.inspector.close')} onClick={onClose}>
          <Icon name="close" className="icon-sm" />
        </button>
      </div>

      {/* 高级抽屉内说明中台能力的价值，不占据首屏。 */}
      <section className="wb-inspector-block wb-capability" aria-live="polite">
        <h3>{lt('localWb2.capability.title')}</h3>
        <p className={`wb-inspector-value is-${relayReady ? 'unlocked' : 'offline'}`}>
          {relayReady ? lt('localWb2.capability.connected') : lt('localWb2.capability.offline')}
        </p>
        {relayReady ? (
          <p className="wb-inspector-hint">{lt('localWb2.capability.connectedDetail')}</p>
        ) : (
          <button type="button" className="btn btn-xs btn-outline" onClick={onOpenConfig}>{lt('localWb2.capability.configure')}</button>
        )}
      </section>

      {loading ? (
        <div className="wb-skeleton" data-testid="wb-loading-inspector">
          <span className="wb-skeleton-line is-md" />
          <span className="wb-skeleton-line" />
        </div>
      ) : !activeSession ? (
        <div className="wb-state-card">
          <Icon name="eye" className="wb-empty-icon" />
          <strong>{t('localWb.inspector.empty')}</strong>
          <p>{t('localWb.subtitle')}</p>
        </div>
      ) : (
        <>
          <section className="wb-inspector-block">
            <h3>{t('localWb.inspector.state')}</h3>
            <dl className="wb-kv">
              <div><dt>{t('localWb.inspector.status')}</dt><dd><StatusChip status={activeSession.status} text={t(`localWb.status.${activeSession.status}`)} /></dd></div>
              <div><dt>{t('localWb.inspector.model')}</dt><dd>{activeSession.model}</dd></div>
              <div><dt>{t('localWb.inspector.created')}</dt><dd>{formatClock(activeSession.createdAt)}</dd></div>
              <div><dt>{t('localWb.inspector.updated')}</dt><dd>{formatClock(activeSession.updatedAt)}</dd></div>
            </dl>
            <button
              type="button"
              className="btn btn-xs btn-outline wb-export-btn"
              data-testid="inspector-export-markdown"
              onClick={() => void onExportMarkdown()}
            >
              <Icon name="download" className="icon-xs" />
              {tResult('result.md.button')}
            </button>
            {exportFeedback ? (
              <span className={`wb-feedback is-${exportFeedback.tone}`} role={exportFeedback.tone === 'error' ? 'alert' : 'status'} data-testid="inspector-export-feedback">
                {exportFeedback.text}
              </span>
            ) : null}
          </section>

          <section className="wb-inspector-block" data-testid="inspector-approvals-summary">
            <h3>{t('localWb.inspector.approvals')}</h3>
            <p className="wb-inspector-hint" data-testid="inspector-approval-count">
              {approvals.length === 0 ? tRevert('ia.approvals.none') : tRevert('ia.approvals.count', approvals.length)}
            </p>
            {approvals.length > 0 && onFocusApprovals ? (
              <button type="button" className="btn btn-xs btn-outline wb-approvals-jump" data-testid="inspector-approvals-jump" onClick={onFocusApprovals}>
                <Icon name="eye" className="icon-xs" />
                {lt('localWb2.inspector.goApprovals')}
              </button>
            ) : null}
          </section>

          <section className="wb-inspector-block wb-revert-summary is-readonly" data-testid="inspector-revert-summary">
            <h3>{tRevert('revert.summary.title')} · {changedPaths.length}</h3>
            <p className="wb-inspector-hint">{tRevert('ia.revert.summary.readonly')}</p>
            {changedPaths.length === 0 ? (
              <p className="wb-state-card is-inline">{tRevert('revert.summary.empty')}</p>
            ) : (
              <ul className="wb-revert-list" data-testid="inspector-changed-paths">
                {changedPaths.map((path) => {
                  const hit = changeSteps.find((entry) => entry.path === path);
                  return (
                    <li key={path} className="wb-revert-row" data-path={path} data-step-seq={hit?.step.seq}>
                      <span title={path}>{hit ? tRevert('revert.summary.seq', hit.step.seq, path) : path}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="wb-inspector-block">
            <h3>{tCtx('ctx.usage.title')}</h3>
            {(() => {
              const usageSteps = activeSession.steps.filter((step) => step.usage);
              return usageSteps.length === 0 ? (
                <p className="wb-state-card is-inline">{tCtx('ctx.usage.empty')}</p>
              ) : (
                <ul className="wb-usage-list">
                  {usageSteps.map((step) => (
                    <li key={step.seq} className="wb-usage-row" data-step-seq={step.seq}>
                      <span>{tCtx('ctx.usage.tokens',
                        ctxNumber(step.usage?.promptTokens),
                        ctxNumber(step.usage?.completionTokens),
                        ctxNumber(step.usage?.totalTokens))}</span>
                      <span>{tCtx('ctx.usage.cost', ctxCost(step.usage?.costUsd))}</span>
                    </li>
                  ))}
                </ul>
              );
            })()}
          </section>

          <section className="wb-inspector-block">
            <h3>
              {lt('localWb2.files.title')}
              <button type="button" className="btn btn-xs btn-ghost" onClick={onRefreshFiles} aria-label={lt('localWb2.files.refresh')}>
                <Icon name="refresh" className="icon-xs" />
              </button>
            </h3>
            <div className="wb-file-filter" role="group" aria-label={tResult('result.files.changed')}>
              <button type="button" className={`btn btn-xs ${fileFilter === 'all' ? 'btn-primary' : 'btn-outline'}`} aria-pressed={fileFilter === 'all'} onClick={() => setFileFilter('all')}>{tResult('result.files.all')}</button>
              <button type="button" className={`btn btn-xs ${fileFilter === 'changed' ? 'btn-primary' : 'btn-outline'}`} aria-pressed={fileFilter === 'changed'} onClick={() => setFileFilter('changed')}>{tResult('result.files.changed')}</button>
            </div>
            {filesError ? <p className="wb-alert is-error" role="alert">{filesError}</p> : null}
            {filesLoading ? <p className="wb-hint">{lt('localWb2.files.loading')}</p> : null}
            {!filesError && !filesLoading && visibleFiles.length === 0 ? (
              <p className="wb-state-card is-inline">{fileFilter === 'changed' ? tResult('result.files.changedEmpty') : lt('localWb2.files.empty')}</p>
            ) : null}
            <div className="wb-file-tree">
              {visibleFiles.map((entry) => (
                <label key={entry.path} className="wb-file-item">
                  <input type="checkbox" checked={selectedPaths.includes(entry.path)} onChange={() => onToggleFile(entry.path)} />
                  <button type="button" className="wb-file-name" title={entry.path} onClick={() => void onPreviewFile(entry.path)}>{entry.path}</button>
                  <button
                    type="button"
                    className="btn btn-xs btn-outline"
                    disabled={!revealReady}
                    title={revealReady ? undefined : tResult('result.files.noBridge')}
                    onClick={() => void onReveal(entry.path)}
                  >{tResult('result.files.openDir')}</button>
                </label>
              ))}
            </div>
            {revealFeedback ? <p className={`wb-feedback is-${revealFeedback.tone}`} role={revealFeedback.tone === 'error' ? 'alert' : 'status'}>{revealFeedback.text}</p> : null}
            {tCtx('ctx.files.pending', injected.files.length, injected.totalChars) ? (
              <p className="wb-inspector-hint">{tCtx('ctx.files.pending', injected.files.length, injected.totalChars)}</p>
            ) : null}
            {previewError ? <p className="wb-alert is-error" role="alert">{previewError}</p> : null}
            {filePreview ? (
              <div className="wb-file-preview">
                <strong title={filePreview.path}>{lt('localWb2.files.preview')} · {filePreview.path}</strong>
                <pre>{filePreview.content}</pre>
              </div>
            ) : null}
          </section>

          <section className="wb-inspector-block">
            <h3>{t('localWb.inspector.workspace')}</h3>
            <p className="wb-inspector-value" title={activeSession.workspaceRoot}>
              {activeSession.workspaceRoot.split(/[\\/]/).pop() || activeSession.workspaceRoot}
            </p>
            <p className="wb-inspector-hint">{t('localWb.inspector.workspaceHint')}</p>
          </section>

          <section className="wb-inspector-block">
            <h3>{t('localWb.inspector.provider')}</h3>
            {selectedProvider ? (
              <dl className="wb-kv">
                <div><dt>{t('localWb.inspector.providerName')}</dt><dd>{selectedProvider.label}</dd></div>
                <div><dt>{t('localWb.inspector.providerUrl')}</dt><dd>{selectedProvider.baseUrlMasked || '—'}</dd></div>
                <div><dt>{t('localWb.inspector.providerKey')}</dt><dd>{selectedProvider.apiKeyMasked ? t('localWb.inspector.keyReady') : t('localWb.inspector.keyMissing')}</dd></div>
              </dl>
            ) : (
              <p className="wb-state-card is-inline">{relayReady ? lt('localWb2.model.relay') : t('localWb.empty.noProvider')}</p>
            )}
            <button type="button" className="btn btn-xs btn-outline" onClick={onOpenConfig}>{lt('localWb4.action.settings')}</button>
          </section>
        </>
      )}
    </aside>
  );
}
