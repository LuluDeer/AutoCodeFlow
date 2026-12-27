/**
 * 受治理虚拟模型预设不可变版本历史与一键恢复抽屉。
 *
 * 对接端点：
 * - `GET  /api/model-presets/:id/versions`
 * - `POST /api/model-presets/:id/versions/:version/restore`
 */
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  Button,
  Collapse,
  Descriptions,
  Drawer,
  Empty,
  Input,
  Popconfirm,
  Skeleton,
  Space,
  Tag,
  Typography,
} from 'antd';
import { HistoryOutlined, ReloadOutlined, RollbackOutlined } from '@ant-design/icons';
import { isCancel } from 'axios';

import {
  listModelPresetVersions,
  restoreModelPresetVersion,
} from '../../api/modelPresets';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  formatTimestamp,
  summarizeRbacTags,
  type ModelPresetsCopy,
} from './copy';
import type {
  ModelPresetVersionListResponse,
  ModelPresetVersionView,
  ModelPresetView,
} from './types';

const ModelPresetVersionDiffCard = lazy(
  () => import('./ModelPresetVersionDiffCard'),
);

export interface ModelPresetVersionsDrawerProps {
  preset: ModelPresetView | null;
  c: ModelPresetsCopy;
  onClose: () => void;
  onRestored: (restored: ModelPresetView) => void;
}

export default function ModelPresetVersionsDrawer({
  preset,
  c,
  onClose,
  onRestored,
}: ModelPresetVersionsDrawerProps) {
  const [data, setData] = useState<ModelPresetVersionListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [restoreMsg, setRestoreMsg] = useState('');
  const [restoringVersion, setRestoringVersion] = useState<number | null>(null);

  const loadVersions = useCallback(
    async (presetId: string, signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listModelPresetVersions(presetId, signal);
        if (signal?.aborted) return;
        setData(res);
        setSelectedVersion(res.items[0]?.version ?? null);
      } catch (err) {
        if (!signal?.aborted && !isCancel(err)) setError(err);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [],
  );

  const presetId = preset?.id ?? null;

  useEffect(() => {
    setData(null);
    setError(null);
    setSelectedVersion(null);
    setRestoreMsg('');
    if (!presetId) {
      setLoading(false);
      return;
    }
    const ac = new AbortController();
    void loadVersions(presetId, ac.signal);
    return () => ac.abort();
  }, [presetId, loadVersions]);

  const handleRestore = async (ver: ModelPresetVersionView) => {
    if (!preset) return;
    setRestoringVersion(ver.version);
    try {
      const trimmed = restoreMsg.trim();
      const restored = await restoreModelPresetVersion(
        preset.id,
        ver.version,
        trimmed ? { commitMessage: trimmed } : {},
      );
      message.success(c.versionRestoredToast);
      setRestoreMsg('');
      onRestored(restored);
      await loadVersions(preset.id);
    } catch (err) {
      showApiError(err);
    } finally {
      setRestoringVersion(null);
    }
  };

  const active = data?.items.find((item) => item.version === selectedVersion) ?? data?.items[0] ?? null;

  return (
    <Drawer
      open={preset !== null}
      onClose={onClose}
      size={720}
      title={
        <Space>
          <HistoryOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <span>{c.versionsTitle}</span>
          {preset && <span className="acf-mp-mono-pill">{preset.slug}</span>}
        </Space>
      }
      extra={
        preset && (
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void loadVersions(preset.id)}
          >
            {c.refreshBtn}
          </Button>
        )
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Typography.Text type="secondary">{c.versionsSubtitle}</Typography.Text>

        {loading && !data && !error && <Skeleton active paragraph={{ rows: 6 }} />}
        {error != null && preset && (
          <StateError error={error} onRetry={() => void loadVersions(preset.id)} />
        )}
        {!error && data && data.items.length === 0 && <Empty />}

        {!error && data && data.items.length > 0 && (
          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
            {data.items.map((item) => {
              const isCurrent = item.version === data.currentVersion;
              const isSelected = active?.version === item.version;
              return (
                <button
                  key={item.id}
                  type="button"
                  className="acf-mp-version-item"
                  data-selected={String(isSelected)}
                  onClick={() => setSelectedVersion(item.version)}
                >
                  <Space style={{ justifyContent: 'space-between', width: '100%' }} wrap>
                    <Space size="small">
                      <Tag color={isCurrent ? 'blue' : 'default'}>v{item.version}</Tag>
                      {isCurrent && <Tag color="success">{c.versionCurrent}</Tag>}
                      <Typography.Text strong>
                        {item.commitMessage || c.versionNoCommit}
                      </Typography.Text>
                    </Space>
                    <Typography.Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                      {formatTimestamp(item.createdAt)}
                    </Typography.Text>
                  </Space>
                </button>
              );
            })}
          </Space>
        )}

        {!error && active && data && (
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            <Space style={{ justifyContent: 'space-between', width: '100%' }} wrap>
              <Typography.Title level={5} style={{ margin: 0 }}>
                {c.versionPreviewTitle} · v{active.version}
              </Typography.Title>
              <Space wrap>
                <Input
                  size="small"
                  value={restoreMsg}
                  maxLength={300}
                  placeholder={c.versionRestoreCommitPh}
                  onChange={(e) => setRestoreMsg(e.target.value)}
                  style={{ width: 220 }}
                />
                <Popconfirm
                  title={c.versionRestoreConfirm}
                  onConfirm={() => void handleRestore(active)}
                >
                  <Button
                    type="primary"
                    size="small"
                    icon={<RollbackOutlined />}
                    loading={restoringVersion === active.version}
                    data-testid={`mp-restore-v${active.version}`}
                  >
                    {c.versionRestoreBtn}
                  </Button>
                </Popconfirm>
              </Space>
            </Space>

            {preset && active && data && active.version !== data.currentVersion ? (
              <Suspense fallback={null}>
                <ModelPresetVersionDiffCard
                  current={{
                    baseModelRef: preset.baseModelRef,
                    systemPromptPrefix: preset.systemPromptPrefix,
                    params: preset.params,
                    accessGrants: preset.accessGrants,
                  }}
                  candidate={{
                    baseModelRef: active.snapshot.baseModelRef,
                    systemPromptPrefix: active.snapshot.systemPromptPrefix,
                    params: active.snapshot.params,
                    accessGrants: active.snapshot.accessGrants,
                  }}
                  currentVersion={data.currentVersion}
                  candidateVersion={active.version}
                  candidateCreatedAt={active.createdAt}
                  onRestore={() => void handleRestore(active)}
                  restoring={restoringVersion === active.version}
                />
              </Suspense>
            ) : null}

            <Descriptions bordered size="small" column={2}>
              <Descriptions.Item label={c.fieldSlug}>
                <Typography.Text code>{active.snapshot.slug}</Typography.Text>
              </Descriptions.Item>
              <Descriptions.Item label={c.fieldDisplayName}>
                {active.snapshot.displayName}
              </Descriptions.Item>
              <Descriptions.Item label={c.fieldBaseModel}>
                <Typography.Text code>{active.snapshot.baseModelRef}</Typography.Text>
              </Descriptions.Item>
              <Descriptions.Item label={c.colEnabled}>
                <Tag color={active.snapshot.enabled ? 'success' : 'default'}>
                  {active.snapshot.enabled ? 'ON' : 'OFF'}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label={c.versionAuthor}>
                {active.authorUserId ?? '—'}
              </Descriptions.Item>
              <Descriptions.Item label={c.colRbac}>
                <Space wrap size={[4, 4]}>
                  {summarizeRbacTags(active.snapshot.accessGrants, c).map((t) => (
                    <Tag key={t.key} color={t.color} style={{ marginInlineEnd: 0 }}>
                      {t.text}
                    </Tag>
                  ))}
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={c.secParams} span={2}>
                <Space wrap size="small">
                  <span>T={active.snapshot.params?.temperature ?? '—'}</span>
                  <span>maxTokens={active.snapshot.params?.maxTokens ?? '—'}</span>
                  <span>effort={active.snapshot.params?.reasoningEffort ?? '—'}</span>
                  <span>
                    locked=[{(active.snapshot.params?.lockedParams ?? []).join(', ') || '—'}]
                  </span>
                </Space>
              </Descriptions.Item>
              {active.snapshot.systemPromptPrefix && (
                <Descriptions.Item label={c.fieldSystemPrompt} span={2}>
                  <pre className="acf-mp-code-preview">{active.snapshot.systemPromptPrefix}</pre>
                </Descriptions.Item>
              )}
            </Descriptions>

            <Collapse
              size="small"
              items={[
                {
                  key: 'raw',
                  label: c.versionRawJson,
                  children: (
                    <pre className="acf-mp-code-preview">
                      {JSON.stringify(active.snapshot, null, 2)}
                    </pre>
                  ),
                },
              ]}
            />
          </Space>
        )}
      </Space>
    </Drawer>
  );
}
