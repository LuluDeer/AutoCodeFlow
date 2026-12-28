/**
 * 企业级运行时运维套件（Runtime Ops）共享领域类型与常量。
 *
 * 零 DB 迁移设计：
 * - 工作区定时公告持久化在 `system_configs` 的 `runtimeOps.workspaceBanners` 键下；
 * - 事件循环卡顿监控基于 Node.js `perf_hooks.monitorEventLoopDelay` 内存直方图；
 * - 存储占用与选择性清理仅面向受控白名单临时/缓存目录，绝不触碰源码、配置与数据库卷。
 */

export const WORKSPACE_BANNERS_CONFIG_KEY = "runtimeOps.workspaceBanners";
export const WORKSPACE_BANNERS_MAX_COUNT = 30;
export const BANNER_TITLE_MAX_LENGTH = 120;
export const BANNER_MESSAGE_MAX_LENGTH = 1000;
export const BANNER_ACTION_LABEL_MAX_LENGTH = 48;
export const BANNER_ACTION_URL_MAX_LENGTH = 512;

export const BANNER_SEVERITIES = ["info", "warning", "danger"] as const;
export type BannerSeverity = (typeof BANNER_SEVERITIES)[number];

export const BANNER_AUDIENCES = ["all", "admin", "user"] as const;
export type BannerAudience = (typeof BANNER_AUDIENCES)[number];

export const BANNER_STATUSES = [
  "active",
  "scheduled",
  "disabled",
  "expired",
] as const;
export type BannerStatus = (typeof BANNER_STATUSES)[number];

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

export interface RuntimeOpsActorContext {
  userId?: number;
  username?: string;
  ip?: string;
}

// ─── Event-Loop Watchdog ────────────────────────────────────────────────────

export const EVENT_LOOP_STATUSES = ["healthy", "degraded", "stalled"] as const;
export type EventLoopStatus = (typeof EVENT_LOOP_STATUSES)[number];

export const EVENT_LOOP_RESOLUTION_MS = 20;
export const EVENT_LOOP_PROBE_INTERVAL_MS = 1000;
export const EVENT_LOOP_DEGRADED_THRESHOLD_MS = 100;
export const EVENT_LOOP_STALL_THRESHOLD_MS = 250;
export const EVENT_LOOP_STALL_WINDOW_MS = 15 * 60 * 1000;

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

// ─── Storage Hygiene ────────────────────────────────────────────────────────

export const STORAGE_BUCKET_IDS = [
  "agent-spill",
  "ai-media-cache",
  "package-upload-tmp",
  "runtime-temp",
] as const;
export type StorageBucketId = (typeof STORAGE_BUCKET_IDS)[number];

export const STORAGE_SCAN_MAX_DEPTH = 4;
export const STORAGE_SCAN_MAX_FILES = 5000;
export const STORAGE_CLEANUP_MIN_OLDER_THAN_HOURS = 1;
export const STORAGE_CLEANUP_DEFAULT_OLDER_THAN_HOURS = 24;
export const STORAGE_CLEANUP_MAX_OLDER_THAN_HOURS = 24 * 365;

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

export interface StorageFootprintLimits {
  maxDepth: number;
  maxFilesPerBucket: number;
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
