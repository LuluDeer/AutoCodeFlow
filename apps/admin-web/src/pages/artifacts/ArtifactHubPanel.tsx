// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1945 > 900、ArtifactHubPanel@L1442 函数体 876 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * W49-2-UI：企业统一交付物中心面板（Unified Deliverable Hub）。
 *
 * 跨三大企业数据源只读聚合：
 *  1. 定时任务执行产物（task_execution）
 *  2. 数字员工交付物（employee_deliverable）
 *  3. 工作台会话持久化附件（session_attachment）
 *
 * 核心能力：
 *  - 顶部三源统计卡（全部 / 定时任务执行 / 数字员工交付物 / 会话附件）一键切换来源过滤；
 *  - 格式胶囊过滤（CSV/Markdown/HTML/Diff/JSON/Code/Image/其他）+ 关键字搜索 + 「仅看我的」开关 + 卡片网格/表格双视图；
 *  - 每项清晰溯源链接（直达原执行或原工作台会话）+ 一键打开内嵌 ArtifactRichViewer 的预览抽屉；
 *  - 内置中英双语（零未注册全局 i18n key）、AntD 6 亮/暗主题、零 transition: all、加载骨架/空态/错误重试。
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
  Drawer,
  Empty,
  Input,
  Pagination,
  Segmented,
  Skeleton,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { GlobalToken } from 'antd/es/theme/interface';
import {
  AppstoreOutlined,
  CheckOutlined,
  CodeOutlined,
  CopyOutlined,
  DiffOutlined,
  DownloadOutlined,
  ExportOutlined,
  EyeOutlined,
  FileExcelOutlined,
  FileImageOutlined,
  FileMarkdownOutlined,
  FileOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  GlobalOutlined,
  LeftOutlined,
  PaperClipOutlined,
  ReloadOutlined,
  RightOutlined,
  RobotOutlined,
  SearchOutlined,
  TableOutlined,
  ThunderboltOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { Link, useInRouterContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  ARTIFACT_HUB_DEFAULT_PAGE_SIZE,
  ARTIFACT_HUB_PREVIEW_DEFAULT_MAX_BYTES,
  artifactHubApi,
} from '../../api/artifactHub';
import ArtifactRichViewer from '../../components/rich-preview/ArtifactRichViewer';
import type { ArtifactRichFormat } from '../../components/rich-preview/artifact-format.util';
import StateError from '../../components/StateError';
import { useIsMobile } from '../../hooks/useIsMobile';
import { FONT_STACKS } from '../../theme/tokens';
import { formatArtifactSize } from '../../utils/artifactSize';
import { copyText } from '../../utils/clipboard';
import { getErrMsg, showApiError } from '../../utils/error';
import { formatDateTime, formatRelativeTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;

// ── 契约类型（由 src/api/artifactHub.ts 通过 export type 重导出，遵循 check-web-type-drift）──

export type ArtifactHubSource =
  | 'task_execution'
  | 'employee_deliverable'
  | 'session_attachment';

export type ArtifactHubSourceFilter = 'all' | ArtifactHubSource;

export type ArtifactHubFormat =
  | 'csv'
  | 'markdown'
  | 'html'
  | 'diff'
  | 'json'
  | 'code'
  | 'image'
  | 'other';

export interface ArtifactHubStatsQuery {
  source?: ArtifactHubSourceFilter;
  q?: string;
  format?: ArtifactHubFormat;
  employeeId?: string;
  taskId?: string;
  sessionId?: string;
  mine?: boolean;
}

export interface ArtifactHubListQuery extends ArtifactHubStatsQuery {
  page?: number;
  pageSize?: number;
}

export interface ArtifactHubPreviewQuery {
  source: ArtifactHubSource;
  id: string;
  maxBytes?: number;
}

export interface UnifiedArtifactProvenance {
  label: string;
  employeeId?: string | null;
  sessionId?: string | null;
  executionId?: string | null;
  taskId?: string | null;
  turnSeq?: number | null;
  deepLink: string;
}

export interface UnifiedArtifactItem {
  compositeId: string;
  id: string;
  source: ArtifactHubSource;
  name: string;
  displayPath: string;
  format: ArtifactHubFormat;
  mimeType: string;
  sizeBytes: number | null;
  sha256: string | null;
  provenance: UnifiedArtifactProvenance;
  previewable: boolean;
  createdAt: string;
}

export interface ArtifactHubListResponse {
  items: UnifiedArtifactItem[];
  list: UnifiedArtifactItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  degradedSources: ArtifactHubSource[];
}

export interface ArtifactHubSourceCounts {
  task_execution: number;
  employee_deliverable: number;
  session_attachment: number;
}

export interface ArtifactHubFormatCounts {
  csv: number;
  markdown: number;
  html: number;
  diff: number;
  json: number;
  code: number;
  image: number;
  other: number;
}

export interface ArtifactHubStatsResponse {
  total: number;
  bySource: ArtifactHubSourceCounts;
  byFormat: ArtifactHubFormatCounts;
  degradedSources: ArtifactHubSource[];
}

export interface ArtifactHubPreviewResponse {
  compositeId: string;
  id: string;
  source: ArtifactHubSource;
  name: string;
  displayPath: string;
  format: ArtifactHubFormat;
  formatOverride?: string | null;
  mimeType: string;
  kind: 'text' | 'image' | 'binary';
  content: string | null;
  imageUrl: string | null;
  size: number;
  sizeBytes: number | null;
  truncated: boolean;
  redacted: boolean;
  sha256: string | null;
  downloadUrl: string | null;
  notice: string | null;
  provenance: UnifiedArtifactProvenance;
  createdAt: string;
}

export type ArtifactHubViewMode = 'grid' | 'table';

export interface ArtifactHubPanelProps {
  /** 初始来源筛选（默认 'all'） */
  defaultSource?: ArtifactHubSourceFilter;
  /** 初始格式筛选 */
  defaultFormat?: ArtifactHubFormat;
  /** 初始视图模式（默认 'grid'） */
  defaultViewMode?: ArtifactHubViewMode;
  /** 初始「仅看我的」开关（默认 false） */
  defaultMine?: boolean;
  /** 可选数字员工范围限定 */
  employeeId?: string;
  /** 可选任务范围限定 */
  taskId?: string;
  /** 可选会话范围限定 */
  sessionId?: string;
  /** 可选外部路由跳转回调（省略时直接使用 react-router Link） */
  onNavigate?: (deepLink: string, item: UnifiedArtifactItem) => void;
  /** 自定义外层 className */
  className?: string;
  /** 自定义外层样式 */
  style?: CSSProperties;
}

// ── 内置中英双语文案（零未注册全局 i18n key、零硬编码孤立全角标点）──

const MESSAGES = {
  sourceAll: { zh: '全部交付物', en: 'All Deliverables' },
  sourceAllDesc: { zh: '跨三类数据源实时汇总', en: 'Unified total across all sources' },
  sourceTaskExecution: { zh: '定时任务执行', en: 'Task Executions' },
  sourceTaskExecutionDesc: { zh: '定时与自动化任务归档产物', en: 'Archived outputs from scheduled & task runs' },
  sourceEmployeeDeliverable: { zh: '数字员工交付物', en: 'Agent Deliverables' },
  sourceEmployeeDeliverableDesc: { zh: '会话回合变更与报告交付物', en: 'File changes & deliverables from agent turns' },
  sourceSessionAttachment: { zh: '会话附件', en: 'Session Attachments' },
  sourceSessionAttachmentDesc: { zh: '个人工作台会话持久化附件', en: 'Persisted private session attachments' },
  formatAll: { zh: '全部格式', en: 'All Formats' },
  formatCsv: { zh: 'CSV', en: 'CSV' },
  formatMarkdown: { zh: 'Markdown', en: 'Markdown' },
  formatHtml: { zh: 'HTML', en: 'HTML' },
  formatDiff: { zh: 'Diff', en: 'Diff' },
  formatJson: { zh: 'JSON', en: 'JSON' },
  formatCode: { zh: 'Code', en: 'Code' },
  formatImage: { zh: 'Image', en: 'Image' },
  formatOther: { zh: '其他', en: 'Other' },
  searchPlaceholder: {
    zh: '搜索文件名、路径或来源标题…',
    en: 'Search filename, path, or source title…',
  },
  mineLabel: { zh: '仅看我的', en: 'Mine only' },
  mineTooltip: {
    zh: '仅显示本人发起或归属的交付物',
    en: 'Show only deliverables owned or initiated by me',
  },
  viewGrid: { zh: '卡片网格', en: 'Card Grid' },
  viewTable: { zh: '表格', en: 'Table' },
  refresh: { zh: '刷新', en: 'Refresh' },
  resetFilters: { zh: '重置筛选', en: 'Reset Filters' },
  summaryTotal: { zh: '共 {{total}} 项统一交付物', en: '{{total}} unified deliverables' },
  summaryFiltered: { zh: '筛选命中 {{total}} 项交付物', en: '{{total}} matching deliverables' },
  paginationTotal: { zh: '共 {{total}} 项', en: '{{total}} items' },
  goToExecution: { zh: '直达原任务执行', en: 'Open task execution' },
  goToSession: { zh: '直达原工作台会话', en: 'Open workbench session' },
  openSource: { zh: '前往溯源', en: 'Open source' },
  preview: { zh: '预览', en: 'Preview' },
  inspect: { zh: '查看详情', en: 'Inspect' },
  copyPath: { zh: '复制路径', en: 'Copy path' },
  copied: { zh: '已复制', en: 'Copied' },
  copySuccess: { zh: '路径已复制到剪贴板', en: 'Path copied to clipboard' },
  copyHashSuccess: { zh: 'SHA-256 摘要已复制', en: 'SHA-256 copied to clipboard' },
  copyFail: { zh: '复制失败，请手动复制', en: 'Copy failed, please copy manually' },
  download: { zh: '下载原文件', en: 'Download' },
  downloadSuccess: { zh: '已开始下载交付物', en: 'Artifact download started' },
  downloadFail: { zh: '下载交付物失败', en: 'Failed to download artifact' },
  sizeMetadataOnly: { zh: '变更元数据', en: 'Metadata only' },
  turnBadge: { zh: '第 {{turn}} 轮', en: 'Turn #{{turn}}' },
  colArtifact: { zh: '交付物', en: 'Deliverable' },
  colSource: { zh: '来源', en: 'Source' },
  colProvenance: { zh: '溯源链接', en: 'Provenance' },
  colSize: { zh: '大小', en: 'Size' },
  colCreatedAt: { zh: '创建时间', en: 'Created' },
  colActions: { zh: '操作', en: 'Actions' },
  previewLoading: { zh: '正在安全加载交付物预览…', en: 'Loading artifact preview…' },
  previewErrorTitle: { zh: '加载交付物预览失败', en: 'Failed to load artifact preview' },
  retry: { zh: '重试', en: 'Retry' },
  prevItem: { zh: '上一项', en: 'Previous' },
  nextItem: { zh: '下一项', en: 'Next' },
  close: { zh: '关闭', en: 'Close' },
  redactedNotice: {
    zh: '预览正文已自动脱敏敏感凭据',
    en: 'Sensitive credentials have been automatically redacted from preview',
  },
  sha256Label: { zh: 'SHA-256：{{hash}}', en: 'SHA-256: {{hash}}' },
  listSep: { zh: '、', en: ', ' },
  listErrorTitle: { zh: '加载统一交付物列表失败', en: 'Failed to load unified deliverables' },
  statsErrorTitle: {
    zh: '来源统计暂时不可用，列表仍可正常浏览',
    en: 'Source statistics temporarily unavailable; list remains browsable',
  },
  degradedTitle: { zh: '部分数据源暂时降级', en: 'Some sources are temporarily degraded' },
  degradedDesc: {
    zh: '以下来源暂不可用，已自动跳过并继续展示其余来源：{{sources}}',
    en: 'Temporarily skipped unavailable sources while displaying remaining items: {{sources}}',
  },
  emptyAll: {
    zh: '暂无统一交付物记录，定时任务产出、数字员工交付物与会话附件将自动汇聚于此',
    en: 'No deliverables yet. Task outputs, agent deliverables, and session attachments will aggregate here automatically.',
  },
  emptyFiltered: {
    zh: '没有匹配当前筛选条件的交付物',
    en: 'No deliverables match the current filters',
  },
  unknownTime: { zh: '时间未知', en: 'Unknown time' },
} as const;

type HubMsgKey = keyof typeof MESSAGES;

function pickMsg(
  isZh: boolean,
  key: HubMsgKey,
  vars?: Record<string, string | number>,
): string {
  const raw = isZh ? MESSAGES[key].zh : MESSAGES[key].en;
  if (!vars) return raw;
  return raw.replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
    vars[k] !== undefined ? String(vars[k]) : `{{${k}}}`,
  );
}

// ── 面板作用域样式（消费 AntD 6 token CSS 变量，零 transition: all，支持亮/暗主题与降动效）──

const HUB_PANEL_STYLES = `
.acf-ah-root {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.acf-ah-stats-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}
.acf-ah-stat-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px solid var(--acf-ah-border);
  background: var(--acf-ah-card-bg);
  color: var(--acf-ah-text);
  text-align: left;
  cursor: pointer;
  transition-property: border-color, background-color, box-shadow, transform;
  transition-duration: 160ms;
  transition-timing-function: cubic-bezier(0.2, 0, 0, 1);
}
.acf-ah-stat-card:hover {
  border-color: var(--acf-ah-hover-border);
  box-shadow: var(--acf-ah-hover-shadow);
  transform: translateY(-1px);
}
.acf-ah-stat-card:focus-visible {
  outline: 2px solid var(--acf-ah-focus-ring);
  outline-offset: 2px;
}
.acf-ah-stat-card[data-active="true"] {
  border-color: var(--acf-ah-active-border);
  background: var(--acf-ah-active-bg);
  box-shadow: var(--acf-ah-active-shadow);
}
.acf-ah-toolbar-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px solid var(--acf-ah-border);
  background: var(--acf-ah-card-bg);
}
.acf-ah-format-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.acf-ah-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid var(--acf-ah-border);
  background: var(--acf-ah-pill-bg);
  color: var(--acf-ah-text-secondary);
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
  user-select: none;
  transition-property: background-color, border-color, color;
  transition-duration: 150ms;
  transition-timing-function: ease;
}
.acf-ah-pill:hover {
  border-color: var(--acf-ah-hover-border);
  color: var(--acf-ah-text);
}
.acf-ah-pill:focus-visible {
  outline: 2px solid var(--acf-ah-focus-ring);
  outline-offset: 2px;
}
.acf-ah-pill[data-active="true"] {
  background: var(--acf-ah-active-bg);
  border-color: var(--acf-ah-active-border);
  color: var(--acf-ah-primary);
  font-weight: 600;
}
.acf-ah-controls-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 12px;
}
.acf-ah-controls-left,
.acf-ah-controls-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.acf-ah-mine-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid var(--acf-ah-border);
  background: var(--acf-ah-pill-bg);
  color: var(--acf-ah-text);
  font-size: 13px;
}
.acf-ah-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(292px, 1fr));
  gap: 14px;
}
.acf-ah-card {
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  border: 1px solid var(--acf-ah-border);
  background: var(--acf-ah-card-bg);
  overflow: hidden;
  cursor: pointer;
  transition-property: transform, box-shadow, border-color, background-color;
  transition-duration: 180ms;
  transition-timing-function: cubic-bezier(0.2, 0, 0, 1);
}
.acf-ah-card:hover {
  transform: translateY(-2px);
  box-shadow: var(--acf-ah-hover-shadow);
  border-color: var(--acf-ah-hover-border);
}
.acf-ah-card:focus-visible {
  outline: 2px solid var(--acf-ah-focus-ring);
  outline-offset: 2px;
}
.acf-ah-card-name {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-all;
}
.acf-ah-provenance-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  color: var(--acf-ah-primary);
  text-decoration: none;
  font-size: 12px;
  line-height: 1.4;
  transition-property: color, opacity;
  transition-duration: 140ms;
  transition-timing-function: ease;
}
.acf-ah-provenance-link:hover {
  text-decoration: underline;
  opacity: 0.88;
}
.acf-ah-provenance-link:focus-visible {
  outline: 2px solid var(--acf-ah-focus-ring);
  outline-offset: 2px;
  border-radius: 4px;
}
.acf-ah-table-wrap {
  border-radius: 12px;
  border: 1px solid var(--acf-ah-border);
  background: var(--acf-ah-card-bg);
  overflow: hidden;
}
.acf-ah-pagination {
  display: flex;
  justify-content: flex-end;
  padding-top: 4px;
}
@media (max-width: 1024px) {
  .acf-ah-stats-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 768px) {
  .acf-ah-grid {
    grid-template-columns: 1fr;
    gap: 10px;
  }
  .acf-ah-controls-left,
  .acf-ah-controls-right {
    width: 100%;
  }
  .acf-ah-pagination {
    justify-content: center;
  }
}
@media (max-width: 576px) {
  .acf-ah-stats-grid {
    grid-template-columns: 1fr;
  }
}
@media (prefers-reduced-motion: reduce) {
  .acf-ah-stat-card,
  .acf-ah-pill,
  .acf-ah-card,
  .acf-ah-provenance-link {
    transition-duration: 0.01ms !important;
  }
  .acf-ah-stat-card:hover,
  .acf-ah-card:hover {
    transform: none !important;
  }
}
`;

// ── 视觉与元数据映射 ──

const VALID_RICH_FORMATS = new Set<ArtifactRichFormat>([
  'csv',
  'tsv',
  'json',
  'markdown',
  'diff',
  'html',
  'svg',
  'image',
  'text',
  'binary',
]);

function toRichFormatOverride(raw?: string | null): ArtifactRichFormat | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().toLowerCase() as ArtifactRichFormat;
  return VALID_RICH_FORMATS.has(normalized) ? normalized : undefined;
}

function hasControlChars(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function safeInternalDeepLink(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;
  if (hasControlChars(trimmed)) return null;
  return trimmed;
}

function isAbortLikeError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (err instanceof Error && err.name === 'AbortError') return true;
  return false;
}

interface SourceVisualSpec {
  key: ArtifactHubSourceFilter;
  labelKey: HubMsgKey;
  descKey: HubMsgKey;
  tagColor: string;
  fg: string;
  bg: string;
  border: string;
  icon: ReactNode;
}

function buildSourceVisuals(token: GlobalToken): Record<ArtifactHubSourceFilter, SourceVisualSpec> {
  return {
    all: {
      key: 'all',
      labelKey: 'sourceAll',
      descKey: 'sourceAllDesc',
      tagColor: 'blue',
      fg: token.colorPrimary,
      bg: token.colorPrimaryBg,
      border: token.colorPrimaryBorder,
      icon: <FolderOpenOutlined />,
    },
    task_execution: {
      key: 'task_execution',
      labelKey: 'sourceTaskExecution',
      descKey: 'sourceTaskExecutionDesc',
      tagColor: 'blue',
      fg: token.blue6,
      bg: token.blue1,
      border: token.blue3,
      icon: <ThunderboltOutlined />,
    },
    employee_deliverable: {
      key: 'employee_deliverable',
      labelKey: 'sourceEmployeeDeliverable',
      descKey: 'sourceEmployeeDeliverableDesc',
      tagColor: 'purple',
      fg: token.purple6,
      bg: token.purple1,
      border: token.purple3,
      icon: <RobotOutlined />,
    },
    session_attachment: {
      key: 'session_attachment',
      labelKey: 'sourceSessionAttachment',
      descKey: 'sourceSessionAttachmentDesc',
      tagColor: 'cyan',
      fg: token.cyan6,
      bg: token.cyan1,
      border: token.cyan3,
      icon: <PaperClipOutlined />,
    },
  };
}

interface FormatVisualSpec {
  badge: string;
  labelKey: HubMsgKey;
  tagColor: string;
  fg: string;
  bg: string;
  border: string;
  icon: ReactNode;
}

function resolveFormatVisual(format: ArtifactHubFormat, token: GlobalToken): FormatVisualSpec {
  switch (format) {
    case 'csv':
      return {
        badge: 'CSV',
        labelKey: 'formatCsv',
        tagColor: 'green',
        fg: token.green6,
        bg: token.green1,
        border: token.green3,
        icon: <FileExcelOutlined />,
      };
    case 'markdown':
      return {
        badge: 'MD',
        labelKey: 'formatMarkdown',
        tagColor: 'blue',
        fg: token.blue6,
        bg: token.blue1,
        border: token.blue3,
        icon: <FileMarkdownOutlined />,
      };
    case 'html':
      return {
        badge: 'HTML',
        labelKey: 'formatHtml',
        tagColor: 'cyan',
        fg: token.cyan6,
        bg: token.cyan1,
        border: token.cyan3,
        icon: <GlobalOutlined />,
      };
    case 'diff':
      return {
        badge: 'DIFF',
        labelKey: 'formatDiff',
        tagColor: 'purple',
        fg: token.purple6,
        bg: token.purple1,
        border: token.purple3,
        icon: <DiffOutlined />,
      };
    case 'json':
      return {
        badge: 'JSON',
        labelKey: 'formatJson',
        tagColor: 'gold',
        fg: token.gold6,
        bg: token.gold1,
        border: token.gold3,
        icon: <CodeOutlined />,
      };
    case 'code':
      return {
        badge: 'CODE',
        labelKey: 'formatCode',
        tagColor: 'volcano',
        fg: token.volcano6,
        bg: token.volcano1,
        border: token.volcano3,
        icon: <FileTextOutlined />,
      };
    case 'image':
      return {
        badge: 'IMG',
        labelKey: 'formatImage',
        tagColor: 'geekblue',
        fg: token.geekblue6,
        bg: token.geekblue1,
        border: token.geekblue3,
        icon: <FileImageOutlined />,
      };
    default:
      return {
        badge: 'FILE',
        labelKey: 'formatOther',
        tagColor: 'default',
        fg: token.colorTextSecondary,
        bg: token.colorFillQuaternary,
        border: token.colorBorderSecondary,
        icon: <FileOutlined />,
      };
  }
}

const SOURCE_CARD_ORDER: readonly ArtifactHubSourceFilter[] = [
  'all',
  'task_execution',
  'employee_deliverable',
  'session_attachment',
];

const FORMAT_PILL_ORDER: readonly { key: 'all' | ArtifactHubFormat; labelKey: HubMsgKey }[] = [
  { key: 'all', labelKey: 'formatAll' },
  { key: 'csv', labelKey: 'formatCsv' },
  { key: 'markdown', labelKey: 'formatMarkdown' },
  { key: 'html', labelKey: 'formatHtml' },
  { key: 'diff', labelKey: 'formatDiff' },
  { key: 'json', labelKey: 'formatJson' },
  { key: 'code', labelKey: 'formatCode' },
  { key: 'image', labelKey: 'formatImage' },
  { key: 'other', labelKey: 'formatOther' },
];

function formatCreatedDisplay(createdAt?: string | null, isZh = true): {
  relative: string;
  full: string;
} {
  if (!createdAt) {
    const unknown = pickMsg(isZh, 'unknownTime');
    return { relative: unknown, full: unknown };
  }
  return {
    relative: formatRelativeTime(createdAt),
    full: formatDateTime(createdAt),
  };
}

// ── 溯源深链子组件（同时兼容 Router 内部 SPA 跳转与独立挂载回退）──

interface ProvenanceLinkProps {
  item: UnifiedArtifactItem;
  isZh: boolean;
  onNavigate?: (deepLink: string, item: UnifiedArtifactItem) => void;
  testId?: string;
}

function ProvenanceLink({ item, isZh, onNavigate, testId }: ProvenanceLinkProps) {
  const inRouter = useInRouterContext();
  const href = safeInternalDeepLink(item.provenance.deepLink);
  const tooltipTitle = pickMsg(
    isZh,
    item.source === 'task_execution' ? 'goToExecution' : 'goToSession',
  );
  const labelText = item.provenance.label;
  const turnBadge =
    typeof item.provenance.turnSeq === 'number' && item.provenance.turnSeq > 0
      ? pickMsg(isZh, 'turnBadge', { turn: item.provenance.turnSeq })
      : null;

  const content = (
    <>
      <span
        style={{
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {labelText}
      </span>
      {turnBadge ? (
        <Tag
          style={{
            marginInlineEnd: 0,
            fontSize: 10,
            lineHeight: '16px',
            padding: '0 4px',
            flexShrink: 0,
          }}
        >
          {turnBadge}
        </Tag>
      ) : null}
      {href ? <ExportOutlined style={{ fontSize: 11, flexShrink: 0 }} aria-hidden /> : null}
    </>
  );

  if (!href) {
    return (
      <Text type="secondary" style={{ fontSize: 12 }} ellipsis={{ tooltip: labelText }}>
        {labelText}
      </Text>
    );
  }

  const handleCustomClick = (e: ReactMouseEvent<HTMLAnchorElement>) => {
    e.stopPropagation();
    if (onNavigate) {
      e.preventDefault();
      onNavigate(href, item);
    }
  };

  const linkNode =
    inRouter && !onNavigate ? (
      <Link
        to={href}
        className="acf-ah-provenance-link"
        data-testid={testId}
        onClick={(e) => e.stopPropagation()}
      >
        {content}
      </Link>
    ) : (
      <a
        href={href}
        className="acf-ah-provenance-link"
        data-testid={testId}
        onClick={handleCustomClick}
      >
        {content}
      </a>
    );

  return <Tooltip title={tooltipTitle}>{linkNode}</Tooltip>;
}

// ── 预览抽屉内部状态 Hook ──

type PreviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; data: ArtifactHubPreviewResponse }
  | { status: 'error'; error: unknown; message: string };

function useHubPreview(activeItem: UnifiedArtifactItem | null, isZh: boolean) {
  const [state, setState] = useState<PreviewState>({ status: 'idle' });
  const [retryTick, setRetryTick] = useState(0);
  const seqRef = useRef(0);

  const retry = useCallback(() => {
    setRetryTick((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!activeItem) {
      setState({ status: 'idle' });
      return;
    }

    const seq = ++seqRef.current;
    const controller = new AbortController();
    setState({ status: 'loading' });

    void (async () => {
      try {
        const data = await artifactHubApi.preview(
          {
            source: activeItem.source,
            id: activeItem.id,
            maxBytes: ARTIFACT_HUB_PREVIEW_DEFAULT_MAX_BYTES,
          },
          controller.signal,
        );
        if (controller.signal.aborted || seq !== seqRef.current) return;
        setState({ status: 'success', data });
      } catch (err: unknown) {
        if (controller.signal.aborted || seq !== seqRef.current || isAbortLikeError(err)) {
          return;
        }
        setState({
          status: 'error',
          error: err,
          message: getErrMsg(err, pickMsg(isZh, 'previewErrorTitle')),
        });
      }
    })();

    return () => {
      controller.abort();
    };
  }, [activeItem, isZh, retryTick]);

  return { state, retry };
}

// ── 卡片子组件 ──

interface HubArtifactCardProps {
  item: UnifiedArtifactItem;
  isZh: boolean;
  token: GlobalToken;
  sourceVisuals: Record<ArtifactHubSourceFilter, SourceVisualSpec>;
  copiedId: string | null;
  onPreview: (item: UnifiedArtifactItem) => void;
  onCopyPath: (item: UnifiedArtifactItem) => void;
  onNavigate?: (deepLink: string, item: UnifiedArtifactItem) => void;
}

function HubArtifactCard({
  item,
  isZh,
  token,
  sourceVisuals,
  copiedId,
  onPreview,
  onCopyPath,
  onNavigate,
}: HubArtifactCardProps) {
  const fmtVisual = resolveFormatVisual(item.format, token);
  const srcVisual = sourceVisuals[item.source];
  const created = formatCreatedDisplay(item.createdAt, isZh);
  const isCopied = copiedId === item.compositeId;

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onPreview(item);
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      className="acf-ah-card"
      data-testid={`artifact-hub-card-${item.compositeId}`}
      onClick={() => onPreview(item)}
      onKeyDown={handleKeyDown}
    >
      {/* 顶部格式与来源视觉带 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '10px 14px',
          background: fmtVisual.bg,
          borderBottom: `1px solid ${fmtVisual.border}`,
        }}
      >
        <Space size={6}>
          <span style={{ color: fmtVisual.fg, fontSize: 15, display: 'inline-flex' }}>
            {fmtVisual.icon}
          </span>
          <Tag
            color={fmtVisual.tagColor}
            style={{
              marginInlineEnd: 0,
              fontFamily: FONT_STACKS.mono,
              fontSize: 11,
              lineHeight: '18px',
            }}
          >
            {fmtVisual.badge}
          </Tag>
        </Space>

        <Tag
          color={srcVisual.tagColor}
          icon={srcVisual.icon}
          style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}
        >
          {pickMsg(isZh, srcVisual.labelKey)}
        </Tag>
      </div>

      {/* 主体：文件名、路径、溯源链接 */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          padding: '12px 14px',
          flex: 1,
          minWidth: 0,
        }}
      >
        <Tooltip title={item.displayPath}>
          <Text
            strong
            className="acf-ah-card-name"
            style={{
              fontFamily: FONT_STACKS.mono,
              fontSize: 13,
              lineHeight: 1.45,
              color: token.colorText,
            }}
          >
            {item.name}
          </Text>
        </Tooltip>

        {item.displayPath && item.displayPath !== item.name ? (
          <Text
            type="secondary"
            ellipsis={{ tooltip: item.displayPath }}
            style={{ fontSize: 11, fontFamily: FONT_STACKS.mono }}
          >
            {item.displayPath}
          </Text>
        ) : null}

        <div style={{ minWidth: 0, display: 'flex', alignItems: 'center' }}>
          <ProvenanceLink
            item={item}
            isZh={isZh}
            onNavigate={onNavigate}
            testId={`artifact-hub-provenance-${item.compositeId}`}
          />
        </div>
      </div>

      {/* 底部元信息与操作 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '8px 14px',
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorFillQuaternary,
        }}
      >
        <Space size={8} style={{ minWidth: 0 }}>
          <Text
            type="secondary"
            style={{
              fontSize: 11,
              fontFamily: FONT_STACKS.mono,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {item.sizeBytes !== null
              ? formatArtifactSize(item.sizeBytes)
              : pickMsg(isZh, 'sizeMetadataOnly')}
          </Text>
          <Tooltip title={created.full}>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {created.relative}
            </Text>
          </Tooltip>
        </Space>

        <Space size={4} onClick={(e) => e.stopPropagation()}>
          <Tooltip title={pickMsg(isZh, isCopied ? 'copied' : 'copyPath')}>
            <Button
              type="text"
              size="small"
              aria-label={pickMsg(isZh, 'copyPath')}
              data-testid={`artifact-hub-copy-${item.compositeId}`}
              icon={
                isCopied ? (
                  <CheckOutlined style={{ color: token.colorSuccess }} />
                ) : (
                  <CopyOutlined />
                )
              }
              onClick={() => onCopyPath(item)}
            />
          </Tooltip>
          <Button
            type="primary"
            ghost
            size="small"
            icon={<EyeOutlined />}
            data-testid={`artifact-hub-preview-btn-${item.compositeId}`}
            onClick={() => onPreview(item)}
          >
            {pickMsg(isZh, item.previewable ? 'preview' : 'inspect')}
          </Button>
        </Space>
      </div>
    </div>
  );
}

// ── 预览抽屉子组件（直接复用 ArtifactRichViewer）──

interface HubPreviewDrawerProps {
  items: UnifiedArtifactItem[];
  activeIndex: number;
  isZh: boolean;
  isMobile: boolean;
  token: GlobalToken;
  sourceVisuals: Record<ArtifactHubSourceFilter, SourceVisualSpec>;
  copiedId: string | null;
  downloadingUrl: string | null;
  onNavigateItem: (nextIndex: number) => void;
  onNavigateProvenance?: (deepLink: string, item: UnifiedArtifactItem) => void;
  onClose: () => void;
  onCopyPath: (item: UnifiedArtifactItem) => void;
  onCopySha: (sha: string) => void;
  onDownload: (downloadUrl: string, filename: string) => Promise<void>;
}

function HubPreviewDrawer({
  items,
  activeIndex,
  isZh,
  isMobile,
  token,
  sourceVisuals,
  copiedId,
  downloadingUrl,
  onNavigateItem,
  onNavigateProvenance,
  onClose,
  onCopyPath,
  onCopySha,
  onDownload,
}: HubPreviewDrawerProps) {
  const activeItem = activeIndex >= 0 && activeIndex < items.length ? items[activeIndex] : null;
  const { state, retry } = useHubPreview(activeItem, isZh);
  const canPrev = activeIndex > 0;
  const canNext = activeIndex >= 0 && activeIndex < items.length - 1;

  const previewData = state.status === 'success' ? state.data : null;
  const fmtVisual = activeItem ? resolveFormatVisual(activeItem.format, token) : null;
  const srcVisual = activeItem ? sourceVisuals[activeItem.source] : null;
  const isCopied = activeItem ? copiedId === activeItem.compositeId : false;
  const activeDownloadUrl = previewData?.downloadUrl ?? null;
  const isDownloading = Boolean(activeDownloadUrl && downloadingUrl === activeDownloadUrl);
  const created = activeItem ? formatCreatedDisplay(activeItem.createdAt, isZh) : null;

  return (
    <Drawer
      open={Boolean(activeItem)}
      size="large"
      destroyOnHidden
      onClose={onClose}
      data-testid="artifact-hub-preview-drawer"
      styles={{
        wrapper: {
          width: isMobile ? '100vw' : 'min(880px, 88vw)',
          maxWidth: '100vw',
        },
        body: { paddingTop: 14 },
      }}
      title={
        activeItem && fmtVisual && srcVisual ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ color: fmtVisual.fg, fontSize: 16, display: 'inline-flex' }}>
                {fmtVisual.icon}
              </span>
              <Text
                strong
                style={{
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 15,
                  wordBreak: 'break-all',
                }}
              >
                {activeItem.name}
              </Text>
              <Tag color={fmtVisual.tagColor} style={{ marginInlineEnd: 0 }}>
                {fmtVisual.badge}
              </Tag>
              <Tag color={srcVisual.tagColor} icon={srcVisual.icon} style={{ marginInlineEnd: 0 }}>
                {pickMsg(isZh, srcVisual.labelKey)}
              </Tag>
            </div>
            <Space size={10} wrap>
              <ProvenanceLink
                item={activeItem}
                isZh={isZh}
                onNavigate={onNavigateProvenance}
                testId="artifact-hub-drawer-provenance"
              />
              <Text type="secondary" style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
                {activeItem.sizeBytes !== null
                  ? formatArtifactSize(activeItem.sizeBytes)
                  : pickMsg(isZh, 'sizeMetadataOnly')}
              </Text>
              {created ? (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {created.full}
                </Text>
              ) : null}
            </Space>
          </div>
        ) : null
      }
      extra={
        activeItem ? (
          <Space size={6} wrap>
            <Button
              size="small"
              icon={<LeftOutlined />}
              disabled={!canPrev}
              data-testid="artifact-hub-preview-prev"
              onClick={() => canPrev && onNavigateItem(activeIndex - 1)}
            >
              {pickMsg(isZh, 'prevItem')}
            </Button>
            <Button
              size="small"
              disabled={!canNext}
              data-testid="artifact-hub-preview-next"
              onClick={() => canNext && onNavigateItem(activeIndex + 1)}
            >
              {pickMsg(isZh, 'nextItem')} <RightOutlined />
            </Button>
          </Space>
        ) : null
      }
      footer={
        activeItem ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <Text type="secondary" style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
              {activeIndex + 1} / {items.length}
            </Text>
            <Space size={8} wrap>
              <Button
                size="small"
                icon={
                  isCopied ? (
                    <CheckOutlined style={{ color: token.colorSuccess }} />
                  ) : (
                    <CopyOutlined />
                  )
                }
                onClick={() => onCopyPath(activeItem)}
              >
                {pickMsg(isZh, isCopied ? 'copied' : 'copyPath')}
              </Button>
              {activeDownloadUrl ? (
                <Button
                  type="primary"
                  size="small"
                  icon={<DownloadOutlined />}
                  loading={isDownloading}
                  data-testid="artifact-hub-drawer-download"
                  onClick={() =>
                    void onDownload(activeDownloadUrl, previewData?.name ?? activeItem.name)
                  }
                >
                  {pickMsg(isZh, 'download')}
                </Button>
              ) : null}
              <Button size="small" onClick={onClose}>
                {pickMsg(isZh, 'close')}
              </Button>
            </Space>
          </div>
        ) : null
      }
    >
      {activeItem ? (
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          {state.status === 'loading' || state.status === 'idle' ? (
            <div
              data-testid="artifact-hub-preview-loading"
              style={{
                padding: '32px 16px',
                borderRadius: 10,
                border: `1px solid ${token.colorBorderSecondary}`,
                background: token.colorFillQuaternary,
              }}
            >
              <Space orientation="vertical" size={14} style={{ width: '100%' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Spin size="small" />
                  <Text type="secondary" style={{ fontSize: 13 }}>
                    {pickMsg(isZh, 'previewLoading')}
                  </Text>
                </div>
                <Skeleton active paragraph={{ rows: 5 }} />
              </Space>
            </div>
          ) : state.status === 'error' ? (
            <Alert
              type="error"
              showIcon
              data-testid="artifact-hub-preview-error"
              title={pickMsg(isZh, 'previewErrorTitle')}
              description={state.message}
              action={
                <Button
                  size="small"
                  type="primary"
                  data-testid="artifact-hub-preview-retry"
                  onClick={retry}
                >
                  {pickMsg(isZh, 'retry')}
                </Button>
              }
            />
          ) : (
            <>
              {state.data.redacted ? (
                <Alert
                  type="warning"
                  showIcon
                  data-testid="artifact-hub-preview-redacted"
                  title={pickMsg(isZh, 'redactedNotice')}
                />
              ) : null}

              {state.data.notice ? (
                <Alert
                  type="info"
                  showIcon
                  data-testid="artifact-hub-preview-notice"
                  title={state.data.notice}
                />
              ) : null}

              <ArtifactRichViewer
                key={state.data.compositeId}
                name={state.data.name}
                mimeType={state.data.mimeType}
                kind={state.data.kind}
                content={state.data.content}
                imageUrl={state.data.imageUrl}
                size={state.data.size}
                truncated={state.data.truncated}
                formatOverride={toRichFormatOverride(state.data.formatOverride)}
                maxHeight={isMobile ? 380 : 540}
                onDownload={
                  state.data.downloadUrl
                    ? () => onDownload(state.data.downloadUrl!, state.data.name)
                    : undefined
                }
                downloading={isDownloading}
              />

              {state.data.sha256 ? (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    background: token.colorFillQuaternary,
                  }}
                >
                  <Text
                    type="secondary"
                    style={{
                      fontSize: 11,
                      fontFamily: FONT_STACKS.mono,
                      wordBreak: 'break-all',
                    }}
                  >
                    {pickMsg(isZh, 'sha256Label', { hash: state.data.sha256 })}
                  </Text>
                  <Button
                    type="text"
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={() => onCopySha(state.data.sha256!)}
                  />
                </div>
              ) : null}
            </>
          )}
        </Space>
      ) : null}
    </Drawer>
  );
}

// ── 主面板组件 ──

export function ArtifactHubPanel({
  defaultSource = 'all',
  defaultFormat,
  defaultViewMode = 'grid',
  defaultMine = false,
  employeeId,
  taskId,
  sessionId,
  onNavigate,
  className,
  style,
}: ArtifactHubPanelProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const isMobile = useIsMobile();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');

  // ── 筛选与视图状态 ──
  const [source, setSource] = useState<ArtifactHubSourceFilter>(defaultSource);
  const [format, setFormat] = useState<ArtifactHubFormat | undefined>(defaultFormat);
  const [keyword, setKeyword] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [mine, setMine] = useState<boolean>(defaultMine);
  const [viewMode, setViewMode] = useState<ArtifactHubViewMode>(defaultViewMode);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(ARTIFACT_HUB_DEFAULT_PAGE_SIZE);
  const [reloadTick, setReloadTick] = useState(0);

  // ── 数据与错误状态 ──
  const [listData, setListData] = useState<ArtifactHubListResponse | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<unknown>(null);

  const [statsData, setStatsData] = useState<ArtifactHubStatsResponse | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState<unknown>(null);

  // ── 交互状态 ──
  const [activeCompositeId, setActiveCompositeId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [downloadingUrl, setDownloadingUrl] = useState<string | null>(null);

  const listSeqRef = useRef(0);
  const statsSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // 搜索关键字防抖（清空时即时触发，输入时 250ms 合并重置页码，避免重复请求）
  useEffect(() => {
    const trimmed = keyword.trim().slice(0, 100);
    if (trimmed === appliedQ) return;
    if (trimmed === '') {
      setAppliedQ('');
      setPage(1);
      return;
    }
    const timer = window.setTimeout(() => {
      setAppliedQ(trimmed);
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [keyword, appliedQ]);

  // 加载分页列表
  useEffect(() => {
    const seq = ++listSeqRef.current;
    const controller = new AbortController();
    setListLoading(true);
    setListError(null);

    void (async () => {
      try {
        const res = await artifactHubApi.list(
          {
            source,
            format,
            q: appliedQ || undefined,
            mine: mine ? true : undefined,
            employeeId,
            taskId,
            sessionId,
            page,
            pageSize,
          },
          controller.signal,
        );
        if (controller.signal.aborted || seq !== listSeqRef.current) return;
        setListData(res);
      } catch (err: unknown) {
        if (controller.signal.aborted || seq !== listSeqRef.current || isAbortLikeError(err)) {
          return;
        }
        setListError(err);
      } finally {
        if (!controller.signal.aborted && seq === listSeqRef.current) {
          setListLoading(false);
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [source, format, appliedQ, mine, employeeId, taskId, sessionId, page, pageSize, reloadTick]);

  // 加载实时统计（刻意不下推 source/format，使顶部三源卡与格式胶囊保持跨桶真实计数）
  useEffect(() => {
    const seq = ++statsSeqRef.current;
    const controller = new AbortController();
    setStatsLoading(true);
    setStatsError(null);

    void (async () => {
      try {
        const res = await artifactHubApi.stats(
          {
            q: appliedQ || undefined,
            mine: mine ? true : undefined,
            employeeId,
            taskId,
            sessionId,
          },
          controller.signal,
        );
        if (controller.signal.aborted || seq !== statsSeqRef.current) return;
        setStatsData(res);
      } catch (err: unknown) {
        if (controller.signal.aborted || seq !== statsSeqRef.current || isAbortLikeError(err)) {
          return;
        }
        setStatsError(err);
      } finally {
        if (!controller.signal.aborted && seq === statsSeqRef.current) {
          setStatsLoading(false);
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [appliedQ, mine, employeeId, taskId, sessionId, reloadTick]);

  const items = useMemo(() => listData?.items ?? listData?.list ?? [], [listData]);
  const total = listData?.total ?? 0;

  const activeIndex = useMemo(
    () =>
      activeCompositeId
        ? items.findIndex((item) => item.compositeId === activeCompositeId)
        : -1,
    [activeCompositeId, items],
  );

  const hasActiveFilters =
    source !== 'all' || Boolean(format) || appliedQ.length > 0 || keyword.trim().length > 0 || mine;

  const degradedSources = useMemo(() => {
    const set = new Set<ArtifactHubSource>();
    for (const s of listData?.degradedSources ?? []) set.add(s);
    for (const s of statsData?.degradedSources ?? []) set.add(s);
    return [...set];
  }, [listData, statsData]);

  const sourceVisuals = useMemo(() => buildSourceVisuals(token), [token]);

  const handleRefresh = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);

  const handleResetFilters = useCallback(() => {
    setSource('all');
    setFormat(undefined);
    setKeyword('');
    setAppliedQ('');
    setMine(false);
    setPage(1);
  }, []);

  const handleCopyPath = useCallback(
    async (item: UnifiedArtifactItem) => {
      const targetText = item.displayPath || item.name;
      const ok = await copyText(targetText);
      if (ok) {
        setCopiedId(item.compositeId);
        message.success(pickMsg(isZh, 'copySuccess'));
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1800);
      } else {
        message.error(pickMsg(isZh, 'copyFail'));
      }
    },
    [isZh],
  );

  const handleCopySha = useCallback(
    async (sha: string) => {
      const ok = await copyText(sha);
      if (ok) message.success(pickMsg(isZh, 'copyHashSuccess'));
      else message.error(pickMsg(isZh, 'copyFail'));
    },
    [isZh],
  );

  const handleDownload = useCallback(
    async (downloadUrl: string, filename: string) => {
      if (downloadingUrl) return;
      setDownloadingUrl(downloadUrl);
      try {
        await artifactHubApi.download(downloadUrl, filename);
        message.success(pickMsg(isZh, 'downloadSuccess'));
      } catch (err: unknown) {
        showApiError(err, pickMsg(isZh, 'downloadFail'));
      } finally {
        setDownloadingUrl(null);
      }
    },
    [downloadingUrl, isZh],
  );

  const getSourceCount = (key: ArtifactHubSourceFilter): number => {
    if (!statsData) return 0;
    if (key === 'all') return statsData.total;
    return statsData.bySource[key] ?? 0;
  };

  const getFormatCount = (key: 'all' | ArtifactHubFormat): number | null => {
    if (!statsData) return null;
    if (key === 'all') return statsData.total;
    return statsData.byFormat[key] ?? 0;
  };

  const tableColumns = useMemo<ColumnsType<UnifiedArtifactItem>>(
    () => [
      {
        title: pickMsg(isZh, 'colArtifact'),
        dataIndex: 'name',
        key: 'name',
        width: 280,
        render: (_val: string, record: UnifiedArtifactItem) => {
          const fmtVisual = resolveFormatVisual(record.format, token);
          return (
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minWidth: 0 }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 30,
                  height: 30,
                  borderRadius: 8,
                  background: fmtVisual.bg,
                  border: `1px solid ${fmtVisual.border}`,
                  color: fmtVisual.fg,
                  flexShrink: 0,
                }}
              >
                {fmtVisual.icon}
              </span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <Tooltip title={record.displayPath}>
                    <Text
                      strong
                      ellipsis
                      style={{
                        fontFamily: FONT_STACKS.mono,
                        fontSize: 13,
                        maxWidth: 200,
                      }}
                    >
                      {record.name}
                    </Text>
                  </Tooltip>
                  <Tag
                    color={fmtVisual.tagColor}
                    style={{
                      marginInlineEnd: 0,
                      fontSize: 10,
                      lineHeight: '16px',
                      fontFamily: FONT_STACKS.mono,
                    }}
                  >
                    {fmtVisual.badge}
                  </Tag>
                </div>
                {record.displayPath && record.displayPath !== record.name ? (
                  <Text
                    type="secondary"
                    ellipsis={{ tooltip: record.displayPath }}
                    style={{ display: 'block', fontSize: 11, fontFamily: FONT_STACKS.mono }}
                  >
                    {record.displayPath}
                  </Text>
                ) : null}
              </div>
            </div>
          );
        },
      },
      {
        title: pickMsg(isZh, 'colSource'),
        dataIndex: 'source',
        key: 'source',
        width: 150,
        render: (src: ArtifactHubSource) => {
          const sv = sourceVisuals[src];
          return (
            <Tag color={sv.tagColor} icon={sv.icon} style={{ marginInlineEnd: 0 }}>
              {pickMsg(isZh, sv.labelKey)}
            </Tag>
          );
        },
      },
      {
        title: pickMsg(isZh, 'colProvenance'),
        key: 'provenance',
        width: 240,
        render: (_val: unknown, record: UnifiedArtifactItem) => (
          <ProvenanceLink
            item={record}
            isZh={isZh}
            onNavigate={onNavigate}
            testId={`artifact-hub-table-provenance-${record.compositeId}`}
          />
        ),
      },
      {
        title: pickMsg(isZh, 'colSize'),
        dataIndex: 'sizeBytes',
        key: 'sizeBytes',
        width: 110,
        render: (sizeBytes: number | null) => (
          <Text
            type="secondary"
            style={{
              fontSize: 12,
              fontFamily: FONT_STACKS.mono,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {sizeBytes !== null
              ? formatArtifactSize(sizeBytes)
              : pickMsg(isZh, 'sizeMetadataOnly')}
          </Text>
        ),
      },
      {
        title: pickMsg(isZh, 'colCreatedAt'),
        dataIndex: 'createdAt',
        key: 'createdAt',
        width: 140,
        render: (createdAt: string) => {
          const formatted = formatCreatedDisplay(createdAt, isZh);
          return (
            <Tooltip title={formatted.full}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {formatted.relative}
              </Text>
            </Tooltip>
          );
        },
      },
      {
        title: pickMsg(isZh, 'colActions'),
        key: 'actions',
        width: 140,
        fixed: 'right',
        render: (_val: unknown, record: UnifiedArtifactItem) => {
          const isCopied = copiedId === record.compositeId;
          return (
            <Space size={4}>
              <Button
                type="link"
                size="small"
                icon={<EyeOutlined />}
                style={{ paddingInline: 4 }}
                data-testid={`artifact-hub-table-preview-${record.compositeId}`}
                onClick={() => setActiveCompositeId(record.compositeId)}
              >
                {pickMsg(isZh, record.previewable ? 'preview' : 'inspect')}
              </Button>
              <Tooltip title={pickMsg(isZh, isCopied ? 'copied' : 'copyPath')}>
                <Button
                  type="text"
                  size="small"
                  aria-label={pickMsg(isZh, 'copyPath')}
                  icon={
                    isCopied ? (
                      <CheckOutlined style={{ color: token.colorSuccess }} />
                    ) : (
                      <CopyOutlined />
                    )
                  }
                  onClick={() => void handleCopyPath(record)}
                />
              </Tooltip>
            </Space>
          );
        },
      },
    ],
    [isZh, token, sourceVisuals, onNavigate, copiedId, handleCopyPath],
  );

  const cssVars = {
    '--acf-ah-border': token.colorBorderSecondary,
    '--acf-ah-hover-border': token.colorPrimaryBorder,
    '--acf-ah-active-border': token.colorPrimary,
    '--acf-ah-focus-ring': token.colorPrimary,
    '--acf-ah-primary': token.colorPrimary,
    '--acf-ah-active-bg': token.colorPrimaryBg,
    '--acf-ah-pill-bg': token.colorFillQuaternary,
    '--acf-ah-card-bg': token.colorBgContainer,
    '--acf-ah-text': token.colorText,
    '--acf-ah-text-secondary': token.colorTextSecondary,
    '--acf-ah-hover-shadow': token.boxShadowSecondary,
    '--acf-ah-active-shadow': `0 0 0 1px ${token.colorPrimaryBorder}`,
    ...style,
  } as CSSProperties;

  const renderBody = () => {
    if (listLoading && !listData && !listError) {
      return viewMode === 'grid' ? (
        <div
          className="acf-ah-grid"
          data-testid="artifact-hub-skeleton"
          style={isMobile ? { gridTemplateColumns: '1fr' } : undefined}
        >
          {Array.from({ length: 6 }, (_, idx) => (
            <div
              key={idx}
              style={{
                borderRadius: 12,
                border: `1px solid ${token.colorBorderSecondary}`,
                background: token.colorBgContainer,
                padding: 16,
              }}
            >
              <Skeleton active paragraph={{ rows: 3 }} />
            </div>
          ))}
        </div>
      ) : (
        <div
          className="acf-ah-table-wrap"
          data-testid="artifact-hub-skeleton"
          style={{ padding: 16 }}
        >
          <Skeleton active paragraph={{ rows: 6 }} />
        </div>
      );
    }

    if (listError) {
      return (
        <div data-testid="artifact-hub-error">
          <StateError
            error={listError}
            title={pickMsg(isZh, 'listErrorTitle')}
            onRetry={handleRefresh}
          />
        </div>
      );
    }

    if (items.length === 0) {
      if (hasActiveFilters) {
        return (
          <div
            data-testid="artifact-hub-empty-filtered"
            style={{
              padding: '40px 16px',
              borderRadius: 12,
              border: `1px dashed ${token.colorBorderSecondary}`,
              background: token.colorBgContainer,
            }}
          >
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={pickMsg(isZh, 'emptyFiltered')}
            >
              <Button
                type="primary"
                size="small"
                data-testid="artifact-hub-reset-filters-btn"
                onClick={handleResetFilters}
              >
                {pickMsg(isZh, 'resetFilters')}
              </Button>
            </Empty>
          </div>
        );
      }
      return (
        <div
          data-testid="artifact-hub-empty"
          style={{
            padding: '44px 16px',
            borderRadius: 12,
            border: `1px dashed ${token.colorBorderSecondary}`,
            background: token.colorBgContainer,
          }}
        >
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={pickMsg(isZh, 'emptyAll')}
          >
            <Button size="small" icon={<ReloadOutlined />} onClick={handleRefresh}>
              {pickMsg(isZh, 'refresh')}
            </Button>
          </Empty>
        </div>
      );
    }

    const content =
      viewMode === 'grid' ? (
        <div
          className="acf-ah-grid"
          data-testid="artifact-hub-grid"
          style={isMobile ? { gridTemplateColumns: '1fr' } : undefined}
        >
          {items.map((item) => (
            <HubArtifactCard
              key={item.compositeId}
              item={item}
              isZh={isZh}
              token={token}
              sourceVisuals={sourceVisuals}
              copiedId={copiedId}
              onPreview={(target) => setActiveCompositeId(target.compositeId)}
              onCopyPath={(target) => void handleCopyPath(target)}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      ) : (
        <div className="acf-ah-table-wrap" data-testid="artifact-hub-table">
          <Table<UnifiedArtifactItem>
            rowKey="compositeId"
            size="small"
            columns={tableColumns}
            dataSource={items}
            pagination={false}
            scroll={{ x: 860 }}
          />
        </div>
      );

    return (
      <>
        <Spin spinning={listLoading}>{content}</Spin>
        {total > 0 ? (
          <div className="acf-ah-pagination" data-testid="artifact-hub-pagination">
            <Pagination
              size={isMobile ? 'small' : undefined}
              current={page}
              pageSize={pageSize}
              total={total}
              showSizeChanger={!isMobile}
              pageSizeOptions={['12', '24', '48', '96']}
              showTotal={(tCount) => pickMsg(isZh, 'paginationTotal', { total: tCount })}
              onChange={(nextPage, nextPageSize) => {
                if (nextPageSize !== pageSize) {
                  setPageSize(nextPageSize);
                  setPage(1);
                } else {
                  setPage(nextPage);
                }
              }}
            />
          </div>
        ) : null}
      </>
    );
  };

  return (
    <section
      className={className ? `acf-ah-root ${className}` : 'acf-ah-root'}
      data-testid="artifact-hub-panel"
      style={cssVars}
    >
      <style data-testid="artifact-hub-style">{HUB_PANEL_STYLES}</style>

      {/* 顶部三源统计卡（全部 / 定时任务执行 / 数字员工交付物 / 会话附件） */}
      <div className="acf-ah-stats-grid" data-testid="artifact-hub-stats-grid">
        {SOURCE_CARD_ORDER.map((key) => {
          const spec = sourceVisuals[key];
          const active = source === key;
          const count = getSourceCount(key);

          return (
            <button
              key={key}
              type="button"
              className="acf-ah-stat-card"
              data-testid={`artifact-hub-source-${key}`}
              data-active={active ? 'true' : 'false'}
              aria-pressed={active}
              onClick={() => {
                setSource(key);
                setPage(1);
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 13,
                    fontWeight: 600,
                    color: active ? token.colorPrimary : token.colorText,
                  }}
                >
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 28,
                      height: 28,
                      borderRadius: 8,
                      background: spec.bg,
                      border: `1px solid ${spec.border}`,
                      color: spec.fg,
                      fontSize: 14,
                    }}
                  >
                    {spec.icon}
                  </span>
                  <span>{pickMsg(isZh, spec.labelKey)}</span>
                </span>
              </div>

              <div
                data-testid={`artifact-hub-source-count-${key}`}
                style={{
                  fontSize: 26,
                  fontWeight: 700,
                  lineHeight: 1.15,
                  fontFamily: FONT_STACKS.mono,
                  fontVariantNumeric: 'tabular-nums',
                  color: active ? token.colorPrimary : token.colorText,
                }}
              >
                {statsLoading && !statsData ? (
                  <Skeleton.Button active size="small" style={{ width: 52, height: 26 }} />
                ) : (
                  count
                )}
              </div>

              <Text type="secondary" style={{ fontSize: 12, lineHeight: 1.4 }}>
                {pickMsg(isZh, spec.descKey)}
              </Text>
            </button>
          );
        })}
      </div>

      {/* 部分来源降级温和提示（fail-open 透明告知） */}
      {degradedSources.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          closable
          data-testid="artifact-hub-degraded-alert"
          title={pickMsg(isZh, 'degradedTitle')}
          description={pickMsg(isZh, 'degradedDesc', {
            sources: degradedSources
              .map((src) => pickMsg(isZh, sourceVisuals[src].labelKey))
              .join(pickMsg(isZh, 'listSep')),
          })}
        />
      ) : null}

      {/* 统计独立异常时温和提示，不阻断列表 */}
      {statsError && !listError ? (
        <Alert
          type="warning"
          showIcon
          data-testid="artifact-hub-stats-error"
          title={pickMsg(isZh, 'statsErrorTitle')}
          action={
            <Button size="small" onClick={handleRefresh}>
              {pickMsg(isZh, 'retry')}
            </Button>
          }
        />
      ) : null}

      {/* 格式胶囊 + 搜索 + 仅看我的 + 视图切换工具条 */}
      <div className="acf-ah-toolbar-card" data-testid="artifact-hub-toolbar">
        <div
          className="acf-ah-format-row"
          role="group"
          aria-label={pickMsg(isZh, 'formatAll')}
          data-testid="artifact-hub-format-pills"
        >
          {FORMAT_PILL_ORDER.map(({ key, labelKey }) => {
            const active = key === 'all' ? !format : format === key;
            const count = getFormatCount(key);
            return (
              <button
                key={key}
                type="button"
                className="acf-ah-pill"
                data-testid={`artifact-hub-format-${key}`}
                data-active={active ? 'true' : 'false'}
                aria-pressed={active}
                onClick={() => {
                  if (key === 'all') {
                    setFormat(undefined);
                  } else {
                    setFormat((prev) => (prev === key ? undefined : key));
                  }
                  setPage(1);
                }}
              >
                <span>{pickMsg(isZh, labelKey)}</span>
                {count !== null ? (
                  <span
                    style={{
                      fontSize: 11,
                      fontFamily: FONT_STACKS.mono,
                      fontVariantNumeric: 'tabular-nums',
                      padding: '0 6px',
                      borderRadius: 999,
                      background: active ? token.colorBgContainer : token.colorFillTertiary,
                      color: active ? token.colorPrimary : token.colorTextTertiary,
                    }}
                  >
                    {count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="acf-ah-controls-row">
          <div className="acf-ah-controls-left">
            <Input
              allowClear
              maxLength={100}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onPressEnter={() => {
                setAppliedQ(keyword.trim().slice(0, 100));
                setPage(1);
              }}
              prefix={<SearchOutlined style={{ color: token.colorTextQuaternary }} />}
              placeholder={pickMsg(isZh, 'searchPlaceholder')}
              data-testid="artifact-hub-search"
              style={{ width: isMobile ? '100%' : 280 }}
            />

            <Tooltip title={pickMsg(isZh, 'mineTooltip')}>
              <label className="acf-ah-mine-wrap">
                <UserOutlined style={{ color: token.colorTextSecondary }} />
                <span>{pickMsg(isZh, 'mineLabel')}</span>
                <Switch
                  size="small"
                  checked={mine}
                  data-testid="artifact-hub-mine-switch"
                  aria-label={pickMsg(isZh, 'mineLabel')}
                  onChange={(checked) => {
                    setMine(checked);
                    setPage(1);
                  }}
                />
              </label>
            </Tooltip>
          </div>

          <div className="acf-ah-controls-right">
            <Segmented<ArtifactHubViewMode>
              value={viewMode}
              data-testid="artifact-hub-view-toggle"
              onChange={(val) => setViewMode(val)}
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
                  value: 'table',
                  label: (
                    <Space size={4}>
                      <TableOutlined />
                      <span>{pickMsg(isZh, 'viewTable')}</span>
                    </Space>
                  ),
                },
              ]}
            />

            <Button
              icon={<ReloadOutlined />}
              loading={listLoading && Boolean(listData)}
              data-testid="artifact-hub-refresh"
              onClick={handleRefresh}
            >
              {pickMsg(isZh, 'refresh')}
            </Button>
          </div>
        </div>

        {/* 当前筛选结果摘要行 */}
        {listData && !listError ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <Text type="secondary" style={{ fontSize: 12 }} data-testid="artifact-hub-summary">
              {hasActiveFilters
                ? pickMsg(isZh, 'summaryFiltered', { total })
                : pickMsg(isZh, 'summaryTotal', { total })}
            </Text>
            {hasActiveFilters ? (
              <Button
                type="link"
                size="small"
                style={{ padding: 0, height: 'auto', fontSize: 12 }}
                data-testid="artifact-hub-clear-filters"
                onClick={handleResetFilters}
              >
                {pickMsg(isZh, 'resetFilters')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 主体：卡片网格 / 表格 / 骨架 / 空态 / 错误 */}
      {renderBody()}

      {/* 内嵌 ArtifactRichViewer 的统一安全预览抽屉 */}
      <HubPreviewDrawer
        items={items}
        activeIndex={activeIndex}
        isZh={isZh}
        isMobile={isMobile}
        token={token}
        sourceVisuals={sourceVisuals}
        copiedId={copiedId}
        downloadingUrl={downloadingUrl}
        onNavigateItem={(nextIdx) => {
          const next = items[nextIdx];
          if (next) setActiveCompositeId(next.compositeId);
        }}
        onNavigateProvenance={onNavigate}
        onClose={() => setActiveCompositeId(null)}
        onCopyPath={(target) => void handleCopyPath(target)}
        onCopySha={(sha) => void handleCopySha(sha)}
        onDownload={handleDownload}
      />
    </section>
  );
}

export default ArtifactHubPanel;
