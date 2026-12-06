/**
 * 项目详情 · 最近失败 / 最近活动移动端卡片列表（≤768px 结构级降级）。
 *
 * 桌面两张 Table 的 `scroll.x` 分别是 860 / 640：390px 视口下只能看到第一列，
 * 失败原因、错误消息、时间与耗时全靠横向滚动。CSS 无法把 Table 变成卡片，故由
 * `ProjectDetailPage` 按 `useIsMobile()` 做结构级切换，本组件承载移动形态：
 *
 *   · 每行一张 `Card size="small"`，列标题作 label、单元格作 value，
 *     按 `minmax(64px, auto) 1fr` 两列排布；
 *   · 单元格直接复用桌面列的 `render(value, row, index)`：状态 Tag、失败原因
 *     本地化标签、时间/耗时格式化与桌面完全同源，不在移动端复制第二套逻辑；
 *   · 带 `dataIndex` 的列按 antd 约定取 `row[dataIndex]`（支持路径数组），
 *     无 `dataIndex` 的列传 `undefined`——与 Table 的取值语义一致；
 *   · 空数组用 `Empty` 渲染调用方传入的 `emptyText`；不发起请求、不引入动作。
 */
import { Fragment, type ReactNode } from 'react';
import { Card, Empty } from 'antd';
import type { ColumnsType } from 'antd/es/table';

export interface ProjectRecentMobileListProps<T> {
  title: string;
  rows: T[];
  columns: ColumnsType<T>;
  emptyText: ReactNode;
  testId: string;
}

type DataIndex = string | number | readonly (string | number)[];

/** antd Table 的 dataIndex 取值语义：单键 / 数字键 / 路径数组；无 dataIndex 返回 undefined。 */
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

export default function ProjectRecentMobileList<T extends { id: string }>({
  title,
  rows,
  columns,
  emptyText,
  testId,
}: ProjectRecentMobileListProps<T>) {
  return (
    <section className="cx-card" data-testid={testId}>
      <div className="cx-card-head">
        <div>
          <h2 className="cx-card-title">{title}</h2>
        </div>
      </div>
      <div style={{ padding: '12px 14px' }}>
        {rows.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {rows.map((row, index) => (
              <Card
                key={row.id}
                size="small"
                data-testid={`${testId}-card-${row.id}`}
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
                      // rc-table 的 render 返回类型允许 RenderedCell（合并单元格指令）；
                      // 本组件只消费普通 ReactNode，与 Table 消费面的实际语义一致。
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
                        <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                          {rendered}
                        </span>
                      </Fragment>
                    );
                  })}
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
