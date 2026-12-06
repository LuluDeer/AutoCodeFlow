/**
 * 设置 · 安全会话移动端卡片列表（≤768px 结构级降级）。
 *
 * 桌面会话表 `scroll.x=748`，390 下设备/登录时间/操作列需横向滚动。卡片复用桌面
 * `cols` 的 `render`（设备摘要、IP、登录时间、当前标记、吊销），不复制摘要/权限逻辑。
 */
import { Fragment, type ReactNode } from 'react';
import { Card, Empty } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { AuthSession } from '../../api/auth';
import PageSkeleton from '../../components/PageSkeleton';

export interface SessionsMobileListProps {
  rows: AuthSession[];
  columns: ColumnsType<AuthSession>;
  loading: boolean;
  emptyText: ReactNode;
}

type DataIndex = string | number | readonly (string | number)[];

function readDataIndex(row: AuthSession, dataIndex: DataIndex | undefined): unknown {
  if (dataIndex === undefined || dataIndex === null) return undefined;
  const keys = Array.isArray(dataIndex) ? dataIndex : [dataIndex];
  let current: unknown = row;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string | number, unknown>)[key as string | number];
  }
  return current;
}

export default function SessionsMobileList({
  rows,
  columns,
  loading,
  emptyText,
}: SessionsMobileListProps) {
  if (loading && rows.length === 0) {
    return (
      <div data-testid="security-sessions-mobile-list">
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      data-testid="security-sessions-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
      ) : (
        rows.map((row, index) => (
          <Card key={row.id} size="small" data-testid={`security-session-mobile-card-${row.id}`}>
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
