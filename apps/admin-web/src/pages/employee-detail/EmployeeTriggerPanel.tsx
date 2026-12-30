import { useCallback, useEffect, useState } from 'react';
import type { HTMLAttributes } from 'react';
import {
  Button,
  Card,
  Empty,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import type { TFunction } from 'i18next';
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
import { showApiError } from '../../utils/error';
import { confirmDanger } from '../../utils/confirmDanger';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import UnitBoundary from '../../i18n/UnitBoundary';
import TriggerRunHistory from './trigger-runs/TriggerRunHistory';
import '../../i18n';

/**
 * R40-S2：面板本地触发器行 = 既有 `EmployeeTrigger` 叠加熔断三字段（openapi/types
 * 为 lead 独占，不在本切片再生；后端读面已回传这三个字段，缺省按空值处理）。
 */
type PanelTrigger = EmployeeTrigger & {
  consecutiveFailures?: number;
  lastFailureAt?: string | null;
  autoPausedReason?: string | null;
};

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

/** 运行状态本地化：逐状态字面量 t()，避免动态键（i18n 守卫静态可判）。 */
function runStatusLabel(t: TFunction, status: string): string {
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
}

/** 定时计划表列配置（抽出主函数体，见 size-caps 函数体上限；渲染行为不变）。 */
function buildTriggerColumns(
  t: TFunction,
  actions: {
    pendingAction: string | null;
    confirmDisable: (trigger: EmployeeTrigger) => void;
    confirmEnable: (trigger: EmployeeTrigger) => void;
    confirmRunNow: (trigger: EmployeeTrigger) => void;
  },
): TableProps<PanelTrigger>['columns'] {
  const { pendingAction, confirmDisable, confirmEnable, confirmRunNow } =
    actions;
  return [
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
      render: (value: boolean, record: EmployeeTrigger) => (
        <Tag
          color={value ? 'green' : 'default'}
          data-testid={`employee-trigger-enabled-${record.id}`}
          data-enabled={value ? 'true' : 'false'}
        >
          {value
            ? t('empDetail.triggers.enabledState.enabled')
            : t('empDetail.triggers.enabledState.disabled')}
        </Tag>
      ),
    },
    {
      title: t('triggerRuns.col.breaker'),
      key: 'circuitBreaker',
      width: 150,
      render: (_: unknown, record: PanelTrigger) => {
        const failures = record.consecutiveFailures ?? 0;
        if (record.autoPausedReason) {
          return (
            <Tooltip title={record.autoPausedReason}>
              <Tag color="red" data-testid={`trigger-auto-paused-${record.id}`}>
                {t('triggerRuns.badge.autoPaused')}
              </Tag>
            </Tooltip>
          );
        }
        if (failures > 0) {
          return (
            <Tag color="orange" data-testid={`trigger-failures-${record.id}`}>
              {t('triggerRuns.badge.failures', { count: failures })}
            </Tag>
          );
        }
        return <Text type="secondary">—</Text>;
      },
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
    {
      title: t('empDetail.triggers.col.actions'),
      key: 'actions',
      width: 210,
      render: (_: unknown, record: EmployeeTrigger) => {
        const busy = pendingAction !== null;
        return (
          <Space size="small" wrap>
            {record.enabled ? (
              <Button
                size="small"
                danger
                disabled={busy}
                loading={pendingAction === `disable:${record.id}`}
                data-testid={`employee-trigger-disable-${record.id}`}
                onClick={() => confirmDisable(record)}
              >
                {t('empDetail.triggers.actions.disable')}
              </Button>
            ) : (
              <Button
                size="small"
                disabled={busy}
                loading={pendingAction === `enable:${record.id}`}
                data-testid={`employee-trigger-enable-${record.id}`}
                onClick={() => confirmEnable(record)}
              >
                {t('empDetail.triggers.actions.enable')}
              </Button>
            )}
            <Button
              size="small"
              type="primary"
              ghost
              disabled={busy}
              loading={pendingAction === `run:${record.id}`}
              data-testid={`employee-trigger-run-now-${record.id}`}
              onClick={() => confirmRunNow(record)}
            >
              {t('empDetail.triggers.actions.runNow')}
            </Button>
          </Space>
        );
      },
    },
  ];
}

/** 最近运行表列配置（抽出主函数体；渲染行为不变）。 */
function buildRunColumns(t: TFunction): TableProps<EmployeeRunItem>['columns'] {
  return [
    {
      title: t('empDetail.triggers.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 120,
      render: (value: string) => (
        <Tag color={RUN_STATUS_TONE[value] ?? 'default'} data-status={value}>
          {runStatusLabel(t, value)}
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
}

/**
 * 行内动作控制器：API 调用、二次确认与失败语义集中在这里，避免主组件函数体
 * 无限膨胀（size-caps 函数体上限）。成功后统一重拉 triggers + runs。
 */
function useTriggerActions(
  employeeId: string,
  page: number,
  load: (targetPage: number) => Promise<void>,
) {
  const { t } = useTranslation();
  const [pendingAction, setPendingAction] = useState<string | null>(null);

  /**
   * 成功后 toast + 重拉两表；失败 showApiError 且不刷新。
   * 异常继续向上抛：Modal.confirm 的 onOk 拒绝时确认框保留，用户可就地重试。
   */
  const runAction = async (
    kind: 'disable' | 'enable' | 'run',
    trigger: EmployeeTrigger,
  ) => {
    setPendingAction(`${kind}:${trigger.id}`);
    try {
      if (kind === 'disable') {
        await employeesApi.disableEmployeeTrigger(employeeId, trigger.id);
        message.success(t('empDetail.triggers.actions.disableDone'));
      } else if (kind === 'enable') {
        await employeesApi.enableEmployeeTrigger(employeeId, trigger.id);
        message.success(t('empDetail.triggers.actions.enableDone'));
      } else {
        const result = await employeesApi.runEmployeeTriggerNow(
          employeeId,
          trigger.id,
        );
        if (result.status === 'ran') {
          message.success(t('empDetail.triggers.actions.runDone'));
        } else {
          message.warning(t('empDetail.triggers.actions.runSkipped'));
        }
      }
      await load(page);
    } catch (err: unknown) {
      let fallback = t('empDetail.triggers.actions.runFail');
      if (kind === 'disable') {
        fallback = t('empDetail.triggers.actions.disableFail');
      } else if (kind === 'enable') {
        fallback = t('empDetail.triggers.actions.enableFail');
      }
      showApiError(err, fallback);
      throw err;
    } finally {
      setPendingAction(null);
    }
  };

  /** 二次确认走统一 confirmDanger 入口；停用为危险动作，失败保留弹窗供重试。 */
  const confirmDisable = (trigger: EmployeeTrigger) => {
    void confirmDanger({
      title: t('empDetail.triggers.actions.disableTitle'),
      content: t('empDetail.triggers.actions.disableDesc'),
      confirmText: t('empDetail.triggers.actions.disable'),
      cancelText: t('empDetail.triggers.actions.cancel'),
      okButtonProps: {
        danger: true,
        id: `employee-trigger-confirm-ok-${trigger.id}`,
      },
      keepOpenOnRejection: true,
      onOk: () => runAction('disable', trigger),
    });
  };

  const confirmEnable = (trigger: EmployeeTrigger) => {
    void confirmDanger({
      title: t('empDetail.triggers.actions.enableTitle'),
      content: t('empDetail.triggers.actions.enableDesc'),
      confirmText: t('empDetail.triggers.actions.enable'),
      cancelText: t('empDetail.triggers.actions.cancel'),
      danger: false,
      okButtonProps: {
        id: `employee-trigger-confirm-ok-${trigger.id}`,
      },
      keepOpenOnRejection: true,
      onOk: () => runAction('enable', trigger),
    });
  };

  const confirmRunNow = (trigger: EmployeeTrigger) => {
    void confirmDanger({
      title: t('empDetail.triggers.actions.runTitle'),
      content: t('empDetail.triggers.actions.runDesc'),
      confirmText: t('empDetail.triggers.actions.runNow'),
      cancelText: t('empDetail.triggers.actions.cancel'),
      danger: false,
      okButtonProps: {
        id: `employee-trigger-confirm-ok-${trigger.id}`,
      },
      keepOpenOnRejection: true,
      onOk: () => runAction('run', trigger),
    });
  };

  return { pendingAction, confirmDisable, confirmEnable, confirmRunNow };
}

/**
 * 员工详情「定时运行」面板（R351 切片 B，契约 §2.2）。
 *
 * 只读展示两条运营视角：
 *   - 定时计划：cron / timezone / 启用状态 / 下次运行 / 上次运行；
 *   - 最近运行：employee_run 会话的状态 / 标题 / 触发来源 / 创建时间（分页 20）。
 * 三态由面板自持：首屏骨架 / 空态（无触发器、无运行）/ 错误重试。
 */
export default function EmployeeTriggerPanel({
  employeeId,
}: EmployeeTriggerPanelProps) {
  const { t } = useTranslation();
  const raceGuard = useRaceGuard();

  const [triggers, setTriggers] = useState<PanelTrigger[] | null>(null);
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
          // R352：必须显式 includeDisabled 才能看到已停用行并重新启用；
          // R351 其它调用方不传，后端默认仍只返回 enabled=true（默认行为不变）。
          employeesApi.getEmployeeTriggers(employeeId, {
            includeDisabled: true,
          }),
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

  const { pendingAction, confirmDisable, confirmEnable, confirmRunNow } =
    useTriggerActions(employeeId, page, load);

  const triggerColumns = buildTriggerColumns(t, {
    pendingAction,
    confirmDisable,
    confirmEnable,
    confirmRunNow,
  });
  const runColumns = buildRunColumns(t);

  const triggerRows: PanelTrigger[] = triggers ?? [];
  const runRows = runs?.data ?? [];
  const firstLoad = triggers === null && runs === null && loadError === null;

  return (
    <Card
      variant="borderless"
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
              <Table<PanelTrigger>
                rowKey="id"
                size="middle"
                dataSource={triggerRows}
                columns={triggerColumns}
                loading={loading}
                pagination={false}
                scroll={{ x: 980 }}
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

          <UnitBoundary unit="triggerRuns">
            <TriggerRunHistory employeeId={employeeId} triggers={triggerRows} />
          </UnitBoundary>
        </>
      )}
    </Card>
  );
}
