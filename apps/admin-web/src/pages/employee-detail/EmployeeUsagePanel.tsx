import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Empty,
  Space,
  Spin,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { DownloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  downloadEmployeeUsageCsv,
  fetchEmployeeUsage,
  type EmployeeUsage,
  type EmployeeUsageSession,
} from '../../api/employees';
import { message } from '../../utils/toast';
import { useRaceGuard } from '../../utils/raceGuard';
import { useIsMobile } from '../../hooks/useIsMobile';
import { formatDateTime } from '../../utils/timeFormat';
import StateError from '../../components/StateError';
import PageSkeleton from '../../components/PageSkeleton';
import '../../i18n';

const { Text } = Typography;

/** RangePicker 受控值类型（未选 / 清除为 null）。 */
type RangeValue = [Dayjs, Dayjs] | null;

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

interface MobileUsageCardsProps {
  sessions: EmployeeUsageSession[];
  loading: boolean;
}

/**
 * R10-06：≤768px 的会话卡片列表（与 grants/audit 的 MOBILE-CARD-01 同口径）。
 * 关键列——最近活跃时间 / 用户 / 状态 / 标题——全部首屏可达，不再依赖整页横滑。
 */
function MobileUsageCards({ sessions, loading }: MobileUsageCardsProps) {
  const { t } = useTranslation();
  if (loading) {
    return (
      <div style={{ textAlign: 'center', padding: 24 }}>
        <Spin />
      </div>
    );
  }
  if (sessions.length === 0) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={t('empDetail.usage.empty')}
      />
    );
  }
  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      {sessions.map((row) => (
        <Card
          key={row.sessionId}
          size="small"
          data-testid="usage-mobile-card"
          title={
            <Space wrap>
              <Tag color={SESSION_STATUS_TONE[row.status] ?? 'default'}>{row.status}</Tag>
              <Text strong>
                {row.username || (row.userId != null ? String(row.userId) : t('empDetail.usage.systemPrincipal'))}
              </Text>
            </Space>
          }
        >
          <Space orientation="vertical" size={6} style={{ width: '100%' }}>
            <div>
              <Text type="secondary">{`${t('empDetail.usage.col.lastActiveAt')}: `}</Text>
              {row.lastActiveAt ? formatDateTime(row.lastActiveAt) : <Text type="secondary">—</Text>}
            </div>
            <div>
              <Text type="secondary">{`${t('empDetail.usage.col.title')}: `}</Text>
              {row.title || <Text type="secondary">—</Text>}
            </div>
          </Space>
        </Card>
      ))}
    </Space>
  );
}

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
  const isMobile = useIsMobile();
  const raceGuard = useRaceGuard();

  const [result, setResult] = useState<EmployeeUsage | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  // 切片 C：时间窗筛选（日期粒度；清空 = 服务端缺省近 30 天）。
  const [range, setRange] = useState<RangeValue>(null);
  const [filter, setFilter] = useState<{ from?: string; to?: string }>({});
  // 导出状态：防重入；截断时内联 warning 带出上限行数。
  const [exporting, setExporting] = useState(false);
  const [exportTruncatedLimit, setExportTruncatedLimit] = useState<number | null>(null);

  const load = useCallback(async () => {
    const seq = raceGuard.next();
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchEmployeeUsage(employeeId, {
        from: filter.from,
        to: filter.to,
      });
      if (!raceGuard.isLatest(seq)) return;
      setResult(res);
    } catch (err: unknown) {
      if (!raceGuard.isLatest(seq)) return;
      setLoadError(err);
    } finally {
      if (raceGuard.isLatest(seq)) setLoading(false);
    }
  }, [employeeId, raceGuard, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 应用时间窗：两端齐全才带 from/to；清除后回落服务端缺省近 30 天。 */
  const applyRange = (dates: RangeValue, dateStrings: [string, string]) => {
    setRange(dates);
    setExportTruncatedLimit(null);
    if (dates && dates[0] && dates[1]) {
      setFilter({ from: dateStrings[0], to: dateStrings[1] });
    } else {
      setFilter({});
    }
  };

  /** 快捷「近 30 天」：显式落一个 30 天窗口（与服务端缺省口径一致）。 */
  const applyLast30Days = () => {
    const end = dayjs();
    applyRange([end.subtract(30, 'day'), end], [
      end.subtract(30, 'day').format('YYYY-MM-DD'),
      end.format('YYYY-MM-DD'),
    ]);
  };

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    setExportTruncatedLimit(null);
    try {
      const exported = await downloadEmployeeUsageCsv(employeeId, filter);
      if (exported?.truncated) {
        const limit = exported.limit ?? 10_000;
        setExportTruncatedLimit(limit);
        message.warning(t('empDetail.usage.exportTruncated', { limit }));
      }
    } catch {
      message.error(t('empDetail.usage.exportFail'));
    } finally {
      setExporting(false);
    }
  };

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
        const identity = row.username ?? (row.userId != null ? String(row.userId) : null);
        if (!identity) return <Text type="secondary">{t('empDetail.usage.systemPrincipal')}</Text>;
        return (
          <Text ellipsis={{ tooltip: identity }} style={{ maxWidth: 140, wordBreak: 'break-word' }}>
            {identity}
          </Text>
        );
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

      <Space style={{ marginBottom: 12 }} wrap>
        <DatePicker.RangePicker
          value={range}
          allowClear
          placeholder={[
            t('empDetail.usage.filterFrom'),
            t('empDetail.usage.filterTo'),
          ]}
          onChange={(dates, dateStrings) =>
            applyRange(dates as RangeValue, dateStrings as [string, string])
          }
        />
        <Button onClick={applyLast30Days}>
          {t('empDetail.usage.last30Days')}
        </Button>
        <Button
          icon={<DownloadOutlined />}
          loading={exporting}
          disabled={exporting}
          onClick={() => void handleExport()}
        >
          {t('empDetail.usage.exportCsv')}
        </Button>
      </Space>

      {exportTruncatedLimit !== null && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          title={t('empDetail.usage.exportTruncated', {
            limit: exportTruncatedLimit,
          })}
        />
      )}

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
      ) : isMobile ? (
        <MobileUsageCards sessions={sessions} loading={loading} />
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
