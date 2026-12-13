/**
 * P1 S4 · 待裁决列表列定义（从页面主函数抽出，保持列表渲染职责单一）。
 * 列文案全部来自 i18n key；超时判定复用 api 层纯函数，不在此处伪造数据。
 */
import { Tag, Typography, type TableProps } from 'antd';
import type { TFunction } from 'i18next';
import {
  slaRemainingInfo,
  type DecisionStatus,
  type EmployeeDecision,
} from '../../api/employee-decisions';

export function statusLabel(t: TFunction, status: DecisionStatus): string {
  switch (status) {
    case 'decided':
      return t('empDetail.decisions.status.decided');
    case 'applied':
      return t('empDetail.decisions.status.applied');
    case 'superseded':
      return t('empDetail.decisions.status.superseded');
    default:
      return t('empDetail.decisions.status.proposed');
  }
}

function statusColor(status: DecisionStatus): string {
  switch (status) {
    case 'decided':
      return 'blue';
    case 'applied':
      return 'green';
    case 'superseded':
      return 'default';
    default:
      return 'orange';
  }
}

function shortId(value: string | null): string {
  if (!value) return '';
  return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

export function buildDecisionColumns({
  t,
  nowMs,
}: {
  t: TFunction;
  nowMs: number;
}): TableProps<EmployeeDecision>['columns'] {
  return [
    {
      title: t('empDetail.decisions.col.employee'),
      dataIndex: 'employeeId',
      key: 'employeeId',
      width: 140,
      ellipsis: true,
      render: (value: string) => (
        <span data-testid="decision-employee" title={value}>{shortId(value)}</span>
      ),
    },
    {
      title: t('empDetail.decisions.col.clone'),
      dataIndex: 'cloneId',
      key: 'cloneId',
      width: 140,
      ellipsis: true,
      render: (value: string | null) => value
        ? <span data-testid="decision-clone" title={value}>{shortId(value)}</span>
        : <Typography.Text type="secondary" data-testid="decision-clone">{t('empDetail.decisions.clone.none')}</Typography.Text>,
    },
    {
      title: t('empDetail.decisions.col.kind'),
      dataIndex: 'kind',
      key: 'kind',
      width: 82,
      render: (value: EmployeeDecision['kind']) => (
        <Tag data-testid="decision-kind" color={value === 'fact' ? 'blue' : 'purple'}>
          {value === 'fact'
            ? t('empDetail.decisions.kind.fact')
            : t('empDetail.decisions.kind.strategy')}
        </Tag>
      ),
    },
    {
      title: t('empDetail.decisions.col.question'),
      dataIndex: 'question',
      key: 'question',
      ellipsis: true,
      render: (value: string) => (
        <Typography.Text data-testid="decision-question" ellipsis={{ tooltip: value }}>
          {value}
        </Typography.Text>
      ),
    },
    {
      title: t('empDetail.decisions.col.sla'),
      key: 'sla',
      width: 130,
      render: (_: unknown, row) => {
        const info = slaRemainingInfo(row.slaAt, nowMs);
        if (!info) return <Typography.Text type="secondary">{t('empDetail.decisions.sla.none')}</Typography.Text>;
        const label = info.overdue
          ? t('empDetail.decisions.sla.overdue', { duration: info.duration })
          : t('empDetail.decisions.sla.left', { duration: info.duration });
        return (
          <span
            data-testid="decision-sla"
            style={{ color: info.overdue ? 'var(--acf-color-danger-text)' : undefined }}
          >
            {label}
          </span>
        );
      },
    },
    {
      title: t('empDetail.decisions.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 96,
      render: (value: DecisionStatus) => (
        <Tag data-testid="decision-status" color={statusColor(value)}>{statusLabel(t, value)}</Tag>
      ),
    },
  ];
}
