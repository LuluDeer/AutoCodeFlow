/**
 * W7-6：员工建议与问题反馈箱面板（列表 + 筛选 + 统计 + 投票 + 新建/编辑/详情抽屉）。
 *
 * 数据来自 `/api/user-feedback`：列表对所有登录用户可见；匿名条目的提交人与
 * 联系方式由后端按当前用户裁剪；写权限（canEdit）同样由后端计算。所有文案
 * 走 i18n（unit `userFeedback`）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Button,
  Empty,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { LikeOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import { isAdminUser, useAuthStore } from '../../store/auth';
import {
  deleteUserFeedback,
  getUserFeedback,
  getUserFeedbackStats,
  listUserFeedback,
  voteUserFeedback,
} from '../../api/userFeedback';
import UserFeedbackDetailDrawer from './UserFeedbackDetailDrawer';
import UserFeedbackEditorDrawer from './UserFeedbackEditorDrawer';
import { categoryColor, priorityColor, statusColor } from './meta';
import {
  USER_FEEDBACK_CATEGORIES,
  USER_FEEDBACK_STATUSES,
  type UserFeedback,
  type UserFeedbackCategory,
  type UserFeedbackStats,
  type UserFeedbackStatus,
  type UserFeedbackVoteResult,
} from './types';

type StatusFilter = UserFeedbackStatus | 'all';
type CategoryFilter = UserFeedbackCategory | 'all';
type SortOption = 'recent' | 'votes';

export default function UserFeedbackPanel() {
  const { t } = useTranslation();
  const currentUser = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(currentUser);

  const [rows, setRows] = useState<UserFeedback[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [status, setStatus] = useState<UserFeedbackStatus | undefined>(undefined);
  const [category, setCategory] = useState<UserFeedbackCategory | undefined>(undefined);
  const [sort, setSort] = useState<SortOption>('recent');
  const [mine, setMine] = useState(false);
  const [stats, setStats] = useState<UserFeedbackStats | null>(null);

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<UserFeedback | null>(null);
  const [detail, setDetail] = useState<UserFeedback | null>(null);
  const [votingId, setVotingId] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const [data, statsData] = await Promise.all([
          listUserFeedback(
            { page, pageSize, status, category, mine, sort },
            signal,
          ),
          getUserFeedbackStats(signal),
        ]);
        if (signal?.aborted) return;
        setRows(data.items);
        setTotal(data.total);
        setStats(statsData);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [page, pageSize, status, category, mine, sort],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openCreate = useCallback(() => {
    setEditing(null);
    setEditorOpen(true);
  }, []);

  const openEdit = useCallback((record: UserFeedback) => {
    setDetail(null);
    setEditing(record);
    setEditorOpen(true);
  }, []);

  const openDetail = useCallback(async (record: UserFeedback) => {
    setDetail(record);
    try {
      const fresh = await getUserFeedback(record.id);
      setDetail((current) =>
        current && current.id === fresh.id ? fresh : current,
      );
    } catch (error: unknown) {
      showApiError(error);
    }
  }, []);

  const handleVote = useCallback(
    async (record: UserFeedback) => {
      setVotingId(record.id);
      try {
        const result = await voteUserFeedback(record.id);
        setRows((prev) =>
          prev.map((row) =>
            row.id === record.id
              ? { ...row, voted: result.voted, voteCount: result.voteCount }
              : row,
          ),
        );
        setDetail((prev) =>
          prev && prev.id === record.id
            ? { ...prev, voted: result.voted, voteCount: result.voteCount }
            : prev,
        );
      } catch (error: unknown) {
        showApiError(error, t('userFeedback.voteFailed'));
      } finally {
        setVotingId(null);
      }
    },
    [t],
  );

  const handleDetailVoted = useCallback(
    (id: string, result: UserFeedbackVoteResult) => {
      setRows((prev) =>
        prev.map((row) =>
          row.id === id
            ? { ...row, voted: result.voted, voteCount: result.voteCount }
            : row,
        ),
      );
      setDetail((prev) =>
        prev && prev.id === id
          ? { ...prev, voted: result.voted, voteCount: result.voteCount }
          : prev,
      );
    },
    [],
  );

  const handleDelete = useCallback(
    async (record: UserFeedback) => {
      try {
        await deleteUserFeedback(record.id);
        message.success(t('userFeedback.deleteSuccess'));
        setDetail((prev) => (prev && prev.id === record.id ? null : prev));
        setEditorOpen(false);
        setEditing(null);
        await load();
      } catch (error: unknown) {
        showApiError(error);
      }
    },
    [load, t],
  );

  const handleSaved = useCallback(
    (saved: UserFeedback) => {
      setEditorOpen(false);
      setEditing(null);
      setDetail((prev) => (prev && prev.id === saved.id ? saved : prev));
      void load();
    },
    [load],
  );

  const handleTriaged = useCallback(
    (updated: UserFeedback) => {
      setDetail(updated);
      setRows((prev) =>
        prev.map((row) => (row.id === updated.id ? updated : row)),
      );
      void load();
    },
    [load],
  );

  const columns = useMemo<ColumnsType<UserFeedback>>(
    () => [
      {
        title: t('userFeedback.column.votes'),
        dataIndex: 'voteCount',
        width: 100,
        render: (_: unknown, record: UserFeedback) => (
          <Button
            size="small"
            type={record.voted ? 'primary' : 'default'}
            icon={<LikeOutlined />}
            loading={votingId === record.id}
            onClick={() => void handleVote(record)}
            aria-label={t(
              record.voted
                ? 'userFeedback.votedLabel'
                : 'userFeedback.voteLabel',
            )}
            title={t(
              record.voted
                ? 'userFeedback.votedLabel'
                : 'userFeedback.voteLabel',
            )}
          >
            {record.voteCount}
          </Button>
        ),
      },
      {
        title: t('userFeedback.column.title'),
        dataIndex: 'title',
        ellipsis: true,
        render: (value: string, record: UserFeedback) => (
          <Space size={6} wrap>
            <Typography.Link onClick={() => void openDetail(record)}>
              {value}
            </Typography.Link>
            {record.anonymous ? (
              <Tag>{t('userFeedback.anonymousLabel')}</Tag>
            ) : null}
          </Space>
        ),
      },
      {
        title: t('userFeedback.column.category'),
        dataIndex: 'category',
        width: 120,
        render: (value: UserFeedbackCategory) => (
          <Tag color={categoryColor(value)}>
            {t(`userFeedback.category.${value}`)}
          </Tag>
        ),
      },
      {
        title: t('userFeedback.column.status'),
        dataIndex: 'status',
        width: 120,
        render: (value: UserFeedbackStatus) => (
          <Tag color={statusColor(value)}>
            {t(`userFeedback.status.${value}`)}
          </Tag>
        ),
      },
      {
        title: t('userFeedback.column.priority'),
        dataIndex: 'priority',
        width: 100,
        render: (value: UserFeedback['priority']) => (
          <Tag color={priorityColor(value)}>
            {t(`userFeedback.priority.${value}`)}
          </Tag>
        ),
      },
      {
        title: t('userFeedback.column.creator'),
        dataIndex: 'createdByUserId',
        width: 120,
        render: (value: string | null) =>
          value ? '#' + value : t('userFeedback.anonymousLabel'),
      },
      {
        title: t('userFeedback.column.createdAt'),
        dataIndex: 'createdAt',
        width: 180,
        render: (value: string) => formatDateTime(value),
      },
      {
        title: t('userFeedback.column.actions'),
        key: 'actions',
        width: 220,
        render: (_: unknown, record: UserFeedback) => (
          <Space size="small" wrap>
            <Button size="small" onClick={() => void openDetail(record)}>
              {t('userFeedback.detailLabel')}
            </Button>
            {record.canEdit ? (
              <Button size="small" onClick={() => openEdit(record)}>
                {t('userFeedback.editLabel')}
              </Button>
            ) : null}
            {record.canEdit ? (
              <Popconfirm
                title={t('userFeedback.deleteConfirm')}
                okText={t('userFeedback.deleteLabel')}
                cancelText={t('userFeedback.cancelLabel')}
                onConfirm={() => void handleDelete(record)}
              >
                <Button size="small" danger>
                  {t('userFeedback.deleteLabel')}
                </Button>
              </Popconfirm>
            ) : null}
          </Space>
        ),
      },
    ],
    [t, votingId, handleVote, openDetail, openEdit, handleDelete],
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      {stats ? (
        <Space orientation="vertical" size="small" style={{ width: '100%' }}>
          <Space wrap size="small">
            <Typography.Text strong>{t('userFeedback.stats.title')}</Typography.Text>
            <Typography.Text type="secondary">
              {t('userFeedback.stats.total', { total: stats.total })}
            </Typography.Text>
          </Space>
          <Space wrap size="small">
            <Typography.Text type="secondary">
              {t('userFeedback.stats.byStatus')}
            </Typography.Text>
            {USER_FEEDBACK_STATUSES.map((value) => (
              <Tag key={value} color={statusColor(value)}>
                {t(`userFeedback.status.${value}`)}: {stats.byStatus[value] ?? 0}
              </Tag>
            ))}
          </Space>
          <Space wrap size="small">
            <Typography.Text type="secondary">
              {t('userFeedback.stats.byCategory')}
            </Typography.Text>
            {USER_FEEDBACK_CATEGORIES.map((value) => (
              <Tag key={value} color={categoryColor(value)}>
                {t(`userFeedback.category.${value}`)}: {stats.byCategory[value] ?? 0}
              </Tag>
            ))}
          </Space>
        </Space>
      ) : null}

      <Space wrap size="middle">
        <Select<StatusFilter>
          value={status ?? 'all'}
          onChange={(value) => {
            setStatus(value === 'all' ? undefined : value);
            setPage(1);
          }}
          aria-label={t('userFeedback.filter.status')}
          style={{ minWidth: 150 }}
          options={[
            { value: 'all', label: t('userFeedback.filter.allStatus') },
            ...USER_FEEDBACK_STATUSES.map((value) => ({
              value,
              label: t(`userFeedback.status.${value}`),
            })),
          ]}
        />
        <Select<CategoryFilter>
          value={category ?? 'all'}
          onChange={(value) => {
            setCategory(value === 'all' ? undefined : value);
            setPage(1);
          }}
          aria-label={t('userFeedback.filter.category')}
          style={{ minWidth: 150 }}
          options={[
            { value: 'all', label: t('userFeedback.filter.allCategory') },
            ...USER_FEEDBACK_CATEGORIES.map((value) => ({
              value,
              label: t(`userFeedback.category.${value}`),
            })),
          ]}
        />
        <Select<SortOption>
          value={sort}
          onChange={(value) => {
            setSort(value);
            setPage(1);
          }}
          aria-label={t('userFeedback.filter.sort')}
          style={{ minWidth: 150 }}
          options={[
            { value: 'recent', label: t('userFeedback.filter.sortRecent') },
            { value: 'votes', label: t('userFeedback.filter.sortVotes') },
          ]}
        />
        <Space size="small">
          <Switch
            checked={mine}
            onChange={(checked) => {
              setMine(checked);
              setPage(1);
            }}
            aria-label={t('userFeedback.filter.mine')}
          />
          <Typography.Text>{t('userFeedback.filter.mine')}</Typography.Text>
        </Space>
        <Button icon={<ReloadOutlined />} onClick={() => void load()}>
          {t('userFeedback.refreshLabel')}
        </Button>
        <Button type="primary" onClick={openCreate}>
          {t('userFeedback.createLabel')}
        </Button>
      </Space>

      {loadError ? (
        <StateError error={loadError} onRetry={() => void load()} />
      ) : (
        <Table<UserFeedback>
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          scroll={{ x: 1100 }}
          locale={{ emptyText: <Empty description={t('userFeedback.empty')} /> }}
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

      <UserFeedbackEditorDrawer
        open={editorOpen}
        feedback={editing}
        onClose={() => {
          setEditorOpen(false);
          setEditing(null);
        }}
        onSaved={handleSaved}
      />

      <UserFeedbackDetailDrawer
        open={detail !== null}
        feedback={detail}
        isAdmin={isAdmin}
        onClose={() => setDetail(null)}
        onEdit={openEdit}
        onDelete={(record) => void handleDelete(record)}
        onVoted={handleDetailVoted}
        onTriaged={handleTriaged}
      />
    </Space>
  );
}
