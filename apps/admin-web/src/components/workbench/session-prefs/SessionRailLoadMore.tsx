/**
 * R40-S8：会话栏「加载更多」底栏块（从 Rail 主函数体拆出的纯展示子组件）。
 * 行为与原内联块逐字一致：无更多 / 出错时不渲染。
 */
import { Button } from 'antd';
import { useTranslation } from 'react-i18next';

export interface SessionRailLoadMoreProps {
  hasMore: boolean;
  error: string | null;
  loadedCount: number;
  total: number;
  loadingMore: boolean;
  onLoadMore?: () => void;
}

export default function SessionRailLoadMore({
  hasMore,
  error,
  loadedCount,
  total,
  loadingMore,
  onLoadMore,
}: SessionRailLoadMoreProps) {
  const { t } = useTranslation();
  if (!hasMore || error) return null;
  return (
    <div className="cxwb-rail-more">
      <span className="cxwb-rail-count">
        {t('diagwb.session.loadedCount', { loaded: loadedCount, total })}
      </span>
      <Button
        size="small"
        type="text"
        block
        data-testid="workbench-session-load-more"
        loading={loadingMore}
        onClick={onLoadMore}
      >
        {t('diagwb.session.loadMore')}
      </Button>
    </div>
  );
}
