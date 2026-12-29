/**
 * 区5 最近执行（V5）：紧凑 `.cx-table`，一行一次执行。
 *
 * 行为不变：
 *   · 整行点击与「详情」链接都进执行详情（链接阻止冒泡，避免双跳）；
 *   · 读失败 → 本卡原位「状态暂不可用 + 重试」，不伪造 0 行；
 *   · 读成功但空 → 明确空态 + 去工作台发起；
 *   · 首屏加载 → 骨架，不是空白。
 *
 * 完整列表出口由页面卡片头统一提供（taskList.lastRunAll + palette.viewFullList），
 * 组件不再重复第二个同名链接。
 */
import type { KeyboardEvent } from 'react';
import { Button, Skeleton } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { TaskExecution } from '../../api/tasks';
import { formatDuration, formatShortTime } from '../../utils/timeFormat';
import '../../i18n';

interface RecentExecutionsTimelineProps {
  executions: TaskExecution[] | undefined;
  loading: boolean;
  error: unknown;
  projectId?: string;
  onRetry: () => void;
}

interface StatusMeta {
  key: string;
  className: string;
}

function statusMeta(status: string, t: TFunction): StatusMeta {
  switch (status) {
    case 'success':
      return { key: t('execs.status.success'), className: 'dash5-status--success' };
    case 'failed':
      return { key: t('execs.status.failed'), className: 'dash5-status--danger' };
    case 'timeout':
      return { key: t('execs.status.timeout'), className: 'dash5-status--danger' };
    case 'killed':
      return { key: t('execs.status.killed'), className: 'dash5-status--danger' };
    case 'running':
      return { key: t('execs.status.running'), className: 'dash5-status--info' };
    case 'pending':
      return { key: t('execs.status.pending'), className: 'dash5-status--neutral' };
    case 'waiting':
      return { key: t('execs.status.waiting'), className: 'dash5-status--neutral' };
    case 'cancelled':
      return { key: t('execs.status.cancelled'), className: 'dash5-status--muted' };
    default:
      return { key: t('dashboard.unknownError'), className: 'dash5-status--muted' };
  }
}

function summaryOf(row: TaskExecution, t: TFunction): string {
  if (row.errorMessage) return row.errorMessage;
  if (row.failureReason) return row.failureReason;
  if (row.status === 'success') return t('execs.status.success');
  if (row.status === 'running') return t('execs.status.running');
  return '—';
}

export default function RecentExecutionsTimeline({
  executions,
  loading,
  error,
  projectId,
  onRetry,
}: RecentExecutionsTimelineProps) {
  const { t } = useTranslation();
  const nav = useNavigate();

  if (error) {
    return (
      <div className="dash5-timeline-state" data-testid="dashboard-recent-executions-read-failed">
        <span>{t('dashboard.attention.unknown')}</span>
        <Button size="small" onClick={onRetry}>{t('dashboard.attention.retry')}</Button>
      </div>
    );
  }

  if (loading && !executions) {
    return (
      <div className="dash5-timeline-loading" data-testid="dashboard-recent-executions-loading">
        <Skeleton active title={false} paragraph={{ rows: 4 }} />
      </div>
    );
  }

  const rows = (executions ?? []).slice(0, 8);

  if (rows.length === 0) {
    return (
      <div className="cx-empty" data-testid="dashboard-recent-executions-empty">
        <span className="cx-empty-title">{t('console.dash.recentEmpty')}</span>
        <span className="cx-empty-desc">{t('console.dash.recentEmptyDesc')}</span>
        <Link className="cx-link" to="/workbench">
          {t('dashboard.openWorkbench')}
          <RightOutlined />
        </Link>
      </div>
    );
  }

  return (
    <div className="cx-table-wrap dash5-recent-wrap" data-testid="dashboard-recent-executions">
      <table className="cx-table dash5-recent-table">
        <colgroup>
          <col className="dash5-col-status" />
          <col />
          <col className="dash5-col-time" />
          <col className="dash5-col-duration" />
          <col className="dash5-col-result" />
          <col className="dash5-col-detail" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">{t('execs.col.status')}</th>
            <th scope="col">{t('execs.col.task')}</th>
            <th scope="col" className="dash5-col-time">{t('execs.col.startTime')}</th>
            <th scope="col" className="dash5-col-duration">{t('execs.col.duration')}</th>
            <th scope="col" className="dash5-col-result">{t('audit.col.result')}</th>
            <th scope="col"><span className="dash5-detail-label">{t('execs.action.detail')}</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const status = statusMeta(row.status, t);
            const summary = summaryOf(row, t);
            const href = `/tasks/${row.taskId}/executions/${row.id}${projectId ? `?project=${encodeURIComponent(projectId)}` : ''}`;
            const open = () => nav(href);
            return (
              <tr
                key={row.id}
                className="dash5-recent-row"
                data-testid="dashboard-recent-executions-row"
                tabIndex={0}
                onClick={open}
                onKeyDown={(event: KeyboardEvent<HTMLTableRowElement>) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    open();
                  }
                }}
              >
                <td>
                  <span
                    className={`dash5-status ${status.className}`}
                    data-testid="dashboard-recent-executions-status"
                  >
                    {status.key}
                  </span>
                </td>
                <td className="cx-strong dash5-recent-task" title={row.taskName || row.taskId}>
                  <span>{row.taskName || row.taskId}</span>
                </td>
                <td className="cx-muted dash5-col-time">{formatShortTime(row.startTime ?? row.createdAt)}</td>
                <td className="cx-num">{formatDuration(row.duration, t)}</td>
                <td className="cx-muted dash5-col-result dash5-recent-result" title={summary}>{summary}</td>
                <td>
                  <Link
                    className="cx-link dash5-recent-detail"
                    to={href}
                    data-testid="dashboard-recent-executions-detail"
                    aria-label={`${t('execs.action.detail')} · ${row.taskName || row.taskId}`}
                    onClick={event => event.stopPropagation()}
                  >
                    <span className="dash5-detail-label">{t('execs.action.detail')}</span>
                    <RightOutlined aria-hidden />
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
