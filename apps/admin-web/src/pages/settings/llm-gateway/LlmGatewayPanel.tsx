import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Tabs } from 'antd';
import PageHeader from '../../../components/PageHeader';
import PageSkeleton from '../../../components/PageSkeleton';
import { PageCanvas, PageIntro } from '../../../components/ui/page-kit';
import AliasesCard from './AliasesCard';
import PoliciesCard from './PoliciesCard';
import LogsCard from './LogsCard';
import CapabilitiesCard from './CapabilitiesCard';
import QuickConnectDrawer from './QuickConnectDrawer';

const GatewayStrategyAndDryRunPanel = lazy(
  () => import('../../llm-gateway/GatewayStrategyAndDryRunPanel'),
);
const LlmMaskingSandboxTab = lazy(() => import('./LlmMaskingSandboxTab'));
const LlmShadowAndCatalogPanel = lazy(() => import('./LlmShadowAndCatalogPanel'));
const FallbackChaosSimulatorPanel = lazy(
  () => import('./FallbackChaosSimulatorPanel'),
);
const CredentialPoolPanel = lazy(() => import('./CredentialPoolPanel'));

/**
 * W4-1：OpenAI 兼容 LLM 网关管理面板（自包含，路由与守卫由 lead 接线）。
 *
 * Tabs：模型别名 / Key 策略 / 模型能力 / 调用台账；数据全部由面板自行拉取。
 * Wave 42 GW-1：头部新增「快速接入」抽屉入口（OpenAI SDK / curl / CLI 片段）。
 * `compact` 供窄槽位布局使用，全部 props 可选。
 */
export default function LlmGatewayPanel({ compact = false }: { compact?: boolean } = {}) {
  const { t, i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en');
  const [quickConnectOpen, setQuickConnectOpen] = useState(false);

  const quickConnectBtn = (
    <Button
      type="primary"
      onClick={() => setQuickConnectOpen(true)}
      data-testid="llm-gateway-quick-connect"
    >
      {t('llmGateway.quickConnect.button')}
    </Button>
  );

  const content = (
    <>
      {compact ? (
        <PageIntro
          title={t('llmGateway.title')}
          description={t('llmGateway.description')}
          extra={quickConnectBtn}
        />
      ) : (
        <PageHeader
          title={t('llmGateway.title')}
          description={t('llmGateway.description')}
          extra={quickConnectBtn}
        />
      )}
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
          {
            key: 'strategy-dry-run',
            label: isEn ? 'Routing Strategy & Dry-Run' : '路由策略与模拟 (Dry-Run)',
            children: (
              <Suspense fallback={<PageSkeleton />}>
                <GatewayStrategyAndDryRunPanel compact={compact} />
              </Suspense>
            ),
          },
          {
            key: 'privacy-masking',
            label: isEn ? 'Privacy Masking' : '隐私脱敏',
            children: (
              <Suspense fallback={<PageSkeleton />}>
                <LlmMaskingSandboxTab compact={compact} />
              </Suspense>
            ),
          },
          {
            key: 'shadow-catalog',
            label: isEn ? 'Shadow Canary & Model Catalog' : '影子灰度与模型目录',
            children: (
              <Suspense fallback={<PageSkeleton />}>
                <LlmShadowAndCatalogPanel compact={compact} />
              </Suspense>
            ),
          },
          {
            key: 'chaos-simulator',
            label: isEn ? 'Failover Chaos & Pareto' : '容灾混沌演练与帕累托前沿',
            children: (
              <Suspense fallback={<PageSkeleton />}>
                <FallbackChaosSimulatorPanel compact={compact} />
              </Suspense>
            ),
          },
          {
            key: 'credential-pool',
            label: isEn ? 'Credential Pool & Quota Router' : '凭据池与配额路由',
            children: (
              <Suspense fallback={<PageSkeleton />}>
                <CredentialPoolPanel compact={compact} />
              </Suspense>
            ),
          },
        ]}
      />
      <QuickConnectDrawer
        open={quickConnectOpen}
        onClose={() => setQuickConnectOpen(false)}
      />
    </>
  );

  if (compact) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {content}
      </div>
    );
  }

  return <PageCanvas testId="llm-gateway-page">{content}</PageCanvas>;
}