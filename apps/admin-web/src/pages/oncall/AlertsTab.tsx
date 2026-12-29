import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Input, Select, Space, Table, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { ackAlert, listAlertLogs, routeAlert } from './api';
import StateError from '../../components/StateError';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import type {
  AlertLogStatus,
  AlertRouteLog,
  AlertSeverity,
  RouteAlertResult,
} from './types';

const SEVERITIES: AlertSeverity[] = ['info', 'warning', 'critical'];

const LOG_STATUSES: AlertLogStatus[] = [
  'routed',
  'acknowledged',
  'escalated',
  'deduped',
  'unmatched',
];

const STATUS_TAG_COLOR: Record<AlertLogStatus, string> = {
  routed: 'processing',
  acknowledged: 'success',
  escalated: 'error',
  deduped: 'default',
  unmatched: 'volcano',
};

const SEVERITY_TAG_COLOR: Record<AlertSeverity, string> = {
  info: 'blue',
  warning: 'gold',
  critical: 'red',
};

type AlertLogSnapshot = {
  status: AlertLogStatus | undefined;
  rows: AlertRouteLog[];
};

/**
 * 「告警处理」Tab：手动触发测试告警、查看与按状态筛选路由日志（含 unmatched）、确认 ack。
 */
export function AlertsTab() {
  const { t } = useTranslation();
  const [title, setTitle] = useState('');
  const [source, setSource] = useState('');
  const [severity, setSeverity] = useState<AlertSeverity>('warning');
  const [result, setResult] = useState<RouteAlertResult | null>(null);
  const [ackId, setAckId] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [statusFilter, setStatusFilter] = useState<AlertLogStatus | undefined>(
    undefined,
  );
  const [logSnapshot, setLogSnapshot] = useState<AlertLogSnapshot | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<unknown>(null);
  const logOwnerRef = useRef<{ status: AlertLogStatus | undefined } | null>(null);
  const logReadSeqRef = useRef(0);

  useLayoutEffect(() => {
    const owner = { status: statusFilter };
    logOwnerRef.current = owner;
    return () => {
      logOwnerRef.current = null;
      logReadSeqRef.current += 1;
    };
  }, [statusFilter]);

  const loadLogs = useCallback(async () => {
    const owner = logOwnerRef.current;
    if (!owner) return;
    const readSeq = ++logReadSeqRef.current;
    setLogsLoading(true);
    setLogsError(null);
    try {
      const items = await listAlertLogs({ status: owner.status, limit: 100 });
      if (logOwnerRef.current !== owner || logReadSeqRef.current !== readSeq) return;
      setLogSnapshot({
        status: owner.status,
        rows: Array.isArray(items) ? items : [],
      });
    } catch (err) {
      if (logOwnerRef.current !== owner || logReadSeqRef.current !== readSeq) return;
      setLogsError(err);
      showApiError(err);
    } finally {
      if (logOwnerRef.current === owner && logReadSeqRef.current === readSeq) {
        setLogsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs, statusFilter]);

  const trigger = async () => {
    if (!title.trim()) {
      message.warning(t('oncall.alert.form.title'));
      return;
    }
    setSubmitting(true);
    try {
      const res = await routeAlert({
        title: title.trim(),
        source: source.trim() || undefined,
        severity,
      });
      setResult(res);
      void loadLogs();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const ack = async (id: string) => {
    try {
      const log = await ackAlert(id);
      message.success(t('oncall.alert.ackSuccess'));
      setResult((prev) =>
        prev && prev.log.id === id ? { ...prev, log } : prev,
      );
      setLogSnapshot((prev) =>
        prev
          ? { ...prev, rows: prev.rows.map((row) => (row.id === id ? log : row)) }
          : prev,
      );
      return log;
    } catch (err) {
      showApiError(err);
      return null;
    }
  };

  const ackById = async () => {
    const id = ackId.trim();
    if (!id) return;
    await ack(id);
  };

  const severityOptions = SEVERITIES.map((v) => ({
    value: v,
    label: t(`oncall.rule.severity.${v}`),
  }));

  const statusFilterOptions = LOG_STATUSES.map((s) => ({
    value: s,
    label: t(`oncall.alert.status.${s}`),
  }));

  const renderStatus = (status: AlertLogStatus) => (
    <Tag color={STATUS_TAG_COLOR[status]}>{t(`oncall.alert.status.${status}`)}</Tag>
  );

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Space size="middle" wrap>
        <Input
          placeholder={t('oncall.alert.form.title')}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={255}
          style={{ width: 260 }}
        />
        <Input
          placeholder={t('oncall.alert.form.source')}
          value={source}
          onChange={(e) => setSource(e.target.value)}
          maxLength={128}
          style={{ width: 180 }}
        />
        <Select
          value={severity}
          style={{ width: 130 }}
          onChange={(v) => setSeverity(v)}
          options={severityOptions}
        />
        <Button type="primary" loading={submitting} onClick={() => void trigger()}>
          {t('oncall.alert.trigger')}
        </Button>
      </Space>

      {result && (
        <Space orientation="vertical" size="small">
          <Typography.Text strong>{t('oncall.alert.result.title')}</Typography.Text>
          <Space wrap>
            <span>
              {t('oncall.alert.result.id')}: {result.log.id}
            </span>
            <span>
              {t('oncall.alert.result.status')}: {renderStatus(result.log.status)}
            </span>
            <span>{formatDateTime(result.log.createdAt)}</span>
            {result.deduped && <Tag>{t('oncall.alert.result.deduped')}</Tag>}
            {result.log.ackedAt == null &&
              (result.log.status === 'routed' ||
                result.log.status === 'escalated') && (
                <Button size="small" onClick={() => void ack(result.log.id)}>
                  {t('oncall.alert.result.ack')}
                </Button>
              )}
          </Space>
        </Space>
      )}

      <Space size="middle" wrap>
        <Input
          placeholder={t('oncall.alert.ackIdPlaceholder')}
          value={ackId}
          onChange={(e) => setAckId(e.target.value)}
          style={{ width: 280 }}
        />
        <Button onClick={() => void ackById()}>{t('oncall.alert.result.ack')}</Button>
      </Space>

      <Space size="middle" wrap>
        <Select<AlertLogStatus>
          allowClear
          placeholder={t('oncall.alert.result.status')}
          value={statusFilter}
          onChange={(v) => setStatusFilter(v)}
          options={statusFilterOptions}
          style={{ minWidth: 180 }}
          data-testid="oncall-alert-status-filter"
        />
        <Button
          loading={logsLoading}
          onClick={() => void loadLogs()}
          data-testid="oncall-alert-logs-refresh"
        >
          {t('oncall.alert.logsRefresh')}
        </Button>
      </Space>

      {logsError ? (
        <StateError error={logsError} onRetry={() => void loadLogs()} />
      ) : (
        <Table<AlertRouteLog>
        rowKey="id"
        size="small"
        loading={logsLoading}
        dataSource={
          logSnapshot && logSnapshot.status === statusFilter
            ? logSnapshot.rows
            : []
        }
        pagination={{ pageSize: 20, showSizeChanger: false }}
        columns={[
          {
            title: t('oncall.alert.result.status'),
            dataIndex: 'status',
            width: 120,
            render: (value: AlertLogStatus) => renderStatus(value),
          },
          {
            title: t('oncall.rule.column.minSeverity'),
            dataIndex: 'severity',
            width: 90,
            render: (value: AlertSeverity) => (
              <Tag color={SEVERITY_TAG_COLOR[value]}>
                {t(`oncall.rule.severity.${value}`)}
              </Tag>
            ),
          },
          {
            title: t('oncall.alert.form.title'),
            dataIndex: 'title',
            ellipsis: true,
          },
          {
            title: t('oncall.alert.form.source'),
            dataIndex: 'source',
            width: 140,
            render: (value: string | null) => value ?? '-',
          },
          {
            title: t('oncall.rule.column.name'),
            dataIndex: 'ruleName',
            width: 150,
            render: (value: string | null) => value ?? '-',
          },
          {
            title: t('oncall.alert.col.dedup'),
            dataIndex: 'dedupCount',
            width: 72,
          },
          {
            title: t('oncall.alert.col.time'),
            dataIndex: 'createdAt',
            width: 170,
            render: (value: string) => formatDateTime(value),
          },
          {
            title: t('oncall.schedule.column.actions'),
            key: 'actions',
            width: 110,
            render: (_: unknown, row: AlertRouteLog) =>
              row.ackedAt == null &&
              (row.status === 'routed' || row.status === 'escalated') ? (
                <Button size="small" onClick={() => void ack(row.id)}>
                  {t('oncall.alert.result.ack')}
                </Button>
              ) : (
                '-'
              ),
          },
        ]}
        />
      )}
    </Space>
  );
}
