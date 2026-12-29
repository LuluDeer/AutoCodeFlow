/**
 * 员工的一天（Wave 63 · 合同 docs/plan/digital-employee-closeloop-v1.md §2/§4）。
 *
 * 路由：/employee-desk/:employeeId/day（lead 在 router.tsx 统一接线；gate 单元 employeeDay）。
 * 数据：GET /api/employee-desk/:employeeId/day —— 一次请求返回全部区块；
 * 任一区块读取失败只会在 degraded 里记名并给降级值，本页对缺失字段做归一化。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Space } from 'antd';
import { MessageOutlined, ReloadOutlined, SendOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';

import {
  fetchEmployeeDay,
  listDeliveryNoticeStates,
  replayDeliveryNotice,
} from '../../api/employeeDay';
import PageHeader from '../../components/PageHeader';
import PageSkeleton from '../../components/PageSkeleton';
import StateError from '../../components/StateError';
import { PageCanvas } from '../../components/ui/page-kit';
import { employeeWorkbenchHash } from '../../routes/workbench-employee-link';
import { employeeDayBlockLabel } from './employeeDayLabels';
import {
  EmployeeDayApprovalsCard,
  EmployeeDayCapabilityCard,
  EmployeeDayCostCard,
  EmployeeDayDeliveriesCard,
  EmployeeDayEmployeeCard,
  EmployeeDayPresenceCard,
  EmployeeDayWorkItemsCard,
} from './EmployeeDaySections';
import {
  normalizeDeliveryNoticeMap,
  normalizeEmployeeDay,
  type EmployeeDay,
  type EmployeeDayDeliveryNotice,
} from './types';
import './employee-day.css';

export default function EmployeeDayPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const params = useParams<{ employeeId: string }>();
  const employeeId = params.employeeId ?? '';
  const [day, setDay] = useState<EmployeeDay | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [noticeByDelivery, setNoticeByDelivery] = useState<
    Record<string, EmployeeDayDeliveryNotice>
  >({});
  const [replayTarget, setReplayTarget] = useState<string | null>(null);
  const [replayingId, setReplayingId] = useState<string | null>(null);
  const [replayError, setReplayError] = useState<unknown>(null);
  const seqRef = useRef(0);

  /**
   * 交付回执是「增强信息」：读失败只意味着回执行暂时不显示，
   * 不得把员工的一天主体拖成错误页（软失败）。
   */
  const loadNotices = useCallback(async (signal?: AbortSignal) => {
    try {
      const raw = await listDeliveryNoticeStates(signal);
      setNoticeByDelivery(normalizeDeliveryNoticeMap(raw));
    } catch {
      setNoticeByDelivery({});
    }
  }, []);

  const load = useCallback(
    (signal?: AbortSignal) => {
      if (!employeeId) {
        seqRef.current += 1;
        setLoading(false);
        setError({});
        return;
      }
      const seq = ++seqRef.current;
      setLoading(true);
      setError(null);
      void loadNotices(signal);
      fetchEmployeeDay(employeeId, signal)
        .then((raw) => {
          if (seq !== seqRef.current) return;
          setDay(normalizeEmployeeDay(raw));
          setLoading(false);
        })
        .catch((err: unknown) => {
          if (seq !== seqRef.current) return;
          if (signal?.aborted) return;
          setError(err);
          setLoading(false);
        });
    },
    [employeeId, loadNotices],
  );

  const handleReplayNotice = useCallback(
    async (deliveryId: string) => {
      setReplayTarget(deliveryId);
      setReplayingId(deliveryId);
      setReplayError(null);
      try {
        await replayDeliveryNotice(deliveryId);
        await loadNotices();
      } catch (err) {
        setReplayError(err);
      } finally {
        setReplayingId(null);
      }
    },
    [loadNotices],
  );

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const startSessionAllowed = day?.quickActions.startSession === true;
  const proposeDelegationAllowed = day?.quickActions.proposeDelegation === true;

  const handleStartSession = useCallback(() => {
    if (!startSessionAllowed) return;
    navigate({
      pathname: '/workbench',
      search: '',
      hash: employeeWorkbenchHash(employeeId),
    });
  }, [employeeId, navigate, startSessionAllowed]);

  const handleProposeDelegation = useCallback(() => {
    if (!proposeDelegationAllowed) return;
    navigate('/employee-delegations?box=sent');
  }, [navigate, proposeDelegationAllowed]);

  const degraded = new Set(day?.degraded ?? []);
  const isDegraded = (block: string) => degraded.has(block);
  const deliveries = (day?.deliveries ?? []).map((delivery) => ({
    ...delivery,
    notice: noticeByDelivery[delivery.id] ?? delivery.notice ?? null,
  }));

  return (
    <PageCanvas testId="employee-day-page">
      <PageHeader
        title={
          day?.employee.name
            ? t('employeeDay.titleWithName', { name: day.employee.name })
            : t('employeeDay.title')
        }
        description={t('employeeDay.subtitle')}
        breadcrumb={[
          { title: t('employeeDay.breadcrumb.employees') },
          { title: t('employeeDay.breadcrumb.day') },
        ]}
        extra={
          <Space wrap>
            <Button
              data-testid="employee-day-quick-start-session"
              icon={<MessageOutlined />}
              disabled={!startSessionAllowed}
              title={startSessionAllowed ? undefined : t('employeeDay.actions.disabledHint')}
              onClick={handleStartSession}
            >
              {t('employeeDay.actions.startSession')}
            </Button>
            <Button
              data-testid="employee-day-quick-propose-delegation"
              icon={<SendOutlined />}
              disabled={!proposeDelegationAllowed}
              title={proposeDelegationAllowed ? undefined : t('employeeDay.actions.disabledHint')}
              onClick={handleProposeDelegation}
            >
              {t('employeeDay.actions.proposeDelegation')}
            </Button>
            <Button
              data-testid="employee-day-refresh"
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => load()}
            >
              {t('employeeDay.actions.refresh')}
            </Button>
          </Space>
        }
      />

      {loading && !day ? (
        <PageSkeleton variant="cards" rows={4} />
      ) : error && !day ? (
        <div data-testid="employee-day-error">
          <StateError error={error} onRetry={() => load()} title={t('employeeDay.loadError')} />
        </div>
      ) : day ? (
        <>
          {day.degraded.length > 0 ? (
            <Alert
              type="warning"
              showIcon
              data-testid="employee-day-degraded"
              title={t('employeeDay.degraded.title')}
              description={t('employeeDay.degraded.description', {
                blocks: day.degraded
                  .map((block) => employeeDayBlockLabel(t, block))
                  .join(t('common.listSep.comma')),
              })}
            />
          ) : null}
          {error ? (
            <Alert
              type="error"
              showIcon
              data-testid="employee-day-refresh-error"
              title={t('employeeDay.loadError')}
              action={
                <Button size="small" onClick={() => load()}>
                  {t('employeeDay.actions.refresh')}
                </Button>
              }
            />
          ) : null}
          {replayError ? (
            <Alert
              type="error"
              showIcon
              data-testid="employee-day-delivery-replay-error"
              title={t('employeeDay.deliveries.notice.replayError')}
              action={
                replayTarget ? (
                  <Button
                    size="small"
                    data-testid="employee-day-delivery-replay-retry"
                    onClick={() => {
                      void handleReplayNotice(replayTarget);
                    }}
                  >
                    {t('employeeDay.actions.retry')}
                  </Button>
                ) : null
              }
            />
          ) : null}
          <div className="acf-ed-grid">
            <EmployeeDayEmployeeCard employee={day.employee} degraded={isDegraded('employee')} />
            <EmployeeDayPresenceCard presence={day.presence} degraded={isDegraded('presence')} />
            <EmployeeDayWorkItemsCard
              workItems={day.workItems}
              degraded={isDegraded('workItems')}
            />
            <EmployeeDayApprovalsCard
              approvals={day.approvals}
              degraded={isDegraded('approvals')}
            />
            <EmployeeDayDeliveriesCard
              deliveries={deliveries}
              degraded={isDegraded('deliveries')}
              onReplayNotice={(deliveryId) => {
                void handleReplayNotice(deliveryId);
              }}
              replayingId={replayingId}
            />
            <EmployeeDayCapabilityCard
              health={day.capabilityHealth}
              degraded={isDegraded('capabilityHealth')}
            />
            <EmployeeDayCostCard cost={day.cost} degraded={isDegraded('cost')} />
          </div>
        </>
      ) : null}
    </PageCanvas>
  );
}
