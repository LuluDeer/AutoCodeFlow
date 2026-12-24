/**
 * W9-8 合规巡检证据链抽屉（从 RunDetailDrawer 打开）。
 *
 * 展示 policy_snapshot / result_note / drift_detected 时间线与模板指纹，
 * 支持记录当前策略指纹与追加结论备注；权限与只追加语义由后端强制。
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
  addComplianceEvidenceNote,
  listComplianceEvidence,
  snapshotComplianceEvidence,
} from '../../api/complianceChecks';
import type { ComplianceEvidence, ComplianceEvidenceType } from './types';

const { Text, Paragraph } = Typography;

const EVIDENCE_COLORS: Record<ComplianceEvidenceType, string> = {
  policy_snapshot: 'blue',
  result_note: 'green',
  drift_detected: 'orange',
};

interface EvidenceDrawerProps {
  runId: string | null;
  onClose: () => void;
}

type LoadState = 'loading' | 'ready' | 'error';

export default function EvidenceDrawer({
  runId,
  onClose,
}: EvidenceDrawerProps) {
  const { t } = useTranslation();
  const [items, setItems] = useState<ComplianceEvidence[]>([]);
  const [state, setState] = useState<LoadState>('loading');
  const [error, setError] = useState<unknown>(null);
  const [snapshotting, setSnapshotting] = useState(false);
  const [addingNote, setAddingNote] = useState(false);
  const [note, setNote] = useState('');
  const [evidenceRef, setEvidenceRef] = useState('');

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!runId) return;
      setState('loading');
      setError(null);
      try {
        const data = await listComplianceEvidence(
          runId,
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
    [runId],
  );

  useEffect(() => {
    if (!runId) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [runId, load]);

  const takeSnapshot = async () => {
    if (!runId) return;
    setSnapshotting(true);
    try {
      const result = await snapshotComplianceEvidence(runId);
      message.success(t('complianceChecks.evidence.snapshotSuccess'));
      if (result.driftDetected) {
        message.warning(t('complianceChecks.evidence.driftHint'));
      }
      await load();
    } catch (err) {
      showApiError(err);
    } finally {
      setSnapshotting(false);
    }
  };

  const submitNote = async () => {
    if (!runId) return;
    const trimmed = note.trim();
    if (!trimmed) {
      message.warning(t('complianceChecks.evidence.noteRequired'));
      return;
    }
    setAddingNote(true);
    try {
      await addComplianceEvidenceNote(runId, {
        note: trimmed,
        evidenceRef: evidenceRef.trim() || undefined,
      });
      setNote('');
      setEvidenceRef('');
      message.success(t('complianceChecks.evidence.noteSuccess'));
      await load();
    } catch (err) {
      showApiError(err);
    } finally {
      setAddingNote(false);
    }
  };

  const renderPayload = (row: ComplianceEvidence) => {
    const p = row.payload ?? {};
    if (row.evidenceType === 'result_note') {
      return (
        <Space orientation='vertical' size={2} style={{ width: '100%' }}>
          <Text>{String(p.note ?? '')}</Text>
          {p.evidenceRef ? (
            <Text type='secondary' style={{ fontSize: 12 }}>
              {t('complianceChecks.evidence.evidenceRef')}:{' '}
              {String(p.evidenceRef)}
            </Text>
          ) : null}
        </Space>
      );
    }
    if (row.evidenceType === 'drift_detected') {
      return (
        <Space orientation='vertical' size={2} style={{ width: '100%' }}>
          <Text type='secondary' style={{ fontSize: 12 }}>
            {t('complianceChecks.evidence.payload.previousHash')}:{' '}
            {String(p.previousHash ?? '')}
          </Text>
          <Text type='secondary' style={{ fontSize: 12 }}>
            {t('complianceChecks.evidence.payload.currentHash')}:{' '}
            {String(p.currentHash ?? row.templateVersionHash)}
          </Text>
        </Space>
      );
    }
    return null;
  };

  return (
    <Drawer
      open={runId !== null}
      onClose={onClose}
      title={t('complianceChecks.evidence.title')}
      size={640}
      destroyOnHidden
    >
      <Space orientation='vertical' size='middle' style={{ width: '100%' }}>
        <Space orientation='horizontal' size='small' wrap>
          <Button
            type='primary'
            loading={snapshotting}
            onClick={() => void takeSnapshot()}
          >
            {t('complianceChecks.action.snapshot')}
          </Button>
        </Space>

        <Space orientation='vertical' size='small' style={{ width: '100%' }}>
          <Input.TextArea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('complianceChecks.evidence.notePlaceholder')}
            aria-label={t('complianceChecks.evidence.note')}
            maxLength={2000}
            rows={3}
          />
          <Input
            value={evidenceRef}
            onChange={(e) => setEvidenceRef(e.target.value)}
            placeholder={t('complianceChecks.evidence.evidenceRefPlaceholder')}
            aria-label={t('complianceChecks.evidence.evidenceRef')}
            maxLength={1000}
          />
          <Button
            type='primary'
            loading={addingNote}
            onClick={() => void submitNote()}
          >
            {t('complianceChecks.action.addNote')}
          </Button>
        </Space>

        {state === 'error' ? (
          <StateError error={error} onRetry={() => void load()} />
        ) : state === 'loading' ? (
          <div
            style={{ display: 'flex', justifyContent: 'center', padding: 24 }}
          >
            <Spin />
          </div>
        ) : items.length === 0 ? (
          <Empty description={t('complianceChecks.evidence.empty')} />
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
                    <Tag color={EVIDENCE_COLORS[row.evidenceType] ?? 'default'}>
                      {t(`complianceChecks.evidence.type.${row.evidenceType}`)}
                    </Tag>
                    <Text type='secondary' style={{ fontSize: 12 }}>
                      {formatDateTime(row.createdAt)}
                    </Text>
                    {row.actorUserId ? (
                      <Text type='secondary' style={{ fontSize: 12 }}>
                        {t('complianceChecks.evidence.actor')}:{' '}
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
                    {t('complianceChecks.evidence.hash')}:{' '}
                    {row.templateVersionHash}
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
