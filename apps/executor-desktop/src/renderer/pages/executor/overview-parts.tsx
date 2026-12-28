import React from 'react';
import { Play, Square } from 'lucide-react';
import { Button, cn, StatusDot, type StatusTone } from '../../ui';
import type { Lt, OverviewTextKey } from './overview-texts';

export type OverviewState = 'online' | 'offline' | 'pending' | 'stopped' | 'unknown';
export type HealthState = 'ok' | 'warn' | 'bad' | 'unknown';
export type AgentState = 'on' | 'off' | 'unknown';

export interface HealthRowView {
  id: string;
  label: string;
  state: HealthState;
  value: string;
  detail: string;
  updated: string;
}

export interface FailureRowView {
  id: string;
  name: string;
  time: string;
  reason: string;
}

const STATUS_LABEL: Record<OverviewState, OverviewTextKey> = {
  online: 'overview.status.online',
  offline: 'overview.status.offline',
  pending: 'overview.status.pending',
  stopped: 'overview.status.stopped',
  unknown: 'overview.status.unknown',
};
const STATUS_TONE: Record<OverviewState, StatusTone> = {
  online: 'success',
  offline: 'danger',
  pending: 'warning',
  stopped: 'neutral',
  unknown: 'neutral',
};
const CENTER_LABEL: Record<HealthState, OverviewTextKey> = {
  ok: 'overview.status.center.ok',
  warn: 'overview.status.center.warn',
  bad: 'overview.status.center.bad',
  unknown: 'overview.status.center.unknown',
};
const HEALTH_LABEL: Record<HealthState, OverviewTextKey> = {
  ok: 'overview.health.state.ok',
  warn: 'overview.health.state.warn',
  bad: 'overview.health.state.bad',
  unknown: 'overview.health.state.unknown',
};
const HEALTH_TONE: Record<HealthState, StatusTone> = {
  ok: 'success',
  warn: 'warning',
  bad: 'danger',
  unknown: 'neutral',
};
const AGENT_LABEL: Record<AgentState, OverviewTextKey> = {
  on: 'overview.status.agent.on',
  off: 'overview.status.agent.off',
  unknown: 'overview.status.agent.unknown',
};
const HEALTH_CLASS: Record<HealthState, string> = {
  ok: 'bg-success-soft text-success',
  warn: 'bg-warning-soft text-warning',
  bad: 'bg-danger-soft text-danger',
  unknown: 'bg-subtle text-fg-secondary border border-border-subtle',
};
const HEALTH_ORDER: Record<HealthState, number> = { bad: 0, warn: 1, ok: 2, unknown: 2 };

function successRate(total: number | null, success: number | null): number | null {
  if (total === null || total <= 0 || success === null) return null;
  return Math.round((success / total) * 100);
}

function SectionTitle({ title, action, t }: {
  title: string;
  action?: React.JSX.Element;
  t: Lt;
}): React.JSX.Element {
  return (
    <div className="mb-3 flex min-w-0 items-center justify-between gap-2">
      <h2 className="truncate text-ui-base font-semibold text-fg-primary">{title}</h2>
      {action ?? <span className="text-ui-caption text-fg-subtle">{t('overview.dash')}</span>}
    </div>
  );
}

/** 读取失败时的专用错误条：只给原因 + 重试，不冒充正常空态。 */
function LoadErrorBar({ message, onRetry, retryLabel }: {
  message: string;
  onRetry?: () => void;
  retryLabel: string;
}): React.JSX.Element {
  return (
    <div role="alert" data-testid="overview-load-error"
      className="flex min-w-0 items-center justify-between gap-2 rounded-control border border-danger/25 bg-danger-soft px-3 py-2 text-ui-caption text-danger">
      <span className="min-w-0 break-words" title={message}>{message}</span>
      {onRetry ? (
        <Button size="xs" variant="secondary" onClick={onRetry} data-testid="overview-load-retry">{retryLabel}</Button>
      ) : null}
    </div>
  );
}

export function StatusBelt(props: {
  state: OverviewState;
  center: HealthState;
  agent: AgentState;
  port: number | null;
  running: number | null;
  limit: number | null;
  /**
   * C3（W31）：running/limit 是否来自**回落**口径（history:get + 本地配置）。
   * true 时在并发数字旁标「近似」——权威面是执行器 /health，取不到才走这里。
   */
  approx?: boolean;
  centerHost: string;
  failed?: number | null;
  canStart: boolean;
  canStop: boolean;
  acting: 'start' | 'stop' | null;
  bridgeMissing?: boolean;
  onStart(): void;
  onStop(): void;
  t: Lt;
}): React.JSX.Element {
  const { t, acting } = props;
  const dash = t('overview.dash');
  const [confirmingStop, setConfirmingStop] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const confirmRef = React.useRef<HTMLButtonElement>(null);
  const cancelRef = React.useRef<HTMLButtonElement>(null);
  const wasConfirming = React.useRef(false);
  const failed = props.failed ?? null;
  const centerValue = props.centerHost
    ? `${t(CENTER_LABEL[props.center])} · ${props.centerHost}`
    : t(CENTER_LABEL[props.center]);
  const portText = props.port === null ? dash : String(props.port);
  const concurrencyText = `${props.running ?? dash}/${props.limit ?? dash}`;
  const approxText = props.approx ? ` · ${t('overview.status.approx')}` : '';
  const capacityText = `${t('overview.status.concurrency')} ${concurrencyText} · ${t('overview.status.port')} ${portText}`;
  const pendingText = failed === null ? dash : t('overview.hero.pending', failed);
  const stopMode = props.state === 'online' || props.state === 'pending' || props.canStop;
  React.useEffect(() => {
    if (!stopMode) { setConfirmingStop(false); return; }
    if (confirmingStop) {
      wasConfirming.current = true;
      const confirmDisabled = !props.canStop || acting !== null;
      (confirmDisabled ? cancelRef.current : confirmRef.current)?.focus();
    } else if (wasConfirming.current) {
      wasConfirming.current = false;
      triggerRef.current?.focus();
    }
  }, [confirmingStop, stopMode, props.canStop, acting]);
  React.useEffect(() => {
    if (!confirmingStop) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setConfirmingStop(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [confirmingStop]);

  return (
    <section data-testid="overview-status-belt"
      className="min-w-0 rounded-card border border-border-subtle bg-panel p-4">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-4">
        <div className="grid min-w-0 flex-[1_1_430px] grid-cols-2 gap-x-4 gap-y-3 @min-[520px]:grid-cols-[1fr_1.6fr_1fr] lg:grid-cols-3">
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="flex h-5 min-w-0 items-center gap-1.5 text-ui-caption text-fg-muted">
              <StatusDot tone={STATUS_TONE[props.state]} className="size-2.5" />
              <span className="truncate">{t('overview.status.label')}</span>
            </span>
            <span className="text-ui-xl font-semibold leading-none text-fg-primary">{t(STATUS_LABEL[props.state])}</span>
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="flex h-5 min-w-0 items-center gap-1.5 text-ui-caption text-fg-muted">
              <span className="truncate">{t('overview.hero.capacity')}</span>
            </span>
            <span className="flex min-w-0 flex-wrap items-baseline">
              <span className="min-w-0 text-ui-base font-semibold leading-snug tabular-nums text-fg-primary" title={capacityText}>{capacityText}</span>
              {approxText ? (
                <span
                  data-testid="overview-concurrency-approx"
                  className="shrink-0 text-ui-caption text-fg-muted"
                  title={t('overview.status.approxHint')}
                >
                  {approxText}
                </span>
              ) : null}
            </span>
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="flex h-5 min-w-0 items-center gap-1.5 text-ui-caption text-fg-muted">
              <span className="truncate">{t('overview.hero.pendingLabel')}</span>
            </span>
            <span className={cn('min-w-0 text-ui-base font-semibold leading-snug tabular-nums',
              failed !== null && failed > 0 ? 'text-danger' : 'text-fg-primary')}>{pendingText}</span>
          </div>
        </div>
        <div className="app-no-drag flex max-w-full flex-wrap items-center gap-2">
          {stopMode ? (
            confirmingStop ? (
              <>
                <span className="max-w-[14rem] text-ui-caption text-fg-muted">{t('overview.action.stopConfirmHint')}</span>
                <Button size="sm" variant="danger-subtle"
                  ref={confirmRef}
                  onClick={() => { setConfirmingStop(false); props.onStop(); }}
                  disabled={!props.canStop || acting !== null} title={t('overview.action.stopHint')}
                  data-testid="overview-stop-confirm" aria-label={t('overview.action.stop')}>
                  <Square aria-hidden="true" />
                  {t('overview.action.confirmStop')}
                </Button>
                <Button size="sm" variant="ghost" ref={cancelRef} onClick={() => setConfirmingStop(false)}
                  data-testid="overview-stop-cancel">
                  {t('overview.action.cancel')}
                </Button>
              </>
            ) : (
              <Button size="sm" variant="danger-subtle" ref={triggerRef} onClick={() => setConfirmingStop(true)}
                disabled={!props.canStop || acting !== null} title={t('overview.action.stopHint')}
                data-testid="overview-stop" aria-label={t('overview.action.stop')}>
                <Square aria-hidden="true" />
                {acting === 'stop' ? t('overview.action.stopping') : t('overview.action.stop')}
              </Button>
            )
          ) : (
            <Button size="sm" variant="primary" onClick={props.onStart}
              disabled={!props.canStart || acting !== null} title={t('overview.action.startHint')}
              data-testid="overview-start" aria-label={t('overview.action.start')}>
              <Play aria-hidden="true" />
              {acting === 'start' ? t('overview.action.starting') : t('overview.action.start')}
            </Button>
          )}
        </div>
      </div>
      <div className="mt-4 flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1 border-t border-border-subtle pt-3 text-ui-caption text-fg-muted">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <StatusDot tone={HEALTH_TONE[props.center]} className="size-1.5" />
          <span>{t('overview.status.center')}</span>
          <span className="min-w-0 truncate text-fg-secondary" title={centerValue}>{centerValue}</span>
        </span>
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <StatusDot tone={props.agent === 'on' ? 'accent' : 'neutral'} className="size-1.5" />
          <span>{t('overview.status.agent')}</span>
          <span className="text-fg-secondary">{t(AGENT_LABEL[props.agent])}</span>
        </span>
      </div>
    </section>
  );
}

export function KpiRow(props: {
  total: number | null;
  success: number | null;
  failed: number | null;
  running: number | null;
  t: Lt;
}): React.JSX.Element {
  const { t } = props;
  const dash = t('overview.dash');
  const rate = successRate(props.total, props.success);
  const items: Array<{ id: string; label: string; value: string | number; hint: string; tone?: StatusTone }> = [
    { id: 'total', label: t('overview.kpi.total'), value: props.total ?? dash, hint: t('overview.kpi.totalHint') },
    { id: 'success', label: t('overview.kpi.success'), value: props.success ?? dash, hint: t('overview.kpi.successHint'), tone: 'success' },
    { id: 'failed', label: t('overview.kpi.failed'), value: props.failed ?? dash, hint: t('overview.kpi.failedHint'), tone: 'danger' },
    { id: 'running', label: t('overview.kpi.running'), value: props.running ?? dash, hint: t('overview.kpi.runningHint'), tone: 'warning' },
  ];
  return (
    <section data-testid="overview-kpi"
      className="min-w-0 rounded-card border border-border-subtle bg-panel p-4">
      <div className="mb-3 flex min-w-0 flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-ui-base font-semibold text-fg-primary">{t('overview.kpi.title')}</h2>
        <span className="text-ui-caption tabular-nums text-fg-muted">
          {t('overview.kpi.successRate')}{' '}
          <span className="font-semibold text-fg-primary">{rate === null ? dash : `${rate}%`}</span>
        </span>
      </div>
      <div className="grid min-w-0 grid-cols-2 gap-y-3 @min-[450px]:grid-cols-4 @min-[450px]:divide-x @min-[450px]:divide-border-subtle">
        {items.map((item) => (
          <div key={item.id} data-testid={`overview-kpi-${item.id}`}
            className="flex min-w-0 flex-col gap-1 px-3 first:pl-0 @max-[450px]:odd:pl-0" title={item.hint}>
            <span className="flex h-5 min-w-0 items-center gap-1.5 text-ui-caption text-fg-muted">
              {item.tone ? <StatusDot tone={item.tone} className="size-1.5" /> : null}
              <span className="truncate">{item.label}</span>
            </span>
            <span className={cn('text-ui-xl font-semibold leading-tight tabular-nums',
              item.id === 'failed' && Number(item.value) > 0 ? 'text-danger' : 'text-fg-primary')}>{item.value}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

export function HealthMatrix(props: {
  rows: readonly HealthRowView[] | null;
  updated?: string;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  t: Lt;
}): React.JSX.Element {
  const { t } = props;
  const updated = props.updated ?? props.rows?.[0]?.updated ?? '';
  return (
    <section data-testid="overview-health" className="min-w-0 rounded-card border border-border-subtle bg-panel p-4">
      <SectionTitle title={t('overview.health.title')} t={t}
        action={<span className="text-ui-caption tabular-nums text-fg-muted">{updated ? t('overview.updated', updated) : t('overview.dash')}</span>} />
      <div className="grid grid-cols-[minmax(5.5rem,1fr)_minmax(8rem,1.5fr)_minmax(0,1.2fr)] gap-x-3 border-b border-border-subtle pb-2 text-ui-caption font-medium text-fg-muted">
        <span>{t('overview.health.column.item')}</span>
        <span>{t('overview.health.column.state')}</span>
        <span>{t('overview.health.column.detail')}</span>
      </div>
      {props.error ? (
        <LoadErrorBar message={props.error} onRetry={props.onRetry} retryLabel={t('overview.health.retry')} />
      ) : props.rows === null || props.rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-6 text-center text-ui-caption text-fg-muted">
          <span>{props.loading ? t('overview.health.loading') : t('overview.health.empty')}</span>
          {!props.loading && props.onRetry ? (
            <Button size="xs" variant="secondary" onClick={props.onRetry}>{t('overview.health.retry')}</Button>
          ) : null}
        </div>
      ) : (
        <div className="divide-y divide-border-subtle">
          {[...props.rows].sort((a, b) => HEALTH_ORDER[a.state] - HEALTH_ORDER[b.state]).map((row) => (
            <div key={row.id} data-testid={`overview-health-${row.id}`}
              className="grid grid-cols-[minmax(5.5rem,1fr)_minmax(8rem,1.5fr)_minmax(0,1.2fr)] items-center gap-x-3 py-2 text-ui-caption">
              <span className="font-medium text-fg-primary [overflow-wrap:anywhere]">{row.label}</span>
              <span className={cn('inline-flex w-fit max-w-full items-center gap-1.5 rounded-pill px-2 py-0.5 font-medium', HEALTH_CLASS[row.state])}>
                <StatusDot tone={HEALTH_TONE[row.state]} className="size-1.5" />
                <span className="min-w-0 [overflow-wrap:anywhere]" title={t(HEALTH_LABEL[row.state])}>{row.value || t('overview.dash')}</span>
              </span>
              <span className="min-w-0 text-fg-secondary [overflow-wrap:anywhere]" title={row.detail || row.value}>
                {row.detail || t('overview.dash')}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function FailureList(props: {
  rows: readonly FailureRowView[] | null;
  error?: string | null;
  loading?: boolean;
  onOpenHistory(executionId?: string): void;
  onRetry?: () => void;
  onOpenLog?: () => void;
  t: Lt;
}): React.JSX.Element {
  const { t } = props;
  return (
    <section data-testid="overview-failures" className="min-w-0 rounded-card border border-border-subtle bg-panel p-4 @max-[650px]:order-first">
      <SectionTitle title={t('overview.failure.title')} t={t}
        action={
          <Button size="xs" variant="ghost" onClick={() => props.onOpenHistory()}
            data-testid="overview-failures-all" aria-label={t('overview.failure.openAll')}>
            {t('overview.failure.openAll')}
          </Button>
        } />
      {props.error ? (
        <LoadErrorBar message={props.error} onRetry={props.onRetry} retryLabel={t('overview.retry')} />
      ) : props.rows === null || props.rows.length === 0 ? (
        <div className="py-6 text-center text-ui-caption text-fg-muted">
          {props.loading ? t('overview.failure.loading') : t('overview.failure.empty')}
        </div>
      ) : (
        <div>
          <div className="sr-only">
            <span>{t('overview.failure.column.name')}</span>
            <span>{t('overview.failure.column.time')}</span>
            <span>{t('overview.failure.column.reason')}</span>
          </div>
          <div className="divide-y divide-border-subtle border-t border-border-subtle">
            {props.rows.map((row) => (
              <button key={row.id} type="button" onClick={() => props.onOpenHistory(row.id)}
                data-testid={`overview-failure-${row.id}`} title={t('overview.failure.openDetail')}
                className="-mx-2 grid w-[calc(100%+1rem)] min-w-0 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 rounded-sm px-2 py-2.5 text-left transition-colors hover:bg-menu-hover">
                <span className="truncate text-ui-base font-medium text-fg-primary" title={row.name}>{row.name}</span>
                <span className="text-ui-caption tabular-nums text-fg-muted">{row.time}</span>
                <span className="col-span-full line-clamp-2 text-ui-caption text-fg-secondary [overflow-wrap:anywhere]" title={row.reason}>{row.reason}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export function LogTail(props: {
  lines: readonly string[];
  waiting: boolean;
  error?: string | null;
  loading?: boolean;
  onRetry?: () => void;
  onOpen(): void;
  t: Lt;
}): React.JSX.Element {
  const { t } = props;
  return (
    <section data-testid="overview-log-tail" className="min-w-0 rounded-card border border-border-subtle bg-panel p-4">
      <SectionTitle title={t('overview.logs.title')} t={t}
        action={
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-ui-caption tabular-nums text-fg-subtle">{t('overview.logs.count', props.lines.length)}</span>
            <Button size="xs" variant="ghost" onClick={props.onOpen}
              data-testid="overview-logs-open" aria-label={t('overview.logs.open')}>
              {t('overview.logs.open')}
            </Button>
          </div>
        } />
      {props.error ? (
        <LoadErrorBar message={props.error} onRetry={props.onRetry} retryLabel={t('overview.retry')} />
      ) : props.lines.length === 0 ? (
        <div className="py-4 text-center text-ui-caption text-fg-muted">
          {props.loading ? t('overview.logs.loading')
            : props.waiting ? t('overview.logs.waiting') : t('overview.logs.empty')}
        </div>
      ) : (
        <div className="h-[200px] min-w-0 overflow-y-auto rounded-control bg-[var(--log-bg)] px-3 py-2 font-mono text-ui-caption leading-relaxed text-[var(--log-fg)]">
          {props.lines.map((line, index) => {
            const number = String(index + 1).padStart(2, '0');
            const stamped = /^\s*\[/.test(line);
            const tone = /\b(error|failed)\b/i.test(line)
              ? 'text-[var(--log-error)]'
              : /\bwarn(ing)?\b/i.test(line) ? 'text-[var(--log-warn)]' : '';
            return (
              <div key={`${index}-${line.slice(0, 24)}`} data-line={number}
                className={cn('flex min-w-0 gap-2 whitespace-pre-wrap break-words', tone)}>
                {stamped ? null : (
                  <span aria-hidden="true" className="w-5 shrink-0 select-none text-right tabular-nums opacity-60">{number}</span>
                )}
                <span className="min-w-0 break-words">{line}</span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
