/**
 * W6-8 知识库文档复审面板。
 *
 * 数据只来自 `/api/kb-doc-reviews`：统计卡（管理员）、状态 / 逾期 / 本人 / 负责人
 * 过滤、复审与延后操作、管理员批量补建缺失记录。归属由后端按当前用户隔离，
 * 前端不接收 / 不传递用于越权的用户标识（负责人过滤仅管理员生效）。
 *
 * ALLOW: 统计卡 + 过滤器 + 复审/延后操作 + 补建入口与两个弹窗集中在同一面板，拆分属独立重构任务。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Card,
  Col,
  DatePicker,
  Form,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Space,
  Statistic,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import dayjs, { type Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import {
  ensureDocReviews,
  getDocReviewStats,
  listDocReviews,
  reviewDocReview,
  snoozeDocReview,
  updateDocReview,
} from '../../api/docReview';
import { STATUS_COLOR, STATUS_LABEL_KEYS } from './labels';
import {
  DOC_REVIEW_STATUSES,
  type DocReviewStats,
  type DocReviewStatus,
  type DocReviewView,
} from './types';

const PAGE_SIZE = 20;

interface EditFormValues {
  dueAt?: Dayjs | null;
  ownerUserId?: string;
  notes?: string;
}

interface SnoozeFormValues {
  days: number;
}

export default function DocReviewPanel() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const admin = isAdminUser(user);

  const [rows, setRows] = useState<DocReviewView[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [stats, setStats] = useState<DocReviewStats | null>(null);
  const [ensuring, setEnsuring] = useState(false);

  const [status, setStatus] = useState<DocReviewStatus | undefined>();
  const [overdue, setOverdue] = useState(false);
  const [mine, setMine] = useState(false);
  const [ownerInput, setOwnerInput] = useState('');

  const [snoozeTarget, setSnoozeTarget] = useState<DocReviewView | null>(null);
  const [editTarget, setEditTarget] = useState<DocReviewView | null>(null);
  const [saving, setSaving] = useState(false);

  const [editForm] = Form.useForm<EditFormValues>();
  const [snoozeForm] = Form.useForm<SnoozeFormValues>();

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const ownerUserId = admin && ownerInput.trim() ? ownerInput.trim() : undefined;
        const data = await listDocReviews(
          {
            status,
            overdue: overdue || undefined,
            mine: mine || undefined,
            ownerUserId,
            page,
            pageSize: PAGE_SIZE,
          },
          signal,
        );
        setRows(data.items);
        setTotal(data.total);
      } catch (error: unknown) {
        if (signal?.aborted) return;
        setLoadError(error);
        showApiError(error, t('docReview.loadFailed'));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [admin, ownerInput, status, overdue, mine, page, t],
  );

  const loadStats = useCallback(async (signal?: AbortSignal) => {
    if (!admin) return;
    try {
      const data = await getDocReviewStats(signal);
      setStats(data);
    } catch {
      // 统计卡失败不遮蔽列表：列表自身有错误态与重试。
      if (!signal?.aborted) setStats(null);
    }
  }, [admin]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    void loadStats(controller.signal);
    return () => controller.abort();
  }, [loadStats]);

  const refresh = useCallback(async () => {
    await Promise.all([load(), loadStats()]);
  }, [load, loadStats]);

  const handleEnsure = useCallback(async () => {
    setEnsuring(true);
    try {
      const res = await ensureDocReviews();
      message.success(
        t('docReview.ensureSuccess', { created: res.created, skipped: res.skipped }),
      );
      await refresh();
    } catch (error: unknown) {
      showApiError(error);
    } finally {
      setEnsuring(false);
    }
  }, [refresh, t]);

  const handleReview = useCallback(
    async (row: DocReviewView) => {
      try {
        await reviewDocReview(row.id);
        message.success(t('docReview.reviewSuccess'));
        await refresh();
      } catch (error: unknown) {
        showApiError(error);
      }
    },
    [refresh, t],
  );

  const openSnooze = useCallback(
    (row: DocReviewView) => {
      setSnoozeTarget(row);
      snoozeForm.setFieldsValue({ days: 7 });
    },
    [snoozeForm],
  );

  const submitSnooze = useCallback(async () => {
    if (!snoozeTarget) return;
    const values = await snoozeForm.validateFields();
    setSaving(true);
    try {
      await snoozeDocReview(snoozeTarget.id, values.days);
      message.success(t('docReview.snoozeSuccess'));
      setSnoozeTarget(null);
      await refresh();
    } catch (error: unknown) {
      showApiError(error);
    } finally {
      setSaving(false);
    }
  }, [refresh, snoozeForm, snoozeTarget, t]);

  const openEdit = useCallback(
    (row: DocReviewView) => {
      setEditTarget(row);
      editForm.setFieldsValue({
        dueAt: row.dueAt ? dayjs(row.dueAt) : null,
        ownerUserId: row.ownerUserId,
        notes: row.notes ?? '',
      });
    },
    [editForm],
  );

  const submitEdit = useCallback(async () => {
    if (!editTarget) return;
    const values = await editForm.validateFields();
    setSaving(true);
    try {
      await updateDocReview(editTarget.id, {
        dueAt: values.dueAt ? values.dueAt.toISOString() : undefined,
        ownerUserId: values.ownerUserId?.trim() || undefined,
        notes: values.notes ?? '',
      });
      message.success(t('docReview.updateSuccess'));
      setEditTarget(null);
      await refresh();
    } catch (error: unknown) {
      showApiError(error);
    } finally {
      setSaving(false);
    }
  }, [editForm, editTarget, refresh, t]);

  const columns: ColumnsType<DocReviewView> = [
    {
      title: t('docReview.column.doc'),
      dataIndex: 'docTitle',
      key: 'doc',
      render: (_: unknown, row) => (
        <Space orientation="vertical" size={0}>
          <span>{row.docTitle ?? t('docReview.docMissing')}</span>
          <Tooltip title={row.docId}>
            <span style={{ fontSize: 12, opacity: 0.65 }}>{row.docId.slice(0, 8)}</span>
          </Tooltip>
        </Space>
      ),
    },
    {
      title: t('docReview.column.owner'),
      dataIndex: 'ownerUserId',
      key: 'owner',
      render: (value: string) => `#${value}`,
    },
    {
      title: t('docReview.column.dueAt'),
      dataIndex: 'dueAt',
      key: 'dueAt',
      render: (value: string, row) => {
        const isOverdue = row.status === 'pending' && dayjs(value).isBefore(dayjs());
        return (
          <Space size={4}>
            <span>{formatDateTime(value)}</span>
            {isOverdue ? <Tag color="red">{t('docReview.overdueTag')}</Tag> : null}
          </Space>
        );
      },
    },
    {
      title: t('docReview.column.status'),
      dataIndex: 'status',
      key: 'status',
      render: (value: DocReviewStatus) => (
        <Tag color={STATUS_COLOR[value]}>{t(STATUS_LABEL_KEYS[value])}</Tag>
      ),
    },
    {
      title: t('docReview.column.lastReviewedAt'),
      dataIndex: 'lastReviewedAt',
      key: 'lastReviewedAt',
      render: (value: string | null) => (value ? formatDateTime(value) : '-'),
    },
    {
      title: t('docReview.column.notes'),
      dataIndex: 'notes',
      key: 'notes',
      ellipsis: true,
      render: (value: string | null) => value || '-',
    },
    {
      title: t('docReview.column.actions'),
      key: 'actions',
      render: (_: unknown, row) => (
        <Space size="small" wrap>
          <Button size="small" type="primary" onClick={() => void handleReview(row)}>
            {t('docReview.action.review')}
          </Button>
          <Button
            size="small"
            disabled={row.status === 'reviewed'}
            onClick={() => openSnooze(row)}
          >
            {t('docReview.action.snooze')}
          </Button>
          <Button size="small" onClick={() => openEdit(row)}>
            {t('docReview.action.edit')}
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      {admin ? (
        <Row gutter={[16, 16]}>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic title={t('docReview.stats.total')} value={stats?.total ?? 0} />
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic title={t('docReview.stats.due')} value={stats?.due ?? 0} />
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic
                title={t('docReview.stats.overdue')}
                value={stats?.overdue ?? 0}
                styles={
                  stats && stats.overdue > 0 ? { content: { color: '#cf1322' } } : undefined
                }
              />
            </Card>
          </Col>
          <Col xs={12} md={6}>
            <Card size="small">
              <Statistic title={t('docReview.stats.reviewed')} value={stats?.reviewed ?? 0} />
            </Card>
          </Col>
        </Row>
      ) : (
        <Typography.Text type="secondary">{t('docReview.stats.adminOnly')}</Typography.Text>
      )}

      <Space orientation="horizontal" size="middle" wrap>
        <Select<DocReviewStatus | 'all'>
          style={{ minWidth: 140 }}
          value={status ?? 'all'}
          onChange={(value) => {
            setStatus(value === 'all' ? undefined : value);
            setPage(1);
          }}
          options={[
            { value: 'all', label: t('docReview.filter.status.all') },
            ...DOC_REVIEW_STATUSES.map((item) => ({
              value: item,
              label: t(STATUS_LABEL_KEYS[item]),
            })),
          ]}
          aria-label={t('docReview.filter.status')}
        />
        <Space size="small">
          <span>{t('docReview.filter.overdue')}</span>
          <Switch
            checked={overdue}
            onChange={(checked) => {
              setOverdue(checked);
              setPage(1);
            }}
          />
        </Space>
        {admin ? (
          <Space size="small">
            <span>{t('docReview.filter.mine')}</span>
            <Switch
              checked={mine}
              onChange={(checked) => {
                setMine(checked);
                setPage(1);
              }}
            />
          </Space>
        ) : null}
        {admin ? (
          <Input
            style={{ width: 200 }}
            value={ownerInput}
            onChange={(e) => {
              setOwnerInput(e.target.value);
              setPage(1);
            }}
            placeholder={t('docReview.filter.ownerPlaceholder')}
            aria-label={t('docReview.filter.owner')}
            allowClear
          />
        ) : null}
        <Button onClick={() => void refresh()} loading={loading}>
          {t('docReview.filter.refresh')}
        </Button>
        {admin ? (
          <Button type="primary" onClick={() => void handleEnsure()} loading={ensuring}>
            {t('docReview.action.ensure')}
          </Button>
        ) : null}
      </Space>

      {loadError && !loading ? (
        <StateError error={loadError} onRetry={() => void load()} />
      ) : (
        <Table<DocReviewView>
          rowKey="id"
          size="middle"
          loading={loading}
          columns={columns}
          dataSource={rows}
          locale={{ emptyText: t('docReview.empty') }}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total,
            showSizeChanger: false,
            onChange: (next) => setPage(next),
          }}
        />
      )}

      <Modal
        open={snoozeTarget !== null}
        title={t('docReview.snoozeTitle')}
        okText={t('docReview.save')}
        cancelText={t('docReview.cancel')}
        confirmLoading={saving}
        onOk={() => void submitSnooze()}
        onCancel={() => setSnoozeTarget(null)}
        destroyOnHidden
      >
        <Form form={snoozeForm} layout="vertical">
          <Form.Item
            name="days"
            label={t('docReview.snoozeDays')}
            rules={[{ required: true, type: 'number', min: 1, max: 90 }]}
          >
            <InputNumber
              min={1}
              max={90}
              precision={0}
              addonAfter={t('docReview.days')}
              style={{ width: '100%' }}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={editTarget !== null}
        title={t('docReview.editTitle')}
        okText={t('docReview.save')}
        cancelText={t('docReview.cancel')}
        confirmLoading={saving}
        onOk={() => void submitEdit()}
        onCancel={() => setEditTarget(null)}
        destroyOnHidden
      >
        <Form form={editForm} layout="vertical">
          <Form.Item name="dueAt" label={t('docReview.column.dueAt')}>
            <DatePicker showTime style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item
            name="ownerUserId"
            label={t('docReview.editOwner')}
            rules={[{ pattern: /^\d+$/, message: t('docReview.editOwner') }]}
          >
            <Input maxLength={64} />
          </Form.Item>
          <Form.Item name="notes" label={t('docReview.editNotes')}>
            <Input.TextArea maxLength={500} rows={3} showCount />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
