/**
 * API client for Digital Employee Cross-Entity Activity Audit Replay
 * (`GET /employees/:employeeId/activity-replay` and
 * `POST /employees/:employeeId/activity-replay/export`).
 *
 * All interfaces live in `components/employee/employeeActivityReplayTypes.ts`
 * and are re-exported strictly via `export type` so `check-web-type-drift`
 * stays at 0.
 */
import { client } from './client';
import {
  ACTIVITY_REPLAY_EXPORT_FORMATS,
  ACTIVITY_REPLAY_FRAME_STATUSES,
  ACTIVITY_REPLAY_LANES,
  createEmptyLaneCounts,
  type ActivityReplayExportDossier,
  type ActivityReplayExportFormat,
  type ActivityReplayExportPayload,
  type ActivityReplayFrame,
  type ActivityReplayFrameStatus,
  type ActivityReplayLane,
  type ActivityReplayQueryParams,
  type ActivityReplayTimeline,
} from '../components/employee/employeeActivityReplayTypes';

export type {
  ActivityReplayCopy,
  ActivityReplayCrossLink,
  ActivityReplayExportDossier,
  ActivityReplayExportFormat,
  ActivityReplayExportPayload,
  ActivityReplayFrame,
  ActivityReplayFrameStatus,
  ActivityReplayLane,
  ActivityReplayPayloadSlices,
  ActivityReplayQueryParams,
  ActivityReplaySpeed,
  ActivityReplayStatusFilter,
  ActivityReplayTimeline,
  ActivityReplayWindowPreset,
  EmployeeActivityReplayPanelProps,
} from '../components/employee/employeeActivityReplayTypes';

const LANE_SET = new Set<string>(ACTIVITY_REPLAY_LANES);
const STATUS_SET = new Set<string>(ACTIVITY_REPLAY_FRAME_STATUSES);
const FORMAT_SET = new Set<string>(ACTIVITY_REPLAY_EXPORT_FORMATS);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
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

function asNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeLane(raw: unknown): ActivityReplayLane {
  if (typeof raw === 'string' && LANE_SET.has(raw)) {
    return raw as ActivityReplayLane;
  }
  return 'audit';
}

function normalizeStatus(raw: unknown): ActivityReplayFrameStatus {
  if (typeof raw === 'string' && STATUS_SET.has(raw)) {
    return raw as ActivityReplayFrameStatus;
  }
  return 'ok';
}

function normalizeFrame(raw: unknown, index: number): ActivityReplayFrame {
  const rec = asRecord(raw);
  const lane = normalizeLane(rec.lane);
  const entityId = asNullableString(rec.entityId) ?? `row-${index}`;
  const eventId = asNullableString(rec.eventId) ?? `${lane}:${entityId}`;
  const sessionId = asNullableString(rec.sessionId);
  const correlationId = asNullableString(rec.correlationId);

  return {
    eventId,
    lane,
    occurredAt: asNullableString(rec.occurredAt) ?? new Date(0).toISOString(),
    title: asNullableString(rec.title) ?? eventId,
    status: normalizeStatus(rec.status),
    summary: typeof rec.summary === 'string' ? rec.summary : '',
    entityId,
    ...(sessionId ? { sessionId } : {}),
    ...(correlationId ? { correlationId } : {}),
    metadata: asRecord(rec.metadata),
  };
}

function normalizeLaneCounts(
  raw: unknown,
  frames: ReadonlyArray<ActivityReplayFrame>,
): Record<ActivityReplayLane, number> {
  const counts = createEmptyLaneCounts();
  const rec = asRecord(raw);
  const hasServerCounts = ACTIVITY_REPLAY_LANES.some(
    (lane) => typeof rec[lane] === 'number',
  );
  if (hasServerCounts) {
    for (const lane of ACTIVITY_REPLAY_LANES) {
      counts[lane] = asNonNegInt(rec[lane], 0);
    }
    return counts;
  }
  for (const frame of frames) {
    counts[frame.lane] += 1;
  }
  return counts;
}

function normalizeDegradedLanes(raw: unknown): ActivityReplayLane[] {
  if (!Array.isArray(raw)) return [];
  const out: ActivityReplayLane[] = [];
  const seen = new Set<ActivityReplayLane>();
  for (const item of raw) {
    if (typeof item !== 'string' || !LANE_SET.has(item)) continue;
    const lane = item as ActivityReplayLane;
    if (seen.has(lane)) continue;
    seen.add(lane);
    out.push(lane);
  }
  return out;
}

function normalizeTimeline(
  raw: unknown,
  fallbackEmployeeId: string,
): ActivityReplayTimeline {
  const rec = asRecord(raw);
  const rawFrames = Array.isArray(rec.frames) ? rec.frames : [];
  const frames = rawFrames.map((item, idx) => normalizeFrame(item, idx));
  const nowIso = new Date().toISOString();

  return {
    employeeId: asNullableString(rec.employeeId) ?? fallbackEmployeeId,
    employeeName: asNullableString(rec.employeeName),
    from: asNullableString(rec.from) ?? nowIso,
    to: asNullableString(rec.to) ?? nowIso,
    laneCounts: normalizeLaneCounts(rec.laneCounts, frames),
    totalFrames: asNonNegInt(rec.totalFrames, frames.length),
    nextCursor: asNullableString(rec.nextCursor),
    frames,
    degradedLanes: normalizeDegradedLanes(rec.degradedLanes),
    generatedAt: asNullableString(rec.generatedAt) ?? nowIso,
  };
}

function normalizeExportDossier(
  raw: unknown,
  fallbackEmployeeId: string,
  fallbackFormat: ActivityReplayExportFormat,
): ActivityReplayExportDossier {
  const rec = asRecord(raw);
  const rawFormat = typeof rec.format === 'string' ? rec.format : fallbackFormat;
  const format: ActivityReplayExportFormat = FORMAT_SET.has(rawFormat)
    ? (rawFormat as ActivityReplayExportFormat)
    : fallbackFormat;
  const ext = format === 'json' ? 'json' : 'md';
  const defaultFilename = `activity-replay-${fallbackEmployeeId.slice(0, 8)}.${ext}`;

  return {
    employeeId: asNullableString(rec.employeeId) ?? fallbackEmployeeId,
    filename: asNullableString(rec.filename) ?? defaultFilename,
    format,
    content: typeof rec.content === 'string' ? rec.content : '',
    contentSha256: asNullableString(rec.contentSha256) ?? '',
    frameCount: asNonNegInt(rec.frameCount, 0),
    scrubbed: rec.scrubbed !== false,
    generatedAt: asNullableString(rec.generatedAt) ?? new Date().toISOString(),
  };
}

export async function fetchEmployeeActivityReplay(
  employeeId: string,
  params?: ActivityReplayQueryParams,
  signal?: AbortSignal,
): Promise<ActivityReplayTimeline> {
  const safeEmpId = employeeId.trim();
  const query: Record<string, string | number> = {};
  if (params?.from) query.from = params.from;
  if (params?.to) query.to = params.to;
  if (params?.lanes && params.lanes.length > 0) {
    query.lanes = params.lanes.join(',');
  }
  if (typeof params?.limit === 'number' && Number.isFinite(params.limit)) {
    query.limit = Math.min(200, Math.max(1, Math.trunc(params.limit)));
  }
  if (params?.cursor) query.cursor = params.cursor;

  const raw = await client.get<unknown>(
    `/employees/${encodeURIComponent(safeEmpId)}/activity-replay`,
    {
      params: query,
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  return normalizeTimeline(raw, safeEmpId);
}

export async function exportEmployeeActivityReplay(
  employeeId: string,
  payload?: ActivityReplayExportPayload,
  signal?: AbortSignal,
): Promise<ActivityReplayExportDossier> {
  const safeEmpId = employeeId.trim();
  const format: ActivityReplayExportFormat = payload?.format ?? 'markdown';
  const body: Record<string, unknown> = { format };
  if (payload?.from) body.from = payload.from;
  if (payload?.to) body.to = payload.to;
  if (payload?.lanes !== undefined) {
    body.lanes = Array.isArray(payload.lanes)
      ? [...payload.lanes]
      : payload.lanes;
  }
  if (typeof payload?.limit === 'number' && Number.isFinite(payload.limit)) {
    body.limit = Math.min(200, Math.max(1, Math.trunc(payload.limit)));
  }

  const raw = await client.post<unknown>(
    `/employees/${encodeURIComponent(safeEmpId)}/activity-replay/export`,
    body,
    {
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  return normalizeExportDossier(raw, safeEmpId, format);
}
