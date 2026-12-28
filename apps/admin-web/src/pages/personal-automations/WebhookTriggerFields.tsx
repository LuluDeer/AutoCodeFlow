/**
 * Wave 42 AUTO-1：webhook 触发配置面。
 *
 * - 展示可复制的入站 Webhook URL（`/api/personal-automations/webhooks/:id`）；
 * - 「Generate / Rotate Token」调轮换接口，明文令牌只在本次响应展示一次
 *   （组件状态，不落 localStorage；抽屉销毁即清空），随后只展示前缀；
 * - 新建未保存的规则尚无 id：提示先保存后再回到编辑页生成令牌。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Space, Typography } from 'antd';

import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { rotatePersonalAutomationWebhookToken } from './personalAutomationsExtras.api';

interface WebhookTriggerFieldsProps {
  automationId: string | null;
  tokenPrefix: string | null;
  hasToken: boolean;
  onRotated?: () => void;
}

export default function WebhookTriggerFields({
  automationId,
  tokenPrefix,
  hasToken,
  onRotated,
}: WebhookTriggerFieldsProps) {
  const { t } = useTranslation();
  const [rotating, setRotating] = useState(false);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [currentPrefix, setCurrentPrefix] = useState<string | null>(tokenPrefix);
  const [currentHasToken, setCurrentHasToken] = useState<boolean>(hasToken);

  useEffect(() => {
    setIssuedToken(null);
    setCurrentPrefix(tokenPrefix);
    setCurrentHasToken(hasToken);
  }, [automationId, tokenPrefix, hasToken]);

  const webhookUrl =
    automationId && typeof window !== 'undefined'
      ? `${window.location.origin}/api/personal-automations/webhooks/${automationId}`
      : null;

  const handleRotate = async () => {
    if (!automationId) return;
    setRotating(true);
    try {
      const result = await rotatePersonalAutomationWebhookToken(automationId);
      setIssuedToken(result.webhookToken);
      setCurrentPrefix(result.webhookTokenPrefix);
      setCurrentHasToken(true);
      message.success(t('personalAutomations.webhook.tokenGenerated'));
      onRotated?.();
    } catch (error: unknown) {
      showApiError(error);
    } finally {
      setRotating(false);
    }
  };

  return (
    <Space orientation="vertical" size="small" style={{ width: '100%' }}>
      <div>
        <Typography.Text type="secondary">{t('personalAutomations.webhook.urlLabel')}</Typography.Text>
        {webhookUrl ? (
          <div>
            <Typography.Text code copyable={{ text: webhookUrl }}>
              {webhookUrl}
            </Typography.Text>
          </div>
        ) : (
          <Alert
            type="info"
            showIcon
            title={t('personalAutomations.webhook.saveFirst')}
          />
        )}
      </div>

      {automationId ? (
        <Space wrap align="center" size="small">
          <Button loading={rotating} onClick={() => void handleRotate()}>
            {currentHasToken
              ? t('personalAutomations.webhook.rotateToken')
              : t('personalAutomations.webhook.generateToken')}
          </Button>
          <Typography.Text type="secondary">
            {currentHasToken && currentPrefix
              ? t('personalAutomations.webhook.activePrefix', { prefix: currentPrefix })
              : t('personalAutomations.webhook.noToken')}
          </Typography.Text>
        </Space>
      ) : null}

      {issuedToken ? (
        <Alert
          type="warning"
          showIcon
          title={t('personalAutomations.webhook.copyNow')}
          description={
            <Space orientation="vertical" size="small" style={{ width: '100%' }}>
              <Typography.Text code copyable={{ text: issuedToken }}>
                {issuedToken}
              </Typography.Text>
              <Typography.Text type="secondary">
                {t('personalAutomations.webhook.sendAs')}
              </Typography.Text>
            </Space>
          }
        />
      ) : (
        <Typography.Text type="secondary">
          {t('personalAutomations.webhook.rotatingInvalidates')}
        </Typography.Text>
      )}
    </Space>
  );
}