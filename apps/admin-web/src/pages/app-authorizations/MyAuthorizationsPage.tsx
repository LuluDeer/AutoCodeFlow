/**
 * R39：「我的授权」页（/me/authorizations）。
 *
 * 员工在这里查看哪些第三方应用拿到了自己的授权、最近何时用过，并随时撤销。
 *
 * 状态口径：
 *  · 撤销成功后**本地把该行置为已撤销**（revokedAt = 当前时间），不再发一次列表
 *    请求：后端 DELETE 返回 204 无正文，一次往返就够，重取列表只会让整页闪一下；
 *  · 已撤销的行保留在列表里（用户需要看到「确实撤掉了哪一条」），但撤掉操作列的
 *    按钮——重复撤销对用户没有任何意义，只会换来一个 404/409；
 *  · 二次确认走 utils/modal（主题化实例）：撤销是不可逆动作，且会影响第三方应用
 *    的现有调用，不能点一下就执行。
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, Empty, Result, Space, Table, Tag, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { appAuthzApi, type MyAuthorizationItem } from './api';
import { getErrMsg, showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { confirmDanger } from '../../utils/confirmDanger';
import { formatDateTime } from '../../utils/timeFormat';
import LoadingState from '../../components/LoadingState';
import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';

const { Text } = Typography;

type ListState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; items: MyAuthorizationItem[]; total: number };

// 后端 pageSize 默认 20、上限 100：必须显式送参数，否则超过一页的授权会被静默截断。
const DEFAULT_PAGE_SIZE = 20;

export default function MyAuthorizationsPage() {
  const { t } = useTranslation();
  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  // 6 个 scope 的可解释文案与后端 APP_SCOPE_LABELS 对齐；静态 t() 调用便于 i18n 缺键守卫覆盖。
  // 未知 scope 保持原样回显，避免把新词表悄悄吞掉。
  const scopeLabels: Readonly<Record<string, string>> = {
    // i18next 默认 nsSeparator=':'，故词条键不直接带冒号，映射表以原始 scope 为索引。
    'task:read': t('appAuthz.scope.taskRead'),
    'task:trigger': t('appAuthz.scope.taskTrigger'),
    'execution:read': t('appAuthz.scope.executionRead'),
    'capability:read': t('appAuthz.scope.capabilityRead'),
    'a2a:task:create': t('appAuthz.scope.a2aTaskCreate'),
    'a2a:task:read': t('appAuthz.scope.a2aTaskRead'),
  };

  useEffect(() => {
    const controller = new AbortController();
    setList({ status: 'loading' });
    appAuthzApi
      .listAuthorizations({ page, pageSize }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setList({ status: 'ready', items: res.items, total: res.total });
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setList({ status: 'error', message: getErrMsg(err) });
      });
    return () => controller.abort();
  }, [page, pageSize, reloadToken]);

  const revoke = useCallback(
    async (row: MyAuthorizationItem) => {
      setRevokingId(row.id);
      try {
        await appAuthzApi.revokeAuthorization(row.id);
        // 本地置已撤销：后端 204 无正文，重取列表只会白闪一次。
        setList((prev) =>
          prev.status === 'ready'
            ? {
                status: 'ready',
                total: prev.total,
                items: prev.items.map((item) =>
                  item.id === row.id ? { ...item, revokedAt: new Date().toISOString() } : item,
                ),
              }
            : prev,
        );
        message.success(t('appAuthz.mine.revokeDone'));
      } catch (err: unknown) {
        showApiError(err, t('appAuthz.mine.revokeFail'));
      } finally {
        setRevokingId(null);
      }
    },
    [t],
  );

  const askRevoke = useCallback(
    async (row: MyAuthorizationItem) => {
      const confirmed = await confirmDanger({
        title: t('appAuthz.mine.revokeConfirmTitle', { app: row.appName }),
        content: t('appAuthz.mine.revokeConfirmBody'),
        confirmText: t('appAuthz.mine.revoke'),
        cancelText: t('common.cancel'),
      });
      if (confirmed) await revoke(row);
    },
    [revoke, t],
  );

  const columns = [
    {
      title: t('appAuthz.mine.colApp'),
      dataIndex: 'appName',
      key: 'appName',
      render: (_: unknown, row: MyAuthorizationItem) => (
        <Space orientation="vertical" size={0}>
          <Text strong>{row.appName}</Text>
          <Text type="secondary" code>
            {row.clientId}
          </Text>
        </Space>
      ),
    },
    {
      title: t('appAuthz.mine.colScopes'),
      dataIndex: 'scopes',
      key: 'scopes',
      render: (_: unknown, row: MyAuthorizationItem) => (
        <Space size={[4, 4]} wrap>
          {row.scopes.map((scope) => (
            <Tag key={scope} title={scope}>
              {scopeLabels[scope] ?? scope}
            </Tag>
          ))}
        </Space>
      ),
    },
    {
      title: t('appAuthz.mine.colGrantedAt'),
      dataIndex: 'grantedAt',
      key: 'grantedAt',
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('appAuthz.mine.colLastUsedAt'),
      dataIndex: 'lastUsedAt',
      key: 'lastUsedAt',
      render: (value: string | null | undefined) => (value ? formatDateTime(value) : '—'),
    },
    {
      title: t('appAuthz.mine.colStatus'),
      key: 'status',
      render: (_: unknown, row: MyAuthorizationItem) =>
        row.revokedAt ? (
          <Tag data-testid={`authz-status-${row.id}`}>{t('appAuthz.mine.statusRevoked')}</Tag>
        ) : (
          <Tag color="green" data-testid={`authz-status-${row.id}`}>
            {t('appAuthz.mine.statusActive')}
          </Tag>
        ),
    },
    {
      title: t('appAuthz.mine.colActions'),
      key: 'actions',
      render: (_: unknown, row: MyAuthorizationItem) =>
        row.revokedAt ? (
          <Text type="secondary">—</Text>
        ) : (
          <Button
            size="small"
            danger
            data-testid={`authz-revoke-${row.id}`}
            loading={revokingId === row.id}
            disabled={revokingId !== null}
            onClick={() => askRevoke(row)}
          >
            {t('appAuthz.mine.revoke')}
          </Button>
        ),
    },
  ];

  return (
    <PageCanvas testId="my-authorizations">
      <PageHeader
        title={t('appAuthz.mine.title')}
        description={t('appAuthz.mine.subtitle')}
        extra={
          <Button
            icon={<ReloadOutlined aria-hidden />}
            disabled={list.status === 'loading'}
            onClick={() => setReloadToken((value) => value + 1)}
          >
            {t('appAuthz.mine.refresh')}
          </Button>
        }
      />
      <Card variant="borderless">
        {list.status === 'loading' && (
          <LoadingState ariaLabel={t('appAuthz.mine.loading')} />
        )}
        {list.status === 'error' && (
          <Result
            status="warning"
            title={t('appAuthz.mine.loadFail')}
            subTitle={list.message}
            extra={
              <Button onClick={() => setReloadToken((value) => value + 1)}>
                {t('stateError.retry')}
              </Button>
            }
          />
        )}
        {list.status === 'ready' &&
          (list.items.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t('appAuthz.mine.empty')}
            />
          ) : (
            <Table<MyAuthorizationItem>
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
                showTotal: (count) => t('appAuthz.mine.count', { count }),
                onChange: (nextPage, nextPageSize) => {
                  setPageSize(nextPageSize);
                  // 改每页条数后回到第一页：否则 OFFSET 会落到新页长算出的旧偏移上。
                  setPage(nextPageSize === pageSize ? nextPage : 1);
                },
              }}
            />
          ))}
      </Card>
    </PageCanvas>
  );
}
