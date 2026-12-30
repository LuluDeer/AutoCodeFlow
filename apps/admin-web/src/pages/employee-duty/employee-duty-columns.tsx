/**
 * R87-A3：值守职责列表列定义（从页面主函数抽出，保持页面职责单一、主函数 < 300 行）。
 * 列文案来自 i18n key 与 useDutyHardeningCopy 文案；效能数据由页面传入。
 */
import { Button, Popconfirm, Space, Switch, Tag, Typography, type TableProps } from 'antd';
import type { TFunction } from 'i18next';
import { formatDateTime } from '../../utils/timeFormat';
import type { DutyHardeningCopy } from './duty-hardening-copy';
import type {
  DutyCharterEffectivenessItem,
  DutyEffectivenessKpiStatus,
  DutyScopeType,
  EmployeeDutyCharter,
} from './types';

const SCOPE_TAG_COLOR: Record<DutyScopeType, string> = {
  project: 'blue',
  skill: 'geekblue',
  queue: 'purple',
  global_readonly: 'default',
};

const KPI_STATUS_COLOR: Record<DutyEffectivenessKpiStatus, string> = {
  healthy: 'success',
  noisy: 'warning',
  stepdown_recommended: 'error',
  idle: 'default',
};


/** 范围标签用静态 switch 取键（不用 t(映射[value]) 动态调用，避免新增 i18n 动态键登记）。 */
function scopeLabelText(t: TFunction, value: DutyScopeType): string {
  switch (value) {
    case 'project':
      return t('employeeDuty.scope.project');
    case 'skill':
      return t('employeeDuty.scope.skill');
    case 'queue':
      return t('employeeDuty.scope.queue');
    case 'global_readonly':
      return t('employeeDuty.scope.global_readonly');
    default:
      return value;
  }
}

export function buildEmployeeDutyColumns(params: {
  t: TFunction;
  copy: DutyHardeningCopy;
  effectivenessById: Map<string, DutyCharterEffectivenessItem>;
  runningId: string | null;
  onEdit: (row: EmployeeDutyCharter) => void;
  onToggle: (row: EmployeeDutyCharter, enabled: boolean) => void;
  onRun: (row: EmployeeDutyCharter) => void;
  onShowRuns: (row: EmployeeDutyCharter) => void;
  onDelete: (row: EmployeeDutyCharter) => void;
}): TableProps<EmployeeDutyCharter>['columns'] {
  const { t, copy, effectivenessById, runningId, onEdit, onToggle, onRun, onShowRuns, onDelete } =
    params;
  return [
    {
      title: t('employeeDuty.column.name'),
      dataIndex: 'name',
      render: (value: string) => <Typography.Text strong>{value}</Typography.Text>,
    },
    {
      title: t('employeeDuty.column.employee'),
      dataIndex: 'employeeId',
      render: (value: string) => value,
    },
    {
      title: t('employeeDuty.column.scope'),
      dataIndex: 'scopeType',
      render: (value: DutyScopeType, row) => (
        <Space orientation="vertical" size={0}>
          <Tag color={SCOPE_TAG_COLOR[value]}>{scopeLabelText(t, value)}</Tag>
          {row.scopeRef ? <Typography.Text type="secondary">{row.scopeRef}</Typography.Text> : null}
        </Space>
      ),
    },
    {
      title: t('employeeDuty.column.interval'),
      dataIndex: 'intervalMinutes',
      render: (value: number) => `${value} ${t('employeeDuty.unit.minutes')}`,
    },
    {
      title: copy.colHardening,
      key: 'hardening',
      render: (_: unknown, row) => {
        const eff = effectivenessById.get(row.id);
        const kpi = eff?.kpiStatus ?? row.lastEffectiveness?.kpiStatus;
        const cap = row.maxWorkItemsPerRound ?? eff?.maxWorkItemsPerRound;
        const quiet = row.quietReplyEnabled ?? eff?.quietReplyEnabled ?? false;
        const precheckKind = row.precheckConfig?.kind;
        const dupRisk = eff?.duplicateRiskCount ?? 0;

        return (
          <Space size={4} wrap>
            {kpi && (
              <Tag color={KPI_STATUS_COLOR[kpi]}>
                {copy.kpiStatusLabels[kpi]}
                {eff && eff.patrolRounds > 0
                  ? ` · ${Math.round(eff.actionableRate * 100)}%`
                  : ''}
              </Tag>
            )}
            {typeof cap === 'number' && (
              <Tag>{cap === 0 ? copy.badgeReadonlyCap : copy.badgeWorkItemsCap(cap)}</Tag>
            )}
            {quiet && <Tag color="cyan">{copy.badgeQuietReply}</Tag>}
            {precheckKind === 'http_health' && (
              <Tag color="geekblue">{copy.badgePrecheckHttp}</Tag>
            )}
            {precheckKind === 'backlog_threshold' && (
              <Tag color="purple">{copy.badgePrecheckBacklog}</Tag>
            )}
            {dupRisk > 0 && <Tag color="warning">{copy.badgeDupRisk(dupRisk)}</Tag>}
          </Space>
        );
      },
    },
    {
      title: t('employeeDuty.column.enabled'),
      dataIndex: 'enabled',
      render: (value: boolean, row) => (
        <Switch checked={value} onChange={(v) => onToggle(row, v)} />
      ),
    },
    {
      title: t('employeeDuty.column.lastRunAt'),
      dataIndex: 'lastRunAt',
      render: (value: string | null) => (value ? formatDateTime(value) : '-'),
    },
    {
      title: t('employeeDuty.column.actions'),
      key: 'actions',
      render: (_: unknown, row) => (
        <Space>
          <Button size="small" onClick={() => onEdit(row)}>
            {t('employeeDuty.action.edit')}
          </Button>
          <Button size="small" loading={runningId === row.id} onClick={() => onRun(row)}>
            {t('employeeDuty.action.run')}
          </Button>
          <Button size="small" onClick={() => onShowRuns(row)}>
            {t('employeeDuty.action.runs')}
          </Button>
          <Popconfirm
            title={t('employeeDuty.action.delete')}
            description={t('employeeDuty.action.confirmDelete')}
            onConfirm={() => onDelete(row)}
          >
            <Button size="small" danger>
              {t('employeeDuty.action.delete')}
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];
}
