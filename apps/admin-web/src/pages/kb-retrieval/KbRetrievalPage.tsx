import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import KbRetrievalPanel from './KbRetrievalPanel';

/**
 * W16-8 知识库检索问答引用溯源页面（薄页面壳）。
 *
 * 路由 `/kb-retrieval` 与 i18n 单元 `kbRetrieval` 由 lead 集成时接线。
 */
export default function KbRetrievalPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="kb-retrieval-page">
      <PageHeader
        title={t('kbRetrieval.title')}
        description={t('kbRetrieval.description')}
      />
      <KbRetrievalPanel />
    </PageCanvas>
  );
}
