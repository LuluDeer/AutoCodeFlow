import type { ReactNode } from 'react';
import { Typography } from 'antd';
import type { TFunction } from 'i18next';
import type { AgentSession } from '../../api/agent';
import { agentKindLabel, budgetValues, sessionTriggerLabel } from './sessionLabels';
import { statusTag, usageOf } from './SessionColumns';

interface Props {
  session: AgentSession;
  title: string | null;
  actor: string | null;
  t: TFunction;
  children: ReactNode;
}

export function SessionOverview({ session, title, actor, t, children }: Props) {
  return (
    <section className="as-overview">
      {title && <Typography.Paragraph strong ellipsis={{
        rows: 3, expandable: 'collapsible',
        symbol: expanded => expanded ? t('agents.approval.collapse') : t('agents.approval.expand'),
      }}>{title}</Typography.Paragraph>}
      <div className="as-overview-meta">
        {statusTag(session.status, t)}
        <span>{agentKindLabel(session.kind, t)}</span>
        {session.triggerSource && <span className="as-trigger">{sessionTriggerLabel(session.triggerSource, t)}</span>}
        {actor && <span>{t('agents.createdBy', { actor })}</span>}
        {children}
      </div>
      <div className="as-overview-usage">
        <strong>{t('agents.col.usage')} · {usageOf(session, t)}</strong>
        {session.budgetJson && <div>{t('agents.sessionBudget', budgetValues(session.budgetJson))}</div>}
      </div>
    </section>
  );
}
