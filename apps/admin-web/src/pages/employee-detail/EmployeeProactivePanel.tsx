import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Space, Switch, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import type { TFunction } from 'i18next';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  fetchProactiveMute,
  fetchProactiveReports,
  setProactiveMute,
} from '../../api/employee-desk';
import LoadingState from '../../components/LoadingState';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import { useRaceGuard } from '../../utils/raceGuard';
import '../../i18n';

const { Text } = Typography;

/** 记录列表固定 20/页（与收件箱同口径）。 */
const REPORT_PAGE_SIZE = 20;

/** 记录状态 → 词条键（逐值字面量 t()，i18n 守卫静态可判）。 */
function statusLabel(t: TFunction, status: string): string {
  switch (status) {
    case 'sent':
      return t('empDetail.proactive.status.sent');
    case 'suppressed_rate_limited':
      return t('empDetail.proactive.status.suppressedRateLimited');
    case 'suppressed_muted':
      return t('empDetail.proactive.status.suppressedMuted');
    default:
      return status;
  }
}

/** 信号 → 词条键（同上，逐值字面量）。 */
function signalLabel(t: TFunction, signal: string): string {
  switch (signal) {
    case 'work_item_failed':
      return t('empDetail.proactive.signal.workItemFailed');
    case 'budget_exceeded':
      return t('empDetail.proactive.signal.budgetExceeded');
    case 'sla_timeout':
      return t('empDetail.proactive.signal.slaTimeout');
    case 'approval_overdue':
      return t('empDetail.proactive.signal.approvalOverdue');
    default:
      return signal;
  }
}

/** 抑制类状态统一配色（发送 = 绿，抑制 = 灰/橙）。 */
function statusTone(status: string): string {
  if (status === 'sent') return 'green';
  if (status === 'suppressed_rate_limited') return 'orange';
  return 'default';
}

interface ReportRow {
  id: string;
  signal: string;
  status: string;
  suppressReason: string | null;
  title: string;
  createdAt: string;
}

/**
 * 员工详情「主动汇报」面板（Phase 3 最小主动闭环，R38）。
 *
 * 两件事：
 *   1. **静音开关**（员工 × 当前用户一格）：开启后只落记录不推送站内通知；
 *   2. **汇报记录**（含被抑制的行）：回答「我为什么没收到」，抑制原因直接可读。
 * 开关与记录都是当前登录用户视角，面板不做他人视图。
 */
export default function EmployeeProactivePanel({
  employeeId,
}: {
  employeeId: string;
}) {
  const { t } = useTranslation();
  const raceGuard = useRaceGuard();

  const [muted, setMuted] = useState<boolean | null>(null);
  const [records, setRecords] = useState<{ data: ReportRow[]; total: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(async () => {
    const seq = raceGuard.next();
    setLoading(true);
    setLoadError(null);
    try {
      const [muteState, page] = await Promise.all([
        fetchProactiveMute(employeeId),
        fetchProactiveReports(employeeId, { pageSize: REPORT_PAGE_SIZE }),
      ]);
      if (!raceGuard.isLatest(seq)) return;
      setMuted(muteState.muted);
      setRecords({ data: page.data as ReportRow[], total: page.total });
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

  const toggleMute = async (next: boolean) => {
    setSaving(true);
    try {
      const saved = await setProactiveMute(employeeId, next);
      setMuted(saved.muted);
      message.success(t('empDetail.proactive.muteSaved'));
    } catch (err: unknown) {
      showApiError(err, t('empDetail.proactive.muteSaveFail'));
    } finally {
      setSaving(false);
    }
  };

  const columns: TableProps<ReportRow>['columns'] = [
    {
      title: t('empDetail.proactive.col.createdAt'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 180,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('empDetail.proactive.col.signal'),
      dataIndex: 'signal',
      key: 'signal',
      width: 160,
      render: (value: string) => signalLabel(t, value),
    },
    {
      title: t('empDetail.proactive.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 130,
      render: (value: string, record: ReportRow) => (
        <Tag
          color={statusTone(value)}
          data-testid={`employee-proactive-status-${record.id}`}
          data-status={value}
        >
          {statusLabel(t, value)}
        </Tag>
      ),
    },
    {
      title: t('empDetail.proactive.col.reason'),
      dataIndex: 'suppressReason',
      key: 'suppressReason',
      render: (value: string | null) =>
        value ? <Text type="secondary">{value}</Text> : '—',
    },
  ];

  return (
    <Card
      variant="borderless"
      title={t('empDetail.proactive.title')}
      data-testid="employee-proactive-panel"
      extra={
        <Button
          icon={<ReloadOutlined aria-hidden />}
          disabled={loading}
          onClick={() => void load()}
        >
          {t('empDetail.refresh')}
        </Button>
      }
    >
      <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        <Space align="center" size={12}>
          <Switch
            checked={muted === true}
            loading={saving || muted === null}
            disabled={saving || muted === null}
            onChange={(next) => void toggleMute(next)}
            data-testid="employee-proactive-mute-switch"
          />
          <Text strong>{t('empDetail.proactive.muteLabel')}</Text>
        </Space>
        <Text type="secondary">{t('empDetail.proactive.muteHint')}</Text>

        {loading && <LoadingState size="small" ariaLabel={t('feedback.loading.ariaLabel')} />}
        {loadError !== null && !loading && (
          <StateError error={loadError} title={t('empDetail.proactive.error')} onRetry={load} />
        )}
        {records && !loading && loadError === null && (records.data.length > 0 ? (
          <Table<ReportRow>
            rowKey="id"
            dataSource={records.data}
            columns={columns}
            pagination={false}
            scroll={{ x: 'max-content' }}
            size="small"
          />
        ) : (
          <Alert
            type="info"
            showIcon
            title={t('empDetail.proactive.empty')}
          />
        ))}
      </Space>
    </Card>
  );
}
