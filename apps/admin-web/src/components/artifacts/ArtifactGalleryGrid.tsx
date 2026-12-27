// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1555 > 900、ArtifactGalleryGrid@L1377 函数体 438 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * FEAT-ARTIFACT-GALLERY：企业级跨会话与任务交付物可视化画廊组件。
 *
 * 可直接嵌入产物中心（ArtifactRow）或工作台数字员工会话（WorkbenchArtifact）：
 *  - 顶部类型分组胶囊 + 关键字即时搜索 + 「卡片网格 / 紧凑列表」切换；
 *  - 文件类型视觉头徽标、大小格式化、来源徽标、创建时间与悬停微抬起（零 transition: all）；
 *  - 一键内联大窗富预览 Modal（← / → 键盘切换上下项，Esc 关闭），全面复用 ArtifactRichViewer；
 *  - 内置中英双语（零未注册全局 i18n key）、AntD 6 亮/暗双主题、移动端单列与 prefers-reduced-motion。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import {
  Alert,
  Button,
  Empty,
  Input,
  Modal,
  Segmented,
  Skeleton,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { GlobalToken } from 'antd/es/theme/interface';
import {
  AppstoreOutlined,
  BarsOutlined,
  CheckOutlined,
  CodeOutlined,
  CopyOutlined,
  DeploymentUnitOutlined,
  DiffOutlined,
  DownloadOutlined,
  EyeOutlined,
  FileExcelOutlined,
  FileImageOutlined,
  FileMarkdownOutlined,
  FileOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  FileZipOutlined,
  GlobalOutlined,
  LeftOutlined,
  RightOutlined,
  RobotOutlined,
  SearchOutlined,
  TableOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { artifactsApi } from '../../api/artifacts';
import { useIsMobile } from '../../hooks/useIsMobile';
import { parseArtifactUrl } from '../../pages/workbench/format';
import { FONT_STACKS } from '../../theme/tokens';
import { artifactExtension } from '../../utils/artifactLibrary';
import { formatArtifactSize } from '../../utils/artifactSize';
import { copyText } from '../../utils/clipboard';
import { getErrMsg, showApiError } from '../../utils/error';
import { formatDateTime, formatRelativeTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import ArtifactRichViewer from '../rich-preview/ArtifactRichViewer';
import { detectArtifactFormat } from '../rich-preview/artifact-format.util';

const { Text } = Typography;

export type ArtifactGallerySourceType = 'execution' | 'session';

export type ArtifactGalleryCategory =
  | 'all'
  | 'table'
  | 'report'
  | 'code'
  | 'image'
  | 'other';

export type ArtifactGalleryViewMode = 'grid' | 'list';

export interface ArtifactGalleryPreviewData {
  name?: string | null;
  mimeType?: string | null;
  kind?: 'text' | 'image' | 'binary' | null;
  content?: string | null;
  imageUrl?: string | null;
  size?: number;
  truncated?: boolean;
}

export interface ArtifactGalleryItem {
  /** 唯一标识（直接兼容 ArtifactRow.id 与 WorkbenchArtifact.id） */
  id: string;
  /** 文件名或相对路径 */
  name: string;
  /** 字节大小 */
  size: number;
  /** 可选 MIME 类型 */
  mimeType?: string | null;
  /** 可选完整展示/复制路径（省略时使用 name） */
  path?: string | null;
  /** 创建时间（ISO 字符串或 Date） */
  createdAt?: string | Date | null;
  /** 来源分类：任务执行 / 数字员工会话 */
  sourceType?: ArtifactGallerySourceType;
  /** 来源名称（如任务名或会话标题） */
  sourceLabel?: string | null;
  /** 来源次级标签（如应用名或数字员工名） */
  sourceSubLabel?: string | null;
  /** 关联任务执行 ID（用于内置预览/下载 API） */
  executionId?: string | null;
  /** 关联任务 ID */
  taskId?: string | null;
  /** 关联应用 ID */
  applicationId?: string | null;
  /** 关联数字员工会话 ID */
  sessionId?: string | null;
  /** 文件校验摘要 */
  sha256?: string | null;
  /** 工作台产物下载链接 */
  downloadUrl?: string | null;
  /** 工作台产物预览链接 */
  previewUrl?: string | null;
  /** 可选直接内联文本预览正文 */
  inlineContent?: string | null;
  /** 可选直接内联图片地址 */
  inlineImageUrl?: string | null;
  /** 可选预览分类提示 */
  kind?: 'text' | 'image' | 'binary' | null;
}

export interface ArtifactGalleryGridProps {
  /** 交付物列表（直接兼容 ArtifactRow[] 与 WorkbenchArtifact[]） */
  items: ArtifactGalleryItem[];
  /** 加载中状态 */
  loading?: boolean;
  /** 缺省来源类型（嵌入工作台可传 'session'，默认 'execution'） */
  defaultSourceType?: ArtifactGallerySourceType;
  /** 可选任务 ID → 名称映射 */
  taskNameMap?: Record<string, string>;
  /** 可选应用 ID → 名称映射 */
  appNameMap?: Record<string, string>;
  /** 初始视图模式（默认 'grid'） */
  defaultViewMode?: ArtifactGalleryViewMode;
  /** 初始类型分组（默认 'all'） */
  defaultCategory?: ArtifactGalleryCategory;
  /** 自定义预览加载器；省略时自动调用既有 artifactsApi */
  onLoadPreview?: (
    item: ArtifactGalleryItem,
    signal: AbortSignal,
  ) => Promise<ArtifactGalleryPreviewData>;
  /** 自定义下载回调；省略时自动调用 artifactsApi.downloadArtifact */
  onDownload?: (item: ArtifactGalleryItem) => void | Promise<void>;
  /** 自定义复制路径文本生成函数（默认 item.path ?? item.name） */
  getCopyPath?: (item: ArtifactGalleryItem) => string;
  /** 点击来源徽标时的可选回调 */
  onSourceClick?: (item: ArtifactGalleryItem) => void;
  /** 无数据时的自定义空态文案 */
  emptyDescription?: string;
  /** 隐藏内部「卡片网格 / 紧凑列表」切换（外层页面已提供 Table / Gallery 切换时使用） */
  hideViewToggle?: boolean;
  /** 隐藏内部关键字搜索框（外层已有服务端搜索筛选栏时避免重复搜索框） */
  hideSearch?: boolean;
  /** 外部筛选变化令牌：变化时重置内部类型分组与关键字筛选，避免旧分组遮挡新过滤结果 */
  filterResetKey?: string | number;
  /** 容器自定义 className */
  className?: string;
  /** 容器自定义样式 */
  style?: CSSProperties;
}

const MESSAGES = {
  catAll: { zh: '全部', en: 'All' },
  catTable: { zh: '表格 CSV·JSON', en: 'Tables CSV·JSON' },
  catReport: { zh: '报告 Markdown·HTML', en: 'Reports Markdown·HTML' },
  catCode: { zh: '代码与 Diff', en: 'Code & Diff' },
  catImage: { zh: '图片', en: 'Images' },
  catOther: { zh: '其他', en: 'Other' },
  searchPlaceholder: {
    zh: '搜索文件名、路径、来源或类型…',
    en: 'Search filename, path, source, or type…',
  },
  viewGrid: { zh: '卡片网格', en: 'Card Grid' },
  viewList: { zh: '紧凑列表', en: 'Compact List' },
  sourceExecution: { zh: '任务执行', en: 'Task Execution' },
  sourceSession: { zh: '数字员工会话', en: 'Agent Session' },
  preview: { zh: '在线预览', en: 'Preview' },
  download: { zh: '下载', en: 'Download' },
  copyPath: { zh: '复制路径', en: 'Copy Path' },
  copied: { zh: '已复制', en: 'Copied' },
  copySuccess: { zh: '路径已复制到剪贴板', en: 'Path copied to clipboard' },
  copyFail: { zh: '复制失败，请手动复制', en: 'Copy failed, please copy manually' },
  downloadSuccess: { zh: '已开始下载交付物', en: 'Artifact download started' },
  downloadFail: { zh: '下载交付物失败', en: 'Failed to download artifact' },
  downloadUnavailable: { zh: '当前交付物未提供下载入口', en: 'Download is unavailable for this artifact' },
  emptyAll: { zh: '暂无可展示的交付物', en: 'No deliverables available yet' },
  emptyFiltered: { zh: '没有匹配当前筛选条件的交付物', en: 'No deliverables match the current filters' },
  resetFilters: { zh: '重置筛选', en: 'Reset Filters' },
  summaryTotal: { zh: '共 {{total}} 项交付物', en: '{{total}} deliverables' },
  summaryFiltered: { zh: '显示 {{shown}} / {{total}} 项交付物', en: 'Showing {{shown}} of {{total}} deliverables' },
  prevItem: { zh: '上一个', en: 'Previous' },
  nextItem: { zh: '下一个', en: 'Next' },
  close: { zh: '关闭', en: 'Close' },
  retry: { zh: '重试', en: 'Retry' },
  shortcutHint: { zh: '← / → 切换 · Esc 关闭', en: '← / → Switch · Esc Close' },
  previewLoading: { zh: '正在加载交付物预览…', en: 'Loading artifact preview…' },
  previewLoadFailed: { zh: '加载交付物预览失败', en: 'Failed to load artifact preview' },
  previewUnavailable: {
    zh: '缺少执行上下文或预览地址，无法加载在线预览',
    en: 'Missing execution context or preview URL for inline preview',
  },
  unknownTime: { zh: '时间未知', en: 'Unknown time' },
} as const;

type GalleryMsgKey = keyof typeof MESSAGES;

function pickMsg(
  isZh: boolean,
  key: GalleryMsgKey,
  vars?: Record<string, string | number>,
): string {
  const raw = isZh ? MESSAGES[key].zh : MESSAGES[key].en;
  if (!vars) return raw;
  return raw.replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
    vars[k] !== undefined ? String(vars[k]) : `{{${k}}}`,
  );
}

const GALLERY_STYLES = `
.acf-agg-root {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.acf-agg-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 12px;
}
.acf-agg-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.acf-agg-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid var(--acf-agg-border);
  background: var(--acf-agg-pill-bg);
  color: var(--acf-agg-text-secondary);
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
  user-select: none;
  transition-property: background-color, border-color, color;
  transition-duration: 150ms;
  transition-timing-function: ease;
}
.acf-agg-pill:hover {
  border-color: var(--acf-agg-hover-border);
  color: var(--acf-agg-text);
}
.acf-agg-pill:focus-visible {
  outline: 2px solid var(--acf-agg-focus-ring);
  outline-offset: 2px;
}
.acf-agg-pill[data-active="true"] {
  background: var(--acf-agg-active-bg);
  border-color: var(--acf-agg-active-border);
  color: var(--acf-agg-primary);
  font-weight: 600;
}
.acf-agg-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.acf-agg-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(268px, 1fr));
  gap: 14px;
}
.acf-agg-card {
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  border: 1px solid var(--acf-agg-border);
  background: var(--acf-agg-card-bg);
  overflow: hidden;
  cursor: pointer;
  transition-property: transform, box-shadow, border-color, background-color;
  transition-duration: 180ms;
  transition-timing-function: cubic-bezier(0.2, 0, 0, 1);
}
.acf-agg-card:hover {
  transform: translateY(-2px);
  box-shadow: var(--acf-agg-card-hover-shadow);
  border-color: var(--acf-agg-hover-border);
}
.acf-agg-card:focus-visible {
  outline: 2px solid var(--acf-agg-focus-ring);
  outline-offset: 2px;
}
.acf-agg-name {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-all;
}
.acf-agg-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  cursor: pointer;
  transition-property: background-color, border-color;
  transition-duration: 150ms;
  transition-timing-function: ease;
}
.acf-agg-row:hover {
  background: var(--acf-agg-row-hover);
}
.acf-agg-row:focus-visible {
  outline: 2px solid var(--acf-agg-focus-ring);
  outline-offset: -2px;
}
@media (max-width: 768px) {
  .acf-agg-grid {
    grid-template-columns: 1fr;
    gap: 10px;
  }
  .acf-agg-controls {
    width: 100%;
  }
  .acf-agg-row {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
    padding: 10px 12px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .acf-agg-card,
  .acf-agg-row,
  .acf-agg-pill {
    transition-duration: 0.01ms !important;
  }
  .acf-agg-card:hover {
    transform: none !important;
  }
}
`;

const TABLE_EXTS = new Set(['csv', 'tsv', 'tab', 'json', 'jsonl', 'ndjson', 'xlsx', 'xls', 'ods', 'parquet']);
const REPORT_EXTS = new Set(['md', 'markdown', 'mdx', 'html', 'htm', 'xhtml', 'pdf', 'doc', 'docx', 'rtf']);
const CODE_EXTS = new Set([
  'diff', 'patch', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'java',
  'kt', 'c', 'cc', 'cpp', 'h', 'hpp', 'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'sql',
  'yaml', 'yml', 'toml', 'xml', 'css', 'scss', 'less', 'ini', 'env', 'log', 'conf',
]);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'svg']);
const RASTER_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif']);
const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'bz2', 'xz']);

const CATEGORY_ORDER: readonly { key: ArtifactGalleryCategory; msgKey: GalleryMsgKey }[] = [
  { key: 'all', msgKey: 'catAll' },
  { key: 'table', msgKey: 'catTable' },
  { key: 'report', msgKey: 'catReport' },
  { key: 'code', msgKey: 'catCode' },
  { key: 'image', msgKey: 'catImage' },
  { key: 'other', msgKey: 'catOther' },
];

function normalizeMime(mime?: string | null): string {
  return (mime ?? '').split(';')[0].trim().toLowerCase();
}

function classifyItem(item: ArtifactGalleryItem): Exclude<ArtifactGalleryCategory, 'all'> {
  const ext = artifactExtension(item.name);
  const mime = normalizeMime(item.mimeType);

  if (IMAGE_EXTS.has(ext) || mime.startsWith('image/') || item.kind === 'image') return 'image';
  if (TABLE_EXTS.has(ext) || /csv|tsv|tab-separated|json|spreadsheet|excel/.test(mime)) return 'table';
  if (REPORT_EXTS.has(ext) || /markdown|html|pdf|wordprocessing/.test(mime)) return 'report';
  if (CODE_EXTS.has(ext) || /diff|patch|javascript|typescript|python|sql|yaml|xml/.test(mime)) return 'code';

  if (item.inlineContent) {
    const fmt = detectArtifactFormat({
      name: item.name,
      mimeType: item.mimeType,
      kind: item.kind,
      content: item.inlineContent,
    });
    if (fmt === 'csv' || fmt === 'tsv' || fmt === 'json') return 'table';
    if (fmt === 'markdown' || fmt === 'html') return 'report';
    if (fmt === 'diff') return 'code';
    if (fmt === 'image' || fmt === 'svg') return 'image';
  }
  return 'other';
}

function isRasterImageItem(item: ArtifactGalleryItem): boolean {
  const ext = artifactExtension(item.name);
  const mime = normalizeMime(item.mimeType);
  if (ext === 'svg' || mime === 'image/svg+xml') return false;
  return RASTER_IMAGE_EXTS.has(ext) || mime.startsWith('image/') || item.kind === 'image';
}

interface VisualSpec {
  badge: string;
  fg: string;
  bg: string;
  border: string;
  tagColor: string;
  icon: ReactNode;
}

function resolveVisual(item: ArtifactGalleryItem, token: GlobalToken): VisualSpec {
  const ext = artifactExtension(item.name);
  const mime = normalizeMime(item.mimeType);
  const cat = classifyItem(item);

  if (cat === 'image') {
    const badge = ext ? ext.slice(0, 4).toUpperCase() : 'IMG';
    return {
      badge,
      fg: token.geekblue6,
      bg: token.geekblue1,
      border: token.geekblue3,
      tagColor: 'geekblue',
      icon: <FileImageOutlined />,
    };
  }
  if (ext === 'json' || ext === 'jsonl' || ext === 'ndjson' || mime.includes('json')) {
    return {
      badge: ext === 'jsonl' || ext === 'ndjson' ? 'JSONL' : 'JSON',
      fg: token.gold6,
      bg: token.gold1,
      border: token.gold3,
      tagColor: 'gold',
      icon: <CodeOutlined />,
    };
  }
  if (cat === 'table') {
    const isExcel = ext === 'xlsx' || ext === 'xls' || ext === 'ods';
    return {
      badge: ext ? ext.slice(0, 4).toUpperCase() : 'CSV',
      fg: token.green6,
      bg: token.green1,
      border: token.green3,
      tagColor: 'green',
      icon: isExcel ? <FileExcelOutlined /> : <TableOutlined />,
    };
  }
  if (ext === 'html' || ext === 'htm' || ext === 'xhtml' || mime.includes('html')) {
    return {
      badge: 'HTML',
      fg: token.cyan6,
      bg: token.cyan1,
      border: token.cyan3,
      tagColor: 'cyan',
      icon: <GlobalOutlined />,
    };
  }
  if (ext === 'pdf' || mime === 'application/pdf') {
    return {
      badge: 'PDF',
      fg: token.volcano6,
      bg: token.volcano1,
      border: token.volcano3,
      tagColor: 'volcano',
      icon: <FilePdfOutlined />,
    };
  }
  if (cat === 'report') {
    return {
      badge: ext === 'md' || ext === 'markdown' || ext === 'mdx' || !ext ? 'MD' : ext.slice(0, 4).toUpperCase(),
      fg: token.blue6,
      bg: token.blue1,
      border: token.blue3,
      tagColor: 'blue',
      icon: <FileMarkdownOutlined />,
    };
  }
  if (ext === 'diff' || ext === 'patch' || /diff|patch/.test(mime)) {
    return {
      badge: 'DIFF',
      fg: token.purple6,
      bg: token.purple1,
      border: token.purple3,
      tagColor: 'purple',
      icon: <DiffOutlined />,
    };
  }
  if (cat === 'code') {
    return {
      badge: ext ? ext.slice(0, 4).toUpperCase() : 'CODE',
      fg: token.purple6,
      bg: token.purple1,
      border: token.purple3,
      tagColor: 'purple',
      icon: <CodeOutlined />,
    };
  }
  if (ARCHIVE_EXTS.has(ext)) {
    return {
      badge: ext.slice(0, 4).toUpperCase(),
      fg: token.colorTextSecondary,
      bg: token.colorFillQuaternary,
      border: token.colorBorderSecondary,
      tagColor: 'default',
      icon: <FileZipOutlined />,
    };
  }
  return {
    badge: ext && /^[a-z0-9]{1,5}$/.test(ext) ? ext.toUpperCase() : 'FILE',
    fg: token.colorTextSecondary,
    bg: token.colorFillQuaternary,
    border: token.colorBorderSecondary,
    tagColor: 'default',
    icon: ext === 'txt' ? <FileTextOutlined /> : <FileOutlined />,
  };
}

function splitNameAndDir(name: string): { fileName: string; dirPath: string | null } {
  const idx = name.lastIndexOf('/');
  if (idx <= 0) return { fileName: name, dirPath: null };
  return { fileName: name.slice(idx + 1), dirPath: name.slice(0, idx) };
}

function resolveBackendTarget(item: ArtifactGalleryItem): { execId: string; name: string } | null {
  if (item.executionId) {
    return { execId: item.executionId, name: item.name };
  }
  return parseArtifactUrl(item);
}

interface ResolvedSource {
  type: ArtifactGallerySourceType;
  label: string | null;
  subLabel: string | null;
}

function resolveSourceInfo(
  item: ArtifactGalleryItem,
  defaultSourceType: ArtifactGallerySourceType,
  taskNameMap?: Record<string, string>,
  appNameMap?: Record<string, string>,
): ResolvedSource {
  const type: ArtifactGallerySourceType =
    item.sourceType ?? (item.sessionId ? 'session' : defaultSourceType);
  const label =
    item.sourceLabel ??
    (item.taskId ? taskNameMap?.[item.taskId] ?? item.taskId : null) ??
    (item.sessionId ? `#${item.sessionId.slice(0, 8)}` : null) ??
    (item.executionId ? `#${item.executionId.slice(0, 8)}` : null);
  const subLabel =
    item.sourceSubLabel ??
    (item.applicationId ? appNameMap?.[item.applicationId] ?? item.applicationId : null);
  return { type, label, subLabel };
}

type PreviewLoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: ArtifactGalleryPreviewData }
  | { status: 'error'; error: string };

function useGalleryPreview(
  activeItem: ArtifactGalleryItem | null,
  isZh: boolean,
  onLoadPreview?: ArtifactGalleryGridProps['onLoadPreview'],
) {
  const [state, setState] = useState<PreviewLoadState>({ status: 'idle' });
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    if (!activeItem) {
      setState({ status: 'idle' });
      return;
    }

    const controller = new AbortController();
    let ownedObjectUrl: string | null = null;
    setState({ status: 'loading' });

    void (async () => {
      try {
        if (onLoadPreview) {
          const data = await onLoadPreview(activeItem, controller.signal);
          if (!controller.signal.aborted) setState({ status: 'ready', data });
          return;
        }
        if (activeItem.inlineContent != null || activeItem.inlineImageUrl) {
          setState({
            status: 'ready',
            data: {
              name: activeItem.name,
              mimeType: activeItem.mimeType,
              kind: activeItem.kind ?? (activeItem.inlineImageUrl ? 'image' : 'text'),
              content: activeItem.inlineContent ?? null,
              imageUrl: activeItem.inlineImageUrl ?? null,
              size: activeItem.size,
              truncated: false,
            },
          });
          return;
        }
        const target = resolveBackendTarget(activeItem);
        if (!target) {
          setState({ status: 'error', error: pickMsg(isZh, 'previewUnavailable') });
          return;
        }
        if (isRasterImageItem(activeItem)) {
          const blob = await artifactsApi.fetchBlob(target.execId, target.name, controller.signal);
          if (controller.signal.aborted) return;
          ownedObjectUrl =
            typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : null;
          setState({
            status: 'ready',
            data: {
              name: activeItem.name,
              mimeType: blob.type || activeItem.mimeType || 'image/*',
              kind: 'image',
              content: null,
              imageUrl: ownedObjectUrl,
              size: blob.size || activeItem.size,
              truncated: false,
            },
          });
          return;
        }
        const res = await artifactsApi.previewArtifact(
          target.execId,
          target.name,
          undefined,
          controller.signal,
        );
        if (controller.signal.aborted) return;

        let imageUrl: string | null = null;
        if (res.kind === 'image' && !res.content) {
          try {
            const blob = await artifactsApi.fetchBlob(target.execId, target.name, controller.signal);
            if (controller.signal.aborted) return;
            ownedObjectUrl =
              typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : null;
            imageUrl = ownedObjectUrl;
          } catch {
            imageUrl = null;
          }
        }
        setState({
          status: 'ready',
          data: {
            name: res.name,
            mimeType: res.mimeType,
            kind: res.kind,
            content: res.content,
            imageUrl,
            size: res.size,
            truncated: res.truncated,
          },
        });
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          error: getErrMsg(err, pickMsg(isZh, 'previewLoadFailed')),
        });
      }
    })();

    return () => {
      controller.abort();
      if (ownedObjectUrl && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(ownedObjectUrl);
      }
    };
  }, [activeItem, isZh, onLoadPreview, retryNonce]);

  const retry = useCallback(() => setRetryNonce((n) => n + 1), []);
  return { state, retry };
}

interface ItemCardSharedProps {
  item: ArtifactGalleryItem;
  visual: VisualSpec;
  source: ResolvedSource;
  isZh: boolean;
  token: GlobalToken;
  downloading: boolean;
  copied: boolean;
  onOpen: (item: ArtifactGalleryItem) => void;
  onDownload: (item: ArtifactGalleryItem) => void;
  onCopyPath: (item: ArtifactGalleryItem) => void;
  onSourceClick?: (item: ArtifactGalleryItem) => void;
}

function SourceBadge({
  source,
  item,
  isZh,
  onSourceClick,
}: {
  source: ResolvedSource;
  item: ArtifactGalleryItem;
  isZh: boolean;
  onSourceClick?: (item: ArtifactGalleryItem) => void;
}) {
  const isSession = source.type === 'session';
  const typeText = pickMsg(isZh, isSession ? 'sourceSession' : 'sourceExecution');
  const tag = (
    <Tag
      color={isSession ? 'geekblue' : 'processing'}
      icon={isSession ? <RobotOutlined /> : <DeploymentUnitOutlined />}
      data-testid="artifact-source-badge"
      data-source-type={source.type}
      style={{
        marginInlineEnd: 0,
        maxWidth: '100%',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        cursor: onSourceClick ? 'pointer' : 'default',
      }}
      onClick={
        onSourceClick
          ? (e: ReactMouseEvent) => {
              e.stopPropagation();
              onSourceClick(item);
            }
          : undefined
      }
    >
      {source.label ? `${typeText} · ${source.label}` : typeText}
    </Tag>
  );
  return source.subLabel ? <Tooltip title={source.subLabel}>{tag}</Tooltip> : tag;
}

function GalleryCard({
  item,
  visual,
  source,
  isZh,
  token,
  downloading,
  copied,
  onOpen,
  onDownload,
  onCopyPath,
  onSourceClick,
}: ItemCardSharedProps) {
  const [thumbFailed, setThumbFailed] = useState(false);
  const { fileName, dirPath } = splitNameAndDir(item.name);
  const createdRel = item.createdAt ? formatRelativeTime(item.createdAt) : pickMsg(isZh, 'unknownTime');
  const createdFull = item.createdAt ? formatDateTime(item.createdAt) : undefined;

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen(item);
    }
  };

  return (
    <article
      className="acf-agg-card"
      data-testid={`artifact-gallery-card-${item.id}`}
      role="button"
      tabIndex={0}
      aria-label={`${pickMsg(isZh, 'preview')}: ${item.name}`}
      onClick={() => onOpen(item)}
      onKeyDown={handleKeyDown}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '12px 14px',
          background: visual.bg,
          borderBottom: `1px solid ${visual.border}`,
          minHeight: 62,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          {item.inlineImageUrl && !thumbFailed ? (
            <img
              src={item.inlineImageUrl}
              alt={fileName}
              onError={() => setThumbFailed(true)}
              style={{
                width: 38,
                height: 38,
                borderRadius: 8,
                objectFit: 'cover',
                border: `1px solid ${visual.border}`,
                flexShrink: 0,
              }}
            />
          ) : (
            <div
              aria-hidden
              style={{
                width: 38,
                height: 38,
                borderRadius: 9,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: token.colorBgContainer,
                border: `1px solid ${visual.border}`,
                color: visual.fg,
                fontSize: 18,
                flexShrink: 0,
              }}
            >
              {visual.icon}
            </div>
          )}
          <Tag
            color={visual.tagColor}
            style={{
              marginInlineEnd: 0,
              fontFamily: FONT_STACKS.mono,
              fontWeight: 600,
              fontSize: 11,
              letterSpacing: '0.03em',
            }}
          >
            {visual.badge}
          </Tag>
        </div>

        <Text
          style={{
            fontSize: 12,
            fontFamily: FONT_STACKS.mono,
            color: token.colorTextSecondary,
            background: token.colorBgContainer,
            padding: '2px 8px',
            borderRadius: 999,
            border: `1px solid ${token.colorBorderSecondary}`,
            whiteSpace: 'nowrap',
          }}
        >
          {formatArtifactSize(item.size)}
        </Text>
      </div>

      <div
        style={{
          padding: '12px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          flex: 1,
        }}
      >
        <div>
          <Tooltip title={item.path || item.name}>
            <div
              className="acf-agg-name"
              style={{
                fontWeight: 600,
                fontSize: 14,
                lineHeight: 1.4,
                color: token.colorText,
                fontFamily: FONT_STACKS.mono,
              }}
            >
              {fileName}
            </div>
          </Tooltip>
          {dirPath ? (
            <Text
              type="secondary"
              ellipsis
              style={{
                display: 'block',
                fontSize: 11,
                fontFamily: FONT_STACKS.mono,
                marginTop: 2,
              }}
            >
              {dirPath}/
            </Text>
          ) : null}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 'auto' }}>
          <SourceBadge source={source} item={item} isZh={isZh} onSourceClick={onSourceClick} />
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            fontSize: 12,
            color: token.colorTextTertiary,
          }}
        >
          <span title={createdFull}>{createdRel}</span>
          {item.mimeType ? (
            <Text
              type="secondary"
              ellipsis
              style={{ fontSize: 11, fontFamily: FONT_STACKS.mono, maxWidth: 132 }}
            >
              {normalizeMime(item.mimeType)}
            </Text>
          ) : null}
        </div>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 4,
          padding: '6px 10px',
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorFillQuaternary,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <Button
          type="text"
          size="small"
          icon={<EyeOutlined />}
          onClick={() => onOpen(item)}
        >
          {pickMsg(isZh, 'preview')}
        </Button>
        <Space size={2}>
          <Tooltip title={pickMsg(isZh, 'download')}>
            <Button
              type="text"
              size="small"
              icon={<DownloadOutlined />}
              loading={downloading}
              aria-label={`${pickMsg(isZh, 'download')} ${item.name}`}
              onClick={() => onDownload(item)}
            />
          </Tooltip>
          <Tooltip title={pickMsg(isZh, copied ? 'copied' : 'copyPath')}>
            <Button
              type="text"
              size="small"
              icon={
                copied ? (
                  <CheckOutlined style={{ color: token.colorSuccess }} />
                ) : (
                  <CopyOutlined />
                )
              }
              aria-label={`${pickMsg(isZh, 'copyPath')} ${item.name}`}
              onClick={() => onCopyPath(item)}
            />
          </Tooltip>
        </Space>
      </div>
    </article>
  );
}

function GalleryListRow({
  item,
  visual,
  source,
  isZh,
  token,
  downloading,
  copied,
  isLast,
  onOpen,
  onDownload,
  onCopyPath,
  onSourceClick,
}: ItemCardSharedProps & { isLast: boolean }) {
  const createdRel = item.createdAt ? formatRelativeTime(item.createdAt) : pickMsg(isZh, 'unknownTime');
  const createdFull = item.createdAt ? formatDateTime(item.createdAt) : undefined;

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen(item);
    }
  };

  return (
    <div
      className="acf-agg-row"
      data-testid={`artifact-gallery-row-${item.id}`}
      role="button"
      tabIndex={0}
      aria-label={`${pickMsg(isZh, 'preview')}: ${item.name}`}
      style={{
        borderBottom: isLast ? 'none' : `1px solid ${token.colorBorderSecondary}`,
      }}
      onClick={() => onOpen(item)}
      onKeyDown={handleKeyDown}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
        <div
          aria-hidden
          style={{
            width: 32,
            height: 32,
            borderRadius: 8,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: visual.bg,
            border: `1px solid ${visual.border}`,
            color: visual.fg,
            fontSize: 15,
            flexShrink: 0,
          }}
        >
          {visual.icon}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <Text
              strong
              ellipsis
              title={item.path || item.name}
              style={{ fontFamily: FONT_STACKS.mono, fontSize: 13, maxWidth: '100%' }}
            >
              {item.name}
            </Text>
            <Tag color={visual.tagColor} style={{ marginInlineEnd: 0, fontSize: 11 }}>
              {visual.badge}
            </Tag>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 3 }}>
            <SourceBadge source={source} item={item} isZh={isZh} onSourceClick={onSourceClick} />
            <Text type="secondary" style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
              {formatArtifactSize(item.size)}
            </Text>
            <Text type="secondary" style={{ fontSize: 12 }} title={createdFull}>
              {createdRel}
            </Text>
          </div>
        </div>
      </div>

      <Space size={4} onClick={(e) => e.stopPropagation()} style={{ flexShrink: 0 }}>
        <Button size="small" icon={<EyeOutlined />} onClick={() => onOpen(item)}>
          {pickMsg(isZh, 'preview')}
        </Button>
        <Tooltip title={pickMsg(isZh, 'download')}>
          <Button
            size="small"
            icon={<DownloadOutlined />}
            loading={downloading}
            aria-label={`${pickMsg(isZh, 'download')} ${item.name}`}
            onClick={() => onDownload(item)}
          />
        </Tooltip>
        <Tooltip title={pickMsg(isZh, copied ? 'copied' : 'copyPath')}>
          <Button
            size="small"
            icon={
              copied ? (
                <CheckOutlined style={{ color: token.colorSuccess }} />
              ) : (
                <CopyOutlined />
              )
            }
            aria-label={`${pickMsg(isZh, 'copyPath')} ${item.name}`}
            onClick={() => onCopyPath(item)}
          />
        </Tooltip>
      </Space>
    </div>
  );
}

interface GalleryPreviewModalProps {
  items: ArtifactGalleryItem[];
  activeIndex: number;
  isZh: boolean;
  isMobile: boolean;
  token: GlobalToken;
  defaultSourceType: ArtifactGallerySourceType;
  taskNameMap?: Record<string, string>;
  appNameMap?: Record<string, string>;
  downloadingId: string | null;
  copiedId: string | null;
  onLoadPreview?: ArtifactGalleryGridProps['onLoadPreview'];
  onSourceClick?: (item: ArtifactGalleryItem) => void;
  onNavigate: (nextIndex: number) => void;
  onClose: () => void;
  onDownload: (item: ArtifactGalleryItem) => void;
  onCopyPath: (item: ArtifactGalleryItem) => void;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function GalleryPreviewModal({
  items,
  activeIndex,
  isZh,
  isMobile,
  token,
  defaultSourceType,
  taskNameMap,
  appNameMap,
  downloadingId,
  copiedId,
  onLoadPreview,
  onSourceClick,
  onNavigate,
  onClose,
  onDownload,
  onCopyPath,
}: GalleryPreviewModalProps) {
  const activeItem = activeIndex >= 0 && activeIndex < items.length ? items[activeIndex] : null;
  const { state, retry } = useGalleryPreview(activeItem, isZh, onLoadPreview);
  const canPrev = activeIndex > 0;
  const canNext = activeIndex >= 0 && activeIndex < items.length - 1;

  useEffect(() => {
    if (!activeItem) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (isEditableElement(e.target)) return;
      if (e.key === 'ArrowLeft' && canPrev) {
        e.preventDefault();
        onNavigate(activeIndex - 1);
      } else if (e.key === 'ArrowRight' && canNext) {
        e.preventDefault();
        onNavigate(activeIndex + 1);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeItem, activeIndex, canPrev, canNext, onNavigate, onClose]);

  if (!activeItem) return null;

  const visual = resolveVisual(activeItem, token);
  const source = resolveSourceInfo(activeItem, defaultSourceType, taskNameMap, appNameMap);
  const isDownloading = downloadingId === activeItem.id;
  const isCopied = copiedId === activeItem.id;

  return (
    <Modal
      open
      centered
      width={isMobile ? '96vw' : 980}
      onCancel={onClose}
      styles={{ body: { paddingTop: 12 } }}
      title={
        <div
          data-testid="artifact-gallery-modal-header"
          style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingInlineEnd: 28 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ color: visual.fg, fontSize: 16, display: 'inline-flex' }}>
              {visual.icon}
            </span>
            <Text strong style={{ fontFamily: FONT_STACKS.mono, fontSize: 15, wordBreak: 'break-all' }}>
              {activeItem.name}
            </Text>
            <Tag color={visual.tagColor} style={{ marginInlineEnd: 0 }}>
              {visual.badge}
            </Tag>
            <Tag style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}>
              {activeIndex + 1} / {items.length}
            </Tag>
          </div>
          <Space size={8} wrap>
            <SourceBadge
              source={source}
              item={activeItem}
              isZh={isZh}
              onSourceClick={
                onSourceClick
                  ? (target) => {
                      onClose();
                      onSourceClick(target);
                    }
                  : undefined
              }
            />
            <Text type="secondary" style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
              {formatArtifactSize(activeItem.size)}
            </Text>
            {activeItem.createdAt ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {formatDateTime(activeItem.createdAt)}
              </Text>
            ) : null}
          </Space>
        </div>
      }
      footer={
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <Space size={6} wrap>
            <Button
              size="small"
              icon={<LeftOutlined />}
              disabled={!canPrev}
              data-testid="artifact-gallery-prev-btn"
              onClick={() => canPrev && onNavigate(activeIndex - 1)}
            >
              {pickMsg(isZh, 'prevItem')}
            </Button>
            <Button
              size="small"
              disabled={!canNext}
              data-testid="artifact-gallery-next-btn"
              onClick={() => canNext && onNavigate(activeIndex + 1)}
            >
              {pickMsg(isZh, 'nextItem')} <RightOutlined />
            </Button>
            {!isMobile ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {pickMsg(isZh, 'shortcutHint')}
              </Text>
            ) : null}
          </Space>

          <Space size={8} wrap>
            <Button
              size="small"
              icon={isCopied ? <CheckOutlined style={{ color: token.colorSuccess }} /> : <CopyOutlined />}
              onClick={() => onCopyPath(activeItem)}
            >
              {pickMsg(isZh, isCopied ? 'copied' : 'copyPath')}
            </Button>
            <Button
              type="primary"
              size="small"
              icon={<DownloadOutlined />}
              loading={isDownloading}
              onClick={() => onDownload(activeItem)}
            >
              {pickMsg(isZh, 'download')}
            </Button>
            <Button size="small" onClick={onClose}>
              {pickMsg(isZh, 'close')}
            </Button>
          </Space>
        </div>
      }
    >
      <div data-testid="artifact-gallery-preview-modal-body">
        {state.status === 'loading' || state.status === 'idle' ? (
          <div style={{ textAlign: 'center', padding: '56px 16px' }}>
            <Space orientation="vertical" size={10} align="center">
              <Spin />
              <Text type="secondary" style={{ fontSize: 13 }}>
                {pickMsg(isZh, 'previewLoading')}
              </Text>
            </Space>
          </div>
        ) : state.status === 'error' ? (
          <Alert
            type="error"
            showIcon
            title={pickMsg(isZh, 'previewLoadFailed')}
            description={state.error}
            action={
              <Space size={6}>
                <Button size="small" onClick={retry}>
                  {pickMsg(isZh, 'retry')}
                </Button>
                <Button
                  size="small"
                  type="primary"
                  icon={<DownloadOutlined />}
                  loading={isDownloading}
                  onClick={() => onDownload(activeItem)}
                >
                  {pickMsg(isZh, 'download')}
                </Button>
              </Space>
            }
          />
        ) : (
          <ArtifactRichViewer
            key={activeItem.id}
            name={state.data.name ?? activeItem.name}
            mimeType={state.data.mimeType ?? activeItem.mimeType}
            kind={state.data.kind ?? activeItem.kind}
            content={state.data.content}
            imageUrl={state.data.imageUrl}
            size={state.data.size ?? activeItem.size}
            truncated={state.data.truncated}
            maxHeight={isMobile ? 360 : 520}
            onDownload={() => onDownload(activeItem)}
            downloading={isDownloading}
          />
        )}

        {activeItem.sha256 ? (
          <Text
            type="secondary"
            style={{
              display: 'block',
              marginTop: 10,
              fontSize: 11,
              fontFamily: FONT_STACKS.mono,
              wordBreak: 'break-all',
            }}
          >
            SHA-256: {activeItem.sha256}
          </Text>
        ) : null}
      </div>
    </Modal>
  );
}

export function ArtifactGalleryGrid({
  items,
  loading = false,
  defaultSourceType = 'execution',
  taskNameMap,
  appNameMap,
  defaultViewMode = 'grid',
  defaultCategory = 'all',
  onLoadPreview,
  onDownload,
  getCopyPath,
  onSourceClick,
  emptyDescription,
  hideViewToggle = false,
  hideSearch = false,
  filterResetKey,
  className,
  style,
}: ArtifactGalleryGridProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const isMobile = useIsMobile();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');

  const [category, setCategory] = useState<ArtifactGalleryCategory>(defaultCategory);
  const [keyword, setKeyword] = useState('');
  const [viewMode, setViewMode] = useState<ArtifactGalleryViewMode>(defaultViewMode);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const downloadingIdRef = useRef<string | null>(null);
  const prevFilterResetKeyRef = useRef<string | number | undefined>(filterResetKey);

  useEffect(() => {
    if (prevFilterResetKeyRef.current !== filterResetKey) {
      prevFilterResetKeyRef.current = filterResetKey;
      setCategory(defaultCategory);
      setKeyword('');
      setActiveId(null);
    }
  }, [filterResetKey, defaultCategory]);

  const effectiveViewMode: ArtifactGalleryViewMode = hideViewToggle ? defaultViewMode : viewMode;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const enriched = useMemo(
    () =>
      items.map((item) => {
        const itemCategory = classifyItem(item);
        const source = resolveSourceInfo(item, defaultSourceType, taskNameMap, appNameMap);
        const searchHaystack = [
          item.name,
          item.path,
          item.mimeType,
          source.label,
          source.subLabel,
          item.executionId,
          item.sessionId,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return { item, itemCategory, source, searchHaystack };
      }),
    [items, defaultSourceType, taskNameMap, appNameMap],
  );

  const trimmedKeyword = keyword.trim().toLowerCase();

  const keywordMatched = useMemo(() => {
    if (!trimmedKeyword) return enriched;
    return enriched.filter((entry) => entry.searchHaystack.includes(trimmedKeyword));
  }, [enriched, trimmedKeyword]);

  const categoryCounts = useMemo(() => {
    const counts: Record<ArtifactGalleryCategory, number> = {
      all: keywordMatched.length,
      table: 0,
      report: 0,
      code: 0,
      image: 0,
      other: 0,
    };
    for (const entry of keywordMatched) {
      counts[entry.itemCategory] += 1;
    }
    return counts;
  }, [keywordMatched]);

  const filteredEntries = useMemo(() => {
    if (category === 'all') return keywordMatched;
    return keywordMatched.filter((entry) => entry.itemCategory === category);
  }, [keywordMatched, category]);

  const filteredItems = useMemo(
    () => filteredEntries.map((entry) => entry.item),
    [filteredEntries],
  );

  const activeIndex = useMemo(
    () => (activeId ? filteredItems.findIndex((item) => item.id === activeId) : -1),
    [activeId, filteredItems],
  );

  const hasFilters = category !== 'all' || trimmedKeyword.length > 0;

  const resetFilters = useCallback(() => {
    setCategory('all');
    setKeyword('');
  }, []);

  const handleDownload = useCallback(
    async (item: ArtifactGalleryItem) => {
      if (downloadingIdRef.current) return;
      downloadingIdRef.current = item.id;
      setDownloadingId(item.id);
      try {
        if (onDownload) {
          await onDownload(item);
        } else {
          const target = resolveBackendTarget(item);
          if (!target) {
            message.warning(pickMsg(isZh, 'downloadUnavailable'));
            return;
          }
          await artifactsApi.downloadArtifact(target.execId, target.name);
        }
        message.success(pickMsg(isZh, 'downloadSuccess'));
      } catch (err: unknown) {
        showApiError(err, pickMsg(isZh, 'downloadFail'));
      } finally {
        downloadingIdRef.current = null;
        setDownloadingId(null);
      }
    },
    [onDownload, isZh],
  );

  const handleCopyPath = useCallback(
    async (item: ArtifactGalleryItem) => {
      const targetText = getCopyPath ? getCopyPath(item) : item.path || item.name;
      const ok = await copyText(targetText);
      if (ok) {
        setCopiedId(item.id);
        message.success(pickMsg(isZh, 'copySuccess'));
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1800);
      } else {
        message.error(pickMsg(isZh, 'copyFail'));
      }
    },
    [getCopyPath, isZh],
  );

  const cssVars = {
    '--acf-agg-border': token.colorBorderSecondary,
    '--acf-agg-hover-border': token.colorPrimaryBorder,
    '--acf-agg-focus-ring': token.colorPrimary,
    '--acf-agg-primary': token.colorPrimary,
    '--acf-agg-active-bg': token.colorPrimaryBg,
    '--acf-agg-active-border': token.colorPrimaryBorder,
    '--acf-agg-pill-bg': token.colorFillQuaternary,
    '--acf-agg-card-bg': token.colorBgContainer,
    '--acf-agg-row-hover': token.colorFillQuaternary,
    '--acf-agg-text': token.colorText,
    '--acf-agg-text-secondary': token.colorTextSecondary,
    '--acf-agg-card-hover-shadow': token.boxShadowSecondary,
    ...style,
  } as CSSProperties;

  const renderContent = () => {
    if (loading && items.length === 0) {
      return (
        <div
          className="acf-agg-grid"
          data-testid="artifact-gallery-skeleton"
          style={isMobile ? { gridTemplateColumns: '1fr' } : undefined}
        >
          {Array.from({ length: 6 }, (_, idx) => (
            <div
              key={idx}
              style={{
                borderRadius: 12,
                border: `1px solid ${token.colorBorderSecondary}`,
                background: token.colorBgContainer,
                padding: 14,
              }}
            >
              <Skeleton active paragraph={{ rows: 3 }} />
            </div>
          ))}
        </div>
      );
    }

    if (items.length === 0) {
      return (
        <div
          data-testid="artifact-gallery-empty"
          style={{
            padding: '36px 16px',
            borderRadius: 12,
            border: `1px dashed ${token.colorBorderSecondary}`,
            background: token.colorBgContainer,
          }}
        >
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={emptyDescription ?? pickMsg(isZh, 'emptyAll')}
          />
        </div>
      );
    }

    if (filteredEntries.length === 0) {
      return (
        <div
          data-testid="artifact-gallery-empty-filtered"
          style={{
            padding: '36px 16px',
            borderRadius: 12,
            border: `1px dashed ${token.colorBorderSecondary}`,
            background: token.colorBgContainer,
          }}
        >
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={pickMsg(isZh, 'emptyFiltered')}
          >
            <Button size="small" type="primary" onClick={resetFilters}>
              {pickMsg(isZh, 'resetFilters')}
            </Button>
          </Empty>
        </div>
      );
    }

    const body =
      effectiveViewMode === 'grid' ? (
        <div
          className="acf-agg-grid"
          data-testid="artifact-gallery-grid"
          style={isMobile ? { gridTemplateColumns: '1fr' } : undefined}
        >
          {filteredEntries.map(({ item, source }) => (
            <GalleryCard
              key={item.id}
              item={item}
              visual={resolveVisual(item, token)}
              source={source}
              isZh={isZh}
              token={token}
              downloading={downloadingId === item.id}
              copied={copiedId === item.id}
              onOpen={(target) => setActiveId(target.id)}
              onDownload={(target) => void handleDownload(target)}
              onCopyPath={(target) => void handleCopyPath(target)}
              onSourceClick={onSourceClick}
            />
          ))}
        </div>
      ) : (
        <div
          data-testid="artifact-gallery-list"
          style={{
            borderRadius: 12,
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorBgContainer,
            overflow: 'hidden',
          }}
        >
          {filteredEntries.map(({ item, source }, idx) => (
            <GalleryListRow
              key={item.id}
              item={item}
              visual={resolveVisual(item, token)}
              source={source}
              isZh={isZh}
              token={token}
              downloading={downloadingId === item.id}
              copied={copiedId === item.id}
              isLast={idx === filteredEntries.length - 1}
              onOpen={(target) => setActiveId(target.id)}
              onDownload={(target) => void handleDownload(target)}
              onCopyPath={(target) => void handleCopyPath(target)}
              onSourceClick={onSourceClick}
            />
          ))}
        </div>
      );

    return loading ? <Spin spinning>{body}</Spin> : body;
  };

  return (
    <section
      className={className ? `acf-agg-root ${className}` : 'acf-agg-root'}
      data-testid="artifact-gallery"
      data-view-mode={effectiveViewMode}
      style={cssVars}
    >
      <style data-testid="artifact-gallery-style">{GALLERY_STYLES}</style>

      <div
        style={{
          padding: isMobile ? '10px 12px' : '12px 14px',
          borderRadius: 12,
          border: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorBgContainer,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div className="acf-agg-toolbar">
          <div className="acf-agg-pills" role="group" aria-label={pickMsg(isZh, 'catAll')}>
            {CATEGORY_ORDER.map(({ key, msgKey }) => {
              const active = category === key;
              return (
                <button
                  key={key}
                  type="button"
                  className="acf-agg-pill"
                  data-testid={`artifact-gallery-cat-${key}`}
                  data-active={active ? 'true' : 'false'}
                  aria-pressed={active}
                  onClick={() => setCategory(key)}
                >
                  <span>{pickMsg(isZh, msgKey)}</span>
                  <span
                    style={{
                      fontSize: 11,
                      fontFamily: FONT_STACKS.mono,
                      padding: '0 5px',
                      borderRadius: 999,
                      background: active ? token.colorBgContainer : token.colorFillTertiary,
                      color: active ? token.colorPrimary : token.colorTextTertiary,
                    }}
                  >
                    {categoryCounts[key]}
                  </span>
                </button>
              );
            })}
          </div>

          {!hideSearch || !hideViewToggle ? (
            <div className="acf-agg-controls">
              {!hideSearch ? (
                <Input
                  allowClear
                  size="small"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  prefix={<SearchOutlined style={{ color: token.colorTextQuaternary }} />}
                  placeholder={pickMsg(isZh, 'searchPlaceholder')}
                  data-testid="artifact-gallery-search"
                  style={{ width: isMobile ? '100%' : 230 }}
                />
              ) : null}
              {!hideViewToggle ? (
                <Segmented
                  size="small"
                  value={viewMode}
                  onChange={(v) => setViewMode(v as ArtifactGalleryViewMode)}
                  data-testid="artifact-gallery-view-toggle"
                  options={[
                    {
                      value: 'grid',
                      label: (
                        <Space size={4}>
                          <AppstoreOutlined />
                          <span>{pickMsg(isZh, 'viewGrid')}</span>
                        </Space>
                      ),
                    },
                    {
                      value: 'list',
                      label: (
                        <Space size={4}>
                          <BarsOutlined />
                          <span>{pickMsg(isZh, 'viewList')}</span>
                        </Space>
                      ),
                    },
                  ]}
                />
              ) : null}
            </div>
          ) : null}
        </div>

        {items.length > 0 ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <Text type="secondary" style={{ fontSize: 12 }} data-testid="artifact-gallery-summary">
              {hasFilters
                ? pickMsg(isZh, 'summaryFiltered', {
                    shown: filteredItems.length,
                    total: items.length,
                  })
                : pickMsg(isZh, 'summaryTotal', { total: items.length })}
            </Text>
            {hasFilters ? (
              <Button
                type="link"
                size="small"
                style={{ padding: 0, height: 'auto', fontSize: 12 }}
                onClick={resetFilters}
              >
                {pickMsg(isZh, 'resetFilters')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {renderContent()}

      <GalleryPreviewModal
        items={filteredItems}
        activeIndex={activeIndex}
        isZh={isZh}
        isMobile={isMobile}
        token={token}
        defaultSourceType={defaultSourceType}
        taskNameMap={taskNameMap}
        appNameMap={appNameMap}
        downloadingId={downloadingId}
        copiedId={copiedId}
        onLoadPreview={onLoadPreview}
        onSourceClick={onSourceClick}
        onNavigate={(idx) => {
          const next = filteredItems[idx];
          if (next) setActiveId(next.id);
        }}
        onClose={() => setActiveId(null)}
        onDownload={(target) => void handleDownload(target)}
        onCopyPath={(target) => void handleCopyPath(target)}
      />
    </section>
  );
}

export default ArtifactGalleryGrid;
