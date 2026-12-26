import { Tag, Tooltip } from 'antd';
import { HistoryOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { formatDateTime, formatRelativeTime } from '../../utils/timeFormat';

export interface ExecutorRetentionBadgeProps {
  logRetentionDays?: number | null;
  oldestLogAt?: string | null;
}

/**
 * Wave 41 Slice F (F-2): Displays executor log retention policy & oldest
 * retained log timestamp on the Executor Detail header when reported.
 */
export default function ExecutorRetentionBadge({
  logRetentionDays,
  oldestLogAt,
}: ExecutorRetentionBadgeProps) {
  const { t } = useTranslation();
  const hasDays = typeof logRetentionDays === 'number' && logRetentionDays > 0;
  const hasOldest = typeof oldestLogAt === 'string' && oldestLogAt.trim().length > 0;

  if (!hasDays && !hasOldest) {
    return null;
  }

  const oldestAbsolute = hasOldest ? formatDateTime(oldestLogAt) : null;
  const oldestRelative = hasOldest ? formatRelativeTime(oldestLogAt, t) : null;

  const segments: string[] = [];
  if (hasDays) {
    segments.push(t('executorDetail.retention.badgeDays', { days: logRetentionDays }));
  }
  if (oldestRelative) {
    segments.push(t('executorDetail.retention.oldest', { relative: oldestRelative }));
  } else if (hasDays) {
    segments.push(t('executorDetail.retention.oldestNone'));
  }

  const tooltipText = [
    hasDays
      ? t('executorDetail.retention.tooltipPolicy', { days: logRetentionDays })
      : null,
    oldestAbsolute
      ? t('executorDetail.retention.tooltipOldest', { time: oldestAbsolute })
      : hasDays
        ? t('executorDetail.retention.tooltipEmpty')
        : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Tooltip title={tooltipText}>
      <Tag
        color="blue"
        icon={<HistoryOutlined />}
        data-testid="executor-retention-badge"
        style={{ marginInlineEnd: 0, fontWeight: 400 }}
      >
        {segments.join(' · ')}
      </Tag>
    </Tooltip>
  );
}
