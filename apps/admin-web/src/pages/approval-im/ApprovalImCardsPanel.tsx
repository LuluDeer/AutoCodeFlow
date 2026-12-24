import { useCallback, useEffect, useState } from 'react';
import { Button, Space, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { listCards } from './api';
import StateError from '../../components/StateError';
import { formatDateTime } from '../../utils/timeFormat';
import { CardSendModal } from './CardSendModal';
import type { ApprovalImCard, ApprovalSource, CardChannel } from './types';

/**
 * IM 审批卡片面板（ADMIN-only，挂载由 lead 统一接入审批中心列表）。
 *
 * 展示卡片投递记录；支持为指定审批单推送交互卡片。传入 `source` / `sourceId`
 * 时表单预填并锁定，便于从审批中心行内一键触发。
 */
export default function ApprovalImCardsPanel({
  source,
  sourceId,
}: {
  source?: ApprovalSource;
  sourceId?: string;
} = {}) {
  const { t } = useTranslation();
  const [cards, setCards] = useState<ApprovalImCard[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setCards(await listCards());
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const columns: ColumnsType<ApprovalImCard> = [
    {
      title: t('approvalIm.panel.column.source'),
      dataIndex: 'source',
      width: 170,
      render: (v: ApprovalImCard['source']) => t(`approvalIm.source.${v}`),
    },
    { title: t('approvalIm.panel.column.approvalId'), dataIndex: 'approvalId', ellipsis: true },
    {
      title: t('approvalIm.panel.column.channel'),
      dataIndex: 'channel',
      width: 110,
      render: (v: CardChannel) => t(`approvalIm.channel.${v}`),
    },
    {
      title: t('approvalIm.panel.column.recipient'),
      dataIndex: 'recipient',
      width: 150,
      render: (v: string | null) => v ?? '—',
    },
    {
      title: t('approvalIm.panel.column.status'),
      dataIndex: 'status',
      width: 110,
      render: (v: ApprovalImCard['status']) => (
        <Tag>{t(`approvalIm.status.${v}`)}</Tag>
      ),
    },
    {
      title: t('approvalIm.panel.column.decision'),
      dataIndex: 'decisionReason',
      ellipsis: true,
      render: (v: string | null) => v ?? '—',
    },
    {
      title: t('approvalIm.panel.column.expiresAt'),
      dataIndex: 'expiresAt',
      width: 170,
      render: (v: string | null) => (v ? formatDateTime(v) : '—'),
    },
    {
      title: t('approvalIm.panel.column.createdAt'),
      dataIndex: 'createdAt',
      width: 170,
      render: (v: string) => formatDateTime(v),
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => setModalOpen(true)}
        >
          {t('approvalIm.panel.send')}
        </Button>
      </Space>
      {error ? (
        <StateError error={error} onRetry={() => void load()} />
      ) : (
        <Table<ApprovalImCard>
          size="small"
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={cards}
          pagination={false}
        />
      )}
      <CardSendModal
        open={modalOpen}
        source={source}
        sourceId={sourceId}
        onClose={() => setModalOpen(false)}
        onSent={() => void load()}
      />
    </Space>
  );
}
