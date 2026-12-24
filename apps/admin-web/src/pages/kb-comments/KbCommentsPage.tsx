/**
 * W7-7 知识库文档评论与批注页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取 `/api/kb-comments` 数据并处理错误。
 * 路由 `/kb-comments` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import KbCommentsPanel from './KbCommentsPanel';

export default function KbCommentsPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="kb-comments-page">
      <PageHeader
        title={t('kbComments.title')}
        description={t('kbComments.description')}
      />
      <KbCommentsPanel />
    </PageCanvas>
  );
}
