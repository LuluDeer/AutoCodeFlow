/**
 * W6-4：回答质量 KPI 卡组（总数 / 赞 / 踩 / 好评率）。
 *
 * 纯展示组件：只吃已经聚合好的统计结果，不发起请求、不持有筛选状态。
 */
import { Card, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { formatRate } from './format';
import type { AgentFeedbackStats } from './types';

export interface KpiCardsProps {
  stats: AgentFeedbackStats | null;
}

export default function KpiCards({ stats }: KpiCardsProps) {
  const { t } = useTranslation();

  const kpis = [
    { key: 'total', label: t('agentQuality.kpi.total'), value: stats?.total ?? 0 },
    { key: 'up', label: t('agentQuality.kpi.up'), value: stats?.up ?? 0 },
    { key: 'down', label: t('agentQuality.kpi.down'), value: stats?.down ?? 0 },
    {
      key: 'positiveRate',
      label: t('agentQuality.kpi.positiveRate'),
      value: formatRate(stats?.positiveRate ?? 0),
    },
  ];

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
      {kpis.map((item) => (
        <Card key={item.key} size="small" data-testid={'kpi-' + item.key}>
          <Typography.Text type="secondary">{item.label}</Typography.Text>
          <Typography.Title level={3} style={{ margin: '4px 0 0' }}>
            {item.value}
          </Typography.Title>
        </Card>
      ))}
    </div>
  );
}
