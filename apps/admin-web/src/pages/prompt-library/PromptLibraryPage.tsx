/**
 * W6-6 团队提示词库页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板自行拉取 /api/prompt-templates 并处理错误。
 * 路由 /prompt-library 由 lead 收口时注册（见切片报告接线清单）。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import PromptLibraryPanel from './PromptLibraryPanel';

export default function PromptLibraryPage() {
  const { t } = useTranslation();

  return (
    <div>
      <PageHeader
        title={t('promptLibrary.title')}
        description={t('promptLibrary.description')}
      />
      <PromptLibraryPanel />
    </div>
  );
}
