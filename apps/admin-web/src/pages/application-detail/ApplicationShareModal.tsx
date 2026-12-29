/**
 * 应用分享协作弹窗 + 分享入口按钮。
 *
 * 后端契约（apps/admin-api/src/modules/application/application.controller.ts）：
 *   GET    /applications/:id/shares        → { items, total }
 *   POST   /applications/:id/shares        → { item }（body: { userId, role }）
 *   DELETE /applications/:id/shares/:userId → { ok: true }
 * 可见/管理门槛：ADMIN 或应用 ownerUserId。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert, Button, Form, Modal, Popconfirm, Select, Space, Table, Tag, Typography,
} from 'antd';
import { ShareAltOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';
import { applicationsApi } from '../../api/applications';
import { usersApi, type User } from '../../api/users';
import { getErrMsg, showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import StateError from '../../components/StateError';

export type ApplicationShareRole = 'viewer' | 'editor';

export interface ApplicationShareItem {
  userId: number;
  username: string;
  displayName: string | null;
  role: ApplicationShareRole;
  createdAt: string;
}

export interface ApplicationShareButtonProps {
  onClick: () => void;
  /** link = 列表行内操作；default = 详情页头按钮 */
  variant?: 'link' | 'default';
  /** 紧凑表格隐藏图标，避免操作列溢出 */
  hideIcon?: boolean;
}

/** 分享入口按钮（角色门控由调用方按 isAdmin || ownerUserId === me.id 判定）。 */
export function ApplicationShareButton({
  onClick,
  variant = 'link',
  hideIcon = false,
}: ApplicationShareButtonProps) {
  const { t } = useTranslation();
  return (
    <Button
      type={variant === 'link' ? 'link' : 'default'}
      size={variant === 'link' ? 'small' : undefined}
      icon={!hideIcon && <ShareAltOutlined />}
      data-testid="app-share-trigger"
      onClick={onClick}
    >
      {t('appList.action.share')}
    </Button>
  );
}

export interface ApplicationShareModalProps {
  open: boolean;
  applicationId: string;
  applicationName: string;
  onClose: () => void;
}

export default function ApplicationShareModal({
  open,
  applicationId,
  applicationName,
  onClose,
}: ApplicationShareModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<{ userId: number; role: ApplicationShareRole }>();
  const [items, setItems] = useState<ApplicationShareItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [usersError, setUsersError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  const [revokingUserId, setRevokingUserId] = useState<number | null>(null);
  const shareSeq = useRef(0);

  const loadShares = useCallback(async (signal?: AbortSignal) => {
    const seq = ++shareSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await applicationsApi.listShares(applicationId, signal);
      if (shareSeq.current !== seq) return;
      setItems(Array.isArray(res?.items) ? res.items : []);
      setTotal(res?.total ?? 0);
    } catch (err: unknown) {
      if (shareSeq.current !== seq || signal?.aborted) return;
      setItems([]);
      setTotal(0);
      setLoadError(err);
    } finally {
      if (shareSeq.current === seq) setLoading(false);
    }
  }, [applicationId]);

  const loadUsers = useCallback(async (signal?: AbortSignal) => {
    setUsersError(null);
    try {
      const fn = (usersApi as { listAll?: typeof usersApi.listAll }).listAll;
      const rows = typeof fn === 'function' ? await fn(signal) : [];
      if (!signal?.aborted) setUsers(Array.isArray(rows) ? rows : []);
    } catch (err: unknown) {
      if (!signal?.aborted) {
        setUsers([]);
        setUsersError(err);
      }
    }
  }, []);

  useEffect(() => {
    if (!open || !applicationId) return;
    const controller = new AbortController();
    void loadShares(controller.signal);
    void loadUsers(controller.signal);
    return () => controller.abort();
  }, [open, applicationId, loadShares, loadUsers]);

  const handleAdd = async (values: { userId: number; role: ApplicationShareRole }) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await applicationsApi.upsertShare(applicationId, values.userId, values.role);
      form.resetFields();
      form.setFieldsValue({ role: 'viewer' });
      void loadShares();
    } catch (err: unknown) {
      showApiError(err, t('appShare.addFail'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (userId: number) => {
    if (revokingUserId !== null) return;
    setRevokingUserId(userId);
    try {
      await applicationsApi.revokeShare(applicationId, userId);
      void loadShares();
    } catch (err: unknown) {
      showApiError(err, t('appShare.revokeFail'));
    } finally {
      setRevokingUserId(null);
    }
  };

  const columns: ColumnsType<ApplicationShareItem> = [
    {
      title: t('appShare.member'),
      dataIndex: 'username',
      key: 'username',
      render: (username: string, row) => (
        <Space size={4} wrap>
          <Typography.Text strong>{username}</Typography.Text>
          {row.displayName && <Typography.Text type="secondary">{row.displayName}</Typography.Text>}
        </Space>
      ),
    },
    {
      title: t('appShare.role'),
      dataIndex: 'role',
      key: 'role',
      width: 100,
      render: (role: ApplicationShareRole) => (
        <Tag color={role === 'editor' ? 'blue' : 'default'}>
          {role === 'editor' ? t('appShare.role.editor') : t('appShare.role.viewer')}
        </Tag>
      ),
    },
    {
      title: t('appShare.createdAt'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 180,
      render: (createdAt: string) => formatDateTime(createdAt),
    },
    {
      title: t('appList.col.actions'),
      key: 'actions',
      width: 100,
      render: (_: unknown, row) => (
        <Popconfirm
          title={t('appShare.revokeConfirm')}
          okText={t('appShare.revoke')}
          cancelText={t('appShare.cancel')}
          onConfirm={() => void handleRevoke(row.userId)}
        >
          <Button
            type="link"
            size="small"
            danger
            loading={revokingUserId === row.userId}
          >
            {t('appShare.revoke')}
          </Button>
        </Popconfirm>
      ),
    },
  ];

  const userOptions = users.map((u) => ({
    value: u.id,
    label: u.username,
  }));

  return (
    <Modal
      title={t('appShare.title', { name: applicationName })}
      open={open}
      onCancel={onClose}
      footer={null}
      width={680}
    >
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        <Alert type="info" showIcon title={t('appShare.hint')} />

        {usersError ? (
          <Alert
            type="warning"
            showIcon
            title={getErrMsg(usersError) || t('appShare.usersLoadFail')}
            action={<Button size="small" onClick={() => void loadUsers()}>{t('appShare.retry')}</Button>}
          />
        ) : null}

        <Form form={form} layout="inline" onFinish={handleAdd} initialValues={{ role: 'viewer' }}>
          <Form.Item
            name="userId"
            label={t('appShare.member')}
            rules={[{ required: true, message: t('appShare.userRequired') }]}
          >
            <Select
              showSearch
              optionFilterProp="label"
              style={{ width: 240 }}
              placeholder={t('appShare.userPlaceholder')}
              notFoundContent={usersError ? getErrMsg(usersError) : undefined}
              options={userOptions}
            />
          </Form.Item>
          <Form.Item name="role" label={t('appShare.role')}>
            <Select
              style={{ width: 110 }}
              options={[
                { value: 'viewer', label: t('appShare.role.viewer') },
                { value: 'editor', label: t('appShare.role.editor') },
              ]}
            />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" loading={submitting}>
              {t('appShare.add')}
            </Button>
          </Form.Item>
        </Form>

        <Typography.Text type="secondary">{t('appShare.members', { count: total })}</Typography.Text>

        {loadError ? (
          <StateError
            error={loadError}
            title={t('appShare.loadFail')}
            onRetry={() => void loadShares()}
          />
        ) : (
          <Table
            rowKey="userId"
            size="small"
            loading={loading}
            pagination={false}
            dataSource={items}
            columns={columns}
            locale={{ emptyText: t('appShare.empty') }}
          />
        )}
      </Space>
    </Modal>
  );
}
