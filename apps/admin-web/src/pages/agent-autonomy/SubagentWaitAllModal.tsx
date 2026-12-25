/**
 * W18：等待全部子代理的聚合结果弹窗。
 *
 * 只负责把 `SubagentWaitAllResult` 渲染出来：汇总计数 + 每个子项的 status 与
 * 截断后的 summary / lastAssistant.content。请求与状态归 SubagentTab 管。
 */
import { Button, Modal, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { SubagentWaitAllResult } from './api';
import { AGENT_SESSION_STATUS_COLOR } from '../../utils/status-color';
import { agentStatusLabel } from '../../utils/agent-label';

const { Text } = Typography;

const WAIT_ANSWER_MAX_LENGTH = 120;

function truncateText(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
}

interface SubagentWaitAllModalProps {
  result: SubagentWaitAllResult | null;
  onClose: () => void;
}

export default function SubagentWaitAllModal({ result, onClose }: SubagentWaitAllModalProps) {
  const { t } = useTranslation();

  return (
    <Modal
      open={!!result}
      title={t('agentAutonomy.subagent.waitAllResultTitle')}
      onCancel={onClose}
      footer={<Button onClick={onClose}>{t('agentAutonomy.common.close')}</Button>}
      width={720}
    >
      {result && (
        <div data-testid="subagent-wait-all-result">
          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
            <Text strong>
              {t('agentAutonomy.subagent.waitAllResultSummary', {
                done: result.done,
                total: result.total,
                pending: result.pending,
                timedOut: result.timedOut,
              })}
            </Text>
            <Text type="secondary">
              {t('agentAutonomy.subagent.waitAllWaited', {
                seconds: Math.round(result.waitedMs / 1000),
              })}
            </Text>
            <Text strong>{t('agentAutonomy.subagent.waitAllResultItems')}</Text>
            {result.items.map((item) => (
              <div key={item.sessionId} data-testid={`subagent-wait-item-${item.sessionId}`}>
                <Space size={4} wrap>
                  <Text code>{item.sessionId}</Text>
                  <Tag color={AGENT_SESSION_STATUS_COLOR[item.status] ?? 'default'}>
                    {agentStatusLabel(item.status, t)}
                  </Tag>
                  {item.timedOut && (
                    <Tag color="volcano">{t('agentAutonomy.subagent.waitAllTimedOut')}</Tag>
                  )}
                  <Text type="secondary">
                    {t('agentAutonomy.subagent.resultSteps', { count: item.totalSteps })}
                  </Text>
                </Space>
                {item.summary && (
                  <div>
                    <Text strong>{t('agentAutonomy.subagent.resultSummary')}</Text>{' '}
                    <Text>{truncateText(item.summary, WAIT_ANSWER_MAX_LENGTH)}</Text>
                  </div>
                )}
                {item.lastAssistant?.content && (
                  <div>
                    <Text strong>{t('agentAutonomy.subagent.resultLastAssistant')}</Text>{' '}
                    <Text>
                      {truncateText(item.lastAssistant.content, WAIT_ANSWER_MAX_LENGTH)}
                    </Text>
                  </div>
                )}
                {!item.summary && !item.lastAssistant?.content && (
                  <Text type="secondary">
                    {t('agentAutonomy.subagent.waitAllItemNoAnswer')}
                  </Text>
                )}
              </div>
            ))}
          </Space>
        </div>
      )}
    </Modal>
  );
}
