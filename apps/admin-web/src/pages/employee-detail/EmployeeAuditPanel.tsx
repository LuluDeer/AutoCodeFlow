import { useCallback, useEffect, useState } from 'react';
import { Button, Card, Empty, Pagination, Space, Spin, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  AUDIT_ACTION_PAGE_SIZE,
  listAuditActions,
  type AuditActionListItem,
  type PaginatedAuditActions,
} from '../../api/audit-actions';
import { useRaceGuard } from '../../utils/raceGuard';
import { useIsMobile } from '../../hooks/useIsMobile';
import { formatDateTime } from '../../utils/timeFormat';
import StateError from '../../components/StateError';
import PageSkeleton from '../../components/PageSkeleton';
import '../../i18n';

const { Text } = Typography;

interface EmployeeAuditPanelProps {
  /** 员工详情路由参数；作为 `GET /audit-actions?employeeId=` 的过滤条件。 */
  employeeId: string;
}

/**
 * 员工详情「求值审计」面板（R285 audit_action 读面的首个消费方）。
 *
 * 独立组件承载「列表 + 分页 + 错误/空态」整条交互，`EmployeeDetailPage` 只负责
 * 接线，避免详情页主函数继续膨胀。口径与任务书一致：
 *   - 固定 `pageSize=50`（后端默认值），页码从 1 起；
 *   - 列：createdAt / principalId / capabilityId / decision / reasonCode /
 *     argsHash / threadId；
 *   - decision 三色 Tag：allow 绿、ask 橙、deny 红；
 *   - 加载失败 `StateError` + 重试；空态明确「暂无求值审计记录」。
 *
 * 只渲染已持久化摘要：argsHash 是可复制的 64 位 sha256，不提供参数展开。
 *
 * R290-D：≤768px 时 `useIsMobile` 触发结构级卡片降级（首屏直见 decision /
 * reasonCode / capabilityId / createdAt），桌面 Table 路径保持原样。
 */
export default function EmployeeAuditPanel({ employeeId }: EmployeeAuditPanelProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const raceGuard = useRaceGuard();

  const [page, setPage] = useState(1);
  const [result, setResult] = useState<PaginatedAuditActions | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const loadPage = useCallback(
    async (targetPage: number) => {
      const seq = raceGuard.next();
      setLoading(true);
      setLoadError(null);
      try {
        const res = await listAuditActions({
          employeeId,
          page: targetPage,
          pageSize: AUDIT_ACTION_PAGE_SIZE,
        });
        if (!raceGuard.isLatest(seq)) return;
        setResult(res);
      } catch (err: unknown) {
        if (!raceGuard.isLatest(seq)) return;
        setLoadError(err);
      } finally {
        if (raceGuard.isLatest(seq)) setLoading(false);
      }
    },
    [employeeId, raceGuard],
  );

  useEffect(() => {
    void loadPage(page);
  }, [loadPage, page]);

  const decisionTag = (decision: AuditActionListItem['decision']) => {
    const tone = decision === 'allow' ? 'green' : decision === 'ask' ? 'orange' : 'red';
    return <Tag color={tone}>{t(`empDetail.audit.decision.${decision}`)}</Tag>;
  };

  const nullableText = (value: string | null | undefined) =>
    value ? (
      <Text copyable={{ text: value }} ellipsis={{ tooltip: value }} style={{ maxWidth: 200 }}>
        {value}
      </Text>
    ) : (
      <Text type="secondary">—</Text>
    );

  const columns: TableProps<AuditActionListItem>['columns'] = [
    {
      title: t('empDetail.audit.col.createdAt'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 170,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('empDetail.audit.col.principalId'),
      dataIndex: 'principalId',
      key: 'principalId',
      width: 150,
    },
    {
      title: t('empDetail.audit.col.capabilityId'),
      dataIndex: 'capabilityId',
      key: 'capabilityId',
      width: 200,
    },
    {
      title: t('empDetail.audit.col.decision'),
      dataIndex: 'decision',
      key: 'decision',
      width: 90,
      render: (value: AuditActionListItem['decision']) => decisionTag(value),
    },
    {
      title: t('empDetail.audit.col.reasonCode'),
      dataIndex: 'reasonCode',
      key: 'reasonCode',
      width: 150,
      render: (value: string | null) =>
        value ? <Text code>{value}</Text> : <Text type="secondary">—</Text>,
    },
    {
      title: t('empDetail.audit.col.argsHash'),
      dataIndex: 'argsHash',
      key: 'argsHash',
      width: 220,
      render: (value: string) => (
        <Text copyable={{ text: value }} ellipsis={{ tooltip: value }} style={{ maxWidth: 200 }}>
          {value}
        </Text>
      ),
    },
    {
      title: t('empDetail.audit.col.threadId'),
      dataIndex: 'threadId',
      key: 'threadId',
      width: 170,
      render: (value: string | null) => nullableText(value),
    },
  ];

  const rows = result?.data ?? [];
  const currentPage = result?.page ?? page;

  /**
   * MOBILE-CARD-01：≤768px 结构级降级为卡片列表（对齐 NodeManagementPage 先例）。
   * 390px 首屏必须直接可见 decision 三色 Tag / capabilityId / createdAt /
   * reasonCode；argsHash 与 threadId 作为次要信息置后，不制造横向滚动。
   */
  const renderMobileCards = () => {
    if (loading) {
      return (
        <div style={{ textAlign: 'center', padding: 24 }}>
          <Spin />
        </div>
      );
    }
    if (rows.length === 0) {
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('empDetail.audit.empty')}
        />
      );
    }
    return (
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        {rows.map((row) => (
          <Card
            key={row.id}
            size="small"
            data-testid="audit-mobile-card"
            title={
              <Space wrap>
                {decisionTag(row.decision)}
                <Text strong>{row.capabilityId}</Text>
              </Space>
            }
          >
            <Space orientation="vertical" size={6} style={{ width: '100%' }}>
              <div>
                <Text type="secondary">{`${t('empDetail.audit.col.createdAt')}: `}</Text>
                {formatDateTime(row.createdAt)}
              </div>
              <div>
                <Text type="secondary">{`${t('empDetail.audit.col.reasonCode')}: `}</Text>
                {row.reasonCode ? (
                  <Text code>{row.reasonCode}</Text>
                ) : (
                  <Text type="secondary">—</Text>
                )}
              </div>
              <div>
                <Text type="secondary">{`${t('empDetail.audit.col.principalId')}: `}</Text>
                {row.principalId || <Text type="secondary">—</Text>}
              </div>
              <div>
                <Text type="secondary">{`${t('empDetail.audit.col.argsHash')}: `}</Text>
                {nullableText(row.argsHash)}
              </div>
              <div>
                <Text type="secondary">{`${t('empDetail.audit.col.threadId')}: `}</Text>
                {nullableText(row.threadId)}
              </div>
            </Space>
          </Card>
        ))}
      </Space>
    );
  };

  return (
    <div>
      <Space style={{ marginBottom: 12 }} wrap>
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void loadPage(page)}>
          {t('empDetail.audit.refresh')}
        </Button>
        <Text type="secondary">{t('empDetail.audit.desc')}</Text>
      </Space>

      {loadError !== null && (
        <StateError
          error={loadError}
          title={t('empDetail.audit.loadFail')}
          onRetry={() => void loadPage(page)}
          style={{ marginBottom: 16 }}
        />
      )}

      {loadError === null &&
        (isMobile ? (
          renderMobileCards()
        ) : loading && rows.length === 0 ? (
          // R10-08：桌面首屏加载与空态互斥——骨架期间不得露出「暂无求值审计记录」。
          <PageSkeleton variant="table" rows={4} />
        ) : (
          <Table<AuditActionListItem>
            rowKey="id"
            size="middle"
            dataSource={rows}
            columns={columns}
            loading={loading}
            scroll={{ x: 1150 }}
            pagination={{
              current: currentPage,
              pageSize: result?.pageSize ?? AUDIT_ACTION_PAGE_SIZE,
              total: result?.total ?? 0,
              showSizeChanger: false,
              showTotal: (total) => t('empDetail.audit.total', { total }),
              onChange: (nextPage) => setPage(nextPage),
            }}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={t('empDetail.audit.empty')}
                />
              ),
            }}
          />
        ))}

      {loadError === null && isMobile && (result?.total ?? 0) > 0 && (
        <Pagination
          style={{ marginTop: 16, textAlign: 'right' }}
          current={currentPage}
          pageSize={result?.pageSize ?? AUDIT_ACTION_PAGE_SIZE}
          total={result?.total ?? 0}
          showSizeChanger={false}
          showTotal={(total) => t('empDetail.audit.total', { total })}
          onChange={(nextPage) => setPage(nextPage)}
        />
      )}
    </div>
  );
}
