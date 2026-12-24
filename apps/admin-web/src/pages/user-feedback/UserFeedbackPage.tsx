/**
 * W7-6 员工建议与问题反馈箱页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取 `/api/user-feedback` 数据并处理错误。
 * 路由 `/user-feedback` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import UserFeedbackPanel from './UserFeedbackPanel';

export default function UserFeedbackPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="user-feedback-page">
      <PageHeader
        title={t('userFeedback.title')}
        description={t('userFeedback.description')}
      />
      <UserFeedbackPanel />
    </PageCanvas>
  );
}
