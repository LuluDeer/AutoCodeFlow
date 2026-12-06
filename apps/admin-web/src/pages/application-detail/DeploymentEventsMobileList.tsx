/**
 * 应用详情 · 部署事件移动端卡片列表（≤768px 结构级降级）。
 *
 * 桌面事件表 `scroll.x=920`，390 下时间/类型之外的列都被横向挤压。卡片逐列复用
 * 桌面 `eventColumns` 的 `render`（时间、类型 Tag、执行器、版本、操作者、摘要），
 * 不复制枚举映射；只读展示，不新增请求/动作。
 */
import { Fragment, type ReactNode } from 'react';
import { Card, Empty, Pagination } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { AppDeploymentEventRow } from '../../api/applications';
import PageSkeleton from '../../components/PageSkeleton';

export interface DeploymentEventsMobileListProps {
  rows: AppDeploymentEventRow[];
  columns: ColumnsType<AppDeploymentEventRow>;
  loading: boolean;
  page: number;
  total: number;
  onPageChange: (page: number) => void;
  emptyText: ReactNode;
}

type DataIndex = string | number | readonly (string | number)[];

function readDataIndex(row: AppDeploymentEventRow, dataIndex: DataIndex | undefined): unknown {
  if (dataIndex === undefined || dataIndex === null) return undefined;
  const keys = Array.isArray(dataIndex) ? dataIndex : [dataIndex];
  let current: unknown = row;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string | number, unknown>)[key as string | number];
  }
  return current;
}

export default function DeploymentEventsMobileList({
  rows,
  columns,
  loading,
  page,
  total,
  onPageChange,
  emptyText,
}: DeploymentEventsMobileListProps) {
  if (loading && rows.length === 0) {
    return (
      <div data-testid="deployment-events-mobile-list">
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      data-testid="deployment-events-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
      ) : (
        rows.map((row, index) => (
          <Card key={row.id} size="small" data-testid={`deployment-events-mobile-card-${row.id}`}>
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
                    <span style={{ color: 'var(--chart-axis-text)', whiteSpace: 'nowrap' }}>
                      {title}
                    </span>
                    <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{rendered}</span>
                  </Fragment>
                );
              })}
            </div>
          </Card>
        ))
      )}
      {total > 0 ? (
        <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 4 }}>
          <Pagination
            size="small"
            current={page}
            pageSize={20}
            total={total}
            showSizeChanger={false}
            onChange={onPageChange}
          />
        </div>
      ) : null}
    </div>
  );
}
