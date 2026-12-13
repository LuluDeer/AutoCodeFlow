/**
 * 设置 · 事件订阅移动端卡片（≤768px 结构级降级，AR-381-05）。
 *
 * 订阅表在 375px 需 760px、死信表需 860px 内部横滚，URL/操作列会被横向
 * 滚动隐藏。卡片逐列复用桌面 `columns` 的 `render`（URL、启用开关、
 * 投递状态、编辑/删除、死信重放），不复制权限判断或动作逻辑。
 */
import { Fragment, type ReactNode } from 'react';
import { Card, Empty, Table } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { EventSubscription, EventSubscriptionDeadLetter } from '../../api/event-subscriptions';
import PageSkeleton from '../../components/PageSkeleton';
import { useIsMobile } from '../../hooks/useIsMobile';

type DataIndex = string | number | readonly (string | number)[];

function readDataIndex<T>(row: T, dataIndex: DataIndex | undefined): unknown {
  if (dataIndex === undefined || dataIndex === null) return undefined;
  const keys = Array.isArray(dataIndex) ? dataIndex : [dataIndex];
  let current: unknown = row;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string | number, unknown>)[key as string | number];
  }
  return current;
}

interface ColumnCardsProps<T> {
  rows: T[];
  columns: ColumnsType<T>;
  loading: boolean;
  emptyText: ReactNode;
  rowKey: (row: T) => string;
  testId: string;
  cardTestIdPrefix: string;
}

function ColumnCards<T>({
  rows,
  columns,
  loading,
  emptyText,
  rowKey,
  testId,
  cardTestIdPrefix,
}: ColumnCardsProps<T>) {
  if (loading && rows.length === 0) {
    return (
      <div data-testid={testId}>
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      data-testid={testId}
      className="cx-mobile-cards"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
      ) : (
        rows.map((row, index) => (
          <Card key={rowKey(row)} size="small" data-testid={`${cardTestIdPrefix}-${rowKey(row)}`}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(64px, auto) 1fr',
                gap: '4px 10px',
                fontSize: 12,
              }}
            >
              {columns.map((column, columnIndex) => {
                const dataIndex = ('dataIndex' in column
                  ? column.dataIndex
                  : undefined) as DataIndex | undefined;
                const value = readDataIndex(row, dataIndex);
                const title = typeof column.title === 'function'
                  ? (column.title as (props: Record<string, never>) => ReactNode)({})
                  : (column.title as ReactNode);
                const rendered = column.render
                  ? (column.render(value, row, index) as ReactNode)
                  : (value as ReactNode);
                const key = column.key
                  ?? (Array.isArray(dataIndex)
                    ? dataIndex.join('.')
                    : String(dataIndex ?? columnIndex));
                return (
                  <Fragment key={key}>
                    <span style={{ color: 'var(--chart-axis-text)', whiteSpace: 'nowrap' }}>{title}</span>
                    <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{rendered}</span>
                  </Fragment>
                );
              })}
            </div>
          </Card>
        ))
      )}
    </div>
  );
}

export interface EventSubscriptionsMobileListProps {
  rows: EventSubscription[];
  columns: ColumnsType<EventSubscription>;
  loading: boolean;
  emptyText: ReactNode;
}

export function EventSubscriptionsMobileList({
  rows,
  columns,
  loading,
  emptyText,
}: EventSubscriptionsMobileListProps) {
  return (
    <ColumnCards
      rows={rows}
      columns={columns}
      loading={loading}
      emptyText={emptyText}
      rowKey={(row) => row.id}
      testId="sub-mobile-list"
      cardTestIdPrefix="sub-mobile-card"
    />
  );
}

export interface DeadLetterMobileListProps {
  rows: EventSubscriptionDeadLetter[];
  columns: ColumnsType<EventSubscriptionDeadLetter>;
  loading: boolean;
  emptyText: ReactNode;
}

export function DeadLetterMobileList({
  rows,
  columns,
  loading,
  emptyText,
}: DeadLetterMobileListProps) {
  return (
    <ColumnCards
      rows={rows}
      columns={columns}
      loading={loading}
      emptyText={emptyText}
      rowKey={(row) => row.id}
      testId="dead-letter-mobile-list"
      cardTestIdPrefix="dead-letter-mobile-card"
    />
  );
}

/**
 * 订阅列表响应式入口：≤768 卡片、桌面原 Table（桌面不挂 scroll.x——
 * rc-table 空数据占位层会比表宽多 6px，1440 会凭空出现横向滚动条）。
 * 结构分支集中在组件内，页面只做数据接线（也避免页面体量随分支增长）。
 */
export interface SubscriptionsTableProps {
  rows: EventSubscription[];
  columns: ColumnsType<EventSubscription>;
  loading: boolean;
}

export function SubscriptionsTable({ rows, columns, loading }: SubscriptionsTableProps) {
  const isMobile = useIsMobile();
  if (isMobile) {
    return (
      <EventSubscriptionsMobileList
        rows={rows}
        columns={columns}
        loading={loading}
        emptyText={null}
      />
    );
  }
  return (
    <Table
      rowKey="id"
      size="small"
      columns={columns}
      dataSource={rows}
      loading={loading}
      pagination={false}
      data-testid="sub-table"
    />
  );
}

/** 死信列表响应式入口：≤768 卡片、桌面原 Table（scroll.x=860 与操作列成对）。 */
export interface DeadLetterTableProps {
  rows: EventSubscriptionDeadLetter[];
  columns: ColumnsType<EventSubscriptionDeadLetter>;
  loading: boolean;
  emptyText: ReactNode;
  /** AR-389-01：桌面档 scroll.x（宽档 860 / compact 610）。 */
  scrollX?: number;
}

export function DeadLetterTable({ rows, columns, loading, emptyText, scrollX = 860 }: DeadLetterTableProps) {
  const isMobile = useIsMobile();
  if (isMobile) {
    return (
      <DeadLetterMobileList
        rows={rows}
        columns={columns}
        loading={loading}
        emptyText={emptyText}
      />
    );
  }
  return (
    <Table
      rowKey="id"
      size="small"
      columns={columns}
      dataSource={rows}
      loading={loading}
      scroll={{ x: scrollX }}
      pagination={false}
      data-testid="dead-letter-table"
      locale={{ emptyText }}
    />
  );
}

export default EventSubscriptionsMobileList;
