import type { TFunction } from 'i18next';
import type { AgentBudget } from '../../api/agent';
import { AGENT_KIND_T_KEYS, agentKindLabel as sharedKindLabel } from '../../utils/agent-label';
import { groupDigits } from '../../utils/number-format';

// Only offer kinds accepted by the session list API. Older rows can still be read.
export const filterKinds = [...Object.keys(AGENT_KIND_T_KEYS), 'plan', 'employee_run', 'employee_chat'];

export function budgetValues(budget: AgentBudget) {
  return {
    steps: budget.maxSteps,
    tokens: budget.maxTokens == null ? undefined : groupDigits(budget.maxTokens),
    tools: budget.maxToolCalls,
  };
}

export function agentKindLabel(kind: string, t: TFunction): string {
  switch (kind) {
    case 'plan': return t('agents.kind.plan');
    case 'employee_run': return t('agents.kind.employeeRun');
    case 'employee_chat': return t('agents.kind.employeeChat');
    case 'sop_assignment': return t('agents.kind.sopAssignment');
    case 'ops_agent': return t('agents.kind.opsAgent');
    default: return sharedKindLabel(kind, t);
  }
}

export function sessionTriggerLabel(source: string, t: TFunction): string {
  switch (source) {
    case 'manual': return t('agents.trigger.manual');
    case 'scheduler':
    case 'cron': return t('agents.trigger.schedule');
    case 'sop': return t('agents.trigger.sop');
    case 'web': return t('agents.trigger.web');
    default: return source || '—';
  }
}
