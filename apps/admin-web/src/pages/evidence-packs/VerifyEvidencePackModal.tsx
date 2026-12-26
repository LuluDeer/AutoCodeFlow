import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Modal,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  LockOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';

import { verifyEvidencePack } from '../../api/evidencePacks';
import StateError from '../../components/StateError';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import type { EvidencePacksCopy } from './locales';
import type { EvidencePackListItem, EvidencePackVerifyResult } from './types';
import { formatPackBytes } from './utils';

const { Text } = Typography;

interface VerifyEvidencePackModalProps {
  pack: EvidencePackListItem | null;
  copy: EvidencePacksCopy;
  onClose: () => void;
}

export default function VerifyEvidencePackModal({
  pack,
  copy,
  onClose,
}: VerifyEvidencePackModalProps) {
  const { token } = theme.useToken();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<EvidencePackVerifyResult | null>(null);

  const runVerify = useCallback(
    async (packId: string, signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await verifyEvidencePack(packId, signal);
        if (signal?.aborted) return;
        setResult(res);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setError(err);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!pack) {
      setResult(null);
      setError(null);
      return;
    }
    const controller = new AbortController();
    void runVerify(pack.id, controller.signal);
    return () => controller.abort();
  }, [pack, runVerify]);

  const handleCopyHash = async (hash: string) => {
    const ok = await copyText(hash);
    if (ok) message.success(copy.toast.copiedSha256);
    else message.error(copy.toast.copyFailed);
  };

  const renderHashBox = (label: string, hash: string, isMatch: boolean) => (
    <div
      style={{
        padding: '10px 12px',
        borderRadius: token.borderRadius,
        border: `1px solid ${isMatch ? token.colorSuccessBorder : token.colorErrorBorder}`,
        background: isMatch ? token.colorSuccessBg : token.colorErrorBg,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 4,
          gap: 8,
        }}
      >
        <Text strong style={{ fontSize: 12 }}>
          {label}
        </Text>
        <Tooltip title={copy.actions.copySha256}>
          <Button
            type="text"
            size="small"
            icon={<CopyOutlined />}
            onClick={() => void handleCopyHash(hash)}
          />
        </Tooltip>
      </div>
      <Text
        style={{
          fontFamily: FONT_STACKS.mono,
          fontSize: 12,
          wordBreak: 'break-all',
          color: token.colorText,
        }}
      >
        {hash}
      </Text>
    </div>
  );

  const statusTag = (status: EvidencePackVerifyResult['status']) => {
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

  return (
    <Modal
      open={!!pack}
      title={
        <Space size={8}>
          <SafetyCertificateOutlined />
          <span>
            {copy.verifyModal.title}
            {pack ? ` · ${pack.title}` : ''}
          </span>
        </Space>
      }
      onCancel={onClose}
      width={680}
      destroyOnHidden
      footer={[
        <Button
          key="reverify"
          icon={<ReloadOutlined />}
          loading={loading}
          disabled={!pack}
          onClick={() => {
            if (pack) void runVerify(pack.id);
          }}
        >
          {copy.actions.reverify}
        </Button>,
        <Button key="close" type="primary" onClick={onClose}>
          {copy.actions.close}
        </Button>,
      ]}
    >
      {loading && !result ? (
        <div style={{ padding: '40px 0', textAlign: 'center' }}>
          <Space orientation="vertical" align="center" size="small">
            <Spin />
            <Text type="secondary">{copy.verifyModal.loading}</Text>
          </Space>
        </div>
      ) : error ? (
        <StateError
          error={error}
          title={copy.verifyModal.verifyFailed}
          onRetry={() => {
            if (pack) void runVerify(pack.id);
          }}
        />
      ) : result ? (
        <Space
          orientation="vertical"
          size="middle"
          style={{ width: '100%', marginTop: 8 }}
          data-testid="evidence-pack-verify-result"
        >
          <Alert
            type={result.verified ? 'success' : 'error'}
            showIcon
            data-testid={
              result.verified ? 'evidence-pack-verify-pass' : 'evidence-pack-verify-fail'
            }
            title={result.verified ? copy.verifyModal.passTitle : copy.verifyModal.failTitle}
            description={
              result.verified ? copy.verifyModal.passDesc : copy.verifyModal.failDesc
            }
          />

          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
            {renderHashBox(
              copy.verifyModal.expectedSha256,
              result.expectedSha256,
              result.sha256Match,
            )}
            {renderHashBox(
              copy.verifyModal.actualSha256,
              result.actualSha256,
              result.sha256Match,
            )}
          </Space>

          <Descriptions
            size="small"
            bordered
            column={2}
            items={[
              {
                key: 'sha256Match',
                label: copy.verifyModal.sha256Match,
                children: result.sha256Match ? (
                  <Tag color="success" icon={<CheckCircleOutlined />}>
                    {copy.verifyModal.matched}
                  </Tag>
                ) : (
                  <Tag color="error" icon={<CloseCircleOutlined />}>
                    {copy.verifyModal.mismatched}
                  </Tag>
                ),
              },
              {
                key: 'sizeMatch',
                label: copy.verifyModal.sizeMatch,
                children: (
                  <Space size={6} wrap>
                    {result.sizeMatch ? (
                      <Tag color="success" icon={<CheckCircleOutlined />}>
                        {copy.verifyModal.matched}
                      </Tag>
                    ) : (
                      <Tag color="error" icon={<CloseCircleOutlined />}>
                        {copy.verifyModal.mismatched}
                      </Tag>
                    )}
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.verifyModal.sizeDetail(
                        result.expectedSizeBytes,
                        result.actualSizeBytes,
                      )}{' '}
                      ({formatPackBytes(result.actualSizeBytes)})
                    </Text>
                  </Space>
                ),
              },
              {
                key: 'status',
                label: copy.verifyModal.status,
                children: statusTag(result.status),
              },
              {
                key: 'retentionActive',
                label: copy.verifyModal.retentionProtection,
                children: (
                  <Space size={6} wrap>
                    <Tag color={result.retentionActive ? 'blue' : 'default'}>
                      {result.retentionActive
                        ? copy.verifyModal.retentionActive
                        : copy.verifyModal.retentionInactive}
                    </Tag>
                    {result.retentionUntil ? (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {formatDateTime(result.retentionUntil)}
                      </Text>
                    ) : null}
                  </Space>
                ),
              },
              {
                key: 'sealedInfo',
                label: copy.verifyModal.sealedInfo,
                children: result.sealedAt
                  ? `${result.sealedBy ?? '—'} · ${formatDateTime(result.sealedAt)}`
                  : copy.verifyModal.notSealed,
              },
              {
                key: 'checkedAt',
                label: copy.verifyModal.checkedAt,
                children: formatDateTime(result.checkedAt),
              },
            ]}
          />
        </Space>
      ) : null}
    </Modal>
  );
}
