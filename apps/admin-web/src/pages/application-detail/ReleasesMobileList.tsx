/**
 * 应用详情 · 版本追溯移动端卡片列表（≤768px 结构级降级）。
 *
 * 桌面版本表 `scroll.x=1130`，390 下大部分列不可见。卡片逐列复用桌面
 * `ReleasesTab.columns` 的 `render`（版本/提交/部署状态/触发/执行器/时间/设备/操作者），
 * 不复制状态映射；只读展示，不新增请求或动作。
 */
import { Fragment, type ReactNode } from 'react';
import { Card, Empty, Pagination } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { AppReleaseRow } from '../../api/applications';
import PageSkeleton from '../../components/PageSkeleton';
import { deployRowProps } from './deploy-deeplink';

export interface ReleasesMobileListProps {
  rows: AppReleaseRow[];
  columns: ColumnsType<AppReleaseRow>;
  loading: boolean;
  page: number;
  total: number;
  onPageChange: (page: number) => void;
  /** release 深链命中的版本 key；卡片复用桌面 deployRowProps 的高亮/锚点语义。 */
  hitKey?: string | null;
  highlightBg?: string;
  emptyText: ReactNode;
}

type DataIndex = string | number | readonly (string | number)[];

function readDataIndex(row: AppReleaseRow, dataIndex: DataIndex | undefined): unknown {
  if (dataIndex === undefined || dataIndex === null) return undefined;
  const keys = Array.isArray(dataIndex) ? dataIndex : [dataIndex];
  let current: unknown = row;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string | number, unknown>)[key as string | number];
  }
  return current;
}

export default function ReleasesMobileList({
  rows,
  columns,
  loading,
  page,
  total,
  onPageChange,
  hitKey,
  highlightBg,
  emptyText,
}: ReleasesMobileListProps) {
  if (loading && rows.length === 0) {
    return (
      <div data-testid="releases-mobile-list">
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      data-testid="releases-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
      ) : (
        rows.map((row, index) => (
          <Card
            key={row.id ?? row.latestDeploymentId ?? `${row.version ?? 'unknown'}-${row.createdAt ?? 'none'}`}
            size="small"
            data-testid="releases-mobile-card"
            {...deployRowProps(row, hitKey ?? null, highlightBg)}
          >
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
