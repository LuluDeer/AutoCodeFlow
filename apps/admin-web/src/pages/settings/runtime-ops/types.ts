/**
 * Enterprise Runtime Operations & Workspace Broadcast Banners — Shared Types.
 *
 * Mirrors `apps/admin-api/src/modules/runtime-ops/runtime-ops.types.ts` and
 * `dto/runtime-ops.dto.ts`. Kept outside `src/api/*.ts` and re-exported via
 * `export type` from `src/api/runtimeOps.ts` to stay clean under
 * `scripts/check-web-type-drift.mjs`.
 */

export const WORKSPACE_BANNERS_MAX_COUNT = 30;
export const BANNER_TITLE_MAX_LENGTH = 120;
export const BANNER_MESSAGE_MAX_LENGTH = 1000;
export const BANNER_ACTION_LABEL_MAX_LENGTH = 48;
export const BANNER_ACTION_URL_MAX_LENGTH = 512;

export const BANNER_SEVERITIES = ['info', 'warning', 'danger'] as const;
export type BannerSeverity = (typeof BANNER_SEVERITIES)[number];

export const BANNER_AUDIENCES = ['all', 'admin', 'user'] as const;
export type BannerAudience = (typeof BANNER_AUDIENCES)[number];

export const BANNER_STATUSES = [
  'active',
  'scheduled',
  'disabled',
  'expired',
] as const;
export type BannerStatus = (typeof BANNER_STATUSES)[number];

export const EVENT_LOOP_STATUSES = ['healthy', 'degraded', 'stalled'] as const;
export type EventLoopStatus = (typeof EVENT_LOOP_STATUSES)[number];

export const STORAGE_BUCKET_IDS = [
  'agent-spill',
  'ai-media-cache',
  'package-upload-tmp',
  'runtime-temp',
] as const;
export type StorageBucketId = (typeof STORAGE_BUCKET_IDS)[number];

export const STORAGE_CLEANUP_MIN_OLDER_THAN_HOURS = 1;
export const STORAGE_CLEANUP_DEFAULT_OLDER_THAN_HOURS = 24;
export const STORAGE_CLEANUP_MAX_OLDER_THAN_HOURS = 24 * 365;

/** Custom browser event dispatched after banner mutations so the top strip refreshes immediately. */
export const WORKSPACE_BANNERS_REFRESH_EVENT = 'acf:workspace-banners-refresh';

export interface WorkspaceBanner {
  id: string;
  title: string;
  message: string;
  severity: BannerSeverity;
  audience: BannerAudience;
  dismissible: boolean;
  enabled: boolean;
  startsAt: string | null;
  endsAt: string | null;
  actionLabel: string | null;
  actionUrl: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  updatedBy: string | null;
}

export interface WorkspaceBannerView extends WorkspaceBanner {
  status: BannerStatus;
}

export interface CreateWorkspaceBannerPayload {
  title: string;
  message: string;
  severity?: BannerSeverity;
  audience?: BannerAudience;
  dismissible?: boolean;
  enabled?: boolean;
  startsAt?: string | null;
  endsAt?: string | null;
  actionLabel?: string | null;
  actionUrl?: string | null;
}

export interface UpdateWorkspaceBannerPayload {
  title?: string;
  message?: string;
  severity?: BannerSeverity;
  audience?: BannerAudience;
  dismissible?: boolean;
  enabled?: boolean;
  startsAt?: string | null;
  endsAt?: string | null;
  actionLabel?: string | null;
  actionUrl?: string | null;
}

export interface DeleteWorkspaceBannerResult {
  deleted: true;
  id: string;
}

export interface EventLoopMemorySnapshot {
  heapUsedMb: number;
  heapTotalMb: number;
  rssMb: number;
  externalMb: number;
}

export interface EventLoopSnapshot {
  capturedAt: string;
  windowStartedAt: string;
  status: EventLoopStatus;
  monitorActive: boolean;
  resolutionMs: number;
  degradedThresholdMs: number;
  stallThresholdMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  meanMs: number;
  minMs: number;
  sampleCount: number;
  stallCount: number;
  recentStallCount: number;
  lastStallAt: string | null;
  lastStallMs: number | null;
  warnings: string[];
  memory: EventLoopMemorySnapshot;
  uptimeSec: number;
  nodeVersion: string;
  pid: number;
}

export interface StorageFootprintLimits {
  maxDepth: number;
  maxFilesPerBucket: number;
}

export interface StorageBucketFootprint {
  id: StorageBucketId;
  label: string;
  description: string;
  displayPath: string;
  exists: boolean;
  contained: boolean;
  fileCount: number;
  dirCount: number;
  totalBytes: number;
  oldestFileAt: string | null;
  newestFileAt: string | null;
  truncated: boolean;
  skippedSymlinks: number;
  error: string | null;
}

export interface StorageFootprintSnapshot {
  scannedAt: string;
  limits: StorageFootprintLimits;
  totalBytes: number;
  totalFiles: number;
  buckets: StorageBucketFootprint[];
}

export interface StorageCleanupOptions {
  buckets?: readonly StorageBucketId[];
  olderThanHours?: number;
  dryRun?: boolean;
  confirm?: boolean;
}

export interface StorageCleanupBucketResult {
  id: StorageBucketId;
  label: string;
  dryRun: boolean;
  exists: boolean;
  contained: boolean;
  candidateFiles: number;
  candidateBytes: number;
  deletedFiles: number;
  reclaimedBytes: number;
  removedEmptyDirs: number;
  skippedSymlinks: number;
  skippedRecentFiles: number;
  truncated: boolean;
  errors: string[];
}

export interface StorageCleanupResult {
  executedAt: string;
  dryRun: boolean;
  olderThanHours: number;
  cutoffIso: string;
  requestedBuckets: StorageBucketId[];
  totalCandidateFiles: number;
  totalCandidateBytes: number;
  totalDeletedFiles: number;
  totalReclaimedBytes: number;
  buckets: StorageCleanupBucketResult[];
}
