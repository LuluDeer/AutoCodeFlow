/**
 * Agent 会话列表 · 列定义与列内徽标（从 AgentSessionsPage 外提）。
 *
 * 外提原因：主组件函数体已到 size-caps 的 1025 行上限，compact 列集合必须
 * 有独立位置。列声明仍是纯函数，依赖 `t` / 待审批 id 集合 / 选会话回调。
 *
 * AR-389-02：<1440 收掉「触发来源 / 用量」两列，状态、会话、类型、开始时间
 * 与操作保留；1440 宽档逐列宽度与改动前一致。
 */
import { Button, Space, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { TFunction } from 'i18next';
import type { AgentSession } from '../../api/agent';
import { formatDateTime } from '../../utils/timeFormat';
import { groupDigits } from '../../utils/number-format';
import { AGENT_SESSION_STATUS_COLOR } from '../../utils/status-color';
import { agentStatusLabel } from '../../utils/agent-label';
import { agentKindLabel, sessionTriggerLabel } from './sessionLabels';
import { incidentCause, incidentTitleWithTaskName } from '../../utils/incident';
import AgentIncidentCause from '../../components/AgentIncidentCause';
import { readAssignedToUserId } from './sessionAssign';

const { Text } = Typography;

export function statusTag(status: string, t: TFunction) {
  return (
    <Tag color={AGENT_SESSION_STATUS_COLOR[status] ?? 'default'}>{agentStatusLabel(status, t)}</Tag>
  );
}

export function usageOf(s: AgentSession, t: TFunction): string {
  return t('agents.usageSummary', {
    steps: s.totalSteps,
    tokens: groupDigits(s.totalTokensIn + s.totalTokensOut),
    tools: s.totalToolCalls,
  });
}

/**
 * A1 审批闭环：waiting_input 行的「等待审批」徽标。
 *
 * waiting_input 不是「有人等审批」的充分条件：LLM 瞬时错误后自动续跑也会短暂
 * 落在该状态。只有全库待审批端点明确给出该 sessionId 才挂徽标；读不到时返回
 * false（未知不冒充有人等审批）。
 */
export function needsApprovalBadge(s: AgentSession, pendingIds: ReadonlySet<string> | null): boolean {
  return s.status === 'waiting_input' && pendingIds !== null && pendingIds.has(s.id);
}

export interface SessionColumnsOptions {
  compact: boolean;
  pendingApprovalIds: ReadonlySet<string> | null;
  onSelect: (id: string) => void;
}

export function buildSessionColumns(
  t: TFunction,
  { compact, pendingApprovalIds, onSelect }: SessionColumnsOptions,
): ColumnsType<AgentSession> {
  const columns: ColumnsType<AgentSession> = [
    {
      title: t('sops.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: compact ? 128 : 132,
      render: (v: string, s) => (
        <Space size={4} wrap>
          {statusTag(v, t)}
          {needsApprovalBadge(s, pendingApprovalIds) && (
            <span className="cx-pill cx-pill--warning" data-testid="agent-approval-pill">
              {t('agents.approvalBadge')}
            </span>
          )}
        </Space>
      ),
    },
    {
      title: t('agents.col.title'),
      key: 'title',
      minWidth: compact ? 180 : undefined,
      ellipsis: true,
      render: (_, s) => {
        const title = s.title ? incidentTitleWithTaskName(s, s.title) : agentKindLabel(s.kind, t);
        const assignedToUserId = readAssignedToUserId(s);
        return (
          <div style={{ minWidth: 0 }}>
            <Text strong ellipsis={{ tooltip: title }} style={{ display: 'block' }}>{title}</Text>
            {assignedToUserId !== null && (
              <Tag
                color="cyan"
                data-testid="agent-session-assignee-badge"
                style={{ marginTop: 4 }}
              >
                {t('agents.assign.badge', {
                  userId: assignedToUserId,
                })}
              </Tag>
            )}
            {incidentCause(s) && <Text type="secondary" style={{ display: 'block', fontSize: 12 }} ellipsis>
              <AgentIncidentCause session={s} prefix />
            </Text>}
          </div>
        );
      },
    },
    {
      title: t('agents.col.kind'),
      dataIndex: 'kind',
      key: 'kind',
      width: compact ? 110 : 130,
      render: (v: string) => agentKindLabel(v, t),
    },
    {
      title: t('agents.col.trigger'),
      dataIndex: 'triggerSource',
      key: 'triggerSource',
      width: 180,
      ellipsis: true,
      render: (source: string) => sessionTriggerLabel(source, t),
    },
    { title: t('agents.col.usage'), key: 'usage', width: 200, render: (_, s) => usageOf(s, t) },
    { title: t('agents.col.startedAt'), dataIndex: 'startedAt', key: 'startedAt', width: compact ? 150 : 170, render: (v: string | null) => formatDateTime(v) },
    {
      title: t('sops.col.actions'),
      key: 'actions',
      width: 90,
      fixed: 'right' as const,
      render: (_, s) => (
        <Button size="small" onClick={() => onSelect(s.id)}>
          {t('sops.view')}
        </Button>
      ),
    },
  ];
  if (!compact) return columns;
  return columns.filter((column) => column.key !== 'triggerSource' && column.key !== 'usage');
}
