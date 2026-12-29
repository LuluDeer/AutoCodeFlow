/**
 * 员工的一天 · 区块卡片（Wave 63 · 合同 docs/plan/digital-employee-closeloop-v1.md §2/§4）。
 *
 * 纯展示组件：数据由 EmployeeDayPage 归一化后传入；degraded 区块在卡片标题上挂
 * 「已降级」标记（data-testid=employee-day-degraded-<block>），不隐藏卡片本身。
 */
import type { ReactNode } from 'react';
import { Button, Card, Progress, Tag } from 'antd';
import { useTranslation } from 'react-i18next';

import { formatDateTime } from '../../utils/timeFormat';
import {
  deliveryStatusLabel,
  employeeDayBlockLabel,
  employeeStatusLabel,
  formatDayAmount,
} from './employeeDayLabels';
import type {
  EmployeeDayApprovalSummary,
  EmployeeDayApprovals,
  EmployeeDayCapabilityHealth,
  EmployeeDayCost,
  EmployeeDayDeliverySummary,
  EmployeeDayEmployeeSummary,
  EmployeeDayPresence,
  EmployeeDayShiftSummary,
  EmployeeDayWorkItemSummary,
  EmployeeDayWorkItems,
} from './types';

interface SectionCardProps {
  block: string;
  testId: string;
  degraded: boolean;
  children: ReactNode;
}

function SectionCard({ block, testId, degraded, children }: SectionCardProps) {
  const { t } = useTranslation();
  return (
    <Card
      size="small"
      className="acf-ed-card"
      data-testid={testId}
      title={
        <span className="acf-ed-card-heading">
          <span className="acf-ed-card-title">{employeeDayBlockLabel(t, block)}</span>
          {degraded ? (
            <Tag
              color="warning"
              className="acf-ed-degraded-tag"
              data-testid={`employee-day-degraded-${block}`}
            >
              {t('employeeDay.degraded.badge')}
            </Tag>
          ) : null}
        </span>
      }
    >
      {children}
    </Card>
  );
}

export function EmployeeDayEmployeeCard({
  employee,
  degraded,
}: {
  employee: EmployeeDayEmployeeSummary;
  degraded: boolean;
}) {
  const { t } = useTranslation();
  const rows: Array<{ key: string; label: string; value: ReactNode }> = [
    {
      key: 'title',
      label: t('employeeDay.employee.titleLabel'),
      value: employee.title ?? t('employeeDay.employee.noTitle'),
    },
    {
      key: 'status',
      label: t('employeeDay.employee.status'),
      value: <Tag>{employeeStatusLabel(t, employee.status)}</Tag>,
    },
    {
      key: 'grade',
      label: t('employeeDay.employee.grade'),
      value: employee.grade ?? '—',
    },
    {
      key: 'project',
      label: t('employeeDay.employee.project'),
      value: employee.projectId ?? t('employeeDay.employee.noProject'),
    },
  ];
  return (
    <SectionCard block="employee" testId="employee-day-section-employee" degraded={degraded}>
      <div className="acf-ed-employee">
        <div className="acf-ed-employee-name" data-testid="employee-day-employee-name">
          {employee.name || '—'}
        </div>
        <dl className="acf-ed-meta">
          {rows.map((row) => (
            <div className="acf-ed-meta-row" key={row.key}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </SectionCard>
  );
}

export function EmployeeDayPresenceCard({
  presence,
  degraded,
}: {
  presence: EmployeeDayPresence;
  degraded: boolean;
}) {
  const { t } = useTranslation();
  return (
    <SectionCard block="presence" testId="employee-day-section-presence" degraded={degraded}>
      <div className="acf-ed-presence-head">
        <Tag
          color={presence.onDuty ? 'success' : 'default'}
          data-testid="employee-day-presence-state"
        >
          {presence.onDuty ? t('employeeDay.presence.onDuty') : t('employeeDay.presence.offDuty')}
        </Tag>
        <span className="acf-ed-meta-text" data-testid="employee-day-next-shift">
          {presence.nextShiftAt
            ? t('employeeDay.presence.nextShift', { time: formatDateTime(presence.nextShiftAt) })
            : t('employeeDay.presence.noNextShift')}
        </span>
      </div>
      {presence.shifts.length === 0 ? (
        <p className="acf-ed-empty">{t('employeeDay.presence.empty')}</p>
      ) : (
        <ul className="acf-ed-list" data-testid="employee-day-shifts">
          {presence.shifts.map((shift: EmployeeDayShiftSummary) => (
            <li className="acf-ed-list-item" key={shift.id}>
              <span className="acf-ed-item-title">{shift.title || '—'}</span>
              <span className="acf-ed-item-meta">
                {t('employeeDay.presence.shiftRange', {
                  start: formatDateTime(shift.startsAt),
                  end: formatDateTime(shift.endsAt),
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

export function EmployeeDayWorkItemsCard({
  workItems,
  degraded,
}: {
  workItems: EmployeeDayWorkItems;
  degraded: boolean;
}) {
  const { t } = useTranslation();
  return (
    <SectionCard block="workItems" testId="employee-day-section-work-items" degraded={degraded}>
      <div className="acf-ed-stats">
        <div className="acf-ed-stat">
          <span className="acf-ed-stat-value" data-testid="employee-day-work-open">
            {workItems.open}
          </span>
          <span className="acf-ed-stat-label">{t('employeeDay.workItems.open')}</span>
        </div>
        <div className="acf-ed-stat">
          <span className="acf-ed-stat-value" data-testid="employee-day-work-due-soon">
            {workItems.dueSoon}
          </span>
          <span className="acf-ed-stat-label">{t('employeeDay.workItems.dueSoon')}</span>
        </div>
        <div className="acf-ed-stat">
          <span className="acf-ed-stat-value" data-testid="employee-day-work-overdue">
            {workItems.overdue}
          </span>
          <span className="acf-ed-stat-label">{t('employeeDay.workItems.overdue')}</span>
        </div>
      </div>
      {workItems.recent.length === 0 ? (
        <p className="acf-ed-empty">{t('employeeDay.workItems.empty')}</p>
      ) : (
        <>
          <div className="acf-ed-subhead">{t('employeeDay.workItems.recent')}</div>
          <ul className="acf-ed-list">
            {workItems.recent.map((item: EmployeeDayWorkItemSummary) => (
              <li
                className="acf-ed-list-item"
                key={item.id}
                data-testid={`employee-day-work-item-${item.id}`}
              >
                <span className="acf-ed-item-title">{item.title || '—'}</span>
                <span className="acf-ed-item-meta">
                  <Tag>{item.status}</Tag>
                  <span>
                    {item.dueAt
                      ? t('employeeDay.workItems.dueAt', { time: formatDateTime(item.dueAt) })
                      : t('employeeDay.workItems.noDue')}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </SectionCard>
  );
}

export function EmployeeDayApprovalsCard({
  approvals,
  degraded,
}: {
  approvals: EmployeeDayApprovals;
  degraded: boolean;
}) {
  const { t } = useTranslation();
  return (
    <SectionCard block="approvals" testId="employee-day-section-approvals" degraded={degraded}>
      <div className="acf-ed-badge-count" data-testid="employee-day-approvals-pending">
        {t('employeeDay.approvals.pending', { count: approvals.pending })}
      </div>
      {approvals.recent.length === 0 ? (
        <p className="acf-ed-empty">{t('employeeDay.approvals.empty')}</p>
      ) : (
        <>
          <div className="acf-ed-subhead">{t('employeeDay.approvals.recent')}</div>
          <ul className="acf-ed-list">
            {approvals.recent.map((item: EmployeeDayApprovalSummary) => (
              <li
                className="acf-ed-list-item"
                key={item.id}
                data-testid={`employee-day-approval-${item.id}`}
              >
                <span className="acf-ed-item-title">{item.title || '—'}</span>
                <span className="acf-ed-item-meta">
                  {item.status ? <Tag>{item.status}</Tag> : null}
                  {item.createdAt ? (
                    <span>
                      {t('employeeDay.approvals.submittedAt', {
                        time: formatDateTime(item.createdAt),
                      })}
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </SectionCard>
  );
}

/** 群回执状态（pending | sent | failed）→ 本地化标签；null 返回 null，未知值原样回显。 */
function noticeStatusLabel(t: (key: string) => string, status: string | null): string | null {
  if (!status) return null;
  switch (status) {
    case 'pending':
      return t('employeeDay.deliveries.notice.pending');
    case 'sent':
      return t('employeeDay.deliveries.notice.sent');
    case 'failed':
      return t('employeeDay.deliveries.notice.failed');
    default:
      return status;
  }
}

export function EmployeeDayDeliveriesCard({
  deliveries,
  degraded,
  onReplayNotice,
  replayingId,
}: {
  deliveries: EmployeeDayDeliverySummary[];
  degraded: boolean;
  onReplayNotice?: (deliveryId: string) => void;
  replayingId?: string | null;
}) {
  const { t } = useTranslation();
  return (
    <SectionCard block="deliveries" testId="employee-day-section-deliveries" degraded={degraded}>
      {deliveries.length === 0 ? (
        <p className="acf-ed-empty">{t('employeeDay.deliveries.empty')}</p>
      ) : (
        <ul className="acf-ed-list">
          {deliveries.map((delivery: EmployeeDayDeliverySummary) => {
            const statusLabel = deliveryStatusLabel(t, delivery.deliveryStatus);
            const notice = delivery.notice ?? null;
            const noticeLabel = noticeStatusLabel(t, notice?.status ?? null);
            return (
              <li
                className="acf-ed-list-item"
                key={delivery.id}
                data-testid={`employee-day-delivery-${delivery.id}`}
              >
                <span className="acf-ed-item-title">{delivery.title || '—'}</span>
                <span className="acf-ed-item-meta">
                  {statusLabel ? (
                    <Tag color={delivery.deliveryStatus === 'returned' ? 'default' : 'success'}>
                      {statusLabel}
                    </Tag>
                  ) : null}
                  {notice && noticeLabel ? (
                    <Tag
                      color={
                        notice.status === 'failed'
                          ? 'error'
                          : notice.status === 'sent'
                            ? 'success'
                            : 'warning'
                      }
                      data-testid={`employee-day-delivery-notice-${delivery.id}`}
                    >
                      {noticeLabel}
                    </Tag>
                  ) : null}
                  {delivery.createdAt ? <span>{formatDateTime(delivery.createdAt)}</span> : null}
                </span>
                {delivery.summary ? (
                  <span className="acf-ed-item-summary">{delivery.summary}</span>
                ) : null}
                {notice?.status === 'failed' ? (
                  <>
                    <span
                      className="acf-ed-item-summary"
                      data-testid={`employee-day-delivery-notice-error-${delivery.id}`}
                    >
                      {notice.error ?? t('employeeDay.deliveries.notice.unknownError')}
                    </span>
                    {onReplayNotice ? (
                      <Button
                        size="small"
                        loading={replayingId === delivery.id}
                        data-testid={`employee-day-delivery-replay-${delivery.id}`}
                        onClick={() => onReplayNotice(delivery.id)}
                      >
                        {t('employeeDay.deliveries.notice.replay')}
                      </Button>
                    ) : null}
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}

export function EmployeeDayCapabilityCard({
  health,
  degraded,
}: {
  health: EmployeeDayCapabilityHealth;
  degraded: boolean;
}) {
  const { t } = useTranslation();
  const percent = health.total > 0 ? Math.round((health.ready / health.total) * 100) : 0;
  return (
    <SectionCard
      block="capabilityHealth"
      testId="employee-day-section-capability"
      degraded={degraded}
    >
      {health.total === 0 ? (
        <p className="acf-ed-empty">{t('employeeDay.capability.empty')}</p>
      ) : (
        <div className="acf-ed-capability">
          <div className="acf-ed-capability-head">
            <span className="acf-ed-stat-label" data-testid="employee-day-capability-ready">
              {t('employeeDay.capability.ready', { ready: health.ready, total: health.total })}
            </span>
          </div>
          <Progress percent={percent} showInfo={false} size="small" />
          <div className="acf-ed-missing">
            <div className="acf-ed-missing-row">
              <span className="acf-ed-missing-label">
                {t('employeeDay.capability.missingGrants')}
              </span>
              <span className="acf-ed-tags" data-testid="employee-day-missing-grants">
                {health.missingGrants.length === 0 ? (
                  <span className="acf-ed-empty-inline">{t('employeeDay.capability.none')}</span>
                ) : (
                  health.missingGrants.map((key) => <Tag key={key}>{key}</Tag>)
                )}
              </span>
            </div>
            <div className="acf-ed-missing-row">
              <span className="acf-ed-missing-label">
                {t('employeeDay.capability.missingCredentials')}
              </span>
              <span className="acf-ed-tags" data-testid="employee-day-missing-credentials">
                {health.missingCredentials.length === 0 ? (
                  <span className="acf-ed-empty-inline">{t('employeeDay.capability.none')}</span>
                ) : (
                  health.missingCredentials.map((key) => <Tag key={key}>{key}</Tag>)
                )}
              </span>
            </div>
          </div>
        </div>
      )}
    </SectionCard>
  );
}

export function EmployeeDayCostCard({
  cost,
  degraded,
}: {
  cost: EmployeeDayCost;
  degraded: boolean;
}) {
  const { t } = useTranslation();
  const amountOf = (value: number | null) =>
    value === null
      ? t('employeeDay.cost.unavailable')
      : t('employeeDay.cost.value', { amount: formatDayAmount(value) });
  return (
    <SectionCard block="cost" testId="employee-day-section-cost" degraded={degraded}>
      <div className="acf-ed-stats">
        <div className="acf-ed-stat">
          <span className="acf-ed-stat-value" data-testid="employee-day-cost-today">
            {amountOf(cost.todayUsd)}
          </span>
          <span className="acf-ed-stat-label">{t('employeeDay.cost.today')}</span>
        </div>
        <div className="acf-ed-stat">
          <span className="acf-ed-stat-value" data-testid="employee-day-cost-month">
            {amountOf(cost.monthUsd)}
          </span>
          <span className="acf-ed-stat-label">{t('employeeDay.cost.month')}</span>
        </div>
      </div>
    </SectionCard>
  );
}
