import { useState } from 'react';
import { Button, Input, Select, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { ackAlert, routeAlert } from './api';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { formatDateTime } from '../../utils/timeFormat';
import type { AlertRouteLog, AlertSeverity, RouteAlertResult } from './types';

const SEVERITIES: AlertSeverity[] = ['info', 'warning', 'critical'];

/**
 * 「告警处理」Tab：手动触发测试告警、查看最近一次路由结果并确认 ack。
 * 后端暂无告警记录列表查询接口；本 Tab 以触发响应 + 按 id 确认收口。
 */
export function AlertsTab() {
  const { t } = useTranslation();
  const [title, setTitle] = useState('');
  const [source, setSource] = useState('');
  const [severity, setSeverity] = useState<AlertSeverity>('warning');
  const [result, setResult] = useState<RouteAlertResult | null>(null);
  const [ackId, setAckId] = useState('');
  const [submitting, setSubmitting] = useState(false);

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

  const renderStatus = (log: AlertRouteLog) => (
    <Tag>{t(`oncall.alert.status.${log.status}`)}</Tag>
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
              {t('oncall.alert.result.status')}: {renderStatus(result.log)}
            </span>
            <span>{formatDateTime(result.log.createdAt)}</span>
            {result.deduped && <Tag>{t('oncall.alert.result.deduped')}</Tag>}
            {result.log.ackedAt == null && (
              <Button size="small" onClick={() => void ack(result.log.id)}>
                {t('oncall.alert.result.ack')}
              </Button>
            )}
          </Space>
        </Space>
      )}

      <Space size="middle">
        <Input
          placeholder={t('oncall.alert.ackIdPlaceholder')}
          value={ackId}
          onChange={(e) => setAckId(e.target.value)}
          style={{ width: 280 }}
        />
        <Button onClick={() => void ackById()}>{t('oncall.alert.result.ack')}</Button>
      </Space>
    </Space>
  );
}
