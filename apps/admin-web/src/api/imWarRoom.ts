/**
 * API client for Wave 58 FE-1:
 * IM War-Room Channel Buffer & Interactive Approval Cards (`/im-warroom/*`).
 *
 * Backend routes (`client` baseURL already includes `/api`):
 * - `GET    /im-warroom/bindings`
 * - `POST   /im-warroom/bindings` (ADMIN)
 * - `PATCH  /im-warroom/bindings/:id` (ADMIN)
 * - `DELETE /im-warroom/bindings/:id` (ADMIN)
 * - `POST   /im-warroom/bindings/:id/simulate-buffer`
 * - `POST   /im-warroom/cards/preview`
 * - `GET    /im-warroom/card-actions` (ADMIN ONLY)
 * - `POST   /im-warroom/card-actions/:nonce/verify-decision`
 *
 * All interfaces & types live in `pages/im-warroom/imWarRoomTypes.ts` and are
 * re-exported strictly via `export type { ... }` so `check-web-type-drift` stays at 0.
 */
import { client } from './client';
import {
  IM_WARROOM_CARD_DECISIONS,
  IM_WARROOM_CARD_FORMATS,
  IM_WARROOM_DEFAULT_DEBOUNCE_MS,
  IM_WARROOM_DEFAULT_MAX_BATCH,
  IM_WARROOM_FLUSH_REASONS,
  IM_WARROOM_PLATFORMS,
  IM_WARROOM_RISK_LEVELS,
  IM_WARROOM_VERIFY_FAILURE_REASONS,
  type CreateImWarRoomBindingPayload,
  type DeleteImWarRoomBindingResponse,
  type ImWarRoomBindingListResponse,
  type ImWarRoomBindingView,
  type ImWarRoomCardActionListResponse,
  type ImWarRoomCardActionView,
  type ImWarRoomCardDecision,
  type ImWarRoomCardFormat,
  type ImWarRoomFlushReason,
  type ImWarRoomPlatform,
  type ImWarRoomRiskLevel,
  type ImWarRoomVerifyFailureReason,
  type ListImWarRoomBindingsQuery,
  type ListImWarRoomCardActionsQuery,
  type PreviewImWarRoomCardPayload,
  type PreviewImWarRoomCardResponse,
  type SimulateImWarRoomBufferConfigView,
  type SimulateImWarRoomBufferPayload,
  type SimulateImWarRoomBufferResponse,
  type SimulatedImWarRoomBatchView,
  type SimulatedImWarRoomMessageView,
  type UpdateImWarRoomBindingPayload,
  type VerifyImWarRoomCardDecisionPayload,
  type VerifyImWarRoomCardDecisionResponse,
} from '../pages/im-warroom/imWarRoomTypes';

export type {
  BurstParseResult,
  CreateImWarRoomBindingPayload,
  DeleteImWarRoomBindingResponse,
  ImWarRoomBindingListResponse,
  ImWarRoomBindingView,
  ImWarRoomCardActionListResponse,
  ImWarRoomCardActionView,
  ImWarRoomCardDecision,
  ImWarRoomCardDecisionFilter,
  ImWarRoomCardFormat,
  ImWarRoomEnabledFilter,
  ImWarRoomFlushReason,
  ImWarRoomPanelProps,
  ImWarRoomPlatform,
  ImWarRoomPlatformFilter,
  ImWarRoomRiskLevel,
  ImWarRoomSubmittableDecision,
  ImWarRoomTabKey,
  ImWarRoomVerifyFailureReason,
  ListImWarRoomBindingsQuery,
  ListImWarRoomCardActionsQuery,
  PreviewImWarRoomCardPayload,
  PreviewImWarRoomCardResponse,
  SimulateImWarRoomBufferConfigView,
  SimulateImWarRoomBufferPayload,
  SimulateImWarRoomBufferResponse,
  SimulateImWarRoomMessageInput,
  SimulatedImWarRoomBatchView,
  SimulatedImWarRoomMessageView,
  UpdateImWarRoomBindingPayload,
  VerifyImWarRoomCardDecisionPayload,
  VerifyImWarRoomCardDecisionResponse,
} from '../pages/im-warroom/imWarRoomTypes';

const IM_WARROOM_BASE = '/im-warroom';

const PLATFORM_SET = new Set<string>(IM_WARROOM_PLATFORMS);
const DECISION_SET = new Set<string>(IM_WARROOM_CARD_DECISIONS);
const RISK_SET = new Set<string>(IM_WARROOM_RISK_LEVELS);
const FORMAT_SET = new Set<string>(IM_WARROOM_CARD_FORMATS);
const FLUSH_REASON_SET = new Set<string>(IM_WARROOM_FLUSH_REASONS);
const VERIFY_REASON_SET = new Set<string>(IM_WARROOM_VERIFY_FAILURE_REASONS);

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

function normalizePlatform(raw: unknown): ImWarRoomPlatform {
  return typeof raw === 'string' && PLATFORM_SET.has(raw)
    ? (raw as ImWarRoomPlatform)
    : 'generic';
}

function normalizeDecision(raw: unknown): ImWarRoomCardDecision {
  return typeof raw === 'string' && DECISION_SET.has(raw)
    ? (raw as ImWarRoomCardDecision)
    : 'pending';
}

function normalizeRiskLevel(raw: unknown): ImWarRoomRiskLevel {
  return typeof raw === 'string' && RISK_SET.has(raw)
    ? (raw as ImWarRoomRiskLevel)
    : 'medium';
}

function normalizeCardFormat(raw: unknown): ImWarRoomCardFormat {
  return typeof raw === 'string' && FORMAT_SET.has(raw)
    ? (raw as ImWarRoomCardFormat)
    : 'generic_approval_card';
}

function normalizeFlushReason(raw: unknown): ImWarRoomFlushReason {
  return typeof raw === 'string' && FLUSH_REASON_SET.has(raw)
    ? (raw as ImWarRoomFlushReason)
    : 'debounce_elapsed';
}

function normalizeVerifyReason(raw: unknown): ImWarRoomVerifyFailureReason | null {
  if (typeof raw !== 'string') return null;
  return VERIFY_REASON_SET.has(raw)
    ? (raw as ImWarRoomVerifyFailureReason)
    : null;
}

function normalizeBinding(raw: unknown): ImWarRoomBindingView {
  const r = asRecord(raw);
  return {
    id: asString(r.id),
    platform: normalizePlatform(r.platform),
    channelId: asString(r.channelId),
    channelName: asString(r.channelName),
    projectId: asNullableString(r.projectId),
    targetEmployeeId: asNullableString(r.targetEmployeeId),
    warRoomId: asNullableString(r.warRoomId),
    enabled: Boolean(r.enabled),
    debounceWindowMs: asNonNegInt(
      r.debounceWindowMs,
      IM_WARROOM_DEFAULT_DEBOUNCE_MS,
    ),
    maxBatchMessages: Math.max(
      1,
      asNonNegInt(r.maxBatchMessages, IM_WARROOM_DEFAULT_MAX_BATCH),
    ),
    requireMention:
      typeof r.requireMention === 'boolean' ? r.requireMention : true,
    allowInteractiveApprovals: Boolean(r.allowInteractiveApprovals),
    createdBy: asNullableNumber(r.createdBy),
    createdAt: asString(r.createdAt),
    updatedAt: asString(r.updatedAt),
  };
}

function normalizeSimulatedMessage(raw: unknown): SimulatedImWarRoomMessageView {
  const r = asRecord(raw);
  return {
    id: asString(r.id),
    senderId: asString(r.senderId),
    senderName: asString(r.senderName, asString(r.senderId)),
    channelId: asString(r.channelId),
    threadKey: asNullableString(r.threadKey),
    timestampMs: asNonNegInt(r.timestampMs, 0),
    mentionedBot: Boolean(r.mentionedBot),
    scrubbedText: asString(r.scrubbedText),
    secretsRedacted: Boolean(r.secretsRedacted),
    fenceEscapesNeutralized: asNonNegInt(r.fenceEscapesNeutralized, 0),
  };
}

function normalizeSimulatedBatch(raw: unknown): SimulatedImWarRoomBatchView {
  const r = asRecord(raw);
  const messages = Array.isArray(r.messages)
    ? r.messages.map(normalizeSimulatedMessage)
    : [];
  return {
    correlationKey: asString(r.correlationKey),
    channelId: asString(r.channelId),
    threadKey: asNullableString(r.threadKey),
    messageCount: asNonNegInt(r.messageCount, messages.length),
    senderIds: asStringArray(r.senderIds),
    firstTimestampMs: asNonNegInt(r.firstTimestampMs, 0),
    lastTimestampMs: asNonNegInt(r.lastTimestampMs, 0),
    windowSpanMs: asNonNegInt(r.windowSpanMs, 0),
    mentionedBot: Boolean(r.mentionedBot),
    flushReason: normalizeFlushReason(r.flushReason),
    secretsRedactedCount: asNonNegInt(r.secretsRedactedCount, 0),
    fenceEscapesNeutralized: asNonNegInt(r.fenceEscapesNeutralized, 0),
    fencedTranscript: asString(r.fencedTranscript),
    messages,
  };
}

function normalizeSimConfig(raw: unknown): SimulateImWarRoomBufferConfigView {
  const r = asRecord(raw);
  return {
    debounceWindowMs: asNonNegInt(
      r.debounceWindowMs,
      IM_WARROOM_DEFAULT_DEBOUNCE_MS,
    ),
    maxBatchMessages: Math.max(
      1,
      asNonNegInt(r.maxBatchMessages, IM_WARROOM_DEFAULT_MAX_BATCH),
    ),
    requireMention:
      typeof r.requireMention === 'boolean' ? r.requireMention : true,
    botHandle: asNullableString(r.botHandle),
  };
}

function normalizeSimulateResponse(raw: unknown): SimulateImWarRoomBufferResponse {
  const r = asRecord(raw);
  const batches = Array.isArray(r.batches)
    ? r.batches.map(normalizeSimulatedBatch)
    : [];
  return {
    bindingId: asString(r.bindingId),
    platform: normalizePlatform(r.platform),
    channelId: asString(r.channelId),
    channelName: asString(r.channelName),
    totalInputMessages: asNonNegInt(r.totalInputMessages, 0),
    keptMessageCount: asNonNegInt(r.keptMessageCount, 0),
    droppedUnmentionedCount: asNonNegInt(r.droppedUnmentionedCount, 0),
    secretsRedactedCount: asNonNegInt(r.secretsRedactedCount, 0),
    fenceEscapesNeutralized: asNonNegInt(r.fenceEscapesNeutralized, 0),
    config: normalizeSimConfig(r.config),
    batches,
  };
}

function normalizeCardPreview(raw: unknown): PreviewImWarRoomCardResponse {
  const r = asRecord(raw);
  return {
    platform: normalizePlatform(r.platform),
    format: normalizeCardFormat(r.format),
    bindingId: asNullableString(r.bindingId),
    channelId: asString(r.channelId),
    threadKey: asNullableString(r.threadKey),
    approvalId: asNullableString(r.approvalId),
    title: asString(r.title),
    summary: asString(r.summary),
    riskLevel: normalizeRiskLevel(r.riskLevel),
    actionNonce: asString(r.actionNonce),
    hmacSignature: asString(r.hmacSignature),
    expiresAt: asString(r.expiresAt),
    secretsRedacted: Boolean(r.secretsRedacted),
    payloadSha256: asString(r.payloadSha256),
    cardPayload: asRecord(r.cardPayload),
  };
}

function normalizeCardAction(raw: unknown): ImWarRoomCardActionView {
  const r = asRecord(raw);
  return {
    id: asString(r.id),
    bindingId: asNullableString(r.bindingId),
    approvalId: asNullableString(r.approvalId),
    platform: normalizePlatform(r.platform),
    channelId: asString(r.channelId),
    threadKey: asNullableString(r.threadKey),
    actionNonce: asString(r.actionNonce),
    decision: normalizeDecision(r.decision),
    actorImUserId: asNullableString(r.actorImUserId),
    actorUserId: asNullableNumber(r.actorUserId),
    payloadSha256: asString(r.payloadSha256),
    expiresAt: asString(r.expiresAt),
    decidedAt: asNullableString(r.decidedAt),
    createdAt: asString(r.createdAt),
  };
}

function normalizeVerifyResponse(
  raw: unknown,
): VerifyImWarRoomCardDecisionResponse {
  const r = asRecord(raw);
  return {
    verified: Boolean(r.verified),
    replayed: Boolean(r.replayed),
    expired: Boolean(r.expired),
    reason: normalizeVerifyReason(r.reason),
    actionNonce: asString(r.actionNonce),
    decision: normalizeDecision(r.decision),
    verifiedAt: asString(r.verifiedAt),
    cardAction: r.cardAction ? normalizeCardAction(r.cardAction) : null,
  };
}

function compactQuery(
  params?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!params) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      out[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

// ── Bindings CRUD Endpoints ─────────────────────────────────────────────────

export async function listImWarRoomBindings(
  query?: ListImWarRoomBindingsQuery,
  signal?: AbortSignal,
): Promise<ImWarRoomBindingListResponse> {
  const res = await client.get<unknown>(`${IM_WARROOM_BASE}/bindings`, {
    params: compactQuery(query as Record<string, unknown> | undefined),
    signal,
  });
  const rec = asRecord(res);
  const rawItems = Array.isArray(rec.items)
    ? rec.items
    : Array.isArray(res)
      ? res
      : [];
  const items = rawItems.map(normalizeBinding);
  return {
    items,
    total: asNonNegInt(rec.total, items.length),
  };
}

export async function createImWarRoomBinding(
  payload: CreateImWarRoomBindingPayload,
): Promise<ImWarRoomBindingView> {
  const res = await client.post<unknown>(`${IM_WARROOM_BASE}/bindings`, payload);
  return normalizeBinding(res);
}

export async function updateImWarRoomBinding(
  id: string,
  payload: UpdateImWarRoomBindingPayload,
): Promise<ImWarRoomBindingView> {
  const res = await client.patch<unknown>(
    `${IM_WARROOM_BASE}/bindings/${encodeURIComponent(id)}`,
    payload,
  );
  return normalizeBinding(res);
}

export async function deleteImWarRoomBinding(
  id: string,
): Promise<DeleteImWarRoomBindingResponse> {
  const res = await client.delete<unknown>(
    `${IM_WARROOM_BASE}/bindings/${encodeURIComponent(id)}`,
  );
  const rec = asRecord(res);
  return {
    deleted: rec.deleted !== false,
    id: asString(rec.id, id),
  };
}

// ── Burst Buffer Simulator Endpoint (Zero-Write) ────────────────────────────

export async function simulateImWarRoomBuffer(
  bindingId: string,
  payload: SimulateImWarRoomBufferPayload,
  signal?: AbortSignal,
): Promise<SimulateImWarRoomBufferResponse> {
  const res = await client.post<unknown>(
    `${IM_WARROOM_BASE}/bindings/${encodeURIComponent(bindingId)}/simulate-buffer`,
    payload,
    { signal },
  );
  return normalizeSimulateResponse(res);
}

// ── Interactive Approval Card Preview & Verification Endpoints ──────────────

export async function previewImWarRoomCard(
  payload: PreviewImWarRoomCardPayload,
  signal?: AbortSignal,
): Promise<PreviewImWarRoomCardResponse> {
  const res = await client.post<unknown>(
    `${IM_WARROOM_BASE}/cards/preview`,
    payload,
    { signal },
  );
  return normalizeCardPreview(res);
}

export async function listImWarRoomCardActions(
  query?: ListImWarRoomCardActionsQuery,
  signal?: AbortSignal,
): Promise<ImWarRoomCardActionListResponse> {
  const res = await client.get<unknown>(`${IM_WARROOM_BASE}/card-actions`, {
    params: compactQuery(query as Record<string, unknown> | undefined),
    signal,
  });
  const rec = asRecord(res);
  const rawItems = Array.isArray(rec.items)
    ? rec.items
    : Array.isArray(res)
      ? res
      : [];
  const items = rawItems.map(normalizeCardAction);
  return {
    items,
    total: asNonNegInt(rec.total, items.length),
  };
}

export async function verifyImWarRoomCardDecision(
  nonce: string,
  payload: VerifyImWarRoomCardDecisionPayload,
): Promise<VerifyImWarRoomCardDecisionResponse> {
  const res = await client.post<unknown>(
    `${IM_WARROOM_BASE}/card-actions/${encodeURIComponent(nonce)}/verify-decision`,
    payload,
  );
  return normalizeVerifyResponse(res);
}

export const imWarRoomApi = {
  listBindings: listImWarRoomBindings,
  createBinding: createImWarRoomBinding,
  updateBinding: updateImWarRoomBinding,
  deleteBinding: deleteImWarRoomBinding,
  simulateBuffer: simulateImWarRoomBuffer,
  previewCard: previewImWarRoomCard,
  listCardActions: listImWarRoomCardActions,
  verifyCardDecision: verifyImWarRoomCardDecision,
};
