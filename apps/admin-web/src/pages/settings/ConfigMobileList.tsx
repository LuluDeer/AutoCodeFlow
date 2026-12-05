/**
 * 设置 · 系统配置移动端卡片列表（≤768px 结构级降级）。
 *
 * 桌面配置表 `scroll.x=820`，390 下键/值/操作之外的类型/标签/说明需要横向滚动。
 * 卡片逐列复用桌面 `cols` 的 `render`（键/值/类型/标签/说明/编辑历史删除）。
 */
import { Fragment, useState, type ReactNode } from 'react';
import { Card, Empty, Pagination } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { SystemConfig } from '../../api/config';
import PageSkeleton from '../../components/PageSkeleton';

export interface ConfigMobileListProps {
  rows: SystemConfig[];
  columns: ColumnsType<SystemConfig>;
  loading: boolean;
  emptyText: ReactNode;
}

type DataIndex = string | number | readonly (string | number)[];

function readDataIndex(row: SystemConfig, dataIndex: DataIndex | undefined): unknown {
  if (dataIndex === undefined || dataIndex === null) return undefined;
  const keys = Array.isArray(dataIndex) ? dataIndex : [dataIndex];
  let current: unknown = row;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string | number, unknown>)[key as string | number];
  }
  return current;
}

export default function ConfigMobileList({
  rows,
  columns,
  loading,
  emptyText,
}: ConfigMobileListProps) {
  const [page, setPage] = useState(1);
  const maxPage = Math.max(1, Math.ceil(rows.length / 20));
  const currentPage = Math.min(page, maxPage);
  const pageRows = rows.slice((currentPage - 1) * 20, currentPage * 20);

  if (loading && rows.length === 0) {
    return (
      <div data-testid="system-config-mobile-list">
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      data-testid="system-config-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
      ) : (
        pageRows.map((row, index) => (
          <Card key={row.id} size="small" data-testid={`system-config-mobile-card-${row.id}`}>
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
      {rows.length > 20 ? (
        <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 4 }}>
          <Pagination
            size="small"
            current={currentPage}
            pageSize={20}
            total={rows.length}
            showSizeChanger={false}
            onChange={setPage}
          />
        </div>
      ) : null}
    </div>
  );
}
