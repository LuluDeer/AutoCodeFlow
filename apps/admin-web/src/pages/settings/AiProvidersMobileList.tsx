/**
 * 设置 · AI 提供方移动端卡片列表（≤768px 结构级降级）。
 *
 * 桌面提供方表 `scroll.x=900`，390 下 id/model/baseUrl/动作需要横向滚动。卡片逐列复用
 * 桌面 `columns` 的 `render`（标签/id、模型、baseUrl、视频、Key、状态、编辑/删除），
 * 不复制权限或动作逻辑。
 */
import { Fragment, type ReactNode } from 'react';
import { Card, Empty } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { AiProviderView } from '../../api/ai';
import PageSkeleton from '../../components/PageSkeleton';

export interface AiProvidersMobileListProps {
  rows: AiProviderView[];
  columns: ColumnsType<AiProviderView>;
  loading: boolean;
  emptyText: ReactNode;
}

type DataIndex = string | number | readonly (string | number)[];

function readDataIndex(row: AiProviderView, dataIndex: DataIndex | undefined): unknown {
  if (dataIndex === undefined || dataIndex === null) return undefined;
  const keys = Array.isArray(dataIndex) ? dataIndex : [dataIndex];
  let current: unknown = row;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string | number, unknown>)[key as string | number];
  }
  return current;
}

export default function AiProvidersMobileList({
  rows,
  columns,
  loading,
  emptyText,
}: AiProvidersMobileListProps) {
  if (loading && rows.length === 0) {
    return (
      <div data-testid="ai-providers-mobile-list">
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      data-testid="ai-providers-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
      ) : (
        rows.map((row, index) => (
          <Card key={row.id} size="small" data-testid={`ai-provider-mobile-card-${row.id}`}>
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
