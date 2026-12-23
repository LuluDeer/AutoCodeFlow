import { useCallback, useEffect, useState } from 'react';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { formatDateTime } from '../../../utils/timeFormat';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  Input,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { message } from '../../../utils/toast';
import { showApiError } from '../../../utils/error';
import { filterProvidersForPurpose } from '../ai-provider-filter';
import { fallbackApi, type FallbackEntry, type FallbackHealth } from './api';
import type { AiProviderView, AiPurpose } from '../../../api/ai';

const PURPOSES: AiPurpose[] = ['analysis', 'agent', 'video'];
const MAX_FALLBACKS = 5;

interface AiFallbackChainPanelProps {
  /** 注册表条目（来自上层设置页，避免重复拉取）。 */
  providers: AiProviderView[];
  /** 各用途当前主用指向（空串 = 跟随全局）。 */
  routes: Partial<Record<AiPurpose, { provider: string; model: string }>>;
}

/**
 * R40-S12：用途级 Provider 备选链面板。
 *
 * 只做配置与状态展示：有序备选列表、启用开关、排序、清空；下方展示各 provider
 * 当前冷却状态。实际切换 / 冷却记账在后端 `AiFallbackService`。
 */
export default function AiFallbackChainPanel({
  providers,
  routes,
}: AiFallbackChainPanelProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [purpose, setPurpose] = useState<AiPurpose>('agent');
  const [fallbackMap, setFallbackMap] = useState<
    Record<AiPurpose, FallbackEntry[]>
  >({
    analysis: [],
    agent: [],
    video: [],
  });
  const [entries, setEntries] = useState<FallbackEntry[]>([]);
  const [health, setHealth] = useState<FallbackHealth[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const view = await fallbackApi.get();
      setFallbackMap(view.fallbacks);
      setHealth(view.health);
      setEntries(view.fallbacks['agent'] ?? []);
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

  const switchPurpose = (p: AiPurpose) => {
    setPurpose(p);
    setEntries(fallbackMap[p] ?? []);
  };

  const providerOptions = filterProvidersForPurpose(purpose, providers);

  const updateEntry = (index: number, patch: Partial<FallbackEntry>) => {
    setEntries((prev) =>
      prev.map((e, i) => (i === index ? { ...e, ...patch } : e)),
    );
  };

  const moveEntry = (index: number, dir: -1 | 1) => {
    setEntries((prev) => {
      const next = [...prev];
      const target = index + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const removeEntry = (index: number) => {
    setEntries((prev) => prev.filter((_, i) => i !== index));
  };

  const addEntry = () => {
    const first = providerOptions[0];
    if (!first || entries.length >= MAX_FALLBACKS) return;
    setEntries((prev) => [
      ...prev,
      { provider: first.id, model: undefined, enabled: true },
    ]);
  };

  const persist = async (next: FallbackEntry[]) => {
    setSaving(true);
    try {
      const view = await fallbackApi.save({ purpose, fallbacks: next });
      setFallbackMap(view.fallbacks);
      setHealth(view.health);
      setEntries(view.fallbacks[purpose] ?? []);
      message.success(t('aiFallback.saved'));
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  };

  const onSave = () => void persist(entries);
  const onClear = () => void persist([]);

  const primary = routes[purpose]?.provider || '';
  const healthById = new Map(health.map((h) => [h.providerId, h]));

  const columns = [
    {
      title: t('aiFallback.col.provider'),
      dataIndex: 'provider',
      render: (_: string, _row: FallbackEntry, index: number) => (
        <Select
          style={{ minWidth: 160 }}
          value={entries[index].provider}
          onChange={(v: string) => updateEntry(index, { provider: v })}
          options={providerOptions.map((p) => ({
            value: p.id,
            label: `${p.label || p.id} · ${p.model}`,
          }))}
        />
      ),
    },
    {
      title: t('aiFallback.col.model'),
      dataIndex: 'model',
      render: (_: string, _row: FallbackEntry, index: number) => (
        <Input
          style={{ minWidth: 140 }}
          placeholder={t('aiFallback.modelOptional')}
          value={entries[index].model ?? ''}
          onChange={(e) =>
            updateEntry(index, { model: e.target.value.trim() || undefined })
          }
        />
      ),
    },
    {
      title: t('aiFallback.col.enabled'),
      dataIndex: 'enabled',
      render: (_: boolean, _row: FallbackEntry, index: number) => (
        <Switch
          checked={entries[index].enabled}
          onChange={(v) => updateEntry(index, { enabled: v })}
        />
      ),
    },
    {
      title: t('aiFallback.col.actions'),
      render: (_: unknown, _row: FallbackEntry, index: number) => (
        <Space size={4}>
          <Button
            size="small"
            type="text"
            disabled={index === 0}
            icon={<ArrowUpOutlined />}
            onClick={() => moveEntry(index, -1)}
          />
          <Button
            size="small"
            type="text"
            disabled={index === entries.length - 1}
            icon={<ArrowDownOutlined />}
            onClick={() => moveEntry(index, 1)}
          />
          <Button
            size="small"
            type="text"
            danger
            icon={<DeleteOutlined />}
            onClick={() => removeEntry(index)}
          />
        </Space>
      ),
    },
  ];

  return (
    <Card size="small" style={{ marginTop: 16 }} title={t('aiFallback.title')}>
      <Typography.Paragraph type="secondary">
        {t('aiFallback.description')}
      </Typography.Paragraph>

      <Space wrap style={{ marginBottom: 12 }}>
        <Select
          value={purpose}
          onChange={(v: AiPurpose) => switchPurpose(v)}
          options={PURPOSES.map((p) => ({
            value: p,
            label: t(`aiFallback.purposes.${p}`),
          }))}
        />
        <Typography.Text type="secondary">
          {t('aiFallback.currentPrimary')}:{' '}
          <strong>{primary || t('aiFallback.followGlobal')}</strong>
        </Typography.Text>
      </Space>

      {loadError ? (
        <Alert type="error" showIcon title={t('aiFallback.loadFailed')} />
      ) : (
        <>
          {isMobile ? (
            <div data-testid="ai-fallback-mobile-list">
              {entries.length === 0 ? (
                <div>{t('aiFallback.empty')}</div>
              ) : (
                entries.map((entry, index) => (
                  <div key={`${entry.provider}-${index}`}>
                    {entry.provider}
                    {entry.model ? ` · ${entry.model}` : ''}
                  </div>
                ))
              )}
            </div>
          ) : (
            <Table
              size="small"
              rowKey={(_, index) => String(index)}
              pagination={false}
              loading={loading}
              dataSource={entries}
              columns={columns}
              locale={{ emptyText: t('aiFallback.empty') }}
            />
          )}

          <Space wrap style={{ marginTop: 12 }}>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              disabled={entries.length >= MAX_FALLBACKS}
              onClick={addEntry}
            >
              {t('aiFallback.add')}
            </Button>
            <Button loading={saving} onClick={onSave}>
              {t('aiFallback.save')}
            </Button>
            <Button disabled={entries.length === 0} onClick={onClear}>
              {t('aiFallback.clear')}
            </Button>
            <Button icon={<ReloadOutlined />} onClick={() => void load()}>
              {t('aiFallback.refresh')}
            </Button>
          </Space>

          <div style={{ marginTop: 16 }}>
            <Typography.Title level={5}>
              {t('aiFallback.health.title')}
            </Typography.Title>
            {health.length === 0 ? (
              <Typography.Text type="secondary">
                {t('aiFallback.health.none')}
              </Typography.Text>
            ) : (
              <Space wrap>
                {health.map((h) => {
                  const known = healthById.get(h.providerId);
                  return (
                    <Tag
                      key={h.providerId}
                      color={h.inCooldown ? 'red' : 'default'}
                    >
                      {h.providerId}
                      {h.inCooldown && known?.cooldownUntil
                        ? ` · ${formatDateTime(known.cooldownUntil)}`
                        : ''}
                      {h.lastErrorKind ? ` · ${h.lastErrorKind}` : ''}
                    </Tag>
                  );
                })}
              </Space>
            )}
          </div>
        </>
      )}
    </Card>
  );
}
