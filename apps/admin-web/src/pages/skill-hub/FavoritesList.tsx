/**
 * R40-S7：「我的收藏」列表。
 *
 * 收藏条目来自 `/me/favorite-capabilities`（只带 key/label/kind/visibility/收藏时刻），
 * 安装状态与「发现」页共用同一份我的安装映射；点卡片跳转详情抽屉。
 */
import { Button, Space, Tag, Typography } from 'antd';
import { formatDateTime } from '../../utils/timeFormat';
import { useTranslation } from 'react-i18next';
import type { FavoriteItem, InstallationItem } from './types';

const { Text } = Typography;

interface FavoritesListProps {
  rows: FavoriteItem[];
  installMap: Record<string, InstallationItem>;
  installingKey?: string;
  onInstall: (fav: FavoriteItem) => void;
  onOpen: (key: string) => void;
}

export function FavoritesList({
  rows,
  installMap,
  installingKey,
  onInstall,
  onOpen,
}: FavoritesListProps) {
  const { t } = useTranslation();

  const kindLabel = (kind: string): string => {
    const key = `skillHub.kind.${kind}`;
    const translated = t(key);
    return translated === key ? kind : translated;
  };

  if (rows.length === 0) {
    return (
      <Text type="secondary" data-testid="skill-hub-favorites-empty">
        {t('skillHub.favorites.empty')}
      </Text>
    );
  }

  return (
    <div className="skill-hub-fav-list">
      {rows.map((fav) => {
        const installRow = installMap[fav.key];
        const updateAvailable = installRow?.updateAvailable ?? false;
        return (
          <div
            className="cx-card skill-hub-fav-card"
            key={fav.key}
            data-testid={`skill-hub-fav-card-${fav.key}`}
            onClick={() => onOpen(fav.key)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') onOpen(fav.key);
            }}
          >
            <div className="skill-hub-fav-main">
              <Text strong ellipsis>
                {fav.label}
              </Text>
              <Space size={8} wrap>
                <Tag>{kindLabel(fav.kind)}</Tag>
                <Text type="secondary">{formatDateTime(fav.favoritedAt)}</Text>
              </Space>
            </div>
            <Button
              size="small"
              type={installRow ? 'default' : 'primary'}
              loading={installingKey === fav.key}
              disabled={!!installRow && !updateAvailable}
              onClick={(e) => {
                e.stopPropagation();
                onInstall(fav);
              }}
              data-testid={`skill-hub-fav-install-${fav.key}`}
            >
              {updateAvailable
                ? t('skillHub.card.upgrade')
                : installRow
                  ? t('skillHub.card.installed')
                  : t('skillHub.card.install')}
            </Button>
          </div>
        );
      })}
    </div>
  );
}
