/**
 * W7-4 通过率趋势图（Recharts 折线 + 明细表）。
 *
 * 数据来自 `GET /api/agent-evals/datasets/:id/stats`（最近 20 次已完成运行，
 * 后端按完成时间升序返回）。图表配色走主题令牌，时间展示统一 formatDateTime。
 */
import { useMemo } from 'react';
import type { ColumnsType } from 'antd/es/table';
import { Empty, Space, Table, Typography } from 'antd';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip as RechartTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useTranslation } from 'react-i18next';

import { CHART_COLORS } from '../../theme/tokens';
import { useThemeStore, selectResolvedTheme } from '../../theme/store';
import { formatDateTime } from '../../utils/timeFormat';
import { formatPassRate } from './labels';
import type { EvalRunTrendPoint } from './types';

interface TrendChartProps {
  items: EvalRunTrendPoint[];
}

interface ChartPoint {
  label: string;
  passRate: number;
}

export default function TrendChart({ items }: TrendChartProps) {
  const { t } = useTranslation();
  const isDark = useThemeStore(selectResolvedTheme) === 'dark';

  const data = useMemo<ChartPoint[]>(
    () =>
      items.map((item, index) => ({
        label: t('agentEvals.trend.runLabel', { index: index + 1 }),
        passRate: item.passRate ?? 0,
      })),
    [items, t],
  );

  const columns = useMemo<ColumnsType<EvalRunTrendPoint>>(
    () => [
      {
        title: t('agentEvals.trend.completedAt'),
        dataIndex: 'completedAt',
        key: 'completedAt',
        render: (value: string | null) =>
          value ? formatDateTime(value) : t('agentEvals.run.passRateEmpty'),
      },
      {
        title: t('agentEvals.trend.passRate'),
        dataIndex: 'passRate',
        key: 'passRate',
        render: (value: number | null) => formatPassRate(value, t),
      },
      {
        title: t('agentEvals.trend.passedCases'),
        key: 'cases',
        render: (_: unknown, record) =>
          `${record.passedCases} / ${record.totalCases}`,
      },
    ],
    [t],
  );

  if (items.length === 0) {
    return <Empty description={t('agentEvals.trend.empty')} />;
  }

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Typography.Text strong>{t('agentEvals.trend.title')}</Typography.Text>
      <Typography.Text type="secondary">
        {t('agentEvals.trend.weightedHint')}
      </Typography.Text>
      <div data-testid="agent-evals-trend-chart" style={{ width: '100%' }}>
        <ResponsiveContainer width="100%" height={240}>
          <LineChart data={data} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
            <CartesianGrid
              strokeDasharray="3 3"
              vertical={false}
              stroke={CHART_COLORS.grid(isDark)}
            />
            <XAxis
              dataKey="label"
              tick={{ fontSize: 11, fill: CHART_COLORS.axisText(isDark) }}
              minTickGap={16}
            />
            <YAxis
              domain={[0, 100]}
              width={40}
              tick={{ fontSize: 11, fill: CHART_COLORS.axisText(isDark) }}
            />
            <RechartTooltip
              contentStyle={CHART_COLORS.tooltip(isDark)}
              labelStyle={{ fontSize: 12 }}
            />
            <Line
              type="monotone"
              dataKey="passRate"
              name={t('agentEvals.trend.passRate')}
              stroke={CHART_COLORS.success}
              strokeWidth={2}
              dot={{ r: 3 }}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <Table<EvalRunTrendPoint>
        rowKey="runId"
        size="small"
        columns={columns}
        dataSource={items}
        pagination={false}
      />
    </Space>
  );
}
