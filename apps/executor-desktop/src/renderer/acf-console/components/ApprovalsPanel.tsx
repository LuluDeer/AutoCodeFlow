/** AcfConsole 待审批区：授权/拒绝、拒绝理由输入与逐行重试。 */
import React from 'react';
import { Check, Lock, X } from 'lucide-react';
import { formatLocaleDateTime } from '../../i18n';
import { approvalStatusToken } from '../view-model';
import type { ApprovalView } from '../types';
import { tGate } from '../texts-gate';
import { Button, Input } from '../../ui';
import { EmptyState, ErrorBar, SectionCard, StatusBadge, shortId, t } from './shared';

export interface ApprovalsPanelProps {
  /** 审批端点类级 ADMIN-only；false 时整区只读并隐藏所有决策按钮。 */
  admin: boolean;
  items: ApprovalView[];
  loading: boolean;
  error: string | null;
  rowBusy: string | null;
  rowErrors: Record<string, string | null>;
  denyReasons: Record<string, string>;
  onRefresh: () => void;
  onDecide: (item: ApprovalView, decision: 'grant' | 'deny') => void;
  onDenyReasonChange: (identity: string, reason: string) => void;
  onRetryRow: (key: string) => void;
}

/** 审批时间统一走本地化短格式（替代原始 ISO UTC）。 */
function approvalTimeText(value: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return formatLocaleDateTime(date, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function ApprovalsPanel({
  admin,
  items,
  loading,
  error,
  rowBusy,
  rowErrors,
  denyReasons,
  onRefresh,
  onDecide,
  onDenyReasonChange,
  onRetryRow,
}: ApprovalsPanelProps): React.JSX.Element {
  const [denyOpenFor, setDenyOpenFor] = React.useState<string | null>(null);
  const denyInputRefs = React.useRef<Record<string, HTMLInputElement | null>>({});
  const denyTriggerRefs = React.useRef<Record<string, HTMLButtonElement | null>>({});

  React.useEffect(() => {
    if (!denyOpenFor) return;
    denyInputRefs.current[denyOpenFor]?.focus();
  }, [denyOpenFor]);

  const closeDenyDrawer = (identity: string, refocusTrigger = false): void => {
    setDenyOpenFor((prev) => (prev === identity ? null : prev));
    if (refocusTrigger && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        denyTriggerRefs.current[identity]?.focus();
      });
    } else if (refocusTrigger) {
      denyTriggerRefs.current[identity]?.focus();
    }
  };

  return (
    <SectionCard
      title={t('acfConsole.approval.title')}
      desc={t('acfConsole.approval.desc')}
      loading={loading}
      error={error}
      onRefresh={onRefresh}
      refreshHidden={!admin}
      flush={admin && items.length > 0}
    >
      {!admin ? (
        <div
          className="flex items-center gap-2 rounded-card border border-border-subtle bg-sidebar/40 px-3.5 py-2.5 text-ui-xs text-fg-secondary"
          role="status"
          data-testid="acfc-gate-approvals"
        >
          <Lock className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
          <span>
            <strong className="font-semibold text-fg-primary">{tGate('gate.adminRequired')}</strong> · {tGate('gate.approvals')}
          </span>
        </div>
      ) : items.length === 0 ? (
        <EmptyState text={t('acfConsole.approval.empty')} />
      ) : (
        <ul className="space-y-2.5 p-4">
          {items.map((item) => {
            const errorKey = `approval:${item.identity}`;
            const busy = rowBusy === errorKey;
            const denyOpen = denyOpenFor === item.identity;
            const denyReason = (denyReasons[item.identity] ?? '').trim();
            const timeText = approvalTimeText(item.createdAt);
            return (
              <li
                className="rounded-card border border-border-subtle bg-card/80 px-4 py-3 transition-colors hover:bg-card"
                key={item.identity}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-ui-base font-semibold leading-snug text-fg-primary">
                        {item.reason || (item.toolName ? `${t('acfConsole.label.tool')} ${item.toolName}` : t('acfConsole.approval.title'))}
                      </h3>
                      <StatusBadge
                        token={approvalStatusToken(item.status)}
                        label={t(`acfConsole.status.${approvalStatusToken(item.status)}`)}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-ui-xs text-fg-subtle tabular-nums">
                      <span>{shortId(item.sessionId)} · {item.key}</span>
                      {item.toolName ? <span>· {t('acfConsole.label.tool')}: {item.toolName}</span> : null}
                      {timeText ? (
                        <span title={formatLocaleDateTime(new Date(item.createdAt))}>· {timeText}</span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      className="h-7 rounded-lg px-2.5 text-accent-fg"
                      data-testid={`acfc-approval-grant-${item.identity}`}
                      disabled={Boolean(rowBusy)}
                      loading={busy}
                      onClick={() => {
                        if (denyOpen) setDenyOpenFor(null);
                        onDecide(item, 'grant');
                      }}
                    >
                      {!busy && <Check className="size-3.5" />}
                      <span>{busy ? t('acfConsole.action.working') : t('acfConsole.action.grant')}</span>
                    </Button>
                    <Button
                      ref={(el) => { denyTriggerRefs.current[item.identity] = el; }}
                      type="button"
                      variant="danger-subtle"
                      size="sm"
                      className="h-7 rounded-lg px-2.5"
                      data-testid={`acfc-approval-deny-${item.identity}`}
                      aria-expanded={denyOpen}
                      disabled={Boolean(rowBusy)}
                      onClick={() => setDenyOpenFor(denyOpen ? null : item.identity)}
                    >
                      <X className="size-3.5" />
                      <span>{t('acfConsole.action.deny')}</span>
                    </Button>
                  </div>
                </div>

                <div className={denyOpen ? 'mt-3 space-y-2 border-t border-border-subtle pt-3' : 'hidden'}>
                  <span className="inline-flex items-center gap-1 text-ui-xs text-fg-subtle">
                    {t('acfConsole.approval.denyReasonLabel')}
                    <span className="text-danger" aria-hidden="true">*</span>
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      ref={(el) => { denyInputRefs.current[item.identity] = el; }}
                      inputSize="sm"
                      className="h-7 min-h-[var(--control-h-sm)] flex-1 min-w-[200px] rounded-lg text-ui-xs"
                      value={denyReasons[item.identity] ?? ''}
                      placeholder={t('acfConsole.approval.reasonPlaceholder')}
                      aria-label={t('acfConsole.approval.reasonPlaceholder')}
                      onChange={(e) => onDenyReasonChange(item.identity, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (!rowBusy && denyReason.length > 0) {
                            onDecide(item, 'deny');
                          }
                          return;
                        }
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          closeDenyDrawer(item.identity, true);
                        }
                      }}
                      disabled={Boolean(rowBusy)}
                    />
                    <div className="ml-auto flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 rounded-lg px-2.5"
                        onClick={() => closeDenyDrawer(item.identity, true)}
                      >
                        <span>{t('ui.cancel')}</span>
                      </Button>
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        className="h-7 rounded-lg px-2.5"
                        data-testid={`acfc-approval-deny-confirm-${item.identity}`}
                        disabled={Boolean(rowBusy) || denyReason.length === 0}
                        loading={busy}
                        onClick={() => onDecide(item, 'deny')}
                      >
                        {!busy && <X className="size-3.5" />}
                        <span>{busy ? t('acfConsole.action.working') : tGate('approval.confirmDeny')}</span>
                      </Button>
                    </div>
                  </div>
                </div>

                <ErrorBar message={rowErrors[errorKey] ?? null} onRetry={() => onRetryRow(errorKey)} />
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}
