/**
 * Knowledge Base Multi-File Batch Upload, Nested Folder Tree & Index Health types.
 *
 * Single source of truth for FE-5 types, validation limits, and pure helpers,
 * paired with `apps/admin-api/src/modules/kb-batch` (`/api/kb-batch/**`).
 *
 * Kept outside `src/api/` and re-exported from `src/api/kbBatch.ts` via
 * `export type` so `scripts/check-web-type-drift.mjs` stays at 0.
 */

export const KB_BATCH_MAX_FILES = 10;
export const KB_BATCH_MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const KB_BATCH_FOLDER_MAX_LEN = 500;
export const KB_BATCH_TITLE_MAX_LEN = 200;
export const KB_BATCH_FILENAME_MAX_LEN = 255;
export const KB_BATCH_REINDEX_DEFAULT_LIMIT = 50;
export const KB_BATCH_REINDEX_MIN_LIMIT = 1;
export const KB_BATCH_REINDEX_MAX_LIMIT = 50;

/** Primary extensions accepted by the batch uploader UI. */
export const KB_BATCH_ACCEPTED_EXTENSIONS = [
  '.md',
  '.txt',
  '.csv',
  '.pdf',
  '.docx',
  '.xlsx',
  '.pptx',
] as const;

/** Extensions encoded as UTF-8 `contentText`. */
export const KB_BATCH_TEXT_EXTENSIONS = [
  '.md',
  '.markdown',
  '.txt',
  '.csv',
] as const;

/** Extensions encoded as Base64 `contentBase64`. */
export const KB_BATCH_BINARY_EXTENSIONS = [
  '.pdf',
  '.docx',
  '.xlsx',
  '.pptx',
] as const;

/** HTML file-input `accept` attribute string. */
export const KB_BATCH_ACCEPT_ATTR =
  '.md,.markdown,.txt,.csv,.pdf,.docx,.xlsx,.pptx';

/** Valid sensitivity levels (aligned with `KbDoc.sensitivity`). */
export const KB_BATCH_SENSITIVITIES = [
  'public',
  'internal',
  'confidential',
] as const;

/** Valid visibility levels (aligned with `KbDoc.visibility`). */
export const KB_BATCH_VISIBILITIES = [
  'private',
  'project',
  'authenticated',
] as const;

export type KbBatchSensitivity = (typeof KB_BATCH_SENSITIVITIES)[number];
export type KbBatchVisibility = (typeof KB_BATCH_VISIBILITIES)[number];

/** Recursive node returned by `GET /kb-batch/folders/tree`. */
export interface KbFolderTreeNode {
  path: string;
  name: string;
  docCount: number;
  totalDocCount: number;
  children: KbFolderTreeNode[];
}

/** Optional query params for `GET /kb-batch/folders/tree`. */
export interface KbFolderTreeQuery {
  visibility?: KbBatchVisibility;
  projectId?: string;
}

/** Response returned by `GET /kb-batch/folders/tree`. */
export interface KbFolderTreeResponse {
  nodes: KbFolderTreeNode[];
  rootDocCount: number;
  totalDocs: number;
  folderCount: number;
  degraded: boolean;
  generatedAt: string;
}

/** Optional query params for `GET /kb-batch/index-health`. */
export interface KbIndexHealthQuery {
  folderPath?: string;
  visibility?: KbBatchVisibility;
}

/** Response returned by `GET /kb-batch/index-health`. */
export interface KbIndexHealthResponse {
  totalDocs: number;
  indexedDocs: number;
  unchunkedDocs: number;
  staleChunkDocs: number;
  coveragePct: number;
  totalChunks: number;
  avgChunksPerDoc: number;
  degraded: boolean;
  generatedAt: string;
}

/** Single file entry in `POST /kb-batch/upload` JSON request. */
export interface KbBatchUploadFileItem {
  filename: string;
  title?: string;
  mimeType?: string;
  folderPath?: string;
  sensitivity?: KbBatchSensitivity;
  visibility?: KbBatchVisibility;
  projectId?: string;
  tags?: string[];
  contentText?: string;
  contentBase64?: string;
}

/** Request payload for `POST /kb-batch/upload` (JSON mode). */
export interface KbBatchUploadRequest {
  files: KbBatchUploadFileItem[];
  defaultFolderPath?: string;
  defaultVisibility?: KbBatchVisibility;
  defaultSensitivity?: KbBatchSensitivity;
  defaultProjectId?: string;
  defaultTags?: string[];
}

export type KbBatchUploadItemStatus = 'created' | 'failed';

/** Per-file outcome returned by `POST /kb-batch/upload`. */
export interface KbBatchUploadItemResult {
  filename: string;
  docId?: string;
  title?: string;
  folderPath?: string;
  status: KbBatchUploadItemStatus;
  chunkCount: number;
  charCount: number;
  redacted?: boolean;
  warnings: string[];
  error?: string;
}

/** Batch upload summary returned by `POST /kb-batch/upload`. */
export interface KbBatchUploadResponse {
  totalFiles: number;
  succeededCount: number;
  failedCount: number;
  items: KbBatchUploadItemResult[];
}

/** Request payload for `POST /kb-batch/reindex-stale`. */
export interface KbBatchReindexStaleRequest {
  limit?: number;
  dryRun?: boolean;
  folderPath?: string;
}

export type KbBatchReindexReason = 'unchunked' | 'stale';
export type KbBatchReindexItemStatus =
  | 'would_reindex'
  | 'reindexed'
  | 'unchanged'
  | 'failed';

/** Per-doc outcome returned by `POST /kb-batch/reindex-stale`. */
export interface KbBatchReindexItem {
  docId: string;
  title: string;
  folderPath: string;
  reason: KbBatchReindexReason;
  status: KbBatchReindexItemStatus;
  chunkCount: number;
  error?: string;
}

/** Response returned by `POST /kb-batch/reindex-stale`. */
export interface KbBatchReindexStaleResponse {
  dryRun: boolean;
  limit: number;
  candidateCount: number;
  processedCount: number;
  reindexedCount: number;
  unchangedCount: number;
  failedCount: number;
  totalChunksWritten: number;
  items: KbBatchReindexItem[];
  degraded: boolean;
  generatedAt: string;
}

/** Props for `<KbBatchUploadAndTreePanel />`. */
export interface KbBatchUploadAndTreePanelProps {
  /**
   * Whether the caller holds ADMIN governance permission.
   * When `false`, the "Reindex Stale" button is disabled with a tooltip.
   */
  canManage?: boolean;
  /**
   * Currently selected folder path (`null` = all folders, `""` = uncategorized root,
   * `'a/b'` = nested folder). Leave `undefined` to manage selection internally.
   */
  selectedFolderPath?: string | null;
  /** Invoked when a user selects a folder (or `null` for all folders) in the tree. */
  onSelectFolder?: (path: string | null) => void;
  /** Invoked after a batch upload creates at least one KB document. */
  onUploaded?: () => void;
}

export type KbQueuedFileEncoding = 'text' | 'base64';
export type KbQueuedFileStatus =
  | 'ready'
  | 'rejected'
  | 'uploading'
  | 'created'
  | 'failed';
export type KbQueuedFileValidationError =
  | 'unsupported_extension'
  | 'too_large'
  | 'empty_file'
  | 'batch_limit_exceeded';

/** Client-side staged file state inside the batch uploader queue. */
export interface KbQueuedFile {
  id: string;
  file: File;
  filename: string;
  extension: string;
  sizeBytes: number;
  encoding: KbQueuedFileEncoding;
  status: KbQueuedFileStatus;
  validationError?: KbQueuedFileValidationError;
  result?: KbBatchUploadItemResult;
}

export type KbCoverageBand = 'healthy' | 'watch' | 'risk';

/** Flattened visible folder row for WAI-ARIA keyboard tree navigation. */
export interface FlatFolderTreeRow {
  node: KbFolderTreeNode;
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
  parentPath: string | null;
}

const TEXT_EXT_SET: ReadonlySet<string> = new Set(KB_BATCH_TEXT_EXTENSIONS);
const BINARY_EXT_SET: ReadonlySet<string> = new Set(KB_BATCH_BINARY_EXTENSIONS);

/**
 * Normalize a folder path to match BE-11 rules:
 * - converts backslashes to `/`
 * - strips leading/trailing slashes and `.` / `..` segments
 * - collapses repeated slashes and clamps to 500 chars
 * - empty / nullish input returns `""` (root / uncategorized)
 */
export function normalizeFolderPath(raw: string | null | undefined): string {
  if (!raw) return '';
  const segments = raw
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
  return segments.join('/').slice(0, KB_BATCH_FOLDER_MAX_LEN);
}

/** Extract lowercase file extension including leading dot (e.g. `.md`), or `""`. */
export function getFileExtension(filename: string): string {
  const trimmed = filename.trim();
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === trimmed.length - 1) return '';
  return trimmed.slice(lastDot).toLowerCase();
}

/** Return true if filename has a text extension encoded as UTF-8 `contentText`. */
export function isTextBatchExtension(filename: string): boolean {
  return TEXT_EXT_SET.has(getFileExtension(filename));
}

/** Return true if filename has an extension supported by the batch uploader. */
export function isAcceptedBatchExtension(filename: string): boolean {
  const ext = getFileExtension(filename);
  return TEXT_EXT_SET.has(ext) || BINARY_EXT_SET.has(ext);
}

/** Client-side per-file validation (extension, 5 MiB cap, non-empty). */
export function validateBatchFile(
  file: Pick<File, 'name' | 'size'>,
): KbQueuedFileValidationError | null {
  if (!isAcceptedBatchExtension(file.name)) {
    return 'unsupported_extension';
  }
  if (!Number.isFinite(file.size) || file.size > KB_BATCH_MAX_FILE_BYTES) {
    return 'too_large';
  }
  if (file.size <= 0) {
    return 'empty_file';
  }
  return null;
}

/** Format byte size into a compact human-readable string (`B` / `KiB` / `MiB`). */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

/** Clamp coverage percentage into `0..100` (up to 1 decimal place for display). */
export function clampCoveragePct(pct: number): number {
  if (!Number.isFinite(pct)) return 0;
  const clamped = Math.max(0, Math.min(100, pct));
  return Math.round(clamped * 10) / 10;
}

/** Map a `0..100` coverage percentage into a semantic health band. */
export function resolveCoverageBand(pct: number): KbCoverageBand {
  const safe = clampCoveragePct(pct);
  if (safe >= 90) return 'healthy';
  if (safe >= 60) return 'watch';
  return 'risk';
}

/** Flatten visible nested folder nodes according to the expanded path set. */
export function flattenVisibleFolderNodes(
  nodes: KbFolderTreeNode[],
  expandedPaths: ReadonlySet<string>,
): FlatFolderTreeRow[] {
  const rows: FlatFolderTreeRow[] = [];
  const walk = (
    list: KbFolderTreeNode[],
    depth: number,
    parentPath: string | null,
  ) => {
    for (const node of list) {
      const hasChildren = node.children.length > 0;
      const isExpanded = hasChildren && expandedPaths.has(node.path);
      rows.push({
        node,
        depth,
        hasChildren,
        isExpanded,
        parentPath,
      });
      if (isExpanded) {
        walk(node.children, depth + 1, node.path);
      }
    }
  };
  walk(nodes, 1, null);
  return rows;
}

/** Collect every folder path in depth-first order. */
export function collectAllFolderPaths(nodes: KbFolderTreeNode[]): string[] {
  const paths: string[] = [];
  const walk = (list: KbFolderTreeNode[]) => {
    for (const node of list) {
      paths.push(node.path);
      if (node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return paths;
}

/** Collect ancestor folder paths for a target path (e.g. `a/b/c` -> `['a', 'a/b']`). */
export function collectAncestorFolderPaths(path: string): string[] {
  const normalized = normalizeFolderPath(path);
  if (!normalized) return [];
  const parts = normalized.split('/');
  const ancestors: string[] = [];
  for (let i = 1; i < parts.length; i += 1) {
    ancestors.push(parts.slice(0, i).join('/'));
  }
  return ancestors;
}

/** Chunked ArrayBuffer -> Base64 encoder safe for multi-MiB files (browser & jsdom). */
export function encodeArrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) return '';
  const CHUNK_SIZE = 0x8000;
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    const slice = bytes.subarray(
      offset,
      Math.min(offset + CHUNK_SIZE, bytes.length),
    );
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

function readViaFileReaderAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () =>
      reject(reader.error ?? new Error(`Failed to read text file: ${file.name}`));
    reader.readAsText(file, 'utf-8');
  });
}

function readViaFileReaderAsArrayBuffer(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error(`Unexpected binary read result for: ${file.name}`));
      }
    };
    reader.onerror = () =>
      reject(
        reader.error ?? new Error(`Failed to read binary file: ${file.name}`),
      );
    reader.readAsArrayBuffer(file);
  });
}

/** Read a staged browser `File` into either `contentText` (UTF-8) or `contentBase64`. */
export async function readFileForBatchUpload(
  file: File,
  encoding: KbQueuedFileEncoding,
): Promise<{ contentText?: string; contentBase64?: string }> {
  if (encoding === 'text') {
    const text =
      typeof file.text === 'function'
        ? await file.text()
        : await readViaFileReaderAsText(file);
    return { contentText: text };
  }
  const buffer =
    typeof file.arrayBuffer === 'function'
      ? await file.arrayBuffer()
      : await readViaFileReaderAsArrayBuffer(file);
  return { contentBase64: encodeArrayBufferToBase64(buffer) };
}
