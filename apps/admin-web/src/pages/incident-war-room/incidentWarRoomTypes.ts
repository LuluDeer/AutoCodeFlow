/**
 * Incident War-Room & Auto-Postmortem domain types, constants, and pure helpers.
 *
 * Mirrors the Wave 56 `/api/incident-war-room` backend DTOs 1:1.
 * All interfaces and type aliases live here (and are re-exported strictly via
 * `export type` from `apps/admin-web/src/api/incidentWarRoom.ts`) so that
 * `scripts/check-web-type-drift.mjs` stays at 0.
 */

export type BiFn = (zh: string, en: string) => string;

export const INCIDENT_SEVERITIES = ['SEV1', 'SEV2', 'SEV3', 'SEV4'] as const;
export type IncidentSeverity = (typeof INCIDENT_SEVERITIES)[number];

export const INCIDENT_WAR_ROOM_STATUSES = [
  'open',
  'mitigating',
  'monitoring',
  'resolved',
] as const;
export type IncidentWarRoomStatus = (typeof INCIDENT_WAR_ROOM_STATUSES)[number];

export const INCIDENT_ACTION_ITEM_KINDS = [
  'sop',
  'monitor',
  'patch',
  'config',
] as const;
export type IncidentActionItemKind = (typeof INCIDENT_ACTION_ITEM_KINDS)[number];

export const INCIDENT_ACTION_ITEM_STATUSES = ['open', 'done'] as const;
export type IncidentActionItemStatus =
  (typeof INCIDENT_ACTION_ITEM_STATUSES)[number];

export const INCIDENT_WAR_ROOM_EVENT_KINDS = [
  'alert',
  'triage',
  'mitigation',
  'approval',
  'decision',
  'status_change',
  'note',
] as const;
export type IncidentWarRoomEventKind =
  (typeof INCIDENT_WAR_ROOM_EVENT_KINDS)[number];

/** Event kinds exposed in the quick "Append Event" composer bar. */
export const QUICK_APPEND_EVENT_KINDS = [
  'triage',
  'mitigation',
  'decision',
  'note',
] as const;
export type QuickAppendEventKind = (typeof QUICK_APPEND_EVENT_KINDS)[number];

export interface IncidentActionItemDto {
  id: string;
  title: string;
  kind: IncidentActionItemKind;
  status: IncidentActionItemStatus;
  ownerNote?: string;
  targetRef?: string;
}

export interface IncidentActionItemInput {
  id?: string;
  title: string;
  kind: IncidentActionItemKind;
  status?: IncidentActionItemStatus;
  ownerNote?: string;
  targetRef?: string;
}

export interface IncidentWarRoomDto {
  id: string;
  projectId: string | null;
  title: string;
  severity: IncidentSeverity;
  status: IncidentWarRoomStatus;
  summary: string;
  leadUserId: number | null;
  linkedExecutionIds: string[];
  linkedSessionIds: string[];
  linkedOrchestrationRunIds: string[];
  linkedSopIds: string[];
  participatingEmployeeIds: string[];
  actionItems: IncidentActionItemDto[];
  createdBy: number | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IncidentWarRoomEventDto {
  id: string;
  warRoomId: string;
  eventKind: IncidentWarRoomEventKind;
  title: string;
  detail: string;
  sourceRef: string | null;
  actorUserId: number | null;
  actorEmployeeId: string | null;
  occurredAt: string;
  createdAt: string;
}

export interface IncidentWarRoomDetailDto extends IncidentWarRoomDto {
  events: IncidentWarRoomEventDto[];
}

export interface IncidentWarRoomListQuery {
  status?: IncidentWarRoomStatus;
  severity?: IncidentSeverity;
  projectId?: string;
  limit?: number;
}

export interface IncidentWarRoomListResponseDto {
  items: IncidentWarRoomDto[];
  total: number;
}

export interface CreateIncidentWarRoomPayload {
  title: string;
  severity?: IncidentSeverity;
  projectId?: string | null;
  summary?: string;
  leadUserId?: number | null;
  linkedExecutionIds?: string[];
  linkedSessionIds?: string[];
  linkedOrchestrationRunIds?: string[];
  linkedSopIds?: string[];
  participatingEmployeeIds?: string[];
  actionItems?: IncidentActionItemInput[];
  initialEventDetail?: string;
}

export interface UpdateIncidentWarRoomPayload {
  title?: string;
  severity?: IncidentSeverity;
  status?: IncidentWarRoomStatus;
  summary?: string;
  leadUserId?: number | null;
  linkedExecutionIds?: string[];
  linkedSessionIds?: string[];
  linkedOrchestrationRunIds?: string[];
  linkedSopIds?: string[];
  participatingEmployeeIds?: string[];
  actionItems?: IncidentActionItemInput[];
  statusNote?: string;
}

export interface CreateIncidentWarRoomEventPayload {
  eventKind: IncidentWarRoomEventKind;
  title: string;
  detail?: string;
  sourceRef?: string | null;
  actorEmployeeId?: string | null;
  occurredAt?: string;
}

export interface IncidentPostmortemTimelineEntry {
  id: string;
  occurredAt: string;
  eventKind: IncidentWarRoomEventKind;
  title: string;
  detail: string;
  sourceRef: string | null;
  actorUserId: number | null;
  actorEmployeeId: string | null;
}

export interface IncidentPostmortemLinkedResources {
  executionIds: string[];
  sessionIds: string[];
  orchestrationRunIds: string[];
  sopIds: string[];
  participatingEmployeeIds: string[];
}

export interface IncidentPostmortemActionItemSummary {
  total: number;
  open: number;
  done: number;
}

export interface IncidentPostmortemPayload {
  schemaVersion: 'incident-postmortem.v1';
  warRoomId: string;
  projectId: string | null;
  title: string;
  severity: IncidentSeverity;
  status: IncidentWarRoomStatus;
  summary: string;
  leadUserId: number | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  durationMs: number;
  durationHuman: string;
  durationBasis: 'resolved' | 'last_activity';
  linkedResources: IncidentPostmortemLinkedResources;
  timeline: IncidentPostmortemTimelineEntry[];
  actionItems: IncidentActionItemDto[];
  actionItemSummary: IncidentPostmortemActionItemSummary;
}

export interface IncidentPostmortemExportDto {
  schemaVersion: 'incident-postmortem.v1';
  warRoomId: string;
  filename: string;
  markdown: string;
  contentSha256: string;
  scrubbed: true;
  generatedAt: string;
  postmortem: IncidentPostmortemPayload;
}

export type StatusFilterValue = 'all' | IncidentWarRoomStatus;
export type SeverityFilterValue = 'all' | IncidentSeverity;

export interface WarRoomKpiSummary {
  openSev12: number;
  mitigating: number;
  monitoring: number;
  resolved: number;
  openActionItems: number;
  totalActionItems: number;
}

export function computeWarRoomKpis(
  items: readonly IncidentWarRoomDto[],
): WarRoomKpiSummary {
  let openSev12 = 0;
  let mitigating = 0;
  let monitoring = 0;
  let resolved = 0;
  let openActionItems = 0;
  let totalActionItems = 0;

  for (const room of items) {
    if (
      room.status !== 'resolved' &&
      (room.severity === 'SEV1' || room.severity === 'SEV2')
    ) {
      openSev12 += 1;
    }
    if (room.status === 'mitigating') mitigating += 1;
    if (room.status === 'monitoring') monitoring += 1;
    if (room.status === 'resolved') resolved += 1;

    const actions = Array.isArray(room.actionItems) ? room.actionItems : [];
    totalActionItems += actions.length;
    for (const item of actions) {
      if (item.status !== 'done') openActionItems += 1;
    }
  }

  return {
    openSev12,
    mitigating,
    monitoring,
    resolved,
    openActionItems,
    totalActionItems,
  };
}

export function severityLabel(severity: IncidentSeverity, bi: BiFn): string {
  switch (severity) {
    case 'SEV1':
      return bi('SEV1 致命', 'SEV1 Critical');
    case 'SEV2':
      return bi('SEV2 严重', 'SEV2 High');
    case 'SEV3':
      return bi('SEV3 中等', 'SEV3 Medium');
    case 'SEV4':
      return bi('SEV4 轻微', 'SEV4 Low');
    default: {
      const fallback = String(severity ?? '').trim();
      return fallback || '—';
    }
  }
}

export function statusLabel(status: IncidentWarRoomStatus, bi: BiFn): string {
  switch (status) {
    case 'open':
      return bi('响应中 (Open)', 'Open');
    case 'mitigating':
      return bi('止损中 (Mitigating)', 'Mitigating');
    case 'monitoring':
      return bi('观察中 (Monitoring)', 'Monitoring');
    case 'resolved':
      return bi('已恢复 (Resolved)', 'Resolved');
    default: {
      const fallback = String(status ?? '').trim();
      return fallback || '—';
    }
  }
}

export function statusStepLabel(
  status: IncidentWarRoomStatus,
  bi: BiFn,
): string {
  switch (status) {
    case 'open':
      return bi('响应中', 'Open');
    case 'mitigating':
      return bi('止损中', 'Mitigating');
    case 'monitoring':
      return bi('观察中', 'Monitoring');
    case 'resolved':
      return bi('已恢复', 'Resolved');
  }
}

export function actionItemKindLabel(
  kind: IncidentActionItemKind,
  bi: BiFn,
): string {
  switch (kind) {
    case 'sop':
      return bi('SOP 预案', 'SOP');
    case 'monitor':
      return bi('监控告警', 'Monitor');
    case 'patch':
      return bi('代码补丁', 'Patch');
    case 'config':
      return bi('配置变更', 'Config');
  }
}

export function eventKindLabel(
  kind: IncidentWarRoomEventKind,
  bi: BiFn,
): string {
  switch (kind) {
    case 'alert':
      return bi('告警触发', 'Alert');
    case 'triage':
      return bi('定级排查', 'Triage');
    case 'mitigation':
      return bi('止损执行', 'Mitigation');
    case 'approval':
      return bi('审批裁决', 'Approval');
    case 'decision':
      return bi('指挥决策', 'Decision');
    case 'status_change':
      return bi('状态流转', 'Status Change');
    case 'note':
      return bi('协作备注', 'Note');
  }
}

export function severityToneClass(severity: IncidentSeverity): string {
  switch (severity) {
    case 'SEV1':
      return 'acf-war-sev--sev1';
    case 'SEV2':
      return 'acf-war-sev--sev2';
    case 'SEV3':
      return 'acf-war-sev--sev3';
    case 'SEV4':
      return 'acf-war-sev--sev4';
    default:
      return 'acf-war-sev--sev4';
  }
}

export function statusTagColor(status: IncidentWarRoomStatus): string {
  switch (status) {
    case 'open':
      return 'error';
    case 'mitigating':
      return 'warning';
    case 'monitoring':
      return 'processing';
    case 'resolved':
      return 'success';
    default:
      return 'default';
  }
}

export function eventKindTagColor(kind: IncidentWarRoomEventKind): string {
  switch (kind) {
    case 'alert':
      return 'error';
    case 'triage':
      return 'blue';
    case 'mitigation':
      return 'orange';
    case 'approval':
      return 'purple';
    case 'decision':
      return 'geekblue';
    case 'status_change':
      return 'cyan';
    case 'note':
      return 'default';
  }
}

export function actionKindTagColor(kind: IncidentActionItemKind): string {
  switch (kind) {
    case 'sop':
      return 'blue';
    case 'monitor':
      return 'gold';
    case 'patch':
      return 'volcano';
    case 'config':
      return 'cyan';
  }
}

export function formatShortSha256(digest: string | null | undefined): string {
  const clean = typeof digest === 'string' ? digest.trim() : '';
  if (!clean) return '—';
  if (clean.length <= 20) return clean;
  return `${clean.slice(0, 12)}...${clean.slice(-8)}`;
}

export function formatShortId(value: string | null | undefined): string {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean) return '—';
  if (clean.length <= 16) return clean;
  return `${clean.slice(0, 8)}...${clean.slice(-6)}`;
}

/** Parse comma/semicolon/newline-separated resource IDs into unique trimmed strings. */
export function parseResourceIdList(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string') return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,;]+/)) {
    const clean = part.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function sanitizeDownloadFilename(
  raw: string | null | undefined,
  warRoomId: string | null | undefined,
): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const safe = trimmed.replace(/[^a-zA-Z0-9._-]/g, '-');
  if (safe.length > 0 && safe.endsWith('.md')) {
    return safe;
  }
  const safeId = typeof warRoomId === 'string' ? warRoomId : '';
  const shortId = safeId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'room';
  return `incident-postmortem-${shortId}.md`;
}

export function sortEventsChronologically(
  events: readonly IncidentWarRoomEventDto[] | null | undefined,
): IncidentWarRoomEventDto[] {
  if (!Array.isArray(events)) return [];
  return [...events].sort((a, b) => {
    const occDiff = (a?.occurredAt ?? '').localeCompare(b?.occurredAt ?? '');
    if (occDiff !== 0) return occDiff;
    return (a?.createdAt ?? '').localeCompare(b?.createdAt ?? '');
  });
}

export function canManageWarRoom(
  room: Pick<IncidentWarRoomDto, 'createdBy' | 'leadUserId'> | null,
  currentUserId: number | null | undefined,
  isAdmin: boolean,
): boolean {
  if (!room) return false;
  if (isAdmin) return true;
  if (typeof currentUserId !== 'number' || !Number.isFinite(currentUserId)) {
    return false;
  }
  return room.createdBy === currentUserId || room.leadUserId === currentUserId;
}
