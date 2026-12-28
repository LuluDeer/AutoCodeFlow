/**
 * 执行器详情 · 执行历史移动端卡片列表（≤768px 结构级降级）。
 *
 * 桌面执行历史表固定 `scroll.x=780`：390px 下首屏只能看到任务名一列，状态、
 * 开始时间、时长、退出码与错误摘要全靠横向滚动。CSS 无法把 Table 变成卡片，
 * 故由 `ExecutorDetailPage` 按 `useIsMobile()` 做结构级切换，本组件承载移动形态：
 *
 *   · 每行一张 `Card size="small"`，列标题作 label、单元格作 value，按
 *     `minmax(64px, auto) 1fr` 两列紧凑排布；
 *   · 单元格直接复用桌面列的 `render(value, row, index)`：任务名 Link、状态 Badge、
 *     开始时间 / 时长 / 退出码格式化与桌面完全同源，不在移动端复制第二套逻辑；
 *   · 带 `dataIndex` 的列按 antd 约定取 `row[dataIndex]`（支持路径数组），
 *     无 `dataIndex` 的列传 `undefined`——与 Table 的取值语义一致；
 *   · 首屏加载用卡片骨架（不把「还没读到」说成「没有记录」）；空数组用 `Empty`
 *     渲染调用方传入的 `emptyText`；底部 `Pagination` 固定 pageSize=20、
 *     不显示 size changer，total 沿用调用方传入值；
 *   · 不发起请求、不引入动作。
 */
import { Fragment, type ReactNode } from 'react';
import { Card, Empty, Pagination } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { ExecutorExecution } from '../../api/executors';
import PageSkeleton from '../../components/PageSkeleton';

export interface ExecutorExecutionsMobileListProps {
  rows: ExecutorExecution[];
  /** 桌面表格的同一份列定义——单元格 render 从这里复用。 */
  columns: ColumnsType<ExecutorExecution>;
  loading: boolean;
  page: number;
  total: number;
  onPageChange: (page: number) => void;
  onOpen?: (row: ExecutorExecution) => void;
  emptyText: ReactNode;
}

type DataIndex = string | number | readonly (string | number)[];

/** antd Table 的 dataIndex 取值语义：单键 / 数字键 / 路径数组；无 dataIndex 返回 undefined。 */
function readDataIndex(row: ExecutorExecution, dataIndex: DataIndex | undefined): unknown {
  if (dataIndex === undefined || dataIndex === null) return undefined;
  const keys = Array.isArray(dataIndex) ? dataIndex : [dataIndex];
  let current: unknown = row;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string | number, unknown>)[key as string | number];
  }
  return current;
}

export default function ExecutorExecutionsMobileList({
  rows,
  columns,
  loading,
  page,
  total,
  onPageChange,
  onOpen,
  emptyText,
}: ExecutorExecutionsMobileListProps) {
  if (loading && rows.length === 0) {
    return (
      <div data-testid="executor-executions-mobile-list">
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      data-testid="executor-executions-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {rows.length === 0 ? (
        emptyText == null ? null : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
        )
      ) : (
        rows.map((row, index) => (
          <Card
            key={row.id}
            size="small"
            className="cx-res-exec-hist-card"
            data-testid={`executor-executions-mobile-card-${row.id}`}
            style={onOpen ? { cursor: 'pointer' } : undefined}
            onClick={(event) => {
              // 任务名本身是 Link：点链接/按钮时不要重复触发整卡导航。
              if ((event.target as HTMLElement).closest('a, button')) return;
              onOpen?.(row);
            }}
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
