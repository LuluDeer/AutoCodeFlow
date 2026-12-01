/**
 * Console V5 —— 本机（桌面桥）Agent 状态条。
 *
 * 收成一行：状态点 + 执行器名 + 能力 chip + 取消按钮 + 最近事件摘要，
 * 不再是独立卡片（无阴影、无标题栏）。仅在桥完整存在时渲染。
 * 事件 payload 经白名单归一化后只作为 React 文本节点展示，不执行、不注入 HTML。
 */
import { Button, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { DesktopAgentEventType } from '../../api/desktop-bridge';
import { useDesktopAgent } from '../../hooks/workbench/useDesktopAgent';

const { Text } = Typography;

function eventTypeLabel(t: (key: string) => string, type: DesktopAgentEventType): string {
  switch (type) {
    case 'phase': return t('workbench.desktop.eventType.phase');
    case 'plan': return t('workbench.desktop.eventType.plan');
    case 'file': return t('workbench.desktop.eventType.file');
    case 'trial': return t('workbench.desktop.eventType.trial');
    case 'browser': return t('workbench.desktop.eventType.browser');
    case 'gui': return t('workbench.desktop.eventType.gui');
    case 'screenshot': return t('workbench.desktop.eventType.screenshot');
    case 'verify': return t('workbench.desktop.eventType.verify');
    case 'status': return t('workbench.desktop.eventType.status');
    case 'error': return t('workbench.desktop.eventType.error');
    default: return type;
  }
}

export default function DesktopAgentStrip() {
  const { t } = useTranslation();
  const { bridge, capabilities, context, events, running, cancelling, cancelError, cancelAssignment } = useDesktopAgent();

  if (!bridge) return null;

  const canShowContext = capabilities.getDesktopContext;
  const canShowReplay = capabilities.getRecentAgentEvents;
  const canShowLive = capabilities.onAgentEvent;
  const canShowCancel = capabilities.cancelAgentAssignment;
  if (!canShowContext && !canShowReplay && !canShowLive && !canShowCancel) return null;

  const executorName = context.executorName?.trim() || t('workbench.desktop.executorUnknown');
  const agentEnabled = context.agentEnabled === true;
  const platformConfigured = context.platformConfigured === true;
  const recentEvents = events.slice(-5);

  return (
    <div
      className="cxwb-agent"
      data-testid="desktop-agent-strip"
      aria-label={t('workbench.desktop.title')}
    >
      <span className={`cx-dot ${agentEnabled ? 'cx-dot--live' : 'cx-dot--idle'}`} aria-hidden="true" />

      {canShowContext ? (
        <>
          <span className="cxwb-agent-name" data-testid="desktop-agent-executor">
            {executorName}
          </span>
          <span
            className={`cxwb-agent-chip${agentEnabled ? ' cxwb-agent-chip--on' : ''}`}
            data-testid="desktop-agent-enabled"
          >
            {agentEnabled ? t('workbench.desktop.agentEnabled') : t('workbench.desktop.agentDisabled')}
          </span>
          <span
            className={`cxwb-agent-chip${platformConfigured ? ' cxwb-agent-chip--on' : ' cxwb-agent-chip--warn'}`}
            data-testid="desktop-agent-platform"
          >
            {platformConfigured
              ? t('workbench.desktop.platformConfigured')
              : t('workbench.desktop.platformMissing')}
          </span>
        </>
      ) : null}

      {canShowReplay || canShowLive ? (
        <div className="cxwb-agent-events" data-testid="desktop-agent-events">
          {recentEvents.length === 0 ? (
            <span>{t('workbench.desktop.noEvents')}</span>
          ) : (
            recentEvents.map((event, index) => (
              <span
                key={`${event.assignmentId}:${event.timestamp}:${index}`}
                className="cxwb-agent-event"
                data-testid="desktop-agent-event"
              >
                <b>{eventTypeLabel(t, event.type)}</b>
                <span>{event.summary}</span>
                {event.detail ? <span>{event.detail}</span> : null}
              </span>
            ))
          )}
        </div>
      ) : null}

      {canShowCancel && cancelError ? (
        <Text type="danger" className="cxwb-agent-error" data-testid="desktop-agent-cancel-error">
          {t('workbench.desktop.cancelFailed')}
        </Text>
      ) : null}

      {canShowCancel && running ? (
        <Button
          size="small"
          type="text"
          danger
          loading={cancelling}
          onClick={() => void cancelAssignment()}
          data-testid="desktop-agent-cancel"
        >
          {t('workbench.desktop.cancel')}
        </Button>
      ) : null}
    </div>
  );
}
