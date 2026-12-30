// ALLOW: Wave 44–58 功能与测试集中本文件（MyCredentialsPage@L61 函数体 342 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * R40-S6：个人凭据保管库（/me/credentials）。
 *
 * 员工自助管理第三方 OAuth / API Key / 账密凭据：新建、轮换、查看授权、撤销。
 *
 * 契约口径（后端 R39 交付面）：
 * - 列表为服务端分页；类型 / 状态筛选后端无查询参数，本页在当前页数据上做客户端过滤。
 * - 读面只有掩码 + 元数据，页面不展示、不 console 任何 secret 明文。
 * - 授权清单端点缺失（见 GrantsDrawer 说明），抽屉只呈现本会话签发的授权。
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Card,
  Empty,
  Result,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { myCredentialsApi } from './api';
import { credentialStatus, type CredentialStatus } from './helpers';
import { CredentialCreateModal } from './CredentialCreateModal';
import { CredentialGrantLedgerPanel } from './CredentialGrantLedgerPanel';
import { CredentialImpactDrawer } from './CredentialImpactDrawer';
import { CredentialRotateModal } from './CredentialRotateModal';
import { GrantsDrawer } from './GrantsDrawer';
import { getErrMsg, showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { formatDateTime } from '../../utils/timeFormat';
import LoadingState from '../../components/LoadingState';
import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';
import type { UserCredential } from './types';

const { Text } = Typography;

type ListState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; items: UserCredential[]; total: number };

/** 后端 pageSize 默认 20、上限 100：显式送参数，避免超一页静默截断。 */
const DEFAULT_PAGE_SIZE = 20;

type KindFilter = 'all' | 'oauth2' | 'api_key' | 'basic';
type StatusFilter = 'all' | CredentialStatus;

const STATUS_TAG: Record<CredentialStatus, { color: string; key: string }> = {
  active: { color: 'green', key: 'myCredentials.statusActive' },
  revoked: { color: 'default', key: 'myCredentials.statusRevoked' },
  expired: { color: 'orange', key: 'myCredentials.statusExpired' },
};

export function MyCredentialsPage() {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const [activeTab, setActiveTab] = useState<'credentials' | 'ledger'>('credentials');
  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const [createOpen, setCreateOpen] = useState(false);
  const [rotateTarget, setRotateTarget] = useState<UserCredential | null>(null);
  const [grantsTarget, setGrantsTarget] = useState<UserCredential | null>(null);
  const [impactTarget, setImpactTarget] = useState<UserCredential | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setList({ status: 'loading' });
    myCredentialsApi
      .list(
        {
          page,
          pageSize,
          ...(kindFilter !== 'all' ? { kind: kindFilter } : {}),
          ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        },
        controller.signal,
      )
      .then((res) => {
        if (!controller.signal.aborted) {
          setList({ status: 'ready', items: res.items, total: res.total });
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setList({ status: 'error', message: getErrMsg(err) });
        }
      });
    return () => controller.abort();
  }, [page, pageSize, kindFilter, statusFilter, reloadToken]);

  const reload = useCallback(() => setReloadToken((v) => v + 1), []);

  const handleKindChange = (value: KindFilter) => {
    setKindFilter(value);
    setPage(1);
  };
  const handleStatusChange = (value: StatusFilter) => {
    setStatusFilter(value);
    setPage(1);
  };

  const handleRevoke = useCallback(
    async (row: UserCredential) => {
      setRevokingId(row.id);
      try {
        await myCredentialsApi.revoke(row.id);
        message.success(t('myCredentials.revokeDone'));
        reload();
      } catch (err: unknown) {
        showApiError(err, t('myCredentials.revokeFail'));
      } finally {
        setRevokingId(null);
      }
    },
    [reload, t],
  );

  const columns = [
    {
      title: t('myCredentials.colName'),
      dataIndex: 'label',
      key: 'name',
      render: (_: unknown, row: UserCredential) => (
        <Space orientation="vertical" size={0}>
          <Text strong>{row.label}</Text>
          <Text type="secondary" code>
            {row.providerKey}
          </Text>
        </Space>
      ),
    },
    {
      title: t('myCredentials.colKind'),
      dataIndex: 'kind',
      key: 'kind',
      render: (kind: UserCredential['kind']) => (
        <Tag>{t(`myCredentials.kind.${kind}`)}</Tag>
      ),
    },
    {
      title: t('myCredentials.colScopes'),
      dataIndex: 'scopes',
      key: 'scopes',
      render: (scopes: string[] | null) =>
        scopes && scopes.length > 0 ? (
          <Space size={[4, 4]} wrap>
            {scopes.map((scope) => (
              <Tag key={scope}>{scope}</Tag>
            ))}
          </Space>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: t('myCredentials.colStatus'),
      key: 'status',
      render: (_: unknown, row: UserCredential) => {
        const status = credentialStatus(row);
        const tag = STATUS_TAG[status];
        return (
          <Space size={[4, 4]} wrap>
            <Tag color={tag.color}>{t(tag.key)}</Tag>
            {row.refreshState === 'failed' && (
              <Tag color="red">{t('myCredentials.refreshFailed')}</Tag>
            )}
          </Space>
        );
      },
    },
    {
      title: t('myCredentials.colUpdatedAt'),
      dataIndex: 'updatedAt',
      key: 'updatedAt',
      render: (_: unknown, row: UserCredential) => (
        <Space orientation="vertical" size={0}>
          <Text>{formatDateTime(row.updatedAt)}</Text>
          {row.lastUsedAt ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('myCredentials.lastUsedAt', {
                time: formatDateTime(row.lastUsedAt),
              })}
            </Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('myCredentials.colVersion'),
      dataIndex: 'version',
      key: 'version',
      render: (version: number) => `v${version}`,
    },
    {
      title: t('myCredentials.colActions'),
      key: 'actions',
      render: (_: unknown, row: UserCredential) => {
        const revoked = row.revokedAt !== null;
        return (
          <Space size={8}>
            <Button
              size="small"
              disabled={revoked}
              onClick={() => setRotateTarget(row)}
            >
              {t('myCredentials.actionRotate')}
            </Button>
            <Button
              size="small"
              disabled={revoked}
              onClick={() => setGrantsTarget(row)}
            >
              {t('myCredentials.actionGrants')}
            </Button>
            <Button
              size="small"
              disabled={revoked}
              onClick={() => setImpactTarget(row)}
            >
              {isEn ? 'Impact' : '影响预检'}
            </Button>
            {revoked ? (
              <Text type="secondary">—</Text>
            ) : (
              <Button
                size="small"
                danger
                loading={revokingId === row.id}
                disabled={revokingId !== null}
                onClick={(event) => {
                  void dangerPopconfirm({
                    title: t('myCredentials.revokeConfirmTitle', { label: row.label }),
                    description: t('myCredentials.revokeConfirmBody'),
                    okText: t('myCredentials.actionRevoke'),
                    cancelText: t('common.cancel'),
                    okButtonProps: { loading: revokingId === row.id },
                    event,
                  }).then((confirmed) => {
                    if (confirmed) handleRevoke(row);
                  });
                }}
              >
                {t('myCredentials.actionRevoke')}
              </Button>
            )}
          </Space>
        );
      },
    },
  ];

  return (
    <PageCanvas testId="my-credentials">
      <PageHeader
        title={t('myCredentials.title')}
        description={t('myCredentials.subtitle')}
        extra={
          <Space wrap size={8}>
            <Button
              icon={<ReloadOutlined aria-hidden />}
              disabled={list.status === 'loading'}
              onClick={reload}
            >
              {t('myCredentials.refresh')}
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined aria-hidden />}
              onClick={() => setCreateOpen(true)}
            >
              {t('myCredentials.create')}
            </Button>
          </Space>
        }
      />
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as 'credentials' | 'ledger')}
        destroyOnHidden
        items={[
          {
            key: 'credentials',
            label: isEn ? 'My Credentials' : '凭据列表',
            children: (
              <Card variant="borderless">
                <Space size={16} style={{ marginBottom: 16 }} wrap>
                  <Select
                    value={kindFilter}
                    onChange={handleKindChange}
                    style={{ minWidth: 160 }}
                    options={[
                      { value: 'all', label: t('myCredentials.kindAll') },
                      { value: 'oauth2', label: t('myCredentials.kind.oauth2') },
                      { value: 'api_key', label: t('myCredentials.kind.api_key') },
                      { value: 'basic', label: t('myCredentials.kind.basic') },
                    ]}
                  />
                  <Select
                    value={statusFilter}
                    onChange={handleStatusChange}
                    style={{ minWidth: 160 }}
                    options={[
                      { value: 'all', label: t('myCredentials.statusAll') },
                      { value: 'active', label: t('myCredentials.statusActive') },
                      { value: 'revoked', label: t('myCredentials.statusRevoked') },
                      { value: 'expired', label: t('myCredentials.statusExpired') },
                    ]}
                  />
                </Space>

                {list.status === 'loading' && (
                  <LoadingState ariaLabel={t('myCredentials.loading')} />
                )}
                {list.status === 'error' && (
                  <Result
                    status="warning"
                    title={t('myCredentials.loadFail')}
                    subTitle={list.message}
                    extra={<Button onClick={reload}>{t('stateError.retry')}</Button>}
                  />
                )}
                {list.status === 'ready' &&
                  (list.items.length === 0 ? (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={t('myCredentials.empty')}
                    />
                  ) : (
                    <Table<UserCredential>
                      rowKey="id"
                      size="middle"
                      dataSource={list.items}
                      columns={columns}
                      scroll={{ x: 'max-content' }}
                      pagination={{
                        current: page,
                        pageSize,
                        total: list.total,
                        showSizeChanger: true,
                        pageSizeOptions: [20, 50, 100],
                        showTotal: (count) => t('myCredentials.count', { count }),
                        onChange: (nextPage, nextPageSize) => {
                          setPageSize(nextPageSize);
                          setPage(nextPageSize === pageSize ? nextPage : 1);
                        },
                      }}
                    />
                  ))}
              </Card>
            ),
          },
          {
            key: 'ledger',
            label: isEn ? 'Grant Ledger' : '授权与到期台账',
            children:
              activeTab === 'ledger' ? (
                <CredentialGrantLedgerPanel onGrantRevoked={reload} />
              ) : null,
          },
        ]}
      />

      <CredentialCreateModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={reload}
      />
      <CredentialRotateModal
        credential={rotateTarget}
        onClose={() => setRotateTarget(null)}
        onRotated={reload}
      />
      <GrantsDrawer
        credential={grantsTarget}
        onClose={() => setGrantsTarget(null)}
      />
      <CredentialImpactDrawer
        credential={impactTarget}
        onClose={() => setImpactTarget(null)}
        onProceedRevoke={() => {
          const target = impactTarget;
          setImpactTarget(null);
          if (target) void handleRevoke(target);
        }}
      />
    </PageCanvas>
  );
}

export default MyCredentialsPage;
