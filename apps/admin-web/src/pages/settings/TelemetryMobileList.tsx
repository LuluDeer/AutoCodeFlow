/**
 * 设置 · 遥测授权安装列表移动端卡片列表（≤768px 结构级降级）。
 *
 * 桌面安装表 `scroll.x=700`，390 下 installId/optIn/时间/来源列需要横向滚动。卡片逐列
 * 复用桌面 `columns` 的 `render`，只读展示，不复制授权逻辑。
 */
import { Fragment, type ReactNode } from 'react';
import { Card, Empty } from 'antd';
import type { ColumnsType } from 'antd/es/table';
/** 与 TelemetrySettings 的本地视图结构等价，避免循环 import。 */
export interface TelemetryInstallRow {
  installId: string;
  optIn: boolean;
  optedAt: string | null;
  userIdHash: string | null;
  source: string;
}

import PageSkeleton from '../../components/PageSkeleton';

export interface TelemetryMobileListProps {
  rows: TelemetryInstallRow[];
  columns: ColumnsType<TelemetryInstallRow>;
  loading: boolean;
  emptyText: ReactNode;
}

type DataIndex = string | number | readonly (string | number)[];

function readDataIndex(row: TelemetryInstallRow, dataIndex: DataIndex | undefined): unknown {
  if (dataIndex === undefined || dataIndex === null) return undefined;
  const keys = Array.isArray(dataIndex) ? dataIndex : [dataIndex];
  let current: unknown = row;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string | number, unknown>)[key as string | number];
  }
  return current;
}

export default function TelemetryMobileList({
  rows,
  columns,
  loading,
  emptyText,
}: TelemetryMobileListProps) {
  if (loading && rows.length === 0) {
    return (
      <div data-testid="telemetry-mobile-list">
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      data-testid="telemetry-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
      ) : (
        rows.map((row, index) => (
          <Card key={row.installId} size="small" data-testid={`telemetry-mobile-card-${row.installId}`}>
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
