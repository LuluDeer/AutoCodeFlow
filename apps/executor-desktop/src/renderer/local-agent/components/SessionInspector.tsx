/**
 * 会话详情抽屉（产品级重构）：默认不显示，只在会话头/顶栏点「会话详情」时以抽屉出现。
 * 承载模型/时间/文件上下文/审批记录/导出 Markdown 等高级信息；不渲染第二套可执行审批。
 *
 * R9：8 段纵向卡片收敛为 Tab，Tab 内容区独立滚动；R385 WB-01 扩为 5 个：
 * 「概览 / 执行 / 文件与改动 / 产物 / 审批与回退」。抽屉头部（标题 + 关闭按钮）常驻；
 * 焦点语义沿用 useDialogFocus（Esc 关闭、Tab 圈闭、打开落在第一个 Tab、关闭归还触发元素）。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Icon from '../../components/Icon';
import {
  buildMarkdownReport,
  changedPathsOf,
  completionCountsOf,
  formatClock,
  hasChange,
} from '../view-model';
import type { LocalApproval, LocalProviderView, LocalSession, LocalStep, WorkspaceFileEntry } from '../types';
import { exportMarkdown, hasRevealBridge, revealWorkspacePath } from '../api';
import { formatFileSize, t, StatusChip, useDialogFocus } from './shared';
import { lt, type LtKey } from '../texts';
import { tResult } from '../texts-result';
import { ctxCost, ctxNumber, tCtx } from '../texts-context';
import { tRevert } from '../texts-revert';
import { useInjectedContextSnapshot } from './useWorkspaceFileContext';
import SessionInspectorExecution from './SessionInspectorExecution';
import SessionInspectorArtifacts from './SessionInspectorArtifacts';

const INSPECTOR_TAB_BASE = [
  { id: 'overview', label: 'localWb4.inspector.tab.overview' },
  { id: 'execution', label: 'localWb4.inspector.tab.execution' },
  { id: 'files', label: 'localWb4.inspector.tab.files' },
  { id: 'artifacts', label: 'localWb4.inspector.tab.artifacts' },
  { id: 'approvals', label: 'localWb4.inspector.tab.approvals' },
] as const;

/** R397 DL-06：与 SessionRail 同源的损坏行标记，不展示原始 JSON / 路径。 */
const SESSION_READ_ERROR_MARKER = 'local_agent_session_read_error';

export type InspectorTab = (typeof INSPECTOR_TAB_BASE)[number]['id'];

/** §11.3：配置化 tab；count/attention 只能由传入的真实派生数据填充，0 不渲染。 */
export interface InspectorTabConfig {
  id: InspectorTab;
  label: LtKey;
  count?: number;
  attention?: boolean;
}

export const INSPECTOR_TABS: readonly InspectorTabConfig[] = INSPECTOR_TAB_BASE;

/**
 * 把真实 approvals/steps 投影成 tab badge。没有真实来源的 tab 不编造数字；
 * pending 审批数、changedPaths 数、产物数分别来自现有 view-model 的派生结果。
 */
export function inspectorTabsWithBadges(input: {
  approvals: readonly LocalApproval[];
  steps: readonly LocalStep[];
}): InspectorTabConfig[] {
  const approvals = input.approvals ?? [];
  const steps = input.steps ?? [];
  const pending = approvals.filter((item) => item.status === 'pending').length;
  const changed = changedPathsOf(steps).length;
  const artifacts = completionCountsOf(steps).artifacts;
  return INSPECTOR_TABS.map((entry) => {
    if (entry.id === 'approvals') return { ...entry, count: pending, attention: pending > 0 };
    if (entry.id === 'files') return { ...entry, count: changed };
    if (entry.id === 'artifacts') return { ...entry, count: artifacts };
    return { ...entry };
  });
}

type InspectorFeedback = { tone: 'ok' | 'error'; text: string } | null;

function usageSum(steps: readonly LocalStep[], key: 'promptTokens' | 'completionTokens' | 'totalTokens'): number | null {
  let sum = 0;
  let seen = false;
  for (const step of steps) {
    const value = step.usage?.[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      sum += value;
      seen = true;
    }
  }
  return seen ? sum : null;
}

interface OverviewContentProps {
  activeSession: LocalSession;
  selectedProvider: LocalProviderView | null;
  relayReady: boolean;
  onOpenConfig: () => void;
}

/** 概览：状态/模型与时间、上下文用量、工作区与模型来源。 */
export function OverviewContent({ activeSession, selectedProvider, relayReady, onOpenConfig }: OverviewContentProps): React.JSX.Element {
  return (
    <>
      {activeSession.error === SESSION_READ_ERROR_MARKER ? (
        <p className="wb-alert is-error" role="alert" data-testid="wb-session-read-error">
          {lt('localWb4.rail.readErrorBody')}
        </p>
      ) : null}
      <section className="wb-inspector-block">
        <h3>{t('localWb.inspector.state')}</h3>
        <dl className="wb-kv">
          <div><dt>{t('localWb.inspector.status')}</dt><dd><StatusChip status={activeSession.status} text={t(`localWb.status.${activeSession.status}`)} /></dd></div>
          <div><dt>{t('localWb.inspector.model')}</dt><dd>{activeSession.model}</dd></div>
          <div><dt>{t('localWb.inspector.created')}</dt><dd>{formatClock(activeSession.createdAt)}</dd></div>
          <div><dt>{t('localWb.inspector.updated')}</dt><dd>{formatClock(activeSession.updatedAt)}</dd></div>
        </dl>
      </section>

      <section className="wb-inspector-block">
        <h3>{tCtx('ctx.usage.title')}</h3>
        {(() => {
          const steps = activeSession.steps;
          if (steps.length === 0) {
            return <p className="wb-state-card is-inline" data-testid="wb-usage-empty">{tCtx('ctx.usage.empty')}</p>;
          }
          const usageSteps = steps.filter((step) => step.usage);
          if (usageSteps.length === 0) {
            return <p className="wb-state-card is-inline" data-testid="wb-usage-empty">{tCtx('ctx.usage.noUsage')}</p>;
          }
          const prompt = usageSum(usageSteps, 'promptTokens');
          const completion = usageSum(usageSteps, 'completionTokens');
          const total = usageSum(usageSteps, 'totalTokens');
          return (
            <>
              <p className="wb-inspector-hint" data-testid="wb-usage-summary">
                {tCtx('ctx.usage.summary', ctxNumber(prompt), ctxNumber(completion), ctxNumber(total))}
              </p>
              <ul className="wb-usage-list">
                {usageSteps.map((step) => (
                  <li key={step.seq} className="wb-usage-row" data-testid="wb-usage-row" data-step-seq={step.seq}>
                    <span>{tCtx('ctx.usage.tokens',
                      ctxNumber(step.usage?.promptTokens),
                      ctxNumber(step.usage?.completionTokens),
                      ctxNumber(step.usage?.totalTokens))}</span>
                    <span>{tCtx('ctx.usage.cost', ctxCost(step.usage?.costUsd))}</span>
                  </li>
                ))}
              </ul>
            </>
          );
        })()}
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
  );
}

interface FilesContentProps {
  activeSession: LocalSession;
  workspaceFiles: WorkspaceFileEntry[];
  selectedPaths: string[];
  filesError: string | null;
  filesLoading: boolean;
  filePreview: {
    path: string;
    content: string;
    size: number;
    binary?: boolean;
    truncated?: boolean;
    totalChars?: number;
  } | null;
  previewError: string | null;
  onToggleFile: (path: string) => void;
  onPreviewFile: (path: string) => void;
  onRefreshFiles: () => void;
  onReveal: (path: string) => void;
  revealReady: boolean;
  fileFilter: 'all' | 'changed';
  onFileFilterChange: (value: 'all' | 'changed') => void;
  exportFeedback: InspectorFeedback;
  revealFeedback: InspectorFeedback;
  onExportMarkdown: () => void;
  injectedFiles: number;
  injectedChars: number;
}

/** 文件与改动：工作区文件上下文、本会话改动清单、导出 Markdown。 */
export function FilesContent({
  activeSession,
  workspaceFiles,
  selectedPaths,
  filesError,
  filesLoading,
  filePreview,
  previewError,
  onToggleFile,
  onPreviewFile,
  onRefreshFiles,
  onReveal,
  revealReady,
  fileFilter,
  onFileFilterChange,
  exportFeedback,
  revealFeedback,
  onExportMarkdown,
  injectedFiles,
  injectedChars,
}: FilesContentProps): React.JSX.Element {
  const changedPaths = changedPathsOf(activeSession.steps);
  // WB-08：改动 = 真正落盘的 edit；产物 = writtenFiles/结论清单去重后非改动部分。
  const completionCounts = completionCountsOf(activeSession.steps);
  const changeSteps = activeSession.steps
    .filter(hasChange)
    .map((step) => ({ step, path: step.toolPart?.change?.path ?? '' }));
  const changedSet = new Set(changedPaths);
  const visibleFiles = fileFilter === 'changed'
    ? workspaceFiles.filter((entry) => changedSet.has(entry.path))
    : workspaceFiles;
  return (
    <>
      <section className="wb-inspector-block">
        <h3>
          {lt('localWb2.files.title')}
          <button type="button" className="btn btn-xs btn-ghost" onClick={onRefreshFiles} aria-label={lt('localWb2.files.refresh')}>
            <Icon name="refresh" className="icon-xs" />
          </button>
        </h3>
        <div className="wb-file-filter" role="group" aria-label={tResult('result.files.changed')}>
          <button type="button" className={`btn btn-xs ${fileFilter === 'all' ? 'btn-primary' : 'btn-outline'}`} aria-pressed={fileFilter === 'all'} onClick={() => onFileFilterChange('all')}>{tResult('result.files.all')}</button>
          <button type="button" className={`btn btn-xs ${fileFilter === 'changed' ? 'btn-primary' : 'btn-outline'}`} aria-pressed={fileFilter === 'changed'} onClick={() => onFileFilterChange('changed')}>{tResult('result.files.changed')}</button>
        </div>
        {filesError ? <p className="wb-alert is-error" role="alert">{filesError}</p> : null}
        {filesLoading ? <p className="wb-hint">{lt('localWb2.files.loading')}</p> : null}
        {!filesError && !filesLoading && visibleFiles.length === 0 ? (
          <p className="wb-state-card is-inline">{fileFilter === 'changed' ? tResult('result.files.changedEmpty') : lt('localWb2.files.empty')}</p>
        ) : null}
        <div className="wb-file-tree">
          {visibleFiles.map((entry) => (
            <label key={entry.path} className="wb-file-item">
              <input type="checkbox" aria-label={entry.path} checked={selectedPaths.includes(entry.path)} onChange={() => onToggleFile(entry.path)} />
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
        {injectedFiles > 0 || injectedChars > 0 ? (
          <p className="wb-inspector-hint">{tCtx('ctx.files.pending', injectedFiles, injectedChars)}</p>
        ) : null}
        {previewError ? <p className="wb-alert is-error" role="alert">{previewError}</p> : null}
        {filePreview ? (
          <div className="wb-file-preview" data-testid="wb-file-preview" data-binary={filePreview.binary ? 'true' : undefined}>
            <strong title={filePreview.path}>{lt('localWb2.files.preview')} · {filePreview.path}</strong>
            {filePreview.binary ? (
              <>
                <p className="wb-inspector-hint" role="note" data-testid="wb-file-preview-binary">{lt('localWb2.files.binary')}</p>
                <p className="wb-inspector-hint" data-testid="wb-file-preview-size">{lt('localWb2.files.binarySize', formatFileSize(filePreview.size))}</p>
              </>
            ) : (
              <>
                <pre>{filePreview.content}</pre>
                {filePreview.truncated ? (
                  <p className="wb-inspector-hint" role="note" data-testid="wb-file-preview-truncated">
                    {lt('localWb2.files.previewTruncated', ctxNumber(filePreview.totalChars))}
                  </p>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </section>

      <section className="wb-inspector-block wb-revert-summary is-readonly" data-testid="inspector-revert-summary">
        <h3>
          {tRevert('revert.summary.title')}
          {' · '}
          <span className="wb-inspector-counts" data-testid="inspector-change-counts">
            {lt('localWb4.inspector.changeCounts', completionCounts.changedFiles, completionCounts.artifacts)}
          </span>
        </h3>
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
        <h3>{tResult('result.md.button')}</h3>
        <button
          type="button"
          className="btn btn-xs btn-outline wb-export-btn"
          data-testid="inspector-export-markdown"
          onClick={onExportMarkdown}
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
    </>
  );
}

interface ApprovalHistoryProps {
  approvals: LocalApproval[];
}

/** 审批状态文案复用既有表：granted/denied 与 pending 都不新造术语。 */
function approvalStatusLabel(status: LocalApproval['status']): string {
  if (status === 'granted') return t('localWb.approval.granted');
  if (status === 'denied') return t('localWb.approval.denied');
  return t('localWb.status.waiting_approval');
}

/** 审批记录（只读）：完整历史，pending 仍由上方摘要/跳转区承担处置。 */
function ApprovalHistory({ approvals }: ApprovalHistoryProps): React.JSX.Element {
  return (
    <section className="wb-inspector-block" data-testid="inspector-approval-history">
      <h3>{lt('localWb4.inspector.approvalHistory')}</h3>
      {approvals.length === 0 ? (
        <p className="wb-state-card is-inline" data-testid="inspector-approval-history-empty">
          {lt('localWb4.inspector.approvalHistoryEmpty')}
        </p>
      ) : (
        <ul className="wb-revert-list" data-testid="inspector-approval-history-list">
          {approvals.map((item) => {
            const reason = typeof item.reason === 'string' ? item.reason.trim() : '';
            return (
              <li
                key={item.key}
                className="wb-approval-history-row"
                data-testid="inspector-approval-history-row"
                data-status={item.status}
                data-created-at={item.createdAt}
              >
                <div className="wb-revert-row">
                  <span title={item.title}>{item.title}</span>
                  <span>{approvalStatusLabel(item.status)} · <time dateTime={item.createdAt}>{formatClock(item.createdAt)}</time></span>
                </div>
                {reason ? (
                  <p className="wb-inspector-hint" data-testid="inspector-approval-reason" style={{ overflowWrap: 'anywhere' }}>
                    {lt('localWb4.inspector.approvalReason', reason)}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

interface ApprovalsContentProps {
  approvals: LocalApproval[];
  changedPaths: string[];
  onFocusApprovals?: () => void;
}

/** 审批与回退：待处理摘要 + 只读审批记录 + 回退/撤销说明（真正的处置仍在时间线 step 行内）。 */
function ApprovalsContent({ approvals, changedPaths, onFocusApprovals }: ApprovalsContentProps): React.JSX.Element {
  const pending = approvals.filter((item) => item.status === 'pending');
  return (
    <>
      <section className="wb-inspector-block" data-testid="inspector-approvals-summary">
        <h3>{t('localWb.inspector.approvals')}</h3>
        <p className="wb-inspector-hint" data-testid="inspector-approval-count">
          {pending.length === 0 ? tRevert('ia.approvals.none') : tRevert('ia.approvals.count', pending.length)}
        </p>
        {pending.length > 0 && onFocusApprovals ? (
          <button type="button" className="btn btn-xs btn-outline wb-approvals-jump" data-testid="inspector-approvals-jump" onClick={onFocusApprovals}>
            <Icon name="eye" className="icon-xs" />
            {lt('localWb2.inspector.goApprovals')}
          </button>
        ) : null}
      </section>

      <ApprovalHistory approvals={approvals} />

      <section className="wb-inspector-block wb-revert-summary is-readonly" data-testid="inspector-revert-note">
        <h3>{lt('localWb4.inspector.revert.title')}</h3>
        <p className="wb-inspector-hint">{tRevert('ia.revert.summary.readonly')}</p>
        <p className="wb-inspector-hint">{changedPaths.length === 0 ? tRevert('revert.summary.empty') : lt('localWb4.inspector.revert.count', changedPaths.length)}</p>
      </section>
    </>
  );
}

export interface SessionInspectorProps {
  activeSession: LocalSession | null;
  approvals: LocalApproval[];
  selectedProvider: LocalProviderView | null;
  relayReady: boolean;
  loading: boolean;
  panelId?: string;
  drawerOpen?: boolean;
  /** 条件停靠第三栏：非 modal、不启用焦点陷阱，但保留 mount 聚焦 / Esc / 卸载归还。 */
  docked?: boolean;
  /** 打开时落到的 Tab；完成态「查看产物」由页面层传 'artifacts'，默认概览。 */
  initialTab?: InspectorTab;
  onClose?: () => void;
  onFocusApprovals?: () => void;
  onOpenConfig: () => void;
  workspaceFiles: WorkspaceFileEntry[];
  selectedPaths: string[];
  filesError: string | null;
  filesLoading: boolean;
  filePreview: {
    path: string;
    content: string;
    size: number;
    binary?: boolean;
    truncated?: boolean;
    totalChars?: number;
  } | null;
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
  docked = false,
  initialTab = 'overview',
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
  const [tab, setTab] = useState<InspectorTab>(initialTab);
  const [fileFilter, setFileFilter] = useState<'all' | 'changed'>('all');
  const [exportFeedback, setExportFeedback] = useState<InspectorFeedback>(null);
  const [revealFeedback, setRevealFeedback] = useState<InspectorFeedback>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  /** WB-11：「去确认」主动交棒给审批卡，关闭时不得再把焦点抢回「会话详情」。 */
  const skipReturnFocusRef = useRef(false);

  const changedPaths = changedPathsOf(activeSession?.steps ?? []);
  const tabs = inspectorTabsWithBadges({ approvals, steps: activeSession?.steps ?? [] });
  const revealReady = hasRevealBridge();
  const baseId = panelId ?? 'wb-inspector';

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

  // 关闭时 LocalWorkbench 会在 effect 里解除主区 inert；提交阶段同步 focus 会被仍处于
  // inert 的祖先吞掉，延后到下一帧再归还（与第 370 轮修复同口径）。
  const handlePanelRef = useCallback((node: HTMLElement | null): void => {
    if (node) {
      panelRef.current = node;
      const active = document.activeElement;
      if (returnFocusRef.current === null && active instanceof HTMLElement && !node.contains(active)) {
        returnFocusRef.current = active;
      }
      return;
    }
    panelRef.current = null;
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (skipReturnFocusRef.current) {
      skipReturnFocusRef.current = false;
      return;
    }
    if (target?.isConnected) {
      window.requestAnimationFrame(() => {
        if (target.isConnected) target.focus();
      });
    }
  }, []);

  /** 停靠不是浮层：不借 useDialogFocus，但用 rAF 把焦点交给当前 tab，卸载仍由 ref callback 归还。 */
  useEffect(() => {
    if (!docked) return undefined;
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return undefined;
    const frame = window.requestAnimationFrame(() => {
      const container = panelRef.current
        ?? (typeof document !== 'undefined' ? document.getElementById(baseId) : null);
      const target = container?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      target?.focus();
    });
    return () => {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(frame);
      }
    };
  }, [docked, baseId]);

  const dialogFocus = useDialogFocus({
    open: drawerOpen,
    onClose: () => onClose?.(),
    containerRef: panelRef,
    initialFocusSelector: '[role="tab"][aria-selected="true"]',
  });

  function onPanelKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
    if (docked) {
      // 非 modal 闭环：只接管 Esc 关闭；Tab 仍可离开停靠栏回到主区。
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose?.();
      }
      return;
    }
    if (drawerOpen) dialogFocus.onKeyDown(event);
  }

  function onTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>): void {
    const index = tabs.findIndex((entry) => entry.id === tab);
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    event.preventDefault();
    setTab(tabs[next].id);
    const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]');
    buttons?.[next]?.focus();
  }

  const handleFocusApprovals = useCallback((): void => {
    skipReturnFocusRef.current = true;
    onFocusApprovals?.();
  }, [onFocusApprovals]);

  const panelProps = {
    id: panelId,
    ref: handlePanelRef,
    tabIndex: drawerOpen ? -1 : undefined,
    role: drawerOpen ? 'dialog' : undefined,
    'aria-modal': drawerOpen ? true : undefined,
    'aria-label': lt('localWb4.action.details'),
    onKeyDown: drawerOpen || docked ? onPanelKeyDown : undefined,
  } as const;

  const status = loading
    ? <div className="wb-skeleton" data-testid="wb-loading-inspector"><span className="wb-skeleton-line is-md" /><span className="wb-skeleton-line" /></div>
    : !activeSession ? (
      <div className="wb-state-card">
        <Icon name="eye" className="wb-empty-icon" />
        <strong>{t('localWb.inspector.empty')}</strong>
        <p>{t('localWb.subtitle')}</p>
      </div>
    ) : null;

  return (
    <aside {...panelProps} className="wb-inspector" data-testid="wb-inspector" aria-busy={loading ? true : undefined}>
      <div className="wb-inspector-head">
        <h2 className="wb-inspector-title">{lt('localWb4.action.details')}</h2>
        <button type="button" className="btn btn-xs btn-ghost" aria-label={lt('localWb4.inspector.close')} onClick={onClose}>
          <Icon name="close" className="icon-sm" />
        </button>
      </div>

      <div className="wb-inspector-tabs" role="tablist" aria-label={lt('localWb4.inspector.tabsLabel')}>
        {tabs.map((entry) => {
          const count = typeof entry.count === 'number' && entry.count > 0 ? entry.count : null;
          const attention = entry.attention === true && count !== null;
          return (
            <button
              key={entry.id}
              type="button"
              role="tab"
              id={`${baseId}-tab-${entry.id}`}
              className="wb-inspector-tab"
              data-testid={`wb-inspector-tab-${entry.id}`}
              aria-selected={tab === entry.id}
              aria-controls={`${baseId}-panel-${entry.id}`}
              tabIndex={tab === entry.id ? 0 : -1}
              onClick={() => setTab(entry.id)}
              onKeyDown={onTabKeyDown}
            >
              {lt(entry.label)}
              {count !== null ? <span className="wb-inspector-tab-badge" aria-hidden="true">{count}</span> : null}
              {attention ? <span className="wb-inspector-tab-attention" aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>

      <div className="wb-inspector-panels" data-testid="wb-inspector-panels">
        <div
          className="wb-inspector-panel"
          role="tabpanel"
          id={`${baseId}-panel-${tab}`}
          aria-labelledby={`${baseId}-tab-${tab}`}
          tabIndex={0}
        >
          {status ?? (tab === 'overview' ? (
            <>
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
              {activeSession ? (
                <OverviewContent
                  activeSession={activeSession}
                  selectedProvider={selectedProvider}
                  relayReady={relayReady}
                  onOpenConfig={onOpenConfig}
                />
              ) : null}
            </>
          ) : tab === 'execution' && activeSession ? (
            <SessionInspectorExecution activeSession={activeSession} />
          ) : tab === 'files' && activeSession ? (
            <FilesContent
              activeSession={activeSession}
              workspaceFiles={workspaceFiles}
              selectedPaths={selectedPaths}
              filesError={filesError}
              filesLoading={filesLoading}
              filePreview={filePreview}
              previewError={previewError}
              onToggleFile={onToggleFile}
              onPreviewFile={onPreviewFile}
              onRefreshFiles={onRefreshFiles}
              onReveal={(path) => void onReveal(path)}
              revealReady={revealReady}
              fileFilter={fileFilter}
              onFileFilterChange={setFileFilter}
              exportFeedback={exportFeedback}
              revealFeedback={revealFeedback}
              onExportMarkdown={() => void onExportMarkdown()}
              injectedFiles={injected.files.length}
              injectedChars={injected.totalChars}
            />
          ) : tab === 'artifacts' && activeSession ? (
            <SessionInspectorArtifacts
              activeSession={activeSession}
              revealReady={revealReady}
              revealFeedback={revealFeedback}
              onReveal={(path) => void onReveal(path)}
            />
          ) : tab === 'approvals' ? (
            <ApprovalsContent approvals={approvals} changedPaths={changedPaths} onFocusApprovals={onFocusApprovals ? handleFocusApprovals : undefined} />
          ) : null)}
        </div>
      </div>
    </aside>
  );
}
