/**
 * W9-6 客观运行质量汇总快照页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取 `/api/operation-quality` 数据并处理错误。
 * 路由 `/operation-quality` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import OperationQualityPanel from './OperationQualityPanel';

export default function OperationQualityPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="operation-quality-page">
      <PageHeader
        title={t('operationQuality.title')}
        description={t('operationQuality.description')}
      />
      <OperationQualityPanel />
    </PageCanvas>
  );
}
