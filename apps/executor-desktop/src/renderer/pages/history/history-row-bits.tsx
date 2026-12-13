/**
 * 历史台账行/详情共用的展示件：状态徽章与文案、任务标签、时间/时长、
 * 执行 ID 复制按钮。从 HistoryPage.tsx 外提以控制页面体量（CR10-07）。
 */
import React from 'react';
import { createCfgTexts, formatLocaleDateTime, resolveRendererLocale } from '../../i18n';
import { formatDuration, startOf } from './history-nav';
import { formatRunningDuration, formatRunningMs } from '../status/status-helpers';
import { createHistoryTexts } from './history-copy';

const t = createHistoryTexts(createCfgTexts(resolveRendererLocale(() => navigator.language)));

export interface HistoryRowRecord {
  executionId: string;
  taskId: string;
  taskName: string;
  startTime: number;
  endTime?: number;
  status?: 'running' | 'success' | 'failed' | 'canceled' | 'error';
  exitCode?: number;
  errorMessage?: string;
}

export function formatHistoryTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '—';
  const d = new Date(ts);
  return formatLocaleDateTime(d, {
    ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
    month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  });
}

export function historyStatusBadge(status?: string) {
  // A-04（2026-10 审计）：「运行中」一词三色——历史徽章此前用 pending 黄，
  // 与「等待/启动中」语义冲突；统一状态色映射后运行中=蓝（badge-blue）。
  const map: Record<string, string> = {
    success: 'badge-success', failed: 'badge-error', running: 'badge-blue', canceled: 'badge-offline',
    error: 'badge-error',
  };
  const labels: Record<string, string> = {
    success: t('history.status.success'),
    failed: t('history.status.failed'),
    running: t('history.status.running'),
    canceled: t('history.status.canceled'),
    error: t('history.status.error'),
  };
  const cls = map[status || ''] || 'badge-offline';
  return <span className={`badge ${cls}`}>{labels[status || ''] || t('history.status.unknown')}</span>;
}

export function historyStatusText(status?: string): string {
  const labels: Record<string, string> = {
    success: t('history.status.success'),
    failed: t('history.status.failed'),
    running: t('history.status.running'),
    canceled: t('history.status.canceled'),
    error: t('history.status.error'),
  };
  return labels[status || ''] || t('history.status.unknown');
}

export function historyTaskLabelOf(r: HistoryRowRecord): string {
  return r.taskName || t('historyx.taskFilter.unnamed');
}

/** 行的时长文案：终态算差值；running 用推进的 now（T2 共享 ticker）。 */
export function historyRunDurationText(run: HistoryRowRecord, nowMs: number): string {
  if (run.endTime !== undefined) return formatDuration(run.endTime - run.startTime);
  if (run.status === 'running' && startOf(run) > 0) {
    return formatRunningDuration(
      startOf(run),
      formatRunningMs,
      (d) => t('history.run.runningFor', d),
      nowMs,
    ) ?? '—';
  }
  return '—';
}
