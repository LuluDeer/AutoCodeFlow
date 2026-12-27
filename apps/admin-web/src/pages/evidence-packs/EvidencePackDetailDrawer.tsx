// ALLOW: Wave 44–58 功能与测试集中本文件（EvidencePackDetailDrawer@L66 函数体 362 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Divider,
  Drawer,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  CheckCircleOutlined,
  CopyOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  LockOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';

import { getEvidencePack } from '../../api/evidencePacks';
import StateError from '../../components/StateError';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import EvidencePackMarkdownViewer from './EvidencePackMarkdownViewer';
import type { EvidencePacksCopy } from './locales';
import type {
  EvidencePackDetail,
  EvidencePackDownloadFormat,
  EvidencePackListItem,
} from './types';
import {
  SECTION_HEALTH_KEYS,
  formatPackBytes,
  isRetentionActive,
} from './utils';

const { Text } = Typography;

interface EvidencePackDetailDrawerProps {
  packId: string | null;
  /** 可选预加载缓存（如刚创建或刚封存返回了完整详情，免二次抖动）。 */
  cachedDetail?: EvidencePackDetail | null;
  copy: EvidencePacksCopy;
  downloadingKey: string | null;
  onClose: () => void;
  onVerify: (pack: EvidencePackListItem) => void;
  onSeal: (pack: EvidencePackListItem) => void;
  onDownload: (pack: EvidencePackListItem, format: EvidencePackDownloadFormat) => void;
}

export default function EvidencePackDetailDrawer({
  packId,
  cachedDetail,
  copy,
  downloadingKey,
  onClose,
  onVerify,
  onSeal,
  onDownload,
}: EvidencePackDetailDrawerProps) {
  const { token } = theme.useToken();
  const [detail, setDetail] = useState<EvidencePackDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const loadDetail = useCallback(async (id: string, signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const res = await getEvidencePack(id, signal);
      if (signal?.aborted) return;
      setDetail(res);
    } catch (err: unknown) {
      if (signal?.aborted) return;
      setError(err);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!packId) {
      setDetail(null);
      setError(null);
      return;
    }
    if (cachedDetail && cachedDetail.id === packId) {
      setDetail(cachedDetail);
      setError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    void loadDetail(packId, controller.signal);
    return () => controller.abort();
  }, [packId, cachedDetail, loadDetail]);

  const handleCopySha = async (sha256: string) => {
    const ok = await copyText(sha256);
    if (ok) message.success(copy.toast.copiedSha256);
    else message.error(copy.toast.copyFailed);
  };

  const statusTag = (status: EvidencePackDetail['status']) => {
    if (status === 'sealed') {
      return (
        <Tag color="success" icon={<LockOutlined />}>
          {copy.status.sealed}
        </Tag>
      );
    }
    if (status === 'expired') {
      return <Tag>{copy.status.expired}</Tag>;
    }
    return <Tag color="processing">{copy.status.ready}</Tag>;
  };

  const degradedSections = detail?.bundleJson?.degradedSections ?? [];
  const sectionHealth = detail?.bundleJson?.sectionHealth;
  const truncated = detail?.bundleJson?.truncated;
  const costSummary = detail?.bundleJson?.costSummary;
  const retentionActive = detail ? isRetentionActive(detail) : false;

  const isDownloadingJson =
    !!detail && downloadingKey === `${detail.id}:json`;
  const isDownloadingMd =
    !!detail && downloadingKey === `${detail.id}:markdown`;

  return (
    <Drawer
      open={!!packId}
      size="large"
      destroyOnHidden
      onClose={onClose}
      title={detail ? detail.title : copy.drawer.title}
      extra={
        detail ? (
          <Space wrap size="small">
            <Button
              size="small"
              icon={<SafetyCertificateOutlined />}
              onClick={() => onVerify(detail)}
            >
              {copy.actions.verify}
            </Button>
            {detail.status === 'ready' ? (
              <Button
                size="small"
                type="primary"
                icon={<LockOutlined />}
                onClick={() => onSeal(detail)}
              >
                {copy.actions.seal}
              </Button>
            ) : null}
            <Button
              size="small"
              icon={<DownloadOutlined />}
              loading={isDownloadingJson}
              onClick={() => onDownload(detail, 'json')}
            >
              JSON
            </Button>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              loading={isDownloadingMd}
              onClick={() => onDownload(detail, 'markdown')}
            >
              MD
            </Button>
          </Space>
        ) : null
      }
    >
      {loading && !detail ? (
        <div style={{ padding: '48px 0', textAlign: 'center' }}>
          <Spin />
        </div>
      ) : error ? (
        <StateError
          error={error}
          title={copy.drawer.loadFailed}
          onRetry={() => {
            if (packId) void loadDetail(packId);
          }}
        />
      ) : detail ? (
        <Space
          orientation="vertical"
          size="middle"
          style={{ width: '100%' }}
          data-testid="evidence-pack-detail-drawer"
        >
          {/* 子项降级状态告警 */}
          {degradedSections.length > 0 ? (
            <Alert
              type="warning"
              showIcon
              data-testid="evidence-pack-degraded-alert"
              title={copy.drawer.degradedAlertTitle(degradedSections.length)}
              description={
                <Space orientation="vertical" size={6} style={{ width: '100%' }}>
                  <Text style={{ fontSize: 12 }}>{copy.drawer.degradedAlertDesc}</Text>
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {degradedSections.map((item, idx) => {
                      const knownName =
                        copy.sectionName[item.section as keyof typeof copy.sectionName];
                      return (
                        <li key={`${item.section}-${idx}`} style={{ fontSize: 12 }}>
                          <Text strong>{knownName ?? item.section}</Text>
                          {': '}
                          <Text type="secondary">{item.reason}</Text>
                        </li>
                      );
                    })}
                  </ul>
                </Space>
              }
            />
          ) : null}

          {/* 子源健康度条 */}
          {sectionHealth ? (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: token.borderRadius,
                background: token.colorFillAlter,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
              data-testid="evidence-pack-section-health"
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 8,
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <Text strong style={{ fontSize: 12 }}>
                  {copy.drawer.healthTitle}
                </Text>
                {degradedSections.length === 0 ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.drawer.healthAllOk}
                  </Text>
                ) : null}
              </div>
              <Space wrap size={[6, 6]}>
                {SECTION_HEALTH_KEYS.map((sectionKey) => {
                  const state = sectionHealth[sectionKey];
                  const isDegraded = state === 'degraded';
                  return (
                    <Tag
                      key={sectionKey}
                      color={isDegraded ? 'warning' : 'success'}
                      icon={
                        isDegraded ? (
                          <ExclamationCircleOutlined />
                        ) : (
                          <CheckCircleOutlined />
                        )
                      }
                    >
                      {copy.sectionName[sectionKey]}:{' '}
                      {isDegraded ? copy.drawer.healthDegraded : copy.drawer.healthOk}
                    </Tag>
                  );
                })}
              </Space>
            </div>
          ) : null}

          {/* 聚合统计芯片 */}
          <Space wrap size={[8, 8]}>
            <Tag color="blue">
              {copy.chips.sessions}: {detail.summaryCounts.sessions}
              {truncated?.sessions ? ` (${copy.chips.truncated})` : ''}
            </Tag>
            <Tag color="cyan">
              {copy.chips.deliverables}: {detail.summaryCounts.deliverables}
              {truncated?.deliverables ? ` (${copy.chips.truncated})` : ''}
            </Tag>
            <Tag color="purple">
              {copy.chips.approvals}: {detail.summaryCounts.approvals}
              {truncated?.approvals ? ` (${copy.chips.truncated})` : ''}
            </Tag>
            <Tag color="geekblue">
              {copy.chips.auditEvents}: {detail.summaryCounts.auditEvents}
              {truncated?.auditEvents ? ` (${copy.chips.truncated})` : ''}
            </Tag>
          </Space>

          {/* 档案元数据 */}
          <Descriptions
            size="small"
            bordered
            column={2}
            title={copy.drawer.metadataTitle}
            items={[
              {
                key: 'scope',
                label: copy.drawer.scopeSubject,
                span: 2,
                children: (
                  <Space wrap size={6}>
                    <Tag color="blue">{copy.scope[detail.scopeType]}</Tag>
                    <Text strong>
                      {detail.bundleJson?.scope?.resolvedLabel ??
                        copy.drawer.unresolvedSubject}
                    </Text>
                    <Text code style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
                      {detail.scopeId}
                    </Text>
                  </Space>
                ),
              },
              {
                key: 'period',
                label: copy.drawer.period,
                span: 2,
                children: `${formatDateTime(detail.periodStart)} — ${formatDateTime(detail.periodEnd)}`,
              },
              {
                key: 'status',
                label: copy.drawer.status,
                children: statusTag(detail.status),
              },
              {
                key: 'retention',
                label: copy.drawer.retentionUntil,
                children: detail.retentionUntil ? (
                  <Space size={6} wrap>
                    <span>{formatDateTime(detail.retentionUntil)}</span>
                    <Tag color={retentionActive ? 'blue' : 'default'}>
                      {retentionActive
                        ? copy.table.retentionActiveTag
                        : copy.table.retentionExpiredTag}
                    </Tag>
                  </Space>
                ) : (
                  <Text type="secondary">{copy.table.retentionUnset}</Text>
                ),
              },
              {
                key: 'sha256',
                label: copy.drawer.fingerprint,
                span: 2,
                children: (
                  <Space size={6} align="start">
                    <Text
                      code
                      style={{
                        fontFamily: FONT_STACKS.mono,
                        fontSize: 12,
                        wordBreak: 'break-all',
                      }}
                    >
                      {detail.sha256}
                    </Text>
                    <Tooltip title={copy.actions.copySha256}>
                      <Button
                        type="text"
                        size="small"
                        icon={<CopyOutlined />}
                        onClick={() => void handleCopySha(detail.sha256)}
                      />
                    </Tooltip>
                  </Space>
                ),
              },
              {
                key: 'size',
                label: copy.drawer.size,
                children: `${formatPackBytes(detail.sizeBytes)} (${detail.sizeBytes} bytes)`,
              },
              {
                key: 'cost',
                label: copy.drawer.costSummary,
                children: costSummary
                  ? copy.drawer.costDetail(
                      costSummary.stepCostUsd.toFixed(4),
                      costSummary.totalSteps,
                      costSummary.totalTokensIn,
                      costSummary.totalTokensOut,
                    )
                  : '—',
              },
              {
                key: 'created',
                label: copy.drawer.createdInfo,
                children: `${detail.createdBy} · ${formatDateTime(detail.createdAt)}`,
              },
              {
                key: 'sealed',
                label: copy.drawer.sealedInfo,
                children: detail.sealedAt
                  ? `${detail.sealedBy ?? '—'} · ${formatDateTime(detail.sealedAt)}`
                  : copy.verifyModal.notSealed,
              },
            ]}
          />

          <Divider style={{ margin: '8px 0' }} />

          {/* Markdown 执行摘要 */}
          <div>
            <Text strong style={{ display: 'block', marginBottom: 8 }}>
              {copy.drawer.summaryTitle}
            </Text>
            <EvidencePackMarkdownViewer source={detail.markdownSummary ?? ''} copy={copy} />
          </div>
        </Space>
      ) : null}
    </Drawer>
  );
}
