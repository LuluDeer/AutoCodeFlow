/**
 * Center pane: timeline + prompt-first composer, or a calm empty state before
 * the first session is selected. Pure presentation; all state/handlers come
 * from WorkbenchPage.
 */
import { Button, Empty, theme, Typography } from 'antd';
import { SendOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import WorkbenchComposer, { type ComposerDraft } from '../../components/workbench/WorkbenchComposer';
import WorkbenchTimeline from '../../components/workbench/WorkbenchTimeline';
import type {
  WorkbenchApprovalDecision,
  WorkbenchSessionDetail,
} from './types-public';

export interface WorkbenchCenterProps {
  detail: WorkbenchSessionDetail | null;
  live: boolean;
  running: boolean;
  sending: boolean;
  actingKey: string | null;
  starterPrompt: string;
  starterCadence: 'once' | 'hourly' | 'daily' | 'weekly' | 'monthly';
  seedToken: number;
  onSend: (draft: ComposerDraft) => void;
  onCancel: () => void;
  onDecide: (key: string, decision: WorkbenchApprovalDecision) => void;
  onRetry: (text: string) => void;
}

export default function WorkbenchCenter({
  detail, live, running, sending, actingKey,
  starterPrompt, starterCadence, seedToken,
  onSend, onCancel, onDecide, onRetry,
}: WorkbenchCenterProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();

  // P1：时间线在受限高度内滚动，Composer 作为兄弟节点 sticky 贴底，
  // 900px 视口下发送按钮始终可见。空态与会话态共用同一条发送通道。
  const composerDock = (testId: string) => (
    <div
      data-testid={testId}
      style={{
        position: 'sticky',
        bottom: 0,
        zIndex: 1,
        flex: '0 0 auto',
        background: token.colorBgContainer,
      }}
    >
      <WorkbenchComposer
        onSend={onSend}
        onCancel={onCancel}
        running={running}
        sending={sending}
        initialPrompt={starterPrompt}
        initialCadence={starterCadence}
        seedToken={seedToken}
      />
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: 12 }}>
      {detail ? (
        <>
          <div
            data-testid="workbench-center-timeline"
            style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto' }}
          >
            <WorkbenchTimeline
              detail={detail}
              live={live}
              actingKey={actingKey}
              onDecide={onDecide}
              onRetry={onRetry}
            />
          </div>
          {composerDock('workbench-composer-dock')}
        </>
      ) : (
        <>
          <div
            data-testid="workbench-center-empty"
            style={{
              flex: '1 1 auto',
              minHeight: 0,
              overflow: 'auto',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('workbench.empty.title')}>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('workbench.empty.desc')}
                </Typography.Text>
                <Button
                  type="primary"
                  icon={<SendOutlined aria-hidden />}
                  onClick={() => onSend({
                    prompt: t('workbench.starter.summarize.prompt'),
                    cadence: 'once',
                    params: {},
                    attachmentNames: [],
                  })}
                  data-testid="workbench-empty-start"
                >
                  {t('workbench.starter.summarize.label')}
                </Button>
              </div>
            </Empty>
          </div>
          {composerDock('workbench-empty-composer')}
        </>
      )}
    </div>
  );
}
