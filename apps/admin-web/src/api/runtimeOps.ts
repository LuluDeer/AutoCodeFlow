/**
 * Enterprise Runtime Operations & Workspace Broadcast Banners API client.
 *
 * Backend prefix is `/api/runtime-ops` (`client` already configures `/api`
 * as baseURL, so relative `/runtime-ops/*` paths are passed).
 *
 * All DTO interfaces live in `pages/settings/runtime-ops/types.ts` and are
 * re-exported via `export type` to keep `scripts/check-web-type-drift.mjs` clean.
 */
import { client } from './client';
import {
  WORKSPACE_BANNERS_REFRESH_EVENT,
  type CreateWorkspaceBannerPayload,
  type DeleteWorkspaceBannerResult,
  type EventLoopSnapshot,
  type StorageCleanupOptions,
  type StorageCleanupResult,
  type StorageFootprintSnapshot,
  type UpdateWorkspaceBannerPayload,
  type WorkspaceBannerView,
} from '../pages/settings/runtime-ops/types';

export {
  BANNER_ACTION_LABEL_MAX_LENGTH,
  BANNER_ACTION_URL_MAX_LENGTH,
  BANNER_AUDIENCES,
  BANNER_MESSAGE_MAX_LENGTH,
  BANNER_SEVERITIES,
  BANNER_STATUSES,
  BANNER_TITLE_MAX_LENGTH,
  EVENT_LOOP_STATUSES,
  STORAGE_BUCKET_IDS,
  STORAGE_CLEANUP_DEFAULT_OLDER_THAN_HOURS,
  STORAGE_CLEANUP_MAX_OLDER_THAN_HOURS,
  STORAGE_CLEANUP_MIN_OLDER_THAN_HOURS,
  WORKSPACE_BANNERS_MAX_COUNT,
  WORKSPACE_BANNERS_REFRESH_EVENT,
} from '../pages/settings/runtime-ops/types';

export type {
  BannerAudience,
  BannerSeverity,
  BannerStatus,
  CreateWorkspaceBannerPayload,
  DeleteWorkspaceBannerResult,
  EventLoopMemorySnapshot,
  EventLoopSnapshot,
  EventLoopStatus,
  StorageBucketFootprint,
  StorageBucketId,
  StorageCleanupBucketResult,
  StorageCleanupOptions,
  StorageCleanupResult,
  StorageFootprintLimits,
  StorageFootprintSnapshot,
  UpdateWorkspaceBannerPayload,
  WorkspaceBanner,
  WorkspaceBannerView,
} from '../pages/settings/runtime-ops/types';

/** Notify mounted global broadcast strips to refresh immediately after CRUD mutations. */
export function notifyWorkspaceBannersChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(WORKSPACE_BANNERS_REFRESH_EVENT));
  }
}

/**
 * GET /api/runtime-ops/banners/active — Active banners matching the current user role.
 * Supports `skipGlobalToast` & `skipRetry` so layout shell polling fails open silently.
 */
export function listActiveBanners(
  signal?: AbortSignal,
  options?: { skipGlobalToast?: boolean; skipRetry?: boolean },
): Promise<WorkspaceBannerView[]> {
  return client.get<WorkspaceBannerView[]>('/runtime-ops/banners/active', {
    ...(signal ? { signal } : {}),
    ...(options?.skipGlobalToast ? { skipGlobalToast: true } : {}),
    ...(options?.skipRetry ? { skipRetry: true } : {}),
  });
}

/** GET /api/runtime-ops/banners — All configured workspace banners with computed status (ADMIN). */
export function listAllBanners(
  signal?: AbortSignal,
): Promise<WorkspaceBannerView[]> {
  return client.get<WorkspaceBannerView[]>(
    '/runtime-ops/banners',
    signal ? { signal } : undefined,
  );
}

/** POST /api/runtime-ops/banners — Create a scheduled workspace broadcast banner (ADMIN). */
export async function createBanner(
  payload: CreateWorkspaceBannerPayload,
): Promise<WorkspaceBannerView> {
  const created = await client.post<WorkspaceBannerView>(
    '/runtime-ops/banners',
    payload,
  );
  notifyWorkspaceBannersChanged();
  return created;
}

/** PATCH /api/runtime-ops/banners/:id — Update an existing workspace banner (ADMIN). */
export async function updateBanner(
  id: string,
  payload: UpdateWorkspaceBannerPayload,
): Promise<WorkspaceBannerView> {
  const updated = await client.patch<WorkspaceBannerView>(
    `/runtime-ops/banners/${encodeURIComponent(id)}`,
    payload,
  );
  notifyWorkspaceBannersChanged();
  return updated;
}

/** DELETE /api/runtime-ops/banners/:id — Permanently remove a workspace banner (ADMIN). */
export async function deleteBanner(
  id: string,
): Promise<DeleteWorkspaceBannerResult> {
  const result = await client.delete<DeleteWorkspaceBannerResult>(
    `/runtime-ops/banners/${encodeURIComponent(id)}`,
  );
  notifyWorkspaceBannersChanged();
  return result;
}

/** GET /api/runtime-ops/event-loop — Real-time event-loop stall watchdog & memory telemetry (ADMIN). */
export function getEventLoopHealth(
  signal?: AbortSignal,
): Promise<EventLoopSnapshot> {
  return client.get<EventLoopSnapshot>(
    '/runtime-ops/event-loop',
    signal ? { signal } : undefined,
  );
}

/** POST /api/runtime-ops/event-loop/reset — Reset event-loop delay histogram & stall window (ADMIN). */
export function resetEventLoopHealth(): Promise<EventLoopSnapshot> {
  return client.post<EventLoopSnapshot>('/runtime-ops/event-loop/reset');
}

/** GET /api/runtime-ops/storage-footprint — Bounded read-only scan of allowlisted cache/temp buckets (ADMIN). */
export function getStorageFootprint(
  signal?: AbortSignal,
): Promise<StorageFootprintSnapshot> {
  return client.get<StorageFootprintSnapshot>(
    '/runtime-ops/storage-footprint',
    signal ? { signal } : undefined,
  );
}

/**
 * POST /api/runtime-ops/storage-cleanup — Dry-run preview or confirmed selective cleanup (ADMIN).
 * Note: backend enforces `confirm: true` whenever `dryRun: false`.
 */
export function cleanupStorage(
  options: StorageCleanupOptions = {},
): Promise<StorageCleanupResult> {
  const body: Record<string, unknown> = {
    dryRun: options.dryRun ?? true,
  };
  if (options.buckets && options.buckets.length > 0) {
    body.buckets = [...options.buckets];
  }
  if (
    typeof options.olderThanHours === 'number' &&
    Number.isFinite(options.olderThanHours)
  ) {
    body.olderThanHours = Math.trunc(options.olderThanHours);
  }
  if (options.confirm !== undefined) {
    body.confirm = options.confirm;
  }
  return client.post<StorageCleanupResult>('/runtime-ops/storage-cleanup', body);
}
