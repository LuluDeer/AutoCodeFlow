/**
 * W16-6 出网策略表单字段（全局与执行器覆写共用）。
 *
 * executor 模式下敏感字段（proxyUrl / noProxy / caCert）与 allowHosts 提供三种
 * 模式：继承全局（省略键）、显式清空（null / []）、自定义值（非空值）。
 */
import type { FormInstance } from 'antd';
import { Form, Input, Select, Space, Switch } from 'antd';
import { useTranslation } from 'react-i18next';

import type { FieldMode, PolicyFormValues } from './policy-payload';

interface PolicyFormFieldsProps {
  form: FormInstance<PolicyFormValues>;
  scope: 'global' | 'executor';
  caCertConfigured?: boolean;
}

export default function PolicyFormFields({
  form,
  scope,
  caCertConfigured = false,
}: PolicyFormFieldsProps) {
  const { t } = useTranslation();
  const modes: { label: string; value: FieldMode }[] = [
    { label: t('executorNetworkPolicies.mode.inherit'), value: 'inherit' },
    { label: t('executorNetworkPolicies.mode.clear'), value: 'clear' },
    { label: t('executorNetworkPolicies.mode.custom'), value: 'custom' },
  ];
  // 全局层没有上层基线：CA 仅保留 clear（显式清空）/ custom（留空保留现值）两种口径。
  const caModes =
    scope === 'global' ? modes.filter((m) => m.value !== 'inherit') : modes;

  const modeSelect = (
    name: 'proxyMode' | 'noProxyMode' | 'caMode' | 'allowMode',
    options: { label: string; value: FieldMode }[] = modes,
  ) => (
    <Form.Item name={name} noStyle>
      <Select style={{ width: 220 }} options={options} />
    </Form.Item>
  );

  const proxyMode = Form.useWatch('proxyMode', form);
  const noProxyMode = Form.useWatch('noProxyMode', form);
  const caMode = Form.useWatch('caMode', form);
  const allowMode = Form.useWatch('allowMode', form);

  return (
    <Form form={form} layout="vertical">
      <Form.Item label={t('executorNetworkPolicies.fields.proxyUrl')}>
        <Space orientation="vertical" style={{ width: '100%' }} size={4}>
          {scope === 'executor' ? modeSelect('proxyMode') : null}
          {proxyMode !== 'inherit' || scope === 'global' ? (
            <Form.Item
              name="proxyUrl"
              noStyle
              rules={[
                {
                  validator: async (_, value: string | undefined) => {
                    const trimmed = (value ?? '').trim();
                    if (!trimmed) return Promise.resolve();
                    if (!/^https?:\/\/[^\s/]+/i.test(trimmed)) {
                      return Promise.reject(
                        new Error(t('executorNetworkPolicies.validation.proxyInvalid')),
                      );
                    }
                    return Promise.resolve();
                  },
                },
              ]}
            >
              <Input
                placeholder={t('executorNetworkPolicies.fields.proxyUrlPlaceholder')}
                maxLength={2048}
                disabled={scope === 'executor' && proxyMode === 'clear'}
              />
            </Form.Item>
          ) : null}
        </Space>
      </Form.Item>

      <Form.Item label={t('executorNetworkPolicies.fields.noProxy')}>
        <Space orientation="vertical" style={{ width: '100%' }} size={4}>
          {scope === 'executor' ? modeSelect('noProxyMode') : null}
          {noProxyMode !== 'inherit' || scope === 'global' ? (
            <Form.Item name="noProxy" noStyle>
              <Input
                placeholder={t('executorNetworkPolicies.fields.noProxyPlaceholder')}
                maxLength={4096}
                disabled={scope === 'executor' && noProxyMode === 'clear'}
              />
            </Form.Item>
          ) : null}
        </Space>
      </Form.Item>

      <Form.Item
        label={t('executorNetworkPolicies.fields.caCert')}
        extra={caCertConfigured ? t('executorNetworkPolicies.fields.caCertConfigured') : undefined}
      >
        <Space orientation="vertical" style={{ width: '100%' }} size={4}>
          {modeSelect('caMode', caModes)}
          {caMode !== 'inherit' || scope === 'global' ? (
            <Form.Item name="caCert" noStyle>
              <Input.TextArea
                rows={4}
                maxLength={65536}
                placeholder={t('executorNetworkPolicies.fields.caCertPlaceholder')}
                disabled={scope === 'executor' && caMode === 'clear'}
                autoComplete="off"
              />
            </Form.Item>
          ) : null}
        </Space>
      </Form.Item>

      <Form.Item label={t('executorNetworkPolicies.fields.allowHosts')}>
        <Space orientation="vertical" style={{ width: '100%' }} size={4}>
          {scope === 'executor' ? modeSelect('allowMode') : null}
          {allowMode !== 'inherit' || scope === 'global' ? (
            <Form.Item
              name="allowHosts"
              noStyle
              rules={[
                {
                  validator: async (_, list: string[] | undefined) => {
                    for (const item of list ?? []) {
                      if (item.includes('*')) {
                        return Promise.reject(
                          new Error(t('executorNetworkPolicies.validation.wildcardForbidden')),
                        );
                      }
                    }
                    return Promise.resolve();
                  },
                },
              ]}
            >
              <Select
                mode="tags"
                open={false}
                suffix={null}
                placeholder={t('executorNetworkPolicies.fields.allowHostsPlaceholder')}
                tokenSeparators={[',', ' ']}
                disabled={scope === 'executor' && allowMode === 'clear'}
              />
            </Form.Item>
          ) : null}
        </Space>
      </Form.Item>

      <Space size={32} wrap>
        <Form.Item
          name="denyPrivateNetwork"
          label={t('executorNetworkPolicies.fields.denyPrivateNetwork')}
          valuePropName="checked"
        >
          <Switch />
        </Form.Item>
        <Form.Item
          name="enabled"
          label={t('executorNetworkPolicies.fields.enabled')}
          valuePropName="checked"
        >
          <Switch />
        </Form.Item>
      </Space>
    </Form>
  );
}
