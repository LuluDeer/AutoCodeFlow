import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Card, Empty, Space, Spin, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import type { TFunction } from 'i18next';
import { DeleteOutlined, EditOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  employeesApi,
  grantIdentity,
  isGrantActive,
  type CreateEmployeeGrantPayload,
  type EmployeeGrant,
  type UpdateEmployeeGrantQuotaPayload,
} from '../../api/employees';
import type { Capability } from '../../api/capabilities';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { confirmDanger } from '../../utils/confirmDanger';
import { useIsMobile } from '../../hooks/useIsMobile';
// R30：<1440 收掉到期/授予时间/父授权 ID（1024 保住授权身份/能力/配额/状态/操作）。
import { useListTableCompact, useListTableNarrow } from '../task-list/useListTableCompact';
import { formatDateTime } from '../../utils/timeFormat';
import StateError from '../../components/StateError';
import EmployeeGrantCreateModal, {
  EmployeeGrantQuotaModal,
} from './EmployeeGrantCreateModal';
import EmployeeGrantBatchModal from './EmployeeGrantBatchModal';
import EmployeeGrantBatchRevokeModal from './EmployeeGrantBatchRevokeModal';
import GrantReachList from '../../components/employee-detail/GrantReachList';
import '../../i18n';

const { Text } = Typography;

interface EmployeeGrantsPanelProps {
  employeeId: string;
  /** 父级已加载的能力注册表（Select 选项来源，与版本编辑器同口径）。 */
  capabilities: Capability[];
  /** 父级能力列表加载错误；失败时仅提示，不阻塞授权列表。 */
  capabilitiesLoadError: unknown;
}

// ─── 行内视图小件（模块级，保持面板主函数体在 size-caps 阈值内）─────────────

/** 三分支：有效 active 绿 / revoked 默认 / expired（含 DB active 但已过期）橙。 */
const statusTag = (grant: EmployeeGrant, t: TFunction) =>
  isGrantActive(grant) ? (
    <Tag color="green">{t('empDetail.grants.status.active')}</Tag>
  ) : grant.status === 'revoked' ? (
    <Tag>{t('empDetail.grants.status.revoked')}</Tag>
  ) : (
    <Tag color="orange">{t('empDetail.grants.status.expired')}</Tag>
  );

const renderSubset = (subset: string[] | undefined, t: TFunction) =>
  subset && subset.length > 0 ? (
    <Space size={[0, 4]} wrap>
      {subset.map((key) => (
        <Tag key={key}>{key}</Tag>
      ))}
    </Space>
  ) : (
    <Text type="secondary">{t('empDetail.grants.noSubset')}</Text>
  );

const renderExpiry = (value: string | null | undefined, t: TFunction) =>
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
function renderQuota(quota: EmployeeGrant['quota'] | undefined | null, t: TFunction) {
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
}

/** 有效 active 行才提供「调整配额」入口；过期/撤销后入口随行消失。 */
const adjustButton = (
  grant: EmployeeGrant,
  t: TFunction,
  onAdjust: (grant: EmployeeGrant) => void,
  block = false,
) =>
  isGrantActive(grant) ? (
    <Button
      type="link"
      size="small"
      block={block}
      icon={<EditOutlined />}
      onClick={() => onAdjust(grant)}
    >
      {t('empDetail.grants.adjustQuota')}
    </Button>
  ) : null;

const revokeButton = (
  grant: EmployeeGrant,
  t: TFunction,
  onRevoke: (grant: EmployeeGrant) => void,
  revokingId: string | null,
  block = false,
) =>
  isGrantActive(grant) ? (
    <Button
      type="link"
      size="small"
      danger
      block={block}
      icon={<DeleteOutlined />}
      loading={revokingId === grant.id}
      onClick={() => onRevoke(grant)}
    >
      {t('empDetail.grants.revoke')}
    </Button>
  ) : null;

interface MobileGrantCardsProps {
  grants: EmployeeGrant[];
  loading: boolean;
  t: TFunction;
  revokingId: string | null;
  onAdjust: (grant: EmployeeGrant) => void;
  onRevoke: (grant: EmployeeGrant) => void;
}

function MobileGrantCards({
  grants,
  loading,
  t,
  revokingId,
  onAdjust,
  onRevoke,
}: MobileGrantCardsProps) {
  if (loading) {
    return (
      <div style={{ textAlign: 'center', padding: 24 }}>
        <Spin />
      </div>
    );
  }
  if (grants.length === 0) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={t('empDetail.grants.empty')}
      />
    );
  }
  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      {grants.map((grant) => (
        <Card
          key={grant.id}
          size="small"
          title={
            <Space wrap>
              {statusTag(grant, t)}
              <Text>{`${t('empDetail.grants.col.user')}: ${grantIdentity(grant)}`}</Text>
            </Space>
          }
        >
          <Space orientation="vertical" size={6} style={{ width: '100%' }}>
            <div>
              <Text type="secondary">{`${t('empDetail.grants.col.capabilitySubset')}: `}</Text>
              {renderSubset(grant.capabilitySubset, t)}
              <GrantReachList facts={grant} />
            </div>
            <div>
              <Text type="secondary">{`${t('empDetail.grants.col.quota')}: `}</Text>
              {renderQuota(grant.quota, t)}
            </div>
            <div>
              <Text type="secondary">{`${t('empDetail.grants.col.expiryAt')}: `}</Text>
              {renderExpiry(grant.expiryAt, t)}
            </div>
            <div>
              <Text type="secondary">{`${t('empDetail.grants.col.grantedAt')}: `}</Text>
              {formatDateTime(grant.grantedAt)}
            </div>
            <div>
              <Text type="secondary">{`${t('empDetail.grants.col.parentGrantId')}: `}</Text>
              {renderParent(grant.parentGrantId)}
            </div>
            <Space wrap style={{ width: '100%' }}>
              {adjustButton(grant, t, onAdjust, true)}
              {revokeButton(grant, t, onRevoke, revokingId, true)}
            </Space>
          </Space>
        </Card>
      ))}
    </Space>
  );
}

/**
 * 员工授权管理面板（Phase 1 切片 2）。
 *
 * 独立组件承载「列表 + 创建 + 撤销 + 调整配额」整条交互，EmployeeDetailPage 只负责接线，
 * 避免详情页主函数体继续膨胀（体量守卫盯防）。创建/调整表单拆到
 * EmployeeGrantCreateModal（两者共用 QuotaFields），行内视图小件落在模块级，
 * 保持本组件主函数体在 300 行阈值内。
 *
 * 归档语义：员工归档只停定时触发与版本发布（后端守卫），**不影响授权管理**——
 * 本面板不接收 archived，创建/撤销/调整对归档员工保持可用。
 */
export default function EmployeeGrantsPanel({
  employeeId,
  capabilities,
  capabilitiesLoadError,
}: EmployeeGrantsPanelProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const isCompactTable = useListTableCompact();
  const isNarrowTable = useListTableNarrow();

  const [grants, setGrants] = useState<EmployeeGrant[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  /** 正在调整配额的授权行（null = 弹窗关闭）；仅 active 行会被设入。 */
  const [quotaTarget, setQuotaTarget] = useState<EmployeeGrant | null>(null);
  const [updatingQuota, setUpdatingQuota] = useState(false);
  /** 读序号：每次拉取自增，晚到的旧响应不得覆盖新响应（撤销后终态复活防护）。 */
  const grantsRequestRef = useRef(0);

  const fetchGrants = useCallback(async () => {
    const requestId = ++grantsRequestRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const rows = await employeesApi.listGrants(employeeId);
      if (requestId !== grantsRequestRef.current) return;
      setGrants(rows ?? []);
    } catch (err: unknown) {
      if (requestId !== grantsRequestRef.current) return;
      setLoadError(err);
    } finally {
      if (requestId === grantsRequestRef.current) setLoading(false);
    }
  }, [employeeId]);

  useEffect(() => {
    void fetchGrants();
  }, [fetchGrants]);

  const columns: TableProps<EmployeeGrant>['columns'] = [
    {
      title: t('empDetail.grants.col.user'),
      key: 'user',
      width: isCompactTable ? 125 : 140,
      render: (_: unknown, record: EmployeeGrant) => (
        <Text ellipsis={{ tooltip: grantIdentity(record) }} style={{ maxWidth: 140, wordBreak: 'break-word' }}>
          {grantIdentity(record)}
        </Text>
      ),
    },
    {
      title: t('empDetail.grants.col.capabilitySubset'),
      dataIndex: 'capabilitySubset',
      key: 'capabilitySubset',
      width: isCompactTable ? 155 : 200,
      render: (value: string[] | undefined, record: EmployeeGrant) => (
        <>
          {renderSubset(value, t)}
          <GrantReachList facts={record} />
        </>
      ),
    },
    {
      title: t('empDetail.grants.col.quota'),
      dataIndex: 'quota',
      key: 'quota',
      width: isCompactTable ? 150 : 180,
      render: (value: EmployeeGrant['quota'] | undefined) => renderQuota(value, t),
    },
    {
      title: t('empDetail.grants.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: isCompactTable ? 80 : 90,
      render: (_: unknown, record: EmployeeGrant) => statusTag(record, t),
    },
    {
      title: t('empDetail.grants.col.expiryAt'),
      dataIndex: 'expiryAt',
      key: 'expiryAt',
      width: 140,
      render: (value: string | null | undefined) => renderExpiry(value, t),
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
      width: 180,
      fixed: 'right' as const,
      render: (_: unknown, record: EmployeeGrant) => (
        <Space size={0}>
          {adjustButton(record, t, setQuotaTarget)}
          {revokeButton(record, t, handleRevokeClick, revokingId)}
        </Space>
      ),
    },
  ];

  // R30：<1440 只留值班首查列（授权身份/能力子集/配额/状态/操作）：
  // 125+155+150+80+180=690 ≤ 726 内容宽；<1024 再收能力子集（535）；≥1440 全列恢复。
  const visibleColumns = isCompactTable
    ? columns.filter((column) => {
        const key = String(column.key);
        if (key === 'expiryAt' || key === 'grantedAt' || key === 'parentGrantId') return false;
        if (key === 'capabilitySubset') return !isNarrowTable;
        return true;
      })
    : columns;
  const scrollX = visibleColumns.reduce(
    (sum, column) => sum + (typeof column.width === 'number' ? column.width : 0),
    0,
  );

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

  /** 调整配额：PATCH 三键齐备（空输入 null 清规则），成功后必须重拉列表。 */
  const handleUpdateQuota = async (body: UpdateEmployeeGrantQuotaPayload) => {
    if (!quotaTarget) return;
    setUpdatingQuota(true);
    try {
      await employeesApi.updateEmployeeGrantQuota(employeeId, quotaTarget.id, body);
      message.success(t('empDetail.grants.quota.updated'));
      setQuotaTarget(null);
      await fetchGrants();
    } catch (err: unknown) {
      // 不吞 400（如 dailyRuns > monthlyRuns）：toast 展示后端错误码对应的本地化文案。
      showApiError(err, t('empDetail.grants.quota.updateFail'));
    } finally {
      setUpdatingQuota(false);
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
    // 二次确认走统一 confirmDanger 入口，单次 settle + danger 强调不可逆。
    void confirmDanger({
      title: t('empDetail.grants.revokeConfirmTitle'),
      content: t('empDetail.grants.revokeConfirmDesc'),
      confirmText: t('empDetail.grants.revokeOk'),
      okButtonProps: { danger: true },
      cancelText: t('empDetail.grants.revokeCancel'),
      onOk: () => doRevoke(grant),
    });
  }

  return (
    <div>
      <Space style={{ marginBottom: 12 }} wrap>
        <Button
          type="primary"
          ghost
          icon={<PlusOutlined />}
          onClick={() => setCreateOpen(true)}
        >
          {t('empDetail.grants.create')}
        </Button>
        <EmployeeGrantBatchModal employeeId={employeeId} onCreated={() => void fetchGrants()} />
        <EmployeeGrantBatchRevokeModal employeeId={employeeId} grants={grants} onRevoked={() => void fetchGrants()} />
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
          <MobileGrantCards
            grants={grants}
            loading={loading}
            t={t}
            revokingId={revokingId}
            onAdjust={setQuotaTarget}
            onRevoke={handleRevokeClick}
          />
        ) : (
          <Table<EmployeeGrant>
            rootClassName="cx-table-scroll"
            rowKey="id"
            size="middle"
            dataSource={grants}
            columns={visibleColumns}
            loading={loading}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            scroll={{ x: scrollX }}
            locale={{
              // R10-09：空态用统一 .ant-empty 表达，而不是表内一行裸文字；
              // 加载中不展示空态，避免与 Table 的 loading spinner 叠加。
              emptyText: loading ? null : (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={t('empDetail.grants.empty')}
                />
              ),
            }}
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

      <EmployeeGrantQuotaModal
        open={quotaTarget !== null}
        updating={updatingQuota}
        grant={quotaTarget}
        onOk={(body) => void handleUpdateQuota(body)}
        onCancel={() => setQuotaTarget(null)}
      />
    </div>
  );
}
