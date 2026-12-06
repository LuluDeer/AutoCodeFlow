/**
 * 设置 · 价目表移动端卡片列表（≤768px 结构级降级）。
 *
 * 桌面价目表 `scroll.x=770`，390 下 provider/model/price 等列需要横向滚动。卡片逐列
 * 复用桌面 `columns` 的 `render`，只读展示，无新增请求。
 */
import { Fragment, type ReactNode } from 'react';
import { Card, Empty } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { PricingConfig } from '../../api/capability-activation';
import PageSkeleton from '../../components/PageSkeleton';

export interface PriceMobileListProps {
  rows: PricingConfig[];
  columns: ColumnsType<PricingConfig>;
  loading: boolean;
  emptyText: ReactNode;
}

type DataIndex = string | number | readonly (string | number)[];

function readDataIndex(row: PricingConfig, dataIndex: DataIndex | undefined): unknown {
  if (dataIndex === undefined || dataIndex === null) return undefined;
  const keys = Array.isArray(dataIndex) ? dataIndex : [dataIndex];
  let current: unknown = row;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string | number, unknown>)[key as string | number];
  }
  return current;
}

export default function PriceMobileList({
  rows,
  columns,
  loading,
  emptyText,
}: PriceMobileListProps) {
  if (loading && rows.length === 0) {
    return (
      <div data-testid="price-mobile-list">
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      data-testid="price-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
      ) : (
        rows.map((row, index) => (
          <Card key={`${row.provider}/${row.model}/${row.direction}`} size="small">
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
