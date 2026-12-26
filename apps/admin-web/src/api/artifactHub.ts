/**
 * W49-2-UI：企业统一交付物中心只读聚合 API 客户端。
 *
 * 后端路由（`client` 的 baseURL 已含 `/api`，响应拦截器已解包信封）：
 *  - `GET /api/artifacts/hub`         跨来源分页列表聚合
 *  - `GET /api/artifacts/hub/stats`   实时来源与格式计数统计
 *  - `GET /api/artifacts/hub/preview` 单条安全预览（直通 ArtifactRichViewer）
 *
 * 遵循 `check-web-type-drift` 守卫约束：所有契约类型均定义在
 * `pages/artifacts/ArtifactHubPanel.tsx` 中，本文件仅做 `export type` 重导出。
 */
import { client } from './client';
import { sanitizeExportFilename } from './tasks';
import type {
  ArtifactHubFormat,
  ArtifactHubFormatCounts,
  ArtifactHubListQuery,
  ArtifactHubListResponse,
  ArtifactHubPanelProps,
  ArtifactHubPreviewQuery,
  ArtifactHubPreviewResponse,
  ArtifactHubSource,
  ArtifactHubSourceCounts,
  ArtifactHubSourceFilter,
  ArtifactHubStatsQuery,
  ArtifactHubStatsResponse,
  ArtifactHubViewMode,
  UnifiedArtifactItem,
  UnifiedArtifactProvenance,
} from '../pages/artifacts/ArtifactHubPanel';

export type {
  ArtifactHubFormat,
  ArtifactHubFormatCounts,
  ArtifactHubListQuery,
  ArtifactHubListResponse,
  ArtifactHubPanelProps,
  ArtifactHubPreviewQuery,
  ArtifactHubPreviewResponse,
  ArtifactHubSource,
  ArtifactHubSourceCounts,
  ArtifactHubSourceFilter,
  ArtifactHubStatsQuery,
  ArtifactHubStatsResponse,
  ArtifactHubViewMode,
  UnifiedArtifactItem,
  UnifiedArtifactProvenance,
};

/** 统一交付物中心三大聚合数据源常量（与后端 ARTIFACT_HUB_SOURCES 对齐）。 */
export const ARTIFACT_HUB_SOURCES = [
  'task_execution',
  'employee_deliverable',
  'session_attachment',
] as const;

/** 统一交付物内容格式分类常量（与后端 ARTIFACT_HUB_FORMATS 对齐）。 */
export const ARTIFACT_HUB_FORMATS = [
  'csv',
  'markdown',
  'html',
  'diff',
  'json',
  'code',
  'image',
  'other',
] as const;

export const ARTIFACT_HUB_DEFAULT_PAGE_SIZE = 24;
export const ARTIFACT_HUB_PREVIEW_DEFAULT_MAX_BYTES = 262_144;

const inFlightHubDownloads = new Map<string, Promise<void>>();

function buildStatsParams(
  query?: ArtifactHubStatsQuery,
): Record<string, string | boolean> {
  const params: Record<string, string | boolean> = {};
  if (!query) return params;
  if (query.source) {
    params.source = query.source;
  }
  const keyword = query.q?.trim().slice(0, 100);
  if (keyword) {
    params.q = keyword;
  }
  if (query.format) {
    params.format = query.format;
  }
  if (query.employeeId?.trim()) {
    params.employeeId = query.employeeId.trim();
  }
  if (query.taskId?.trim()) {
    params.taskId = query.taskId.trim();
  }
  if (query.sessionId?.trim()) {
    params.sessionId = query.sessionId.trim();
  }
  if (query.mine === true) {
    params.mine = true;
  }
  return params;
}

function buildListParams(
  query?: ArtifactHubListQuery,
): Record<string, string | number | boolean> {
  const params: Record<string, string | number | boolean> = buildStatsParams(query);
  if (typeof query?.page === 'number' && Number.isFinite(query.page)) {
    params.page = Math.min(200, Math.max(1, Math.trunc(query.page)));
  }
  if (typeof query?.pageSize === 'number' && Number.isFinite(query.pageSize)) {
    params.pageSize = Math.min(100, Math.max(1, Math.trunc(query.pageSize)));
  }
  return params;
}

function hasControlChars(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function normalizeRelativeDownloadPath(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;
  if (hasControlChars(trimmed)) return null;
  if (trimmed === '/api' || trimmed.startsWith('/api/')) {
    const stripped = trimmed.slice(4);
    return stripped.startsWith('/') ? stripped : null;
  }
  return trimmed;
}

async function fetchAndTriggerDownload(
  normalizedPath: string,
  filename: string,
): Promise<void> {
  const blob = await client.get<Blob>(normalizedPath, { responseType: 'blob' });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = sanitizeExportFilename(filename) || 'artifact';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

/** 分页查询统一交付物中心列表（GET /api/artifacts/hub）。 */
export function listArtifactHub(
  query?: ArtifactHubListQuery,
  signal?: AbortSignal,
): Promise<ArtifactHubListResponse> {
  const params = buildListParams(query);
  return client.get<ArtifactHubListResponse>('/artifacts/hub', {
    params,
    ...(signal ? { signal } : {}),
  });
}

/** 获取统一交付物中心实时三源与格式统计（GET /api/artifacts/hub/stats）。 */
export function getArtifactHubStats(
  query?: ArtifactHubStatsQuery,
  signal?: AbortSignal,
): Promise<ArtifactHubStatsResponse> {
  const params = buildStatsParams(query);
  return client.get<ArtifactHubStatsResponse>('/artifacts/hub/stats', {
    params,
    ...(signal ? { signal } : {}),
  });
}

/** 按来源与主键安全预览单条交付物（GET /api/artifacts/hub/preview）。 */
export function previewArtifactHub(
  query: ArtifactHubPreviewQuery,
  signal?: AbortSignal,
): Promise<ArtifactHubPreviewResponse> {
  const params: Record<string, string | number> = {
    source: query.source,
    id: query.id.trim(),
  };
  if (typeof query.maxBytes === 'number' && Number.isFinite(query.maxBytes)) {
    params.maxBytes = Math.trunc(query.maxBytes);
  }
  return client.get<ArtifactHubPreviewResponse>('/artifacts/hub/preview', {
    params,
    ...(signal ? { signal } : {}),
  });
}

/** 通过带 JWT 鉴权的 axios blob 链路下载原文件（并发同址自动去重）。 */
export function downloadArtifactHubFile(
  downloadUrl: string,
  filename: string,
): Promise<void> {
  const normalizedPath = normalizeRelativeDownloadPath(downloadUrl);
  if (!normalizedPath) {
    return Promise.reject(new Error('Invalid artifact download URL'));
  }
  const existing = inFlightHubDownloads.get(normalizedPath);
  if (existing) return existing;
  const task = fetchAndTriggerDownload(normalizedPath, filename).finally(() => {
    inFlightHubDownloads.delete(normalizedPath);
  });
  inFlightHubDownloads.set(normalizedPath, task);
  return task;
}

export const artifactHubApi = {
  list: listArtifactHub,
  stats: getArtifactHubStats,
  preview: previewArtifactHub,
  download: downloadArtifactHubFile,
};
