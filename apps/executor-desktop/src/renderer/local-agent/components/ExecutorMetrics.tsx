/**
 * 工作台左下角执行器读数（共享小组件，接线由 lead 完成）。
 *
 * 数据源全部走 window.electronAPI 的可选桥，调用前 typeof 守卫；
 * 缺桥只显示「—」，不发 IPC、不建定时器。每 10 秒轮询，卸载清理订阅与定时器。
 * 汇总复用 pages/status/status-helpers.ts 的纯函数 summarizeToday（只读）。
 */
import React, { useEffect, useState } from 'react';
import { cn, StatusDot, type StatusTone } from '../../ui';
import { lt, type LtKey } from '../texts';
import { summarizeToday, type TodaySummaryRecord } from '../../pages/status/status-helpers';

export interface ExecutorMetricsProps {
  /** 不提供跳转时只显示摘要（已在状态监控）。 */
  onOpenExecutor?: () => void;
  /** 折叠后的图标轨只保留状态颜色点，不再把整条读数挤成一团。 */
  collapsed?: boolean;
}

interface MetricsBridge {
  getStatus?: () => Promise<unknown>;
  getHistory?: () => Promise<unknown>;
  onStatusChange?: (cb: (status: unknown) => void) => (() => void) | void;
  onHistoryChanged?: (cb: () => void) => (() => void) | void;
}

type MetricState = 'online' | 'offline' | 'starting' | 'stopped' | 'unknown';

/** 只进悬浮文案，不占可见宽度。 */
const STATE_KEY: Record<MetricState, LtKey> = {
  online: 'executorMetrics.state.online',
  offline: 'executorMetrics.state.offline',
  starting: 'executorMetrics.state.starting',
  stopped: 'executorMetrics.state.stopped',
  unknown: 'executorMetrics.state.unknown',
};

const STATE_TONE: Record<MetricState, StatusTone> = {
  online: 'success',
  offline: 'neutral',
  starting: 'warning',
  stopped: 'neutral',
  unknown: 'neutral',
};

function metricsBridge(): MetricsBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { electronAPI?: MetricsBridge }).electronAPI;
  return api && typeof api === 'object' ? api : null;
}

function normalizeState(snapshot: unknown): MetricState {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return 'unknown';
  const raw = (snapshot as { status?: unknown; running?: unknown });
  const value = typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : '';
  if (['online', 'running', 'connected', 'ready'].includes(value)) return 'online';
  if (['pending', 'starting', 'start', 'booting'].includes(value)) return 'starting';
  if (['stopped', 'stop'].includes(value)) return 'stopped';
  if (['offline', 'disconnected'].includes(value)) return 'offline';
  if (raw.running === true) return 'online';
  if (raw.running === false) return 'stopped';
  return 'unknown';
}

/** 三个读数胶囊只显示数字；完整名称仍走 aria-label / title（用户明确不要可见文字）。 */
function Metric({
  testId, label, value, className,
}: { testId: string; label: string; value: string; className: string }): React.JSX.Element {
  return (
    <span
      data-testid={testId}
      title={`${label} ${value}`}
      aria-label={`${label} ${value}`}
      className={cn(
        'inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1.5 text-ui-xs font-semibold tabular-nums leading-none',
        className,
      )}
    >
      {value}
    </span>
  );
}

export default function ExecutorMetrics({ onOpenExecutor, collapsed = false }: ExecutorMetricsProps): React.JSX.Element {
  const [state, setState] = useState<MetricState>('unknown');
  const [records, setRecords] = useState<readonly TodaySummaryRecord[] | null>(null);
  const [bridgeMissing, setBridgeMissing] = useState(false);

  useEffect(() => {
    const api = metricsBridge();
    const getStatus = api?.getStatus;
    const getHistory = api?.getHistory;
    // 两个读接口都不可用：不发 IPC、不订阅、不空转定时器。
    if (typeof getStatus !== 'function' && typeof getHistory !== 'function') {
      setBridgeMissing(true);
      return undefined;
    }

    let alive = true;
    const loadStatus = () => {
      if (typeof getStatus !== 'function') return;
      try {
        void Promise.resolve(getStatus()).then((snapshot) => {
          if (alive) setState(normalizeState(snapshot));
        }).catch(() => { if (alive) setState('unknown'); });
      } catch { if (alive) setState('unknown'); }
    };
    const loadHistory = () => {
      if (typeof getHistory !== 'function') return;
      try {
        void Promise.resolve(getHistory()).then((data) => {
          if (alive) setRecords(Array.isArray(data) ? data as readonly TodaySummaryRecord[] : []);
        }).catch(() => { if (alive) setRecords([]); });
      } catch { if (alive) setRecords([]); }
    };
    const refresh = () => { loadStatus(); loadHistory(); };
    refresh();

    const offStatus = typeof api?.onStatusChange === 'function'
      ? api.onStatusChange(refresh) : null;
    const offHistory = typeof api?.onHistoryChanged === 'function'
      ? api.onHistoryChanged(loadHistory) : null;
    const timer = setInterval(refresh, 10_000);

    return () => {
      alive = false;
      clearInterval(timer);
      if (typeof offStatus === 'function') offStatus();
      if (typeof offHistory === 'function') offHistory();
    };
  }, []);

  const summary = records === null ? null : summarizeToday(records, lt('modeSwitch.executor'));
  const detail = `${lt(STATE_KEY[state])} · ${summary
    ? lt('executorMetrics.detail', summary.total, summary.success, summary.failed, summary.running)
    : lt(bridgeMissing ? 'executorMetrics.bridgeMissing' : 'executorMetrics.unavailable')}`;
  const dash = '—';
  const Container = onOpenExecutor ? 'button' : 'div';
  const containerProps = onOpenExecutor
    ? { type: 'button' as const, onClick: onOpenExecutor }
    : { role: 'group' as const };

  if (collapsed) {
    return (
      <Container
        {...containerProps}
        aria-label={detail}
        title={detail}
        data-testid="executor-metrics"
        data-collapsed="true"
        className={cn(
          'app-no-drag inline-flex size-8 items-center justify-center rounded-lg',
          onOpenExecutor && 'transition-colors hover:bg-menu-hover cursor-pointer',
        )}
      >
        <StatusDot tone={STATE_TONE[state]} pulse={state === 'starting'} className="size-2 shrink-0" />
      </Container>
    );
  }

  return (
    <Container
      {...containerProps}
      aria-label={detail}
      title={detail}
      data-testid="executor-metrics"
      className={cn(
        'app-no-drag inline-flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg border border-border-subtle/80 bg-card/70 px-2 text-ui-xs text-fg-primary',
        onOpenExecutor && 'transition-colors hover:bg-menu-hover/70 cursor-pointer',
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <StatusDot tone={STATE_TONE[state]} pulse={state === 'starting'} className="size-1.5 shrink-0" />
        <span className="truncate text-fg-muted">{lt('executorMetrics.statusLabel')}</span>
        <span className="shrink-0 font-medium text-fg-primary">{lt(STATE_KEY[state])}</span>
      </span>
      <span className="flex min-w-0 flex-1 items-center justify-end gap-1.5 whitespace-nowrap">
        <Metric testId="executor-metrics-success" label={lt('executorMetrics.metric.success')}
          value={summary ? String(summary.success) : dash} className="bg-success-soft text-success" />
        <Metric testId="executor-metrics-failed" label={lt('executorMetrics.metric.failed')}
          value={summary ? String(summary.failed) : dash} className="bg-danger-soft text-danger" />
        <Metric testId="executor-metrics-running" label={lt('executorMetrics.metric.running')}
          value={summary ? String(summary.running) : dash} className="bg-warning-soft text-warning" />
      </span>
    </Container>
  );
}
