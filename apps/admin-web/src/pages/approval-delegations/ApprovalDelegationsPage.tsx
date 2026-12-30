/**
 * W6-1 审批外出委托页面。
 *
 * 两个 Tab：我给出的委托（可新建 / 编辑 / 启停 / 提醒 / 删除）与收到的委托
 * （只读——归属由后端按 `delegatorUserId === 当前用户` 强制，受托人无权改动）。
 * 数据全部来自 `/api/approval-delegations/mine`；不合成用户名，解析失败时回落
 * 展示用户 id。路由 `/approval-delegations` 由 lead 收口时注册。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Empty,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { formatDateTime } from '../../utils/timeFormat';
import {
  deleteDelegation,
  listMyDelegations,
  notifyDelegation,
  updateDelegation,
  type ApprovalDelegationSource,
  type ApprovalDelegationStatus,
  type ApprovalDelegationView,
} from '../../api/approval-delegations';
import DelegationFormModal from './DelegationFormModal';

type TabKey = 'given' | 'received';
type LoadState = 'loading' | 'ready' | 'error';

const STATUS_COLORS: Record<ApprovalDelegationStatus, string> = {
  active: 'green',
  scheduled: 'blue',
  expired: 'default',
  disabled: 'orange',
};

const STATUS_LABEL_KEYS: Record<ApprovalDelegationStatus, string> = {
  active: 'approvalDelegations.status.active',
  scheduled: 'approvalDelegations.status.scheduled',
  expired: 'approvalDelegations.status.expired',
  disabled: 'approvalDelegations.status.disabled',
};

const SOURCE_LABEL_KEYS: Record<ApprovalDelegationSource, string> = {
  all: 'approvalDelegations.source.all',
  agent_approval: 'approvalDelegations.source.agent_approval',
  employee_grant_request: 'approvalDelegations.source.employee_grant_request',
};

export default function ApprovalDelegationsPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<TabKey>('given');
  const [given, setGiven] = useState<ApprovalDelegationView[]>([]);
  const [received, setReceived] = useState<ApprovalDelegationView[]>([]);
  const [state, setState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ApprovalDelegationView | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setState('loading');
    setLoadError(null);
    try {
      const data = await listMyDelegations(signal);
      setGiven(data.given);
      setReceived(data.received);
      setState('ready');
    } catch (error: unknown) {
      if (signal?.aborted) return;
      setLoadError(error);
      setState('error');
      showApiError(error, t('approvalDelegations.loadFailed'));
    }
  }, [t]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const reload = useCallback(() => {
    void load();
  }, [load]);

  const handleToggle = useCallback(
    async (row: ApprovalDelegationView) => {
      setBusyId(row.id);
      try {
        await updateDelegation(row.id, { enabled: !row.enabled });
        message.success(t('approvalDelegations.updateSuccess'));
        reload();
      } catch (error: unknown) {
        showApiError(error);
      } finally {
        setBusyId(null);
      }
    },
    [reload, t],
  );

  const handleDelete = useCallback(
    async (row: ApprovalDelegationView) => {
      setBusyId(row.id);
      try {
        await deleteDelegation(row.id);
        message.success(t('approvalDelegations.deleteSuccess'));
        reload();
      } catch (error: unknown) {
        showApiError(error);
      } finally {
        setBusyId(null);
      }
    },
    [reload, t],
  );

  const handleNotify = useCallback(
    async (row: ApprovalDelegationView) => {
      setBusyId(row.id);
      try {
        const result = await notifyDelegation(row.id);
        if (result.delivered) {
          message.success(t('approvalDelegations.notifySuccess'));
        } else {
          message.warning(
            t('approvalDelegations.notifyFailed', {
              reason: result.reason ?? 'unknown',
            }),
          );
        }
        reload();
      } catch (error: unknown) {
        showApiError(error);
      } finally {
        setBusyId(null);
      }
    },
    [reload, t],
  );

  const openCreate = useCallback(() => {
    setEditing(null);
    setModalOpen(true);
  }, []);

  const openEdit = useCallback((row: ApprovalDelegationView) => {
    setEditing(row);
    setModalOpen(true);
  }, []);

  const personLabel = (name: string | null, id: string) => name ?? id;

  const columns = [
    {
      title: t('approvalDelegations.colDelegator'),
      dataIndex: 'delegatorUserId',
      render: (_: unknown, row: ApprovalDelegationView) =>
        personLabel(row.delegatorUsername, row.delegatorUserId),
    },
    {
      title: t('approvalDelegations.colDelegate'),
      dataIndex: 'delegateUserId',
      render: (_: unknown, row: ApprovalDelegationView) =>
        personLabel(row.delegateUsername, row.delegateUserId),
    },
    {
      title: t('approvalDelegations.colSource'),
      dataIndex: 'sourceScope',
      render: (value: ApprovalDelegationSource) => (
        <Tag>{t(SOURCE_LABEL_KEYS[value] ?? 'approvalDelegations.source.all')}</Tag>
      ),
    },
    {
      title: t('approvalDelegations.colWindow'),
      dataIndex: 'startsAt',
      render: (_: unknown, row: ApprovalDelegationView) => (
        <span>
          {formatDateTime(row.startsAt)} ~ {formatDateTime(row.endsAt)}
        </span>
      ),
    },
    {
      title: t('approvalDelegations.colStatus'),
      dataIndex: 'status',
      width: 110,
      render: (value: ApprovalDelegationStatus) => (
        <Tag color={STATUS_COLORS[value]}>{t(STATUS_LABEL_KEYS[value])}</Tag>
      ),
    },
    {
      title: t('approvalDelegations.colLastNotified'),
      dataIndex: 'lastNotifiedAt',
      width: 180,
      render: (value: string | null) =>
        value ? formatDateTime(value) : t('approvalDelegations.neverNotified'),
    },
  ];

  const actionColumn = {
    title: t('approvalDelegations.colActions'),
    key: 'actions',
    width: 300,
    render: (_: unknown, row: ApprovalDelegationView) => (
      <Space size="small" wrap>
        <Button size="small" onClick={() => openEdit(row)}>
          {t('approvalDelegations.editAction')}
        </Button>
        <Button
          size="small"
          loading={busyId === row.id}
          onClick={() => void handleToggle(row)}
        >
          {row.enabled
            ? t('approvalDelegations.disableAction')
            : t('approvalDelegations.enableAction')}
        </Button>
        <Button
          size="small"
          loading={busyId === row.id}
          onClick={() => void handleNotify(row)}
        >
          {t('approvalDelegations.notifyAction')}
        </Button>
        <Button
          size="small"
          danger
          loading={busyId === row.id}
          onClick={(event) => {
            void dangerPopconfirm({
              title: t('approvalDelegations.deleteConfirm'),
              okText: t('approvalDelegations.deleteAction'),
              cancelText: t('approvalDelegations.cancel'),
              event,
              noDefaultButton: true,
            }).then((confirmed) => {
              if (confirmed) void handleDelete(row);
            });
          }}
        >
          {t('approvalDelegations.deleteAction')}
        </Button>
      </Space>
    ),
  };

  const rows = tab === 'given' ? given : received;
  const emptyText =
    tab === 'given'
      ? t('approvalDelegations.emptyGiven')
      : t('approvalDelegations.emptyReceived');

  return (
    <div className="cx-page" data-testid="approval-delegations-page" style={{ maxWidth: '100%' }}>
      <PageHeader
        title={t('approvalDelegations.title')}
        description={t('approvalDelegations.description')}
        breadcrumb={[{ title: t('approvalDelegations.title') }]}
        extra={
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            {t('approvalDelegations.createAction')}
          </Button>
        }
      />

      <Tabs
        activeKey={tab}
        onChange={(key) => setTab(key as TabKey)}
        items={[
          {
            key: 'given',
            label: `${t('approvalDelegations.tabGiven')} (${given.length})`,
          },
          {
            key: 'received',
            label: `${t('approvalDelegations.tabReceived')} (${received.length})`,
          },
        ]}
      />

      {tab === 'received' ? (
        <Typography.Paragraph type="secondary">
          {t('approvalDelegations.receivedReadonlyHint')}
        </Typography.Paragraph>
      ) : null}

      {state === 'error' ? (
        <StateError error={loadError} onRetry={() => void load()} />
      ) : null}

      {state === 'ready' && rows.length === 0 ? (
        <Empty description={emptyText} />
      ) : null}

      {state !== 'error' ? (
        <Table<ApprovalDelegationView>
          rowKey="id"
          columns={tab === 'given' ? [...columns, actionColumn] : columns}
          dataSource={rows}
          loading={state === 'loading'}
          pagination={false}
          locale={{ emptyText }}
        />
      ) : null}

      <DelegationFormModal
        open={modalOpen}
        delegation={editing}
        onClose={() => setModalOpen(false)}
        onDone={reload}
      />
    </div>
  );
}
