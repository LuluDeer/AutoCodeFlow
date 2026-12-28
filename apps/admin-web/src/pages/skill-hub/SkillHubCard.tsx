/**
 * R40-S7：技能大厅发现卡片。
 *
 * 紧凑应用商店风：名称 + 收藏星标、类型徽标、版本、评分均值 / 人数、描述摘要与
 * 安装 / 升级按钮。卡片整体可点进详情抽屉；星标与安装按钮停止冒泡，避免误触。
 */
import { Button, Rate, Space, Tag, Typography } from 'antd';
import { StarFilled, StarOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type {
  InstallationItem,
  ReviewSummary,
  SkillHubCapability,
} from './types';

const { Text, Paragraph } = Typography;

interface SkillHubCardProps {
  cap: SkillHubCapability;
  favored: boolean;
  summary?: ReviewSummary;
  installRow?: InstallationItem;
  installing: boolean;
  onToggleFavorite: (cap: SkillHubCapability) => void;
  onInstall: (cap: SkillHubCapability) => void;
  onOpen: (cap: SkillHubCapability) => void;
}

/** 类型徽标颜色（未知类型回落默认色）。 */
const KIND_COLOR: Record<string, string> = {
  skill: 'blue',
  mcp: 'geekblue',
  agent: 'purple',
  provider: 'cyan',
  template: 'orange',
};

export function SkillHubCard({
  cap,
  favored,
  summary,
  installRow,
  installing,
  onToggleFavorite,
  onInstall,
  onOpen,
}: SkillHubCardProps) {
  const { t } = useTranslation();
  const updateAvailable = installRow?.updateAvailable ?? false;

  const kindLabel = (kind: string): string => {
    const key = `skillHub.kind.${kind}`;
    const translated = t(key);
    return translated === key ? kind : translated;
  };

  return (
    <div
      className="cx-card skill-hub-card"
      data-testid={`skill-hub-card-${cap.key}`}
      onClick={() => onOpen(cap)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onOpen(cap);
      }}
    >
      <div className="skill-hub-card-head">
        <Text strong className="skill-hub-card-label" ellipsis>
          {cap.label}
        </Text>
        <Button
          type="text"
          size="small"
          aria-label={t('skillHub.card.favorite')}
          icon={
            favored ? (
              <StarFilled style={{ color: '#faad14' }} />
            ) : (
              <StarOutlined />
            )
          }
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite(cap);
          }}
          data-testid={`skill-hub-fav-${cap.key}`}
        />
      </div>

      <div className="skill-hub-card-meta">
        <Tag color={KIND_COLOR[cap.kind] ?? 'default'}>
          {kindLabel(cap.kind)}
        </Tag>
        <Text type="secondary" className="sys-mono">
          v{cap.version}
        </Text>
      </div>

      <Paragraph
        type="secondary"
        className="skill-hub-card-desc"
        ellipsis={{ rows: 2 }}
      >
        {cap.description || t('skillHub.card.noDescription')}
      </Paragraph>

      <div className="skill-hub-card-foot">
        <Space size={4} align="center">
          <Rate
            disabled
            value={summary?.averageRating ?? 0}
            allowHalf
            style={{ fontSize: 12 }}
            className="skill-hub-card-rate"
          />
          <Text type="secondary" className="skill-hub-card-rating">
            {summary && summary.count > 0
              ? t('skillHub.card.rating', {
                  avg: summary.averageRating,
                  count: summary.count,
                })
              : t('skillHub.card.noRating')}
          </Text>
        </Space>
        <Button
          size="small"
          type={installRow ? 'default' : 'primary'}
          loading={installing}
          disabled={!!installRow && !updateAvailable}
          onClick={(e) => {
            e.stopPropagation();
            onInstall(cap);
          }}
          data-testid={`skill-hub-install-${cap.key}`}
        >
          {updateAvailable
            ? t('skillHub.card.upgrade')
            : installRow
              ? t('skillHub.card.installed')
              : t('skillHub.card.install')}
        </Button>
      </div>
    </div>
  );
}
