import { useTranslation } from 'react-i18next';
import { Space, Tabs, Typography } from 'antd';
import AliasesCard from './AliasesCard';
import PoliciesCard from './PoliciesCard';
import LogsCard from './LogsCard';
import CapabilitiesCard from './CapabilitiesCard';

/**
 * W4-1：OpenAI 兼容 LLM 网关管理面板（自包含，路由与守卫由 lead 接线）。
 *
 * 三个 Tab：模型别名 / Key 策略 / 调用台账；数据全部由面板自行拉取。
 * `compact` 供窄槽位布局使用，全部 props 可选。
 */
export default function LlmGatewayPanel({ compact = false }: { compact?: boolean } = {}) {
  const { t } = useTranslation();

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%', marginTop: 16 }}>
      <div>
        <Typography.Title level={5} style={{ marginBottom: 4 }}>
          {t('llmGateway.title')}
        </Typography.Title>
        <Typography.Paragraph type="secondary">
          {t('llmGateway.description')}
        </Typography.Paragraph>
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
    </Space>
  );
}
