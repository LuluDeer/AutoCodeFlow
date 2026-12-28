/**
 * R40-S6：凭据授权管理抽屉。
 *
 * 对齐后端授权端点：
 * - `GET  /me/credentials/:id/grants` 分页列出授权记录（含已撤销历史，SQL 分页）
 * - `POST /me/credentials/:id/grants` 签发授权
 * - `DELETE /me/credentials/:id/grants/:grantId` 撤销授权
 *
 * 清单为持久化数据：抽屉打开、签发 / 撤销后重新拉取当前页；已撤销 / 已过期行保留
 * 展示并打徽标，只有生效中的行才显示撤销按钮。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  DatePicker,
  Drawer,
  Empty,
  Form,
  Input,
  Popconfirm,
  Result,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';
import { myCredentialsApi } from './api';
import { SUBJECT_KIND_OPTIONS, grantStatus, normalizeHosts } from './helpers';
import { useDrawerA11y } from '../../hooks/useDrawerA11y';
import { getErrMsg, showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import LoadingState from '../../components/LoadingState';
import type {
  CredentialGrant,
  GrantSubjectKind,
  UserCredential,
} from './types';

const { Text } = Typography;

interface GrantFormValues {
  subjectKind: GrantSubjectKind;
  subjectId: string;
  allow: string[];
  expiresAt?: Dayjs | null;
}

interface GrantsDrawerProps {
  credential: UserCredential | null;
  onClose: () => void;
}

const SUBJECT_KIND_LABEL: Record<GrantSubjectKind, string> = {
  user: 'myCredentials.subjectKind.user',
  employee: 'myCredentials.subjectKind.employee',
  agent_session: 'myCredentials.subjectKind.agent_session',
};

const GRANT_PAGE_SIZE = 10;

export function GrantsDrawer({ credential, onClose }: GrantsDrawerProps) {
  const { t } = useTranslation();
  const drawerA11y = useDrawerA11y();
  const [form] = Form.useForm<GrantFormValues>();
  const [grants, setGrants] = useState<CredentialGrant[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(GRANT_PAGE_SIZE);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [adding, setAdding] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const refetch = useCallback(() => setReloadToken((v) => v + 1), []);

  // 切换凭据：回到第一页、清空表单（清单拉取由下方数据 effect 负责）。
  useEffect(() => {
    setPage(1);
    form.resetFields();
  }, [credential?.id, form]);

  // 数据拉取：打开 / 翻页 / 改页大小 / 签发或撤销后重拉当前页。
  useEffect(() => {
    if (!credential) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    myCredentialsApi
      .listGrants(credential.id, { page, pageSize }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setGrants(res.items);
          setTotal(res.total);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(getErrMsg(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [credential, page, pageSize, reloadToken]);

  const handleAdd = async () => {
    if (!credential) return;
    let values: GrantFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const allow = normalizeHosts(values.allow ?? []);
    if (allow.length === 0) {
      form.setFields([
        { name: 'allow', errors: [t('myCredentials.hostsRequired')] },
      ]);
      return;
    }

    setAdding(true);
    try {
      await myCredentialsApi.createGrant(credential.id, {
        subjectKind: values.subjectKind,
        subjectId: values.subjectId.trim(),
        allow,
        ...(values.expiresAt
          ? { expiresAt: values.expiresAt.toISOString() }
          : {}),
      });
      message.success(t('myCredentials.grantAddSuccess'));
      form.resetFields();
      refetch();
    } catch (err: unknown) {
      showApiError(err, t('myCredentials.grantAddFail'));
    } finally {
      setAdding(false);
    }
  };

  const handleRevoke = async (grant: CredentialGrant) => {
    if (!credential) return;
    setRevokingId(grant.id);
    try {
      await myCredentialsApi.revokeGrant(credential.id, grant.id);
      message.success(t('myCredentials.grantRevokeDone'));
      refetch();
    } catch (err: unknown) {
      showApiError(err, t('myCredentials.grantRevokeFail'));
    } finally {
      setRevokingId(null);
    }
  };

  const statusTag = (grant: CredentialGrant) => {
    const status = grantStatus(grant);
    if (status === 'revoked')
      return <Tag>{t('myCredentials.grantRevoked')}</Tag>;
    if (status === 'expired')
      return <Tag>{t('myCredentials.grantExpired')}</Tag>;
    return <Tag color="green">{t('myCredentials.statusActive')}</Tag>;
  };

  const canRevoke = (grant: CredentialGrant) =>
    grant.revokedAt === null && !grant.expired;

  const columns = [
    {
      title: t('myCredentials.colSubject'),
      key: 'subject',
      render: (_: unknown, grant: CredentialGrant) => (
        <Space size={4} wrap>
          <Tag>{t(SUBJECT_KIND_LABEL[grant.subjectKind])}</Tag>
          <Typography.Text code>{grant.subjectId}</Typography.Text>
        </Space>
      ),
    },
    {
      title: t('myCredentials.colAllow'),
      dataIndex: 'allow',
      key: 'allow',
      render: (allow: string[]) => (
        <Space size={[4, 4]} wrap>
          {allow.map((host) => (
            <Tag key={host}>{host}</Tag>
          ))}
        </Space>
      ),
    },
    {
      title: t('myCredentials.colGrantExpiresAt'),
      dataIndex: 'expiresAt',
      key: 'expiresAt',
      render: (value: string | null) => (value ? formatDateTime(value) : '—'),
    },
    {
      title: t('myCredentials.colStatus'),
      key: 'status',
      render: (_: unknown, grant: CredentialGrant) => statusTag(grant),
    },
    {
      title: t('myCredentials.colActions'),
      key: 'actions',
      render: (_: unknown, grant: CredentialGrant) => {
        if (!canRevoke(grant)) {
          return <Text type="secondary">—</Text>;
        }
        return (
          <Popconfirm
            title={t('myCredentials.grantRevokeConfirmTitle', {
              subject: grant.subjectId,
            })}
            description={t('myCredentials.grantRevokeConfirmBody')}
            okText={t('myCredentials.actionRevokeGrant')}
            cancelText={t('common.cancel')}
            okButtonProps={{ danger: true, loading: revokingId === grant.id }}
            onConfirm={() => handleRevoke(grant)}
          >
            <Button
              size="small"
              danger
              loading={revokingId === grant.id}
              disabled={revokingId !== null}
            >
              {t('myCredentials.actionRevokeGrant')}
            </Button>
          </Popconfirm>
        );
      },
    },
  ];

  return (
    <Drawer
      title={t('myCredentials.grantsTitle', {
        label: credential?.label ?? '',
      })}
      size="large"
      open={credential !== null}
      onClose={onClose}
      afterOpenChange={drawerA11y.afterOpenChange}
      destroyOnHidden
    >
      <div ref={drawerA11y.contentRef}>
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          title={t('myCredentials.grantsSubtitle')}
        />

        <Form form={form} layout="vertical" preserve={false}>
          <Space orientation="horizontal" size={16} wrap>
            <Form.Item
              name="subjectKind"
              label={t('myCredentials.fieldSubjectKind')}
              initialValue="user"
              rules={[{ required: true }]}
              style={{ flex: 1, minWidth: 160 }}
            >
              <Select
                options={SUBJECT_KIND_OPTIONS.map((k) => ({
                  value: k,
                  label: t(SUBJECT_KIND_LABEL[k]),
                }))}
              />
            </Form.Item>
            <Form.Item
              name="subjectId"
              label={t('myCredentials.fieldSubjectId')}
              extra={t('myCredentials.subjectIdHint')}
              rules={[
                { required: true, message: t('myCredentials.fieldRequired') },
              ]}
              style={{ flex: 1, minWidth: 180 }}
            >
              <Input placeholder={t('myCredentials.subjectIdPlaceholder')} />
            </Form.Item>
          </Space>
          <Form.Item
            name="allow"
            label={t('myCredentials.fieldAllow')}
            extra={t('myCredentials.allowHint')}
            rules={[
              { required: true, message: t('myCredentials.hostsRequired') },
            ]}
          >
            <Select
              mode="tags"
              tokenSeparators={[',', ' ']}
              placeholder={t('myCredentials.allowPlaceholder')}
              allowClear
            />
          </Form.Item>
          <Form.Item
            name="expiresAt"
            label={t('myCredentials.fieldGrantExpiresAt')}
          >
            <DatePicker
              showTime
              style={{ width: '100%' }}
              placeholder={t('myCredentials.expiresAtPlaceholder')}
            />
          </Form.Item>
          <Button type="primary" loading={adding} onClick={handleAdd}>
            {t('myCredentials.addGrant')}
          </Button>
        </Form>

        <div style={{ marginTop: 24 }}>
          {loading && <LoadingState ariaLabel={t('myCredentials.loading')} />}
          {!loading && error && (
            <Result
              status="warning"
              title={t('myCredentials.loadFail')}
              subTitle={error}
              extra={<Button onClick={refetch}>{t('stateError.retry')}</Button>}
            />
          )}
          {!loading && !error && grants.length === 0 && (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t('myCredentials.grantEmpty')}
            />
          )}
          {!loading && !error && grants.length > 0 && (
            <Table
              rowKey="id"
              size="small"
              dataSource={grants}
              columns={columns}
              pagination={{
                current: page,
                pageSize,
                total,
                showSizeChanger: true,
                pageSizeOptions: [10, 20, 50],
                showTotal: (count) => t('myCredentials.grantsCount', { count }),
                onChange: (nextPage, nextPageSize) => {
                  setPageSize(nextPageSize);
                  setPage(nextPageSize === pageSize ? nextPage : 1);
                },
              }}
            />
          )}
        </div>
      </div>
    </Drawer>
  );
}
