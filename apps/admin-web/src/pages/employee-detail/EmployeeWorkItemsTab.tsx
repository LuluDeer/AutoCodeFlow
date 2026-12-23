/**
 * 员工详情 · 工作项（P2-A 只读视图）。
 *
 * 数据源 `GET /api/employee-work-items?employeeId=...`（ADMIN-only、分页）。
 * 本切片只读：不提供创建 / 状态迁移入口（P1.5 设计锁未要求本轮做操作面）。
 *
 * 列口径（P1.5 视觉收敛）：
 *   - 工作项：acceptanceCriteria 首个可显示字符串摘要（≤80 字，Tooltip 全文），
 *     无摘要回退短 id + Tooltip 全 id；次行显示员工 / 分身名称（缺失为 —，不伪造姓名）；
 *   - 业务对象：优先 businessObjectName（title 为全名），缺失回退短 id + Tooltip 全 id；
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
// R30：<1440 收掉 dedupeKey/createdAt（1024 保住工作项/业务对象/状态/SLA），<1024 再收业务对象。
import { useListTableCompact, useListTableNarrow } from '../task-list/useListTableCompact';
import { formatDateTime } from '../../utils/timeFormat';
import '../../i18n';

const { Text } = Typography;

/** 默认分页 20；可选档位封顶 100（后端上限）。 */
const DEFAULT_PAGE_SIZE = 20;
const PAGE_SIZE_OPTIONS = [20, 50, 100];
/** 摘要首行最大显示长度；超出截到 79 字 + 省略号，Tooltip 给全文。 */
const SUMMARY_MAX_LENGTH = 80;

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
      <span data-testid={testId} title={id}>
        {shortWorkItemId(id)}
      </span>
    </Tooltip>
  );
}

/** 只读展示名：空白视作缺失，绝不拿 id 冒充姓名。 */
function displayName(name: string | null | undefined): string | null {
  const trimmed = name?.trim();
  return trimmed ? trimmed : null;
}

/**
 * 从 acceptanceCriteria 取第一个可显示字符串：对象 / 数组按插入序浅递归，
 * 跳过空串；JSON 对象本身不参与渲染。
 */
function firstDisplayableString(value: unknown, depth = 0): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  if (depth >= 4 || value === null || typeof value !== 'object') return null;
  const entries = Array.isArray(value) ? value : Object.values(value);
  for (const entry of entries) {
    const found = firstDisplayableString(entry, depth + 1);
    if (found) return found;
  }
  return null;
}

/** 摘要首行：≤80 字，超出用省略号，原文交给 Tooltip。 */
function truncateSummary(text: string): string {
  return text.length > SUMMARY_MAX_LENGTH
    ? `${text.slice(0, SUMMARY_MAX_LENGTH - 1)}…`
    : text;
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
  const isCompactTable = useListTableCompact();
  const isNarrowTable = useListTableNarrow();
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
      width: isCompactTable ? 195 : 240,
      render: (value: string, row: WorkItem) => {
        const summary = firstDisplayableString(row.acceptanceCriteria);
        return (
          <Space orientation="vertical" size={0}>
            {summary ? (
              <Tooltip title={summary}>
                <Text data-testid="work-item-summary" title={summary}>
                  {truncateSummary(summary)}
                </Text>
              </Tooltip>
            ) : (
              <ShortId id={value} testId="work-item-id" />
            )}
            <Text type="secondary" data-testid="work-item-owner">
              {t('empDetail.workItems.employee')}:{' '}
              {displayName(row.employeeName) ?? '—'} ·{' '}
              {t('empDetail.workItems.clone')}:{' '}
              {displayName(row.cloneOwnerName) ?? '—'}
            </Text>
          </Space>
        );
      },
    },
    {
      title: t('empDetail.workItems.col.businessObject'),
      dataIndex: 'businessObjectId',
      key: 'businessObjectId',
      width: isCompactTable ? 140 : 170,
      render: (value: string, row: WorkItem) => {
        const name = displayName(row.businessObjectName);
        return name ? (
          <Tooltip title={name}>
            <span data-testid="work-item-business-object" title={name}>
              {name}
            </span>
          </Tooltip>
        ) : (
          <ShortId id={value} testId="work-item-business-object" />
        );
      },
    },
    {
      title: t('empDetail.workItems.col.state'),
      dataIndex: 'state',
      key: 'state',
      width: isCompactTable ? 100 : 120,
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
      width: isCompactTable ? 65 : 90,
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
      width: isCompactTable ? 190 : 220,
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

  // R30：<1440 只留 工作项/业务对象/状态/优先级/SLA（195+140+100+65+190=690
  // ≤ 726 内容宽）；<1024 再收业务对象列（550）；≥1440 七列全量恢复（1220）。
  const visibleColumns = isCompactTable
    ? columns.filter((column) => {
        const key = String(column.key);
        if (key === 'dedupeKey' || key === 'createdAt') return false;
        if (key === 'businessObjectId') return !isNarrowTable;
        return true;
      })
    : columns;
  const scrollX = visibleColumns.reduce(
    (sum, column) => sum + (typeof column.width === 'number' ? column.width : 0),
    0,
  );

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
          rootClassName="cx-table-scroll"
          rowKey="id"
          size="middle"
          loading={loading}
          dataSource={rows}
          columns={visibleColumns}
          scroll={{ x: scrollX }}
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
