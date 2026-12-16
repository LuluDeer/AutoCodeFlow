import type { TFunction } from 'i18next';
import type { DecisionStatus } from '../../../api/employee-decisions';
import type { WorkItemState } from '../../../api/employee-work-items';
import type { Employee } from '../../../api/employees';
import type { CloneStatus, CockpitSection } from './types';

export function shortId(value: string | null | undefined): string {
  if (!value) return '';
  return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

export function displayName(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function firstDisplayableString(value: unknown, depth = 0): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  if (depth >= 4 || value === null || typeof value !== 'object') return null;
  for (const entry of Array.isArray(value) ? value : Object.values(value)) {
    const found = firstDisplayableString(entry, depth + 1);
    if (found) return found;
  }
  return null;
}

export function truncateSummary(text: string, max = 80): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function decisionStatusLabel(t: TFunction, status: DecisionStatus): string {
  switch (status) {
    case 'decided':
      return t('workbench.cockpit.decision.status.decided');
    case 'applied':
      return t('workbench.cockpit.decision.status.applied');
    case 'superseded':
      return t('workbench.cockpit.decision.status.superseded');
    default:
      return t('workbench.cockpit.decision.status.proposed');
  }
}

export function decisionStatusColor(status: DecisionStatus): string {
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

/** 分身状态文案/颜色：桌面表格与移动卡片共用，避免两处语义漂移。 */
export function cloneStatusLabel(t: TFunction, status: CloneStatus): string {
  switch (status) {
    case 'provisioning':
      return t('workbench.cockpit.clone.status.provisioning');
    case 'active':
      return t('workbench.cockpit.clone.status.active');
    case 'paused':
      return t('workbench.cockpit.clone.status.paused');
    default:
      return t('workbench.cockpit.clone.status.revoked');
  }
}

export function cloneStatusColor(status: CloneStatus): string {
  if (status === 'active') return 'green';
  if (status === 'provisioning') return 'blue';
  if (status === 'paused') return 'orange';
  return 'default';
}

export function decisionKindLabel(t: TFunction, kind: string): string {
  return kind === 'fact'
    ? t('workbench.cockpit.decision.kind.fact')
    : t('workbench.cockpit.decision.kind.strategy');
}

export function workItemStateLabel(t: TFunction, state: WorkItemState): string {
  switch (state) {
    case 'created':
      return t('workbench.cockpit.work.state.created');
    case 'assigned':
      return t('workbench.cockpit.work.state.assigned');
    case 'running':
      return t('workbench.cockpit.work.state.running');
    case 'blocked':
      return t('workbench.cockpit.work.state.blocked');
    case 'escalated':
      return t('workbench.cockpit.work.state.escalated');
    case 'done':
      return t('workbench.cockpit.work.state.done');
    case 'failed':
      return t('workbench.cockpit.work.state.failed');
    case 'cancelled':
      return t('workbench.cockpit.work.state.cancelled');
    default:
      return state;
  }
}

export function workItemStateColor(state: WorkItemState): string {
  switch (state) {
    case 'created':
    case 'cancelled':
      return 'default';
    case 'assigned':
      return 'cyan';
    case 'running':
      return 'blue';
    case 'blocked':
      return 'orange';
    case 'escalated':
      return 'volcano';
    case 'done':
      return 'green';
    case 'failed':
      return 'red';
    default:
      return 'default';
  }
}

export function workItemSourceLabel(t: TFunction, source: string): string {
  switch (source) {
    case 'trigger':
      return t('workbench.cockpit.work.source.trigger');
    case 'parent':
      return t('workbench.cockpit.work.source.parent');
    case 'peer':
      return t('workbench.cockpit.work.source.peer');
    default:
      return t('workbench.cockpit.work.source.human');
  }
}

export function orgGradeLabel(t: TFunction, grade: string): string {
  return grade === 'L2'
    ? t('workbench.cockpit.org.grade.L2')
    : t('workbench.cockpit.org.grade.L1');
}

export function orgStatusLabel(t: TFunction, status: string): string {
  switch (status) {
    case 'draft':
      return t('workbench.cockpit.org.status.draft');
    case 'published':
      return t('workbench.cockpit.org.status.published');
    case 'archived':
      return t('workbench.cockpit.org.status.archived');
    default:
      return status;
  }
}

export function orgStatusColor(status: string): string {
  return status === 'published' ? 'green' : 'default';
}

export function employeeTitle(employee: Employee | undefined): string | null {
  if (!employee) return null;
  const record = employee as unknown as Record<string, unknown>;
  return displayName(typeof record.title === 'string' ? record.title : undefined);
}

export function employeeSelectLabel(employee: Employee, t: TFunction): string {
  const title = employeeTitle(employee);
  return title ? `${employee.name} · ${title}` : `${employee.name} · ${t('workbench.cockpit.employee.short')}`;
}

export function sectionLabel(t: TFunction, section: CockpitSection): string {
  switch (section) {
    case 'decisions':
      return t('workbench.cockpit.section.decisions');
    case 'work-items':
      return t('workbench.cockpit.section.workItems');
    case 'org':
      return t('workbench.cockpit.section.org');
    default:
      return t('workbench.cockpit.section.clones');
  }
}

export function sectionDescription(t: TFunction, section: CockpitSection): string {
  switch (section) {
    case 'decisions':
      return t('workbench.cockpit.desc.decisions');
    case 'work-items':
      return t('workbench.cockpit.desc.workItems');
    case 'org':
      return t('workbench.cockpit.desc.org');
    default:
      return t('workbench.cockpit.desc.clones');
  }
}
