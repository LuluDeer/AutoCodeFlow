/**
 * 任务详情 · 版本历史「版本差异」卡片的移动端卡片列表（≤768px 结构级降级）。
 *
 * 桌面 `<Table scroll={{ x: 560 }}>` 在 390px 抽屉里必须横向滚动才能读到键/旧值/新值。
 * 本组件把同一份 `columns` 的行渲染铺成竖向卡片：**不复制任何列 render / 值格式化**，
 * 桌面 Table 与本列表共用 `buildDiffColumns` 产出的同一列定义，行为逐字一致。
 *
 * 形态同 `pages/application-detail/VersionHistoryMobileList.tsx` 先例
 * （records + columns + emptyText，逐列读 dataIndex 再调 column.render）。
 */
import { Fragment, type ReactNode } from 'react';
import { Card, Empty, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { TFunction } from 'i18next';
import type { VersionDiffRow } from './version-view-models';

const { Text } = Typography;

type DataIndex = string | number | readonly (string | number)[];

function readDataIndex(row: VersionDiffRow, dataIndex: DataIndex | undefined): unknown {
  if (dataIndex === undefined || dataIndex === null) return undefined;
  const keys = Array.isArray(dataIndex) ? dataIndex : [dataIndex];
  let current: unknown = row;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string | number, unknown>)[key as string | number];
  }
  return current;
}

/** A5：版本 diff 单元格值渲染（从 TaskDetailPage 原样搬来：标量原样、结构 JSON 序列化、undefined → '—'）。 */
export const formatDiffValue = (v: unknown): string => {
  if (v === undefined) return '—';
  if (typeof v === 'string') return v;
  return JSON.stringify(v) ?? '—';
};

/**
 * diff 卡片的三列定义（从页面 JSX 内联数组原样外提）。
 * `colorSuccess` 显式传值 —— 页面原本取 `token.colorSuccess`，这里不捕获任何页面 state。
 */
export function buildDiffColumns(t: TFunction, colorSuccess: string): ColumnsType<VersionDiffRow> {
  return [
    {
      title: t('taskDetail.version.diff.key'),
      dataIndex: 'key',
      width: 170,
      render: (k: string) => <Text code style={{ fontSize: 13, wordBreak: 'break-all' }}>{k}</Text>,
    },
    {
      title: t('taskDetail.version.diff.old'),
      dataIndex: 'old',
      render: (v: unknown) => (
        <Text type="danger" style={{ fontSize: 12, fontFamily: 'monospace', wordBreak: 'break-all' }}>
          {formatDiffValue(v)}
        </Text>
      ),
    },
    {
      title: t('taskDetail.version.diff.new'),
      dataIndex: 'new',
      render: (v: unknown) => (
        <Text style={{ fontSize: 12, fontFamily: 'monospace', wordBreak: 'break-all', color: colorSuccess }}>
          {formatDiffValue(v)}
        </Text>
      ),
    },
  ];
}

export interface VersionDiffMobileProps {
  rows: VersionDiffRow[];
  columns: ColumnsType<VersionDiffRow>;
  emptyText: ReactNode;
}

export default function VersionDiffMobile({ rows, columns, emptyText }: VersionDiffMobileProps) {
  return (
    <div
      data-testid="version-diff-mobile"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
      ) : (
        rows.map((row) => (
          <Card key={row.key} size="small" data-testid={`version-diff-mobile-${row.key}`}>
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
                  ? (column.render(value, row, columnIndex) as ReactNode)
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
    </div>
  );
}
