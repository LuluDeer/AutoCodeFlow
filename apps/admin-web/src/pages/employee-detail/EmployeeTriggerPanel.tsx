import { useCallback, useEffect, useState } from 'react';
import type { HTMLAttributes } from 'react';
import { Button, Card, Empty, Space, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  employeesApi,
  type EmployeeRunItem,
  type EmployeeRunListResponse,
  type EmployeeTrigger,
} from '../../api/employees';
import StateError from '../../components/StateError';
import PageSkeleton from '../../components/PageSkeleton';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import '../../i18n';

const { Text } = Typography;

/** 「最近运行」分页固定 20（契约 §2.2）。 */
const RUN_PAGE_SIZE = 20;

/** 运行状态标签配色（与使用情况面板同口径）。 */
const RUN_STATUS_TONE: Record<string, string> = {
  pending: 'default',
  running: 'blue',
  waiting_input: 'orange',
  succeeded: 'green',
  failed: 'red',
  cancelled: 'default',
};

interface EmployeeTriggerPanelProps {
  /** 员工详情路由参数；面板自取定时计划与最近运行。 */
  employeeId: string;
}

/**
 * 员工详情「定时运行」面板（R351 切片 B，契约 §2.2）。
 *
 * 只读展示两条运营视角：
 *   - 定时计划：cron / timezone / 启用状态 / 下次运行 / 上次运行；
 *   - 最近运行：employee_run 会话的状态 / 标题 / 触发来源 / 创建时间（分页 20）。
 * 三态由面板自持：首屏骨架 / 空态（无触发器、无运行）/ 错误重试。
 */
export default function EmployeeTriggerPanel({ employeeId }: EmployeeTriggerPanelProps) {
  const { t } = useTranslation();
  const raceGuard = useRaceGuard();

  const [triggers, setTriggers] = useState<EmployeeTrigger[] | null>(null);
  const [runs, setRuns] = useState<EmployeeRunListResponse | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(
    async (targetPage: number) => {
      const seq = raceGuard.next();
      setLoading(true);
      setLoadError(null);
      try {
        const [triggerRows, runPage] = await Promise.all([
          employeesApi.getEmployeeTriggers(employeeId),
          employeesApi.getEmployeeRuns(employeeId, {
            page: targetPage,
            pageSize: RUN_PAGE_SIZE,
          }),
        ]);
        if (!raceGuard.isLatest(seq)) return;
        setTriggers(triggerRows ?? []);
        setRuns(runPage);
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
    void load(page);
  }, [load, page]);

  /** 运行状态本地化：逐状态字面量 t()，避免动态键（i18n 守卫静态可判）。 */
  const statusLabel = (status: string) => {
    switch (status) {
      case 'pending':
        return t('empDetail.triggers.status.pending');
      case 'running':
        return t('empDetail.triggers.status.running');
      case 'waiting_input':
        return t('empDetail.triggers.status.waiting_input');
      case 'succeeded':
        return t('empDetail.triggers.status.succeeded');
      case 'failed':
        return t('empDetail.triggers.status.failed');
      case 'cancelled':
        return t('empDetail.triggers.status.cancelled');
      default:
        return status;
    }
  };

  const triggerColumns: TableProps<EmployeeTrigger>['columns'] = [
    {
      title: t('empDetail.triggers.col.cronExpression'),
      dataIndex: 'cronExpression',
      key: 'cronExpression',
      width: 170,
      render: (value: string) => <Text code>{value}</Text>,
    },
    {
      title: t('empDetail.triggers.col.timezone'),
      dataIndex: 'timezone',
      key: 'timezone',
      width: 160,
    },
    {
      title: t('empDetail.triggers.col.enabled'),
      dataIndex: 'enabled',
      key: 'enabled',
      width: 110,
      render: (value: boolean) => (
        <Tag color={value ? 'green' : 'default'}>
          {value ? t('empDetail.triggers.yes') : t('empDetail.triggers.no')}
        </Tag>
      ),
    },
    {
      title: t('empDetail.triggers.col.nextRunAt'),
      dataIndex: 'nextRunAt',
      key: 'nextRunAt',
      width: 180,
      render: (value: string | null | undefined) =>
        value ? formatDateTime(value) : <Text type="secondary">—</Text>,
    },
    {
      title: t('empDetail.triggers.col.lastRunAt'),
      dataIndex: 'lastRunAt',
      key: 'lastRunAt',
      width: 180,
      render: (value: string | null | undefined) =>
        value ? (
          formatDateTime(value)
        ) : (
          <Text type="secondary">{t('empDetail.triggers.never')}</Text>
        ),
    },
  ];

  const runColumns: TableProps<EmployeeRunItem>['columns'] = [
    {
      title: t('empDetail.triggers.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 120,
      render: (value: string) => (
        <Tag color={RUN_STATUS_TONE[value] ?? 'default'} data-status={value}>
          {statusLabel(value)}
        </Tag>
      ),
    },
    {
      title: t('empDetail.triggers.col.title'),
      dataIndex: 'title',
      key: 'title',
      ellipsis: true,
      render: (value: string | null | undefined) =>
        value ? value : <Text type="secondary">—</Text>,
    },
    {
      title: t('empDetail.triggers.col.triggerSource'),
      dataIndex: 'triggerSource',
      key: 'triggerSource',
      width: 190,
      render: (value: string) => <Text code>{value}</Text>,
    },
    {
      title: t('empDetail.triggers.col.createdAt'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 180,
      render: (value: string | null | undefined) =>
        value ? formatDateTime(value) : <Text type="secondary">—</Text>,
    },
  ];

  const triggerRows = triggers ?? [];
  const runRows = runs?.data ?? [];
  const firstLoad = triggers === null && runs === null && loadError === null;

  return (
    <Card
      variant="borderless"
      style={{ marginTop: 16 }}
      title={t('empDetail.triggers.title')}
      data-testid="employee-trigger-panel"
    >
      {firstLoad ? (
        <PageSkeleton variant="table" rows={4} />
      ) : loadError !== null ? (
        <StateError
          error={loadError}
          title={t('empDetail.triggers.error')}
          onRetry={() => void load(page)}
        />
      ) : (
        <>
          <Space style={{ marginBottom: 12 }} wrap>
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void load(page)}
            >
              {t('empDetail.triggers.retry')}
            </Button>
          </Space>

          <div
            data-testid="employee-trigger-schedule-section"
            style={{ marginBottom: 24 }}
          >
            <Text strong style={{ display: 'block', marginBottom: 12 }}>
              {t('empDetail.triggers.scheduleTitle')}
            </Text>
            <div data-testid="employee-trigger-schedule-table">
              <Table<EmployeeTrigger>
                rowKey="id"
                size="middle"
                dataSource={triggerRows}
                columns={triggerColumns}
                loading={loading}
                pagination={false}
                scroll={{ x: 760 }}
                onRow={(record) =>
                  ({
                    'data-testid': `employee-trigger-row-${record.id}`,
                  }) as HTMLAttributes<HTMLTableRowElement>
                }
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={t('empDetail.triggers.emptyTriggers')}
                    />
                  ),
                }}
              />
            </div>
          </div>

          <div data-testid="employee-trigger-runs-section">
            <Text strong style={{ display: 'block', marginBottom: 12 }}>
              {t('empDetail.triggers.runsTitle')}
            </Text>
            <div data-testid="employee-trigger-runs-table">
              <Table<EmployeeRunItem>
                rowKey="sessionId"
                size="middle"
                dataSource={runRows}
                columns={runColumns}
                loading={loading}
                scroll={{ x: 760 }}
                onRow={(record) =>
                  ({
                    'data-testid': `employee-run-row-${record.sessionId}`,
                  }) as HTMLAttributes<HTMLTableRowElement>
                }
                pagination={{
                  current: runs?.page ?? page,
                  pageSize: runs?.pageSize ?? RUN_PAGE_SIZE,
                  total: runs?.total ?? 0,
                  showSizeChanger: false,
                  showTotal: (total) =>
                    t('empDetail.triggers.total', { total }),
                  onChange: (nextPage) => setPage(nextPage),
                }}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={t('empDetail.triggers.empty')}
                    />
                  ),
                }}
              />
            </div>
          </div>
        </>
      )}
    </Card>
  );
}
