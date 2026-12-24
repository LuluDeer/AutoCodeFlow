/**
 * W6-10 会议纪要与行动项页面（薄页面壳）。
 *
 * 仅做页头 + 面板挂载；面板内部自行拉取 \`/api/meeting-notes\` 数据并处理错误。
 * 路由 \`/meeting-notes\` 由 lead 收口时注册。
 */
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import MeetingNotesPanel from './MeetingNotesPanel';

export default function MeetingNotesPage() {
  const { t } = useTranslation();

  return (
    <PageCanvas testId="meeting-notes-page">
      <PageHeader
        title={t('meetingNotes.title')}
        description={t('meetingNotes.description')}
      />
      <MeetingNotesPanel />
    </PageCanvas>
  );
}
