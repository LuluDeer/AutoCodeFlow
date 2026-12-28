/**
 * Knowledge Base Multi-File Batch Upload, Nested Folder Tree & Index Health API client
 * (`/api/kb-batch`).
 *
 * `client` baseURL already includes `/api`. All interface/type definitions live in
 * `pages/knowledge-base/kbBatchTypes.ts` and are re-exported strictly via `export type`
 * so `scripts/check-web-type-drift.mjs` stays at 0.
 */
import { client } from './client';
import {
  KB_BATCH_ACCEPT_ATTR,
  KB_BATCH_ACCEPTED_EXTENSIONS,
  KB_BATCH_BINARY_EXTENSIONS,
  KB_BATCH_FILENAME_MAX_LEN,
  KB_BATCH_FOLDER_MAX_LEN,
  KB_BATCH_MAX_FILE_BYTES,
  KB_BATCH_MAX_FILES,
  KB_BATCH_REINDEX_DEFAULT_LIMIT,
  KB_BATCH_REINDEX_MAX_LIMIT,
  KB_BATCH_REINDEX_MIN_LIMIT,
  KB_BATCH_SENSITIVITIES,
  KB_BATCH_TEXT_EXTENSIONS,
  KB_BATCH_TITLE_MAX_LEN,
  KB_BATCH_VISIBILITIES,
  normalizeFolderPath,
  type FlatFolderTreeRow,
  type KbBatchReindexItem,
  type KbBatchReindexItemStatus,
  type KbBatchReindexReason,
  type KbBatchReindexStaleRequest,
  type KbBatchReindexStaleResponse,
  type KbBatchSensitivity,
  type KbBatchUploadFileItem,
  type KbBatchUploadItemResult,
  type KbBatchUploadItemStatus,
  type KbBatchUploadRequest,
  type KbBatchUploadResponse,
  type KbBatchUploadAndTreePanelProps,
  type KbBatchVisibility,
  type KbCoverageBand,
  type KbFolderTreeNode,
  type KbFolderTreeQuery,
  type KbFolderTreeResponse,
  type KbIndexHealthQuery,
  type KbIndexHealthResponse,
  type KbQueuedFile,
  type KbQueuedFileEncoding,
  type KbQueuedFileStatus,
  type KbQueuedFileValidationError,
} from '../pages/knowledge-base/kbBatchTypes';

export {
  KB_BATCH_ACCEPT_ATTR,
  KB_BATCH_ACCEPTED_EXTENSIONS,
  KB_BATCH_BINARY_EXTENSIONS,
  KB_BATCH_FILENAME_MAX_LEN,
  KB_BATCH_FOLDER_MAX_LEN,
  KB_BATCH_MAX_FILE_BYTES,
  KB_BATCH_MAX_FILES,
  KB_BATCH_REINDEX_DEFAULT_LIMIT,
  KB_BATCH_REINDEX_MAX_LIMIT,
  KB_BATCH_REINDEX_MIN_LIMIT,
  KB_BATCH_SENSITIVITIES,
  KB_BATCH_TEXT_EXTENSIONS,
  KB_BATCH_TITLE_MAX_LEN,
  KB_BATCH_VISIBILITIES,
};

export type {
  FlatFolderTreeRow,
  KbBatchReindexItem,
  KbBatchReindexItemStatus,
  KbBatchReindexReason,
  KbBatchReindexStaleRequest,
  KbBatchReindexStaleResponse,
  KbBatchSensitivity,
  KbBatchUploadAndTreePanelProps,
  KbBatchUploadFileItem,
  KbBatchUploadItemResult,
  KbBatchUploadItemStatus,
  KbBatchUploadRequest,
  KbBatchUploadResponse,
  KbBatchVisibility,
  KbCoverageBand,
  KbFolderTreeNode,
  KbFolderTreeQuery,
  KbFolderTreeResponse,
  KbIndexHealthQuery,
  KbIndexHealthResponse,
  KbQueuedFile,
  KbQueuedFileEncoding,
  KbQueuedFileStatus,
  KbQueuedFileValidationError,
};

const BATCH_WRITE_TIMEOUT_MS = 60_000;

function buildFolderTreeParams(
  query?: KbFolderTreeQuery,
): Record<string, string> | undefined {
  if (!query) return undefined;
  const params: Record<string, string> = {};
  if (query.visibility) {
    params.visibility = query.visibility;
  }
  const projectId = query.projectId?.trim();
  if (projectId) {
    params.projectId = projectId;
  }
  return Object.keys(params).length > 0 ? params : undefined;
}

function buildIndexHealthParams(
  query?: KbIndexHealthQuery,
): Record<string, string> | undefined {
  if (!query) return undefined;
  const params: Record<string, string> = {};
  const normalizedFolder = normalizeFolderPath(query.folderPath);
  if (normalizedFolder) {
    params.folderPath = normalizedFolder;
  }
  if (query.visibility) {
    params.visibility = query.visibility;
  }
  return Object.keys(params).length > 0 ? params : undefined;
}

/**
 * `GET /kb-batch/folders/tree` — fetch nested folder hierarchy and doc counts.
 * Read requests skip global toast so the panel renders inline error + retry.
 */
export function getKbFolderTree(
  query?: KbFolderTreeQuery,
  signal?: AbortSignal,
): Promise<KbFolderTreeResponse> {
  return client.get<KbFolderTreeResponse>('/kb-batch/folders/tree', {
    params: buildFolderTreeParams(query),
    signal,
    skipGlobalToast: true,
  });
}

/**
 * `GET /kb-batch/index-health` — fetch KB chunk coverage metrics (optionally scoped by folderPath).
 * Read requests skip global toast so the panel renders inline error + retry.
 */
export function getKbIndexHealth(
  query?: KbIndexHealthQuery,
  signal?: AbortSignal,
): Promise<KbIndexHealthResponse> {
  return client.get<KbIndexHealthResponse>('/kb-batch/index-health', {
    params: buildIndexHealthParams(query),
    signal,
    skipGlobalToast: true,
  });
}

/**
 * `POST /kb-batch/upload` — upload 1..10 files in a single JSON batch.
 * Per-file outcomes are fail-open (`created` or `failed`) with chunkCount and warnings.
 */
export function uploadKbBatch(
  payload: KbBatchUploadRequest,
  signal?: AbortSignal,
): Promise<KbBatchUploadResponse> {
  const defaultFolderPath = normalizeFolderPath(payload.defaultFolderPath);
  const files: KbBatchUploadFileItem[] = payload.files
    .slice(0, KB_BATCH_MAX_FILES)
    .map((item) => {
      const sanitized: KbBatchUploadFileItem = {
        filename: item.filename.trim().slice(0, KB_BATCH_FILENAME_MAX_LEN),
      };
      if (item.title !== undefined && item.title.trim()) {
        sanitized.title = item.title.trim().slice(0, KB_BATCH_TITLE_MAX_LEN);
      }
      if (item.mimeType !== undefined && item.mimeType.trim()) {
        sanitized.mimeType = item.mimeType.trim();
      }
      if (item.folderPath !== undefined) {
        sanitized.folderPath = normalizeFolderPath(item.folderPath);
      }
      if (item.sensitivity) {
        sanitized.sensitivity = item.sensitivity;
      }
      if (item.visibility) {
        sanitized.visibility = item.visibility;
      }
      if (item.projectId !== undefined && item.projectId.trim()) {
        sanitized.projectId = item.projectId.trim();
      }
      if (Array.isArray(item.tags) && item.tags.length > 0) {
        sanitized.tags = item.tags;
      }
      if (item.contentText !== undefined) {
        sanitized.contentText = item.contentText;
      }
      if (item.contentBase64 !== undefined) {
        sanitized.contentBase64 = item.contentBase64;
      }
      return sanitized;
    });

  const body: KbBatchUploadRequest = {
    files,
    defaultFolderPath,
  };
  if (payload.defaultVisibility) {
    body.defaultVisibility = payload.defaultVisibility;
  }
  if (payload.defaultSensitivity) {
    body.defaultSensitivity = payload.defaultSensitivity;
  }
  if (payload.defaultProjectId?.trim()) {
    body.defaultProjectId = payload.defaultProjectId.trim();
  }
  if (Array.isArray(payload.defaultTags) && payload.defaultTags.length > 0) {
    body.defaultTags = payload.defaultTags;
  }

  return client.post<KbBatchUploadResponse>('/kb-batch/upload', body, {
    signal,
    timeout: BATCH_WRITE_TIMEOUT_MS,
  });
}

/**
 * `POST /kb-batch/reindex-stale` — dry-run preview or apply chunk rebuild for unchunked/stale docs.
 * ADMIN-only endpoint.
 */
export function reindexStaleKbDocs(
  payload?: KbBatchReindexStaleRequest,
  signal?: AbortSignal,
): Promise<KbBatchReindexStaleResponse> {
  const body: KbBatchReindexStaleRequest = {};
  if (
    typeof payload?.limit === 'number' &&
    Number.isFinite(payload.limit)
  ) {
    body.limit = Math.max(
      KB_BATCH_REINDEX_MIN_LIMIT,
      Math.min(KB_BATCH_REINDEX_MAX_LIMIT, Math.round(payload.limit)),
    );
  } else {
    body.limit = KB_BATCH_REINDEX_DEFAULT_LIMIT;
  }
  if (typeof payload?.dryRun === 'boolean') {
    body.dryRun = payload.dryRun;
  }
  const normalizedFolder = normalizeFolderPath(payload?.folderPath);
  if (normalizedFolder) {
    body.folderPath = normalizedFolder;
  }

  return client.post<KbBatchReindexStaleResponse>(
    '/kb-batch/reindex-stale',
    body,
    {
      signal,
      timeout: BATCH_WRITE_TIMEOUT_MS,
    },
  );
}

export const kbBatchApi = {
  getFolderTree: getKbFolderTree,
  getIndexHealth: getKbIndexHealth,
  uploadBatch: uploadKbBatch,
  reindexStale: reindexStaleKbDocs,
};
