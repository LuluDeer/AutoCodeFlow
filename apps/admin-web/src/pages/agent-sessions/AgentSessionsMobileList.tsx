/**
 * Agent 会话 · 移动端卡片列表（≤768px，AR-389-02 结构级降级）。
 *
 * 从 AgentSessionsPage 外提：主组件函数体已贴 size-caps 上限，且本块是
 * 纯展示。卡片复用列表列的同源徽标/文案（statusTag / usageOf /
 * needsApprovalBadge），不复制任何取数或决策逻辑。
 */
import type { ReactNode } from 'react';
import { Button, Card, Checkbox, Tag, Typography } from 'antd';
import type { TFunction } from 'i18next';
import type { AgentSession } from '../../api/agent';
import AgentIncidentCause from '../../components/AgentIncidentCause';
import { incidentCause, incidentTitleWithTaskName } from '../../utils/incident';
import { agentKindLabel, sessionTriggerLabel } from './sessionLabels';
import { formatDateTime } from '../../utils/timeFormat';
import { needsApprovalBadge, statusTag, usageOf } from './SessionColumns';
import { batchRowDisabledTitle, batchRowSelectable, batchSessionLabel } from './sessionBatch';
import { readAssignedToUserId } from './sessionAssign';

const { Text } = Typography;

export interface AgentSessionsMobileListProps {
  rows: AgentSession[];
  pendingApprovalIds: ReadonlySet<string> | null;
  onSelect: (id: string) => void;
  emptyNode: ReactNode;
  t: TFunction;
  /** R34-C2 批量选择：传入后卡片左侧出现 Checkbox（未传 = 原样无 checkbox）。 */
  selectedIds?: ReadonlySet<string>;
  onToggleSelect?: (id: string, checked: boolean) => void;
  selectionDisabled?: boolean;
}

export default function AgentSessionsMobileList({
  rows,
  pendingApprovalIds,
  onSelect,
  emptyNode,
  t,
  selectedIds,
  onToggleSelect,
  selectionDisabled,
}: AgentSessionsMobileListProps) {
  if (rows.length === 0) return <>{emptyNode}</>;
  return (
    <>
      {rows.map((s) => (
        <Card key={s.id} size="small" className="as-card" data-selected={selectedIds?.has(s.id)}>
          <div className="as-card-head">
            {onToggleSelect && (
              <Checkbox
                data-testid={`session-batch-mobile-check-${s.id}`}
                checked={selectedIds?.has(s.id) ?? false}
                disabled={selectionDisabled || !batchRowSelectable(s, pendingApprovalIds)}
                title={batchRowDisabledTitle(s, pendingApprovalIds, t)}
                aria-label={t('agents.batch.selectRow', { label: batchSessionLabel(s) })}
                onChange={(e) => onToggleSelect(s.id, e.target.checked)}
              />
            )}
            <div style={{ flex: 1, minWidth: 0 }}>
              <Text strong className="as-card-title">
                {s.title ? incidentTitleWithTaskName(s, s.title) : agentKindLabel(s.kind, t)}
              </Text>
              {incidentCause(s) && <Text type="secondary" style={{ display: 'block', fontSize: 12 }} ellipsis>
                <AgentIncidentCause session={s} prefix />
              </Text>}
            </div>
            {statusTag(s.status, t)}
          </div>
          <div className="as-card-meta">
            {needsApprovalBadge(s, pendingApprovalIds) && (
              <span className="cx-pill cx-pill--warning">{t('agents.approvalBadge')}</span>
            )}
            <span>{agentKindLabel(s.kind, t)}</span>
            {s.triggerSource && <span className="as-trigger">{sessionTriggerLabel(s.triggerSource, t)}</span>}
            {readAssignedToUserId(s) !== null && (
              <Tag
                color="cyan"
                data-testid="agent-session-assignee-badge"
                style={{ marginInlineEnd: 0 }}
              >
                {t('agents.assign.badge', {
                  userId: readAssignedToUserId(s) as number,
                })}
              </Tag>
            )}
          </div>
          <div className="as-card-usage">{t('agents.col.usage')} · {usageOf(s, t)}</div>
          <div className="as-card-foot">
            <span>{t('agents.col.startedAt_colon')}{formatDateTime(s.startedAt)}</span>
            <Button size="small" onClick={() => onSelect(s.id)}>
              {t('sops.view')}
            </Button>
          </div>
        </Card>
      ))}
    </>
  );
}
