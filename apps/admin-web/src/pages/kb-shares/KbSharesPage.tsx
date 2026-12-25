/**
 * W16-7 知识库外部分享页面（薄页面壳）。
 *
 * 路由 `/kb-shares` 与 i18n 单元 `kbShares` 由 lead 收口时注册。
 * 管理端点要求文档属主或 ADMIN（后端逐行强制）；公开读端点免 JWT。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import KbSharesPanel from './KbSharesPanel';

export default function KbSharesPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="kb-shares-page">
      <PageHeader
        title={t('kbShares.title')}
        description={t('kbShares.description')}
      />
      <KbSharesPanel />
    </PageCanvas>
  );
}
