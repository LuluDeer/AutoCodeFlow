import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import ScimPanel from './ScimPanel';

/** W16-3 SCIM 2.0 目录同步页面（薄页面壳，由 lead 注册 `/scim` 路由与 `scim` 词条单元）。 */
export default function ScimPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="scim-page">
      <PageHeader title={t('scim.title')} description={t('scim.description')} />
      <ScimPanel />
    </PageCanvas>
  );
}
