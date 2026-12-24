/**
 * W7-1 公司公告与已读回执页面（薄页面壳 + 列表 / 筛选 / 动作编排）。
 *
 * 数据只来自 `/api/announcements`（后端按当前 JWT 用户过滤可见面）；普通用户
 * 只能看到已发布、未过期且受众匹配的公告，ADMIN 可切「查看全部」查看草稿 /
 * 归档并执行新建 / 编辑 / 发布 / 归档 / 删除。所有文案走 i18n（unit `announcements`）。
 *
 * 路由 `/announcements` 由 lead 收口时注册。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Button,
  Empty,
  Input,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { PageCanvas } from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import {
  archiveAnnouncement,
  deleteAnnouncement,
  getAnnouncement,
  listAnnouncements,
  markAnnouncementRead,
  publishAnnouncement,
  unreadCount as fetchUnreadCount,
} from '../../api/announcements';
import AnnouncementDetailDrawer from './AnnouncementDetailDrawer';
import AnnouncementEditor from './AnnouncementEditor';
import type {
  Announcement,
  AnnouncementPriority,
  AnnouncementStatus,
} from './types';

const STATUS_COLOR: Record<AnnouncementStatus, string> = {
  draft: 'gold',
  published: 'green',
  archived: 'default',
};

const PRIORITY_COLOR: Record<AnnouncementPriority, string> = {
  normal: 'default',
  important: 'orange',
  urgent: 'red',
};

export default function AnnouncementsPage() {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const admin = isAdminUser(user);

  const [rows, setRows] = useState<Announcement[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [status, setStatus] = useState<AnnouncementStatus | undefined>(
    undefined,
  );
  const [categoryInput, setCategoryInput] = useState('');
  const [category, setCategory] = useState<string | undefined>(undefined);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [scopeAll, setScopeAll] = useState(false);
  const [unread, setUnread] = useState(0);

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [detail, setDetail] = useState<Announcement | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<unknown>(null);
  const detailSeq = useRef(0);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<Announcement | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const data = await listAnnouncements(
          {
            page,
            pageSize,
            status,
            category,
            pinned: pinnedOnly ? true : undefined,
            scope: admin && scopeAll ? 'all' : undefined,
          },
          signal,
        );
        setRows(data.items);
        setTotal(data.total);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [page, pageSize, status, category, pinnedOnly, admin, scopeAll],
  );

  const refreshUnread = useCallback(async () => {
    try {
      const result = await fetchUnreadCount();
      setUnread(result.count);
    } catch {
      // 未读数是非阻断信息，失败不弹错也不覆盖列表错误态。
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    void refreshUnread();
  }, [refreshUnread]);

  const statusOptions = useMemo(() => {
    const values: AnnouncementStatus[] = admin
      ? ['draft', 'published', 'archived']
      : ['published'];
    return [
      { value: 'all' as const, label: t('announcements.filter.allStatus') },
      ...values.map((value) => ({
        value,
        label: t(`announcements.status.${value}`),
      })),
    ];
  }, [admin, t]);

  const openDetail = useCallback(async (record: Announcement) => {
    const seq = ++detailSeq.current;
    setDetail(record);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const fresh = await getAnnouncement(record.id);
      if (detailSeq.current === seq) setDetail(fresh);
    } catch (error: unknown) {
      if (detailSeq.current === seq) setDetailError(error);
    } finally {
      if (detailSeq.current === seq) setDetailLoading(false);
    }
  }, []);

  const closeDetail = useCallback(() => {
    detailSeq.current += 1;
    setDetail(null);
    setDetailError(null);
    setDetailLoading(false);
  }, []);

  const retryDetail = useCallback(() => {
    if (detail) void openDetail(detail);
  }, [detail, openDetail]);

  const openCreate = useCallback(() => {
    setEditing(null);
    setEditorOpen(true);
  }, []);

  const openEdit = useCallback((record: Announcement) => {
    setEditing(record);
    setEditorOpen(true);
  }, []);

  const closeEditor = useCallback(() => {
    setEditorOpen(false);
    setEditing(null);
  }, []);

  const handleSaved = useCallback(() => {
    const editedId = editing?.id;
    setEditorOpen(false);
    setEditing(null);
    void load();
    void refreshUnread();
    if (editedId && detail && detail.id === editedId) {
      void getAnnouncement(editedId)
        .then((fresh) => setDetail(fresh))
        .catch(() => undefined);
    }
  }, [editing, detail, load, refreshUnread]);

  const handleMarkRead = useCallback(
    async (record: Announcement) => {
      try {
        await markAnnouncementRead(record.id);
        message.success(t('announcements.markReadSuccess'));
        setDetail((prev) =>
          prev && prev.id === record.id ? { ...prev, read: true } : prev,
        );
        await load();
        void refreshUnread();
      } catch (error: unknown) {
        showApiError(error, t('announcements.markReadFailed'));
      }
    },
    [load, refreshUnread, t],
  );

  const handlePublish = useCallback(
    async (record: Announcement) => {
      try {
        const updated = await publishAnnouncement(record.id);
        message.success(t('announcements.publishSuccess'));
        setDetail((prev) => (prev && prev.id === updated.id ? updated : prev));
        await load();
        void refreshUnread();
      } catch (error: unknown) {
        showApiError(error, t('announcements.publishFailed'));
      }
    },
    [load, refreshUnread, t],
  );

  const handleArchive = useCallback(
    async (record: Announcement) => {
      try {
        const updated = await archiveAnnouncement(record.id);
        message.success(t('announcements.archiveSuccess'));
        setDetail((prev) => (prev && prev.id === updated.id ? updated : prev));
        await load();
        void refreshUnread();
      } catch (error: unknown) {
        showApiError(error, t('announcements.archiveFailed'));
      }
    },
    [load, refreshUnread, t],
  );

  const handleDelete = useCallback(
    async (record: Announcement) => {
      try {
        await deleteAnnouncement(record.id);
        message.success(t('announcements.deleteSuccess'));
        setDetail((prev) => (prev && prev.id === record.id ? null : prev));
        await load();
        void refreshUnread();
      } catch (error: unknown) {
        showApiError(error, t('announcements.deleteFailed'));
      }
    },
    [load, refreshUnread, t],
  );

  const columns = useMemo<ColumnsType<Announcement>>(
    () => [
      {
        title: t('announcements.column.title'),
        dataIndex: 'title',
        width: 300,
        render: (_: unknown, record: Announcement) => (
          <Space size="small" wrap>
            <Button
              type="link"
              style={{
                padding: 0,
                height: 'auto',
                whiteSpace: 'normal',
                textAlign: 'left',
              }}
              onClick={() => void openDetail(record)}
            >
              {record.title}
            </Button>
            {record.pinned ? (
              <Tag color="blue">{t('announcements.pinnedBadge')}</Tag>
            ) : null}
            {record.status === 'published' && !record.read ? (
              <Tag color="red">{t('announcements.unreadBadge')}</Tag>
            ) : null}
          </Space>
        ),
      },
      {
        title: t('announcements.column.status'),
        dataIndex: 'status',
        width: 110,
        render: (value: AnnouncementStatus) => (
          <Tag color={STATUS_COLOR[value] ?? 'default'}>
            {t(`announcements.status.${value}`)}
          </Tag>
        ),
      },
      {
        title: t('announcements.column.priority'),
        dataIndex: 'priority',
        width: 110,
        render: (value: AnnouncementPriority) => (
          <Tag color={PRIORITY_COLOR[value] ?? 'default'}>
            {t(`announcements.priority.${value}`)}
          </Tag>
        ),
      },
      {
        title: t('announcements.column.category'),
        dataIndex: 'category',
        width: 130,
        render: (value: string | null) => value ?? '—',
      },
      {
        title: t('announcements.column.publishedAt'),
        dataIndex: 'publishedAt',
        width: 180,
        render: (value: string | null) =>
          value ? formatDateTime(value) : '—',
      },
      {
        title: t('announcements.column.readState'),
        dataIndex: 'read',
        width: 110,
        render: (_: unknown, record: Announcement) =>
          record.status === 'published' ? (
            <Tag color={record.read ? 'green' : 'red'}>
              {t(
                record.read
                  ? 'announcements.readBadge'
                  : 'announcements.unreadBadge',
              )}
            </Tag>
          ) : (
            '—'
          ),
      },
      {
        title: t('announcements.column.actions'),
        key: 'actions',
        width: 380,
        render: (_: unknown, record: Announcement) => (
          <Space size="small" wrap>
            <Button size="small" onClick={() => void openDetail(record)}>
              {t('announcements.detailTitle')}
            </Button>
            {record.status === 'published' && !record.read ? (
              <Button
                size="small"
                type="primary"
                onClick={() => void handleMarkRead(record)}
              >
                {t('announcements.markReadLabel')}
              </Button>
            ) : null}
            {admin && record.status !== 'archived' ? (
              <Button size="small" onClick={() => openEdit(record)}>
                {t('announcements.editLabel')}
              </Button>
            ) : null}
            {admin && record.status === 'draft' ? (
              <Popconfirm
                title={t('announcements.publishConfirm')}
                okText={t('announcements.publishLabel')}
                cancelText={t('announcements.cancelLabel')}
                onConfirm={() => void handlePublish(record)}
              >
                <Button size="small">
                  {t('announcements.publishLabel')}
                </Button>
              </Popconfirm>
            ) : null}
            {admin && record.status !== 'archived' ? (
              <Popconfirm
                title={t('announcements.archiveConfirm')}
                okText={t('announcements.archiveLabel')}
                cancelText={t('announcements.cancelLabel')}
                onConfirm={() => void handleArchive(record)}
              >
                <Button size="small">
                  {t('announcements.archiveLabel')}
                </Button>
              </Popconfirm>
            ) : null}
            {admin ? (
              <Popconfirm
                title={t('announcements.deleteConfirm')}
                okText={t('announcements.deleteLabel')}
                cancelText={t('announcements.cancelLabel')}
                onConfirm={() => void handleDelete(record)}
              >
                <Button size="small" danger>
                  {t('announcements.deleteLabel')}
                </Button>
              </Popconfirm>
            ) : null}
          </Space>
        ),
      },
    ],
    [
      t,
      admin,
      openDetail,
      openEdit,
      handleMarkRead,
      handlePublish,
      handleArchive,
      handleDelete,
    ],
  );

  return (
    <PageCanvas testId="announcements-page">
      <PageHeader
        title={t('announcements.title')}
        description={t('announcements.description')}
      />

      <Space wrap size="middle">
        <Select<AnnouncementStatus | 'all'>
          value={status ?? 'all'}
          onChange={(value) => {
            setStatus(value === 'all' ? undefined : value);
            setPage(1);
          }}
          options={statusOptions}
          style={{ minWidth: 150 }}
          aria-label={t('announcements.filter.status')}
        />
        <Input.Search
          value={categoryInput}
          allowClear
          placeholder={t('announcements.filter.categoryPlaceholder')}
          onChange={(event) => {
            const value = event.target.value;
            setCategoryInput(value);
            if (!value.trim()) {
              setCategory(undefined);
              setPage(1);
            }
          }}
          onSearch={(value) => {
            setCategory(value.trim() || undefined);
            setPage(1);
          }}
          style={{ width: 220 }}
          aria-label={t('announcements.filter.categoryPlaceholder')}
        />
        <Space size="small">
          <Switch
            checked={pinnedOnly}
            onChange={(checked) => {
              setPinnedOnly(checked);
              setPage(1);
            }}
            aria-label={t('announcements.filter.pinnedOnly')}
          />
          <Typography.Text>
            {t('announcements.filter.pinnedOnly')}
          </Typography.Text>
        </Space>
        {admin ? (
          <Space size="small">
            <Switch
              checked={scopeAll}
              onChange={(checked) => {
                setScopeAll(checked);
                if (!checked && status && status !== 'published') {
                  setStatus(undefined);
                }
                setPage(1);
              }}
              aria-label={t('announcements.filter.scopeAll')}
            />
            <Typography.Text>
              {t('announcements.filter.scopeAll')}
            </Typography.Text>
          </Space>
        ) : null}
        <Tag color={unread > 0 ? 'red' : 'default'}>
          {t('announcements.unreadCount', { count: unread })}
        </Tag>
        <Button
          icon={<ReloadOutlined />}
          onClick={() => {
            void load();
            void refreshUnread();
          }}
        >
          {t('announcements.refreshLabel')}
        </Button>
        {admin ? (
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={openCreate}
          >
            {t('announcements.createLabel')}
          </Button>
        ) : null}
      </Space>

      {loadError ? (
        <StateError error={loadError} onRetry={() => void load()} />
      ) : (
        <Table<Announcement>
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          scroll={{ x: 1200 }}
          locale={{
            emptyText: <Empty description={t('announcements.empty')} />,
          }}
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

      <AnnouncementDetailDrawer
        open={detail !== null}
        announcement={detail}
        loading={detailLoading}
        error={detailError}
        admin={admin}
        onClose={closeDetail}
        onRetry={retryDetail}
        onMarkRead={(record) => void handleMarkRead(record)}
        onEdit={openEdit}
        onPublish={(record) => void handlePublish(record)}
        onArchive={(record) => void handleArchive(record)}
        onDelete={(record) => void handleDelete(record)}
      />

      <AnnouncementEditor
        open={editorOpen}
        announcement={editing}
        onClose={closeEditor}
        onSaved={handleSaved}
      />
    </PageCanvas>
  );
}
