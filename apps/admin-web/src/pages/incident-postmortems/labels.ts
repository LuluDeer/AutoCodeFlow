import type {
  IncidentActionItemStatus,
  IncidentPostmortemSeverity,
  IncidentPostmortemStatus,
} from './types';

export const INCIDENT_POSTMORTEM_SEVERITIES: IncidentPostmortemSeverity[] = ['sev1', 'sev2', 'sev3'];
export const INCIDENT_POSTMORTEM_STATUSES: IncidentPostmortemStatus[] = ['draft', 'review', 'published'];
export const INCIDENT_POSTMORTEM_ITEM_STATUSES: IncidentActionItemStatus[] = [
  'open',
  'in_progress',
  'done',
  'cancelled',
];

const STATUS_COLORS: Record<IncidentPostmortemStatus, string> = {
  draft: 'default',
  review: 'processing',
  published: 'success',
};

const SEVERITY_COLORS: Record<IncidentPostmortemSeverity, string> = {
  sev1: 'red',
  sev2: 'orange',
  sev3: 'blue',
};

const ITEM_STATUS_COLORS: Record<IncidentActionItemStatus, string> = {
  open: 'default',
  in_progress: 'processing',
  done: 'success',
  cancelled: 'warning',
};

export const statusColor = (s: IncidentPostmortemStatus): string => STATUS_COLORS[s] ?? 'default';
export const severityColor = (s: IncidentPostmortemSeverity): string => SEVERITY_COLORS[s] ?? 'default';
export const itemStatusColor = (s: IncidentActionItemStatus): string => ITEM_STATUS_COLORS[s] ?? 'default';
