/**
 * 员工列表 · 移动端卡片（≤768px 结构级降级，AR-381-04）。
 *
 * 桌面表在 375px 需要 700px 内部横滚，状态/更新时间两列首屏不可见。卡片按
 * 首查信息组织：名称+状态 / 岗位（有则显示）/ 更新时间 / 操作（详情、归档），
 * 与桌面共用同一份数据与归档确认逻辑（页面传入回调，卡片不复制写操作）。
 */
import { Button, Card, Empty, Tag, Tooltip } from 'antd';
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
  /** 是否有搜索/状态筛选（决定空态文案）。 */
  filtered: boolean;
  statusLabel: (status: EmployeeStatus) => string;
  onCreate: () => void;
  onOpen: (id: string) => void;
  onArchive: (employee: Employee) => void;
}

export default function EmployeeMobileList({
  rows,
  loading,
  error,
  filtered,
  statusLabel,
  onCreate,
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
    return (
      <div data-testid="employee-mobile-list">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={filtered ? t('empList.empty.noMatch') : t('empList.empty.none')}
        >
          {filtered ? null : (
            <Button type="primary" onClick={onCreate}>
              {t('empList.empty.createFirst')}
            </Button>
          )}
        </Empty>
      </div>
    );
  }

  return (
    <div
      data-testid="employee-mobile-list"
      className="cx-mobile-cards"
      style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 0' }}
    >
      {rows.map((record) => (
        <Card key={record.id} size="small" data-testid={`employee-mobile-card-${record.id}`}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <Link
              to={`/employees/${record.id}`}
              title={record.name}
              className="employee-mobile-card-name"
              style={{
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                fontWeight: 600,
              }}
            >
              {record.name}
            </Link>
            <Tag color={STATUS_COLORS[record.status] || 'default'} style={{ marginInlineEnd: 0 }}>
              {statusLabel(record.status)}
            </Tag>
          </div>
          {record.title ? (
            <div style={{ marginTop: 6, fontSize: 12, color: 'var(--chart-axis-text)' }}>
              {record.title}
            </div>
          ) : null}
          <div style={{ marginTop: 4, fontSize: 12, color: 'var(--chart-axis-text)' }}>
            {`${t('empList.col.updatedAt')}: ${formatRelativeTime(record.updatedAt, t)}`}
          </div>
          <div
            className="employee-mobile-card-actions"
            style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}
          >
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
        </Card>
      ))}
    </div>
  );
}
