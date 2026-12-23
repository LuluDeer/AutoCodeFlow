import { Typography, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';

import type { CostEvent, CostEventScope } from '../../api/employee-cost-events';
import { formatDateTime } from '../../utils/timeFormat';
// R30：<1440 收掉 workItemId（1024 首屏保住金额 RU），<1024 再收 scope 标签。
import { useListTableCompact, useListTableNarrow } from '../task-list/useListTableCompact';
import { formatAmountRu, scopeTagColor } from './costReportFormat';

/**
 * 成本事件列表子组件：列定义 + 表格。
 *
 * 从页面主组件拆出（`check:size-caps` 的单函数体 300 行上限）：主组件只持有
 * 数据与编排，列表的列口径在这里单点维护。金额与标签口径来自
 * `costReportFormat.ts`（同一份纯函数，另有独立单测）。
 */

function useCostEventColumns(): ColumnsType<CostEvent> {
  const { t } = useTranslation();
  return [
    {
      title: t('costReport.column.createdAt'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 190,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('costReport.column.scope'),
      dataIndex: 'scope',
      key: 'scope',
      width: 110,
      render: (value: CostEventScope) => (
        <Tag color={scopeTagColor(value)}>{t(`costReport.scope.${value}`)}</Tag>
      ),
    },
    {
      title: t('costReport.column.scopeId'),
      dataIndex: 'scopeId',
      key: 'scopeId',
      ellipsis: true,
      minWidth: 140,
      render: (value: string) => <Typography.Text copyable>{value}</Typography.Text>,
    },
    {
      title: t('costReport.column.workItemId'),
      dataIndex: 'workItemId',
      key: 'workItemId',
      ellipsis: true,
      minWidth: 140,
      render: (value: string | null) =>
        value ? <Typography.Text copyable>{value}</Typography.Text> : '—',
    },
    {
      title: t('costReport.column.amountRu'),
      dataIndex: 'amountRu',
      key: 'amountRu',
      width: 140,
      align: 'right',
      render: (value: number) => formatAmountRu(value),
    },
  ];
}

export interface CostEventTableProps {
  rows: CostEvent[];
  loading: boolean;
  /** 空态节点（由页面按「无数据」语义传入，避免表格自己编空文案）。 */
  emptyNode: React.ReactNode;
}

export default function CostEventTable({
  rows,
  loading,
  emptyNode,
}: CostEventTableProps) {
  const isCompactTable = useListTableCompact();
  const isNarrowTable = useListTableNarrow();
  const allColumns = useCostEventColumns();
  // R30：<1440 隐藏 workItemId（金额列不再被推到屏外），<1024 再收 scope；
  // ≥1440 五列全量恢复。scroll.x 由可见列声明宽/下限现算。
  const columns = isCompactTable
    ? allColumns.filter((column) => {
        const key = String(column.key);
        if (key === 'workItemId') return false;
        if (key === 'scope') return !isNarrowTable;
        return true;
      })
    : allColumns;
  const scrollX = columns.reduce(
    (sum, column) =>
      sum +
      (typeof column.width === 'number'
        ? column.width
        : typeof column.minWidth === 'number'
          ? column.minWidth
          : 0),
    0,
  );
  return (
    <Table<CostEvent>
      rootClassName="cx-table-scroll"
      rowKey={(row) => row.id}
      columns={columns}
      dataSource={rows}
      loading={loading}
      locale={{ emptyText: emptyNode }}
      pagination={false}
      scroll={{ x: scrollX }}
      size="middle"
      data-testid="cost-event-table"
    />
  );
}
