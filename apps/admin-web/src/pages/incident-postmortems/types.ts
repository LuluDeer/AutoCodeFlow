/**
 * W16-11 事故复盘前端契约类型（对齐后端 `modules/incident-postmortems`）。
 *
 * 字段名与后端 DTO 逐字一致；类型放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型计为新欠账。
 */

export type IncidentPostmortemSeverity = 'sev1' | 'sev2' | 'sev3';
export type IncidentPostmortemStatus = 'draft' | 'review' | 'published';
export type IncidentActionItemStatus = 'open' | 'in_progress' | 'done' | 'cancelled';

export interface IncidentTimelineEntry {
  at: string;
  event: string;
  evidence?: string | null;
}

export interface IncidentRootCause {
  mechanism: string;
  whyGuardrailsFailed: string;
  category?: string | null;
}

export interface IncidentGuardrail {
  title: string;
  detail?: string | null;
  kind?: string | null;
}

export interface IncidentActionItem {
  itemId: string;
  title: string;
  owner: string;
  dueAt: string | null;
  status: IncidentActionItemStatus;
  linkedTaskId?: string | null;
}

export interface IncidentPostmortemTemplateSection {
  key: 'summary' | 'mechanism' | 'whyGuardrailsFailed' | 'guardrails' | 'timeline' | 'actionItems';
  field: string;
  title: string;
  titleEn: string;
  fields: string[];
  prompt: string;
}

export interface IncidentPostmortemTemplate {
  version: number;
  referenceCode: string;
  sections: IncidentPostmortemTemplateSection[];
  fieldNames: Record<string, string>;
  timelineFields: string[];
  rootCauseFields: string[];
  guardrailFields: string[];
  actionItemFields: string[];
}

export interface IncidentPostmortem {
  id: string;
  title: string;
  severity: IncidentPostmortemSeverity;
  status: IncidentPostmortemStatus;
  summary: string | null;
  timeline: IncidentTimelineEntry[];
  rootCauses: IncidentRootCause[];
  guardrails: IncidentGuardrail[];
  linkedTaskIds: string[];
  actionItems: IncidentActionItem[];
  createdByUserId: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IncidentPostmortemListResponse {
  items: IncidentPostmortem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ListIncidentPostmortemsQuery {
  page?: number;
  pageSize?: number;
  status?: IncidentPostmortemStatus;
  severity?: IncidentPostmortemSeverity;
}

export interface CreateIncidentPostmortemPayload {
  title: string;
  severity: IncidentPostmortemSeverity;
  status?: 'draft' | 'review';
  summary?: string | null;
}

export interface UpdateIncidentPostmortemPayload {
  title?: string;
  severity?: IncidentPostmortemSeverity;
  status?: 'draft' | 'review';
  summary?: string | null;
  timeline?: IncidentTimelineEntry[];
  rootCauses?: IncidentRootCause[];
  guardrails?: IncidentGuardrail[];
  linkedTaskIds?: string[];
  actionItems?: IncidentActionItem[];
}

export interface AddIncidentActionItemPayload {
  title: string;
  owner: string;
  dueAt?: string | null;
  status?: IncidentActionItemStatus;
  linkedTaskId?: string | null;
}

export interface UpdateIncidentActionItemPayload {
  status: IncidentActionItemStatus;
}
