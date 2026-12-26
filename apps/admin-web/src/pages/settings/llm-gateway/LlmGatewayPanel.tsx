import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Space, Tabs, Typography } from 'antd';
import AliasesCard from './AliasesCard';
import PoliciesCard from './PoliciesCard';
import LogsCard from './LogsCard';
import CapabilitiesCard from './CapabilitiesCard';
import QuickConnectDrawer from './QuickConnectDrawer';

/**
 * W4-1：OpenAI 兼容 LLM 网关管理面板（自包含，路由与守卫由 lead 接线）。
 *
 * Tabs：模型别名 / Key 策略 / 模型能力 / 调用台账；数据全部由面板自行拉取。
 * Wave 42 GW-1：头部新增「快速接入」抽屉入口（OpenAI SDK / curl / CLI 片段）。
 * `compact` 供窄槽位布局使用，全部 props 可选。
 */
export default function LlmGatewayPanel({ compact = false }: { compact?: boolean } = {}) {
  const { t } = useTranslation();
  const [quickConnectOpen, setQuickConnectOpen] = useState(false);

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%', marginTop: 16 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 16,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <Typography.Title level={5} style={{ marginBottom: 4 }}>
            {t('llmGateway.title')}
          </Typography.Title>
          <Typography.Paragraph type="secondary">
            {t('llmGateway.description')}
          </Typography.Paragraph>
        </div>
        <Button
          type="primary"
          onClick={() => setQuickConnectOpen(true)}
          data-testid="llm-gateway-quick-connect"
        >
          {t('llmGateway.quickConnect.button')}
        </Button>
      </div>
      <Tabs
        items={[
          {
            key: 'aliases',
            label: t('llmGateway.tab.aliases'),
            children: <AliasesCard compact={compact} />,
          },
          {
            key: 'policies',
            label: t('llmGateway.tab.policies'),
            children: <PoliciesCard compact={compact} />,
          },
          {
            key: 'capabilities',
            label: t('llmGateway.tab.capabilities'),
            children: <CapabilitiesCard compact={compact} />,
          },
          {
            key: 'logs',
            label: t('llmGateway.tab.logs'),
            children: <LogsCard compact={compact} />,
          },
        ]}
      />
      <QuickConnectDrawer
        open={quickConnectOpen}
        onClose={() => setQuickConnectOpen(false)}
      />
    </Space>
  );
}