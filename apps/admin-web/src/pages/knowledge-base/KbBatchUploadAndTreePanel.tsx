// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2054 > 900、KbBatchUploadAndTreePanel@L487 函数体 1719 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Knowledge Base Multi-File Batch Upload, Nested Folder Tree & Index Health Bar.
 *
 * Paired with `apps/admin-api/src/modules/kb-batch` (`/api/kb-batch/**`):
 *  1. Collection Index Health Bar — coverage %, indexed / unchunked / stale counts,
 *     total chunks, and ADMIN-gated "Reindex Stale" (dry-run preview + apply).
 *  2. Collapsible Nested Folder Tree — expand/collapse chevrons, per-folder doc
 *     counts, WAI-ARIA keyboard navigation, and drag-and-drop file target on every folder.
 *  3. Multi-File Batch Uploader — drag-and-drop or browse up to 10 files (<= 5 MiB/file),
 *     UTF-8 text & Base64 binary encoding, target folder & sensitivity selection,
 *     per-file status (`created` / `failed`, chunkCount, redacted flag, warnings).
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import {
  Alert,
  Button,
  Empty,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Skeleton,
  Space,
  Tag,
  Tooltip,
} from 'antd';
import {
  CheckCircleOutlined,
  ClearOutlined,
  CloseCircleOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  DownOutlined,
  ExclamationCircleOutlined,
  FileExcelOutlined,
  FileMarkdownOutlined,
  FileOutlined,
  FilePdfOutlined,
  FilePptOutlined,
  FileTextOutlined,
  FileWordOutlined,
  FolderOpenOutlined,
  FolderOutlined,
  InboxOutlined,
  LockOutlined,
  ReloadOutlined,
  RightOutlined,
  SyncOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  getKbFolderTree,
  getKbIndexHealth,
  KB_BATCH_ACCEPT_ATTR,
  KB_BATCH_MAX_FILES,
  KB_BATCH_REINDEX_DEFAULT_LIMIT,
  KB_BATCH_REINDEX_MAX_LIMIT,
  KB_BATCH_REINDEX_MIN_LIMIT,
  reindexStaleKbDocs,
  uploadKbBatch,
  type KbBatchReindexItemStatus,
  type KbBatchReindexReason,
  type KbBatchReindexStaleResponse,
  type KbBatchSensitivity,
  type KbBatchUploadFileItem,
  type KbBatchUploadItemResult,
  type KbBatchUploadResponse,
  type KbBatchUploadAndTreePanelProps,
  type KbCoverageBand,
  type KbFolderTreeResponse,
  type KbIndexHealthResponse,
  type KbQueuedFile,
  type KbQueuedFileValidationError,
} from '../../api/kbBatch';
import {
  clampCoveragePct,
  collectAllFolderPaths,
  collectAncestorFolderPaths,
  flattenVisibleFolderNodes,
  formatByteSize,
  getFileExtension,
  isTextBatchExtension,
  normalizeFolderPath,
  readFileForBatchUpload,
  resolveCoverageBand,
  validateBatchFile,
} from './kbBatchTypes';
import StateError from '../../components/StateError';
import { useReducedMotion } from '../../components/feedback/useReducedMotion';
import { getErrMsg, showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime, formatRelativeTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import './kb-batch-tree.css';

const ALL_FOLDERS_KEY = '__all__';
const ROOT_FOLDER_KEY = '__root__';

type UploadVisibility = 'private' | 'authenticated';

interface TreeNavEntry {
  key: string;
  folderPath: string | null;
  dropFolderPath: string;
  hasChildren: boolean;
  isExpanded: boolean;
  parentKey: string | null;
}

interface BatchPanelCopy {
  healthTitle: string;
  scopeAll: string;
  scopeFolder: (path: string) => string;
  refreshBtn: string;
  updatedPrefix: string;
  coverageBands: Record<KbCoverageBand, string>;
  metricIndexed: string;
  metricUnchunked: string;
  metricStale: string;
  metricChunks: string;
  metricAvgChunks: (avg: number) => string;
  degradedNotice: string;
  reindexBtn: string;
  reindexAdminOnlyTooltip: string;
  reindexTooltip: string;
  reindexModalTitle: string;
  reindexScopeLabel: string;
  reindexLimitLabel: string;
  reindexPreviewBtn: string;
  reindexApplyBtn: string;
  reindexCloseBtn: string;
  reindexDryRunBanner: (candidates: number, limit: number) => string;
  reindexAppliedBanner: (
    reindexed: number,
    unchanged: number,
    failed: number,
    chunks: number,
  ) => string;
  reindexEmpty: string;
  reindexReasonLabels: Record<KbBatchReindexReason, string>;
  reindexStatusLabels: Record<KbBatchReindexItemStatus, string>;
  reindexPreviewFail: string;
  reindexApplyFail: string;
  reindexApplySuccessToast: (reindexed: number, chunks: number) => string;
  reindexApplyPartialToast: (reindexed: number, failed: number) => string;
  treeTitle: string;
  treeStats: (folders: number, docs: number) => string;
  treeHint: string;
  treeAllFolders: string;
  treeUncategorized: string;
  treeExpandAll: string;
  treeCollapseAll: string;
  treeExpandNode: (name: string) => string;
  treeCollapseNode: (name: string) => string;
  treeCountTooltip: (direct: number, total: number) => string;
  treeDropBadge: string;
  treeEmpty: string;
  treeDroppedToast: (count: number, folderLabel: string) => string;
  uploaderTitle: string;
  uploaderSubtitle: string;
  fieldFolderLabel: string;
  fieldFolderPlaceholder: string;
  fieldSensitivityLabel: string;
  fieldVisibilityLabel: string;
  sensitivityLabels: Record<KbBatchSensitivity, string>;
  visibilityLabels: Record<UploadVisibility, string>;
  confidentialHint: string;
  dropzoneTitle: string;
  dropzoneDesc: string;
  dropzoneAriaLabel: string;
  encodingTextTag: string;
  encodingBase64Tag: string;
  statusReady: string;
  statusRejected: string;
  statusUploading: string;
  statusCreated: string;
  statusFailed: string;
  chunkCountTag: (count: number) => string;
  redactedTag: string;
  validationErrors: Record<KbQueuedFileValidationError, string>;
  batchLimitToast: (maxFiles: number) => string;
  removeFileAria: (filename: string) => string;
  clearQueueBtn: string;
  uploadBtn: (count: number) => string;
  uploadingBtn: string;
  queueSummary: (ready: number, rejected: number, maxFiles: number) => string;
  uploadSummaryAllOk: (created: number) => string;
  uploadSummaryPartial: (created: number, failed: number) => string;
  uploadSummaryAllFailed: (failed: number) => string;
  uploadReqFail: string;
  fileReadFail: (filename: string) => string;
}

const COPY: Record<'zh' | 'en', BatchPanelCopy> = {
  zh: {
    healthTitle: '知识库索引覆盖率',
    scopeAll: '全部目录',
    scopeFolder: (path) => `目录：${path}`,
    refreshBtn: '刷新',
    updatedPrefix: '更新于',
    coverageBands: {
      healthy: '覆盖良好',
      watch: '需关注',
      risk: '覆盖偏低',
    },
    metricIndexed: '已索引',
    metricUnchunked: '未切片',
    metricStale: '已过期',
    metricChunks: '总切片',
    metricAvgChunks: (avg) => `均 ${avg} 片/篇`,
    degradedNotice:
      '后端处于降级只读快照模式，目录或索引统计可能不完整，请稍后重试。',
    reindexBtn: '重建过期索引',
    reindexAdminOnlyTooltip: '仅管理员可执行过期索引重建（只读模式）',
    reindexTooltip: '先执行干跑预览待重建文档，再一键应用重建切片',
    reindexModalTitle: '重建过期 / 未切片文档索引',
    reindexScopeLabel: '作用范围',
    reindexLimitLabel: '单批上限',
    reindexPreviewBtn: '重新预览',
    reindexApplyBtn: '应用重建',
    reindexCloseBtn: '关闭',
    reindexDryRunBanner: (candidates, limit) =>
      `干跑预览：共发现 ${candidates} 篇待重建文档（本次上限 ${limit} 篇），确认后点击“应用重建”。`,
    reindexAppliedBanner: (reindexed, unchanged, failed, chunks) =>
      `重建完成：成功 ${reindexed} 篇、无变化 ${unchanged} 篇、失败 ${failed} 篇，共写入 ${chunks} 个切片。`,
    reindexEmpty: '当前范围内没有未切片或过期的文档，索引均为最新状态。',
    reindexReasonLabels: {
      unchunked: '未切片',
      stale: '切片过期',
    },
    reindexStatusLabels: {
      would_reindex: '待重建',
      reindexed: '已重建',
      unchanged: '无变化',
      failed: '失败',
    },
    reindexPreviewFail: '获取重建预览失败',
    reindexApplyFail: '执行索引重建失败',
    reindexApplySuccessToast: (reindexed, chunks) =>
      `已重建 ${reindexed} 篇文档，共写入 ${chunks} 个切片`,
    reindexApplyPartialToast: (reindexed, failed) =>
      `索引重建部分完成：成功 ${reindexed} 篇，失败 ${failed} 篇`,
    treeTitle: '嵌套目录树',
    treeStats: (folders, docs) => `${folders} 个目录 · ${docs} 篇文档`,
    treeHint: '点击目录筛选范围；支持方向键导航，也可直接拖拽文件到任意目录上传。',
    treeAllFolders: '全部文档',
    treeUncategorized: '根目录（未分类）',
    treeExpandAll: '全部展开',
    treeCollapseAll: '全部收起',
    treeExpandNode: (name) => `展开目录 ${name}`,
    treeCollapseNode: (name) => `收起目录 ${name}`,
    treeCountTooltip: (direct, total) =>
      `当前目录直属 ${direct} 篇，含子目录共 ${total} 篇`,
    treeDropBadge: '松开上传至此',
    treeEmpty: '暂无嵌套目录，上传文件时可填写目标目录路径自动归档。',
    treeDroppedToast: (count, folderLabel) =>
      `已暂存 ${count} 个文件，目标目录：${folderLabel}`,
    uploaderTitle: '多文件批量上传',
    uploaderSubtitle: '单次最多 10 个文件，单文件不超过 5 MiB',
    fieldFolderLabel: '目标目录',
    fieldFolderPlaceholder: '留空放根目录，或输入如 ops/runbooks',
    fieldSensitivityLabel: '敏感级别',
    fieldVisibilityLabel: '可见范围',
    sensitivityLabels: {
      public: '公开',
      internal: '内部',
      confidential: '机密',
    },
    visibilityLabels: {
      private: '仅自己',
      authenticated: '全员可见',
    },
    confidentialHint:
      '机密文档在检索诊断与外部预览中将自动脱敏保护。',
    dropzoneTitle: '拖拽文件到此处，或点击选择文件',
    dropzoneDesc:
      '支持 .md, .txt, .csv, .pdf, .docx, .xlsx, .pptx（单文件 <= 5 MiB，单批 <= 10 个）',
    dropzoneAriaLabel: '选择或拖拽多个文件进行批量上传',
    encodingTextTag: 'UTF-8',
    encodingBase64Tag: 'Base64',
    statusReady: '待上传',
    statusRejected: '已拦截',
    statusUploading: '上传中',
    statusCreated: '已创建',
    statusFailed: '失败',
    chunkCountTag: (count) => `${count} 切片`,
    redactedTag: '已脱敏',
    validationErrors: {
      unsupported_extension:
        '不支持的文件格式（仅允许 .md/.txt/.csv/.pdf/.docx/.xlsx/.pptx）',
      too_large: '文件超过 5 MiB 大小限制',
      empty_file: '文件内容为空，无法导入',
      batch_limit_exceeded: '超过单批最多 10 个文件的上限',
    },
    batchLimitToast: (maxFiles) =>
      `单次批量上传最多 ${maxFiles} 个有效文件，超出部分已标记拦截。`,
    removeFileAria: (filename) => `移除文件 ${filename}`,
    clearQueueBtn: '清空队列',
    uploadBtn: (count) => `上传 ${count} 个文件`,
    uploadingBtn: '正在上传...',
    queueSummary: (ready, rejected, maxFiles) =>
      `就绪 ${ready}/${maxFiles} 个${rejected > 0 ? ` · 已拦截 ${rejected} 个` : ''}`,
    uploadSummaryAllOk: (created) => `批量上传完成：成功创建 ${created} 篇文档。`,
    uploadSummaryPartial: (created, failed) =>
      `批量上传部分完成：成功 ${created} 篇，失败 ${failed} 篇，请查看下方逐文件详情。`,
    uploadSummaryAllFailed: (failed) =>
      `批量上传失败：${failed} 个文件均未导入，请查看失败原因。`,
    uploadReqFail: '批量上传请求失败',
    fileReadFail: (filename) => `读取本地文件失败：${filename}`,
  },
  en: {
    healthTitle: 'Collection Index Health',
    scopeAll: 'All folders',
    scopeFolder: (path) => `Folder: ${path}`,
    refreshBtn: 'Refresh',
    updatedPrefix: 'Updated',
    coverageBands: {
      healthy: 'Healthy',
      watch: 'Needs Attention',
      risk: 'Low Coverage',
    },
    metricIndexed: 'Indexed',
    metricUnchunked: 'Unchunked',
    metricStale: 'Stale',
    metricChunks: 'Total Chunks',
    metricAvgChunks: (avg) => `${avg} chunks/doc`,
    degradedNotice:
      'Backend returned a degraded snapshot. Folder or index metrics may be incomplete.',
    reindexBtn: 'Reindex Stale',
    reindexAdminOnlyTooltip:
      'Admin permission required to reindex stale documents (read-only)',
    reindexTooltip:
      'Run a dry-run preview of unchunked or stale docs, then apply chunk reindexing',
    reindexModalTitle: 'Reindex Stale / Unchunked Documents',
    reindexScopeLabel: 'Scope',
    reindexLimitLabel: 'Batch limit',
    reindexPreviewBtn: 'Refresh Preview',
    reindexApplyBtn: 'Apply Reindex',
    reindexCloseBtn: 'Close',
    reindexDryRunBanner: (candidates, limit) =>
      `Dry-run preview: found ${candidates} candidate doc(s) (limit ${limit}). Review below and click Apply Reindex.`,
    reindexAppliedBanner: (reindexed, unchanged, failed, chunks) =>
      `Reindex complete: ${reindexed} reindexed, ${unchanged} unchanged, ${failed} failed (${chunks} chunks written).`,
    reindexEmpty:
      'No unchunked or stale documents found in this scope. Index coverage is up to date.',
    reindexReasonLabels: {
      unchunked: 'Unchunked',
      stale: 'Stale',
    },
    reindexStatusLabels: {
      would_reindex: 'Would reindex',
      reindexed: 'Reindexed',
      unchanged: 'Unchanged',
      failed: 'Failed',
    },
    reindexPreviewFail: 'Failed to load reindex dry-run preview',
    reindexApplyFail: 'Failed to apply stale reindex',
    reindexApplySuccessToast: (reindexed, chunks) =>
      `Reindexed ${reindexed} doc(s), wrote ${chunks} chunk(s)`,
    reindexApplyPartialToast: (reindexed, failed) =>
      `Reindex partially completed: ${reindexed} succeeded, ${failed} failed`,
    treeTitle: 'Nested Folder Tree',
    treeStats: (folders, docs) => `${folders} folders | ${docs} docs`,
    treeHint:
      'Click to filter scope, use arrow keys to navigate, or drag files onto any folder to upload.',
    treeAllFolders: 'All Documents',
    treeUncategorized: 'Root (Uncategorized)',
    treeExpandAll: 'Expand all',
    treeCollapseAll: 'Collapse all',
    treeExpandNode: (name) => `Expand folder ${name}`,
    treeCollapseNode: (name) => `Collapse folder ${name}`,
    treeCountTooltip: (direct, total) =>
      `${direct} direct doc(s), ${total} including subfolders`,
    treeDropBadge: 'Drop here',
    treeEmpty:
      'No nested folders yet. Specify a target folder path during upload to organize docs.',
    treeDroppedToast: (count, folderLabel) =>
      `Staged ${count} file(s) for target folder: ${folderLabel}`,
    uploaderTitle: 'Multi-File Batch Upload',
    uploaderSubtitle: 'Up to 10 files per batch, max 5 MiB per file',
    fieldFolderLabel: 'Target Folder',
    fieldFolderPlaceholder: 'Leave blank for root, or enter e.g. ops/runbooks',
    fieldSensitivityLabel: 'Sensitivity',
    fieldVisibilityLabel: 'Visibility',
    sensitivityLabels: {
      public: 'Public',
      internal: 'Internal',
      confidential: 'Confidential',
    },
    visibilityLabels: {
      private: 'Private',
      authenticated: 'Authenticated',
    },
    confidentialHint:
      'Confidential documents are automatically masked in external previews and diagnostics.',
    dropzoneTitle: 'Drag and drop files here, or click to browse',
    dropzoneDesc:
      'Accepts .md, .txt, .csv, .pdf, .docx, .xlsx, .pptx (<= 5 MiB/file, <= 10 files/batch)',
    dropzoneAriaLabel: 'Select or drop multiple files for batch upload',
    encodingTextTag: 'UTF-8',
    encodingBase64Tag: 'Base64',
    statusReady: 'Ready',
    statusRejected: 'Rejected',
    statusUploading: 'Uploading',
    statusCreated: 'Created',
    statusFailed: 'Failed',
    chunkCountTag: (count) => `${count} chunks`,
    redactedTag: 'Redacted',
    validationErrors: {
      unsupported_extension:
        'Unsupported format (allowed: .md, .txt, .csv, .pdf, .docx, .xlsx, .pptx)',
      too_large: 'File exceeds the 5 MiB per-file limit',
      empty_file: 'File is empty and cannot be imported',
      batch_limit_exceeded: 'Exceeds maximum of 10 files per batch',
    },
    batchLimitToast: (maxFiles) =>
      `At most ${maxFiles} valid files can be queued per batch. Extra files were marked rejected.`,
    removeFileAria: (filename) => `Remove file ${filename}`,
    clearQueueBtn: 'Clear Queue',
    uploadBtn: (count) => `Upload ${count} file${count === 1 ? '' : 's'}`,
    uploadingBtn: 'Uploading...',
    queueSummary: (ready, rejected, maxFiles) =>
      `${ready}/${maxFiles} ready${rejected > 0 ? ` | ${rejected} rejected` : ''}`,
    uploadSummaryAllOk: (created) =>
      `Batch upload finished: created ${created} document(s).`,
    uploadSummaryPartial: (created, failed) =>
      `Batch upload partially finished: ${created} created, ${failed} failed. See per-file details below.`,
    uploadSummaryAllFailed: (failed) =>
      `Batch upload failed: ${failed} file(s) could not be imported.`,
    uploadReqFail: 'Batch upload request failed',
    fileReadFail: (filename) => `Failed to read local file: ${filename}`,
  },
};

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; name?: unknown; __CANCEL__?: unknown };
  return (
    e.__CANCEL__ === true ||
    e.code === 'ERR_CANCELED' ||
    e.name === 'AbortError' ||
    e.name === 'CanceledError'
  );
}

function renderFileIcon(ext: string) {
  switch (ext) {
    case '.md':
    case '.markdown':
      return <FileMarkdownOutlined aria-hidden="true" />;
    case '.txt':
    case '.csv':
      return <FileTextOutlined aria-hidden="true" />;
    case '.pdf':
      return <FilePdfOutlined aria-hidden="true" />;
    case '.docx':
      return <FileWordOutlined aria-hidden="true" />;
    case '.xlsx':
      return <FileExcelOutlined aria-hidden="true" />;
    case '.pptx':
      return <FilePptOutlined aria-hidden="true" />;
    default:
      return <FileOutlined aria-hidden="true" />;
  }
}

function folderRowKey(path: string): string {
  return `folder:${path}`;
}

export function KbBatchUploadAndTreePanel({
  canManage = false,
  selectedFolderPath,
  onSelectFolder,
  onUploaded,
}: KbBatchUploadAndTreePanelProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;
  const reducedMotion = useReducedMotion();
  const folderListId = useId();

  const treeRace = useRaceGuard();
  const healthRace = useRaceGuard();
  const reindexRace = useRaceGuard();

  const isControlled = selectedFolderPath !== undefined;
  const [internalFolder, setInternalFolder] = useState<string | null>(null);
  const activeFolderPath: string | null = isControlled
    ? selectedFolderPath === null
      ? null
      : normalizeFolderPath(selectedFolderPath)
    : internalFolder;
  const activeFolderPathRef = useRef<string | null>(activeFolderPath);
  activeFolderPathRef.current = activeFolderPath;

  // Data state
  const [tree, setTree] = useState<KbFolderTreeResponse | null>(null);
  const [treeLoading, setTreeLoading] = useState(true);
  const [treeError, setTreeError] = useState<unknown>(null);

  const [health, setHealth] = useState<KbIndexHealthResponse | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [healthError, setHealthError] = useState<unknown>(null);

  const [reloadTick, setReloadTick] = useState(0);

  // Tree expansion, focus, and drag-target state
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(
    () => new Set(),
  );
  const initializedExpansionRef = useRef(false);
  const [focusedTreeKey, setFocusedTreeKey] = useState<string>(ALL_FOLDERS_KEY);
  const [dragOverTreeKey, setDragOverTreeKey] = useState<string | null>(null);
  const treeItemRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Uploader state
  const [targetFolder, setTargetFolder] = useState<string>(
    activeFolderPath ?? '',
  );
  const [sensitivity, setSensitivity] =
    useState<KbBatchSensitivity>('internal');
  const [visibility, setVisibility] = useState<UploadVisibility>('private');
  const [queue, setQueue] = useState<KbQueuedFile[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dropzoneActive, setDropzoneActive] = useState(false);
  const [lastUploadResp, setLastUploadResp] =
    useState<KbBatchUploadResponse | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fileSeqRef = useRef(0);

  // Reindex Stale Modal state
  const [reindexOpen, setReindexOpen] = useState(false);
  const [reindexLimit, setReindexLimit] = useState<number>(
    KB_BATCH_REINDEX_DEFAULT_LIMIT,
  );
  const [reindexLoading, setReindexLoading] = useState(false);
  const [reindexApplying, setReindexApplying] = useState(false);
  const [reindexResult, setReindexResult] =
    useState<KbBatchReindexStaleResponse | null>(null);
  const [reindexError, setReindexError] = useState<string | null>(null);

  // Sync uploader target folder + expand ancestors when selectedFolderPath prop changes
  useEffect(() => {
    setTargetFolder(activeFolderPath ?? '');
    if (activeFolderPath) {
      const ancestors = collectAncestorFolderPaths(activeFolderPath);
      if (ancestors.length > 0) {
        setExpandedPaths((prev) => {
          const next = new Set(prev);
          let changed = false;
          for (const anc of ancestors) {
            if (!next.has(anc)) {
              next.add(anc);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }
      setFocusedTreeKey(folderRowKey(activeFolderPath));
    } else if (activeFolderPath === '') {
      setFocusedTreeKey(ROOT_FOLDER_KEY);
    } else {
      setFocusedTreeKey(ALL_FOLDERS_KEY);
    }
  }, [activeFolderPath]);

  // Fetch nested folder tree
  useEffect(() => {
    const seq = treeRace.next();
    const controller = new AbortController();
    setTreeLoading(true);
    setTreeError(null);

    getKbFolderTree(undefined, controller.signal)
      .then((resp) => {
        if (!treeRace.isLatest(seq) || controller.signal.aborted) return;
        setTree(resp);
        setTreeLoading(false);
        if (!initializedExpansionRef.current && resp.nodes.length > 0) {
          initializedExpansionRef.current = true;
          const initial = new Set<string>();
          for (const top of resp.nodes) {
            if (top.children.length > 0) initial.add(top.path);
          }
          if (activeFolderPathRef.current) {
            for (const anc of collectAncestorFolderPaths(
              activeFolderPathRef.current,
            )) {
              initial.add(anc);
            }
          }
          setExpandedPaths(initial);
        }
      })
      .catch((err: unknown) => {
        if (
          !treeRace.isLatest(seq) ||
          controller.signal.aborted ||
          isAbortError(err)
        ) {
          return;
        }
        setTreeError(err);
        setTreeLoading(false);
      });

    return () => controller.abort();
  }, [treeRace, reloadTick]);

  // Fetch index health (scoped to selected folder if non-empty)
  useEffect(() => {
    const seq = healthRace.next();
    const controller = new AbortController();
    setHealthLoading(true);
    setHealthError(null);

    const query =
      activeFolderPath && activeFolderPath.length > 0
        ? { folderPath: activeFolderPath }
        : undefined;

    getKbIndexHealth(query, controller.signal)
      .then((resp) => {
        if (!healthRace.isLatest(seq) || controller.signal.aborted) return;
        setHealth(resp);
        setHealthLoading(false);
      })
      .catch((err: unknown) => {
        if (
          !healthRace.isLatest(seq) ||
          controller.signal.aborted ||
          isAbortError(err)
        ) {
          return;
        }
        setHealthError(err);
        setHealthLoading(false);
      });

    return () => controller.abort();
  }, [healthRace, reloadTick, activeFolderPath]);

  const triggerReload = useCallback(() => {
    setReloadTick((prev) => prev + 1);
  }, []);

  const handleSelectFolder = useCallback(
    (nextPath: string | null) => {
      const normalized =
        nextPath === null ? null : normalizeFolderPath(nextPath);
      if (!isControlled) {
        setInternalFolder(normalized);
      }
      setTargetFolder(normalized ?? '');
      onSelectFolder?.(normalized);
    },
    [isControlled, onSelectFolder],
  );

  // Flattened visible tree rows + keyboard navigation entries
  const flatFolders = useMemo(
    () => flattenVisibleFolderNodes(tree?.nodes ?? [], expandedPaths),
    [tree, expandedPaths],
  );

  const allFolderPaths = useMemo(
    () => collectAllFolderPaths(tree?.nodes ?? []),
    [tree],
  );

  const navEntries = useMemo<TreeNavEntry[]>(() => {
    const entries: TreeNavEntry[] = [
      {
        key: ALL_FOLDERS_KEY,
        folderPath: null,
        dropFolderPath: '',
        hasChildren: false,
        isExpanded: false,
        parentKey: null,
      },
    ];
    if ((tree?.rootDocCount ?? 0) > 0) {
      entries.push({
        key: ROOT_FOLDER_KEY,
        folderPath: '',
        dropFolderPath: '',
        hasChildren: false,
        isExpanded: false,
        parentKey: null,
      });
    }
    for (const row of flatFolders) {
      entries.push({
        key: folderRowKey(row.node.path),
        folderPath: row.node.path,
        dropFolderPath: row.node.path,
        hasChildren: row.hasChildren,
        isExpanded: row.isExpanded,
        parentKey: row.parentPath ? folderRowKey(row.parentPath) : null,
      });
    }
    return entries;
  }, [tree?.rootDocCount, flatFolders]);

  const toggleExpand = useCallback((path: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  const handleExpandAll = useCallback(() => {
    setExpandedPaths(new Set(allFolderPaths));
  }, [allFolderPaths]);

  const handleCollapseAll = useCallback(() => {
    setExpandedPaths(new Set());
  }, []);

  const focusTreeEntry = useCallback((key: string) => {
    setFocusedTreeKey(key);
    const el = treeItemRefs.current[key];
    if (el) {
      el.focus();
    }
  }, []);

  const handleTreeKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>, entryIndex: number) => {
      const current = navEntries[entryIndex];
      if (!current) return;

      switch (event.key) {
        case 'ArrowDown': {
          event.preventDefault();
          const next = navEntries[entryIndex + 1];
          if (next) focusTreeEntry(next.key);
          break;
        }
        case 'ArrowUp': {
          event.preventDefault();
          const prev = navEntries[entryIndex - 1];
          if (prev) focusTreeEntry(prev.key);
          break;
        }
        case 'ArrowRight': {
          event.preventDefault();
          if (current.folderPath && current.hasChildren) {
            if (!current.isExpanded) {
              toggleExpand(current.folderPath);
            } else {
              const firstChild = navEntries[entryIndex + 1];
              if (firstChild) focusTreeEntry(firstChild.key);
            }
          }
          break;
        }
        case 'ArrowLeft': {
          event.preventDefault();
          if (current.folderPath && current.hasChildren && current.isExpanded) {
            toggleExpand(current.folderPath);
          } else if (current.parentKey) {
            focusTreeEntry(current.parentKey);
          }
          break;
        }
        case 'Home': {
          event.preventDefault();
          if (navEntries[0]) focusTreeEntry(navEntries[0].key);
          break;
        }
        case 'End': {
          event.preventDefault();
          const last = navEntries[navEntries.length - 1];
          if (last) focusTreeEntry(last.key);
          break;
        }
        case 'Enter':
        case ' ': {
          event.preventDefault();
          handleSelectFolder(current.folderPath);
          break;
        }
        default:
          break;
      }
    },
    [navEntries, focusTreeEntry, toggleExpand, handleSelectFolder],
  );

  // Stage files into the multi-file upload queue with client-side guards
  const enqueueFiles = useCallback(
    (incomingFiles: File[], overrideFolder?: string) => {
      if (incomingFiles.length === 0) return;

      if (overrideFolder !== undefined) {
        setTargetFolder(normalizeFolderPath(overrideFolder));
      }
      setLastUploadResp(null);

      let hitBatchLimit = false;
      setQueue((prev) => {
        // Keep ready/rejected/failed items so users can iterate cleanly; count active ready slots
        let readyCount = prev.filter((item) => item.status === 'ready').length;
        const additions: KbQueuedFile[] = [];

        for (const file of incomingFiles) {
          fileSeqRef.current += 1;
          const id = `kb-file-${fileSeqRef.current}`;
          const extension = getFileExtension(file.name);
          const encoding = isTextBatchExtension(file.name) ? 'text' : 'base64';
          const validationError = validateBatchFile(file);

          if (validationError) {
            additions.push({
              id,
              file,
              filename: file.name,
              extension,
              sizeBytes: file.size,
              encoding,
              status: 'rejected',
              validationError,
            });
          } else if (readyCount >= KB_BATCH_MAX_FILES) {
            hitBatchLimit = true;
            additions.push({
              id,
              file,
              filename: file.name,
              extension,
              sizeBytes: file.size,
              encoding,
              status: 'rejected',
              validationError: 'batch_limit_exceeded',
            });
          } else {
            readyCount += 1;
            additions.push({
              id,
              file,
              filename: file.name,
              extension,
              sizeBytes: file.size,
              encoding,
              status: 'ready',
            });
          }
        }
        return [...prev, ...additions];
      });

      if (hitBatchLimit) {
        message.warning(copy.batchLimitToast(KB_BATCH_MAX_FILES));
      }
    },
    [copy],
  );

  // Drag-and-drop directly onto any folder row
  const handleTreeRowDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>, key: string) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy';
      }
      if (dragOverTreeKey !== key) {
        setDragOverTreeKey(key);
      }
    },
    [dragOverTreeKey],
  );

  const handleTreeRowDragLeave = useCallback(
    (event: DragEvent<HTMLDivElement>, key: string) => {
      event.stopPropagation();
      const related = event.relatedTarget as Node | null;
      if (!event.currentTarget.contains(related)) {
        setDragOverTreeKey((prev) => (prev === key ? null : prev));
      }
    },
    [],
  );

  const handleTreeRowDrop = useCallback(
    (
      event: DragEvent<HTMLDivElement>,
      selectPath: string | null,
      dropFolderPath: string,
      folderDisplayLabel: string,
    ) => {
      event.preventDefault();
      event.stopPropagation();
      setDragOverTreeKey(null);
      if (uploading) return;

      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length === 0) return;

      handleSelectFolder(selectPath);
      enqueueFiles(files, dropFolderPath);
      message.info(copy.treeDroppedToast(files.length, folderDisplayLabel));
    },
    [uploading, handleSelectFolder, enqueueFiles, copy],
  );

  // Dropzone handlers
  const handleDropzoneDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = uploading ? 'none' : 'copy';
      }
      if (!uploading && !dropzoneActive) {
        setDropzoneActive(true);
      }
    },
    [uploading, dropzoneActive],
  );

  const handleDropzoneDragLeave = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.stopPropagation();
      const related = event.relatedTarget as Node | null;
      if (!event.currentTarget.contains(related)) {
        setDropzoneActive(false);
      }
    },
    [],
  );

  const handleDropzoneDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      setDropzoneActive(false);
      if (uploading) return;
      const files = Array.from(event.dataTransfer?.files ?? []);
      enqueueFiles(files);
    },
    [uploading, enqueueFiles],
  );

  const handleFileInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? []);
      enqueueFiles(files);
      event.target.value = '';
    },
    [enqueueFiles],
  );

  const handleDropzoneClick = useCallback(() => {
    if (uploading) return;
    fileInputRef.current?.click();
  }, [uploading]);

  const handleDropzoneKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (uploading) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        fileInputRef.current?.click();
      }
    },
    [uploading],
  );

  const handleRemoveQueuedFile = useCallback((id: string) => {
    setQueue((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleClearQueue = useCallback(() => {
    if (uploading) return;
    setQueue([]);
    setLastUploadResp(null);
  }, [uploading]);

  const readyQueueItems = useMemo(
    () => queue.filter((item) => item.status === 'ready'),
    [queue],
  );
  const rejectedQueueCount = useMemo(
    () => queue.filter((item) => item.status === 'rejected').length,
    [queue],
  );

  // Execute batch upload (`POST /kb-batch/upload`)
  const handleUploadBatch = useCallback(async () => {
    const toSubmit = queue
      .filter((item) => item.status === 'ready')
      .slice(0, KB_BATCH_MAX_FILES);
    if (toSubmit.length === 0 || uploading) return;

    const normalizedFolder = normalizeFolderPath(targetFolder);
    const submittingIds = new Set(toSubmit.map((item) => item.id));

    setUploading(true);
    setLastUploadResp(null);
    setQueue((prev) =>
      prev.map((item) =>
        submittingIds.has(item.id)
          ? { ...item, status: 'uploading', result: undefined }
          : item,
      ),
    );

    try {
      const payloadItems: KbBatchUploadFileItem[] = [];
      const encodedIds: string[] = [];
      const readFailures = new Map<string, KbBatchUploadItemResult>();

      for (const staged of toSubmit) {
        try {
          const encoded = await readFileForBatchUpload(
            staged.file,
            staged.encoding,
          );
          const entry: KbBatchUploadFileItem = {
            filename: staged.filename,
            folderPath: normalizedFolder,
            sensitivity,
            visibility,
            ...encoded,
          };
          if (staged.file.type) {
            entry.mimeType = staged.file.type;
          }
          payloadItems.push(entry);
          encodedIds.push(staged.id);
        } catch {
          readFailures.set(staged.id, {
            filename: staged.filename,
            status: 'failed',
            chunkCount: 0,
            charCount: 0,
            warnings: [],
            error: copy.fileReadFail(staged.filename),
          });
        }
      }

      let apiResp: KbBatchUploadResponse | null = null;
      if (payloadItems.length > 0) {
        apiResp = await uploadKbBatch({
          files: payloadItems,
          defaultFolderPath: normalizedFolder,
          defaultSensitivity: sensitivity,
          defaultVisibility: visibility,
        });
      }

      const resultById = new Map<string, KbBatchUploadItemResult>(readFailures);
      if (apiResp) {
        encodedIds.forEach((id, idx) => {
          const matched = apiResp.items[idx];
          if (matched) {
            resultById.set(id, matched);
          }
        });
      }

      setQueue((prev) =>
        prev.map((item) => {
          const outcome = resultById.get(item.id);
          if (!outcome) return item;
          return {
            ...item,
            status: outcome.status === 'created' ? 'created' : 'failed',
            result: outcome,
          };
        }),
      );

      const combinedSucceeded = apiResp?.succeededCount ?? 0;
      const combinedFailed = (apiResp?.failedCount ?? 0) + readFailures.size;
      const combinedTotal = combinedSucceeded + combinedFailed;
      const combinedItems: KbBatchUploadItemResult[] = [
        ...(apiResp?.items ?? []),
        ...Array.from(readFailures.values()),
      ];

      setLastUploadResp({
        totalFiles: combinedTotal,
        succeededCount: combinedSucceeded,
        failedCount: combinedFailed,
        items: combinedItems,
      });

      if (combinedSucceeded > 0 && combinedFailed === 0) {
        message.success(copy.uploadSummaryAllOk(combinedSucceeded));
      } else if (combinedSucceeded > 0) {
        message.warning(
          copy.uploadSummaryPartial(combinedSucceeded, combinedFailed),
        );
      } else if (combinedFailed > 0) {
        message.error(copy.uploadSummaryAllFailed(combinedFailed));
      }

      if (combinedSucceeded > 0) {
        triggerReload();
        onUploaded?.();
      }
    } catch (err: unknown) {
      setQueue((prev) =>
        prev.map((item) =>
          submittingIds.has(item.id)
            ? {
                ...item,
                status: 'ready',
              }
            : item,
        ),
      );
      showApiError(err, copy.uploadReqFail);
    } finally {
      setUploading(false);
    }
  }, [
    queue,
    uploading,
    targetFolder,
    sensitivity,
    visibility,
    copy,
    triggerReload,
    onUploaded,
  ]);

  // Reindex Stale dry-run preview & apply
  const runReindexDryRun = useCallback(
    async (limitValue: number) => {
      const seq = reindexRace.next();
      setReindexLoading(true);
      setReindexError(null);
      try {
        const res = await reindexStaleKbDocs({
          dryRun: true,
          limit: limitValue,
          folderPath:
            activeFolderPath && activeFolderPath.length > 0
              ? activeFolderPath
              : undefined,
        });
        if (!reindexRace.isLatest(seq)) return;
        setReindexResult(res);
      } catch (err: unknown) {
        if (!reindexRace.isLatest(seq)) return;
        setReindexError(getErrMsg(err, copy.reindexPreviewFail));
      } finally {
        if (reindexRace.isLatest(seq)) {
          setReindexLoading(false);
        }
      }
    },
    [reindexRace, activeFolderPath, copy.reindexPreviewFail],
  );

  const handleOpenReindexModal = useCallback(() => {
    if (!canManage) return;
    setReindexOpen(true);
    setReindexResult(null);
    setReindexError(null);
    void runReindexDryRun(reindexLimit);
  }, [canManage, reindexLimit, runReindexDryRun]);

  const handleApplyReindex = useCallback(async () => {
    if (!canManage || reindexApplying) return;
    const seq = reindexRace.next();
    setReindexApplying(true);
    setReindexError(null);
    try {
      const res = await reindexStaleKbDocs({
        dryRun: false,
        limit: reindexLimit,
        folderPath:
          activeFolderPath && activeFolderPath.length > 0
            ? activeFolderPath
            : undefined,
      });
      if (!reindexRace.isLatest(seq)) return;
      setReindexResult(res);
      if (res.failedCount > 0) {
        message.warning(
          copy.reindexApplyPartialToast(res.reindexedCount, res.failedCount),
        );
      } else {
        message.success(
          copy.reindexApplySuccessToast(
            res.reindexedCount,
            res.totalChunksWritten,
          ),
        );
      }
      triggerReload();
    } catch (err: unknown) {
      if (!reindexRace.isLatest(seq)) return;
      const errText = getErrMsg(err, copy.reindexApplyFail);
      setReindexError(errText);
      showApiError(err, copy.reindexApplyFail);
    } finally {
      if (reindexRace.isLatest(seq)) {
        setReindexApplying(false);
      }
    }
  }, [
    canManage,
    reindexApplying,
    reindexRace,
    reindexLimit,
    activeFolderPath,
    copy,
    triggerReload,
  ]);

  const handleCloseReindexModal = useCallback(() => {
    if (reindexApplying) return;
    setReindexOpen(false);
  }, [reindexApplying]);

  // Derived health metrics
  const coveragePct = clampCoveragePct(health?.coveragePct ?? 0);
  const coverageBand = resolveCoverageBand(coveragePct);
  const staleOrUnchunkedTotal =
    (health?.unchunkedDocs ?? 0) + (health?.staleChunkDocs ?? 0);
  const scopeLabel =
    activeFolderPath && activeFolderPath.length > 0
      ? copy.scopeFolder(activeFolderPath)
      : copy.scopeAll;
  const isDegraded = Boolean(tree?.degraded || health?.degraded);

  const currentFocusKey = useMemo(() => {
    if (navEntries.some((entry) => entry.key === focusedTreeKey)) {
      return focusedTreeKey;
    }
    return navEntries[0]?.key ?? ALL_FOLDERS_KEY;
  }, [navEntries, focusedTreeKey]);

  const canApplyReindex =
    canManage &&
    !reindexLoading &&
    !reindexApplying &&
    reindexResult !== null &&
    reindexResult.dryRun &&
    reindexResult.candidateCount > 0;

  return (
    <section
      className="kb-batch"
      data-testid="kb-batch-upload-tree-panel"
      aria-label={copy.healthTitle}
    >
      {/* 1. Collection Index Health Bar */}
      <div
        className="kb-batch__surface kb-batch__health"
        data-testid="kb-index-health-bar"
      >
        <div className="kb-batch__health-top">
          <div className="kb-batch__health-heading">
            <h3 className="kb-batch__health-title">{copy.healthTitle}</h3>
            <span
              className="kb-batch__scope-pill"
              data-testid="kb-health-scope-pill"
              title={scopeLabel}
            >
              <FolderOutlined aria-hidden="true" />
              <span>{scopeLabel}</span>
            </span>
            {health && !healthLoading ? (
              <span
                className={`kb-batch__coverage-band kb-batch__coverage-band--${coverageBand}`}
              >
                {copy.coverageBands[coverageBand]}
              </span>
            ) : null}
          </div>

          <div className="kb-batch__health-actions">
            {health?.generatedAt ? (
              <Tooltip title={formatDateTime(health.generatedAt)}>
                <span
                  className="kb-batch__meta-time"
                  data-testid="kb-health-updated-at"
                >
                  {copy.updatedPrefix}: {formatRelativeTime(health.generatedAt)}
                </span>
              </Tooltip>
            ) : null}

            <Button
              size="small"
              icon={<ReloadOutlined />}
              onClick={triggerReload}
              loading={treeLoading || healthLoading}
              data-testid="kb-batch-refresh-btn"
            >
              {copy.refreshBtn}
            </Button>

            <Tooltip
              title={
                canManage ? copy.reindexTooltip : copy.reindexAdminOnlyTooltip
              }
            >
              <span className="kb-batch__reindex-tooltip-wrap">
                <Button
                  size="small"
                  type={staleOrUnchunkedTotal > 0 && canManage ? 'primary' : 'default'}
                  icon={<SyncOutlined />}
                  disabled={!canManage}
                  onClick={handleOpenReindexModal}
                  data-testid="kb-batch-reindex-stale-btn"
                >
                  {copy.reindexBtn}
                  {staleOrUnchunkedTotal > 0 ? ` (${staleOrUnchunkedTotal})` : ''}
                </Button>
              </span>
            </Tooltip>
          </div>
        </div>

        {isDegraded ? (
          <Alert
            type="warning"
            showIcon
            title={copy.degradedNotice}
            data-testid="kb-batch-degraded-alert"
          />
        ) : null}

        {healthError ? (
          <StateError error={healthError} onRetry={triggerReload} />
        ) : healthLoading && !health ? (
          <Skeleton active paragraph={{ rows: 1 }} title={false} />
        ) : health ? (
          <div className="kb-batch__health-bar-row">
            <div className="kb-batch__coverage-readout">
              <span
                className={`kb-batch__coverage-pct kb-batch__coverage-pct--${coverageBand}`}
                data-testid="kb-health-coverage-pct"
              >
                {coveragePct.toFixed(1)}%
              </span>
            </div>

            <div
              className="kb-batch__bar-track"
              role="progressbar"
              aria-valuenow={Math.round(coveragePct)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={copy.healthTitle}
            >
              <div
                className={`kb-batch__bar-fill kb-batch__bar-fill--${coverageBand}`}
                style={{
                  transform: `scaleX(${coveragePct / 100})`,
                  transitionDuration: reducedMotion ? '0.001ms' : undefined,
                }}
              />
            </div>

            <div className="kb-batch__health-metrics">
              <span
                className="kb-batch__metric-chip kb-batch__metric-chip--success"
                data-testid="kb-health-indexed-count"
              >
                <span>{copy.metricIndexed}</span>
                <span className="kb-batch__metric-value">
                  {health.indexedDocs}/{health.totalDocs}
                </span>
              </span>
              <span
                className={`kb-batch__metric-chip${
                  health.unchunkedDocs > 0 ? ' kb-batch__metric-chip--danger' : ''
                }`}
                data-testid="kb-health-unchunked-count"
              >
                <span>{copy.metricUnchunked}</span>
                <span className="kb-batch__metric-value">
                  {health.unchunkedDocs}
                </span>
              </span>
              <span
                className={`kb-batch__metric-chip${
                  health.staleChunkDocs > 0 ? ' kb-batch__metric-chip--warn' : ''
                }`}
                data-testid="kb-health-stale-count"
              >
                <span>{copy.metricStale}</span>
                <span className="kb-batch__metric-value">
                  {health.staleChunkDocs}
                </span>
              </span>
              <Tooltip title={copy.metricAvgChunks(health.avgChunksPerDoc)}>
                <span
                  className="kb-batch__metric-chip"
                  data-testid="kb-health-total-chunks"
                >
                  <span>{copy.metricChunks}</span>
                  <span className="kb-batch__metric-value">
                    {health.totalChunks}
                  </span>
                </span>
              </Tooltip>
            </div>
          </div>
        ) : null}
      </div>

      {/* 2 & 3. Split Workspace: Nested Folder Tree + Multi-File Batch Uploader */}
      <div className="kb-batch__workspace">
        {/* Left: Collapsible Nested Folder Tree */}
        <div
          className="kb-batch__surface"
          data-testid="kb-folder-tree-card"
        >
          <div className="kb-batch__section-head">
            <div>
              <h4 className="kb-batch__section-title">
                <FolderOpenOutlined aria-hidden="true" />
                <span>{copy.treeTitle}</span>
              </h4>
              {tree ? (
                <div className="kb-batch__section-meta">
                  {copy.treeStats(tree.folderCount, tree.totalDocs)}
                </div>
              ) : null}
            </div>

            {allFolderPaths.length > 0 ? (
              <Space size={4}>
                <Button
                  size="small"
                  type="text"
                  onClick={handleExpandAll}
                  data-testid="kb-tree-expand-all-btn"
                >
                  {copy.treeExpandAll}
                </Button>
                <Button
                  size="small"
                  type="text"
                  onClick={handleCollapseAll}
                  data-testid="kb-tree-collapse-all-btn"
                >
                  {copy.treeCollapseAll}
                </Button>
              </Space>
            ) : null}
          </div>

          <p className="kb-batch__tree-hint">{copy.treeHint}</p>

          {treeError ? (
            <StateError error={treeError} onRetry={triggerReload} />
          ) : treeLoading && !tree ? (
            <Skeleton active paragraph={{ rows: 4 }} title={false} />
          ) : (
            <div
              className="kb-batch__tree-list"
              role="tree"
              aria-label={copy.treeTitle}
              data-testid="kb-folder-tree"
            >
              {/* Synthetic "All Documents" node */}
              {(() => {
                const entryIdx = 0;
                const isSelected = activeFolderPath === null;
                const isDropTarget = dragOverTreeKey === ALL_FOLDERS_KEY;
                return (
                  <div
                    ref={(el) => {
                      treeItemRefs.current[ALL_FOLDERS_KEY] = el;
                    }}
                    role="treeitem"
                    aria-level={1}
                    aria-selected={isSelected}
                    tabIndex={currentFocusKey === ALL_FOLDERS_KEY ? 0 : -1}
                    className={`kb-batch__tree-row${
                      isSelected ? ' kb-batch__tree-row--selected' : ''
                    }${isDropTarget ? ' kb-batch__tree-row--drop-target' : ''}`}
                    data-testid="kb-tree-node-all"
                    onClick={() => {
                      setFocusedTreeKey(ALL_FOLDERS_KEY);
                      handleSelectFolder(null);
                    }}
                    onKeyDown={(e) => handleTreeKeyDown(e, entryIdx)}
                    onDragOver={(e) =>
                      handleTreeRowDragOver(e, ALL_FOLDERS_KEY)
                    }
                    onDragLeave={(e) =>
                      handleTreeRowDragLeave(e, ALL_FOLDERS_KEY)
                    }
                    onDrop={(e) =>
                      handleTreeRowDrop(e, null, '', copy.treeUncategorized)
                    }
                  >
                    <span
                      className="kb-batch__tree-toggle-spacer"
                      aria-hidden="true"
                    />
                    <InboxOutlined
                      className="kb-batch__tree-icon"
                      aria-hidden="true"
                    />
                    <span className="kb-batch__tree-label">
                      {copy.treeAllFolders}
                    </span>
                    {isDropTarget ? (
                      <span className="kb-batch__tree-drop-badge">
                        {copy.treeDropBadge}
                      </span>
                    ) : null}
                    <span className="kb-batch__tree-count">
                      {tree?.totalDocs ?? 0}
                    </span>
                  </div>
                );
              })()}

              {/* Optional "Root / Uncategorized" node when rootDocCount > 0 */}
              {(tree?.rootDocCount ?? 0) > 0
                ? (() => {
                    const entryIdx = 1;
                    const isSelected = activeFolderPath === '';
                    const isDropTarget = dragOverTreeKey === ROOT_FOLDER_KEY;
                    return (
                      <div
                        ref={(el) => {
                          treeItemRefs.current[ROOT_FOLDER_KEY] = el;
                        }}
                        role="treeitem"
                        aria-level={1}
                        aria-selected={isSelected}
                        tabIndex={currentFocusKey === ROOT_FOLDER_KEY ? 0 : -1}
                        className={`kb-batch__tree-row${
                          isSelected ? ' kb-batch__tree-row--selected' : ''
                        }${
                          isDropTarget ? ' kb-batch__tree-row--drop-target' : ''
                        }`}
                        data-testid="kb-tree-node-root"
                        onClick={() => {
                          setFocusedTreeKey(ROOT_FOLDER_KEY);
                          handleSelectFolder('');
                        }}
                        onKeyDown={(e) => handleTreeKeyDown(e, entryIdx)}
                        onDragOver={(e) =>
                          handleTreeRowDragOver(e, ROOT_FOLDER_KEY)
                        }
                        onDragLeave={(e) =>
                          handleTreeRowDragLeave(e, ROOT_FOLDER_KEY)
                        }
                        onDrop={(e) =>
                          handleTreeRowDrop(e, '', '', copy.treeUncategorized)
                        }
                      >
                        <span
                          className="kb-batch__tree-toggle-spacer"
                          aria-hidden="true"
                        />
                        <FolderOutlined
                          className="kb-batch__tree-icon"
                          aria-hidden="true"
                        />
                        <span className="kb-batch__tree-label">
                          {copy.treeUncategorized}
                        </span>
                        {isDropTarget ? (
                          <span className="kb-batch__tree-drop-badge">
                            {copy.treeDropBadge}
                          </span>
                        ) : null}
                        <span className="kb-batch__tree-count">
                          {tree?.rootDocCount ?? 0}
                        </span>
                      </div>
                    );
                  })()
                : null}

              {/* Recursive nested folder nodes */}
              {flatFolders.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={copy.treeEmpty}
                />
              ) : (
                flatFolders.map((row, idx) => {
                  const key = folderRowKey(row.node.path);
                  const navOffset = (tree?.rootDocCount ?? 0) > 0 ? 2 : 1;
                  const entryIdx = navOffset + idx;
                  const isSelected = activeFolderPath === row.node.path;
                  const isDropTarget = dragOverTreeKey === key;

                  return (
                    <div
                      key={row.node.path}
                      ref={(el) => {
                        treeItemRefs.current[key] = el;
                      }}
                      role="treeitem"
                      aria-level={row.depth}
                      aria-expanded={row.hasChildren ? row.isExpanded : undefined}
                      aria-selected={isSelected}
                      tabIndex={currentFocusKey === key ? 0 : -1}
                      style={{
                        paddingLeft: `${(row.depth - 1) * 16 + 8}px`,
                      }}
                      className={`kb-batch__tree-row${
                        isSelected ? ' kb-batch__tree-row--selected' : ''
                      }${
                        isDropTarget ? ' kb-batch__tree-row--drop-target' : ''
                      }`}
                      data-testid={`kb-tree-node-${row.node.path}`}
                      onClick={() => {
                        setFocusedTreeKey(key);
                        handleSelectFolder(row.node.path);
                      }}
                      onKeyDown={(e) => handleTreeKeyDown(e, entryIdx)}
                      onDragOver={(e) => handleTreeRowDragOver(e, key)}
                      onDragLeave={(e) => handleTreeRowDragLeave(e, key)}
                      onDrop={(e) =>
                        handleTreeRowDrop(
                          e,
                          row.node.path,
                          row.node.path,
                          row.node.path,
                        )
                      }
                    >
                      {row.hasChildren ? (
                        <button
                          type="button"
                          className="kb-batch__tree-toggle"
                          tabIndex={-1}
                          aria-label={
                            row.isExpanded
                              ? copy.treeCollapseNode(row.node.name)
                              : copy.treeExpandNode(row.node.name)
                          }
                          data-testid={`kb-tree-toggle-${row.node.path}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleExpand(row.node.path);
                          }}
                        >
                          {row.isExpanded ? (
                            <DownOutlined aria-hidden="true" />
                          ) : (
                            <RightOutlined aria-hidden="true" />
                          )}
                        </button>
                      ) : (
                        <span
                          className="kb-batch__tree-toggle-spacer"
                          aria-hidden="true"
                        />
                      )}

                      {row.isExpanded ? (
                        <FolderOpenOutlined
                          className="kb-batch__tree-icon"
                          aria-hidden="true"
                        />
                      ) : (
                        <FolderOutlined
                          className="kb-batch__tree-icon"
                          aria-hidden="true"
                        />
                      )}

                      <span
                        className="kb-batch__tree-label"
                        title={row.node.path}
                      >
                        {row.node.name}
                      </span>

                      {isDropTarget ? (
                        <span className="kb-batch__tree-drop-badge">
                          {copy.treeDropBadge}
                        </span>
                      ) : null}

                      <Tooltip
                        title={copy.treeCountTooltip(
                          row.node.docCount,
                          row.node.totalDocCount,
                        )}
                      >
                        <span
                          className="kb-batch__tree-count"
                          data-testid={`kb-tree-count-${row.node.path}`}
                        >
                          {row.node.totalDocCount}
                        </span>
                      </Tooltip>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Right: Drag-and-Drop Multi-File Batch Uploader */}
        <div
          className="kb-batch__surface kb-batch__uploader"
          data-testid="kb-batch-uploader-card"
        >
          <div className="kb-batch__section-head">
            <div>
              <h4 className="kb-batch__section-title">
                <CloudUploadOutlined aria-hidden="true" />
                <span>{copy.uploaderTitle}</span>
              </h4>
              <div className="kb-batch__section-meta">
                {copy.uploaderSubtitle}
              </div>
            </div>
          </div>

          <div className="kb-batch__controls-grid">
            <div className="kb-batch__field">
              <label
                className="kb-batch__field-label"
                htmlFor={`${folderListId}-input`}
              >
                {copy.fieldFolderLabel}
              </label>
              <Input
                id={`${folderListId}-input`}
                list={folderListId}
                value={targetFolder}
                onChange={(e) => setTargetFolder(e.target.value)}
                placeholder={copy.fieldFolderPlaceholder}
                allowClear
                disabled={uploading}
                data-testid="kb-batch-target-folder-input"
              />
              <datalist id={folderListId}>
                {allFolderPaths.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </div>

            <div className="kb-batch__field">
              <span className="kb-batch__field-label">
                {copy.fieldSensitivityLabel}
              </span>
              <Segmented<KbBatchSensitivity>
                block
                value={sensitivity}
                disabled={uploading}
                onChange={(val) => setSensitivity(val)}
                data-testid="kb-batch-sensitivity-select"
                options={[
                  { value: 'public', label: copy.sensitivityLabels.public },
                  { value: 'internal', label: copy.sensitivityLabels.internal },
                  {
                    value: 'confidential',
                    label: copy.sensitivityLabels.confidential,
                  },
                ]}
              />
            </div>

            <div className="kb-batch__field">
              <span className="kb-batch__field-label">
                {copy.fieldVisibilityLabel}
              </span>
              <Segmented<UploadVisibility>
                block
                value={visibility}
                disabled={uploading}
                onChange={(val) => setVisibility(val)}
                data-testid="kb-batch-visibility-select"
                options={[
                  { value: 'private', label: copy.visibilityLabels.private },
                  {
                    value: 'authenticated',
                    label: copy.visibilityLabels.authenticated,
                  },
                ]}
              />
            </div>
          </div>

          {sensitivity === 'confidential' ? (
            <Alert
              type="warning"
              showIcon
              icon={<LockOutlined />}
              title={copy.confidentialHint}
              data-testid="kb-batch-confidential-hint"
            />
          ) : null}

          <div
            role="button"
            tabIndex={uploading ? -1 : 0}
            aria-label={copy.dropzoneAriaLabel}
            aria-disabled={uploading}
            className={`kb-batch__dropzone${
              dropzoneActive ? ' kb-batch__dropzone--active' : ''
            }${uploading ? ' kb-batch__dropzone--disabled' : ''}`}
            data-testid="kb-batch-dropzone"
            onClick={handleDropzoneClick}
            onKeyDown={handleDropzoneKeyDown}
            onDragOver={handleDropzoneDragOver}
            onDragLeave={handleDropzoneDragLeave}
            onDrop={handleDropzoneDrop}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={KB_BATCH_ACCEPT_ATTR}
              className="kb-batch__file-input"
              onChange={handleFileInputChange}
              disabled={uploading}
              tabIndex={-1}
              data-testid="kb-batch-file-input"
            />
            <CloudUploadOutlined
              className="kb-batch__dropzone-icon"
              aria-hidden="true"
            />
            <p className="kb-batch__dropzone-title">{copy.dropzoneTitle}</p>
            <p className="kb-batch__dropzone-desc">{copy.dropzoneDesc}</p>
          </div>

          {lastUploadResp ? (
            <Alert
              type={
                lastUploadResp.failedCount === 0
                  ? 'success'
                  : lastUploadResp.succeededCount > 0
                    ? 'warning'
                    : 'error'
              }
              showIcon
              title={
                lastUploadResp.failedCount === 0
                  ? copy.uploadSummaryAllOk(lastUploadResp.succeededCount)
                  : lastUploadResp.succeededCount > 0
                    ? copy.uploadSummaryPartial(
                        lastUploadResp.succeededCount,
                        lastUploadResp.failedCount,
                      )
                    : copy.uploadSummaryAllFailed(lastUploadResp.failedCount)
              }
              data-testid="kb-batch-upload-summary"
            />
          ) : null}

          {queue.length > 0 ? (
            <div className="kb-batch__queue" data-testid="kb-batch-file-queue">
              {queue.map((item) => {
                const statusTag = (() => {
                  switch (item.status) {
                    case 'created':
                      return (
                        <Tag color="success" icon={<CheckCircleOutlined />}>
                          {copy.statusCreated}
                        </Tag>
                      );
                    case 'failed':
                      return (
                        <Tag color="error" icon={<CloseCircleOutlined />}>
                          {copy.statusFailed}
                        </Tag>
                      );
                    case 'rejected':
                      return (
                        <Tag color="error" icon={<ExclamationCircleOutlined />}>
                          {copy.statusRejected}
                        </Tag>
                      );
                    case 'uploading':
                      return (
                        <Tag color="processing" icon={<SyncOutlined spin={!reducedMotion} />}>
                          {copy.statusUploading}
                        </Tag>
                      );
                    case 'ready':
                    default:
                      return <Tag color="blue">{copy.statusReady}</Tag>;
                  }
                })();

                const errorMessage =
                  item.result?.error ??
                  (item.validationError
                    ? copy.validationErrors[item.validationError]
                    : undefined);

                return (
                  <div
                    key={item.id}
                    className={`kb-batch__file-card kb-batch__file-card--${item.status}`}
                    data-testid={`kb-batch-file-row-${item.filename}`}
                  >
                    <div className="kb-batch__file-row">
                      <div className="kb-batch__file-main">
                        {renderFileIcon(item.extension)}
                        <span
                          className="kb-batch__file-name"
                          title={item.filename}
                        >
                          {item.filename}
                        </span>
                        <span className="kb-batch__file-meta">
                          {formatByteSize(item.sizeBytes)}
                        </span>
                      </div>

                      <div className="kb-batch__file-badges">
                        <Tag>
                          {item.encoding === 'text'
                            ? copy.encodingTextTag
                            : copy.encodingBase64Tag}
                        </Tag>
                        {statusTag}
                        {item.result && item.status === 'created' ? (
                          <Tag color="geekblue">
                            {copy.chunkCountTag(item.result.chunkCount)}
                          </Tag>
                        ) : null}
                        {item.result?.redacted ? (
                          <Tag color="gold" icon={<LockOutlined />}>
                            {copy.redactedTag}
                          </Tag>
                        ) : null}
                        <Button
                          size="small"
                          type="text"
                          icon={<DeleteOutlined />}
                          disabled={uploading}
                          aria-label={copy.removeFileAria(item.filename)}
                          onClick={() => handleRemoveQueuedFile(item.id)}
                        />
                      </div>
                    </div>

                    {errorMessage ? (
                      <div className="kb-batch__file-error">{errorMessage}</div>
                    ) : null}

                    {item.result && item.result.warnings.length > 0 ? (
                      <div
                        className="kb-batch__file-warnings"
                        data-testid={`kb-batch-file-warnings-${item.filename}`}
                      >
                        {item.result.warnings.map((warn, wIdx) => (
                          <div
                            key={`${item.id}-warn-${wIdx}`}
                            className="kb-batch__file-warning-item"
                          >
                            <WarningOutlined aria-hidden="true" />
                            <span>{warn}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}

              <div className="kb-batch__footer">
                <span className="kb-batch__footer-summary">
                  {copy.queueSummary(
                    readyQueueItems.length,
                    rejectedQueueCount,
                    KB_BATCH_MAX_FILES,
                  )}
                </span>

                <Space>
                  <Button
                    size="small"
                    icon={<ClearOutlined />}
                    disabled={uploading}
                    onClick={handleClearQueue}
                    data-testid="kb-batch-clear-btn"
                  >
                    {copy.clearQueueBtn}
                  </Button>
                  <Button
                    type="primary"
                    icon={<CloudUploadOutlined />}
                    loading={uploading}
                    disabled={readyQueueItems.length === 0 || uploading}
                    onClick={() => {
                      void handleUploadBatch();
                    }}
                    data-testid="kb-batch-upload-submit-btn"
                  >
                    {uploading
                      ? copy.uploadingBtn
                      : copy.uploadBtn(readyQueueItems.length)}
                  </Button>
                </Space>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Reindex Stale Dry-Run Preview & Apply Modal (ADMIN-only) */}
      <Modal
        open={reindexOpen}
        title={copy.reindexModalTitle}
        onCancel={handleCloseReindexModal}
        width={640}
        destroyOnHidden
        footer={[
          <Button
            key="close"
            onClick={handleCloseReindexModal}
            disabled={reindexApplying}
          >
            {copy.reindexCloseBtn}
          </Button>,
          <Button
            key="apply"
            type="primary"
            icon={<SyncOutlined />}
            loading={reindexApplying}
            disabled={!canApplyReindex}
            onClick={() => {
              void handleApplyReindex();
            }}
            data-testid="kb-batch-reindex-apply-btn"
          >
            {copy.reindexApplyBtn}
          </Button>,
        ]}
      >
        <div className="kb-batch__reindex-controls">
          <Space size={8}>
            <span className="kb-batch__field-label">
              {copy.reindexScopeLabel}:
            </span>
            <Tag>{scopeLabel}</Tag>
          </Space>

          <Space size={8}>
            <label
              className="kb-batch__field-label"
              htmlFor="kb-batch-reindex-limit"
            >
              {copy.reindexLimitLabel}
            </label>
            <InputNumber
              id="kb-batch-reindex-limit"
              size="small"
              min={KB_BATCH_REINDEX_MIN_LIMIT}
              max={KB_BATCH_REINDEX_MAX_LIMIT}
              value={reindexLimit}
              disabled={reindexLoading || reindexApplying}
              onChange={(val) => {
                if (typeof val === 'number' && Number.isFinite(val)) {
                  setReindexLimit(val);
                }
              }}
            />
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={reindexLoading}
              disabled={reindexApplying}
              onClick={() => {
                void runReindexDryRun(reindexLimit);
              }}
              data-testid="kb-batch-reindex-preview-btn"
            >
              {copy.reindexPreviewBtn}
            </Button>
          </Space>
        </div>

        {reindexError ? (
          <Alert
            type="error"
            showIcon
            title={reindexError}
            style={{ marginBottom: 12 }}
          />
        ) : null}

        {reindexLoading && !reindexResult ? (
          <Skeleton active paragraph={{ rows: 4 }} />
        ) : reindexResult ? (
          <>
            <Alert
              type={
                reindexResult.dryRun
                  ? 'info'
                  : reindexResult.failedCount > 0
                    ? 'warning'
                    : 'success'
              }
              showIcon
              style={{ marginBottom: 12 }}
              title={
                reindexResult.dryRun
                  ? copy.reindexDryRunBanner(
                      reindexResult.candidateCount,
                      reindexResult.limit,
                    )
                  : copy.reindexAppliedBanner(
                      reindexResult.reindexedCount,
                      reindexResult.unchangedCount,
                      reindexResult.failedCount,
                      reindexResult.totalChunksWritten,
                    )
              }
              data-testid="kb-batch-reindex-banner"
            />

            {reindexResult.items.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={copy.reindexEmpty}
              />
            ) : (
              <div
                className="kb-batch__reindex-list"
                data-testid="kb-batch-reindex-items"
              >
                {reindexResult.items.map((doc) => (
                  <div key={doc.docId} className="kb-batch__reindex-row">
                    <div className="kb-batch__reindex-doc">
                      <span
                        className="kb-batch__reindex-doc-title"
                        title={doc.title}
                      >
                        {doc.title}
                      </span>
                      <span className="kb-batch__reindex-doc-folder">
                        {doc.folderPath || '/'}
                      </span>
                      {doc.error ? (
                        <span className="kb-batch__file-error">{doc.error}</span>
                      ) : null}
                    </div>

                    <Space size={4} wrap>
                      <Tag color={doc.reason === 'unchunked' ? 'red' : 'orange'}>
                        {copy.reindexReasonLabels[doc.reason]}
                      </Tag>
                      <Tag
                        color={
                          doc.status === 'reindexed'
                            ? 'success'
                            : doc.status === 'failed'
                              ? 'error'
                              : doc.status === 'would_reindex'
                                ? 'blue'
                                : 'default'
                        }
                      >
                        {copy.reindexStatusLabels[doc.status]}
                      </Tag>
                      {!reindexResult.dryRun && doc.chunkCount > 0 ? (
                        <Tag color="geekblue">
                          {copy.chunkCountTag(doc.chunkCount)}
                        </Tag>
                      ) : null}
                    </Space>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : null}
      </Modal>
    </section>
  );
}

export default KbBatchUploadAndTreePanel;
