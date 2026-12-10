import { useCallback, useEffect, useState } from 'react';
import { Button, Card, Empty, Space, Spin, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import { DeleteOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  employeesApi,
  type CreateEmployeeGrantPayload,
  type EmployeeGrant,
} from '../../api/employees';
import type { Capability } from '../../api/capabilities';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { Modal as confirmModal } from '../../utils/modal';
import { useIsMobile } from '../../hooks/useIsMobile';
import { formatDateTime } from '../../utils/timeFormat';
import StateError from '../../components/StateError';
import EmployeeGrantCreateModal from './EmployeeGrantCreateModal';
import '../../i18n';

const { Text } = Typography;

interface EmployeeGrantsPanelProps {
  employeeId: string;
  /** 父级已加载的能力注册表（Select 选项来源，与版本编辑器同口径）。 */
  capabilities: Capability[];
  /** 父级能力列表加载错误；失败时仅提示，不阻塞授权列表。 */
  capabilitiesLoadError: unknown;
}

/**
 * 员工授权管理面板（Phase 1 切片 2）。
 *
 * 独立组件承载「列表 + 创建 + 撤销」整条交互，EmployeeDetailPage 只负责接线，
 * 避免详情页主函数体继续膨胀（体量守卫盯防）。创建表单再拆到
 * EmployeeGrantCreateModal，保持本组件主函数体在 300 行阈值内。
 *
 * 归档语义：员工归档只停定时触发与版本发布（后端守卫），**不影响授权管理**——
 * 本面板不接收 archived，创建/撤销对归档员工保持可用。
 */
export default function EmployeeGrantsPanel({
  employeeId,
  capabilities,
  capabilitiesLoadError,
}: EmployeeGrantsPanelProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();

  const [grants, setGrants] = useState<EmployeeGrant[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const fetchGrants = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const rows = await employeesApi.listGrants(employeeId);
      setGrants(rows ?? []);
    } catch (err: unknown) {
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  useEffect(() => {
    void fetchGrants();
  }, [fetchGrants]);

  const statusTag = (status: string) =>
    status === 'active' ? (
      <Tag color="green">{t('empDetail.grants.status.active')}</Tag>
    ) : (
      <Tag>{t('empDetail.grants.status.revoked')}</Tag>
    );

  const renderSubset = (subset: string[] | undefined) =>
    subset && subset.length > 0 ? (
      <Space size={[0, 4]} wrap>
        {subset.map((key) => (
          <Tag key={key}>{key}</Tag>
        ))}
      </Space>
    ) : (
      <Text type="secondary">{t('empDetail.grants.noSubset')}</Text>
    );

  const renderExpiry = (value: string | null | undefined) =>
    value ? (
      formatDateTime(value)
    ) : (
      <Text type="secondary">{t('empDetail.grants.neverExpires')}</Text>
    );

  const renderParent = (value: string | null | undefined) =>
    value ? (
      <Text copyable={{ text: value }} ellipsis style={{ maxWidth: 200 }}>
        {value}
      </Text>
    ) : (
      <Text type="secondary">—</Text>
    );

  /** 配额摘要：只展示三条已有规则名；空 / 非正整数按「不限」处理，绝不渲染 null/undefined。 */
  const renderQuota = (quota: EmployeeGrant['quota'] | undefined | null) => {
    const raw = (quota ?? {}) as Record<string, unknown>;
    const read = (key: 'dailyRuns' | 'monthlyRuns' | 'maxActive'): number | null => {
      const value = raw[key];
      return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? Math.trunc(value)
        : null;
    };
    const daily = read('dailyRuns');
    const monthly = read('monthlyRuns');
    const active = read('maxActive');
    const parts: string[] = [];
    if (daily !== null) parts.push(t('empDetail.grants.quota.daily', { count: daily }));
    if (monthly !== null) parts.push(t('empDetail.grants.quota.monthly', { count: monthly }));
    if (active !== null) parts.push(t('empDetail.grants.quota.maxActive', { count: active }));
    return parts.length > 0 ? (
      <Text>{parts.join(' · ')}</Text>
    ) : (
      <Text type="secondary">{t('empDetail.grants.quota.unlimited')}</Text>
    );
  };

  const revokeButton = (grant: EmployeeGrant, block = false) =>
    grant.status === 'active' ? (
      <Button
        type="link"
        size="small"
        danger
        block={block}
        icon={<DeleteOutlined />}
        loading={revokingId === grant.id}
        onClick={() => handleRevokeClick(grant)}
      >
        {t('empDetail.grants.revoke')}
      </Button>
    ) : null;

  const columns: TableProps<EmployeeGrant>['columns'] = [
    {
      title: t('empDetail.grants.col.userId'),
      dataIndex: 'userId',
      key: 'userId',
      width: 80,
    },
    {
      title: t('empDetail.grants.col.capabilitySubset'),
      dataIndex: 'capabilitySubset',
      key: 'capabilitySubset',
      width: 200,
      render: (value: string[] | undefined) => renderSubset(value),
    },
    {
      title: t('empDetail.grants.col.quota'),
      dataIndex: 'quota',
      key: 'quota',
      width: 180,
      render: (value: EmployeeGrant['quota'] | undefined) => renderQuota(value),
    },
    {
      title: t('empDetail.grants.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 90,
      render: (value: string) => statusTag(value),
    },
    {
      title: t('empDetail.grants.col.expiryAt'),
      dataIndex: 'expiryAt',
      key: 'expiryAt',
      width: 140,
      render: (value: string | null | undefined) => renderExpiry(value),
    },
    {
      title: t('empDetail.grants.col.grantedAt'),
      dataIndex: 'grantedAt',
      key: 'grantedAt',
      width: 140,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('empDetail.grants.col.parentGrantId'),
      dataIndex: 'parentGrantId',
      key: 'parentGrantId',
      width: 160,
      render: (value: string | null | undefined) => renderParent(value),
    },
    {
      title: t('empDetail.grants.col.actions'),
      key: 'actions',
      width: 90,
      render: (_: unknown, record: EmployeeGrant) => revokeButton(record),
    },
  ];

  const openCreate = () => setCreateOpen(true);

  const handleCreate = async (payload: CreateEmployeeGrantPayload) => {
    setCreating(true);
    try {
      await employeesApi.createGrant(employeeId, payload);
      message.success(t('empDetail.grants.createDone'));
      setCreateOpen(false);
      await fetchGrants();
    } catch (err: unknown) {
      showApiError(err, t('empDetail.grants.createFail'));
    } finally {
      setCreating(false);
    }
  };

  async function doRevoke(grant: EmployeeGrant) {
    setRevokingId(grant.id);
    try {
      await employeesApi.revokeGrant(employeeId, grant.id);
      message.success(t('empDetail.grants.revokeDone'));
      await fetchGrants();
    } catch (err: unknown) {
      showApiError(err, t('empDetail.grants.revokeFail'));
    } finally {
      setRevokingId(null);
    }
  }

  function handleRevokeClick(grant: EmployeeGrant) {
    // 二次确认走主题化 Modal 出口（utils/modal），danger 强调不可逆。
    confirmModal.confirm({
      title: t('empDetail.grants.revokeConfirmTitle'),
      content: t('empDetail.grants.revokeConfirmDesc'),
      okText: t('empDetail.grants.revokeOk'),
      okButtonProps: { danger: true },
      cancelText: t('empDetail.grants.revokeCancel'),
      onOk: () => doRevoke(grant),
    });
  }

  const renderMobileCards = () => {
    if (loading) {
      return (
        <div style={{ textAlign: 'center', padding: 24 }}>
          <Spin />
        </div>
      );
    }
    if (grants.length === 0) {
      return <Empty description={t('empDetail.grants.empty')} />;
    }
    return (
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        {grants.map((grant) => (
          <Card
            key={grant.id}
            size="small"
            title={
              <Space wrap>
                {statusTag(grant.status)}
                <Text>{`${t('empDetail.grants.col.userId')}: ${grant.userId}`}</Text>
              </Space>
            }
          >
            <Space orientation="vertical" size={6} style={{ width: '100%' }}>
              <div>
                <Text type="secondary">{`${t('empDetail.grants.col.capabilitySubset')}: `}</Text>
                {renderSubset(grant.capabilitySubset)}
              </div>
              <div>
                <Text type="secondary">{`${t('empDetail.grants.col.quota')}: `}</Text>
                {renderQuota(grant.quota)}
              </div>
              <div>
                <Text type="secondary">{`${t('empDetail.grants.col.expiryAt')}: `}</Text>
                {renderExpiry(grant.expiryAt)}
              </div>
              <div>
                <Text type="secondary">{`${t('empDetail.grants.col.grantedAt')}: `}</Text>
                {formatDateTime(grant.grantedAt)}
              </div>
              <div>
                <Text type="secondary">{`${t('empDetail.grants.col.parentGrantId')}: `}</Text>
                {renderParent(grant.parentGrantId)}
              </div>
              {revokeButton(grant, true)}
            </Space>
          </Card>
        ))}
      </Space>
    );
  };

  return (
    <div>
      <Space style={{ marginBottom: 12 }} wrap>
        <Button type="primary" ghost icon={<PlusOutlined />} onClick={openCreate}>
          {t('empDetail.grants.create')}
        </Button>
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void fetchGrants()}>
          {t('empDetail.refresh')}
        </Button>
        <Text type="secondary">{t('empDetail.grants.desc')}</Text>
      </Space>

      {loadError !== null && (
        <StateError
          error={loadError}
          title={t('empDetail.grants.loadFail')}
          onRetry={() => void fetchGrants()}
          style={{ marginBottom: 16 }}
        />
      )}

      {loadError === null &&
        (isMobile ? (
          renderMobileCards()
        ) : (
          <Table<EmployeeGrant>
            rowKey="id"
            size="middle"
            dataSource={grants}
            columns={columns}
            loading={loading}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            scroll={{ x: 1040 }}
            locale={{ emptyText: t('empDetail.grants.empty') }}
          />
        ))}

      <EmployeeGrantCreateModal
        open={createOpen}
        creating={creating}
        capabilities={capabilities}
        capabilitiesLoadError={capabilitiesLoadError}
        onOk={(payload) => void handleCreate(payload)}
        onCancel={() => setCreateOpen(false)}
      />
    </div>
  );
}
