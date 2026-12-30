import { useCallback, useEffect, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import { Button, Empty, Space, Table, Tag, Typography } from 'antd';
import { EyeOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import { deleteKbShare, listKbShares, restoreKbShare, revokeKbShare } from '../../api/kbShares';
import KbShareCreateModal from './KbShareCreateModal';
import KbSharePreviewModal from './KbSharePreviewModal';
import KbShareTtlModal from './KbShareTtlModal';
import { shareStatusColor, shareStatusLabel } from './labels';
import type { KbShareItem } from './types';

const DEFAULT_PAGE_SIZE = 20;

export default function KbSharesPanel() {
  const { t } = useTranslation();
  const [rows, setRows] = useState<KbShareItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [ttlTarget, setTtlTarget] = useState<KbShareItem | null>(null);
  const [preview, setPreview] = useState<{ open: boolean; token: string | null }>({
    open: false,
    token: null,
  });
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const data = await listKbShares({ page, pageSize }, signal);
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
    [page, pageSize],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const runAction = async (
    record: KbShareItem,
    action: 'revoke' | 'restore' | 'delete',
  ) => {
    if (busyId) return;
    setBusyId(record.id);
    try {
      if (action === 'revoke') await revokeKbShare(record.id);
      else if (action === 'restore') await restoreKbShare(record.id);
      else await deleteKbShare(record.id);
      message.success(t('kbShares.actionSuccess'));
      await load();
    } catch (error: unknown) {
      showApiError(error, t('kbShares.actionFailed'));
    } finally {
      setBusyId(null);
    }
  };

  const renderActions = (record: KbShareItem) => {
    const busy = busyId === record.id;
    const items = [];
    if (record.status === 'active') {
      items.push(
        <Button
          key="ttl"
          size="small"
          disabled={busyId !== null}
          data-testid={`kb-share-ttl-${record.id}`}
          onClick={() => setTtlTarget(record)}
        >
          {t('kbShares.action.ttl')}
        </Button>,
      );
      items.push(
        <Button
          key="revoke"
          size="small"
          danger
          loading={busy}
          data-testid={`kb-share-revoke-${record.id}`}
          onClick={(event) => {
            void dangerPopconfirm({
              title: t('kbShares.revokeConfirm'),
              event,
            }).then((confirmed) => {
              if (confirmed) void runAction(record, 'revoke');
            });
          }}
        >
          {t('kbShares.action.revoke')}
        </Button>,
      );
    }
    if (record.status === 'revoked') {
      items.push(
        <Button
          key="restore"
          size="small"
          type="primary"
          ghost
          loading={busy}
          data-testid={`kb-share-restore-${record.id}`}
          onClick={() => void runAction(record, 'restore')}
        >
          {t('kbShares.action.restore')}
        </Button>,
      );
    }
    items.push(
      <Button
        key="delete"
        size="small"
        danger
        type="link"
        loading={busy}
        onClick={(event) => {
          void dangerPopconfirm({
            title: t('kbShares.deleteConfirm'),
            event,
            noDefaultButton: true,
          }).then((confirmed) => {
            if (confirmed) void runAction(record, 'delete');
          });
        }}
      >
        {t('kbShares.action.delete')}
      </Button>,
    );
    return <Space size={4} wrap>{items}</Space>;
  };

  const columns: ColumnsType<KbShareItem> = [
    {
      title: t('kbShares.columns.title'),
      dataIndex: 'titleSnapshot',
      ellipsis: true,
    },
    {
      title: t('kbShares.columns.docId'),
      dataIndex: 'docId',
      ellipsis: true,
      width: 180,
    },
    {
      title: t('kbShares.columns.ttl'),
      dataIndex: 'ttlDays',
      width: 110,
    },
    {
      title: t('kbShares.columns.expiresAt'),
      dataIndex: 'expiresAt',
      render: (v: string) => formatDateTime(v),
      width: 180,
    },
    {
      title: t('kbShares.columns.status'),
      dataIndex: 'status',
      render: (v: KbShareItem['status']) => (
        <Tag color={shareStatusColor(v)}>{shareStatusLabel(t, v)}</Tag>
      ),
      width: 110,
    },
    {
      title: t('kbShares.columns.createdAt'),
      dataIndex: 'createdAt',
      render: (v: string) => formatDateTime(v),
      width: 180,
    },
    {
      title: t('kbShares.columns.actions'),
      key: 'actions',
      render: (_, record) => renderActions(record),
    },
  ];

  return (
    <div>
      <Space style={{ marginBottom: 16 }} wrap>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => setCreateOpen(true)}
          data-testid="kb-share-create-btn"
        >
          {t('kbShares.action.create')}
        </Button>
        <Button
          icon={<EyeOutlined />}
          onClick={() => setPreview({ open: true, token: null })}
          data-testid="kb-share-open-preview-btn"
        >
          {t('kbShares.preview.title')}
        </Button>
        <Button icon={<ReloadOutlined />} onClick={() => void load()}>
          {t('kbShares.refresh')}
        </Button>
      </Space>
      {loadError ? (
        <StateError
          error={loadError}
          title={t('kbShares.loadFailed')}
          onRetry={() => void load()}
        />
      ) : (
        <Table<KbShareItem>
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={rows}
          scroll={{ x: 1200 }}
          locale={{
            emptyText: <Empty description={<Typography.Text>{t('kbShares.empty')}</Typography.Text>} />,
          }}
          pagination={{
            current: page,
            pageSize,
            total,
            onChange: (nextPage, nextSize) => {
              setPage(nextPage);
              setPageSize(nextSize);
            },
          }}
        />
      )}
      <KbShareCreateModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => void load()}
        onPreview={(token) => {
          setCreateOpen(false);
          setPreview({ open: true, token });
        }}
      />
      <KbShareTtlModal
        record={ttlTarget}
        onClose={() => setTtlTarget(null)}
        onUpdated={() => void load()}
      />
      <KbSharePreviewModal
        open={preview.open}
        initialToken={preview.token}
        onClose={() => setPreview({ open: false, token: null })}
      />
    </div>
  );
}
