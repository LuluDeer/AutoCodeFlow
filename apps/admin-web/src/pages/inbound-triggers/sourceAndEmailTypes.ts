/**
 * Shared types, constants, and pure domain helpers for Wave 57 FE-3:
 * - External Source Auto-Investigations & Drift Reconciliation (BE-3)
 * - Inbound Authenticated Email (IMAP) Triggers (BE-5)
 *
 * Kept separate from `src/api/sourceAndEmail.ts` (which re-exports types via
 * `export type { ... }` only) so API type-drift invariants stay clean.
 */

// ── Panel Navigation & Props ────────────────────────────────────────────────

export type SourceAndEmailTabKey = 'investigations' | 'email_triggers';

export interface SourceInvestigationsAndEmailPanelProps {
  /** Whether the active user holds ADMIN privileges for governed writebacks and IMAP trigger mutations. */
  canManage?: boolean;
  /** Optional initial tab key. Defaults to `'investigations'`. */
  defaultTab?: SourceAndEmailTabKey;
}

// ── BE-3: External Source Auto-Investigations & Drift Reconciliation ────────

export const SOURCE_INVESTIGATION_KINDS = [
  'github',
  'gitlab',
  'jira',
  'sentry',
  'generic_rest',
] as const;
export type SourceInvestigationKind =
  (typeof SOURCE_INVESTIGATION_KINDS)[number];
export type SourceInvestigationKindFilter = 'all' | SourceInvestigationKind;

export const SOURCE_INVESTIGATION_STATUSES = [
  'active',
  'paused_drift',
  'completed',
  'written_back',
  'closed',
] as const;
export type SourceInvestigationStatus =
  (typeof SOURCE_INVESTIGATION_STATUSES)[number];
export type SourceInvestigationStatusFilter = 'all' | SourceInvestigationStatus;

export const SOURCE_WRITEBACK_ORIGINS = ['manual', 'rule'] as const;
export type SourceWritebackOrigin = (typeof SOURCE_WRITEBACK_ORIGINS)[number];

export const SOURCE_WRITEBACK_OUTCOMES = [
  'preview',
  'succeeded',
  'failed',
  'blocked',
] as const;
export type SourceWritebackOutcome = (typeof SOURCE_WRITEBACK_OUTCOMES)[number];

export const SOURCE_FACT_DIFF_FIELDS = [
  'state',
  'assignee',
  'priority',
  'labels',
] as const;
export type SourceFactDiffField = (typeof SOURCE_FACT_DIFF_FIELDS)[number];

export const SOURCE_INVESTIGATIONS_DEFAULT_LIMIT = 50;

export interface ExternalSourceFacts {
  state?: string | null;
  assignee?: string | null;
  assigneeIsBot?: boolean;
  priority?: string | null;
  labels?: string[];
  updatedAt?: string | null;
  [key: string]: unknown;
}

export interface SourceFactDiff {
  field: SourceFactDiffField;
  before: string | string[] | null;
  after: string | string[] | null;
}

export interface SourceInvestigationRunView {
  id: string;
  sourceKind: SourceInvestigationKind;
  externalItemKey: string;
  externalUrl: string | null;
  title: string;
  sessionId: string | null;
  employeeId: string | null;
  projectId: string | null;
  status: SourceInvestigationStatus;
  startFacts: ExternalSourceFacts;
  latestFacts: ExternalSourceFacts;
  reconcileStopReason: string | null;
  draftWritebackComment: string | null;
  draftTargetStatus: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface SourceWritebackLogView {
  id: string;
  investigationId: string;
  origin: SourceWritebackOrigin;
  targetUrl: string | null;
  payloadSha256: string;
  redactedComment: string;
  targetStatus: string | null;
  dryRun: boolean;
  httpStatus: number | null;
  outcome: SourceWritebackOutcome;
  executedBy: number | null;
  createdAt: string;
}

export interface SourceInvestigationDetailView extends SourceInvestigationRunView {
  writebackLogs: SourceWritebackLogView[];
}

export interface SourceInvestigationListQuery {
  sourceKind?: SourceInvestigationKind;
  status?: SourceInvestigationStatus;
  projectId?: string;
  externalItemKey?: string;
  limit?: number;
}

export interface SourceInvestigationListResponse {
  items: SourceInvestigationRunView[];
  total: number;
}

export interface CreateSourceInvestigationPayload {
  sourceKind: SourceInvestigationKind;
  externalItemKey: string;
  externalUrl?: string | null;
  title: string;
  sessionId?: string | null;
  employeeId?: string | null;
  projectId?: string | null;
  startFacts?: ExternalSourceFacts;
  draftWritebackComment?: string | null;
  draftTargetStatus?: string | null;
}

export interface ReconcileSourceInvestigationPayload {
  currentFacts: ExternalSourceFacts;
}

export interface ReconcileSourceInvestigationResponse {
  action: 'continue' | 'pause';
  reason: string | null;
  diffs: SourceFactDiff[];
  investigation: SourceInvestigationRunView;
}

export interface ResumeSourceInvestigationPayload {
  note?: string;
  latestFacts?: ExternalSourceFacts;
}

export interface SourceWritebackPreviewPayload {
  comment?: string;
  targetStatus?: string | null;
  saveDraft?: boolean;
}

export interface SourceWritebackPreviewView {
  investigationId: string;
  sourceKind: SourceInvestigationKind;
  externalItemKey: string;
  redactedComment: string;
  targetStatus: string | null;
  payloadSha256: string;
  attributionMarker: string;
  attributionAdded: boolean;
  hadSecretsRedacted: boolean;
  secretWarnings: string[];
  blockedByDrift: boolean;
  blockedReason: string | null;
}

export interface SourceWritebackExecutePayload {
  comment?: string;
  targetStatus?: string | null;
  targetUrl?: string | null;
  origin?: SourceWritebackOrigin;
  dryRun?: boolean;
  blockOnSecretWarnings?: boolean;
}

export interface SourceWritebackExecuteResponse {
  investigation: SourceInvestigationRunView;
  writebackLog: SourceWritebackLogView;
  preview: SourceWritebackPreviewView;
  dispatched: boolean;
  blocked: boolean;
  error: string | null;
}

// ── BE-5: Inbound Authenticated Email (IMAP) Triggers ───────────────────────

export const INBOUND_EMAIL_TARGET_KINDS = ['employee', 'sop'] as const;
export type InboundEmailTargetKind = (typeof INBOUND_EMAIL_TARGET_KINDS)[number];
export type InboundEmailTargetKindFilter = 'all' | InboundEmailTargetKind;
export type InboundEmailEnabledFilter = 'all' | 'enabled' | 'disabled';

export const INBOUND_EMAIL_DELIVERY_OUTCOMES = [
  'dispatched',
  'deduped',
  'rejected_sender',
  'rejected_auth',
  'rejected_filter',
  'dry_run',
] as const;
export type InboundEmailDeliveryOutcome =
  (typeof INBOUND_EMAIL_DELIVERY_OUTCOMES)[number];

export type InboundEmailGateDecision =
  | 'pass'
  | 'deduped'
  | 'rejected_sender'
  | 'rejected_auth'
  | 'rejected_filter';

export type InboundEmailSimulateOutcome =
  | 'dry_run'
  | 'deduped'
  | 'rejected_sender'
  | 'rejected_auth'
  | 'rejected_filter';

export interface RestrictedEmailReaderPolicy {
  policyId: string;
  mode: string;
  untrustedSourceTag: string;
  untrustedSourceAttr: string;
  allowShell: boolean;
  allowFilesystemWrite: boolean;
  allowCodeExec: boolean;
  allowOutboundMail: boolean;
  allowOutboundWebhook: boolean;
  requireHumanApprovalForSideEffects: boolean;
  maxPromptBodyChars: number;
  deniedToolCategories: readonly string[];
  deniedTools: readonly string[];
}

export const DEFAULT_RESTRICTED_EMAIL_READER_POLICY: RestrictedEmailReaderPolicy = {
  policyId: 'restricted-email-reader-v1',
  mode: 'read_only_untrusted_intake',
  untrustedSourceTag: 'untrusted-source',
  untrustedSourceAttr: 'source="email"',
  allowShell: false,
  allowFilesystemWrite: false,
  allowCodeExec: false,
  allowOutboundMail: false,
  allowOutboundWebhook: false,
  requireHumanApprovalForSideEffects: true,
  maxPromptBodyChars: 8000,
  deniedToolCategories: [
    'shell',
    'filesystem_write',
    'code_exec',
    'outbound_mail',
    'outbound_webhook',
  ],
  deniedTools: [
    'run_shell',
    'bash',
    'exec_command',
    'local_shell',
    'shell',
    'terminal_exec',
    'write_file',
    'edit_file',
    'delete_file',
    'patch_file',
    'fs_write',
    'apply_patch',
    'run_code',
    'eval_code',
    'python_exec',
    'node_exec',
    'code_exec',
    'execute_script',
    'send_email',
    'send_mail',
    'smtp_send',
    'send_webhook',
    'http_post',
    'webhook_dispatch',
    'outbound_http',
  ],
};

export interface InboundEmailDeliveryStats {
  total: number;
  dispatched: number;
  deduped: number;
  rejectedSender: number;
  rejectedAuth: number;
  rejectedFilter: number;
  lastDeliveryAt: string | null;
}

export interface InboundEmailTriggerView {
  id: string;
  name: string;
  enabled: boolean;
  imapHost: string;
  imapPort: number;
  useTls: boolean;
  allowPrivateNetwork: boolean;
  mailbox: string;
  credentialId: string | null;
  hasCredential: boolean;
  senderAllowlist: string[];
  requireSpfDkimPass: boolean;
  subjectContains: string | null;
  lastSeenUid: number;
  targetKind: InboundEmailTargetKind;
  targetId: string;
  cooldownSeconds: number;
  projectId: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  deliveryStats: InboundEmailDeliveryStats;
}

export interface InboundEmailTriggerListQuery {
  enabled?: boolean;
  projectId?: string;
  targetKind?: InboundEmailTargetKind;
  search?: string;
}

export interface InboundEmailTriggerListResponse {
  items: InboundEmailTriggerView[];
  total: number;
  policy: RestrictedEmailReaderPolicy;
}

export interface CreateInboundEmailTriggerPayload {
  name: string;
  enabled?: boolean;
  imapHost: string;
  imapPort?: number;
  useTls?: boolean;
  allowPrivateNetwork?: boolean;
  mailbox?: string;
  credentialId?: string | null;
  senderAllowlist?: string[];
  requireSpfDkimPass?: boolean;
  subjectContains?: string | null;
  targetKind: InboundEmailTargetKind;
  targetId: string;
  cooldownSeconds?: number;
  projectId?: string | null;
}

export interface UpdateInboundEmailTriggerPayload {
  name?: string;
  enabled?: boolean;
  imapHost?: string;
  imapPort?: number;
  useTls?: boolean;
  allowPrivateNetwork?: boolean;
  mailbox?: string;
  credentialId?: string | null;
  senderAllowlist?: string[];
  requireSpfDkimPass?: boolean;
  subjectContains?: string | null;
  targetKind?: InboundEmailTargetKind;
  targetId?: string;
  cooldownSeconds?: number;
  projectId?: string | null;
}

export interface DeleteInboundEmailTriggerResponse {
  deleted: boolean;
  id: string;
}

export interface InboundEmailDeliveryView {
  id: string;
  triggerId: string;
  messageId: string;
  imapUid: number | null;
  senderRedacted: string;
  subjectRedacted: string;
  spfDkimOk: boolean;
  outcome: InboundEmailDeliveryOutcome;
  sessionId: string | null;
  createdAt: string;
}

export interface InboundEmailDeliveryListQuery {
  limit?: number;
  outcome?: InboundEmailDeliveryOutcome;
}

export interface InboundEmailDeliveryListResponse {
  triggerId: string;
  items: InboundEmailDeliveryView[];
  total: number;
}

export interface SimulateInboundEmailIntakePayload {
  messageId?: string;
  imapUid?: number;
  from: string;
  subject: string;
  body: string;
  spfPass?: boolean;
  dkimPass?: boolean;
  authenticationResults?: string;
}

export interface PromptInjectionAlert {
  ruleId: string;
  severity: 'high' | 'medium';
  matchedPhrase: string;
  field: 'subject' | 'body';
  snippet: string;
}

export interface SimulateInboundEmailChecks {
  watermarkOk: boolean;
  senderAllowed: boolean;
  matchedAllowlistRule: string | null;
  spfDkimOk: boolean;
  subjectMatched: boolean;
}

export interface SimulateInboundEmailIntakeResponse {
  triggerId: string;
  dryRun: true;
  wouldDispatch: boolean;
  outcome: InboundEmailSimulateOutcome;
  gateDecision: InboundEmailGateDecision;
  rejectionReason: string | null;
  checks: SimulateInboundEmailChecks;
  senderRedacted: string;
  subjectRedacted: string;
  secretsRedacted: boolean;
  promptInjectionDetected: boolean;
  promptInjectionAlerts: PromptInjectionAlert[];
  fencedPrompt: string;
  policy: RestrictedEmailReaderPolicy;
}

// ── Pure Domain Helpers ─────────────────────────────────────────────────────

export const INBOUND_EMAIL_DEFAULT_PORT = 993;
export const INBOUND_EMAIL_DEFAULT_MAILBOX = 'INBOX';
export const INBOUND_EMAIL_DEFAULT_COOLDOWN_SEC = 60;

/**
 * Computes field-level diffs between baseline (`startFacts`) and current (`latestFacts`)
 * external source facts so paused-drift banners immediately render structured diffs.
 */
export function computeSourceFactDiffs(
  startFacts: ExternalSourceFacts | null | undefined,
  latestFacts: ExternalSourceFacts | null | undefined,
): SourceFactDiff[] {
  const before = startFacts ?? {};
  const after = latestFacts ?? {};
  const diffs: SourceFactDiff[] = [];

  for (const field of ['state', 'assignee', 'priority'] as const) {
    const prevVal = typeof before[field] === 'string' && before[field].trim() ? before[field].trim() : null;
    const nextVal = typeof after[field] === 'string' && after[field].trim() ? after[field].trim() : null;
    if (prevVal !== nextVal) {
      diffs.push({ field, before: prevVal, after: nextVal });
    }
  }

  const prevLabels = Array.isArray(before.labels)
    ? before.labels.map((s) => String(s).trim()).filter(Boolean).sort()
    : [];
  const nextLabels = Array.isArray(after.labels)
    ? after.labels.map((s) => String(s).trim()).filter(Boolean).sort()
    : [];
  if (
    prevLabels.length !== nextLabels.length ||
    prevLabels.some((val, idx) => val !== nextLabels[idx])
  ) {
    diffs.push({
      field: 'labels',
      before: prevLabels.length > 0 ? prevLabels : null,
      after: nextLabels.length > 0 ? nextLabels : null,
    });
  }

  return diffs;
}

export function formatFactValue(
  value: string | string[] | null | undefined,
  emptyLabel = '—',
): string {
  if (value === null || value === undefined) return emptyLabel;
  if (Array.isArray(value)) {
    return value.length > 0 ? value.join(', ') : emptyLabel;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : emptyLabel;
}

export function shortSha256(sha: string | null | undefined): string {
  if (!sha) return '—';
  const clean = sha.trim();
  if (clean.length <= 16) return clean;
  return `${clean.slice(0, 12)}…${clean.slice(-6)}`;
}

/**
 * Parses comma- or newline-separated sender allowlist text into deduplicated entries
 * (exact emails like `ops@corp.com` or domain rules like `@corp.com`).
 */
export function parseSenderAllowlistInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,;]+/)) {
    const cleaned = part.trim().toLowerCase();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

/** Parses comma-separated labels into deduplicated trimmed strings. */
export function parseLabelsInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,;\n]+/)) {
    const cleaned = part.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

/** Checks whether a simulated prompt contains the mandatory untrusted email fence. */
export function hasUntrustedEmailFence(fencedPrompt: string | null | undefined): boolean {
  if (!fencedPrompt) return false;
  return (
    fencedPrompt.includes('<untrusted-source source="email">') &&
    fencedPrompt.includes('</untrusted-source>')
  );
}

/** Basic UUID v4 / standard UUID shape check for form validation. */
export function isUuidLike(value: string | null | undefined): boolean {
  if (!value) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value.trim(),
  );
}
