/**
 * W4-8 · 治理概览统计卡片 + 打分入口。
 */
import { Button, Card, Space, Statistic } from 'antd';
import { useTranslation } from 'react-i18next';
import type { GovernanceStats } from './types';

interface GovernanceStatsCardsProps {
  stats: GovernanceStats | null;
  loading: boolean;
  scoring: boolean;
  onPreview: () => void;
  onAutoScore: () => void;
}

export default function GovernanceStatsCards({
  stats,
  loading,
  scoring,
  onPreview,
  onAutoScore,
}: GovernanceStatsCardsProps) {
  const { t } = useTranslation();

  const cards = [
    { key: 'active', label: t('memoryGov.stats.active'), value: stats?.active ?? 0 },
    { key: 'superseded', label: t('memoryGov.stats.superseded'), value: stats?.superseded ?? 0 },
    { key: 'archived', label: t('memoryGov.stats.archived'), value: stats?.archived ?? 0 },
    { key: 'lowImportance', label: t('memoryGov.stats.lowImportance'), value: stats?.lowImportance ?? 0 },
    {
      key: 'avgImportance',
      label: t('memoryGov.stats.avgImportance'),
      value: stats ? Number(stats.avgImportance.toFixed(2)) : 0,
    },
    { key: 'candidateGroups', label: t('memoryGov.stats.candidateGroups'), value: stats?.candidateGroups ?? 0 },
  ];

  return (
    <Card>
      <Space orientation="vertical" style={{ width: '100%' }} size={16}>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
            gap: 16,
          }}
        >
          {cards.map((card) => (
            <Statistic key={card.key} title={card.label} value={card.value} loading={loading} />
          ))}
        </div>
        <Space orientation="horizontal">
          <Button onClick={onPreview} disabled={scoring}>
            {t('memoryGov.action.scorePreview')}
          </Button>
          <Button type="primary" onClick={onAutoScore} loading={scoring}>
            {t('memoryGov.action.autoScore')}
          </Button>
        </Space>
      </Space>
    </Card>
  );
}
