/**
 * W5-6 个人工作台置顶快捷入口页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取 `/api/workbench-pins` 数据并处理错误。
 * 路由 `/workbench-pins` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import WorkbenchPinsPanel from './WorkbenchPinsPanel';

export default function WorkbenchPinsPage() {
  const { t } = useTranslation();

  return (
    <div>
      <PageHeader title={t('workbenchPins.title')} description={t('workbenchPins.description')} />
      <WorkbenchPinsPanel />
    </div>
  );
}
