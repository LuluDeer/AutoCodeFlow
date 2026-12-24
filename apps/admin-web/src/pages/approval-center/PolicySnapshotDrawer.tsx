/**
 * W11-2 审批策略指纹与漂移复查抽屉（从审批中心页「策略指纹」入口打开）。
 *
 * 展示 policy_snapshot / drift_detected 时间线与 canonical sha256 指纹，
 * 支持手动记录当前策略指纹与校验期望指纹（ADMIN）。权限与只追加语义由后端强制。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Drawer,
  Empty,
  Input,
  List,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import {
  listApprovalPolicySnapshots,
  recordApprovalPolicySnapshot,
  verifyApprovalPolicySnapshot,
} from './api';
import type {
  ApprovalPolicySnapshot,
  ApprovalPolicySnapshotKind,
  ApprovalPolicySnapshotVerifyResult,
} from './types';

const { Text, Paragraph } = Typography;

const KIND_COLORS: Record<ApprovalPolicySnapshotKind, string> = {
  policy_snapshot: 'blue',
  drift_detected: 'orange',
};

const FINGERPRINT_RE = /^[0-9a-f]{64}$/;

interface PolicySnapshotDrawerProps {
  open: boolean;
  initialApprovalKey?: string;
  onClose: () => void;
}

type LoadState = 'idle' | 'loading' | 'ready' | 'error';

export default function PolicySnapshotDrawer({
  open,
  initialApprovalKey = '',
  onClose,
}: PolicySnapshotDrawerProps) {
  const { t } = useTranslation();
  const [approvalKey, setApprovalKey] = useState(initialApprovalKey);
  const [expectedFingerprint, setExpectedFingerprint] = useState('');
  const [items, setItems] = useState<ApprovalPolicySnapshot[]>([]);
  const [state, setState] = useState<LoadState>('idle');
  const [error, setError] = useState<unknown>(null);
  const [recording, setRecording] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] =
    useState<ApprovalPolicySnapshotVerifyResult | null>(null);

  useEffect(() => {
    if (open) setApprovalKey(initialApprovalKey);
  }, [open, initialApprovalKey]);

  const load = useCallback(
    async (key: string, signal?: AbortSignal) => {
      const trimmed = key.trim();
      if (!trimmed) return;
      setState('loading');
      setError(null);
      try {
        const data = await listApprovalPolicySnapshots(
          trimmed,
          { pageSize: 100 },
          signal,
        );
        if (signal?.aborted) return;
        setItems(data.items);
        setState('ready');
      } catch (err) {
        if (signal?.aborted) return;
        setError(err);
        setState('error');
      }
    },
    [],
  );

  useEffect(() => {
    if (!open) return;
    const trimmed = approvalKey.trim();
    if (!trimmed) {
      setItems([]);
      setVerifyResult(null);
      setState('idle');
      return;
    }
    const controller = new AbortController();
    void load(trimmed, controller.signal);
    return () => controller.abort();
  }, [open, approvalKey, load]);

  const trimmedKey = approvalKey.trim();

  const takeRecord = async () => {
    if (!trimmedKey) {
      message.warning(t('approvalCenter.policySnapshot.approvalKeyRequired'));
      return;
    }
    setRecording(true);
    try {
      const result = await recordApprovalPolicySnapshot(trimmedKey);
      message.success(t('approvalCenter.policySnapshot.recordSuccess'));
      if (result.driftDetected) {
        message.warning(t('approvalCenter.policySnapshot.driftHint'));
      }
      await load(trimmedKey);
    } catch (err) {
      showApiError(err);
    } finally {
      setRecording(false);
    }
  };

  const runVerify = async () => {
    const expected = expectedFingerprint.trim();
    if (!trimmedKey) {
      message.warning(t('approvalCenter.policySnapshot.approvalKeyRequired'));
      return;
    }
    if (!FINGERPRINT_RE.test(expected)) {
      message.warning(t('approvalCenter.policySnapshot.verifyRequired'));
      return;
    }
    setVerifying(true);
    try {
      const result = await verifyApprovalPolicySnapshot(trimmedKey, expected);
      setVerifyResult(result);
      if (result.matched) {
        message.success(t('approvalCenter.policySnapshot.verifyMatched'));
      } else {
        message.warning(t('approvalCenter.policySnapshot.verifyMismatched'));
      }
    } catch (err) {
      showApiError(err);
    } finally {
      setVerifying(false);
    }
  };

  const renderPayload = (row: ApprovalPolicySnapshot) => {
    const p = row.policyJson ?? {};
    if (row.snapshotKind === 'drift_detected') {
      return (
        <Space orientation='vertical' size={2} style={{ width: '100%' }}>
          <Text type='secondary' style={{ fontSize: 12 }}>
            {t('approvalCenter.policySnapshot.previousHash')}:{' '}
            {String(p.previousHash ?? '')}
          </Text>
          <Text type='secondary' style={{ fontSize: 12 }}>
            {t('approvalCenter.policySnapshot.currentHash')}:{' '}
            {String(p.currentHash ?? row.policyFingerprint)}
          </Text>
        </Space>
      );
    }
    return null;
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t('approvalCenter.policySnapshot.title')}
      size={640}
      destroyOnHidden
    >
      <Space orientation='vertical' size='middle' style={{ width: '100%' }}>
        <Space orientation='vertical' size={4} style={{ width: '100%' }}>
          <Text>{t('approvalCenter.policySnapshot.approvalKey')}</Text>
          <Space.Compact style={{ width: '100%' }}>
            <Input
              value={approvalKey}
              onChange={(e) => setApprovalKey(e.target.value)}
              placeholder={t('approvalCenter.policySnapshot.approvalKeyPlaceholder')}
              aria-label={t('approvalCenter.policySnapshot.approvalKey')}
              maxLength={128}
            />
            <Button onClick={() => void load(trimmedKey)}>
              {t('approvalCenter.policySnapshot.load')}
            </Button>
          </Space.Compact>
        </Space>

        <Space orientation='horizontal' size='small' wrap>
          <Button
            type='primary'
            loading={recording}
            onClick={() => void takeRecord()}
          >
            {t('approvalCenter.policySnapshot.record')}
          </Button>
        </Space>

        <Space orientation='vertical' size={4} style={{ width: '100%' }}>
          <Text>{t('approvalCenter.policySnapshot.verifyLabel')}</Text>
          <Space.Compact style={{ width: '100%' }}>
            <Input
              value={expectedFingerprint}
              onChange={(e) => setExpectedFingerprint(e.target.value)}
              placeholder={t('approvalCenter.policySnapshot.verifyPlaceholder')}
              aria-label={t('approvalCenter.policySnapshot.verifyLabel')}
              maxLength={64}
            />
            <Button loading={verifying} onClick={() => void runVerify()}>
              {t('approvalCenter.policySnapshot.verify')}
            </Button>
          </Space.Compact>
          {verifyResult ? (
            <Space orientation='horizontal' size='small' wrap>
              <Tag color={verifyResult.matched ? 'green' : 'red'}>
                {verifyResult.matched
                  ? t('approvalCenter.policySnapshot.verifyMatched')
                  : t('approvalCenter.policySnapshot.verifyMismatched')}
              </Tag>
              <Text type='secondary' style={{ fontSize: 12 }}>
                {t('approvalCenter.policySnapshot.snapshotCount', {
                  count: verifyResult.snapshotCount,
                })}
              </Text>
              <Text type='secondary' style={{ fontSize: 12 }}>
                {t('approvalCenter.policySnapshot.driftCount', {
                  count: verifyResult.driftCount,
                })}
              </Text>
              {verifyResult.currentFingerprint ? (
                <Text type='secondary' style={{ fontSize: 12 }}>
                  {t('approvalCenter.policySnapshot.currentHash')}:{' '}
                  {verifyResult.currentFingerprint}
                </Text>
              ) : null}
            </Space>
          ) : null}
        </Space>

        {state === 'idle' ? (
          <Empty description={t('approvalCenter.policySnapshot.empty')} />
        ) : state === 'error' ? (
          <StateError error={error} onRetry={() => void load(trimmedKey)} />
        ) : state === 'loading' ? (
          <div
            style={{ display: 'flex', justifyContent: 'center', padding: 24 }}
          >
            <Spin />
          </div>
        ) : items.length === 0 ? (
          <Empty description={t('approvalCenter.policySnapshot.empty')} />
        ) : (
          <List
            dataSource={items}
            split
            renderItem={(row) => (
              <List.Item>
                <Space
                  orientation='vertical'
                  size={4}
                  style={{ width: '100%' }}
                >
                  <Space orientation='horizontal' size='small' wrap>
                    <Tag color={KIND_COLORS[row.snapshotKind] ?? 'default'}>
                      {row.snapshotKind === 'drift_detected'
                        ? t('approvalCenter.policySnapshot.type.drift_detected')
                        : t('approvalCenter.policySnapshot.type.policy_snapshot')}
                    </Tag>
                    <Text type='secondary' style={{ fontSize: 12 }}>
                      {formatDateTime(row.createdAt)}
                    </Text>
                    {row.actorUserId ? (
                      <Text type='secondary' style={{ fontSize: 12 }}>
                        {t('approvalCenter.policySnapshot.actor')}:{' '}
                        {row.actorUserId}
                      </Text>
                    ) : null}
                  </Space>
                  <Paragraph
                    code
                    copyable
                    style={{
                      marginBottom: 0,
                      fontSize: 11,
                      wordBreak: 'break-all',
                    }}
                  >
                    {t('approvalCenter.policySnapshot.hash')}:{' '}
                    {row.policyFingerprint}
                  </Paragraph>
                  {renderPayload(row)}
                </Space>
              </List.Item>
            )}
          />
        )}
      </Space>
    </Drawer>
  );
}
