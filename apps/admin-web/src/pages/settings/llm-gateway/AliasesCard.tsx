import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Card, Input, Space, Typography } from 'antd';
import { message } from '../../../utils/toast';
import { showApiError } from '../../../utils/error';
import { gatewayApi } from './api';
import { LLM_ALIAS_KEYS } from './constants';
import type { AliasMap, AliasTarget } from './types';

const ALIAS_LABEL: Record<string, string> = {
  fast: 'llmGateway.alias.fast',
  balanced: 'llmGateway.alias.balanced',
  reasoning: 'llmGateway.alias.reasoning',
};

const EMPTY_TARGET: AliasTarget = { providerId: '', model: '' };

/**
 * W4-1：模型别名编辑卡片。
 * 三个稳定别名各自绑定注册表提供方与模型；保存时后端校验目标可用、拦截自映射与别名环。
 */
export default function AliasesCard({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Record<string, AliasTarget>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const map = await gatewayApi.listAliases();
      const next: Record<string, AliasTarget> = {};
      for (const key of LLM_ALIAS_KEYS) {
        next[key] = map[key] ?? { ...EMPTY_TARGET };
      }
      setDraft(next);
    } catch (err) {
      setLoadError(err);
      showApiError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const updateTarget = (key: string, patch: Partial<AliasTarget>) => {
    setDraft((prev) => ({
      ...prev,
      [key]: { ...(prev[key] ?? EMPTY_TARGET), ...patch },
    }));
  };

  const onSave = async () => {
    const payload: AliasMap = {};
    for (const key of LLM_ALIAS_KEYS) {
      const target = draft[key];
      if (target && (target.providerId.trim() || target.model.trim())) {
        payload[key] = {
          providerId: target.providerId.trim(),
          model: target.model.trim(),
        };
      }
    }
    setSaving(true);
    try {
      await gatewayApi.saveAliases(payload);
      message.success(t('llmGateway.aliases.saved'));
      await load();
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card size={compact ? 'small' : 'default'} title={t('llmGateway.tab.aliases')}>
      <Typography.Paragraph type="secondary">
        {t('llmGateway.aliases.hint')}
      </Typography.Paragraph>
      {loadError ? (
        <Alert type="error" showIcon title={t('llmGateway.common.loadFailed')} />
      ) : null}
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        {LLM_ALIAS_KEYS.map((key) => (
          <Space key={key} wrap align="baseline" size={12}>
            <Typography.Text strong style={{ minWidth: 88 }}>
              {t(ALIAS_LABEL[key])}
            </Typography.Text>
            <Input
              style={{ width: 220 }}
              value={draft[key]?.providerId ?? ''}
              placeholder={t('llmGateway.aliases.providerPlaceholder')}
              onChange={(e) => updateTarget(key, { providerId: e.target.value })}
            />
            <Input
              style={{ width: 220 }}
              value={draft[key]?.model ?? ''}
              placeholder={t('llmGateway.aliases.modelPlaceholder')}
              onChange={(e) => updateTarget(key, { model: e.target.value })}
            />
          </Space>
        ))}
        <Button
          type="primary"
          loading={saving || loading}
          onClick={() => void onSave()}
        >
          {t('llmGateway.aliases.save')}
        </Button>
      </Space>
    </Card>
  );
}
