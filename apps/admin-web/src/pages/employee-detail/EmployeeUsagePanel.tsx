import { useCallback, useEffect, useState } from 'react';
import { Card, Empty, Space, Statistic, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  fetchEmployeeUsage,
  type EmployeeUsage,
  type EmployeeUsageSession,
} from '../../api/employees';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import StateError from '../../components/StateError';
import PageSkeleton from '../../components/PageSkeleton';
import '../../i18n';

const { Text } = Typography;

interface EmployeeUsagePanelProps {
  /** 员工详情路由参数；面板自取使用情况数据（props 只传 employeeId）。 */
  employeeId: string;
}

/** 会话状态标签配色（终态 / 挂起 / 运行中）。 */
const SESSION_STATUS_TONE: Record<string, string> = {
  succeeded: 'green',
  failed: 'red',
  waiting_input: 'orange',
  running: 'blue',
};

/**
 * 员工详情「使用情况」面板（切片 E，契约 §2.6）。
 *
 * 独立组件承载「KPI 三块 + 决策分布 + 最近会话表 + 三态」整条交互，
 * `EmployeeDetailPage` 只负责接线，避免详情页主函数继续膨胀：
 *   - KPI：会话数 / 使用人数 / 最近使用时间；
 *   - 决策分布：allow / ask / deny 三段标签 + 计数（后端缺项补 0）；
 *   - 最近会话表：最近活跃时间、用户、状态、标题；
 *   - 三态：加载骨架 / 空态「该员工还没有人用过」/ 错误态 + 重试。
 */
export default function EmployeeUsagePanel({ employeeId }: EmployeeUsagePanelProps) {
  const { t } = useTranslation();
  const raceGuard = useRaceGuard();

  const [result, setResult] = useState<EmployeeUsage | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(async () => {
    const seq = raceGuard.next();
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchEmployeeUsage(employeeId);
      if (!raceGuard.isLatest(seq)) return;
      setResult(res);
    } catch (err: unknown) {
      if (!raceGuard.isLatest(seq)) return;
      setLoadError(err);
    } finally {
      if (raceGuard.isLatest(seq)) setLoading(false);
    }
  }, [employeeId, raceGuard]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && result === null) {
    return <PageSkeleton variant="table" rows={4} />;
  }

  if (loadError !== null) {
    return (
      <StateError
        error={loadError}
        title={t('empDetail.usage.loadFail')}
        onRetry={() => void load()}
        style={{ marginBottom: 16 }}
      />
    );
  }

  if (!result) return null;

  const sessions = result.sessions ?? [];
  const isEmpty = result.sessionCount === 0;

  const columns: TableProps<EmployeeUsageSession>['columns'] = [
    {
      title: t('empDetail.usage.col.lastActiveAt'),
      dataIndex: 'lastActiveAt',
      key: 'lastActiveAt',
      width: 170,
      render: (value: string | null | undefined) =>
        value ? formatDateTime(value) : <Text type="secondary">—</Text>,
    },
    {
      title: t('empDetail.usage.col.user'),
      dataIndex: 'username',
      key: 'user',
      width: 140,
      render: (_: string | null | undefined, row) => {
        if (row.username) return row.username;
        if (row.userId != null) return String(row.userId);
        return <Text type="secondary">{t('empDetail.usage.systemPrincipal')}</Text>;
      },
    },
    {
      title: t('empDetail.usage.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (value: string) => (
        <Tag color={SESSION_STATUS_TONE[value] ?? 'default'}>{value}</Tag>
      ),
    },
    {
      title: t('empDetail.usage.col.title'),
      dataIndex: 'title',
      key: 'title',
      ellipsis: true,
      render: (value: string | null | undefined) =>
        value ? value : <Text type="secondary">—</Text>,
    },
  ];

  // 决策标签：三个键都是字面量 t()，避免动态键（i18n 守卫静态可判）。
  const decisions = [
    {
      key: 'allow',
      label: t('empDetail.usage.decision.allow'),
      tone: 'green',
      count: result.decisionCounts.allow,
    },
    {
      key: 'ask',
      label: t('empDetail.usage.decision.ask'),
      tone: 'orange',
      count: result.decisionCounts.ask,
    },
    {
      key: 'deny',
      label: t('empDetail.usage.decision.deny'),
      tone: 'red',
      count: result.decisionCounts.deny,
    },
  ];

  return (
    <div>
      <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
        {t('empDetail.usage.desc')}
      </Text>
      <div className="cx-stat-grid">
        <Card size="small">
          <Statistic title={t('empDetail.usage.kpi.sessionCount')} value={result.sessionCount} />
        </Card>
        <Card size="small">
          <Statistic title={t('empDetail.usage.kpi.userCount')} value={result.userCount} />
        </Card>
        <Card size="small">
          <Statistic
            title={t('empDetail.usage.kpi.lastActiveAt')}
            value={result.lastActiveAt ? formatDateTime(result.lastActiveAt) : t('empDetail.usage.neverUsed')}
          />
        </Card>
      </div>

      <Space style={{ margin: '16px 0 12px' }} wrap>
        {decisions.map((d) => (
          <Tag key={d.key} color={d.tone}>
            {d.label}：{d.count}
          </Tag>
        ))}
      </Space>

      {isEmpty ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('empDetail.usage.empty')}
        />
      ) : (
        <Table<EmployeeUsageSession>
          rowKey="sessionId"
          size="middle"
          dataSource={sessions}
          columns={columns}
          pagination={false}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('empDetail.usage.empty')}
              />
            ),
          }}
        />
      )}
    </div>
  );
}
