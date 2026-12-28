import type { ComponentType, CSSProperties, ReactNode } from 'react';
import { Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { TFunction } from 'i18next';
import type { Executor } from '../../api/executors';
import { isHeartbeatStale } from '../../utils/executorLiveness';
import {
  AnimatedMetricNumber,
  LiveStatusPulse,
  type LiveStatusTone,
} from '../ux';

const OFFLINE_ERROR_REASONS = new Set<string>([
  'stale_timeout',
  'no_heartbeat_409',
]);

const pickTone = (active: boolean, tone: LiveStatusTone): LiveStatusTone =>
  active ? tone : 'idle';

const pickValueClass = (active: boolean, mod: string): string =>
  active ? `cx-stat-value ${mod}` : 'cx-stat-value';

export function isExecutorDegraded(
  ex: Executor,
  heartbeatTimeoutMs: number,
): boolean {
  if (ex.status !== 'online') return false;
  const hbMs = Date.parse(String(ex.lastHeartbeat));
  if (Number.isFinite(hbMs) && isHeartbeatStale(hbMs, Date.now(), heartbeatTimeoutMs)) {
    return true;
  }
  return Number(ex.deadLetterCount) > 0 || ex.versionCompliant === false;
}

function renderGroupTagsCell(r: Executor) {
  const chips = [
    ...(r.groupName
      ? [{ key: `g:${r.groupName}`, text: r.groupName, cls: 'cx-res-group-chip' }]
      : []),
    ...(r.tags ?? []).map((text) => ({
      key: `t:${text}`,
      text,
      cls: 'cx-res-tag',
    })),
  ];
  if (chips.length === 0) {
    return <Typography.Text type="secondary">—</Typography.Text>;
  }
  const overflow = chips.slice(3).map((c) => c.text);
  return (
    <div className="cx-res-tag-list">
      {chips.slice(0, 3).map((chip) => (
        <span key={chip.key} className={chip.cls} title={chip.text}>
          {chip.text}
        </span>
      ))}
      {overflow.length > 0 && (
        <Tooltip title={overflow.join(', ')}>
          <span className="cx-res-tag-more">+{overflow.length}</span>
        </Tooltip>
      )}
    </div>
  );
}

export interface OfflineDiagnosisComponentProps {
  t: TFunction;
  status?: string;
  reason?: Executor['offlineReason'] | 'no_heartbeat_409';
  lastHeartbeat?: string | null;
  consecutiveHeartbeatMisses?: number | null;
}

export function enhanceExecutorStatusColumns(
  columns: ColumnsType<Executor>,
  t: TFunction,
  heartbeatTimeoutMs: number,
  Diagnosis: ComponentType<OfflineDiagnosisComponentProps>,
): ColumnsType<Executor> {
  const renderOverrides: Record<string, (v: string, r: Executor) => ReactNode> = {
    groupTags: (_v, r) => renderGroupTagsCell(r),
    status: (v, r) => {
      const isOnline = v === 'online';
      const pulseStatus: LiveStatusTone = isOnline
        ? isExecutorDegraded(r, heartbeatTimeoutMs)
          ? 'warning'
          : 'online'
        : pickTone(OFFLINE_ERROR_REASONS.has(String(r.offlineReason)), 'error');
      const hasDeadLetters = Number(r.deadLetterCount) > 0;
      return (
        <div className="cx-res-status-cell">
          <LiveStatusPulse
            status={pulseStatus}
            animate={isOnline}
            size="sm"
            label={isOnline ? t('execList.status.online') : t('execList.status.offline')}
            testId={`executor-status-pulse-${r.id}`}
          />
          <div className="cx-res-status-meta-row">
            <Diagnosis
              t={t}
              status={v}
              reason={r.offlineReason}
              lastHeartbeat={r.lastHeartbeat}
              consecutiveHeartbeatMisses={r.consecutiveHeartbeatMisses}
            />
            {r.dispatchMode === 'pull' && (
              <Tooltip title={t('execList.pullModeTooltip')}>
                <span className="cx-res-inline-meta">{t('execList.pullMode')}</span>
              </Tooltip>
            )}
            {hasDeadLetters && (
              <Tooltip title={t('execList.deadLetterTooltip')}>
                <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                  {t('execList.deadLetter', { count: r.deadLetterCount })}
                </Tag>
              </Tooltip>
            )}
            {r.versionCompliant === false && (
              <Tooltip title={t('execList.versionDriftTooltip')}>
                <Tag color="volcano" style={{ marginInlineEnd: 0 }}>
                  {t('execList.versionDrift')}
                </Tag>
              </Tooltip>
            )}
          </div>
        </div>
      );
    },
  };

  return columns.map((col) => {
    const key = String(col.key);
    return Object.prototype.hasOwnProperty.call(renderOverrides, key)
      ? { ...col, render: renderOverrides[key] }
      : col;
  });
}

export interface ExecutorSummaryStripProps {
  t: TFunction;
  total: number;
  onlineCount: number;
  offlineCount: number;
  degradedCount: number;
  runningTasks: number;
  statusFilter: string | undefined;
  onToggleStatus: (next: 'online' | 'offline') => void;
}

export function ExecutorSummaryStrip({
  t,
  total,
  onlineCount,
  offlineCount,
  degradedCount,
  runningTasks,
  statusFilter,
  onToggleStatus,
}: ExecutorSummaryStripProps) {
  const tiles = [
    {
      id: 'online',
      filter: 'online' as const,
      label: t('dashboard.kpi.onlineExecutors'),
      value: onlineCount,
      suffix: ` / ${total}`,
      tone: pickTone(onlineCount > 0, 'online'),
      animate: onlineCount > 0,
      valueClass: 'cx-stat-value cx-stat-value--accent',
      invert: false,
    },
    {
      id: 'offline',
      filter: 'offline' as const,
      label: t('execDetail.failure.executorOffline'),
      value: offlineCount,
      suffix: undefined,
      tone: pickTone(offlineCount > 0, 'error'),
      animate: false,
      valueClass: pickValueClass(offlineCount > 0, 'cx-stat-value--danger'),
      invert: true,
    },
    {
      id: 'degraded',
      filter: undefined,
      label: t('activation.quota.status.warn'),
      value: degradedCount,
      suffix: undefined,
      tone: pickTone(degradedCount > 0, 'warning'),
      animate: degradedCount > 0,
      valueClass: pickValueClass(degradedCount > 0, 'cx-stat-value--warn'),
      invert: true,
    },
    {
      id: 'running',
      filter: undefined,
      label: t('resPg.execDetail.summary.running'),
      value: runningTasks,
      suffix: undefined,
      tone: pickTone(runningTasks > 0, 'running'),
      animate: runningTasks > 0,
      valueClass: 'cx-stat-value',
      invert: false,
    },
  ];

  return (
    <div className="cx-stat-grid cx-res-fleet-stats" data-testid="executor-kpi-grid">
      {tiles.map((tile, idx) => {
        const active = tile.filter === statusFilter && tile.filter !== undefined;
        const style: CSSProperties & { '--stagger-index': number } = {
          '--stagger-index': idx,
        };
        if (tile.filter) style.cursor = 'pointer';
        if (active) style.borderColor = 'var(--acf-color-primary)';
        const inner = (
          <>
            <span className="cx-stat-label">
              <LiveStatusPulse
                status={tile.tone}
                animate={tile.animate}
                size="sm"
                label={tile.label}
                testId={`executor-kpi-${tile.id}-pulse`}
              />
            </span>
            <span className={tile.valueClass}>
              <AnimatedMetricNumber
                value={tile.value}
                suffix={tile.suffix}
                invertDeltaTone={tile.invert}
                testId={`executor-kpi-${tile.id}-value`}
              />
            </span>
          </>
        );
        if (tile.filter) {
          const targetFilter = tile.filter;
          // 读屏报告真实设备数，而非动画过渡期间的数字或分散的后缀。
          const count =
            targetFilter === 'online'
              ? t('resPg.execList.onlineOf', { online: onlineCount, total })
              : offlineCount;
          return (
            <button
              key={tile.id}
              type="button"
              className="cx-stat acf-surface-lift acf-stagger-item"
              data-testid={`executor-kpi-${tile.id}`}
              aria-label={`${tile.label} · ${count}`}
              aria-pressed={active}
              style={style}
              onClick={() => onToggleStatus(targetFilter)}
            >
              {inner}
            </button>
          );
        }
        return (
          <div
            key={tile.id}
            className="cx-stat acf-surface-lift acf-stagger-item"
            data-testid={`executor-kpi-${tile.id}`}
            style={style}
          >
            {inner}
          </div>
        );
      })}
    </div>
  );
}
