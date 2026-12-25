/**
 * W15-3「风险接受」Tab：风险接受单列表 + 状态过滤 + 审批 / 取消。
 *
 * 可见性与权限由后端强制（ADMIN 看全部；普通用户只看自己发起运行下的单或自己
 * 申请的单；批准 / 驳回仅 ADMIN；取消为申请人或 ADMIN）。前端只按当前用户角色
 * 与单据有效状态决定控件是否展示，不另做授权判断。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Input, Modal, Select, Space, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { isAdminUser, useAuthStore } from '../../store/auth';
import {
  approveComplianceWaiver,
  cancelComplianceWaiver,
  listComplianceWaivers,
  rejectComplianceWaiver,
} from '../../api/complianceChecks';
import {
  SEVERITY_COLORS,
  severityLabel,
  WAIVER_STATUS_COLORS,
  waiverStatusLabel,
} from './labels';
import type {
  ComplianceCheckSeverity,
  ComplianceWaiver,
  ComplianceWaiverStatus,
} from './types';

const { Text } = Typography;

type LoadState = 'loading' | 'ready' | 'error';
type StatusFilter = ComplianceWaiverStatus | 'all';
type DecisionAction = 'approve' | 'reject';

interface DecisionTarget {
  row: ComplianceWaiver;
  action: DecisionAction;
}

export default function WaiversTab() {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const isAdmin = isAdminUser(user);

  const [status, setStatus] = useState<StatusFilter>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [rows, setRows] = useState<ComplianceWaiver[]>([]);
  const [total, setTotal] = useState(0);
  const [state, setState] = useState<LoadState>('loading');
  const [error, setError] = useState<unknown>(null);
  const [decision, setDecision] = useState<DecisionTarget | null>(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [deciding, setDeciding] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setState('loading');
      setError(null);
      try {
        const data = await listComplianceWaivers(
          {
            page,
            pageSize,
            status: status === 'all' ? undefined : status,
          },
          signal,
        );
        if (signal?.aborted) return;
        setRows(data.items);
        setTotal(data.total);
        setState('ready');
      } catch (err) {
        if (signal?.aborted) return;
        setError(err);
        setState('error');
      }
    },
    [page, pageSize, status],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openDecision = (row: ComplianceWaiver, action: DecisionAction) => {
    setDecisionNote('');
    setDecision({ row, action });
  };

  const closeDecision = () => {
    setDecision(null);
    setDecisionNote('');
  };

  const confirmDecision = async () => {
    if (!decision) return;
    setDeciding(true);
    try {
      const body = { decisionNote: decisionNote.trim() || null };
      if (decision.action === 'approve') {
        await approveComplianceWaiver(decision.row.id, body);
        message.success(t('complianceChecks.waiver.approved'));
      } else {
        await rejectComplianceWaiver(decision.row.id, body);
        message.success(t('complianceChecks.waiver.rejected'));
      }
      closeDecision();
      void load();
    } catch (err) {
      showApiError(err);
    } finally {
      setDeciding(false);
    }
  };

  const cancelWaiver = async (row: ComplianceWaiver) => {
    setCancellingId(row.id);
    try {
      await cancelComplianceWaiver(row.id);
      message.success(t('complianceChecks.waiver.cancelled'));
      void load();
    } catch (err) {
      showApiError(err);
    } finally {
      setCancellingId(null);
    }
  };

  const statusOptions: Array<{ value: StatusFilter; label: string }> = [
    { value: 'all', label: t('complianceChecks.waiver.status.all') },
    { value: 'pending', label: t('complianceChecks.waiver.status.pending') },
    { value: 'approved', label: t('complianceChecks.waiver.status.approved') },
    { value: 'rejected', label: t('complianceChecks.waiver.status.rejected') },
    { value: 'cancelled', label: t('complianceChecks.waiver.status.cancelled') },
    { value: 'expired', label: t('complianceChecks.waiver.status.expired') },
  ];

  const columns: ColumnsType<ComplianceWaiver> = [
    {
      title: t('complianceChecks.waiver.col.result'),
      dataIndex: 'resultTitle',
      ellipsis: true,
      render: (value: string | null) => value || t('complianceChecks.waiver.unknownResult'),
    },
    {
      title: t('complianceChecks.waiver.col.severity'),
      dataIndex: 'resultSeverity',
      width: 100,
      render: (value: ComplianceCheckSeverity | null) =>
        value ? (
          <Tag color={SEVERITY_COLORS[value]}>{severityLabel(t, value)}</Tag>
        ) : (
          <Text type="secondary">{t('complianceChecks.value.unset')}</Text>
        ),
    },
    {
      title: t('complianceChecks.waiver.col.status'),
      dataIndex: 'effectiveStatus',
      width: 110,
      render: (value: ComplianceWaiverStatus) => (
        <Tag color={WAIVER_STATUS_COLORS[value]}>{waiverStatusLabel(t, value)}</Tag>
      ),
    },
    {
      title: t('complianceChecks.waiver.col.requestedBy'),
      key: 'requestedBy',
      width: 140,
      render: (_: unknown, row: ComplianceWaiver) =>
        row.requestedByUsername || '#' + row.requestedByUserId,
    },
    {
      title: t('complianceChecks.waiver.col.expiresAt'),
      dataIndex: 'expiresAt',
      width: 180,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('complianceChecks.waiver.col.decidedBy'),
      dataIndex: 'decidedByUsername',
      width: 130,
      render: (value: string | null) => value || t('complianceChecks.value.unset'),
    },
    {
      title: t('complianceChecks.waiver.col.actions'),
      key: 'actions',
      width: 220,
      render: (_: unknown, row: ComplianceWaiver) => {
        if (row.effectiveStatus !== 'pending') return null;
        const isApplicant = user != null && row.requestedByUserId === String(user.id);
        return (
          <Space orientation="horizontal" size="small" wrap>
            {isAdmin ? (
              <>
                <Button
                  size="small"
                  type="primary"
                  data-testid={`waiver-approve-${row.id}`}
                  onClick={() => openDecision(row, 'approve')}
                >
                  {t('complianceChecks.waiver.approve')}
                </Button>
                <Button
                  size="small"
                  danger
                  data-testid={`waiver-reject-${row.id}`}
                  onClick={() => openDecision(row, 'reject')}
                >
                  {t('complianceChecks.waiver.reject')}
                </Button>
              </>
            ) : null}
            {isAdmin || isApplicant ? (
              <Button
                size="small"
                data-testid={`waiver-cancel-${row.id}`}
                loading={cancellingId === row.id}
                onClick={() => void cancelWaiver(row)}
              >
                {t('complianceChecks.waiver.cancel')}
              </Button>
            ) : null}
          </Space>
        );
      },
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space
        orientation="horizontal"
        size="middle"
        wrap
        style={{ width: '100%', justifyContent: 'space-between' }}
      >
        <Space orientation="horizontal" size="middle" wrap>
          <Select<StatusFilter>
            value={status}
            onChange={(value) => {
              setStatus(value);
              setPage(1);
            }}
            options={statusOptions}
            style={{ width: 150 }}
            aria-label={t('complianceChecks.waiver.statusFilter')}
          />
          <Button icon={<ReloadOutlined />} onClick={() => void load()}>
            {t('complianceChecks.action.refresh')}
          </Button>
        </Space>
      </Space>

      {state === 'error' ? (
        <StateError error={error} onRetry={() => void load()} />
      ) : (
        <Table<ComplianceWaiver>
          rowKey="id"
          size="middle"
          data-testid="compliance-waivers-table"
          columns={columns}
          dataSource={rows}
          loading={state === 'loading'}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage);
              setPageSize(nextPageSize);
            },
          }}
          locale={{ emptyText: t('complianceChecks.waiver.empty') }}
        />
      )}

      <Modal
        open={decision !== null}
        title={
          decision?.action === 'approve'
            ? t('complianceChecks.waiver.approveTitle')
            : t('complianceChecks.waiver.rejectTitle')
        }
        onCancel={closeDecision}
        onOk={() => void confirmDecision()}
        okText={
          decision?.action === 'approve'
            ? t('complianceChecks.waiver.approve')
            : t('complianceChecks.waiver.reject')
        }
        cancelText={t('complianceChecks.action.cancel')}
        confirmLoading={deciding}
        destroyOnHidden
      >
        <Input.TextArea
          value={decisionNote}
          onChange={(e) => setDecisionNote(e.target.value)}
          rows={3}
          maxLength={2000}
          placeholder={t('complianceChecks.waiver.decisionNotePlaceholder')}
          aria-label={t('complianceChecks.waiver.decisionNote')}
          data-testid="waiver-decision-note"
        />
      </Modal>
    </Space>
  );
}
