/**
 * 员工详情 · 工作项（P2-A 只读视图）。
 *
 * 数据源 `GET /api/employee-work-items?employeeId=...`（ADMIN-only、分页）。
 * 本切片只读：不提供创建 / 状态迁移入口（P1.5 设计锁未要求本轮做操作面）。
 *
 * 列口径（任务书 P3-UI）：
 *   - 工作项 ID：短 id + Tooltip 全 id；
 *   - 业务对象：短 id（后端读模型暂无业务对象名称，不伪造名称）；
 *   - 状态：八状态 Tag 颜色映射；
 *   - 优先级 / dedupeKey / SLA（slaExpired 红标）/ 创建时间。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Empty, Space, Table, Tag, Tooltip, Typography } from 'antd';
import type { TableProps } from 'antd';
import type { TFunction } from 'i18next';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  listEmployeeWorkItems,
  type WorkItem,
  type WorkItemList,
  type WorkItemState,
} from '../../api/employee-work-items';
import StateError from '../../components/StateError';
import PageSkeleton from '../../components/PageSkeleton';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import '../../i18n';

const { Text } = Typography;

/** 默认分页 20；可选档位封顶 100（后端上限）。 */
const DEFAULT_PAGE_SIZE = 20;
const PAGE_SIZE_OPTIONS = [20, 50, 100];

/**
 * 工作项状态 Tag 颜色映射。
 * 语义与既有状态色同口径：完成=绿、失败=红、阻塞=橙、升级=volcano、运行=蓝。
 */
const WORK_ITEM_STATE_TONES: Record<WorkItemState, string> = {
  created: 'default',
  assigned: 'cyan',
  running: 'blue',
  blocked: 'orange',
  escalated: 'volcano',
  done: 'green',
  failed: 'red',
  cancelled: 'default',
};

/** 状态文案：逐状态字面量 t()，避免动态键（i18n 守卫静态可判）。 */
function workItemStateLabel(t: TFunction, state: WorkItemState): string {
  switch (state) {
    case 'created':
      return t('empDetail.workItems.state.created');
    case 'assigned':
      return t('empDetail.workItems.state.assigned');
    case 'running':
      return t('empDetail.workItems.state.running');
    case 'blocked':
      return t('empDetail.workItems.state.blocked');
    case 'escalated':
      return t('empDetail.workItems.state.escalated');
    case 'done':
      return t('empDetail.workItems.state.done');
    case 'failed':
      return t('empDetail.workItems.state.failed');
    case 'cancelled':
      return t('empDetail.workItems.state.cancelled');
    default:
      return state;
  }
}

/** UUID 短码：首 8 + 末 4，完整值放 Tooltip。 */
function shortWorkItemId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

/** 短 id + Tooltip 全 id 的统一展示件。 */
function ShortId({ id, testId }: { id: string; testId: string }) {
  return (
    <Tooltip title={id}>
      <span data-testid={testId}>{shortWorkItemId(id)}</span>
    </Tooltip>
  );
}

export interface EmployeeWorkItemsTabProps {
  /** 员工详情路由参数；作为列表查询的 employeeId 过滤条件。 */
  employeeId: string;
}

/**
 * 工作项面板：独立加载 + 分页 + loading / error / empty 三态。
 * 数据请求挂在面板内部，避免员工详情页首屏并发拉取全部 Tab 数据。
 */
export default function EmployeeWorkItemsTab({
  employeeId,
}: EmployeeWorkItemsTabProps) {
  const { t } = useTranslation();
  const raceGuard = useRaceGuard();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [result, setResult] = useState<WorkItemList | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(async () => {
    const seq = raceGuard.next();
    setLoading(true);
    setLoadError(null);
    try {
      const res = await listEmployeeWorkItems(employeeId, { page, pageSize });
      if (!raceGuard.isLatest(seq)) return;
      setResult(res);
    } catch (err: unknown) {
      if (!raceGuard.isLatest(seq)) return;
      setLoadError(err);
    } finally {
      if (raceGuard.isLatest(seq)) setLoading(false);
    }
  }, [employeeId, page, pageSize, raceGuard]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loadError !== null) {
    return (
      <StateError
        error={loadError}
        title={t('empDetail.workItems.loadFail')}
        onRetry={() => void load()}
      />
    );
  }

  if (result === null) {
    return <PageSkeleton variant="table" rows={6} />;
  }

  const rows = result.data ?? [];
  const total = result.total ?? 0;

  const columns: TableProps<WorkItem>['columns'] = [
    {
      title: t('empDetail.workItems.col.id'),
      dataIndex: 'id',
      key: 'id',
      width: 170,
      render: (value: string) => (
        <ShortId id={value} testId="work-item-id" />
      ),
    },
    {
      title: t('empDetail.workItems.col.businessObject'),
      dataIndex: 'businessObjectId',
      key: 'businessObjectId',
      width: 170,
      render: (value: string) => (
        <ShortId id={value} testId="work-item-business-object" />
      ),
    },
    {
      title: t('empDetail.workItems.col.state'),
      dataIndex: 'state',
      key: 'state',
      width: 120,
      render: (value: WorkItemState) => (
        <Tag
          color={WORK_ITEM_STATE_TONES[value] ?? 'default'}
          data-testid="work-item-state"
          data-state={value}
        >
          {workItemStateLabel(t, value)}
        </Tag>
      ),
    },
    {
      title: t('empDetail.workItems.col.priority'),
      dataIndex: 'priority',
      key: 'priority',
      width: 90,
      render: (value: number) => <Text strong>{value}</Text>,
    },
    {
      title: t('empDetail.workItems.col.dedupeKey'),
      dataIndex: 'dedupeKey',
      key: 'dedupeKey',
      width: 200,
      ellipsis: true,
      render: (value: string | null | undefined) =>
        value ? (
          <Text
            code
            ellipsis={{ tooltip: value }}
            style={{ maxWidth: 180 }}
            data-testid="work-item-dedupe-key"
          >
            {value}
          </Text>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: t('empDetail.workItems.col.sla'),
      dataIndex: 'slaAt',
      key: 'slaAt',
      width: 220,
      render: (_: string | null | undefined, row: WorkItem) => {
        if (!row.slaAt) {
          return row.slaExpired ? (
            <Tag color="red" data-testid="work-item-sla-expired">
              {t('empDetail.workItems.slaExpired')}
            </Tag>
          ) : (
            <Text type="secondary">—</Text>
          );
        }
        return (
          <Space size={4} wrap>
            <Text type={row.slaExpired ? 'danger' : undefined}>
              {formatDateTime(row.slaAt)}
            </Text>
            {row.slaExpired && (
              <Tag color="red" data-testid="work-item-sla-expired">
                {t('empDetail.workItems.slaExpired')}
              </Tag>
            )}
          </Space>
        );
      },
    },
    {
      title: t('empDetail.workItems.col.createdAt'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 180,
      render: (value: string) => formatDateTime(value),
    },
  ];

  return (
    <div className="emp-detail-tab-stack" data-testid="emp-tab-work-items">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          marginBottom: 12,
        }}
      >
        <Text type="secondary">
          {t('empDetail.workItems.desc')}
          {total > 0 ? ` · ${t('empDetail.workItems.total', { total })}` : ''}
        </Text>
        <Button
          icon={<ReloadOutlined aria-hidden />}
          size="small"
          data-testid="work-items-refresh"
          loading={loading}
          onClick={() => void load()}
        >
          {t('empDetail.workItems.refresh')}
        </Button>
      </div>

      {total === 0 ? (
        <div data-testid="work-items-empty">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t('empDetail.workItems.empty')}
          >
            <Button size="small" onClick={() => void load()}>
              {t('empDetail.workItems.refresh')}
            </Button>
          </Empty>
        </div>
      ) : (
        <Table<WorkItem>
          rowKey="id"
          size="middle"
          loading={loading}
          dataSource={rows}
          columns={columns}
          scroll={{ x: 1150 }}
          pagination={{
            current: result.page ?? page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: PAGE_SIZE_OPTIONS,
            showTotal: (count) => t('empDetail.workItems.total', { total: count }),
            onChange: (nextPage, nextPageSize) => {
              if (nextPageSize !== pageSize) {
                setPageSize(Math.min(nextPageSize, 100));
                setPage(1);
              } else {
                setPage(nextPage);
              }
            },
          }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('empDetail.workItems.empty')}
              />
            ),
          }}
        />
      )}
    </div>
  );
}
