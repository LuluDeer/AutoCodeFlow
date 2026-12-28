// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1312 > 900、SessionAttachmentsBar@L333 函数体 1041 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  Alert,
  Button,
  Empty,
  Modal,
  Popconfirm,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  CheckOutlined,
  CloseOutlined,
  CodeOutlined,
  CompressOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  FileExcelOutlined,
  FileImageOutlined,
  FileMarkdownOutlined,
  FileOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  FileWordOutlined,
  PaperClipOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  UploadOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  SESSION_ATTACHMENT_ACCEPT,
  SESSION_ATTACHMENT_MAX_FILES,
  SESSION_ATTACHMENT_MAX_FILE_BYTES,
  SESSION_ATTACHMENT_MAX_TOTAL_BYTES,
  deleteSessionAttachment,
  downloadSessionAttachment,
  formatAttachmentBytes,
  getSessionAttachmentDetail,
  isBlockedAttachmentFile,
  listSessionAttachments,
  uploadSessionAttachmentFile,
  type SessionAttachmentDetail,
  type SessionAttachmentKind,
  type SessionAttachmentListResponse,
  type SessionAttachmentMeta,
} from '../../api/sessionAttachments';
import { getErrMsg, showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import AttachmentWeightChip from './AttachmentWeightChip';
import { message } from '../../utils/toast';

const { Text } = Typography;

const IMAGE_ZOOM_MIN = 25;
const IMAGE_ZOOM_MAX = 300;
const IMAGE_ZOOM_STEP = 25;

interface AttachmentsCopy {
  barLabel: string;
  uploadBtn: string;
  uploading: (count: number) => string;
  uploadHint: string;
  dropHint: string;
  emptyHint: string;
  noSessionHint: string;
  quotaTooltip: (
    count: number,
    maxFiles: number,
    usedBytes: string,
    maxTotal: string,
    maxSingle: string,
  ) => string;
  quotaReached: string;
  redactedBadge: string;
  redactedTooltip: string;
  redactedModalBanner: string;
  previewHint: string;
  deleteTitle: string;
  deleteConfirm: string;
  deleteCancel: string;
  deleteAria: (name: string) => string;
  deletedToast: (name: string) => string;
  uploadedSingleToast: (name: string) => string;
  uploadedBatchToast: (count: number) => string;
  loadFailed: string;
  previewFailed: string;
  retry: string;
  download: string;
  downloading: string;
  copyText: string;
  copied: string;
  copyFailed: string;
  wrapLines: string;
  noWrap: string;
  close: string;
  deleteBtn: string;
  zoomIn: string;
  zoomOut: string;
  zoomReset: string;
  noInlinePreview: string;
  uploadedAt: string;
  charsCount: (n: number) => string;
  linesCount: (n: number) => string;
  errEmptyFile: (name: string) => string;
  errBlockedType: (name: string) => string;
  errFileTooLarge: (name: string, max: string) => string;
  errQuotaFiles: (max: number) => string;
  errQuotaBytes: (max: string) => string;
  errPartialUpload: (ok: number, failed: number) => string;
  errDownloadFailed: string;
  errDeleteFailed: string;
}

const ZH_COPY: AttachmentsCopy = {
  barLabel: '会话持久化附件',
  uploadBtn: '上传附件',
  uploading: (count) => `上传中 (${count})`,
  uploadHint: '点击上传或拖放文件（文本 / CSV / MD / JSON / 图片，单文件 ≤ 5 MB）',
  dropHint: '释放文件以上传并持久化到当前会话',
  emptyHint: '拖放或上传文本 / CSV / MD / JSON / 图片（≤ 5 MB），跨轮次持久可用',
  noSessionHint: '发送消息创建会话后即可上传持久化附件',
  quotaTooltip: (count, maxFiles, usedBytes, maxTotal, maxSingle) =>
    `已用 ${count}/${maxFiles} 个文件 · 容量 ${usedBytes} / ${maxTotal} · 单文件上限 ${maxSingle}`,
  quotaReached: '已达当前会话附件上限',
  redactedBadge: '已脱敏',
  redactedTooltip: '服务端已自动识别并脱敏敏感凭据，明文密钥不会落盘',
  redactedModalBanner: '此文本附件已由服务端自动脱敏，命中的敏感凭据已替换为占位符。',
  previewHint: '点击预览或下载',
  deleteTitle: '确认删除该会话附件？',
  deleteConfirm: '删除',
  deleteCancel: '取消',
  deleteAria: (name) => `删除附件 ${name}`,
  deletedToast: (name) => `已删除附件「${name}」`,
  uploadedSingleToast: (name) => `已上传附件「${name}」`,
  uploadedBatchToast: (count) => `已成功上传 ${count} 个附件`,
  loadFailed: '会话附件列表加载失败',
  previewFailed: '附件预览加载失败',
  retry: '重试',
  download: '下载原文件',
  downloading: '下载中...',
  copyText: '复制文本',
  copied: '已复制',
  copyFailed: '复制失败，请手动选中复制',
  wrapLines: '自动换行',
  noWrap: '不换行',
  close: '关闭',
  deleteBtn: '删除附件',
  zoomIn: '放大',
  zoomOut: '缩小',
  zoomReset: '重置缩放',
  noInlinePreview: '当前文件类型暂不支持在线预览，请点击下方按钮下载查看。',
  uploadedAt: '上传时间',
  charsCount: (n) => `${n} 字符`,
  linesCount: (n) => `${n} 行`,
  errEmptyFile: (name) => `「${name}」为空文件，无法上传`,
  errBlockedType: (name) => `「${name}」属于受限文件类型（SVG / 可执行文件），已拦截`,
  errFileTooLarge: (name, max) => `「${name}」超过单文件上限（${max}）`,
  errQuotaFiles: (max) => `当前会话最多支持 ${max} 个附件`,
  errQuotaBytes: (max) => `超过当前会话累计容量上限（${max}）`,
  errPartialUpload: (ok, failed) => `已上传 ${ok} 个文件，${failed} 个失败`,
  errDownloadFailed: '附件下载失败',
  errDeleteFailed: '删除附件失败',
};

const EN_COPY: AttachmentsCopy = {
  barLabel: 'Session persistent attachments',
  uploadBtn: 'Upload',
  uploading: (count) => `Uploading (${count})`,
  uploadHint: 'Click or drop files (Text / CSV / MD / JSON / Images, max 5 MB)',
  dropHint: 'Drop files to persist in this session',
  emptyHint: 'Drop or upload text / CSV / MD / JSON / images (≤ 5 MB) for cross-turn access',
  noSessionHint: 'Start a session to upload persistent attachments',
  quotaTooltip: (count, maxFiles, usedBytes, maxTotal, maxSingle) =>
    `${count}/${maxFiles} files · ${usedBytes} / ${maxTotal} used · Max ${maxSingle} per file`,
  quotaReached: 'Session attachment limit reached',
  redactedBadge: 'Redacted',
  redactedTooltip: 'Sensitive credentials were automatically redacted on the server before storage',
  redactedModalBanner:
    'Sensitive credentials detected in this text file were automatically redacted on the server.',
  previewHint: 'Click to preview or download',
  deleteTitle: 'Delete this session attachment?',
  deleteConfirm: 'Delete',
  deleteCancel: 'Cancel',
  deleteAria: (name) => `Delete attachment ${name}`,
  deletedToast: (name) => `Deleted "${name}"`,
  uploadedSingleToast: (name) => `Uploaded "${name}"`,
  uploadedBatchToast: (count) => `Uploaded ${count} attachments`,
  loadFailed: 'Failed to load session attachments',
  previewFailed: 'Failed to load attachment preview',
  retry: 'Retry',
  download: 'Download',
  downloading: 'Downloading...',
  copyText: 'Copy text',
  copied: 'Copied',
  copyFailed: 'Copy failed; please copy manually',
  wrapLines: 'Wrap lines',
  noWrap: 'No wrap',
  close: 'Close',
  deleteBtn: 'Delete',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  zoomReset: 'Reset zoom',
  noInlinePreview: 'Inline preview is unavailable for this file type. Download to view.',
  uploadedAt: 'Uploaded',
  charsCount: (n) => `${n} chars`,
  linesCount: (n) => `${n} lines`,
  errEmptyFile: (name) => `"${name}" is empty and cannot be uploaded`,
  errBlockedType: (name) => `"${name}" is a blocked file type (SVG / executable)`,
  errFileTooLarge: (name, max) => `"${name}" exceeds the ${max} per-file limit`,
  errQuotaFiles: (max) => `Session supports up to ${max} attachments`,
  errQuotaBytes: (max) => `Exceeds session total quota (${max})`,
  errPartialUpload: (ok, failed) => `Uploaded ${ok} file(s), ${failed} failed`,
  errDownloadFailed: 'Failed to download attachment',
  errDeleteFailed: 'Failed to delete attachment',
};

export interface SessionAttachmentsBarProps {
  /** 当前会话 UUID；未创建会话时传 null/undefined。 */
  sessionId?: string | null;
  /** 是否禁用上传与删除（例如只读态或任务执行中）。 */
  disabled?: boolean;
  /** 紧凑布局模式（默认 true，适配 Composer 上方停靠）。 */
  compact?: boolean;
  /** 无 sessionId 时是否隐藏整条附件栏（默认 true，避免空态 hero 冗余占位）。 */
  hideWhenNoSession?: boolean;
  /** 外部递增此值可主动刷新服务端附件列表。 */
  refreshToken?: number;
  /** 附件列表加载/上传/删除变更回调。 */
  onChange?: (
    items: SessionAttachmentMeta[],
    summary: SessionAttachmentListResponse,
  ) => void;
  /** 0 附件且无拖拽/错误时折叠为紧凑行内上传按钮，不独占整行框体。 */
  collapseWhenEmpty?: boolean;
  /** 0 附件且无拖拽/上传/错误时完全隐藏（由 Composer 底栏附件触发器承担入口）。 */
  hideWhenEmpty?: boolean;
  /** 自定义外层类名。 */
  className?: string;
}

function fileExtensionOf(filename: string): string {
  const clean = filename.trim().toLowerCase();
  const idx = clean.lastIndexOf('.');
  return idx > 0 && idx < clean.length - 1 ? clean.slice(idx) : '';
}

function renderAttachmentIcon(
  kind: SessionAttachmentKind,
  filename: string,
  mimeType: string,
  colors: {
    image: string;
    text: string;
    code: string;
    pdf: string;
    sheet: string;
    doc: string;
    fallback: string;
  },
): ReactNode {
  const ext = fileExtensionOf(filename);
  const mime = mimeType.toLowerCase();

  if (kind === 'image' || mime.startsWith('image/')) {
    return <FileImageOutlined style={{ color: colors.image }} aria-hidden />;
  }
  if (ext === '.md' || ext === '.markdown' || mime === 'text/markdown') {
    return <FileMarkdownOutlined style={{ color: colors.text }} aria-hidden />;
  }
  if (
    ext === '.csv' ||
    ext === '.tsv' ||
    ext === '.xls' ||
    ext === '.xlsx' ||
    mime.includes('spreadsheet') ||
    mime === 'text/csv'
  ) {
    return <FileExcelOutlined style={{ color: colors.sheet }} aria-hidden />;
  }
  if (ext === '.pdf' || mime === 'application/pdf') {
    return <FilePdfOutlined style={{ color: colors.pdf }} aria-hidden />;
  }
  if (ext === '.doc' || ext === '.docx' || mime.includes('wordprocessingml')) {
    return <FileWordOutlined style={{ color: colors.doc }} aria-hidden />;
  }
  if (
    ext === '.json' ||
    ext === '.jsonl' ||
    ext === '.ndjson' ||
    ext === '.yaml' ||
    ext === '.yml' ||
    ext === '.xml' ||
    ext === '.sql' ||
    ext === '.js' ||
    ext === '.ts' ||
    ext === '.py' ||
    ext === '.sh' ||
    mime === 'application/json'
  ) {
    return <CodeOutlined style={{ color: colors.code }} aria-hidden />;
  }
  if (kind === 'text') {
    return <FileTextOutlined style={{ color: colors.text }} aria-hidden />;
  }
  return <FileOutlined style={{ color: colors.fallback }} aria-hidden />;
}

function isCanceledErr(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; name?: unknown };
  return e.code === 'ERR_CANCELED' || e.name === 'AbortError';
}

export function SessionAttachmentsBar({
  sessionId,
  disabled = false,
  compact = true,
  hideWhenNoSession = true,
  collapseWhenEmpty = false,
  hideWhenEmpty = false,
  refreshToken = 0,
  onChange,
  className,
}: SessionAttachmentsBarProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;
  const { token } = theme.useToken();

  const activeSessionId = sessionId?.trim() || null;

  const [listData, setListData] = useState<SessionAttachmentListResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Preview Modal state
  const [previewMeta, setPreviewMeta] = useState<SessionAttachmentMeta | null>(
    null,
  );
  const [previewDetail, setPreviewDetail] =
    useState<SessionAttachmentDetail | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewReloadTick, setPreviewReloadTick] = useState(0);
  const [imageZoom, setImageZoom] = useState(100);
  const [wrapText, setWrapText] = useState(true);
  const [copiedText, setCopiedText] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const listReqSeqRef = useRef(0);
  const copiedTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const clearCopiedTimer = useCallback(() => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearCopiedTimer();
    };
  }, [clearCopiedTimer]);

  const items = listData?.items ?? [];
  const totalCount = listData?.totalCount ?? items.length;
  const totalBytes = listData?.totalBytes ?? 0;
  const maxFiles = listData?.maxFilesPerSession ?? SESSION_ATTACHMENT_MAX_FILES;
  const maxFileBytes =
    listData?.maxFileBytes ?? SESSION_ATTACHMENT_MAX_FILE_BYTES;
  const maxSessionTotalBytes =
    listData?.maxSessionTotalBytes ?? SESSION_ATTACHMENT_MAX_TOTAL_BYTES;
  const quotaFull = totalCount >= maxFiles;

  const fetchList = useCallback(
    async (sid: string, signal?: AbortSignal) => {
      const seq = ++listReqSeqRef.current;
      setLoading(true);
      setLoadError(null);
      try {
        const res = await listSessionAttachments(sid, signal);
        if (signal?.aborted || seq !== listReqSeqRef.current) return;
        setListData(res);
        onChangeRef.current?.(res.items, res);
      } catch (err) {
        if (signal?.aborted || isCanceledErr(err) || seq !== listReqSeqRef.current) {
          return;
        }
        setLoadError(getErrMsg(err, copy.loadFailed));
      } finally {
        if (!signal?.aborted && seq === listReqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [copy.loadFailed],
  );

  // 会话切换或外部 refreshToken 递增时刷新列表，并清掉上一个会话的状态。
  useEffect(() => {
    setLocalError(null);
    setDragActive(false);
    dragDepthRef.current = 0;

    if (!activeSessionId) {
      setListData(null);
      setLoadError(null);
      setLoading(false);
      setPreviewMeta(null);
      setPreviewDetail(null);
      return;
    }

    setPreviewMeta((prev) =>
      prev && prev.sessionId === activeSessionId ? prev : null,
    );
    const controller = new AbortController();
    void fetchList(activeSessionId, controller.signal);
    return () => controller.abort();
  }, [activeSessionId, refreshToken, fetchList]);

  // 打开预览弹窗时拉取附件详情（含脱敏文本或图片 dataUrl）。
  useEffect(() => {
    if (!previewMeta || !activeSessionId) {
      clearCopiedTimer();
      setCopiedText(false);
      setPreviewDetail(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }
    const controller = new AbortController();
    clearCopiedTimer();
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewDetail(null);
    setImageZoom(100);
    setCopiedText(false);

    void getSessionAttachmentDetail(
      activeSessionId,
      previewMeta.id,
      controller.signal,
    )
      .then((detail) => {
        if (controller.signal.aborted) return;
        setPreviewDetail(detail);
      })
      .catch((err) => {
        if (controller.signal.aborted || isCanceledErr(err)) return;
        setPreviewError(getErrMsg(err, copy.previewFailed));
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setPreviewLoading(false);
        }
      });

    return () => controller.abort();
  }, [previewMeta, activeSessionId, previewReloadTick, copy.previewFailed, clearCopiedTimer]);

  const handleUploadFiles = useCallback(
    async (fileList: FileList | File[] | null) => {
      if (!activeSessionId || disabled) return;
      const incoming = Array.from(fileList ?? []);
      if (incoming.length === 0) return;

      setLocalError(null);
      const validFiles: File[] = [];
      let projectedCount = totalCount;
      let projectedBytes = totalBytes;
      let firstValidationErr: string | null = null;

      for (const file of incoming) {
        if (file.size <= 0) {
          firstValidationErr ??= copy.errEmptyFile(file.name);
          continue;
        }
        if (isBlockedAttachmentFile(file)) {
          firstValidationErr ??= copy.errBlockedType(file.name);
          continue;
        }
        if (file.size > maxFileBytes) {
          firstValidationErr ??= copy.errFileTooLarge(
            file.name,
            formatAttachmentBytes(maxFileBytes),
          );
          continue;
        }
        if (projectedCount + 1 > maxFiles) {
          firstValidationErr ??= copy.errQuotaFiles(maxFiles);
          continue;
        }
        if (projectedBytes + file.size > maxSessionTotalBytes) {
          firstValidationErr ??= copy.errQuotaBytes(
            formatAttachmentBytes(maxSessionTotalBytes),
          );
          continue;
        }
        validFiles.push(file);
        projectedCount += 1;
        projectedBytes += file.size;
      }

      if (firstValidationErr) {
        setLocalError(firstValidationErr);
        if (validFiles.length === 0) return;
      }

      setUploadingCount((prev) => prev + validFiles.length);
      let succeeded = 0;
      let failed = 0;
      let lastSucceededName = '';

      try {
        for (const file of validFiles) {
          try {
            const uploaded = await uploadSessionAttachmentFile(
              activeSessionId,
              file,
            );
            succeeded += 1;
            lastSucceededName = uploaded.filename;
          } catch (err) {
            failed += 1;
            showApiError(err);
          } finally {
            setUploadingCount((prev) => Math.max(0, prev - 1));
          }
        }

        if (succeeded > 0) {
          await fetchList(activeSessionId);
          if (failed > 0) {
            message.warning(copy.errPartialUpload(succeeded, failed));
          } else if (succeeded === 1) {
            message.success(copy.uploadedSingleToast(lastSucceededName));
          } else {
            message.success(copy.uploadedBatchToast(succeeded));
          }
        }
      } finally {
        setUploadingCount((prev) => Math.max(0, prev));
      }
    },
    [
      activeSessionId,
      disabled,
      totalCount,
      totalBytes,
      maxFileBytes,
      maxFiles,
      maxSessionTotalBytes,
      copy,
      fetchList,
    ],
  );

  const handleDelete = useCallback(
    async (item: SessionAttachmentMeta) => {
      if (!activeSessionId || disabled) return;
      setDeletingId(item.id);
      setLocalError(null);
      try {
        await deleteSessionAttachment(activeSessionId, item.id);
        message.success(copy.deletedToast(item.filename));
        setPreviewMeta((prev) => (prev?.id === item.id ? null : prev));
        await fetchList(activeSessionId);
      } catch (err) {
        showApiError(err, copy.errDeleteFailed);
      } finally {
        setDeletingId((prev) => (prev === item.id ? null : prev));
      }
    },
    [activeSessionId, disabled, copy, fetchList],
  );

  const handleDownload = useCallback(
    async (item: SessionAttachmentMeta) => {
      if (!activeSessionId) return;
      setDownloadingId(item.id);
      try {
        await downloadSessionAttachment(
          activeSessionId,
          item.id,
          item.filename,
        );
      } catch (err) {
        showApiError(err, copy.errDownloadFailed);
      } finally {
        setDownloadingId((prev) => (prev === item.id ? null : prev));
      }
    },
    [activeSessionId, copy.errDownloadFailed],
  );

  const handleCopyText = useCallback(async () => {
    const content = previewDetail?.textContent;
    if (content == null) return;
    try {
      await navigator.clipboard.writeText(content);
      if (!mountedRef.current) return;
      clearCopiedTimer();
      setCopiedText(true);
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        if (mountedRef.current) {
          setCopiedText(false);
        }
      }, 1800);
    } catch {
      if (mountedRef.current) {
        message.warning(copy.copyFailed);
      }
    }
  }, [previewDetail?.textContent, copy.copyFailed, clearCopiedTimer]);

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!activeSessionId || disabled || quotaFull) return;
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current += 1;
    setDragActive(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!activeSessionId || disabled || quotaFull) return;
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!activeSessionId || disabled) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragActive(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setDragActive(false);
    if (!activeSessionId || disabled || quotaFull) return;
    const dropped = event.dataTransfer?.files;
    if (dropped && dropped.length > 0) {
      void handleUploadFiles(dropped);
    }
  };

  const handleChipKeyDown = (
    event: KeyboardEvent<HTMLSpanElement>,
    item: SessionAttachmentMeta,
  ) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setPreviewMeta(item);
    }
  };

  if (!activeSessionId) {
    if (hideWhenNoSession) return null;
    return (
      <div
        className={className}
        data-testid="session-attachments-bar-empty-session"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: compact ? '4px 10px' : '6px 12px',
          borderRadius: token.borderRadiusSM,
          border: `1px dashed ${token.colorBorderSecondary}`,
          background: token.colorFillAlter,
          color: token.colorTextTertiary,
          fontSize: 12,
        }}
      >
        <PaperClipOutlined aria-hidden />
        <span>{copy.noSessionHint}</span>
      </div>
    );
  }

  const iconColors = {
    image: token.colorPrimary,
    text: token.colorTextSecondary,
    code: token.colorInfoText,
    pdf: token.colorError,
    sheet: token.colorSuccess,
    doc: token.colorPrimary,
    fallback: token.colorTextTertiary,
  };

  const quotaRatio = maxFiles > 0 ? totalCount / maxFiles : 0;
  const quotaColor =
    quotaFull || totalBytes >= maxSessionTotalBytes
      ? token.colorErrorText
      : quotaRatio >= 0.8
        ? token.colorWarningText
        : token.colorTextTertiary;

  const isUploading = uploadingCount > 0;
  if (
    hideWhenEmpty &&
    items.length === 0 &&
    !dragActive &&
    !isUploading &&
    !loadError &&
    !localError
  ) {
    return null;
  }
  const isEmptyInline =
    collapseWhenEmpty &&
    items.length === 0 &&
    !dragActive &&
    !isUploading &&
    !loading &&
    !loadError &&
    !localError;
  const textLineCount =
    previewDetail?.textContent != null
      ? previewDetail.textContent.split(/\r\n|\r|\n/).length
      : 0;

  return (
    <div
      className={className}
      role="region"
      aria-label={copy.barLabel}
      data-testid="session-attachments-bar"
      data-empty-inline={isEmptyInline ? 'true' : 'false'}
      data-dnd-active={dragActive ? 'true' : undefined}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      style={
        isEmptyInline
          ? {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: 0,
              border: 'none',
              background: 'transparent',
              minWidth: 0,
            }
          : {
              display: 'flex',
              flexDirection: 'column',
              gap: compact ? 4 : 6,
              padding: compact ? '5px 8px' : '8px 12px',
              borderRadius: token.borderRadius,
              border: dragActive
                ? `1px dashed ${token.colorPrimary}`
                : `1px solid ${token.colorBorderSecondary}`,
              background: dragActive ? token.colorPrimaryBg : token.colorBgContainer,
              transitionProperty: 'background-color, border-color',
              transitionDuration: '150ms',
              width: '100%',
            }
      }
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        accept={SESSION_ATTACHMENT_ACCEPT}
        data-testid="session-attachments-file-input"
        onChange={(event) => {
          const files = event.target.files;
          void handleUploadFiles(files).finally(() => {
            event.target.value = '';
          });
        }}
      />

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 6,
          minHeight: 24,
        }}
      >
        <Tooltip title={quotaFull ? copy.quotaReached : copy.uploadHint}>
          <Button
            size="small"
            type={items.length === 0 ? 'dashed' : 'default'}
            icon={isUploading ? undefined : <UploadOutlined aria-hidden />}
            loading={isUploading}
            disabled={disabled || quotaFull}
            onClick={() => {
              setLocalError(null);
              fileInputRef.current?.click();
            }}
            data-testid="session-attachments-upload-btn"
            style={{
              height: 24,
              paddingInline: 8,
              fontSize: 12,
              lineHeight: '22px',
              display: 'inline-flex',
              alignItems: 'center',
            }}
          >
            {isUploading ? copy.uploading(uploadingCount) : copy.uploadBtn}
          </Button>
        </Tooltip>

        <Tooltip
          title={copy.quotaTooltip(
            totalCount,
            maxFiles,
            formatAttachmentBytes(totalBytes),
            formatAttachmentBytes(maxSessionTotalBytes),
            formatAttachmentBytes(maxFileBytes),
          )}
        >
          <span
            data-testid="session-attachments-quota"
            style={{
              fontSize: 11,
              fontVariantNumeric: 'tabular-nums',
              color: quotaColor,
              padding: '1px 6px',
              borderRadius: token.borderRadiusXS,
              background: token.colorFillAlter,
              border: `1px solid ${token.colorBorderSecondary}`,
              userSelect: 'none',
            }}
          >
            {totalCount}/{maxFiles}
          </span>
        </Tooltip>

        {dragActive ? (
          <Text
            style={{
              fontSize: 12,
              color: token.colorPrimaryText,
              fontWeight: 500,
            }}
          >
            {copy.dropHint}
          </Text>
        ) : loading && items.length === 0 ? (
          <Spin size="small" />
        ) : loadError && items.length === 0 ? (
          <span
            data-testid="session-attachments-load-error"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              color: token.colorErrorText,
            }}
          >
            <span>{loadError}</span>
            <Button
              size="small"
              type="link"
              icon={<ReloadOutlined aria-hidden />}
              onClick={() => void fetchList(activeSessionId)}
              style={{ padding: 0, height: 20, fontSize: 12 }}
            >
              {copy.retry}
            </Button>
          </span>
        ) : items.length === 0 ? (
          isEmptyInline ? null : (
            <Text
              type="secondary"
              style={{ fontSize: 12, lineHeight: '20px' }}
              data-testid="session-attachments-empty"
            >
              {copy.emptyHint}
            </Text>
          )
        ) : (
          items.map((item) => {
            const isDeleting = deletingId === item.id;
            return (
              <span
                key={item.id}
                role="button"
                tabIndex={0}
                onClick={() => setPreviewMeta(item)}
                onKeyDown={(event) => handleChipKeyDown(event, item)}
                data-testid={`session-attachment-chip-${item.id}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  maxWidth: 280,
                  height: 24,
                  padding: '0 6px 0 8px',
                  borderRadius: token.borderRadiusSM,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  background: token.colorFillAlter,
                  color: token.colorText,
                  fontSize: 12,
                  lineHeight: 1,
                  cursor: 'pointer',
                  opacity: isDeleting ? 0.55 : 1,
                  transitionProperty: 'background-color, border-color, opacity',
                  transitionDuration: '120ms',
                }}
              >
                {renderAttachmentIcon(
                  item.kind,
                  item.filename,
                  item.mimeType,
                  iconColors,
                )}
                <Tooltip
                  title={
                    <div>
                      <div style={{ fontWeight: 500 }}>{item.filename}</div>
                      <div style={{ fontSize: 11, opacity: 0.85 }}>
                        {item.mimeType} · {formatAttachmentBytes(item.sizeBytes)}
                      </div>
                      <div style={{ fontSize: 11, opacity: 0.75 }}>
                        {copy.uploadedAt}: {formatDateTime(item.createdAt)} ·{' '}
                        {copy.previewHint}
                      </div>
                    </div>
                  }
                >
                  <span
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      maxWidth: 140,
                    }}
                  >
                    {item.filename}
                  </span>
                </Tooltip>
                <span
                  style={{
                    fontSize: 11,
                    color: token.colorTextTertiary,
                    fontVariantNumeric: 'tabular-nums',
                    flexShrink: 0,
                  }}
                >
                  {formatAttachmentBytes(item.sizeBytes)}
                </span>
                <AttachmentWeightChip
                  name={item.filename}
                  bytesOrText={item.sizeBytes}
                  mimeType={item.mimeType}
                  compact
                  disabled={disabled}
                  dataTestId={`session-attachment-weight-${item.id}`}
                />
                {item.redacted ? (
                  <Tooltip title={copy.redactedTooltip}>
                    <Tag
                      color="gold"
                      icon={<SafetyCertificateOutlined aria-hidden />}
                      style={{
                        marginInlineEnd: 0,
                        paddingInline: 5,
                        fontSize: 11,
                        lineHeight: '18px',
                        height: 20,
                        display: 'inline-flex',
                        alignItems: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {copy.redactedBadge}
                    </Tag>
                  </Tooltip>
                ) : null}
                {!disabled ? (
                  <Popconfirm
                    title={copy.deleteTitle}
                    okText={copy.deleteConfirm}
                    cancelText={copy.deleteCancel}
                    okButtonProps={{ danger: true, loading: isDeleting }}
                    onConfirm={(event) => {
                      event?.stopPropagation();
                      void handleDelete(item);
                    }}
                    onCancel={(event) => event?.stopPropagation()}
                  >
                    <Button
                      type="text"
                      size="small"
                      aria-label={copy.deleteAria(item.filename)}
                      icon={<CloseOutlined style={{ fontSize: 10 }} aria-hidden />}
                      loading={isDeleting}
                      onClick={(event) => event.stopPropagation()}
                      data-testid={`session-attachment-delete-${item.id}`}
                      style={{
                        width: 18,
                        height: 18,
                        minWidth: 18,
                        padding: 0,
                        color: token.colorTextTertiary,
                      }}
                    />
                  </Popconfirm>
                ) : null}
              </span>
            );
          })
        )}
      </div>

      {localError ? (
        <div
          role="alert"
          data-testid="session-attachments-local-error"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            fontSize: 12,
            color: token.colorErrorText,
          }}
        >
          <span>{localError}</span>
          <Button
            type="text"
            size="small"
            icon={<CloseOutlined style={{ fontSize: 10 }} aria-hidden />}
            onClick={() => setLocalError(null)}
            style={{ width: 18, height: 18, minWidth: 18, padding: 0 }}
          />
        </div>
      ) : null}

      <Modal
        open={previewMeta !== null}
        onCancel={() => setPreviewMeta(null)}
        destroyOnHidden
        width={previewMeta?.kind === 'image' ? 760 : 720}
        title={
          previewMeta ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                minWidth: 0,
                paddingRight: 24,
              }}
            >
              {renderAttachmentIcon(
                previewMeta.kind,
                previewMeta.filename,
                previewMeta.mimeType,
                iconColors,
              )}
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={previewMeta.filename}
              >
                {previewMeta.filename}
              </span>
              {previewMeta.redacted ? (
                <Tag
                  color="gold"
                  icon={<SafetyCertificateOutlined aria-hidden />}
                  style={{ marginInlineEnd: 0, flexShrink: 0 }}
                >
                  {copy.redactedBadge}
                </Tag>
              ) : null}
            </div>
          ) : null
        }
        footer={
          previewMeta ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <div>
                {!disabled ? (
                  <Popconfirm
                    title={copy.deleteTitle}
                    okText={copy.deleteConfirm}
                    cancelText={copy.deleteCancel}
                    okButtonProps={{
                      danger: true,
                      loading: deletingId === previewMeta.id,
                    }}
                    onConfirm={() => void handleDelete(previewMeta)}
                  >
                    <Button
                      danger
                      icon={<DeleteOutlined aria-hidden />}
                      loading={deletingId === previewMeta.id}
                      data-testid="session-attachment-modal-delete"
                    >
                      {copy.deleteBtn}
                    </Button>
                  </Popconfirm>
                ) : null}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {previewDetail?.textContent != null ? (
                  <Button
                    icon={
                      copiedText ? (
                        <CheckOutlined aria-hidden />
                      ) : (
                        <CopyOutlined aria-hidden />
                      )
                    }
                    onClick={() => void handleCopyText()}
                  >
                    {copiedText ? copy.copied : copy.copyText}
                  </Button>
                ) : null}
                <Button
                  type="primary"
                  icon={<DownloadOutlined aria-hidden />}
                  loading={downloadingId === previewMeta.id}
                  onClick={() => void handleDownload(previewMeta)}
                  data-testid="session-attachment-modal-download"
                >
                  {downloadingId === previewMeta.id
                    ? copy.downloading
                    : copy.download}
                </Button>
                <Button onClick={() => setPreviewMeta(null)}>
                  {copy.close}
                </Button>
              </div>
            </div>
          ) : null
        }
      >
        {previewMeta ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: '4px 12px',
                fontSize: 12,
                color: token.colorTextSecondary,
                padding: '6px 10px',
                borderRadius: token.borderRadiusSM,
                background: token.colorFillAlter,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <span>{previewMeta.mimeType}</span>
              <span>·</span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                {formatAttachmentBytes(previewMeta.sizeBytes)}
              </span>
              {previewMeta.hasText && previewMeta.charCount > 0 ? (
                <>
                  <span>·</span>
                  <span>{copy.charsCount(previewMeta.charCount)}</span>
                </>
              ) : null}
              <span>·</span>
              <span>
                {copy.uploadedAt}: {formatDateTime(previewMeta.createdAt)}
              </span>
              {previewMeta.sha256 ? (
                <>
                  <span>·</span>
                  <span style={{ fontFamily: 'monospace' }}>
                    sha256:{previewMeta.sha256.slice(0, 10)}
                  </span>
                </>
              ) : null}
            </div>

            {previewMeta.redacted ? (
              <Alert
                type="warning"
                showIcon
                title={copy.redactedModalBanner}
              />
            ) : null}

            {previewLoading ? (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'center',
                  alignItems: 'center',
                  minHeight: 200,
                }}
              >
                <Spin />
              </div>
            ) : previewError ? (
              <Alert
                type="error"
                showIcon
                title={previewError}
                action={
                  <Button
                    size="small"
                    icon={<ReloadOutlined aria-hidden />}
                    onClick={() => setPreviewReloadTick((n) => n + 1)}
                  >
                    {copy.retry}
                  </Button>
                }
              />
            ) : previewDetail?.kind === 'image' && previewDetail.dataUrl ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'flex-end',
                    gap: 6,
                  }}
                >
                  <Tooltip title={copy.zoomOut}>
                    <Button
                      size="small"
                      icon={<ZoomOutOutlined aria-hidden />}
                      disabled={imageZoom <= IMAGE_ZOOM_MIN}
                      onClick={() =>
                        setImageZoom((z) =>
                          Math.max(IMAGE_ZOOM_MIN, z - IMAGE_ZOOM_STEP),
                        )
                      }
                      aria-label={copy.zoomOut}
                    />
                  </Tooltip>
                  <span
                    data-testid="session-attachment-zoom-level"
                    style={{
                      minWidth: 42,
                      textAlign: 'center',
                      fontSize: 12,
                      fontVariantNumeric: 'tabular-nums',
                      color: token.colorTextSecondary,
                    }}
                  >
                    {imageZoom}%
                  </span>
                  <Tooltip title={copy.zoomIn}>
                    <Button
                      size="small"
                      icon={<ZoomInOutlined aria-hidden />}
                      disabled={imageZoom >= IMAGE_ZOOM_MAX}
                      onClick={() =>
                        setImageZoom((z) =>
                          Math.min(IMAGE_ZOOM_MAX, z + IMAGE_ZOOM_STEP),
                        )
                      }
                      aria-label={copy.zoomIn}
                    />
                  </Tooltip>
                  <Tooltip title={copy.zoomReset}>
                    <Button
                      size="small"
                      icon={<CompressOutlined aria-hidden />}
                      disabled={imageZoom === 100}
                      onClick={() => setImageZoom(100)}
                      aria-label={copy.zoomReset}
                    />
                  </Tooltip>
                </div>
                <div
                  style={{
                    maxHeight: '56vh',
                    overflow: 'auto',
                    display: 'flex',
                    justifyContent: imageZoom > 100 ? 'flex-start' : 'center',
                    alignItems: imageZoom > 100 ? 'flex-start' : 'center',
                    padding: 12,
                    borderRadius: token.borderRadius,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    background: token.colorFillAlter,
                  }}
                >
                  <img
                    src={previewDetail.dataUrl}
                    alt={previewDetail.filename}
                    onClick={() =>
                      setImageZoom((z) => (z === 100 ? 150 : 100))
                    }
                    style={{
                      display: 'block',
                      maxWidth: imageZoom <= 100 ? `${imageZoom}%` : 'none',
                      width: imageZoom > 100 ? `${imageZoom}%` : 'auto',
                      maxHeight: imageZoom <= 100 ? '50vh' : 'none',
                      borderRadius: token.borderRadiusSM,
                      cursor: imageZoom === 100 ? 'zoom-in' : 'zoom-out',
                      objectFit: 'contain',
                    }}
                  />
                </div>
              </div>
            ) : previewDetail?.textContent != null ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 12,
                    color: token.colorTextSecondary,
                  }}
                >
                  <span>
                    {copy.linesCount(textLineCount)} ·{' '}
                    {copy.charsCount(previewDetail.textContent.length)}
                  </span>
                  <Button
                    size="small"
                    type="text"
                    onClick={() => setWrapText((v) => !v)}
                  >
                    {wrapText ? copy.noWrap : copy.wrapLines}
                  </Button>
                </div>
                <pre
                  data-testid="session-attachment-text-preview"
                  style={{
                    margin: 0,
                    padding: 12,
                    maxHeight: '55vh',
                    overflow: 'auto',
                    borderRadius: token.borderRadius,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    background: token.colorFillAlter,
                    color: token.colorText,
                    fontSize: 12,
                    lineHeight: 1.55,
                    fontFamily:
                      'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                    whiteSpace: wrapText ? 'pre-wrap' : 'pre',
                    wordBreak: wrapText ? 'break-word' : 'normal',
                  }}
                >
                  {previewDetail.textContent}
                </pre>
              </div>
            ) : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={copy.noInlinePreview}
                style={{ paddingBlock: 24 }}
              />
            )}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

export default SessionAttachmentsBar;
