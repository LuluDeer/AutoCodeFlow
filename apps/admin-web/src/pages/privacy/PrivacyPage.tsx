/**
 * W6-9 数据合规页面（/privacy）。
 *
 * 功能：
 * · 列表：本人看到与自己相关的请求；管理员看到全部，可按状态 / 类型过滤；
 * · 创建：本人「申请导出我的数据」；管理员可发起匿名化删除（双人审批）；
 * · 审批 / 驳回 / 执行：仅管理员可见的按钮，状态不允许时后端 409；
 * · 下载：导出完成后的 JSON 附件。
 *
 * 口径：归属与越权由后端收口（越权读 404、非 ADMIN 写 403），页面只做按钮
 * 层的可见性收敛；所有文案走 i18n（unit `privacy`）。
 *
 * 路由 `/privacy` 由 lead 收口时在 router / route-registry 注册。
 *
 * ALLOW: 列表 + 创建 + 审批/驳回/执行 + 下载与详情抽屉集中在本页，拆分属独立重构任务。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';

import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import {
  privacyApi,
  saveBlob,
  type PrivacyRequestStatus,
  type PrivacyRequestType,
  type PrivacyRequestView,
} from '../../api/privacy';

const STATUS_COLOR: Record<PrivacyRequestStatus, string> = {
  pending: 'gold',
  approved: 'blue',
  processing: 'processing',
  completed: 'green',
  rejected: 'default',
  failed: 'red',
};

const STATUS_VALUES: PrivacyRequestStatus[] = [
  'pending',
  'approved',
  'rejected',
  'processing',
  'completed',
  'failed',
];

const PAGE_SIZE = 20;

export default function PrivacyPage() {
  const { t } = useTranslation();
  const me = useAuthStore((s) => s.user);
  const admin = isAdminUser(me);

  const [items, setItems] = useState<PrivacyRequestView[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<PrivacyRequestStatus | undefined>();
  const [type, setType] = useState<PrivacyRequestType | undefined>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [detail, setDetail] = useState<PrivacyRequestView | null>(null);
  const [erasureOpen, setErasureOpen] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const data = await privacyApi.list(
          { status, type, page, pageSize: PAGE_SIZE },
          signal,
        );
        setItems(data.items);
        setTotal(data.total);
      } catch (err) {
        if (signal?.aborted) return;
        setError(err);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [status, type, page],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const refresh = useCallback(() => void load(), [load]);

  const createExport = async () => {
    try {
      await privacyApi.create({ type: 'export' });
      message.success(t('privacy.exportCreated'));
      refresh();
    } catch (err) {
      showApiError(err);
    }
  };

  const approve = async (row: PrivacyRequestView) => {
    try {
      await privacyApi.approve(row.id);
      message.success(t('privacy.approved'));
      refresh();
    } catch (err) {
      showApiError(err);
    }
  };

  const reject = async (row: PrivacyRequestView) => {
    try {
      await privacyApi.reject(row.id);
      message.success(t('privacy.rejected'));
      refresh();
    } catch (err) {
      showApiError(err);
    }
  };

  const execute = async (row: PrivacyRequestView) => {
    try {
      await privacyApi.execute(row.id);
      message.success(t('privacy.executed'));
      refresh();
      if (detail?.id === row.id) {
        setDetail(await privacyApi.get(row.id));
      }
    } catch (err) {
      showApiError(err);
    }
  };

  const download = async (row: PrivacyRequestView) => {
    try {
      const blob = await privacyApi.download(row.id);
      saveBlob(blob, `privacy-export-${row.subjectUserId}-${row.id.slice(0, 8)}.json`);
      message.success(t('privacy.downloaded'));
    } catch (err) {
      showApiError(err);
    }
  };

  const openDetail = async (row: PrivacyRequestView) => {
    try {
      setDetail(await privacyApi.get(row.id));
    } catch (err) {
      showApiError(err);
    }
  };

  const userLabel = useCallback(
    (id: string | null) => (id ? t('privacy.unknownUser', { id }) : '—'),
    [t],
  );

  const statusOptions = useMemo(
    () => [
      { value: '', label: t('privacy.filterAll') },
      ...STATUS_VALUES.map((value) => ({
        value,
        label: t(`privacy.status.${value}`),
      })),
    ],
    [t],
  );

  const typeOptions = useMemo(
    () => [
      { value: '', label: t('privacy.filterAll') },
      { value: 'export', label: t('privacy.type.export') },
      { value: 'erasure', label: t('privacy.type.erasure') },
    ],
    [t],
  );

  const columns = [
    {
      title: t('privacy.field.type'),
      dataIndex: 'type',
      render: (value: PrivacyRequestType) => t(`privacy.type.${value}`),
    },
    {
      title: t('privacy.field.status'),
      dataIndex: 'status',
      render: (value: PrivacyRequestStatus) => (
        <Tag color={STATUS_COLOR[value] ?? 'default'}>
          {t(`privacy.status.${value}`)}
        </Tag>
      ),
    },
    {
      title: t('privacy.field.subject'),
      dataIndex: 'subjectUserId',
      render: (id: string) => userLabel(id),
    },
    {
      title: t('privacy.field.requester'),
      dataIndex: 'requestedByUserId',
      render: (id: string) => userLabel(id),
    },
    {
      title: t('privacy.field.approver'),
      dataIndex: 'approvedByUserId',
      render: (id: string | null) => userLabel(id),
    },
    {
      title: t('privacy.field.createdAt'),
      dataIndex: 'createdAt',
      render: (value: string) => formatDateTime(value),
    },
    {
      title: '',
      key: 'actions',
      render: (_: unknown, row: PrivacyRequestView) => (
        <Space size="small" wrap>
          <Button type="link" size="small" onClick={() => void openDetail(row)}>
            {t('privacy.action.detail')}
          </Button>
          {admin && row.status === 'pending' && (
            <>
              <Popconfirm
                title={t('privacy.approveConfirm')}
                onConfirm={() => void approve(row)}
              >
                <Button type="link" size="small">
                  {t('privacy.action.approve')}
                </Button>
              </Popconfirm>
              <Popconfirm
                title={t('privacy.rejectConfirm')}
                onConfirm={() => void reject(row)}
              >
                <Button type="link" size="small" danger>
                  {t('privacy.action.reject')}
                </Button>
              </Popconfirm>
            </>
          )}
          {admin && row.status === 'approved' && (
            <Popconfirm
              title={t('privacy.executeConfirm')}
              onConfirm={() => void execute(row)}
            >
              <Button type="link" size="small" danger={row.type === 'erasure'}>
                {t('privacy.action.execute')}
              </Button>
            </Popconfirm>
          )}
          {row.type === 'export' && row.status === 'completed' && (
            <Button type="link" size="small" onClick={() => void download(row)}>
              {t('privacy.action.download')}
            </Button>
          )}
        </Space>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title={t('privacy.title')}
        description={t('privacy.description')}
        extra={
          <Space wrap>
            <Button type="primary" onClick={() => void createExport()}>
              {t('privacy.createExport')}
            </Button>
            {admin && (
              <Button onClick={() => setErasureOpen(true)}>
                {t('privacy.createErasure')}
              </Button>
            )}
            <Button icon={<ReloadOutlined />} onClick={refresh}>
              {t('privacy.refresh')}
            </Button>
          </Space>
        }
      />

      <Space wrap style={{ marginBottom: 12 }}>
        <Select
          style={{ width: 160 }}
          placeholder={t('privacy.filterStatus')}
          value={status ?? ''}
          options={statusOptions}
          onChange={(value) => {
            setStatus((value || undefined) as PrivacyRequestStatus | undefined);
            setPage(1);
          }}
        />
        <Select
          style={{ width: 160 }}
          placeholder={t('privacy.filterType')}
          value={type ?? ''}
          options={typeOptions}
          onChange={(value) => {
            setType((value || undefined) as PrivacyRequestType | undefined);
            setPage(1);
          }}
        />
      </Space>

      {error != null ? (
        <StateError error={error} title={t('privacy.loadFailed')} onRetry={refresh} />
      ) : (
        <Table<PrivacyRequestView>
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={items}
          locale={{ emptyText: t('privacy.empty') }}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total,
            showSizeChanger: false,
            onChange: setPage,
          }}
        />
      )}

      <ErasureModal
        open={erasureOpen}
        onClose={() => setErasureOpen(false)}
        onCreated={() => {
          setErasureOpen(false);
          message.success(t('privacy.erasureCreated'));
          refresh();
        }}
      />

      <Drawer
        open={detail !== null}
        size={640}
        title={t('privacy.detailTitle')}
        onClose={() => setDetail(null)}
      >
        {detail && (
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label={t('privacy.field.type')}>
                {t(`privacy.type.${detail.type}`)}
              </Descriptions.Item>
              <Descriptions.Item label={t('privacy.field.status')}>
                <Tag color={STATUS_COLOR[detail.status] ?? 'default'}>
                  {t(`privacy.status.${detail.status}`)}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label={t('privacy.field.subject')}>
                {userLabel(detail.subjectUserId)}
              </Descriptions.Item>
              <Descriptions.Item label={t('privacy.field.requester')}>
                {userLabel(detail.requestedByUserId)}
              </Descriptions.Item>
              <Descriptions.Item label={t('privacy.field.approver')}>
                {userLabel(detail.approvedByUserId)}
              </Descriptions.Item>
              <Descriptions.Item label={t('privacy.field.reason')}>
                {detail.reason ?? '—'}
              </Descriptions.Item>
              <Descriptions.Item label={t('privacy.field.createdAt')}>
                {formatDateTime(detail.createdAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('privacy.field.completedAt')}>
                {formatDateTime(detail.completedAt)}
              </Descriptions.Item>
              {detail.errorMessage && (
                <Descriptions.Item label={t('privacy.field.error')}>
                  {detail.errorMessage}
                </Descriptions.Item>
              )}
            </Descriptions>

            {detail.result && (
              <>
                <strong>{t('privacy.resultTitle')}</strong>
                <pre
                  style={{
                    maxHeight: 320,
                    overflow: 'auto',
                    background: 'rgba(127,127,127,0.08)',
                    padding: 12,
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                >
                  {JSON.stringify(detail.result, null, 2)}
                </pre>
              </>
            )}

            {detail.type === 'erasure' && (
              <span style={{ opacity: 0.75 }}>{t('privacy.retainedHint')}</span>
            )}

            {admin && detail.status === 'pending' && (
              <Space>
                <Button type="primary" onClick={() => void approve(detail)}>
                  {t('privacy.action.approve')}
                </Button>
                <Button danger onClick={() => void reject(detail)}>
                  {t('privacy.action.reject')}
                </Button>
              </Space>
            )}
            {admin && detail.status === 'approved' && (
              <Button
                type="primary"
                danger={detail.type === 'erasure'}
                onClick={() => void execute(detail)}
              >
                {t('privacy.action.execute')}
              </Button>
            )}
            {detail.type === 'export' && detail.status === 'completed' && (
              <Button onClick={() => void download(detail)}>
                {t('privacy.action.download')}
              </Button>
            )}
          </Space>
        )}
      </Drawer>
    </div>
  );
}

interface ErasureModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}

/** 匿名化删除发起弹窗：目标用户 + 理由 + 逐字确认串。 */
function ErasureModal({ open, onClose, onCreated }: ErasureModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<{
    subjectUserId: string;
    reason?: string;
    confirm: string;
  }>();
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      await privacyApi.create({
        type: 'erasure',
        subjectUserId: values.subjectUserId.trim(),
        reason: values.reason?.trim() || undefined,
        confirm: values.confirm.trim(),
      });
      form.resetFields();
      onCreated();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t('privacy.erasureTitle')}
      onCancel={onClose}
      onOk={() => void submit()}
      okText={t('privacy.erasureSubmit')}
      okButtonProps={{ danger: true, loading: submitting }}
      destroyOnHidden
    >
      <p style={{ opacity: 0.8 }}>{t('privacy.erasureWarning')}</p>
      <Form form={form} layout="vertical">
        <Form.Item
          name="subjectUserId"
          label={t('privacy.erasureSubject')}
          rules={[
            { required: true, message: t('privacy.erasureSubject') },
            { pattern: /^[0-9]{1,18}$/, message: t('privacy.erasureSubjectPlaceholder') },
          ]}
        >
          <Input placeholder={t('privacy.erasureSubjectPlaceholder')} />
        </Form.Item>
        <Form.Item name="reason" label={t('privacy.erasureReason')}>
          <Input.TextArea rows={3} maxLength={500} showCount />
        </Form.Item>
        <Form.Item
          name="confirm"
          label={t('privacy.erasureConfirmLabel')}
          extra={t('privacy.erasureConfirmHint')}
          rules={[{ required: true, message: t('privacy.erasureConfirmHint') }]}
        >
          <Input placeholder="ERASE 12" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
