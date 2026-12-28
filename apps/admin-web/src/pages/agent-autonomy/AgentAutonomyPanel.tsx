/**
 * W3-3：Agent 自治面板——子代理 + 定时投递。
 *
 * default export，供 lead 挂载到会话页 / 工作台：
 *  - `sessionId` 有值：子代理操作与新建投递直接针对该会话；
 *  - `sessionId` 缺省：面板内提供会话 ID 输入，定时投递列表展示本人名下全部任务。
 *
 * 词条单元 `agentAutonomy` 由 lead 跑 `npm run i18n:units` 登记后随路由懒加载。
 */
import { Card, Tabs } from 'antd';
import { useTranslation } from 'react-i18next';
import '../../i18n';
import SubagentTab from './SubagentTab';
import DeliveryTab from './DeliveryTab';

interface AgentAutonomyPanelProps {
  /** 绑定的目标会话 ID（可选）。 */
  sessionId?: string;
}

export default function AgentAutonomyPanel({ sessionId }: AgentAutonomyPanelProps) {
  const { t } = useTranslation();

  return (
    <Card title={t('agentAutonomy.panel.title')}>
      <Tabs
        items={[
          {
            key: 'subagents',
            label: t('agentAutonomy.panel.tabSubagents'),
            children: <SubagentTab sessionId={sessionId} />,
          },
          {
            key: 'deliveries',
            label: t('agentAutonomy.panel.tabDeliveries'),
            children: <DeliveryTab sessionId={sessionId} />,
          },
        ]}
      />
    </Card>
  );
}
