/**
 * W16-4 审批双人复核 / 会签面板（从统一审批中心条目打开）。
 *
 * 展示 `1/2` 批准进度、已批准人清单、待第二人提示与逐人决策轨迹；
 * 首票 / 终票 / 拒绝均走既有批量决策端点，故会签与单人审批共用同一审计与恢复链路。
 * 权限与状态机由后端强制（ADMIN 或审批相关人可读；仅 ADMIN 可设置所需人数）。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Card,
  Divider,
  Empty,
  Input,
  InputNumber,
  List,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import { client } from '../../api/client';
import StateError from '../../components/StateError';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';

const { Text, Paragraph, Title } = Typography;

type CosignStatus = 'none' | 'pending_second' | 'complete';

interface CosignDecision {
  id: string;
  approvalKey: string;
  userId: number;
  username: string;
  decision: 'approve' | 'reject';
  note?: string | null;
  createdAt: string;
}

interface CosignDetail {
  approvalKey: string;
  status: string;
  sessionId: string;
  toolName: string;
  requiredApprovers: number;
  cosignStatus: CosignStatus;
  approvedCount: number;
  approvalProgress: { approved: number; required: number };
  pendingSecond: boolean;
  approvedBy: string[];
  decisions: CosignDecision[];
}

interface ApprovalCosignPanelProps {
  approvalKey?: string;
  onDecided?: () => void;
}

export default function ApprovalCosignPanel({
  approvalKey = '',
  onDecided,
}: ApprovalCosignPanelProps) {
  const { t } = useTranslation();
  const [keyInput, setKeyInput] = useState(approvalKey);
  const [detail, setDetail] = useState<CosignDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [note, setNote] = useState('');
  const [requiredInput, setRequiredInput] = useState<number>(2);

  const load = useCallback(async (key: string) => {
    const trimmed = key.trim();
    if (!trimmed) {
      setError(new Error(t('approvalCosign.panel.keyRequired')));
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await client.get<CosignDetail>(
        `/approval-center/cosign/${encodeURIComponent(trimmed)}`,
      );
      setDetail(data);
      setRequiredInput(Math.max(2, Math.min(5, data.requiredApprovers || 2)));
    } catch (err) {
      setDetail(null);
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (approvalKey) {
      setKeyInput(approvalKey);
      void load(approvalKey);
    }
  }, [approvalKey, load]);

  const decide = async (decision: 'approve' | 'deny') => {
    if (!detail) return;
    setSubmitting(true);
    try {
      const result = await client.post<{
        results: Array<{ ok: boolean; pendingSecond?: boolean; message?: string }>;
      }>('/approval-center/batch-decision', {
        decision,
        items: [{ source: 'agent_approval', id: detail.approvalKey }],
        ...(note.trim() ? { reason: note.trim() } : {}),
      });
      const first = result.results?.[0];
      if (!first?.ok) {
        throw new Error(first?.message ?? t('approvalCosign.panel.actionFailed'));
      }
      if (first.pendingSecond) {
        message.success(t('approvalCosign.panel.firstRecorded'));
      } else {
        message.success(t('approvalCosign.panel.decided'));
      }
      setNote('');
      await load(detail.approvalKey);
      onDecided?.();
    } catch (err) {
      showApiError(err, t('approvalCosign.panel.actionFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  const requireCosign = async () => {
    if (!detail) return;
    setSubmitting(true);
    try {
      await client.post(
        `/approval-center/cosign/${encodeURIComponent(detail.approvalKey)}/require`,
        { requiredApprovers: requiredInput },
      );
      message.success(
        t('approvalCosign.panel.require.success', { required: requiredInput }),
      );
      await load(detail.approvalKey);
    } catch (err) {
      showApiError(err, t('approvalCosign.panel.actionFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  const progress = detail?.approvalProgress ?? {
    approved: detail?.approvedCount ?? 0,
    required: detail?.requiredApprovers ?? 2,
  };
  const remaining = Math.max(0, progress.required - progress.approved);

  return (
    <Card
      size="small"
      title={t('approvalCosign.panel.title')}
      extra={
        detail ? (
          <Button size="small" onClick={() => void load(detail.approvalKey)}>
            {t('approvalCosign.panel.refresh')}
          </Button>
        ) : null
      }
    >
      <Paragraph type="secondary" style={{ marginBottom: 12 }}>
        {t('approvalCosign.panel.subtitle')}
      </Paragraph>
      <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
        <Input
          aria-label={t('approvalCosign.panel.approvalKey')}
          value={keyInput}
          onChange={(e) => setKeyInput(e.target.value)}
          placeholder={t('approvalCosign.panel.approvalKey')}
          onPressEnter={() => void load(keyInput)}
        />
        <Button onClick={() => void load(keyInput)} loading={loading}>
          {t('approvalCosign.panel.load')}
        </Button>
      </Space.Compact>

      {error ? (
        <StateError error={error} onRetry={() => void load(keyInput)} />
      ) : loading ? (
        <Spin />
      ) : detail ? (
        <>
          <Space wrap style={{ marginBottom: 8 }}>
            <Tag color="blue">
              {t('approvalCosign.panel.progress', {
                approved: progress.approved,
                required: progress.required,
              })}
            </Tag>
            <Tag
              color={
                detail.cosignStatus === 'complete'
                  ? 'green'
                  : detail.cosignStatus === 'pending_second'
                    ? 'orange'
                    : 'default'
              }
            >
              {t(`approvalCosign.panel.status.${detail.cosignStatus}`)}
            </Tag>
          </Space>

          <div style={{ marginBottom: 8 }}>
            <Text strong>{t('approvalCosign.panel.approvedBy')}: </Text>
            {detail.approvedBy.length > 0 ? (
              <Space wrap size={4}>
                {detail.approvedBy.map((username) => (
                  <Tag key={username} color="green">
                    {username}
                  </Tag>
                ))}
              </Space>
            ) : (
              <Text type="secondary">
                {t('approvalCosign.panel.emptyApproved')}
              </Text>
            )}
          </div>

          {detail.pendingSecond ? (
            <Paragraph style={{ color: 'var(--acf-color-warning-text)', marginBottom: 8 }}>
              {t('approvalCosign.panel.waitSecond', {
                approved: progress.approved,
                remaining,
              })}
            </Paragraph>
          ) : detail.cosignStatus === 'complete' ? (
            <Paragraph type="secondary" style={{ marginBottom: 8 }}>
              {t('approvalCosign.panel.completeHint')}
            </Paragraph>
          ) : null}

          {detail.status === 'pending' && detail.requiredApprovers < 2 ? (
            <Space wrap style={{ marginBottom: 12 }}>
              <InputNumber
                aria-label={t('approvalCosign.panel.require.button')}
                min={2}
                max={5}
                value={requiredInput}
                onChange={(v) => setRequiredInput(Number(v ?? 2))}
              />
              <Button
                size="small"
                loading={submitting}
                onClick={() => void requireCosign()}
              >
                {t('approvalCosign.panel.require.button')}
              </Button>
            </Space>
          ) : null}

          {detail.status === 'pending' ? (
            <>
              <Input
                aria-label={t('approvalCosign.panel.notePlaceholder')}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t('approvalCosign.panel.notePlaceholder')}
                style={{ marginBottom: 8 }}
              />
              <Space>
                <Button
                  type="primary"
                  loading={submitting}
                  onClick={() => void decide('approve')}
                >
                  {t('approvalCosign.panel.approve')}
                </Button>
                <Button
                  danger
                  loading={submitting}
                  onClick={() => void decide('deny')}
                >
                  {t('approvalCosign.panel.deny')}
                </Button>
              </Space>
            </>
          ) : null}

          <Divider style={{ margin: '12px 0' }} />
          <Title level={5} style={{ marginTop: 0 }}>
            {t('approvalCosign.panel.trail.title')}
          </Title>
          {detail.decisions.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t('approvalCosign.panel.trail.empty')}
            />
          ) : (
            <List
              size="small"
              dataSource={detail.decisions}
              renderItem={(item) => (
                <List.Item>
                  <Space wrap>
                    <Text strong>{item.username}</Text>
                    <Tag
                      color={item.decision === 'approve' ? 'green' : 'red'}
                    >
                      {t(`approvalCosign.panel.trail.decision.${item.decision}`)}
                    </Tag>
                    {item.note ? (
                      <Text type="secondary">
                        {t('approvalCosign.panel.trail.note')}: {item.note}
                      </Text>
                    ) : null}
                    <Text type="secondary">
                      {formatDateTime(item.createdAt)}
                    </Text>
                  </Space>
                </List.Item>
              )}
            />
          )}
        </>
      ) : null}
    </Card>
  );
}
