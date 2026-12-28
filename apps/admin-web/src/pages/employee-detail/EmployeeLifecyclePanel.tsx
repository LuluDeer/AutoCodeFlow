/**
 * W43-A：员工人事信息（入职 / 转正时间）+ 任免/异动时间线（只读，挂概览 Tab）。
 *
 * 时间线数据来自 GET /employees/:id/appointments（effectiveAt 倒序）；入职 /
 * 转正时间取自员工本体，生成类型重导前以局部视图类型补两个可空字段。
 */
import { useCallback, useEffect, useState } from 'react';
import { Card, Empty, List, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { employeesApi, type Employee } from '../../api/employees';
import StateError from '../../components/StateError';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import type {
  EmployeeAppointmentKind,
  EmployeeAppointmentRow,
} from './lifecycle-types';

const { Text } = Typography;

type LoadState = 'loading' | 'ready' | 'error';

/** 人事域视图模型：openapi 重导前补两个可空时间字段（后端 DTO 已下发）。 */
type LifecycleEmployee = Employee & {
  hiredAt?: string | null;
  regularizedAt?: string | null;
};

export default function EmployeeLifecyclePanel({
  employeeId,
  employee,
}: {
  employeeId: string;
  employee: Employee | null;
}) {
  const { t } = useTranslation();
  const raceGuard = useRaceGuard();
  const [state, setState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [rows, setRows] = useState<EmployeeAppointmentRow[]>([]);

  const lifecycle = employee as LifecycleEmployee | null;

  const load = useCallback(async () => {
    const seq = raceGuard.next();
    setState('loading');
    setLoadError(null);
    try {
      const result = await employeesApi.listAppointments(employeeId, { limit: 50 });
      if (!raceGuard.isLatest(seq)) return;
      setRows(result.data ?? []);
      setState('ready');
    } catch (err: unknown) {
      if (!raceGuard.isLatest(seq)) return;
      setLoadError(err);
      setState('error');
    }
  }, [employeeId, raceGuard]);

  useEffect(() => {
    void load();
  }, [load]);

  const kindLabel = (kind: EmployeeAppointmentKind) =>
    t(`empDetail.lifecycle.kind.${kind}`);

  return (
    <>
      <Card variant="borderless" title={t('empDetail.lifecycle.title')}>
        <List size="small" split={false}>
          <List.Item>
            <Text type="secondary">{t('empDetail.lifecycle.hiredAt')}</Text>
            <span>
              {lifecycle?.hiredAt ? formatDateTime(lifecycle.hiredAt) : '—'}
            </span>
          </List.Item>
          <List.Item>
            <Text type="secondary">{t('empDetail.lifecycle.regularizedAt')}</Text>
            <span>
              {lifecycle?.regularizedAt
                ? formatDateTime(lifecycle.regularizedAt)
                : '—'}
            </span>
          </List.Item>
        </List>
      </Card>

      <Card variant="borderless" title={t('empDetail.lifecycle.appointments')}>
        {state === 'error' ? (
          <StateError error={loadError} onRetry={load} style={{ marginBottom: 16 }} />
        ) : rows.length === 0 ? (
          <Empty description={t('empDetail.lifecycle.empty')} />
        ) : (
          <List
            dataSource={rows}
            loading={state === 'loading'}
            renderItem={(row) => (
              <List.Item>
                <Space wrap>
                  <Tag>{kindLabel(row.kind)}</Tag>
                  <span>{formatDateTime(row.effectiveAt)}</span>
                  {row.operatorId && (
                    <Text type="secondary">{row.operatorId}</Text>
                  )}
                </Space>
              </List.Item>
            )}
          />
        )}
      </Card>
    </>
  );
}
