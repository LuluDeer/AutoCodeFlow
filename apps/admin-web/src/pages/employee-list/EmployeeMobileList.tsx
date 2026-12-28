/**
 * 员工列表 · 移动端卡片（≤768px 结构级降级，AR-381-04）。
 *
 * 桌面表在 375px 需要 700px 内部横滚，状态/更新时间两列首屏不可见。卡片按
 * 首查信息组织：名称+状态 / 岗位（有则显示）/ 更新时间 / 操作（详情、归档），
 * 与桌面共用同一份数据与归档确认逻辑（页面传入回调，卡片不复制写操作）。
 */
import { Button, Tag, Tooltip } from 'antd';
import type { ReactNode } from 'react';
import { EyeOutlined, LockOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { Employee, EmployeeStatus } from '../../api/employees';
import { formatRelativeTime } from '../../utils/timeFormat';
import PageSkeleton, { shouldShowPageSkeleton } from '../../components/PageSkeleton';

const STATUS_COLORS: Record<EmployeeStatus, string> = {
  draft: 'default',
  published: 'green',
  archived: 'default',
};

export interface EmployeeMobileListProps {
  rows: Employee[];
  loading: boolean;
  error: unknown;
  emptyState: ReactNode;
  statusLabel: (status: EmployeeStatus) => string;
  onOpen: (id: string) => void;
  onArchive: (employee: Employee) => void;
}

export default function EmployeeMobileList({
  rows,
  loading,
  error,
  emptyState,
  statusLabel,
  onOpen,
  onArchive,
}: EmployeeMobileListProps) {
  const { t } = useTranslation();

  if (shouldShowPageSkeleton(loading, error, rows.length)) {
    return (
      <div data-testid="employee-mobile-list">
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  if (rows.length === 0) {
    // 读失败由页面级 StateError 承接，卡片区不再伪造空态。
    if (error) return null;
    return <div data-testid="employee-mobile-list">{emptyState}</div>;
  }

  return (
    <div
      data-testid="employee-mobile-list"
      className="cx-mobile-cards employee-cards"
    >
      {rows.map((record) => (
        <article key={record.id} data-testid={`employee-mobile-card-${record.id}`}>
          <div className="employee-mobile-card-head">
            <Link
              to={`/employees/${record.id}`}
              title={record.name}
              className="employee-mobile-card-name"
            >
              <span>{record.name}</span>
            </Link>
            <Tag color={STATUS_COLORS[record.status] || 'default'} style={{ marginInlineEnd: 0 }}>
              {statusLabel(record.status)}
            </Tag>
          </div>
          {record.title && <div className="employee-role">{record.title}</div>}
          <div className="employee-mobile-card-actions">
            <time dateTime={record.updatedAt}>
              {`${t('empList.col.updatedAt')}: ${formatRelativeTime(record.updatedAt, t)}`}
            </time>
            <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => onOpen(record.id)}>
              {t('empList.action.detail')}
            </Button>
            <Tooltip title={record.status === 'archived' ? t('empList.archive.alreadyArchived') : undefined}>
              <span>
                <Button
                  type="link"
                  size="small"
                  danger
                  disabled={record.status === 'archived'}
                  icon={<LockOutlined />}
                  onClick={() => onArchive(record)}
                >
                  {t('empList.action.archive')}
                </Button>
              </span>
            </Tooltip>
          </div>
        </article>
      ))}
    </div>
  );
}
