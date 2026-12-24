/**
 * W7-5：换班申请与审批面板（Tabs 视角 + 列表 + 行内动作 + 发起 / 审批弹窗）。
 *
 * 数据只来自 `GET /api/shift-swaps`（后端按当前 JWT 用户隔离可见面）；越权 /
 * 不可见由后端 404 / 403，页面统一 showApiError。所有文案走 i18n（unit `shiftSwap`）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Button,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import {
  acceptShiftSwap,
  cancelShiftSwap,
  decideShiftSwap,
  listShiftSwaps,
  rejectShiftSwap,
} from '../../api/shiftSwap';
import CreateShiftSwapModal from './CreateShiftSwapModal';
import { STATUS_COLOR, statusLabel } from './labels';
import type { ShiftSwap, ShiftSwapDecision, ShiftSwapScope } from './types';

const { Text } = Typography;

export default function ShiftSwapPanel() {
  const { t } = useTranslation();
  const me = useAuthStore((state) => state.user);
  const admin = isAdminUser(me);
  const currentUserId = me?.id ?? null;

  const [scope, setScope] = useState<ShiftSwapScope>('mine');
  const [rows, setRows] = useState<ShiftSwap[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [actingId, setActingId] = useState<string | null>(null);
  const [decideTarget, setDecideTarget] = useState<{
    swap: ShiftSwap;
    decision: ShiftSwapDecision;
  } | null>(null);
  const [decideNote, setDecideNote] = useState('');
  const [deciding, setDeciding] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const data = await listShiftSwaps({ page, pageSize, scope }, signal);
        if (signal?.aborted) return;
        setRows(data.items);
        setTotal(data.total);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [page, pageSize, scope],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const runAction = useCallback(
    async (
      id: string,
      action: () => Promise<unknown>,
      successText: string,
      failText: string,
    ) => {
      setActingId(id);
      try {
        await action();
        message.success(successText);
        await load();
      } catch (error: unknown) {
        showApiError(error, failText);
      } finally {
        setActingId(null);
      }
    },
    [load],
  );

  const openDecide = useCallback((swap: ShiftSwap, decision: ShiftSwapDecision) => {
    setDecideTarget({ swap, decision });
    setDecideNote('');
  }, []);

  const submitDecide = useCallback(async () => {
    if (!decideTarget || deciding) return;
    setDeciding(true);
    try {
      await decideShiftSwap(decideTarget.swap.id, {
        decision: decideTarget.decision,
        note: decideNote.trim() || undefined,
      });
      if (decideTarget.decision === 'approve') {
        message.success(t('shiftSwap.decide.approveSuccess'));
      } else {
        message.success(t('shiftSwap.decide.rejectSuccess'));
      }
      setDecideTarget(null);
      setDecideNote('');
      await load();
    } catch (error: unknown) {
      showApiError(error, t('shiftSwap.decide.failed'));
    } finally {
      setDeciding(false);
    }
  }, [decideTarget, decideNote, deciding, load, t]);

  const tabItems = useMemo(() => {
    const items = [
      { key: 'mine', label: t('shiftSwap.tab.mine') },
      { key: 'to_review', label: t('shiftSwap.tab.toReview') },
    ];
    if (admin) items.push({ key: 'all', label: t('shiftSwap.tab.all') });
    return items;
  }, [admin, t]);

  const columns: ColumnsType<ShiftSwap> = [
    {
      title: t('shiftSwap.column.schedule'),
      dataIndex: 'scheduleId',
      width: 220,
      ellipsis: true,
      render: (value: string) => <Text code>{value}</Text>,
    },
    {
      title: t('shiftSwap.column.requester'),
      dataIndex: 'requesterUserId',
      width: 100,
      render: (value: number) => `#${value}`,
    },
    {
      title: t('shiftSwap.column.target'),
      dataIndex: 'targetUserId',
      width: 100,
      render: (value: number) => `#${value}`,
    },
    {
      title: t('shiftSwap.column.window'),
      key: 'window',
      width: 190,
      render: (_, row) => (
        <Space orientation="vertical" size={0}>
          <span>{formatDateTime(row.startsAt)}</span>
          <Text type="secondary">{formatDateTime(row.endsAt)}</Text>
        </Space>
      ),
    },
    {
      title: t('shiftSwap.column.reason'),
      dataIndex: 'reason',
      ellipsis: true,
      render: (value: string | null) =>
        value || <Text type="secondary">—</Text>,
    },
    {
      title: t('shiftSwap.column.status'),
      dataIndex: 'status',
      width: 130,
      render: (value: ShiftSwap['status']) => (
        <Tag color={STATUS_COLOR[value]}>{statusLabel(t, value)}</Tag>
      ),
    },
    {
      title: t('shiftSwap.column.adminNote'),
      dataIndex: 'adminNote',
      width: 160,
      ellipsis: true,
      render: (value: string | null) =>
        value || <Text type="secondary">—</Text>,
    },
    {
      title: t('shiftSwap.column.actions'),
      key: 'actions',
      width: 240,
      render: (_, row) => {
        const isTarget = currentUserId !== null && row.targetUserId === currentUserId;
        const isRequester =
          currentUserId !== null && row.requesterUserId === currentUserId;
        const canPeerRespond = isTarget && row.status === 'pending_peer';
        const canCancel =
          isRequester &&
          (row.status === 'pending_peer' || row.status === 'pending_admin');
        const canAdminDecide = admin && row.status === 'pending_admin';

        return (
          <Space size="small" wrap>
            {canPeerRespond ? (
              <>
                <Button
                  size="small"
                  type="primary"
                  loading={actingId === row.id}
                  onClick={() =>
                    void runAction(
                      row.id,
                      () => acceptShiftSwap(row.id),
                      t('shiftSwap.action.acceptSuccess'),
                      t('shiftSwap.action.acceptFailed'),
                    )
                  }
                >
                  {t('shiftSwap.action.accept')}
                </Button>
                <Popconfirm
                  title={t('shiftSwap.action.reject')}
                  okText={t('shiftSwap.action.reject')}
                  cancelText={t('shiftSwap.cancelLabel')}
                  onConfirm={() =>
                    void runAction(
                      row.id,
                      () => rejectShiftSwap(row.id),
                      t('shiftSwap.action.rejectSuccess'),
                      t('shiftSwap.action.rejectFailed'),
                    )
                  }
                >
                  <Button size="small" danger loading={actingId === row.id}>
                    {t('shiftSwap.action.reject')}
                  </Button>
                </Popconfirm>
              </>
            ) : null}
            {canCancel ? (
              <Popconfirm
                title={t('shiftSwap.cancelConfirm')}
                okText={t('shiftSwap.action.cancel')}
                cancelText={t('shiftSwap.cancelLabel')}
                onConfirm={() =>
                  void runAction(
                    row.id,
                    () => cancelShiftSwap(row.id),
                    t('shiftSwap.action.cancelSuccess'),
                    t('shiftSwap.action.cancelFailed'),
                  )
                }
              >
                <Button size="small" loading={actingId === row.id}>
                  {t('shiftSwap.action.cancel')}
                </Button>
              </Popconfirm>
            ) : null}
            {canAdminDecide ? (
              <>
                <Button
                  size="small"
                  type="primary"
                  onClick={() => openDecide(row, 'approve')}
                >
                  {t('shiftSwap.action.approve')}
                </Button>
                <Button
                  size="small"
                  danger
                  onClick={() => openDecide(row, 'reject')}
                >
                  {t('shiftSwap.action.adminReject')}
                </Button>
              </>
            ) : null}
          </Space>
        );
      },
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Tabs
        activeKey={scope}
        onChange={(key) => {
          setScope(key as ShiftSwapScope);
          setPage(1);
        }}
        items={tabItems}
      />

      <Space wrap size="middle">
        <Button
          icon={<ReloadOutlined />}
          loading={loading}
          onClick={() => void load()}
        >
          {t('shiftSwap.refresh')}
        </Button>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => setCreateOpen(true)}
        >
          {t('shiftSwap.createLabel')}
        </Button>
      </Space>

      {loadError ? (
        <StateError error={loadError} onRetry={() => void load()} />
      ) : (
        <Table<ShiftSwap>
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          scroll={{ x: 1200 }}
          locale={{ emptyText: <Empty description={t('shiftSwap.empty')} /> }}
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
        />
      )}

      <CreateShiftSwapModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => void load()}
      />

      <Modal
        open={!!decideTarget}
        title={
          decideTarget?.decision === 'approve'
            ? t('shiftSwap.decide.approveTitle')
            : t('shiftSwap.decide.rejectTitle')
        }
        okText={
          decideTarget?.decision === 'approve'
            ? t('shiftSwap.decide.approveOk')
            : t('shiftSwap.decide.rejectOk')
        }
        cancelText={t('shiftSwap.decide.cancel')}
        confirmLoading={deciding}
        destroyOnHidden
        onCancel={() => {
          setDecideTarget(null);
          setDecideNote('');
        }}
        onOk={() => void submitDecide()}
      >
        <Form layout="vertical">
          <Form.Item label={t('shiftSwap.decide.note')}>
            <Input.TextArea
              rows={3}
              maxLength={500}
              showCount
              value={decideNote}
              placeholder={t('shiftSwap.decide.notePlaceholder')}
              onChange={(event) => setDecideNote(event.target.value)}
            />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
