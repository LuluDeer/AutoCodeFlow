import { Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';

import type { CostAttributionItem } from './types';
import { formatMicroUsd } from './costAttributionFormat';

export interface CostAttributionTableProps {
  items: CostAttributionItem[];
  loading: boolean;
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number, pageSize: number) => void;
}

/** 成本分摊明细表（与卡片/筛选条解耦，单组件控制在尺寸上限内）。 */
export default function CostAttributionTable({
  items,
  loading,
  page,
  pageSize,
  total,
  onPageChange,
}: CostAttributionTableProps) {
  const { t } = useTranslation();
  const columns: ColumnsType<CostAttributionItem> = [
    {
      title: t('costAttribution.column.label'),
      dataIndex: 'label',
      key: 'label',
      render: (value: string, row) => (
        <span>
          {value}
          {row.unpricedCalls > 0 ? (
            <Tag color="orange" style={{ marginInlineStart: 8 }}>
              {t('costAttribution.tag.unpriced')}
            </Tag>
          ) : null}
        </span>
      ),
    },
    {
      title: t('costAttribution.column.calls'),
      dataIndex: 'calls',
      key: 'calls',
      align: 'right',
    },
    {
      title: t('costAttribution.column.promptTokens'),
      dataIndex: 'promptTokens',
      key: 'promptTokens',
      align: 'right',
    },
    {
      title: t('costAttribution.column.completionTokens'),
      dataIndex: 'completionTokens',
      key: 'completionTokens',
      align: 'right',
    },
    {
      title: t('costAttribution.column.costMicroUsd'),
      dataIndex: 'costMicroUsd',
      key: 'costMicroUsd',
      align: 'right',
      render: (value: string) => formatMicroUsd(value),
    },
    {
      title: t('costAttribution.column.unpricedCalls'),
      dataIndex: 'unpricedCalls',
      key: 'unpricedCalls',
      align: 'right',
      render: (value: number, row) => `${value} / ${row.calls}`,
    },
  ];

  return (
    <Table<CostAttributionItem>
      data-testid="cost-attribution-table"
      rowKey={(row) => row.key}
      columns={columns}
      dataSource={items}
      loading={loading}
      size="middle"
      scroll={{ x: 900 }}
      pagination={{
        current: page,
        pageSize,
        total,
        showSizeChanger: true,
        pageSizeOptions: [10, 20, 50, 100],
        onChange: onPageChange,
      }}
    />
  );
}
