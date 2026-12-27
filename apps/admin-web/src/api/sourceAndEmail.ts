/**
 * API client for Wave 57 FE-3:
 * - BE-3 External Source Auto-Investigations & Drift Reconciliation (`/source-investigations`)
 * - BE-5 Inbound Authenticated Email (IMAP) Triggers (`/inbound-email-triggers`)
 *
 * Backend routes (`client` baseURL already includes `/api`):
 * - `GET    /source-investigations`
 * - `POST   /source-investigations`
 * - `GET    /source-investigations/:id`
 * - `POST   /source-investigations/:id/reconcile`
 * - `POST   /source-investigations/:id/resume`
 * - `POST   /source-investigations/:id/writeback/preview`
 * - `POST   /source-investigations/:id/writeback/execute` (ADMIN)
 * - `GET    /inbound-email-triggers`
 * - `GET    /inbound-email-triggers/:id`
 * - `POST   /inbound-email-triggers` (ADMIN)
 * - `PATCH  /inbound-email-triggers/:id` (ADMIN)
 * - `DELETE /inbound-email-triggers/:id` (ADMIN)
 * - `GET    /inbound-email-triggers/:id/deliveries` (ADMIN)
 * - `POST   /inbound-email-triggers/:id/simulate-intake`
 *
 * All interfaces & types live in `pages/inbound-triggers/sourceAndEmailTypes.ts`
 * and are re-exported strictly via `export type` so `check-web-type-drift` stays at 0.
 */
import { client } from './client';
import {
  DEFAULT_RESTRICTED_EMAIL_READER_POLICY,
  INBOUND_EMAIL_DEFAULT_COOLDOWN_SEC,
  INBOUND_EMAIL_DEFAULT_MAILBOX,
  INBOUND_EMAIL_DEFAULT_PORT,
  INBOUND_EMAIL_DELIVERY_OUTCOMES,
  INBOUND_EMAIL_TARGET_KINDS,
  SOURCE_FACT_DIFF_FIELDS,
  SOURCE_INVESTIGATION_KINDS,
  SOURCE_INVESTIGATION_STATUSES,
  SOURCE_WRITEBACK_ORIGINS,
  SOURCE_WRITEBACK_OUTCOMES,
  type CreateInboundEmailTriggerPayload,
  type CreateSourceInvestigationPayload,
  type DeleteInboundEmailTriggerResponse,
  type ExternalSourceFacts,
  type InboundEmailDeliveryListQuery,
  type InboundEmailDeliveryListResponse,
  type InboundEmailDeliveryOutcome,
  type InboundEmailDeliveryStats,
  type InboundEmailDeliveryView,
  type InboundEmailGateDecision,
  type InboundEmailSimulateOutcome,
  type InboundEmailTargetKind,
  type InboundEmailTriggerListQuery,
  type InboundEmailTriggerListResponse,
  type InboundEmailTriggerView,
  type PromptInjectionAlert,
  type ReconcileSourceInvestigationPayload,
  type ReconcileSourceInvestigationResponse,
  type RestrictedEmailReaderPolicy,
  type ResumeSourceInvestigationPayload,
  type SimulateInboundEmailChecks,
  type SimulateInboundEmailIntakePayload,
  type SimulateInboundEmailIntakeResponse,
  type SourceFactDiff,
  type SourceFactDiffField,
  type SourceInvestigationDetailView,
  type SourceInvestigationKind,
  type SourceInvestigationListQuery,
  type SourceInvestigationListResponse,
  type SourceInvestigationRunView,
  type SourceInvestigationStatus,
  type SourceWritebackExecutePayload,
  type SourceWritebackExecuteResponse,
  type SourceWritebackLogView,
  type SourceWritebackOrigin,
  type SourceWritebackOutcome,
  type SourceWritebackPreviewPayload,
  type SourceWritebackPreviewView,
  type UpdateInboundEmailTriggerPayload,
} from '../pages/inbound-triggers/sourceAndEmailTypes';

export type {
  CreateInboundEmailTriggerPayload,
  CreateSourceInvestigationPayload,
  DeleteInboundEmailTriggerResponse,
  ExternalSourceFacts,
  InboundEmailDeliveryListQuery,
  InboundEmailDeliveryListResponse,
  InboundEmailDeliveryOutcome,
  InboundEmailDeliveryStats,
  InboundEmailDeliveryView,
  InboundEmailEnabledFilter,
  InboundEmailGateDecision,
  InboundEmailSimulateOutcome,
  InboundEmailTargetKind,
  InboundEmailTargetKindFilter,
  InboundEmailTriggerListQuery,
  InboundEmailTriggerListResponse,
  InboundEmailTriggerView,
  PromptInjectionAlert,
  ReconcileSourceInvestigationPayload,
  ReconcileSourceInvestigationResponse,
  RestrictedEmailReaderPolicy,
  ResumeSourceInvestigationPayload,
  SimulateInboundEmailChecks,
  SimulateInboundEmailIntakePayload,
  SimulateInboundEmailIntakeResponse,
  SourceAndEmailTabKey,
  SourceFactDiff,
  SourceFactDiffField,
  SourceInvestigationDetailView,
  SourceInvestigationKind,
  SourceInvestigationKindFilter,
  SourceInvestigationListQuery,
  SourceInvestigationListResponse,
  SourceInvestigationRunView,
  SourceInvestigationStatus,
  SourceInvestigationStatusFilter,
  SourceInvestigationsAndEmailPanelProps,
  SourceWritebackExecutePayload,
  SourceWritebackExecuteResponse,
  SourceWritebackLogView,
  SourceWritebackOrigin,
  SourceWritebackOutcome,
  SourceWritebackPreviewPayload,
  SourceWritebackPreviewView,
  UpdateInboundEmailTriggerPayload,
} from '../pages/inbound-triggers/sourceAndEmailTypes';

const SOURCE_INVESTIGATIONS_BASE = '/source-investigations';
const INBOUND_EMAIL_TRIGGERS_BASE = '/inbound-email-triggers';

const KIND_SET = new Set<string>(SOURCE_INVESTIGATION_KINDS);
const STATUS_SET = new Set<string>(SOURCE_INVESTIGATION_STATUSES);
const ORIGIN_SET = new Set<string>(SOURCE_WRITEBACK_ORIGINS);
const OUTCOME_SET = new Set<string>(SOURCE_WRITEBACK_OUTCOMES);
const DIFF_FIELD_SET = new Set<string>(SOURCE_FACT_DIFF_FIELDS);
const EMAIL_TARGET_SET = new Set<string>(INBOUND_EMAIL_TARGET_KINDS);
const EMAIL_OUTCOME_SET = new Set<string>(INBOUND_EMAIL_DELIVERY_OUTCOMES);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asNonNegInt(value: unknown, fallback = 0): number {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value)
        : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.trunc(n));
}

function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value)
        : NaN;
  return Number.isFinite(n) ? n : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim());
    }
  }
  return out;
}

function normalizeSourceKind(raw: unknown): SourceInvestigationKind {
  return typeof raw === 'string' && KIND_SET.has(raw)
    ? (raw as SourceInvestigationKind)
    : 'generic_rest';
}

function normalizeSourceStatus(raw: unknown): SourceInvestigationStatus {
  return typeof raw === 'string' && STATUS_SET.has(raw)
    ? (raw as SourceInvestigationStatus)
    : 'active';
}

function normalizeWritebackOrigin(raw: unknown): SourceWritebackOrigin {
  return typeof raw === 'string' && ORIGIN_SET.has(raw)
    ? (raw as SourceWritebackOrigin)
    : 'manual';
}

function normalizeWritebackOutcome(raw: unknown): SourceWritebackOutcome {
  return typeof raw === 'string' && OUTCOME_SET.has(raw)
    ? (raw as SourceWritebackOutcome)
    : 'preview';
}

function normalizeExternalFacts(raw: unknown): ExternalSourceFacts {
  const rec = asRecord(raw);
  const out: ExternalSourceFacts = { ...rec };
  if ('state' in rec) out.state = asNullableString(rec.state);
  if ('assignee' in rec) out.assignee = asNullableString(rec.assignee);
  if ('priority' in rec) out.priority = asNullableString(rec.priority);
  if ('updatedAt' in rec) out.updatedAt = asNullableString(rec.updatedAt);
  if (typeof rec.assigneeIsBot === 'boolean') {
    out.assigneeIsBot = rec.assigneeIsBot;
  }
  if (Array.isArray(rec.labels)) {
    out.labels = asStringArray(rec.labels);
  }
  return out;
}

function normalizeFactDiff(raw: unknown): SourceFactDiff | null {
  const rec = asRecord(raw);
  if (typeof rec.field !== 'string' || !DIFF_FIELD_SET.has(rec.field)) {
    return null;
  }
  const normalizeVal = (val: unknown): string | string[] | null => {
    if (val === null || val === undefined) return null;
    if (Array.isArray(val)) return asStringArray(val);
    return asNullableString(String(val));
  };
  return {
    field: rec.field as SourceFactDiffField,
    before: normalizeVal(rec.before),
    after: normalizeVal(rec.after),
  };
}

function normalizeInvestigationRun(raw: unknown): SourceInvestigationRunView {
  const rec = asRecord(raw);
  return {
    id: asString(rec.id),
    sourceKind: normalizeSourceKind(rec.sourceKind),
    externalItemKey: asString(rec.externalItemKey),
    externalUrl: asNullableString(rec.externalUrl),
    title: asString(rec.title),
    sessionId: asNullableString(rec.sessionId),
    employeeId: asNullableString(rec.employeeId),
    projectId: asNullableString(rec.projectId),
    status: normalizeSourceStatus(rec.status),
    startFacts: normalizeExternalFacts(rec.startFacts),
    latestFacts: normalizeExternalFacts(rec.latestFacts),
    reconcileStopReason: asNullableString(rec.reconcileStopReason),
    draftWritebackComment:
      typeof rec.draftWritebackComment === 'string'
        ? rec.draftWritebackComment
        : null,
    draftTargetStatus: asNullableString(rec.draftTargetStatus),
    createdBy: asNullableNumber(rec.createdBy),
    createdAt: asString(rec.createdAt),
    updatedAt: asString(rec.updatedAt),
  };
}

function normalizeWritebackLog(raw: unknown): SourceWritebackLogView {
  const rec = asRecord(raw);
  return {
    id: asString(rec.id),
    investigationId: asString(rec.investigationId),
    origin: normalizeWritebackOrigin(rec.origin),
    targetUrl: asNullableString(rec.targetUrl),
    payloadSha256: asString(rec.payloadSha256),
    redactedComment: asString(rec.redactedComment),
    targetStatus: asNullableString(rec.targetStatus),
    dryRun: Boolean(rec.dryRun),
    httpStatus: asNullableNumber(rec.httpStatus),
    outcome: normalizeWritebackOutcome(rec.outcome),
    executedBy: asNullableNumber(rec.executedBy),
    createdAt: asString(rec.createdAt),
  };
}

function normalizeWritebackPreview(raw: unknown): SourceWritebackPreviewView {
  const rec = asRecord(raw);
  return {
    investigationId: asString(rec.investigationId),
    sourceKind: normalizeSourceKind(rec.sourceKind),
    externalItemKey: asString(rec.externalItemKey),
    redactedComment: asString(rec.redactedComment),
    targetStatus: asNullableString(rec.targetStatus),
    payloadSha256: asString(rec.payloadSha256),
    attributionMarker: asString(
      rec.attributionMarker,
      '[AutoCodeFlow Digital Employee]',
    ),
    attributionAdded: Boolean(rec.attributionAdded),
    hadSecretsRedacted: Boolean(rec.hadSecretsRedacted),
    secretWarnings: asStringArray(rec.secretWarnings),
    blockedByDrift: Boolean(rec.blockedByDrift),
    blockedReason: asNullableString(rec.blockedReason),
  };
}

function normalizeRestrictedPolicy(raw: unknown): RestrictedEmailReaderPolicy {
  const rec = asRecord(raw);
  const deniedToolCategories = asStringArray(rec.deniedToolCategories);
  const deniedTools = asStringArray(rec.deniedTools);
  return {
    policyId: asString(
      rec.policyId,
      DEFAULT_RESTRICTED_EMAIL_READER_POLICY.policyId,
    ),
    mode: asString(rec.mode, DEFAULT_RESTRICTED_EMAIL_READER_POLICY.mode),
    untrustedSourceTag: asString(
      rec.untrustedSourceTag,
      DEFAULT_RESTRICTED_EMAIL_READER_POLICY.untrustedSourceTag,
    ),
    untrustedSourceAttr: asString(
      rec.untrustedSourceAttr,
      DEFAULT_RESTRICTED_EMAIL_READER_POLICY.untrustedSourceAttr,
    ),
    allowShell: Boolean(rec.allowShell),
    allowFilesystemWrite: Boolean(rec.allowFilesystemWrite),
    allowCodeExec: Boolean(rec.allowCodeExec),
    allowOutboundMail: Boolean(rec.allowOutboundMail),
    allowOutboundWebhook: Boolean(rec.allowOutboundWebhook),
    requireHumanApprovalForSideEffects:
      typeof rec.requireHumanApprovalForSideEffects === 'boolean'
        ? rec.requireHumanApprovalForSideEffects
        : true,
    maxPromptBodyChars: asNonNegInt(
      rec.maxPromptBodyChars,
      DEFAULT_RESTRICTED_EMAIL_READER_POLICY.maxPromptBodyChars,
    ),
    deniedToolCategories:
      deniedToolCategories.length > 0
        ? deniedToolCategories
        : DEFAULT_RESTRICTED_EMAIL_READER_POLICY.deniedToolCategories,
    deniedTools:
      deniedTools.length > 0
        ? deniedTools
        : DEFAULT_RESTRICTED_EMAIL_READER_POLICY.deniedTools,
  };
}

function normalizeEmailTargetKind(raw: unknown): InboundEmailTargetKind {
  return typeof raw === 'string' && EMAIL_TARGET_SET.has(raw)
    ? (raw as InboundEmailTargetKind)
    : 'employee';
}

function normalizeEmailDeliveryOutcome(raw: unknown): InboundEmailDeliveryOutcome {
  return typeof raw === 'string' && EMAIL_OUTCOME_SET.has(raw)
    ? (raw as InboundEmailDeliveryOutcome)
    : 'dry_run';
}

function normalizeEmailDeliveryStats(raw: unknown): InboundEmailDeliveryStats {
  const rec = asRecord(raw);
  return {
    total: asNonNegInt(rec.total, 0),
    dispatched: asNonNegInt(rec.dispatched, 0),
    deduped: asNonNegInt(rec.deduped, 0),
    rejectedSender: asNonNegInt(rec.rejectedSender, 0),
    rejectedAuth: asNonNegInt(rec.rejectedAuth, 0),
    rejectedFilter: asNonNegInt(rec.rejectedFilter, 0),
    lastDeliveryAt: asNullableString(rec.lastDeliveryAt),
  };
}

function normalizeEmailTrigger(raw: unknown): InboundEmailTriggerView {
  const rec = asRecord(raw);
  return {
    id: asString(rec.id),
    name: asString(rec.name),
    enabled: Boolean(rec.enabled),
    imapHost: asString(rec.imapHost),
    imapPort: asNonNegInt(rec.imapPort, INBOUND_EMAIL_DEFAULT_PORT),
    useTls: typeof rec.useTls === 'boolean' ? rec.useTls : true,
    allowPrivateNetwork: Boolean(rec.allowPrivateNetwork),
    mailbox: asString(rec.mailbox, INBOUND_EMAIL_DEFAULT_MAILBOX),
    credentialId: asNullableString(rec.credentialId),
    hasCredential: Boolean(rec.hasCredential),
    senderAllowlist: asStringArray(rec.senderAllowlist),
    requireSpfDkimPass:
      typeof rec.requireSpfDkimPass === 'boolean' ? rec.requireSpfDkimPass : true,
    subjectContains: asNullableString(rec.subjectContains),
    lastSeenUid: asNonNegInt(rec.lastSeenUid, 0),
    targetKind: normalizeEmailTargetKind(rec.targetKind),
    targetId: asString(rec.targetId),
    cooldownSeconds: asNonNegInt(
      rec.cooldownSeconds,
      INBOUND_EMAIL_DEFAULT_COOLDOWN_SEC,
    ),
    projectId: asNullableString(rec.projectId),
    createdBy: asNullableNumber(rec.createdBy),
    createdAt: asString(rec.createdAt),
    updatedAt: asString(rec.updatedAt),
    deliveryStats: normalizeEmailDeliveryStats(rec.deliveryStats),
  };
}

function normalizeEmailDelivery(raw: unknown): InboundEmailDeliveryView {
  const rec = asRecord(raw);
  return {
    id: asString(rec.id),
    triggerId: asString(rec.triggerId),
    messageId: asString(rec.messageId),
    imapUid: asNullableNumber(rec.imapUid),
    senderRedacted: asString(rec.senderRedacted),
    subjectRedacted: asString(rec.subjectRedacted),
    spfDkimOk: Boolean(rec.spfDkimOk),
    outcome: normalizeEmailDeliveryOutcome(rec.outcome),
    sessionId: asNullableString(rec.sessionId),
    createdAt: asString(rec.createdAt),
  };
}

function normalizePromptInjectionAlert(raw: unknown): PromptInjectionAlert | null {
  const rec = asRecord(raw);
  const ruleId = asString(rec.ruleId);
  const matchedPhrase = asString(rec.matchedPhrase);
  if (!ruleId && !matchedPhrase) return null;
  return {
    ruleId: ruleId || 'unknown_rule',
    severity: rec.severity === 'high' ? 'high' : 'medium',
    matchedPhrase,
    field: rec.field === 'subject' ? 'subject' : 'body',
    snippet: asString(rec.snippet),
  };
}

function normalizeSimulateChecks(raw: unknown): SimulateInboundEmailChecks {
  const rec = asRecord(raw);
  return {
    watermarkOk: Boolean(rec.watermarkOk),
    senderAllowed: Boolean(rec.senderAllowed),
    matchedAllowlistRule: asNullableString(rec.matchedAllowlistRule),
    spfDkimOk: Boolean(rec.spfDkimOk),
    subjectMatched: Boolean(rec.subjectMatched),
  };
}

// ── BE-3: External Source Auto-Investigations & Drift Reconciliation ────────

export async function listSourceInvestigations(
  query: SourceInvestigationListQuery = {},
  signal?: AbortSignal,
): Promise<SourceInvestigationListResponse> {
  const params: Record<string, string | number> = {};
  if (query.sourceKind) params.sourceKind = query.sourceKind;
  if (query.status) params.status = query.status;
  if (query.projectId && query.projectId.trim()) {
    params.projectId = query.projectId.trim();
  }
  if (query.externalItemKey && query.externalItemKey.trim()) {
    params.externalItemKey = query.externalItemKey.trim();
  }
  if (query.limit !== undefined && Number.isFinite(query.limit)) {
    params.limit = Math.min(200, Math.max(1, Math.trunc(query.limit)));
  }

  const raw = await client.get<unknown>(SOURCE_INVESTIGATIONS_BASE, {
    params,
    signal,
  });
  const rec = asRecord(raw);
  const items = Array.isArray(rec.items)
    ? rec.items.map(normalizeInvestigationRun)
    : [];
  return {
    items,
    total: asNonNegInt(rec.total, items.length),
  };
}

export async function createSourceInvestigation(
  payload: CreateSourceInvestigationPayload,
): Promise<SourceInvestigationRunView> {
  const body: Record<string, unknown> = {
    sourceKind: payload.sourceKind,
    externalItemKey: payload.externalItemKey.trim(),
    title: payload.title.trim(),
  };
  if (payload.externalUrl !== undefined) {
    body.externalUrl = payload.externalUrl?.trim() || null;
  }
  if (payload.sessionId !== undefined) body.sessionId = payload.sessionId;
  if (payload.employeeId !== undefined) body.employeeId = payload.employeeId;
  if (payload.projectId !== undefined) body.projectId = payload.projectId;
  if (payload.startFacts !== undefined) body.startFacts = payload.startFacts;
  if (payload.draftWritebackComment !== undefined) {
    body.draftWritebackComment = payload.draftWritebackComment;
  }
  if (payload.draftTargetStatus !== undefined) {
    body.draftTargetStatus = payload.draftTargetStatus;
  }

  const raw = await client.post<unknown>(SOURCE_INVESTIGATIONS_BASE, body);
  return normalizeInvestigationRun(raw);
}

export async function getSourceInvestigation(
  id: string,
  signal?: AbortSignal,
): Promise<SourceInvestigationDetailView> {
  const raw = await client.get<unknown>(
    `${SOURCE_INVESTIGATIONS_BASE}/${encodeURIComponent(id)}`,
    { signal },
  );
  const rec = asRecord(raw);
  const run = normalizeInvestigationRun(rec);
  const writebackLogs = Array.isArray(rec.writebackLogs)
    ? rec.writebackLogs.map(normalizeWritebackLog)
    : [];
  return {
    ...run,
    writebackLogs,
  };
}

export async function reconcileSourceInvestigation(
  id: string,
  payload: ReconcileSourceInvestigationPayload,
): Promise<ReconcileSourceInvestigationResponse> {
  const raw = await client.post<unknown>(
    `${SOURCE_INVESTIGATIONS_BASE}/${encodeURIComponent(id)}/reconcile`,
    { currentFacts: payload.currentFacts },
  );
  const rec = asRecord(raw);
  const diffs: SourceFactDiff[] = [];
  if (Array.isArray(rec.diffs)) {
    for (const item of rec.diffs) {
      const parsed = normalizeFactDiff(item);
      if (parsed) diffs.push(parsed);
    }
  }
  return {
    action: rec.action === 'pause' ? 'pause' : 'continue',
    reason: asNullableString(rec.reason),
    diffs,
    investigation: normalizeInvestigationRun(rec.investigation),
  };
}

export async function resumeSourceInvestigation(
  id: string,
  payload?: ResumeSourceInvestigationPayload,
): Promise<SourceInvestigationRunView> {
  const body: Record<string, unknown> = {};
  if (payload?.note && payload.note.trim()) {
    body.note = payload.note.trim();
  }
  if (payload?.latestFacts) {
    body.latestFacts = payload.latestFacts;
  }
  const raw = await client.post<unknown>(
    `${SOURCE_INVESTIGATIONS_BASE}/${encodeURIComponent(id)}/resume`,
    body,
  );
  return normalizeInvestigationRun(raw);
}

export async function previewSourceWriteback(
  id: string,
  payload: SourceWritebackPreviewPayload,
  signal?: AbortSignal,
): Promise<SourceWritebackPreviewView> {
  const body: Record<string, unknown> = {};
  if (payload.comment !== undefined) body.comment = payload.comment;
  if (payload.targetStatus !== undefined) body.targetStatus = payload.targetStatus;
  if (payload.saveDraft !== undefined) body.saveDraft = payload.saveDraft;

  const raw = await client.post<unknown>(
    `${SOURCE_INVESTIGATIONS_BASE}/${encodeURIComponent(id)}/writeback/preview`,
    body,
    { signal },
  );
  return normalizeWritebackPreview(raw);
}

export async function executeSourceWriteback(
  id: string,
  payload: SourceWritebackExecutePayload,
): Promise<SourceWritebackExecuteResponse> {
  const body: Record<string, unknown> = {};
  if (payload.comment !== undefined) body.comment = payload.comment;
  if (payload.targetStatus !== undefined) body.targetStatus = payload.targetStatus;
  if (payload.targetUrl !== undefined) {
    body.targetUrl = payload.targetUrl?.trim() || null;
  }
  if (payload.origin !== undefined) body.origin = payload.origin;
  if (payload.dryRun !== undefined) body.dryRun = payload.dryRun;
  if (payload.blockOnSecretWarnings !== undefined) {
    body.blockOnSecretWarnings = payload.blockOnSecretWarnings;
  }

  const raw = await client.post<unknown>(
    `${SOURCE_INVESTIGATIONS_BASE}/${encodeURIComponent(id)}/writeback/execute`,
    body,
  );
  const rec = asRecord(raw);
  return {
    investigation: normalizeInvestigationRun(rec.investigation),
    writebackLog: normalizeWritebackLog(rec.writebackLog),
    preview: normalizeWritebackPreview(rec.preview),
    dispatched: Boolean(rec.dispatched),
    blocked: Boolean(rec.blocked),
    error: asNullableString(rec.error),
  };
}

// ── BE-5: Inbound Authenticated Email (IMAP) Triggers ───────────────────────

export async function listInboundEmailTriggers(
  query: InboundEmailTriggerListQuery = {},
  signal?: AbortSignal,
): Promise<InboundEmailTriggerListResponse> {
  const params: Record<string, string | boolean> = {};
  if (typeof query.enabled === 'boolean') params.enabled = query.enabled;
  if (query.projectId && query.projectId.trim()) {
    params.projectId = query.projectId.trim();
  }
  if (query.targetKind) params.targetKind = query.targetKind;
  if (query.search && query.search.trim()) params.search = query.search.trim();

  const raw = await client.get<unknown>(INBOUND_EMAIL_TRIGGERS_BASE, {
    params,
    signal,
  });
  const rec = asRecord(raw);
  const items = Array.isArray(rec.items)
    ? rec.items.map(normalizeEmailTrigger)
    : [];
  return {
    items,
    total: asNonNegInt(rec.total, items.length),
    policy: normalizeRestrictedPolicy(rec.policy),
  };
}

export async function getInboundEmailTrigger(
  id: string,
  signal?: AbortSignal,
): Promise<InboundEmailTriggerView> {
  const raw = await client.get<unknown>(
    `${INBOUND_EMAIL_TRIGGERS_BASE}/${encodeURIComponent(id)}`,
    { signal },
  );
  return normalizeEmailTrigger(raw);
}

export async function createInboundEmailTrigger(
  payload: CreateInboundEmailTriggerPayload,
): Promise<InboundEmailTriggerView> {
  const body: Record<string, unknown> = {
    name: payload.name.trim(),
    enabled: payload.enabled ?? false,
    imapHost: payload.imapHost.trim(),
    imapPort: payload.imapPort ?? INBOUND_EMAIL_DEFAULT_PORT,
    useTls: payload.useTls ?? true,
    allowPrivateNetwork: payload.allowPrivateNetwork ?? false,
    mailbox: payload.mailbox?.trim() || INBOUND_EMAIL_DEFAULT_MAILBOX,
    senderAllowlist: payload.senderAllowlist ?? [],
    requireSpfDkimPass: payload.requireSpfDkimPass ?? true,
    targetKind: payload.targetKind,
    targetId: payload.targetId.trim(),
    cooldownSeconds:
      payload.cooldownSeconds ?? INBOUND_EMAIL_DEFAULT_COOLDOWN_SEC,
  };
  if (payload.credentialId !== undefined) {
    body.credentialId = payload.credentialId?.trim() || null;
  }
  if (payload.subjectContains !== undefined) {
    body.subjectContains = payload.subjectContains?.trim() || null;
  }
  if (payload.projectId !== undefined) {
    body.projectId = payload.projectId?.trim() || null;
  }

  const raw = await client.post<unknown>(INBOUND_EMAIL_TRIGGERS_BASE, body);
  return normalizeEmailTrigger(raw);
}

export async function updateInboundEmailTrigger(
  id: string,
  payload: UpdateInboundEmailTriggerPayload,
): Promise<InboundEmailTriggerView> {
  const body: Record<string, unknown> = {};
  if (payload.name !== undefined) body.name = payload.name.trim();
  if (payload.enabled !== undefined) body.enabled = payload.enabled;
  if (payload.imapHost !== undefined) body.imapHost = payload.imapHost.trim();
  if (payload.imapPort !== undefined) body.imapPort = payload.imapPort;
  if (payload.useTls !== undefined) body.useTls = payload.useTls;
  if (payload.allowPrivateNetwork !== undefined) {
    body.allowPrivateNetwork = payload.allowPrivateNetwork;
  }
  if (payload.mailbox !== undefined) body.mailbox = payload.mailbox.trim();
  if (payload.credentialId !== undefined) {
    body.credentialId = payload.credentialId ? payload.credentialId.trim() : null;
  }
  if (payload.senderAllowlist !== undefined) {
    body.senderAllowlist = payload.senderAllowlist;
  }
  if (payload.requireSpfDkimPass !== undefined) {
    body.requireSpfDkimPass = payload.requireSpfDkimPass;
  }
  if (payload.subjectContains !== undefined) {
    body.subjectContains = payload.subjectContains
      ? payload.subjectContains.trim()
      : null;
  }
  if (payload.targetKind !== undefined) body.targetKind = payload.targetKind;
  if (payload.targetId !== undefined) body.targetId = payload.targetId.trim();
  if (payload.cooldownSeconds !== undefined) {
    body.cooldownSeconds = payload.cooldownSeconds;
  }
  if (payload.projectId !== undefined) {
    body.projectId = payload.projectId ? payload.projectId.trim() : null;
  }

  const raw = await client.patch<unknown>(
    `${INBOUND_EMAIL_TRIGGERS_BASE}/${encodeURIComponent(id)}`,
    body,
  );
  return normalizeEmailTrigger(raw);
}

export async function deleteInboundEmailTrigger(
  id: string,
): Promise<DeleteInboundEmailTriggerResponse> {
  const raw = await client.delete<unknown>(
    `${INBOUND_EMAIL_TRIGGERS_BASE}/${encodeURIComponent(id)}`,
  );
  const rec = asRecord(raw);
  return {
    deleted: rec.deleted !== false,
    id: asString(rec.id, id),
  };
}

export async function listInboundEmailDeliveries(
  id: string,
  query: InboundEmailDeliveryListQuery = {},
  signal?: AbortSignal,
): Promise<InboundEmailDeliveryListResponse> {
  const params: Record<string, string | number> = {};
  if (query.limit !== undefined && Number.isFinite(query.limit)) {
    params.limit = Math.min(200, Math.max(1, Math.trunc(query.limit)));
  }
  if (query.outcome) params.outcome = query.outcome;

  const raw = await client.get<unknown>(
    `${INBOUND_EMAIL_TRIGGERS_BASE}/${encodeURIComponent(id)}/deliveries`,
    { params, signal },
  );
  const rec = asRecord(raw);
  const items = Array.isArray(rec.items)
    ? rec.items.map(normalizeEmailDelivery)
    : [];
  return {
    triggerId: asString(rec.triggerId, id),
    items,
    total: asNonNegInt(rec.total, items.length),
  };
}

export async function simulateInboundEmailIntake(
  id: string,
  payload: SimulateInboundEmailIntakePayload,
  signal?: AbortSignal,
): Promise<SimulateInboundEmailIntakeResponse> {
  const body: Record<string, unknown> = {
    from: payload.from.trim(),
    subject: payload.subject,
    body: payload.body,
  };
  if (payload.messageId && payload.messageId.trim()) {
    body.messageId = payload.messageId.trim();
  }
  if (payload.imapUid !== undefined && Number.isFinite(payload.imapUid)) {
    body.imapUid = Math.max(0, Math.trunc(payload.imapUid));
  }
  if (typeof payload.spfPass === 'boolean') body.spfPass = payload.spfPass;
  if (typeof payload.dkimPass === 'boolean') body.dkimPass = payload.dkimPass;
  if (payload.authenticationResults && payload.authenticationResults.trim()) {
    body.authenticationResults = payload.authenticationResults.trim();
  }

  const raw = await client.post<unknown>(
    `${INBOUND_EMAIL_TRIGGERS_BASE}/${encodeURIComponent(id)}/simulate-intake`,
    body,
    { signal },
  );
  const rec = asRecord(raw);
  const alerts: PromptInjectionAlert[] = [];
  if (Array.isArray(rec.promptInjectionAlerts)) {
    for (const item of rec.promptInjectionAlerts) {
      const parsed = normalizePromptInjectionAlert(item);
      if (parsed) alerts.push(parsed);
    }
  }
  const rawOutcome = asString(rec.outcome, 'dry_run');
  const outcome: InboundEmailSimulateOutcome =
    rawOutcome === 'deduped' ||
    rawOutcome === 'rejected_sender' ||
    rawOutcome === 'rejected_auth' ||
    rawOutcome === 'rejected_filter'
      ? rawOutcome
      : 'dry_run';
  const rawDecision = asString(rec.gateDecision, 'pass');
  const gateDecision: InboundEmailGateDecision =
    rawDecision === 'deduped' ||
    rawDecision === 'rejected_sender' ||
    rawDecision === 'rejected_auth' ||
    rawDecision === 'rejected_filter'
      ? rawDecision
      : 'pass';

  return {
    triggerId: asString(rec.triggerId, id),
    dryRun: true,
    wouldDispatch: Boolean(rec.wouldDispatch),
    outcome,
    gateDecision,
    rejectionReason: asNullableString(rec.rejectionReason),
    checks: normalizeSimulateChecks(rec.checks),
    senderRedacted: asString(rec.senderRedacted),
    subjectRedacted: asString(rec.subjectRedacted),
    secretsRedacted: Boolean(rec.secretsRedacted),
    promptInjectionDetected:
      typeof rec.promptInjectionDetected === 'boolean'
        ? rec.promptInjectionDetected
        : alerts.length > 0,
    promptInjectionAlerts: alerts,
    fencedPrompt: asString(rec.fencedPrompt),
    policy: normalizeRestrictedPolicy(rec.policy),
  };
}

export const sourceAndEmailApi = {
  listSourceInvestigations,
  createSourceInvestigation,
  getSourceInvestigation,
  reconcileSourceInvestigation,
  resumeSourceInvestigation,
  previewSourceWriteback,
  executeSourceWriteback,
  listInboundEmailTriggers,
  getInboundEmailTrigger,
  createInboundEmailTrigger,
  updateInboundEmailTrigger,
  deleteInboundEmailTrigger,
  listInboundEmailDeliveries,
  simulateInboundEmailIntake,
};
