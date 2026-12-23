/**
 * R40-S7：「我的收藏」面板——收藏条目列表 + 分页。
 */
import { Alert } from 'antd';
import { useTranslation } from 'react-i18next';
import type { FavoriteItem, InstallationItem } from './types';
import { FavoritesList } from './FavoritesList';
import { SkillHubPagination } from './SkillHubPagination';

interface FavoritesPanelProps {
  rows: FavoriteItem[];
  page: number;
  pageSize: number;
  total: number;
  error: boolean;
  installMap: Record<string, InstallationItem>;
  installingKey?: string;
  onInstall: (fav: FavoriteItem) => void;
  onOpen: (key: string) => void;
  onPageChange: (page: number, pageSize: number) => void;
}

export function FavoritesPanel({
  rows,
  page,
  pageSize,
  total,
  error,
  installMap,
  installingKey,
  onInstall,
  onOpen,
  onPageChange,
}: FavoritesPanelProps) {
  const { t } = useTranslation();

  return (
    <>
      {error ? (
        <Alert
          type="error"
          showIcon
          title={t('skillHub.loadFailed')}
          style={{ marginBottom: 16 }}
        />
      ) : null}
      <FavoritesList
        rows={rows}
        installMap={installMap}
        installingKey={installingKey}
        onInstall={onInstall}
        onOpen={onOpen}
      />
      {rows.length > 0 ? (
        <SkillHubPagination
          current={page}
          pageSize={pageSize}
          total={total}
          onChange={onPageChange}
        />
      ) : null}
    </>
  );
}
