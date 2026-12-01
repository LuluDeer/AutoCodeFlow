/**
 * 「上次执行」摘要的**唯一渲染实现**——桌面表格列与移动端卡片共用。
 *
 * 以前桌面列有「结果徽章 + 相对时间 + 耗时 + 执行详情深链」，移动端卡片只显示
 * `lastTriggerTime` 相对时间：同一份数据在两个视图里语义不对等（失败任务在
 * 375px 上看不到失败徽章，也点不进执行详情）。本模块把桌面列的渲染体原样
 * 外提，两个视图都调它，从此不会再漂移。
 */
import { Badge, Tooltip, Typography } from 'antd';
import { Link } from 'react-router-dom';
import type { Task } from '../../api/tasks';
import { formatDateTime, formatRelativeTime, formatDuration } from '../../utils/timeFormat';

const { Text } = Typography;
type TFunc = import('i18next').TFunction;
type ExecBadge = 'success' | 'processing' | 'error' | 'default' | 'warning';

/** 执行状态 → 徽章/文案（与 ExecutionsPage 的 STATUS_MAP 同口径，复用 execs.status.*）。 */
const EXEC_STATUS_MAP: Record<string, { badge: ExecBadge; labelKey: string }> = {
  pending: { badge: 'default', labelKey: 'execs.status.pending' },
  running: { badge: 'processing', labelKey: 'execs.status.running' },
  waiting: { badge: 'warning', labelKey: 'execs.status.waiting' },
  success: { badge: 'success', labelKey: 'execs.status.success' },
  failed: { badge: 'error', labelKey: 'execs.status.failed' },
  timeout: { badge: 'warning', labelKey: 'execs.status.timeout' },
  killed: { badge: 'error', labelKey: 'execs.status.killed' },
  cancelled: { badge: 'default', labelKey: 'execs.status.cancelled' },
};

/** 渲染上次执行摘要：有真实执行时含结果徽章/耗时/详情深链，无执行时按 lastTriggerTime 降级。 */
export function renderLastExecution(t: TFunc, r: Task) {
  const summary = r.lastExecution ?? null;
  const time = summary?.startTime ?? summary?.createdAt ?? r.lastTriggerTime;
  if (!time) {
    return (
      <Tooltip title={t('taskList.lastRun.neverTooltip')}>
        <Text type="secondary" style={{ fontSize: 12 }}>{t('taskList.lastRun.never')}</Text>
      </Tooltip>
    );
  }
  const cfg = summary ? EXEC_STATUS_MAP[summary.status] : null;
  const durationText = summary?.duration != null ? formatDuration(summary.duration, t) : null;
  const body = (
    <div style={{ minWidth: 0 }}>
      {summary && <Badge status={cfg?.badge ?? 'default'} text={cfg ? t(cfg.labelKey) : summary.status} />}
      <div style={{ fontSize: 12, lineHeight: 1.6 }}>
        <Tooltip title={formatDateTime(time)}>
          <Text type="secondary" style={{ fontSize: 12 }}>{formatRelativeTime(time, t)}</Text>
        </Tooltip>
        {durationText && <Text type="secondary" style={{ fontSize: 11, marginInlineStart: 6 }}>· {durationText}</Text>}
      </div>
    </div>
  );
  // 有真实执行记录 → 结果/时间整格直达该次执行详情（复用执行列表深链口径）
  if (summary?.id) {
    return (
      <Link
        to={`/tasks/${r.id}/executions/${summary.id}`}
        title={t('execs.action.detail')}
        style={{ display: 'block', minWidth: 0, color: 'inherit' }}
      >
        {body}
      </Link>
    );
  }
  return body;
}
