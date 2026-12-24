/**
 * W7-5 换班申请与审批页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取 `/api/shift-swaps` 数据并处理错误。
 * 路由 `/shift-swaps` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import ShiftSwapPanel from './ShiftSwapPanel';

export default function ShiftSwapPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="shift-swap-page">
      <PageHeader
        title={t('shiftSwap.title')}
        description={t('shiftSwap.description')}
      />
      <ShiftSwapPanel />
    </PageCanvas>
  );
}
