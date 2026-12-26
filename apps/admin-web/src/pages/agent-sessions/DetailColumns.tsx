/**
 * Agent 会话详情抽屉 · 步骤表与子会话表列定义（从 AgentSessionsPage 外提）。
 *
 * 纯声明，只依赖 t / 待审批 id 集合 / 选会话回调；外提后主组件函数体与
 * 文件分支密度都回到体量基线的余量内。
 */
import { Button, Space, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { TFunction } from 'i18next';
import type { AgentSession, AgentStep } from '../../api/agent';
import { agentKindLabel, agentStepRoleLabel } from '../../utils/agent-label';
import { incidentTitleWithTaskName } from '../../utils/incident';
import { needsApprovalBadge, statusTag, usageOf } from './SessionColumns';
import { formatStepCostMicroUsd, stepPromptVersionLabel } from './stepCostLabel';

const { Text } = Typography;

export function buildStepColumns(t: TFunction): ColumnsType<AgentStep> {
  return [
    { title: '#', dataIndex: 'seq', width: 56 },
    {
      title: t('agents.col.role'),
      dataIndex: 'role',
      width: 90,
      render: (v: string) => agentStepRoleLabel(v, t),
    },
    {
      title: t('agents.col.content'),
      // rc-table 的 ellipsis 自动 title 取自渲染后的截断串（这里只有 200 字），
      // hover 读不到完整摘要；关掉原生 title，全文交给下方 Text 的 ellipsis.tooltip。
      // 反证用例：__tests__/agent-sessions-step-content-tooltip.test.tsx。
      ellipsis: { showTitle: false },
      render: (_, s) => {
        const full = s.summary ?? s.content ?? '';
        return (
          <Text style={{ fontSize: 12 }} ellipsis={{ tooltip: full }}>
            {full.slice(0, 200)}
          </Text>
        );
      },
    },
    {
      title: t('agents.col.model'),
      width: 150,
      render: (_, s) => (s.model ? `${s.provider ?? ''}/${s.model}` : '—'),
    },
    { title: t('agents.col.tok'), width: 90, render: (_, s) => `${s.tokensIn}/${s.tokensOut}` },
    // W40-6：成本与提示版本。两格都是「未记录」优先的真值表——
    // null 不允许渲染成 0 或空白（见 stepCostLabel.ts 的三态说明）。
    {
      title: t('agents.col.cost'),
      width: 110,
      render: (_, s) => formatStepCostMicroUsd(s.costMicroUsd, t),
    },
    {
      title: t('agents.col.promptVersion'),
      width: 110,
      render: (_, s) => stepPromptVersionLabel(s.promptVersion, t),
    },
    { title: t('agents.col.latency'), dataIndex: 'latencyMs', width: 80 },
  ];
}

export function buildChildColumns(
  t: TFunction,
  pendingApprovalIds: ReadonlySet<string> | null,
  selectSession: (id?: string) => void,
): ColumnsType<AgentSession> {
  return [
    {
      title: t('agents.col.title'),
      render: (_, s) => (
        <Space size={4} wrap>
          {statusTag(s.status, t)}
          {needsApprovalBadge(s, pendingApprovalIds) && <Tag color="orange">{t('agents.approvalBadge')}</Tag>}
          <Text strong>{s.title ? incidentTitleWithTaskName(s, s.title) : agentKindLabel(s.kind, t)}</Text>
        </Space>
      ),
    },
    {
      title: t('agents.col.kind'),
      dataIndex: 'kind',
      width: 120,
      render: (v: string) => agentKindLabel(v, t),
    },
    { title: t('agents.col.usage'), width: 200, render: (_, s) => <span style={{ whiteSpace: 'nowrap' }}>{usageOf(s, t)}</span> },
    {
      title: t('sops.col.actions'),
      width: 90,
      render: (_, s) => (
        <Button size="small" onClick={() => selectSession(s.id)}>
          {t('sops.view')}
        </Button>
      ),
    },
  ];
}
