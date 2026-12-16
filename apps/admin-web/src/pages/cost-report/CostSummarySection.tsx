import { Card, Empty, Space, Statistic, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';

import type { CostDayTotal, CostScopeTotal, CostSummary } from '../../api/employee-cost-events';
import { useIsMobile } from '../../hooks/useIsMobile';
import { formatDateTime } from '../../utils/timeFormat';
import { formatAmountRu, scopeTagColor } from './costReportFormat';

/**
 * 汇总区子组件（卡片 + 按层级 + 按天趋势表）。
 *
 * 图表选型：本页用 **antd Table** 呈现按天趋势，而不是引入 recharts。
 * 理由：① 本仓 recharts 的既有消费方都在 dashboard/cockpit 这类「长期驻留」
 * 页面，本页是低频报表页，加一条图表依赖链会把它推进首屏 chunk 预算；
 * ② 报表最需要的是「每一行都能读、能复制、能被 e2e 断言」，表格天然满足，
 * 图表还得再配一份可访问性兜底。数据面本身仍是服务端 SQL 聚合，点数有界
 * （窗口 ≤366 天 ⇒ ≤367 个点）。

/** 单条黄金口径：总额 / 条数 / 实际生效窗口。 */
export function CostSummaryCards({ summary }: { summary: CostSummary }) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  // 窄屏（≤768）堆叠时收掉固定 minWidth，避免 320px 卡片把内容区顶出横滚；桌面侧排口径不变。
  const wideCardMinWidth = isMobile ? 0 : 320;
  return (
    <Space wrap size={16} data-testid="cost-summary-cards">
      <Card size="small" style={{ minWidth: isMobile ? 150 : 200 }}>
        <Statistic
          title={t('costReport.summary.totalRu')}
          value={formatAmountRu(summary.totalRu)}
          suffix={t('costReport.unit.ru')}
          data-testid="cost-summary-total"
        />
      </Card>
      <Card size="small" style={{ minWidth: isMobile ? 120 : 160 }}>
        <Statistic
          title={t('costReport.summary.count')}
          value={summary.count}
          data-testid="cost-summary-count"
        />
      </Card>
      <Card size="small" style={{ minWidth: wideCardMinWidth }}>
        <Typography.Text type="secondary">
          {t('costReport.summary.byScope')}
        </Typography.Text>
        <div data-testid="cost-summary-by-scope">
          {summary.byScope.length === 0 ? (
            <Typography.Text type="secondary">—</Typography.Text>
          ) : (
            <Space wrap size={12}>
              {summary.byScope.map((row) => (
                <span key={row.scope}>
                  <Tag color={scopeTagColor(row.scope)}>
                    {t(`costReport.scope.${row.scope}`)}
                  </Tag>
                  <Typography.Text code>{formatAmountRu(row.totalRu)}</Typography.Text>
                  <Typography.Text type="secondary">
                    {' '}
                    ×{row.count}
                  </Typography.Text>
                </span>
              ))}
            </Space>
          )}
        </div>
      </Card>
      <Card size="small" style={{ minWidth: wideCardMinWidth }}>
        <Typography.Text type="secondary">
          {t('costReport.summary.window', {
            from: formatDateTime(summary.from),
            to: formatDateTime(summary.to),
          })}
        </Typography.Text>
      </Card>
    </Space>
  );
}

/** 按 scope 聚合表（与卡片互补：表格给出可断言的逐行数字）。 */
export function CostScopeTable({ rows }: { rows: CostScopeTotal[] }) {
  const { t } = useTranslation();
  const columns: ColumnsType<CostScopeTotal> = [
    {
      title: t('costReport.column.scope'),
      dataIndex: 'scope',
      key: 'scope',
      render: (value: CostScopeTotal['scope']) => (
        <Tag color={scopeTagColor(value)}>{t(`costReport.scope.${value}`)}</Tag>
      ),
    },
    {
      title: t('costReport.column.amountRu'),
      dataIndex: 'totalRu',
      key: 'totalRu',
      align: 'right',
      render: (value: number) => formatAmountRu(value),
    },
    {
      title: t('costReport.column.count'),
      dataIndex: 'count',
      key: 'count',
      align: 'right',
      width: 100,
    },
  ];
  return (
    <Table<CostScopeTotal>
      rowKey={(row) => row.scope}
      columns={columns}
      dataSource={rows}
      pagination={false}
      size="small"
      locale={{ emptyText: t('costReport.summary.empty') }}
      data-testid="cost-scope-table"
    />
  );
}

/** 按天趋势（表格形态；点数由服务端窗口上限约束，天然有界）。 */
export function CostDayTrend({ rows }: { rows: CostDayTotal[] }) {
  const { t } = useTranslation();
  const title = (
    <Typography.Text type="secondary">{t('costReport.summary.byDay')}</Typography.Text>
  );
  if (rows.length === 0) {
    return (
      <div data-testid="cost-day-trend">
        {title}
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('costReport.summary.empty')}
          data-testid="cost-day-trend-empty"
        />
      </div>
    );
  }
  const columns: ColumnsType<CostDayTotal> = [
    { title: t('costReport.column.date'), dataIndex: 'date', key: 'date', width: 140 },
    {
      title: t('costReport.column.amountRu'),
      dataIndex: 'totalRu',
      key: 'totalRu',
      align: 'right',
      render: (value: number) => formatAmountRu(value),
    },
    {
      title: t('costReport.column.count'),
      dataIndex: 'count',
      key: 'count',
      align: 'right',
      width: 100,
    },
  ];
  return (
    <div data-testid="cost-day-trend">
      {title}
      <Table<CostDayTotal>
        rowKey={(row) => row.date}
        columns={columns}
        dataSource={rows}
        pagination={false}
        size="small"
        data-testid="cost-day-trend-table"
      />
    </div>
  );
}
