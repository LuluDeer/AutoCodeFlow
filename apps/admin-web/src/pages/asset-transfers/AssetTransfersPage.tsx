/**
 * W4-4：资产移交页面（/asset-transfers）。
 *
 * 功能：
 * · 「待我确认」Tab：接收人视角的待确认移交单，可确认接收（事务内按快照过户）或拒绝；
 * · 「移交记录」Tab：与我相关的历史单（发起人 / 原持有人 / 接收人），状态 / 明细 / 实际过户；
 * · 「发起移交」弹窗：选择原持有人（本人默认，管理员可改）与接收人，先预览资产再发起。
 *
 * 契约口径：越权读 / 写由后端收口为 403/404，页面统一 showApiError；所有可见文案
 * 走 i18n（unit `assetTransfers`）。
 */
import { Fragment, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Popconfirm,
  Space,
  Table,
  Tabs,
  Tag,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';

import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { PageCanvas } from '../../components/ui/page-kit';
import { useAuthStore, isAdminUser } from '../../store/auth';
import { usersApi } from '../../api/users';
import {
  assetTransfersApi,
  type AssetTransferReport,
} from '../../api/assetTransfers';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import ItemDetailList from './ItemDetailList';
import TransferInitiateModal from './TransferInitiateModal';

type TabKey = 'pending' | 'records';
import { formatDateTime } from '../../utils/timeFormat';

const STATUS_COLOR: Record<string, string> = {
  pending_confirmation: 'gold',
  confirmed: 'green',
  cancelled: 'default',
};

export default function AssetTransfersPage() {
  const { t } = useTranslation();
  const me = useAuthStore((s) => s.user);
  const admin = isAdminUser(me);

  const [activeTab, setActiveTab] = useState<TabKey>('pending');
  const [pending, setPending] = useState<AssetTransferReport[]>([]);
  const [records, setRecords] = useState<AssetTransferReport[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [userNames, setUserNames] = useState<Record<number, string>>({});
  const [modalOpen, setModalOpen] = useState(false);

  const userName = useCallback(
    (id: number | null | undefined) => {
      if (id == null) return t('assetTransfers.user.unknown');
      return userNames[id] ?? `#${id}`;
    },
    [userNames, t],
  );

  const loadUsers = useCallback(async () => {
    try {
      const users = await usersApi.listAll();
      const map: Record<number, string> = {};
      for (const u of users) map[u.id] = u.username;
      setUserNames(map);
    } catch (err) {
      showApiError(err);
    }
  }, []);

  const loadPending = useCallback(async () => {
    const page = await assetTransfersApi.list({ role: 'to', page: 1, pageSize: 100 });
    setPending(
      page.items.filter((r) => r.status === 'pending_confirmation'),
    );
  }, []);

  const loadRecords = useCallback(async () => {
    const page = await assetTransfersApi.list({ role: 'all', page: 1, pageSize: 100 });
    setRecords(page.items);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      await Promise.all([loadPending(), loadRecords()]);
    } catch (err) {
      setLoadError(err);
      showApiError(err);
    } finally {
      setLoading(false);
    }
  }, [loadPending, loadRecords]);

  useEffect(() => {
    void loadUsers();
    void loadAll();
  }, [loadUsers, loadAll]);

  const handleConfirm = async (report: AssetTransferReport) => {
    try {
      await assetTransfersApi.confirm(report.id);
      message.success(t('assetTransfers.success.confirmed'));
      await loadAll();
    } catch (err) {
      showApiError(err);
    }
  };

  const handleReject = async (report: AssetTransferReport) => {
    try {
      await assetTransfersApi.reject(report.id);
      message.success(t('assetTransfers.success.rejected'));
      await loadAll();
    } catch (err) {
      showApiError(err);
    }
  };

  const handleCancel = async (report: AssetTransferReport) => {
    try {
      await assetTransfersApi.cancel(report.id);
      message.success(t('assetTransfers.success.cancelled'));
      await loadAll();
    } catch (err) {
      showApiError(err);
    }
  };

  const canCancel = (report: AssetTransferReport) =>
    !!me &&
    (me.id === report.initiatorId || me.id === report.fromUserId || admin);

  const statusTag = (status: string) => (
    <Tag color={STATUS_COLOR[status] ?? 'default'}>
      {t(`assetTransfers.status.${status}`)}
    </Tag>
  );

  const resultSummary = (report: AssetTransferReport) => {
    if (!report.resultSummary || report.resultSummary.length === 0) return '—';
    return (
      <Fragment>
        {report.resultSummary.map((entry, index) => (
          <Fragment key={entry.kind}>
            {index > 0 ? '、' : ''}
            <span>
              {t('assetTransfers.result.affected', { affected: entry.affected })}
            </span>
          </Fragment>
        ))}
      </Fragment>
    );
  };

  const pendingColumns = [
    {
      title: t('assetTransfers.field.from'),
      dataIndex: 'fromUserId',
      render: (id: number) => userName(id),
    },
    {
      title: t('assetTransfers.field.to'),
      dataIndex: 'toUserId',
      render: (id: number) => userName(id),
    },
    {
      title: t('assetTransfers.field.items'),
      render: (_: unknown, report: AssetTransferReport) => (
        <ItemDetailList items={report.items} />
      ),
    },
    {
      title: t('assetTransfers.field.createdAt'),
      dataIndex: 'createdAt',
      render: (value: string) => formatDateTime(value),
    },
    {
      title: '',
      render: (_: unknown, report: AssetTransferReport) => (
        <Space orientation="vertical">
          <Popconfirm
            title={t('assetTransfers.confirm.popconfirm')}
            onConfirm={() => handleConfirm(report)}
          >
            <Button type="link" size="small">
              {t('assetTransfers.action.confirm')}
            </Button>
          </Popconfirm>
          <Popconfirm
            title={t('assetTransfers.reject.popconfirm')}
            onConfirm={() => handleReject(report)}
          >
            <Button type="link" size="small" danger>
              {t('assetTransfers.action.reject')}
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const recordColumns = [
    {
      title: t('assetTransfers.field.status'),
      dataIndex: 'status',
      render: (status: string) => statusTag(status),
    },
    {
      title: t('assetTransfers.field.initiator'),
      dataIndex: 'initiatorId',
      render: (id: number) => userName(id),
    },
    {
      title: t('assetTransfers.field.from'),
      dataIndex: 'fromUserId',
      render: (id: number) => userName(id),
    },
    {
      title: t('assetTransfers.field.to'),
      dataIndex: 'toUserId',
      render: (id: number) => userName(id),
    },
    {
      title: t('assetTransfers.field.items'),
      render: (_: unknown, report: AssetTransferReport) => (
        <ItemDetailList items={report.items} />
      ),
    },
    {
      title: t('assetTransfers.field.result'),
      render: (_: unknown, report: AssetTransferReport) => resultSummary(report),
    },
    {
      title: t('assetTransfers.field.createdAt'),
      dataIndex: 'createdAt',
      render: (value: string) => formatDateTime(value),
    },
    {
      title: '',
      render: (_: unknown, report: AssetTransferReport) =>
        report.status === 'pending_confirmation' && canCancel(report) ? (
          <Popconfirm
            title={t('assetTransfers.cancel.popconfirm')}
            onConfirm={() => handleCancel(report)}
          >
            <Button type="link" size="small" danger>
              {t('assetTransfers.action.cancel')}
            </Button>
          </Popconfirm>
        ) : (
          ''
        ),
    },
  ];

  const tabs = [
    {
      key: 'pending' as TabKey,
      label: t('assetTransfers.tab.pending'),
      children: (
        <Table
          rowKey="id"
          loading={loading}
          columns={pendingColumns}
          dataSource={pending}
          locale={{ emptyText: t('assetTransfers.empty.pending') }}
          pagination={false}
        />
      ),
    },
    {
      key: 'records' as TabKey,
      label: t('assetTransfers.tab.records'),
      children: (
        <Table
          rowKey="id"
          loading={loading}
          columns={recordColumns}
          dataSource={records}
          locale={{ emptyText: t('assetTransfers.empty.records') }}
          pagination={false}
        />
      ),
    },
  ];

  return (
    <PageCanvas>
      <PageHeader
        title={t('assetTransfers.title')}
        description={t('assetTransfers.subtitle')}
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={() => void loadAll()}>
              {t('assetTransfers.action.refresh')}
            </Button>
            <Button type="primary" onClick={() => setModalOpen(true)}>
              {t('assetTransfers.action.create')}
            </Button>
          </Space>
        }
      />

      {loadError ? (
        <StateError error={loadError} onRetry={() => void loadAll()} />
      ) : (
        <Tabs activeKey={activeTab} onChange={(key) => setActiveTab(key as TabKey)} items={tabs} />
      )}

      <TransferInitiateModal
        open={modalOpen}
        currentUserId={me?.id}
        userNames={userNames}
        onClose={() => setModalOpen(false)}
        onCreated={() => void loadAll()}
      />
    </PageCanvas>
  );
}
