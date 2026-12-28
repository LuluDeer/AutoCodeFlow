import { Table, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';

import { formatMicroUsd, formatSignedMicroUsd } from './costAttributionFormat';
import type { CostAttributionItem } from './types';

export interface CostAttributionTableProps {
  items: CostAttributionItem[];
  loading: boolean;
  page: number;
  pageSize: number;
  total: number;
  showReconciliation?: boolean;
  onPageChange: (page: number, pageSize: number) => void;
}

function renderDeltaTag(microUsd: string | undefined) {
  const text = formatSignedMicroUsd(microUsd);
  const val = microUsd && /^-?\d+$/.test(microUsd) ? BigInt(microUsd) : 0n;
  if (val === 0n) return <Tag color="green">{text}</Tag>;
  return <Tag color={val > 0n ? 'orange' : 'volcano'}>{text}</Tag>;
}

/** 成本分摊明细表（支持可选网关 vs Agent 步骤对账列）。 */
export default function CostAttributionTable({
  items,
  loading,
  page,
  pageSize,
  total,
  showReconciliation = false,
  onPageChange,
}: CostAttributionTableProps) {
  const { t } = useTranslation();
  const baseColumns: ColumnsType<CostAttributionItem> = [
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
      title: showReconciliation
        ? t('costAttribution.table.column.gatewayCost')
        : t('costAttribution.column.costMicroUsd'),
      dataIndex: 'costMicroUsd',
      key: 'costMicroUsd',
      align: 'right',
      render: (value: string) => formatMicroUsd(value),
    },
  ];

  const reconciliationColumns: ColumnsType<CostAttributionItem> = showReconciliation
    ? [
        {
          title: t('costAttribution.summary.agentStepCost'),
          dataIndex: 'agentStepCostMicroUsd',
          key: 'agentStepCostMicroUsd',
          align: 'right',
          render: (value: string | undefined, row) => (
            <Tooltip
              title={t('costAttribution.table.agentStepCountTooltip', {
                count: row.agentStepCount ?? 0,
              })}
            >
              <span>{formatMicroUsd(value ?? '0')}</span>
            </Tooltip>
          ),
        },
        {
          title: t('costAttribution.table.column.reconciliationDelta'),
          dataIndex: 'reconciliationDeltaMicroUsd',
          key: 'reconciliationDeltaMicroUsd',
          align: 'right',
          render: (value: string | undefined) => renderDeltaTag(value),
        },
      ]
    : [];

  const tailColumns: ColumnsType<CostAttributionItem> = [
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
      columns={[...baseColumns, ...reconciliationColumns, ...tailColumns]}
      dataSource={items}
      loading={loading}
      size="middle"
      scroll={{ x: showReconciliation ? 1180 : 900 }}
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
