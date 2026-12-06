/**
 * 应用详情 · 版本历史移动端卡片列表（≤768px 结构级降级）。
 *
 * 桌面版本表 `scroll.x=880`，390 下版本/状态/执行器/部署时间/操作列都被横向
 * 挤压。卡片逐列复用桌面 `versionColumns` 的 `render`（版本 Tag / commit /
 * 状态 Tag / 执行器 / 部署时间 / 操作按钮），不复制枚举映射；只读展示，不新增
 * 请求/动作。
 */
import { Fragment, useState, type ReactNode } from 'react';
import { Card, Empty, Pagination } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { VersionHistoryEntry } from '../../api/applications';
import PageSkeleton from '../../components/PageSkeleton';
import { getVersionKey } from './deploy-deeplink';

export interface VersionHistoryMobileListProps {
  records: VersionHistoryEntry[];
  columns: ColumnsType<VersionHistoryEntry>;
  loading: boolean;
  emptyText: ReactNode;
}

type DataIndex = string | number | readonly (string | number)[];

function readDataIndex(row: VersionHistoryEntry, dataIndex: DataIndex | undefined): unknown {
  if (dataIndex === undefined || dataIndex === null) return undefined;
  const keys = Array.isArray(dataIndex) ? dataIndex : [dataIndex];
  let current: unknown = row;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string | number, unknown>)[key as string | number];
  }
  return current;
}

export default function VersionHistoryMobileList({
  records,
  columns,
  loading,
  emptyText,
}: VersionHistoryMobileListProps) {
  const [page, setPage] = useState(1);
  const maxPage = Math.max(1, Math.ceil(records.length / 20));
  const currentPage = Math.min(page, maxPage);
  const pageRecords = records.slice((currentPage - 1) * 20, currentPage * 20);

  if (loading && records.length === 0) {
    return (
      <div data-testid="app-detail-versions-mobile-list">
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      data-testid="app-detail-versions-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {records.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
      ) : (
        pageRecords.map((record, index) => {
          const recordKey = getVersionKey(record);
          return (
            <Card
              key={recordKey}
              size="small"
              data-testid={`app-detail-versions-mobile-card-${recordKey}`}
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
                  const value = readDataIndex(record, dataIndex);
                  const title = typeof column.title === 'function'
                    ? (column.title as (props: Record<string, never>) => ReactNode)({})
                    : (column.title as ReactNode);
                  const rendered = column.render
                    ? (column.render(value, record, index) as ReactNode)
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
          );
        })
      )}
      {records.length > 20 ? (
        <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 4 }}>
          <Pagination
            size="small"
            current={currentPage}
            pageSize={20}
            total={records.length}
            showSizeChanger={false}
            onChange={setPage}
          />
        </div>
      ) : null}
    </div>
  );
}
