/**
 * ALLOW: Wave 39–43 该管理面板的读面/编辑表单/抽屉交互编排集中在单组件，纯判据已外提、余下为最小接线成本，拆分属独立重构。
 * W16-3 SCIM 2.0 目录同步面板（仅 ADMIN）。
 *
 * 提供令牌生成 / 轮换 / 吊销与同步状态概览；所有文案走 i18n（unit `scim`）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Form,
  Input,
  Modal,
  Row,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import {
  createScimToken,
  getScimSyncStatus,
  listScimTokens,
  revokeScimToken,
} from '../../api/scim';
import { copyText } from '../../utils/clipboard';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import type {
  ScimSyncStatus,
  ScimTokenCreated,
  ScimTokenView,
} from './types';

type ModalMode = 'create' | 'rotate';

export default function ScimPanel() {
  const { t } = useTranslation();
  const [form] = Form.useForm<{ name: string }>();

  const [tokens, setTokens] = useState<ScimTokenView[]>([]);
  const [status, setStatus] = useState<ScimSyncStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<ModalMode>('create');
  const [rotateTarget, setRotateTarget] = useState<ScimTokenView | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [secret, setSecret] = useState<ScimTokenCreated | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const [tokenRows, statusData] = await Promise.all([
        listScimTokens(signal),
        getScimSyncStatus(signal),
      ]);
      if (signal?.aborted) return;
      setTokens(tokenRows);
      setStatus(statusData);
    } catch (error: unknown) {
      if (signal?.aborted) return;
      setLoadError(error);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openCreate = useCallback(() => {
    setModalMode('create');
    setRotateTarget(null);
    form.resetFields();
    form.setFieldsValue({ name: '' });
    setModalOpen(true);
  }, [form]);

  const openRotate = useCallback(
    (record: ScimTokenView) => {
      setModalMode('rotate');
      setRotateTarget(record);
      form.resetFields();
      form.setFieldsValue({ name: record.name });
      setModalOpen(true);
    },
    [form],
  );

  const handleSubmit = useCallback(async () => {
    let values: { name: string };
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    try {
      const created = await createScimToken({ name: values.name.trim() });
      if (modalMode === 'rotate' && rotateTarget) {
        await revokeScimToken(rotateTarget.id);
        message.success(t('scim.feedback.rotateSuccess'));
      } else {
        message.success(t('scim.feedback.createSuccess'));
      }
      setSecret(created);
      setModalOpen(false);
      await load();
    } catch (error: unknown) {
      showApiError(error, t('scim.feedback.actionFailed'));
    } finally {
      setSubmitting(false);
    }
  }, [form, load, modalMode, rotateTarget, submitting, t]);

  const handleRevoke = useCallback(
    async (record: ScimTokenView) => {
      if (busyId) return;
      setBusyId(record.id);
      try {
        await revokeScimToken(record.id);
        message.success(t('scim.feedback.revokeSuccess'));
        await load();
      } catch (error: unknown) {
        showApiError(error, t('scim.feedback.actionFailed'));
      } finally {
        setBusyId(null);
      }
    },
    [busyId, load, t],
  );

  const handleCopy = useCallback(async () => {
    if (!secret) return;
    const ok = await copyText(secret.token);
    if (ok) {
      message.success(t('scim.secret.copied'));
    } else {
      showApiError(new Error('clipboard copy failed'), t('scim.feedback.actionFailed'));
    }
  }, [secret, t]);

  const lastUsedText = useMemo(() => {
    if (!status?.tokens.lastUsedAt) return t('scim.status.never');
    return formatDateTime(status.tokens.lastUsedAt);
  }, [status, t]);

  const columns: ColumnsType<ScimTokenView> = useMemo(
    () => [
      {
        title: t('scim.tokens.name'),
        dataIndex: 'name',
        key: 'name',
      },
      {
        title: t('scim.tokens.prefix'),
        dataIndex: 'prefix',
        key: 'prefix',
        render: (value: string) => <Typography.Text code>{value}</Typography.Text>,
      },
      {
        title: t('scim.tokens.status'),
        dataIndex: 'enabled',
        key: 'enabled',
        render: (enabled: boolean) =>
          enabled ? (
            <Tag color="green">{t('scim.tokens.enabled')}</Tag>
          ) : (
            <Tag>{t('scim.tokens.revoked')}</Tag>
          ),
      },
      {
        title: t('scim.tokens.lastUsedAt'),
        dataIndex: 'lastUsedAt',
        key: 'lastUsedAt',
        render: (value: string | null) =>
          value ? formatDateTime(value) : t('scim.status.never'),
      },
      {
        title: t('scim.tokens.createdAt'),
        dataIndex: 'createdAt',
        key: 'createdAt',
        render: (value: string) => formatDateTime(value),
      },
      {
        title: t('scim.tokens.actions'),
        key: 'actions',
        render: (_: unknown, record: ScimTokenView) =>
          record.enabled ? (
            <Space size={4} wrap>
              <Button
                size="small"
                disabled={busyId !== null}
                loading={busyId === record.id}
                onClick={() => openRotate(record)}
                data-testid={`scim-token-rotate-${record.id}`}
              >
                {t('scim.tokens.rotate')}
              </Button>
              <Button
                size="small"
                danger
                disabled={busyId !== null}
                loading={busyId === record.id}
                data-testid={`scim-token-revoke-${record.id}`}
                onClick={(event) => {
                  void dangerPopconfirm({
                    title: t('scim.tokens.revokeConfirm'),
                    okText: t('scim.tokens.revoke'),
                    cancelText: t('scim.tokens.revokeCancel'),
                    event,
                  }).then((confirmed) => {
                    if (confirmed) void handleRevoke(record);
                  });
                }}
              >
                {t('scim.tokens.revoke')}
              </Button>
            </Space>
          ) : null,
      },
    ],
    [busyId, handleRevoke, openRotate, t],
  );

  const apiOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const baseUrl = `${apiOrigin}${status?.basePath ?? '/api/scim/v2'}`;

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      {loadError ? (
        <StateError
          error={loadError}
          onRetry={() => void load()}
        />
      ) : (
        <>
          <Card
            title={t('scim.status.title')}
            extra={
              <Button
                icon={<ReloadOutlined />}
                onClick={() => void load()}
                loading={loading}
              >
                {t('scim.status.refresh')}
              </Button>
            }
          >
            <Row gutter={[16, 16]}>
              <Col span={6}>
                <Statistic
                  title={t('scim.status.usersTotal')}
                  value={status?.users.total ?? 0}
                />
              </Col>
              <Col span={6}>
                <Statistic
                  title={t('scim.status.usersActive')}
                  value={status?.users.active ?? 0}
                />
              </Col>
              <Col span={6}>
                <Statistic
                  title={t('scim.status.externalBound')}
                  value={status?.users.externalBound ?? 0}
                />
              </Col>
              <Col span={6}>
                <Statistic
                  title={t('scim.status.groupsTotal')}
                  value={status?.groups.total ?? 0}
                />
              </Col>
            </Row>
            <Space orientation="vertical" size={8} style={{ width: '100%', marginTop: 16 }}>
              <Space wrap>
                <Typography.Text type="secondary">{t('scim.status.baseUrl')}</Typography.Text>
                <Typography.Text code copyable>
                  {baseUrl}
                </Typography.Text>
              </Space>
              <Space wrap>
                <Typography.Text type="secondary">{t('scim.status.authScheme')}</Typography.Text>
                <Typography.Text>
                  {status?.authenticationScheme ?? 'Bearer Token'}
                </Typography.Text>
              </Space>
              <Space wrap>
                <Typography.Text type="secondary">{t('scim.status.capabilities')}</Typography.Text>
                <Typography.Text>{t('scim.status.capabilityValues')}</Typography.Text>
              </Space>
              <Space wrap>
                <Typography.Text type="secondary">{t('scim.status.lastUsedAt')}</Typography.Text>
                <Typography.Text>{lastUsedText}</Typography.Text>
              </Space>
            </Space>
          </Card>

          <Card
            title={t('scim.tokens.title')}
            extra={
              <Button type="primary" onClick={openCreate} data-testid="scim-token-create">
                {t('scim.tokens.create')}
              </Button>
            }
          >
            <Table<ScimTokenView>
              rowKey="id"
              loading={loading}
              columns={columns}
              dataSource={tokens}
              locale={{ emptyText: <Empty description={t('scim.tokens.empty')} /> }}
              pagination={{ pageSize: 20, showSizeChanger: false }}
            />
          </Card>

          <Card title={t('scim.guide.title')} size="small">
            <Space orientation="vertical" size={4}>
              <Typography.Text>{t('scim.guide.step1')}</Typography.Text>
              <Typography.Text>{t('scim.guide.step2')}</Typography.Text>
              <Typography.Text>{t('scim.guide.step3')}</Typography.Text>
            </Space>
          </Card>
        </>
      )}

      <Modal
        title={
          modalMode === 'rotate' ? t('scim.tokens.rotateTitle') : t('scim.tokens.createTitle')
        }
        open={modalOpen}
        onOk={() => void handleSubmit()}
        onCancel={() => setModalOpen(false)}
        confirmLoading={submitting}
        okText={
          modalMode === 'rotate'
            ? t('scim.tokens.rotateConfirm')
            : t('scim.tokens.createConfirm')
        }
        cancelText={t('scim.tokens.revokeCancel')}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="name"
            label={t('scim.tokens.nameLabel')}
            rules={[
              { required: true, whitespace: true, message: t('scim.tokens.nameRequired') },
            ]}
          >
            <Input
              maxLength={120}
              placeholder={t('scim.tokens.namePlaceholder')}
              data-testid="scim-token-name-input"
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t('scim.secret.title')}
        open={Boolean(secret)}
        onCancel={() => setSecret(null)}
        footer={
          <Space>
            <Button onClick={() => setSecret(null)}>{t('scim.secret.close')}</Button>
            <Button type="primary" onClick={() => void handleCopy()}>
              {t('scim.secret.copy')}
            </Button>
          </Space>
        }
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          <Alert
            type="warning"
            showIcon
            title={t('scim.secret.warning')}
            description={t('scim.secret.usageTip')}
          />
          <Input.TextArea
            value={secret?.token ?? ''}
            readOnly
            autoSize
            data-testid="scim-token-secret"
          />
        </Space>
      </Modal>
    </Space>
  );
}
