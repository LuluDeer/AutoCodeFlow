/**
 * SessionInspector 的「概览」与「审批与回退」Tab 内容。
 * 从 SessionInspector.tsx 原样拆出，DOM / data-testid / 行为保持不变。
 */
import React from 'react';
import { Eye, FolderOpen, Settings } from 'lucide-react';
import { Button } from '../../ui';
import { formatClock } from '../view-model';
import type { LocalApproval, LocalProviderView, LocalSession, LocalStep } from '../types';
import { t, StatusChip } from './shared';
import { lt } from '../texts';
import { ctxCost, ctxNumber, tCtx } from '../texts-context';
import { tRevert } from '../texts-revert';

export const SESSION_READ_ERROR_MARKER = 'local_agent_session_read_error';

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

export function OverviewContent({ activeSession, selectedProvider, relayReady, onOpenConfig }: OverviewContentProps): React.JSX.Element {
  const steps = activeSession.steps;
  const usageSteps = steps.filter((step) => step.usage);
  const prompt = usageSum(usageSteps, 'promptTokens');
  const completion = usageSum(usageSteps, 'completionTokens');
  const total = usageSum(usageSteps, 'totalTokens');

  return (
    <div className="space-y-2 text-ui-xs [&_h3]:text-ui-sm [&_h3]:font-semibold [&_h3]:text-fg-primary">
      {activeSession.error === SESSION_READ_ERROR_MARKER ? (
        <p
          className="rounded-lg border border-danger/30 bg-danger-soft/40 px-2.5 py-1.5 text-ui-xs text-danger"
          role="alert"
          data-testid="wb-session-read-error"
        >
          {lt('localWb4.rail.readErrorBody')}
        </p>
      ) : null}

      <section className="rounded-lg border border-border-subtle/80 bg-card/60 px-2.5 py-2 space-y-1.5">
        <h3>{t('localWb.inspector.state')}</h3>
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-2.5 gap-y-1">
          <dt className="text-ui-xs text-fg-muted">{t('localWb.inspector.status')}</dt>
          <dd className="flex justify-end"><StatusChip status={activeSession.status} text={t(`localWb.status.${activeSession.status}`)} /></dd>
          <dt className="text-ui-xs text-fg-muted">{t('localWb.inspector.model')}</dt>
          <dd className="truncate text-right font-mono text-ui-xs text-fg-primary tabular-nums" title={activeSession.model}>{activeSession.model}</dd>
          <dt className="text-ui-xs text-fg-muted">{t('localWb.inspector.created')}</dt>
          <dd className="text-right text-ui-xs text-fg-secondary tabular-nums">{formatClock(activeSession.createdAt)}</dd>
          <dt className="text-ui-xs text-fg-muted">{t('localWb.inspector.updated')}</dt>
          <dd className="text-right text-ui-xs text-fg-secondary tabular-nums">{formatClock(activeSession.updatedAt)}</dd>
        </dl>
      </section>

      <section className="rounded-lg border border-border-subtle/80 bg-card/60 px-2.5 py-2 space-y-1.5">
        <h3>{lt('localWb4.usage.session')}</h3>
        {steps.length === 0 ? (
          <p className="text-ui-xs text-fg-muted" data-testid="wb-usage-empty">{tCtx('ctx.usage.empty')}</p>
        ) : usageSteps.length === 0 ? (
          <p className="text-ui-xs text-fg-muted" data-testid="wb-usage-empty">{tCtx('ctx.usage.noUsage')}</p>
        ) : (
          <div className="space-y-1.5">
            <p className="text-ui-xs font-medium text-fg-primary tabular-nums" data-testid="wb-usage-summary">
              {tCtx('ctx.usage.summary', ctxNumber(prompt), ctxNumber(completion), ctxNumber(total))}
            </p>
            {/* 累计 token 不是当前上下文占用量，不能推算进度条。 */}
            {usageSteps.length === 1 ? (
              <p className="text-fg-muted tabular-nums">{tCtx('ctx.usage.cost', ctxCost(usageSteps[0].usage?.costUsd))}</p>
            ) : null}
            <details>
              <summary className="cursor-pointer rounded-md py-1 text-fg-secondary hover:text-fg-primary">
                {lt('localWb4.usage.details', usageSteps.length)}
              </summary>
              <ul className="max-h-40 divide-y divide-border-subtle overflow-y-auto">
                {usageSteps.map((step) => (
                  <li
                    key={step.seq}
                    className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 py-1.5 text-ui-xs text-fg-secondary tabular-nums"
                    data-testid="wb-usage-row"
                    data-step-seq={step.seq}
                  >
                    <span className="font-medium">#{step.seq}</span>
                    <span className="text-fg-muted">{tCtx('ctx.usage.cost', ctxCost(step.usage?.costUsd))}</span>
                    <span className="w-full">
                      {tCtx(
                        'ctx.usage.tokens',
                        ctxNumber(step.usage?.promptTokens),
                        ctxNumber(step.usage?.completionTokens),
                        ctxNumber(step.usage?.totalTokens),
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          </div>
        )}
      </section>

      <section className="rounded-lg border border-border-subtle/80 bg-card/60 px-2.5 py-2 space-y-1">
        <h3>{t('localWb.inspector.workspace')}</h3>
        <p className="flex items-center gap-1.5 truncate font-mono text-ui-xs font-medium text-fg-primary" title={activeSession.workspaceRoot}>
          <FolderOpen className="size-3.5 shrink-0 text-fg-muted" />
          <span className="truncate">{activeSession.workspaceRoot.split(/[\\/]/).pop() || activeSession.workspaceRoot}</span>
        </p>
        <p className="text-ui-xs text-fg-muted leading-snug">{t('localWb.inspector.workspaceHint')}</p>
      </section>

      <section className="rounded-lg border border-border-subtle/80 bg-card/60 px-2.5 py-2 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <h3>{t('localWb.inspector.provider')}</h3>
          <Button type="button" variant="ghost" size="xs" className="text-fg-muted hover:text-fg-primary" onClick={onOpenConfig}>
            <Settings className="size-3" />
            {lt('localWb4.action.settings')}
          </Button>
        </div>
        {selectedProvider ? (
          <dl className="grid grid-cols-[auto_1fr] items-center gap-x-2.5 gap-y-1">
            <dt className="text-ui-xs text-fg-muted">{t('localWb.inspector.providerName')}</dt>
            <dd className="truncate text-right text-ui-xs text-fg-primary">{selectedProvider.label}</dd>
            <dt className="text-ui-xs text-fg-muted">{t('localWb.inspector.providerUrl')}</dt>
            <dd className="truncate text-right font-mono text-ui-xs text-fg-secondary">{selectedProvider.baseUrlMasked || '—'}</dd>
            <dt className="text-ui-xs text-fg-muted">{t('localWb.inspector.providerKey')}</dt>
            <dd className="text-right text-ui-xs text-fg-secondary">{selectedProvider.apiKeyMasked ? t('localWb.inspector.keyReady') : t('localWb.inspector.keyMissing')}</dd>
          </dl>
        ) : (
          <p className="text-ui-xs text-fg-muted">{relayReady ? lt('localWb2.model.relay') : t('localWb.empty.noProvider')}</p>
        )}
      </section>
    </div>
  );
}

interface ApprovalHistoryProps {
  approvals: LocalApproval[];
}

function approvalStatusLabel(status: LocalApproval['status']): string {
  if (status === 'granted') return t('localWb.approval.granted');
  if (status === 'denied') return t('localWb.approval.denied');
  return t('localWb.status.waiting_approval');
}

function ApprovalHistory({ approvals }: ApprovalHistoryProps): React.JSX.Element {
  return (
    <section className="rounded-lg border border-border-subtle bg-card p-3 space-y-2.5" data-testid="inspector-approval-history">
      <h3 className="text-ui-xs font-semibold uppercase tracking-wider text-fg-muted">{lt('localWb4.inspector.approvalHistory')}</h3>
      {approvals.length === 0 ? (
        <p className="py-1 text-ui-xs text-fg-muted" data-testid="inspector-approval-history-empty">
          {lt('localWb4.inspector.approvalHistoryEmpty')}
        </p>
      ) : (
        <ul className="divide-y divide-border-subtle/70" data-testid="inspector-approval-history-list">
          {approvals.map((item) => {
            const reason = typeof item.reason === 'string' ? item.reason.trim() : '';
            return (
              <li
                key={item.key}
                className="py-2 first:pt-0 last:pb-0 space-y-1"
                data-testid="inspector-approval-history-row"
                data-status={item.status}
                data-created-at={item.createdAt}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-ui-sm font-medium text-fg-primary" title={item.title}>{item.title}</span>
                  <span className="shrink-0 text-ui-xs text-fg-muted tabular-nums">
                    {approvalStatusLabel(item.status)} · <time dateTime={item.createdAt}>{formatClock(item.createdAt)}</time>
                  </span>
                </div>
                {reason ? (
                  <p className="text-ui-xs text-fg-muted break-words" data-testid="inspector-approval-reason">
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

export function ApprovalsContent({ approvals, changedPaths, onFocusApprovals }: ApprovalsContentProps): React.JSX.Element {
  const pending = approvals.filter((item) => item.status === 'pending');
  return (
    <div className="space-y-2.5 text-ui-sm">
      <section className="rounded-lg border border-border-subtle bg-card p-3 space-y-2" data-testid="inspector-approvals-summary">
        <h3 className="text-ui-xs font-semibold uppercase tracking-wider text-fg-muted">{t('localWb.inspector.approvals')}</h3>
        <p className="text-ui-sm text-fg-secondary" data-testid="inspector-approval-count">
          {pending.length === 0 ? tRevert('ia.approvals.none') : tRevert('ia.approvals.count', pending.length)}
        </p>
        {pending.length > 0 && onFocusApprovals ? (
          <Button type="button" variant="secondary" size="xs" data-testid="inspector-approvals-jump" onClick={onFocusApprovals}>
            <Eye className="size-3" />
            {lt('localWb2.inspector.goApprovals')}
          </Button>
        ) : null}
      </section>

      <ApprovalHistory approvals={approvals} />

      <section className="rounded-lg border border-border-subtle bg-card p-3 space-y-1.5" data-testid="inspector-revert-note">
        <h3 className="text-ui-xs font-semibold uppercase tracking-wider text-fg-muted">{lt('localWb4.inspector.revert.title')}</h3>
        <p className="text-ui-xs text-fg-muted leading-relaxed">{tRevert('ia.revert.summary.readonly')}</p>
        <p className="text-ui-sm text-fg-secondary tabular-nums">
          {changedPaths.length === 0 ? tRevert('revert.summary.empty') : lt('localWb4.inspector.revert.count', changedPaths.length)}
        </p>
      </section>
    </div>
  );
}
