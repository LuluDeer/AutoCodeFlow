/**
 * W16-1 数据保留与法律保留页面（薄页面壳）。
 *
 * 路由 `/data-retention`（仅 ADMIN）与 i18n 单元 `dataRetention` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import DataRetentionPanel from './DataRetentionPanel';

export default function DataRetentionPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="data-retention-page">
      <PageHeader
        title={t('dataRetention.title')}
        description={t('dataRetention.description')}
      />
      <DataRetentionPanel />
    </PageCanvas>
  );
}
