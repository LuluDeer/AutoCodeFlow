// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 3011 > 900、SessionWorkspaceCanvasPanel@L1049 函数体 2133 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Drawer,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Select,
  Space,
  Spin,
  Switch,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import {
  AppstoreOutlined,
  BookOutlined,
  BranchesOutlined,
  CheckOutlined,
  CheckSquareOutlined,
  CodeOutlined,
  CopyOutlined,
  DeleteOutlined,
  DiffOutlined,
  EditOutlined,
  ExportOutlined,
  EyeOutlined,
  FileMarkdownOutlined,
  FileTextOutlined,
  HistoryOutlined,
  Html5Outlined,
  LinkOutlined,
  PartitionOutlined,
  PlusOutlined,
  PushpinFilled,
  PushpinOutlined,
  ReloadOutlined,
  RocketOutlined,
  RollbackOutlined,
  SafetyCertificateOutlined,
  SaveOutlined,
  ScheduleOutlined,
  SearchOutlined,
  TableOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  SESSION_WORKSPACE_ARTIFACT_TYPES,
  SESSION_WORKSPACE_KB_SENSITIVITIES,
  SESSION_WORKSPACE_KB_VISIBILITIES,
  SESSION_WORKSPACE_MAX_CHANGE_NOTE_LENGTH,
  SESSION_WORKSPACE_MAX_CONTENT_LENGTH,
  SESSION_WORKSPACE_MAX_LANGUAGE_LENGTH,
  SESSION_WORKSPACE_MAX_SUMMARY_LENGTH,
  SESSION_WORKSPACE_MAX_TAGS,
  SESSION_WORKSPACE_MAX_TITLE_LENGTH,
  appendChecklistLine,
  compareSessionWorkspaceItems,
  createSessionWorkspaceItem,
  deleteSessionWorkspaceItem,
  diffSessionWorkspaceItem,
  getSessionWorkspaceItem,
  listSessionWorkspaceItems,
  parseChecklistDocument,
  parseWorkspaceVersionConflict,
  pinSessionWorkspaceItem,
  promoteSessionWorkspaceItem,
  restoreSessionWorkspaceVersion,
  toggleChecklistLine,
  updateSessionWorkspaceItem,
} from '../../api/sessionWorkspace';
import { useIsMobile } from '../../hooks/useIsMobile';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { getErrMsg, showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import MarkdownView from '../MarkdownView';
import CodeBlockCard from '../markdown/CodeBlockCard';
import MermaidDiagramCard from '../markdown/MermaidDiagramCard';
import CsvTablePreview from '../rich-preview/CsvTablePreview';
import DiffCodePreview from '../rich-preview/DiffCodePreview';
import JsonTreePreview from '../rich-preview/JsonTreePreview';
import SandboxedHtmlPreview from '../rich-preview/SandboxedHtmlPreview';
import './session-workspace-canvas.css';

const { Text } = Typography;

// ── 契约类型单源定义（由 `api/sessionWorkspace.ts` 重导出，遵循 `check-web-type-drift`） ──

/** 画布支持的产物类型（与后端 `SESSION_WORKSPACE_ARTIFACT_TYPES` 严格一致）。 */
export type SessionWorkspaceArtifactType =
  | 'markdown'
  | 'code'
  | 'json'
  | 'csv'
  | 'mermaid'
  | 'checklist'
  | 'html_preview';

/** 企业资产沉淀目标类型（与后端 `SESSION_WORKSPACE_PROMOTE_TARGETS` 严格一致）。 */
export type SessionWorkspacePromoteTarget = 'kb_doc' | 'sop_draft' | 'task_draft';

/** 知识库文档可见范围（与后端 `KB_DOC_VISIBILITIES` 严格一致）。 */
export type SessionWorkspaceKbVisibility = 'private' | 'project' | 'authenticated';

/** 知识库文档敏感级（与后端 `KB_DOC_SENSITIVITIES` 严格一致）。 */
export type SessionWorkspaceKbSensitivity = 'public' | 'internal' | 'confidential';

/** 请求级 Axios 透传配置子集。 */
export interface SessionWorkspaceRequestConfig {
  signal?: AbortSignal;
  skipGlobalToast?: boolean;
  skipRetry?: boolean;
}

/** 产物轻量结构化元数据（与后端 `WorkspaceArtifactMetadata` 对齐）。 */
export interface SessionWorkspaceArtifactMetadata {
  lineCount: number;
  charCount: number;
  contentSha256: string;
  checklist?: {
    totalItems: number;
    checkedItems: number;
    uncheckedItems: number;
  };
  csv?: {
    rowCount: number;
    columnCount: number;
    headers: string[];
  };
  json?: {
    valid: boolean;
    topLevelKind: 'object' | 'array' | 'primitive' | 'invalid';
    keyCount?: number;
    itemCount?: number;
  };
  mermaid?: {
    diagramType: string | null;
  };
  htmlPreview?: {
    sandboxRecommended: true;
    hasScriptTag: boolean;
    hasInlineEventHandler: boolean;
  };
}

/** 不可变修订快照（与后端 `WorkspaceArtifactRevisionDto` 对齐）。 */
export interface SessionWorkspaceArtifactRevision {
  version: number;
  title: string;
  artifactType: SessionWorkspaceArtifactType;
  language: string | null;
  content: string;
  summary: string | null;
  contentSha256: string;
  lineCount: number;
  charCount: number;
  changeNote: string | null;
  restoredFromVersion: number | null;
  createdAt: string;
  createdByUserId: number | null;
  createdByUsername: string | null;
}

/** 企业资产沉淀血缘记录（与后端 `WorkspacePromotedAssetRecordDto` 对齐）。 */
export interface SessionWorkspacePromotedAssetRecord {
  target: SessionWorkspacePromoteTarget;
  mode: 'created' | 'prefill';
  assetId: string | null;
  assetUrl: string | null;
  title: string;
  sourceVersion: number;
  promotedAt: string;
  promotedByUserId: number | null;
  promotedByUsername: string | null;
}

/** 会话画布产物列表项视图（与后端 `SessionWorkspaceItemViewDto` 对齐）。 */
export interface SessionWorkspaceItemView {
  id: string;
  sessionId: string;
  ownerUserId: number | null;
  title: string;
  artifactType: SessionWorkspaceArtifactType;
  language: string | null;
  content: string;
  summary: string | null;
  tags: string[];
  sourceStepSeq: number | null;
  pinned: boolean;
  pinOrder: number;
  pinnedAt: string | null;
  version: number;
  revisionCount: number;
  availableVersions: number[];
  metadata: SessionWorkspaceArtifactMetadata;
  promotedAssets: SessionWorkspacePromotedAssetRecord[];
  updatedByUserId: number | null;
  createdAt: string;
  updatedAt: string;
  revisions?: SessionWorkspaceArtifactRevision[];
}

/** 会话画布产物详情视图（与后端 `SessionWorkspaceItemDetailDto` 对齐）。 */
export interface SessionWorkspaceItemDetail extends SessionWorkspaceItemView {
  revisions: SessionWorkspaceArtifactRevision[];
}

/** `GET /api/agent/sessions/:sessionId/workspace-items` 响应体。 */
export interface SessionWorkspaceItemListResponse {
  sessionId: string;
  total: number;
  pinnedCount: number;
  items: SessionWorkspaceItemView[];
}

/** `DELETE /api/agent/sessions/:sessionId/workspace-items/:itemId` 响应体。 */
export interface DeleteSessionWorkspaceItemResponse {
  deleted: true;
  id: string;
  sessionId: string;
}

/** Diff 单行结构（与后端 `WorkspaceDiffLineDto` 对齐）。 */
export interface SessionWorkspaceDiffLine {
  type: 'context' | 'add' | 'remove';
  text: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

/** Diff Hunk 结构（与后端 `WorkspaceDiffHunkDto` 对齐）。 */
export interface SessionWorkspaceDiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: SessionWorkspaceDiffLine[];
}

/** Diff 统计信息（与后端 `WorkspaceDiffStatsDto` 对齐）。 */
export interface SessionWorkspaceDiffStats {
  additions: number;
  deletions: number;
  unchanged: number;
  totalChanges: number;
  fromLineCount: number;
  toLineCount: number;
  hunkCount: number;
  fallbackBlockDiff: boolean;
}

/** `GET /api/agent/sessions/:sessionId/workspace-items/:itemId/diff` 响应体。 */
export interface SessionWorkspaceDiffResponse {
  itemId: string;
  sessionId: string;
  fromVersion: number;
  toVersion: number;
  fromTitle: string;
  toTitle: string;
  titleChanged: boolean;
  fromArtifactType: SessionWorkspaceArtifactType;
  toArtifactType: SessionWorkspaceArtifactType;
  artifactTypeChanged: boolean;
  fromCreatedAt: string;
  toCreatedAt: string;
  stats: SessionWorkspaceDiffStats;
  hunks: SessionWorkspaceDiffHunk[];
  unifiedDiff: string;
}

/** 沉淀来源血缘对象（与后端 `WorkspacePromoteProvenanceDto` 对齐）。 */
export interface SessionWorkspacePromoteProvenance {
  sourceType: 'session_workspace_item';
  sessionId: string;
  sessionTitle: string | null;
  itemId: string;
  itemTitle: string;
  itemVersion: number;
  artifactType: SessionWorkspaceArtifactType;
  language: string | null;
  sourceStepSeq: number | null;
  contentSha256: string;
  promotedAt: string;
  promotedByUserId: number | null;
  promotedByUsername: string | null;
}

/** `POST /api/agent/sessions/:sessionId/workspace-items/:itemId/promote` 响应体。 */
export interface SessionWorkspacePromoteResponse {
  target: SessionWorkspacePromoteTarget;
  mode: 'created' | 'prefill';
  created: boolean;
  assetId: string | null;
  assetUrl: string | null;
  targetEndpoint: string;
  provenance: SessionWorkspacePromoteProvenance;
  payload: Record<string, unknown>;
  createdAsset?: Record<string, unknown> | null;
}

/** 列表查询参数（与后端 `ListSessionWorkspaceItemsQueryDto` 对齐）。 */
export interface ListSessionWorkspaceItemsParams {
  artifactType?: SessionWorkspaceArtifactType;
  pinned?: boolean;
  tag?: string;
  search?: string;
  includeRevisions?: boolean;
}

/** 创建产物请求体（与后端 `CreateSessionWorkspaceItemDto` 对齐）。 */
export interface CreateSessionWorkspaceItemPayload {
  title: string;
  artifactType?: SessionWorkspaceArtifactType;
  language?: string | null;
  content: string;
  summary?: string | null;
  tags?: string[];
  sourceStepSeq?: number | null;
  pinned?: boolean;
  pinOrder?: number;
  changeNote?: string;
}

/** 更新产物请求体（与后端 `UpdateSessionWorkspaceItemDto` 对齐）。 */
export interface UpdateSessionWorkspaceItemPayload {
  title?: string;
  artifactType?: SessionWorkspaceArtifactType;
  language?: string | null;
  content?: string;
  summary?: string | null;
  tags?: string[];
  sourceStepSeq?: number | null;
  pinned?: boolean;
  pinOrder?: number;
  changeNote?: string;
  expectedVersion?: number;
}

/** `pinSessionWorkspaceItem` 可选扩展参数。 */
export interface PinSessionWorkspaceItemOptions extends SessionWorkspaceRequestConfig {
  pinOrder?: number;
}

/** `restoreSessionWorkspaceVersion` 可选扩展参数。 */
export interface RestoreSessionWorkspaceVersionOptions extends SessionWorkspaceRequestConfig {
  changeNote?: string;
}

/** `diffSessionWorkspaceItem` 可选扩展参数。 */
export interface DiffSessionWorkspaceItemOptions extends SessionWorkspaceRequestConfig {
  contextLines?: number;
}

/** `promoteSessionWorkspaceItem` 可选业务覆盖字段（对齐 `PromoteSessionWorkspaceItemDto`）。 */
export interface PromoteSessionWorkspaceItemOptions {
  title?: string;
  folder?: string;
  tags?: string[];
  visibility?: SessionWorkspaceKbVisibility;
  projectId?: string;
  sensitivity?: SessionWorkspaceKbSensitivity;
  slug?: string;
  applicationId?: string;
  runtime?: string;
  triggerType?: string;
  includeProvenanceFooter?: boolean;
}

/** `POST /promote` 完整请求体。 */
export interface PromoteSessionWorkspaceItemPayload extends PromoteSessionWorkspaceItemOptions {
  target: SessionWorkspacePromoteTarget;
  dryRun?: boolean;
}

/** 乐观锁冲突解析结果。 */
export interface SessionWorkspaceVersionConflict {
  currentVersion: number | null;
  expectedVersion: number | null;
}

/** 清单解析单行模型。 */
export interface ChecklistDocumentLine {
  kind: 'item' | 'heading' | 'text' | 'blank';
  lineIndex: number;
  checked: boolean;
  text: string;
  indent: number;
}

/** 清单解析汇总模型。 */
export interface ChecklistDocumentSummary {
  lines: ChecklistDocumentLine[];
  totalItems: number;
  checkedItems: number;
  uncheckedItems: number;
}

/** 嵌入式分栏工作画布面板 Props（可直接挂载至工作台右侧分栏）。 */
export interface SessionWorkspaceCanvasPanelProps {
  /** 目标会话 UUID；为空时呈现引导空态。 */
  sessionId: string | null | undefined;
  /** 可选会话标题，用于头部与沉淀血缘辅助展示。 */
  sessionTitle?: string | null;
  /** 是否处于嵌入式分栏模式（增加外框与紧凑顶栏）。 */
  embedded?: boolean;
  /** 嵌入式模式下的关闭回调（可选）。 */
  onClose?: () => void;
  /** 可选默认选中的产物 ID。 */
  initialItemId?: string | null;
  /** 外部刷新触发器（递增或变化时刷新列表）。 */
  refreshKey?: number | string;
  /** 画布产物发生增删改、置顶或沉淀后回调通知宿主（含当前产物计数）。 */
  onItemsChanged?: (stats: { total: number; pinnedCount: number }) => void;
}

/** 会话画布抽屉 Props（支持 Drawer 抽屉态与 `embedded` 内嵌分栏态）。 */
export interface SessionWorkspaceCanvasDrawerProps extends SessionWorkspaceCanvasPanelProps {
  /** Drawer 模式下是否打开。 */
  open: boolean;
  /** 关闭抽屉回调。 */
  onClose: () => void;
  /** 抽屉桌面端宽度（默认 760）。 */
  width?: number;
}

// ── 双语文案字典（避免未定义 i18n key 触碰 i18n-source-guard） ────────────────

type DetailTabKey = 'preview' | 'edit' | 'revisions' | 'promote';

interface WorkspaceCanvasCopy {
  drawerTitle: string;
  noSessionTitle: string;
  noSessionDesc: string;
  newArtifact: string;
  refresh: string;
  searchPlaceholder: string;
  allTypes: string;
  pinnedOnly: string;
  pinnedOnlyTip: string;
  countSummary: (total: number, pinned: number) => string;
  emptyListTitle: string;
  emptyListFiltered: string;
  emptySelectHint: string;
  createFirstBtn: string;
  pinTip: string;
  unpinTip: string;
  pinnedBadge: string;
  promotedBadge: (n: number) => string;
  sourceStepTag: (seq: number) => string;
  copyContent: string;
  copied: string;
  copyFailed: string;
  deleteBtn: string;
  deleteConfirmTitle: string;
  deleteConfirmDesc: string;
  confirmDelete: string;
  cancel: string;
  deletedToast: string;
  pinnedToast: string;
  unpinnedToast: string;
  loadListError: string;
  retry: string;
  tabs: Record<DetailTabKey, string>;
  typeLabels: Record<SessionWorkspaceArtifactType, string>;
  // Preview
  emptyContent: string;
  checklistProgress: (done: number, total: number) => string;
  checklistEmptyHint: string;
  checklistSaving: string;
  checklistAddPlaceholder: string;
  checklistAddBtn: string;
  checklistSavedToast: string;
  htmlSandboxWarning: string;
  jsonInvalidHint: string;
  // Edit
  fieldTitle: string;
  fieldTitlePlaceholder: string;
  fieldType: string;
  fieldLanguage: string;
  fieldLanguagePlaceholder: string;
  fieldSummary: string;
  fieldSummaryPlaceholder: string;
  fieldTags: string;
  fieldTagsPlaceholder: string;
  fieldChangeNote: string;
  fieldChangeNotePlaceholder: string;
  fieldContent: string;
  fieldContentPlaceholder: string;
  fieldPinnedOnCreate: string;
  unsavedBadge: string;
  resetDraft: string;
  saveRevision: (nextVersion: number) => string;
  saving: string;
  savedToast: (version: number) => string;
  titleRequiredToast: string;
  conflictTitle: string;
  conflictDesc: (current: number | null, expected: number | null) => string;
  conflictReloadBtn: string;
  conflictOverwriteBtn: string;
  lineCharStats: (lines: number, chars: number) => string;
  // Create modal
  createModalTitle: string;
  createSubmitBtn: string;
  createdToast: string;
  useStarterBtn: string;
  // Revisions & Diff
  revCompareFrom: string;
  revCompareTo: string;
  revCompareBtn: string;
  revNoHistoryDiff: string;
  revNoContentDiff: string;
  revTitleChanged: (from: string, to: string) => string;
  revTypeChanged: (from: string, to: string) => string;
  revFallbackBlockNote: string;
  revStats: (add: number, del: number, unchanged: number, hunks: number) => string;
  revHistoryHeading: (count: number, max: number) => string;
  revCurrentTag: string;
  revRestoredFrom: (v: number) => string;
  revCompareWithLatest: string;
  revRestoreBtn: string;
  revRestoreConfirmTitle: (v: number) => string;
  revRestoreConfirmDesc: (v: number, next: number) => string;
  revRestoredToast: (from: number, next: number) => string;
  // Promote
  provenanceHeading: string;
  provenanceSession: string;
  provenanceArtifact: string;
  provenanceSha: string;
  promoteOptionsTitle: string;
  promoteOverrideTitle: string;
  promoteOverrideTitlePlaceholder: string;
  promoteFolder: string;
  promoteVisibility: string;
  promoteProjectId: string;
  promoteProjectIdPlaceholder: string;
  promoteSensitivity: string;
  promoteFooterSwitch: string;
  promoteProjectIdRequired: string;
  visibilityLabels: Record<SessionWorkspaceKbVisibility, string>;
  sensitivityLabels: Record<SessionWorkspaceKbSensitivity, string>;
  promoteKbTitle: string;
  promoteKbDesc: string;
  promoteKbAction: string;
  promoteSopTitle: string;
  promoteSopDesc: string;
  promoteSopAction: string;
  promoteTaskTitle: string;
  promoteTaskDesc: string;
  promoteTaskAction: string;
  promoteKbSuccessTitle: string;
  promoteDraftSuccessTitle: (target: string) => string;
  promoteOpenAsset: string;
  promoteCopyPayload: string;
  promoteCopiedPayloadToast: string;
  promoteKbCreatedToast: string;
  promoteHistoryHeading: (count: number) => string;
  promoteHistoryEmpty: string;
  promoteModeCreated: string;
  promoteModePrefill: string;
  targetLabels: Record<SessionWorkspacePromoteTarget, string>;
  closePanel: string;
}

const ZH_COPY: WorkspaceCanvasCopy = {
  drawerTitle: '会话工作画布',
  noSessionTitle: '未选中活动会话',
  noSessionDesc: '请先在工作台打开或创建一条对话会话，即可实时收集、编辑、对比并沉淀画布产物。',
  newArtifact: '新建产物',
  refresh: '刷新',
  searchPlaceholder: '搜索标题、标签或正文…',
  allTypes: '全部类型',
  pinnedOnly: '已置顶',
  pinnedOnlyTip: '仅显示已置顶产物',
  countSummary: (total, pinned) => `共 ${total} 项 · 置顶 ${pinned}`,
  emptyListTitle: '当前会话尚无画布产物',
  emptyListFiltered: '未找到匹配的画布产物',
  emptySelectHint: '从左侧选择一个产物，或点击「新建产物」开始协作',
  createFirstBtn: '创建首个产物',
  pinTip: '置顶到画布顶部',
  unpinTip: '取消置顶',
  pinnedBadge: '置顶',
  promotedBadge: (n) => `已沉淀 ${n}`,
  sourceStepTag: (seq) => `步骤 #${seq}`,
  copyContent: '复制正文',
  copied: '已复制',
  copyFailed: '复制失败，请检查剪贴板权限',
  deleteBtn: '删除',
  deleteConfirmTitle: '确认删除该画布产物？',
  deleteConfirmDesc: '删除后该产物及其历史修订记录将一并移除，不可撤销。',
  confirmDelete: '确认删除',
  cancel: '取消',
  deletedToast: '已删除画布产物',
  pinnedToast: '已置顶到画布顶部',
  unpinnedToast: '已取消置顶',
  loadListError: '加载会话画布产物失败',
  retry: '重试',
  tabs: {
    preview: '预览',
    edit: '编辑',
    revisions: '版本与对比',
    promote: '资产沉淀',
  },
  typeLabels: {
    markdown: 'Markdown',
    code: '代码',
    json: 'JSON',
    csv: 'CSV 表格',
    mermaid: 'Mermaid 图表',
    checklist: '交互清单',
    html_preview: 'HTML 沙箱',
  },
  emptyContent: '当前产物正文为空，请切换到「编辑」页签编写内容。',
  checklistProgress: (done, total) => `已完成 ${done} / ${total} 项`,
  checklistEmptyHint: '未检测到 `- [ ]` 待办条目，可在下方直接新增或切到「编辑」维护。',
  checklistSaving: '正在同步勾选状态…',
  checklistAddPlaceholder: '输入待办事项并按回车添加…',
  checklistAddBtn: '添加',
  checklistSavedToast: '清单状态已保存',
  htmlSandboxWarning:
    '该 HTML 包含脚本或内联事件，预览已强制运行于独立沙箱（sandbox="allow-scripts"，禁止同源访问）。',
  jsonInvalidHint: '当前 JSON 语法暂不合法，已降级展示原文；可切到「编辑」修复。',
  fieldTitle: '产物标题',
  fieldTitlePlaceholder: '例如：支付超时故障根因分析（RCA）',
  fieldType: '产物类型',
  fieldLanguage: '语言标识（可选）',
  fieldLanguagePlaceholder: 'sql / ts / python',
  fieldSummary: '简短摘要（可选）',
  fieldSummaryPlaceholder: '一句话概括产物结论或用途',
  fieldTags: '标签（最多 12 个）',
  fieldTagsPlaceholder: '输入标签后按回车',
  fieldChangeNote: '本次修订说明（可选）',
  fieldChangeNotePlaceholder: '例如：补充慢查询索引建议与回滚步骤',
  fieldContent: '正文内容',
  fieldContentPlaceholder: '在此编写 Markdown、代码、JSON、CSV、Mermaid、清单或 HTML…',
  fieldPinnedOnCreate: '创建后立即置顶',
  unsavedBadge: '有未保存更改',
  resetDraft: '还原',
  saveRevision: (nextVersion) => `保存为 v${nextVersion}`,
  saving: '保存中…',
  savedToast: (version) => `已保存为新版本 v${version}`,
  titleRequiredToast: '请输入产物标题',
  conflictTitle: '检测到乐观锁版本冲突',
  conflictDesc: (current, expected) =>
    `服务端最新版本为 ${current ? `v${current}` : '更新版本'}，而当前编辑基于 ${expected ? `v${expected}` : '旧版本'}。可重新加载最新版本，或强制以当前草稿覆盖生成新版本。`,
  conflictReloadBtn: '加载最新版本',
  conflictOverwriteBtn: '强制覆盖保存',
  lineCharStats: (lines, chars) =>
    `${lines} 行 · ${new Intl.NumberFormat().format(chars)} / ${new Intl.NumberFormat().format(SESSION_WORKSPACE_MAX_CONTENT_LENGTH)} 字符`,
  createModalTitle: '新建会话画布产物',
  createSubmitBtn: '创建产物（v1）',
  createdToast: '已创建画布产物',
  useStarterBtn: '填入示例模板',
  revCompareFrom: '基准版本',
  revCompareTo: '目标版本',
  revCompareBtn: '对比',
  revNoHistoryDiff: '当前仅有 1 个修订版本；保存新修订后即可查看逐行与分栏 Diff。',
  revNoContentDiff: '所选两个版本的正文内容完全一致。',
  revTitleChanged: (from, to) => `标题变更：「${from}」 → 「${to}」`,
  revTypeChanged: (from, to) => `类型变更：${from} → ${to}`,
  revFallbackBlockNote: '文本差异较大，已自动采用公共前后缀块级对比模式。',
  revStats: (add, del, unchanged, hunks) =>
    `+${add} / -${del} · 未变 ${unchanged} 行 · ${hunks} 个变更块`,
  revHistoryHeading: (count, max) => `修订历史（保留最近 ${count} / ${max} 版）`,
  revCurrentTag: '当前版本',
  revRestoredFrom: (v) => `由 v${v} 恢复`,
  revCompareWithLatest: '与最新对比',
  revRestoreBtn: '恢复此版本',
  revRestoreConfirmTitle: (v) => `确认恢复到历史版本 v${v}？`,
  revRestoreConfirmDesc: (v, next) =>
    `将把 v${v} 的标题、类型与正文作为全新版本 v${next} 追加保存，不会覆盖任何既有历史。`,
  revRestoredToast: (from, next) => `已从 v${from} 恢复为新版本 v${next}`,
  provenanceHeading: '来源血缘凭证（自动附带）',
  provenanceSession: '来源会话',
  provenanceArtifact: '产物版本',
  provenanceSha: '内容摘要',
  promoteOptionsTitle: '沉淀目标配置',
  promoteOverrideTitle: '目标资产名称（留空沿用产物标题）',
  promoteOverrideTitlePlaceholder: '可选：自定义沉淀后的文档 / SOP / 任务名称',
  promoteFolder: '知识库目录',
  promoteVisibility: '知识库可见范围',
  promoteProjectId: '归属项目 UUID',
  promoteProjectIdPlaceholder: 'visibility=project 时必填项目 UUID',
  promoteSensitivity: '敏感级别',
  promoteFooterSwitch: '附带来源会话与 SHA-256 血缘尾注',
  promoteProjectIdRequired: '可见范围为「指定项目」时请填写项目 UUID',
  visibilityLabels: {
    private: '仅本人可见（私密草稿）',
    project: '指定项目可见',
    authenticated: '组织内已登录成员可见',
  },
  sensitivityLabels: {
    public: '公开',
    internal: '内部',
    confidential: '机密',
  },
  promoteKbTitle: '沉淀为知识库文档',
  promoteKbDesc: '直接落库创建知识库文档草稿并返回直达链接，自动记录血缘。',
  promoteKbAction: '一键保存到知识库',
  promoteSopTitle: '生成 SOP 草稿载荷',
  promoteSopDesc: '组装带来源血缘的 `POST /api/sops` 结构化 JSON 并一键复制。',
  promoteSopAction: '复制 SOP 草稿载荷',
  promoteTaskTitle: '生成任务草稿载荷',
  promoteTaskDesc: '按语言自动推断运行时，生成安全暂停态 `POST /api/tasks` 载荷并复制。',
  promoteTaskAction: '复制任务草稿载荷',
  promoteKbSuccessTitle: '已成功保存至企业知识库',
  promoteDraftSuccessTitle: (target) => `已生成并复制 ${target} 预填载荷`,
  promoteOpenAsset: '打开目标页面',
  promoteCopyPayload: '复制 JSON 载荷',
  promoteCopiedPayloadToast: '已复制沉淀载荷 JSON 到剪贴板',
  promoteKbCreatedToast: '已创建知识库文档并记录血缘',
  promoteHistoryHeading: (count) => `历史沉淀血缘记录（${count}）`,
  promoteHistoryEmpty: '尚无资产沉淀记录，点击上方任意卡片即可一键沉淀。',
  promoteModeCreated: '已落库',
  promoteModePrefill: '预填载荷',
  targetLabels: {
    kb_doc: '知识库文档',
    sop_draft: 'SOP 草稿',
    task_draft: '任务草稿',
  },
  closePanel: '收起画布',
};

const EN_COPY: WorkspaceCanvasCopy = {
  drawerTitle: 'Session Workspace Canvas',
  noSessionTitle: 'No active session selected',
  noSessionDesc:
    'Open or start a workbench conversation to pin, edit, diff, and promote live artifacts.',
  newArtifact: 'New Artifact',
  refresh: 'Refresh',
  searchPlaceholder: 'Search title, tags, or content…',
  allTypes: 'All types',
  pinnedOnly: 'Pinned',
  pinnedOnlyTip: 'Show pinned artifacts only',
  countSummary: (total, pinned) => `${total} items · ${pinned} pinned`,
  emptyListTitle: 'No canvas artifacts in this session yet',
  emptyListFiltered: 'No artifacts match the active filters',
  emptySelectHint: 'Select an artifact on the left or click "New Artifact" to start.',
  createFirstBtn: 'Create First Artifact',
  pinTip: 'Pin to top of canvas',
  unpinTip: 'Unpin artifact',
  pinnedBadge: 'Pinned',
  promotedBadge: (n) => `Promoted ${n}`,
  sourceStepTag: (seq) => `Step #${seq}`,
  copyContent: 'Copy Raw',
  copied: 'Copied',
  copyFailed: 'Copy failed — check clipboard permissions',
  deleteBtn: 'Delete',
  deleteConfirmTitle: 'Delete this workspace artifact?',
  deleteConfirmDesc: 'The artifact and its revision history will be permanently removed.',
  confirmDelete: 'Delete',
  cancel: 'Cancel',
  deletedToast: 'Workspace artifact deleted',
  pinnedToast: 'Pinned to top of canvas',
  unpinnedToast: 'Unpinned artifact',
  loadListError: 'Failed to load workspace artifacts',
  retry: 'Retry',
  tabs: {
    preview: 'Preview',
    edit: 'Edit',
    revisions: 'Revisions & Diff',
    promote: 'Promote Asset',
  },
  typeLabels: {
    markdown: 'Markdown',
    code: 'Code',
    json: 'JSON',
    csv: 'CSV Table',
    mermaid: 'Mermaid',
    checklist: 'Checklist',
    html_preview: 'HTML Sandbox',
  },
  emptyContent: 'This artifact has no content yet. Switch to Edit to compose.',
  checklistProgress: (done, total) => `${done} / ${total} completed`,
  checklistEmptyHint:
    'No `- [ ]` checklist lines found yet. Add one below or edit the raw source.',
  checklistSaving: 'Saving checklist state…',
  checklistAddPlaceholder: 'Add a checklist item and press Enter…',
  checklistAddBtn: 'Add',
  checklistSavedToast: 'Checklist updated',
  htmlSandboxWarning:
    'Script tags or inline handlers detected. Preview runs inside an isolated iframe (sandbox="allow-scripts", no same-origin access).',
  jsonInvalidHint: 'Invalid JSON syntax — showing raw source. Switch to Edit to fix.',
  fieldTitle: 'Title',
  fieldTitlePlaceholder: 'e.g. Payment Timeout Root Cause Analysis',
  fieldType: 'Artifact Type',
  fieldLanguage: 'Language (optional)',
  fieldLanguagePlaceholder: 'sql / ts / python',
  fieldSummary: 'Summary (optional)',
  fieldSummaryPlaceholder: 'Short one-line takeaway or purpose',
  fieldTags: 'Tags (up to 12)',
  fieldTagsPlaceholder: 'Type a tag and press Enter',
  fieldChangeNote: 'Revision Note (optional)',
  fieldChangeNotePlaceholder: 'e.g. Added index recommendation and rollback step',
  fieldContent: 'Content',
  fieldContentPlaceholder: 'Write Markdown, code, JSON, CSV, Mermaid, checklist, or HTML…',
  fieldPinnedOnCreate: 'Pin immediately after creating',
  unsavedBadge: 'Unsaved changes',
  resetDraft: 'Reset',
  saveRevision: (nextVersion) => `Save as v${nextVersion}`,
  saving: 'Saving…',
  savedToast: (version) => `Saved revision v${version}`,
  titleRequiredToast: 'Please enter a title',
  conflictTitle: 'Optimistic Lock Version Conflict',
  conflictDesc: (current, expected) =>
    `Server is at ${current ? `v${current}` : 'a newer version'}, while your draft is based on ${expected ? `v${expected}` : 'an older version'}. Reload the latest revision or overwrite intentionally.`,
  conflictReloadBtn: 'Reload Latest',
  conflictOverwriteBtn: 'Force Overwrite',
  lineCharStats: (lines, chars) =>
    `${lines} lines · ${new Intl.NumberFormat().format(chars)} / ${new Intl.NumberFormat().format(SESSION_WORKSPACE_MAX_CONTENT_LENGTH)} chars`,
  createModalTitle: 'New Session Workspace Artifact',
  createSubmitBtn: 'Create Artifact (v1)',
  createdToast: 'Workspace artifact created',
  useStarterBtn: 'Insert Starter',
  revCompareFrom: 'From',
  revCompareTo: 'To',
  revCompareBtn: 'Diff',
  revNoHistoryDiff: 'Only 1 revision exists so far. Save a new revision to compare diffs.',
  revNoContentDiff: 'No content differences between the selected revisions.',
  revTitleChanged: (from, to) => `Title changed: "${from}" → "${to}"`,
  revTypeChanged: (from, to) => `Type changed: ${from} → ${to}`,
  revFallbackBlockNote:
    'Large diff detected — switched to common-prefix/suffix block diff mode.',
  revStats: (add, del, unchanged, hunks) =>
    `+${add} / -${del} · ${unchanged} unchanged · ${hunks} hunks`,
  revHistoryHeading: (count, max) => `Revision History (${count} / ${max} retained)`,
  revCurrentTag: 'Current',
  revRestoredFrom: (v) => `Restored from v${v}`,
  revCompareWithLatest: 'Diff vs Latest',
  revRestoreBtn: 'Restore',
  revRestoreConfirmTitle: (v) => `Restore revision v${v}?`,
  revRestoreConfirmDesc: (v, next) =>
    `This appends v${v}'s title, type, and content as a new revision v${next} without overwriting history.`,
  revRestoredToast: (from, next) => `Restored v${from} as v${next}`,
  provenanceHeading: 'Asset Provenance (Attached Automatically)',
  provenanceSession: 'Session',
  provenanceArtifact: 'Artifact',
  provenanceSha: 'SHA-256',
  promoteOptionsTitle: 'Promotion Options',
  promoteOverrideTitle: 'Target Asset Title (optional override)',
  promoteOverrideTitlePlaceholder: 'Leave blank to use the artifact title',
  promoteFolder: 'KB Folder',
  promoteVisibility: 'KB Visibility',
  promoteProjectId: 'Project UUID',
  promoteProjectIdPlaceholder: 'Required when visibility = project',
  promoteSensitivity: 'Sensitivity',
  promoteFooterSwitch: 'Include session & SHA-256 provenance footer',
  promoteProjectIdRequired: 'Project UUID is required when visibility is set to Project',
  visibilityLabels: {
    private: 'Private (Owner Only)',
    project: 'Project Scoped',
    authenticated: 'All Signed-in Members',
  },
  sensitivityLabels: {
    public: 'Public',
    internal: 'Internal',
    confidential: 'Confidential',
  },
  promoteKbTitle: 'Promote to Knowledge Base',
  promoteKbDesc: 'Create a real KB document draft directly and link provenance.',
  promoteKbAction: 'Save to Knowledge Base',
  promoteSopTitle: 'Copy SOP Draft Payload',
  promoteSopDesc: 'Build a provenance-tagged POST /api/sops payload and copy JSON.',
  promoteSopAction: 'Copy SOP Draft Payload',
  promoteTaskTitle: 'Copy Task Draft Payload',
  promoteTaskDesc: 'Infer runtime and copy a paused manual POST /api/tasks payload.',
  promoteTaskAction: 'Copy Task Draft Payload',
  promoteKbSuccessTitle: 'Saved to Knowledge Base',
  promoteDraftSuccessTitle: (target) => `Generated & copied ${target} payload`,
  promoteOpenAsset: 'Open Destination',
  promoteCopyPayload: 'Copy JSON Payload',
  promoteCopiedPayloadToast: 'Promotion payload JSON copied to clipboard',
  promoteKbCreatedToast: 'Knowledge Base document created with provenance',
  promoteHistoryHeading: (count) => `Promotion Provenance Log (${count})`,
  promoteHistoryEmpty: 'No promotions recorded yet. Use any action above to promote this artifact.',
  promoteModeCreated: 'Created',
  promoteModePrefill: 'Prefill',
  targetLabels: {
    kb_doc: 'Knowledge Base Doc',
    sop_draft: 'SOP Draft',
    task_draft: 'Task Draft',
  },
  closePanel: 'Close canvas',
};

// ── 产物类型视觉元信息与示例模板 ─────────────────────────────────────────────

const STARTER_TEMPLATES: Record<SessionWorkspaceArtifactType, { language: string; content: string }> = {
  markdown: {
    language: '',
    content: '## Summary\n\n- Key finding 1\n- Key finding 2\n\n### Next Steps\n\n1. Verify in staging\n2. Roll out gradually\n',
  },
  code: {
    language: 'sql',
    content: '-- Inspect slow queries over the last 15 minutes\nSELECT query_id, mean_exec_time_ms, calls\nFROM pg_stat_statements\nORDER BY mean_exec_time_ms DESC\nLIMIT 20;\n',
  },
  json: {
    language: 'json',
    content: JSON.stringify(
      {
        service: 'checkout-api',
        thresholdMs: 500,
        rollbackReady: true,
        owners: ['oncall-payments'],
      },
      null,
      2,
    ),
  },
  csv: {
    language: 'csv',
    content: 'service,p95_ms,error_rate,status\ncheckout-api,412,0.008,degraded\npayment-gw,128,0.001,healthy\norder-worker,89,0.000,healthy\n',
  },
  mermaid: {
    language: 'mermaid',
    content: 'flowchart LR\n  Client --> Gateway\n  Gateway --> CheckoutAPI\n  CheckoutAPI --> PaymentDB[(Primary DB)]\n  CheckoutAPI --> Cache[(Redis)]\n',
  },
  checklist: {
    language: '',
    content: '### Release Verification Checklist\n- [x] Confirm canary metrics remain stable\n- [ ] Verify rollback migration script\n- [ ] Notify on-call channel after cutover\n',
  },
  html_preview: {
    language: 'html',
    content:
      '<!doctype html>\n<html><head><meta charset="utf-8"><style>body{font-family:system-ui,sans-serif;padding:20px;color:#0f172a;background:#f8fafc}.card{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:16px}</style></head><body><div class="card"><h3>Live Report Preview</h3><p>Rendered strictly inside sandbox="allow-scripts".</p></div></body></html>',
  },
};

function renderArtifactTypeIcon(type: SessionWorkspaceArtifactType): React.ReactNode {
  switch (type) {
    case 'markdown':
      return <FileMarkdownOutlined aria-hidden />;
    case 'code':
      return <CodeOutlined aria-hidden />;
    case 'json':
      return <BranchesOutlined aria-hidden />;
    case 'csv':
      return <TableOutlined aria-hidden />;
    case 'mermaid':
      return <PartitionOutlined aria-hidden />;
    case 'checklist':
      return <CheckSquareOutlined aria-hidden />;
    case 'html_preview':
      return <Html5Outlined aria-hidden />;
    default:
      return <FileTextOutlined aria-hidden />;
  }
}

function buildCompactMetaChip(
  item: SessionWorkspaceItemView,
  copy: WorkspaceCanvasCopy,
): string | null {
  const meta = item.metadata;
  if (item.artifactType === 'checklist' && meta?.checklist) {
    return `${meta.checklist.checkedItems}/${meta.checklist.totalItems}`;
  }
  if (item.artifactType === 'csv' && meta?.csv) {
    return `${meta.csv.rowCount}×${meta.csv.columnCount}`;
  }
  if (item.artifactType === 'code' && item.language) {
    return item.language;
  }
  if (item.artifactType === 'mermaid' && meta?.mermaid?.diagramType) {
    return meta.mermaid.diagramType;
  }
  if (item.artifactType === 'json' && meta?.json) {
    return meta.json.valid ? meta.json.topLevelKind : 'invalid';
  }
  if (item.artifactType === 'html_preview') {
    return copy.typeLabels.html_preview;
  }
  if (meta?.lineCount) {
    return `${meta.lineCount}L`;
  }
  return null;
}

function countLines(text: string): number {
  if (!text) return 0;
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').length;
}

function shortSha(sha: string | null | undefined): string {
  if (!sha) return '—';
  return sha.slice(0, 10);
}

// ── 内部编辑器草稿模型 ────────────────────────────────────────────────────────

interface EditDraft {
  title: string;
  artifactType: SessionWorkspaceArtifactType;
  language: string;
  summary: string;
  tags: string[];
  content: string;
  changeNote: string;
}

function createDraftFromItem(item: SessionWorkspaceItemView): EditDraft {
  return {
    title: item.title,
    artifactType: item.artifactType,
    language: item.language ?? '',
    summary: item.summary ?? '',
    tags: [...(item.tags ?? [])],
    content: item.content,
    changeNote: '',
  };
}

function isDraftDirty(draft: EditDraft, item: SessionWorkspaceItemView): boolean {
  if (draft.title.trim() !== item.title) return true;
  if (draft.artifactType !== item.artifactType) return true;
  if ((draft.language.trim() || null) !== (item.language ?? null)) return true;
  if ((draft.summary.trim() || null) !== (item.summary ?? null)) return true;
  if (draft.content !== item.content) return true;
  const normalizedTags = draft.tags.map((t) => t.trim()).filter(Boolean);
  const existingTags = item.tags ?? [];
  if (normalizedTags.length !== existingTags.length) return true;
  for (let i = 0; i < normalizedTags.length; i += 1) {
    if (normalizedTags[i] !== existingTags[i]) return true;
  }
  return false;
}

// ── 核心交互面板（支持 Drawer 内嵌 & 独立分栏挂载） ───────────────────────────

export function SessionWorkspaceCanvasPanel({
  sessionId,
  sessionTitle,
  embedded = false,
  onClose,
  initialItemId = null,
  refreshKey,
  onItemsChanged,
}: SessionWorkspaceCanvasPanelProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;
  const { token } = theme.useToken();

  const activeSessionId = sessionId?.trim() || null;

  // 列表与筛选状态
  const [items, setItems] = useState<SessionWorkspaceItemView[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [searchText, setSearchText] = useState('');
  const [typeFilter, setTypeFilter] = useState<SessionWorkspaceArtifactType | 'all'>('all');
  const [pinnedOnly, setPinnedOnly] = useState(false);

  // 选中产物与详情状态
  const [selectedId, setSelectedId] = useState<string | null>(initialItemId);
  const [selectedDetail, setSelectedDetail] = useState<SessionWorkspaceItemDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<DetailTabKey>('preview');
  const [copiedRaw, setCopiedRaw] = useState(false);
  const [pinBusyId, setPinBusyId] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  // 清单交互状态
  const [checklistSaving, setChecklistSaving] = useState(false);
  const [newChecklistText, setNewChecklistText] = useState('');

  // 编辑草稿与乐观锁冲突状态
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const [saveBusy, setSaveBusy] = useState(false);
  const [versionConflict, setVersionConflict] = useState<SessionWorkspaceVersionConflict | null>(
    null,
  );

  // 修订版本对比状态
  const [diffFromVersion, setDiffFromVersion] = useState<number | undefined>(undefined);
  const [diffToVersion, setDiffToVersion] = useState<number | undefined>(undefined);
  const [diffResult, setDiffResult] = useState<SessionWorkspaceDiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [restoreBusyVersion, setRestoreBusyVersion] = useState<number | null>(null);

  // 资产沉淀状态
  const [promoteTitle, setPromoteTitle] = useState('');
  const [promoteFolder, setPromoteFolder] = useState('session-artifacts');
  const [promoteVisibility, setPromoteVisibility] =
    useState<SessionWorkspaceKbVisibility>('private');
  const [promoteProjectId, setPromoteProjectId] = useState('');
  const [promoteSensitivity, setPromoteSensitivity] =
    useState<SessionWorkspaceKbSensitivity>('internal');
  const [promoteIncludeFooter, setPromoteIncludeFooter] = useState(true);
  const [promoteBusyTarget, setPromoteBusyTarget] =
    useState<SessionWorkspacePromoteTarget | null>(null);
  const [lastPromoteResult, setLastPromoteResult] =
    useState<SessionWorkspacePromoteResponse | null>(null);

  // 新建产物弹窗状态
  const [createOpen, setCreateOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState('');
  const [createType, setCreateType] = useState<SessionWorkspaceArtifactType>('markdown');
  const [createLanguage, setCreateLanguage] = useState('');
  const [createSummary, setCreateSummary] = useState('');
  const [createTags, setCreateTags] = useState<string[]>([]);
  const [createPinned, setCreatePinned] = useState(true);
  const [createContent, setCreateContent] = useState('');
  const [createBusy, setCreateBusy] = useState(false);

  const copyTimerRef = useRef<number | null>(null);
  const detailSeqRef = useRef(0);
  const diffSeqRef = useRef(0);
  const onItemsChangedRef = useRef(onItemsChanged);
  onItemsChangedRef.current = onItemsChanged;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const notifyItemsChanged = useCallback((nextItems: SessionWorkspaceItemView[]) => {
    onItemsChangedRef.current?.({
      total: nextItems.length,
      pinnedCount: nextItems.filter((entry) => entry.pinned).length,
    });
  }, []);

  const upsertItemInList = useCallback(
    (updated: SessionWorkspaceItemView) => {
      setItems((prev) => {
        const exists = prev.some((entry) => entry.id === updated.id);
        const merged = exists
          ? prev.map((entry) => (entry.id === updated.id ? { ...entry, ...updated } : entry))
          : [updated, ...prev];
        const sorted = [...merged].sort(compareSessionWorkspaceItems);
        notifyItemsChanged(sorted);
        return sorted;
      });
    },
    [notifyItemsChanged],
  );

  // 拉取当前会话产物列表
  const loadList = useCallback(
    async (signal?: AbortSignal) => {
      if (!activeSessionId) {
        setItems([]);
        setSelectedId(null);
        setSelectedDetail(null);
        setListError(null);
        return;
      }
      setListLoading(true);
      setListError(null);
      try {
        const res = await listSessionWorkspaceItems(activeSessionId, undefined, {
          signal,
          skipGlobalToast: true,
        });
        if (signal?.aborted) return;
        setItems(res.items);
        notifyItemsChanged(res.items);
        setSelectedId((prev) => {
          if (prev && res.items.some((entry) => entry.id === prev)) return prev;
          if (initialItemId && res.items.some((entry) => entry.id === initialItemId)) {
            return initialItemId;
          }
          return res.items[0]?.id ?? null;
        });
      } catch (err) {
        if (signal?.aborted) return;
        setListError(getErrMsg(err, copy.loadListError));
      } finally {
        if (!signal?.aborted) {
          setListLoading(false);
        }
      }
    },
    [activeSessionId, copy.loadListError, initialItemId, notifyItemsChanged],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadList(controller.signal);
    return () => controller.abort();
  }, [loadList, refreshKey]);

  // 选中产物变化时拉取完整详情（含 revisions 与 promotedAssets）
  const loadDetail = useCallback(
    async (itemId: string, signal?: AbortSignal) => {
      if (!activeSessionId) return;
      const seq = ++detailSeqRef.current;
      setDetailLoading(true);
      setDetailError(null);
      try {
        const detail = await getSessionWorkspaceItem(activeSessionId, itemId, {
          signal,
          skipGlobalToast: true,
        });
        if (signal?.aborted || seq !== detailSeqRef.current) return;
        setSelectedDetail(detail);
        setDetailError(null);
        setDraft(createDraftFromItem(detail));
        setVersionConflict(null);
        setLastPromoteResult(null);
        setPromoteTitle('');

        const versions = detail.availableVersions ?? [];
        if (versions.length >= 2) {
          setDiffFromVersion(versions[versions.length - 2]);
          setDiffToVersion(versions[versions.length - 1]);
        } else {
          setDiffFromVersion(versions[0]);
          setDiffToVersion(versions[0]);
          setDiffResult(null);
          setDiffError(null);
        }
      } catch (err) {
        if (signal?.aborted || seq !== detailSeqRef.current) return;
        setDetailError(getErrMsg(err, copy.loadListError));
        showApiError(err, copy.loadListError);
      } finally {
        if (!signal?.aborted && seq === detailSeqRef.current) {
          setDetailLoading(false);
        }
      }
    },
    [activeSessionId, copy.loadListError],
  );

  useEffect(() => {
    setSelectedDetail(null);
    setDetailError(null);
    setDraft(null);
    setVersionConflict(null);
    setDiffResult(null);
    setDiffError(null);
    setLastPromoteResult(null);
    if (!selectedId || !activeSessionId) {
      setDetailLoading(false);
      return;
    }
    const controller = new AbortController();
    void loadDetail(selectedId, controller.signal);
    return () => controller.abort();
  }, [activeSessionId, loadDetail, selectedId]);

  // 请求修订版本 Diff
  const runDiff = useCallback(
    async (itemId: string, fromVer?: number, toVer?: number) => {
      if (!activeSessionId) return;
      const seq = ++diffSeqRef.current;
      setDiffLoading(true);
      setDiffError(null);
      try {
        const res = await diffSessionWorkspaceItem(activeSessionId, itemId, fromVer, toVer, {
          skipGlobalToast: true,
        });
        if (seq !== diffSeqRef.current) return;
        setDiffResult(res);
      } catch (err) {
        if (seq !== diffSeqRef.current) return;
        setDiffError(getErrMsg(err));
        setDiffResult(null);
      } finally {
        if (seq === diffSeqRef.current) {
          setDiffLoading(false);
        }
      }
    },
    [activeSessionId],
  );

  const activeDetail = useMemo(
    () => (selectedDetail && selectedDetail.id === selectedId ? selectedDetail : null),
    [selectedDetail, selectedId],
  );

  const selectedDetailId = activeDetail?.id ?? null;
  const selectedDetailVersion = activeDetail?.version ?? null;
  const selectedDetailAvailableCount = activeDetail?.availableVersions?.length ?? 0;

  useEffect(() => {
    if (
      activeTab !== 'revisions' ||
      !selectedDetailId ||
      selectedDetailVersion === null ||
      selectedDetailAvailableCount < 2
    ) {
      return;
    }
    void runDiff(selectedDetailId, diffFromVersion, diffToVersion);
  }, [
    activeTab,
    selectedDetailId,
    selectedDetailVersion,
    selectedDetailAvailableCount,
    diffFromVersion,
    diffToVersion,
    runDiff,
  ]);

  // 本地过滤（响应即时，同时保持置顶优先顺序）
  const filteredItems = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return items.filter((item) => {
      if (pinnedOnly && !item.pinned) return false;
      if (typeFilter !== 'all' && item.artifactType !== typeFilter) return false;
      if (!q) return true;
      const haystack = [
        item.title,
        item.summary ?? '',
        item.language ?? '',
        ...(item.tags ?? []),
        item.content.slice(0, 2000),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [items, pinnedOnly, searchText, typeFilter]);

  const pinnedCount = useMemo(() => items.filter((item) => item.pinned).length, [items]);
  const selectedItem: SessionWorkspaceItemView | null = useMemo(() => {
    if (activeDetail) return activeDetail;
    return items.find((entry) => entry.id === selectedId) ?? null;
  }, [activeDetail, items, selectedId]);

  const draftDirty = useMemo(() => {
    if (!draft || !selectedItem) return false;
    return isDraftDirty(draft, selectedItem);
  }, [draft, selectedItem]);

  // ── 操作处理器 ─────────────────────────────────────────────────────────────

  const handleTogglePin = async (
    item: SessionWorkspaceItemView,
    event?: React.MouseEvent,
  ) => {
    event?.stopPropagation();
    if (!activeSessionId || pinBusyId === item.id) return;
    setPinBusyId(item.id);
    try {
      const updated = await pinSessionWorkspaceItem(activeSessionId, item.id, !item.pinned);
      upsertItemInList(updated);
      if (selectedDetail?.id === updated.id) {
        setSelectedDetail(updated);
      }
      message.success(updated.pinned ? copy.pinnedToast : copy.unpinnedToast);
    } catch (err) {
      showApiError(err);
    } finally {
      setPinBusyId(null);
    }
  };

  const handleDeleteItem = async (item: SessionWorkspaceItemView) => {
    if (!activeSessionId || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await deleteSessionWorkspaceItem(activeSessionId, item.id);
      setItems((prev) => {
        const next = prev.filter((entry) => entry.id !== item.id);
        notifyItemsChanged(next);
        if (selectedId === item.id) {
          setSelectedId(next[0]?.id ?? null);
        }
        return next;
      });
      if (selectedDetail?.id === item.id) {
        setSelectedDetail(null);
        setDraft(null);
      }
      message.success(copy.deletedToast);
    } catch (err) {
      showApiError(err);
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleCopyRaw = async () => {
    if (!selectedItem) return;
    const ok = await copyText(selectedItem.content);
    if (ok) {
      setCopiedRaw(true);
      message.success(copy.copied);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedRaw(false), 1800);
    } else {
      message.error(copy.copyFailed);
    }
  };

  const handleSaveEdit = async (forceOverwrite = false) => {
    if (!activeSessionId || !selectedItem || !draft || saveBusy) return;
    const trimmedTitle = draft.title.trim();
    if (!trimmedTitle) {
      message.warning(copy.titleRequiredToast);
      return;
    }
    setSaveBusy(true);
    setVersionConflict(null);
    try {
      const normalizedTags = Array.from(
        new Set(draft.tags.map((tag) => tag.trim()).filter(Boolean)),
      ).slice(0, SESSION_WORKSPACE_MAX_TAGS);

      const payload: UpdateSessionWorkspaceItemPayload = {
        title: trimmedTitle,
        artifactType: draft.artifactType,
        language: draft.language.trim() ? draft.language.trim() : null,
        summary: draft.summary.trim() ? draft.summary.trim() : null,
        tags: normalizedTags,
        content: draft.content,
        changeNote: draft.changeNote.trim() || undefined,
        ...(forceOverwrite ? {} : { expectedVersion: selectedItem.version }),
      };

      const saved = await updateSessionWorkspaceItem(activeSessionId, selectedItem.id, payload, {
        skipGlobalToast: !forceOverwrite,
      });
      setSelectedDetail(saved);
      setDraft(createDraftFromItem(saved));
      setVersionConflict(null);
      upsertItemInList(saved);
      message.success(copy.savedToast(saved.version));
    } catch (err) {
      const conflict = parseWorkspaceVersionConflict(err);
      if (conflict) {
        setVersionConflict(conflict);
      } else {
        showApiError(err);
      }
    } finally {
      setSaveBusy(false);
    }
  };

  const handleChecklistContentSave = async (nextContent: string, changeNote: string) => {
    if (!activeSessionId || !selectedItem || checklistSaving) return;
    setChecklistSaving(true);
    try {
      const saved = await updateSessionWorkspaceItem(
        activeSessionId,
        selectedItem.id,
        {
          content: nextContent,
          expectedVersion: selectedItem.version,
          changeNote,
        },
        { skipGlobalToast: true },
      );
      setSelectedDetail(saved);
      setDraft(createDraftFromItem(saved));
      setVersionConflict(null);
      upsertItemInList(saved);
      message.success(copy.checklistSavedToast);
    } catch (err) {
      const conflict = parseWorkspaceVersionConflict(err);
      if (conflict) {
        setVersionConflict(conflict);
        message.warning(copy.conflictTitle);
        void loadDetail(selectedItem.id);
      } else {
        showApiError(err);
      }
    } finally {
      setChecklistSaving(false);
    }
  };

  const handleToggleChecklistRow = (lineIndex: number) => {
    if (!selectedItem) return;
    const nextContent = toggleChecklistLine(selectedItem.content, lineIndex);
    if (nextContent === selectedItem.content) return;
    void handleChecklistContentSave(nextContent, 'Checklist item toggled');
  };

  const handleAddChecklistItem = () => {
    if (!selectedItem || !newChecklistText.trim()) return;
    const nextContent = appendChecklistLine(selectedItem.content, newChecklistText);
    setNewChecklistText('');
    void handleChecklistContentSave(nextContent, 'Checklist item added');
  };

  const handleRestoreVersion = async (version: number) => {
    if (!activeSessionId || !selectedItem || restoreBusyVersion !== null) return;
    setRestoreBusyVersion(version);
    try {
      const restored = await restoreSessionWorkspaceVersion(
        activeSessionId,
        selectedItem.id,
        version,
      );
      setSelectedDetail(restored);
      setDraft(createDraftFromItem(restored));
      setVersionConflict(null);
      upsertItemInList(restored);
      const versions = restored.availableVersions ?? [];
      if (versions.length >= 2) {
        const prevVer = versions[versions.length - 2];
        const latestVer = versions[versions.length - 1];
        setDiffFromVersion(prevVer);
        setDiffToVersion(latestVer);
        void runDiff(restored.id, prevVer, latestVer);
      }
      message.success(copy.revRestoredToast(version, restored.version));
    } catch (err) {
      showApiError(err);
    } finally {
      setRestoreBusyVersion(null);
    }
  };

  const handlePromote = async (target: SessionWorkspacePromoteTarget) => {
    if (!activeSessionId || !selectedItem || promoteBusyTarget !== null) return;
    if (target === 'kb_doc' && promoteVisibility === 'project' && !promoteProjectId.trim()) {
      message.warning(copy.promoteProjectIdRequired);
      return;
    }

    setPromoteBusyTarget(target);
    try {
      const options: PromoteSessionWorkspaceItemOptions = {
        includeProvenanceFooter: promoteIncludeFooter,
        ...(promoteTitle.trim() ? { title: promoteTitle.trim() } : {}),
        ...(target === 'kb_doc'
          ? {
              folder: promoteFolder.trim() || 'session-artifacts',
              visibility: promoteVisibility,
              sensitivity: promoteSensitivity,
              ...(promoteVisibility === 'project' && promoteProjectId.trim()
                ? { projectId: promoteProjectId.trim() }
                : {}),
            }
          : {}),
      };

      const res = await promoteSessionWorkspaceItem(
        activeSessionId,
        selectedItem.id,
        target,
        false,
        options,
      );
      setLastPromoteResult(res);

      if (target === 'kb_doc' && res.created) {
        message.success(copy.promoteKbCreatedToast);
      } else {
        const copied = await copyText(JSON.stringify(res.payload, null, 2));
        if (copied) {
          message.success(copy.promoteCopiedPayloadToast);
        } else {
          message.warning(copy.copyFailed);
        }
      }

      // 重新拉取详情以刷新服务端落库的 promotedAssets 血缘列表
      const refreshed = await getSessionWorkspaceItem(activeSessionId, selectedItem.id, {
        skipGlobalToast: true,
      });
      setSelectedDetail(refreshed);
      upsertItemInList(refreshed);
    } catch (err) {
      showApiError(err);
    } finally {
      setPromoteBusyTarget(null);
    }
  };

  const openCreateModal = () => {
    setCreateTitle('');
    setCreateType('markdown');
    setCreateLanguage('');
    setCreateSummary('');
    setCreateTags([]);
    setCreatePinned(true);
    setCreateContent('');
    setCreateOpen(true);
  };

  const handleCreateArtifact = async () => {
    if (!activeSessionId || createBusy) return;
    const trimmedTitle = createTitle.trim();
    if (!trimmedTitle) {
      message.warning(copy.titleRequiredToast);
      return;
    }
    setCreateBusy(true);
    try {
      const created = await createSessionWorkspaceItem(activeSessionId, {
        title: trimmedTitle,
        artifactType: createType,
        language: createLanguage.trim() || null,
        summary: createSummary.trim() || null,
        tags: createTags.map((t) => t.trim()).filter(Boolean).slice(0, SESSION_WORKSPACE_MAX_TAGS),
        pinned: createPinned,
        content: createContent,
      });
      upsertItemInList(created);
      setSelectedId(created.id);
      setSelectedDetail(created);
      setDraft(createDraftFromItem(created));
      setActiveTab('preview');
      setCreateOpen(false);
      message.success(copy.createdToast);
    } catch (err) {
      showApiError(err);
    } finally {
      setCreateBusy(false);
    }
  };

  // ── 预览渲染分派 ───────────────────────────────────────────────────────────

  const renderPreviewTab = (item: SessionWorkspaceItemView) => {
    const content = item.content ?? '';

    if (item.artifactType === 'checklist') {
      const doc = parseChecklistDocument(content);
      const percent =
        doc.totalItems > 0 ? Math.round((doc.checkedItems / doc.totalItems) * 100) : 0;

      return (
        <div className="acf-swc-preview-card" data-testid="swc-preview-checklist">
          <div className="acf-swc-checklist-head">
            <div style={{ flex: 1, minWidth: 0 }}>
              <Space size={8} wrap>
                <Text strong style={{ fontSize: 13 }}>
                  {copy.checklistProgress(doc.checkedItems, doc.totalItems)}
                </Text>
                {checklistSaving ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.checklistSaving}
                  </Text>
                ) : null}
              </Space>
              <Progress
                percent={percent}
                size="small"
                status={percent === 100 && doc.totalItems > 0 ? 'success' : 'active'}
                style={{ marginTop: 4, marginBottom: 0 }}
              />
            </div>
          </div>

          {doc.totalItems === 0 ? (
            <Alert
              type="info"
              showIcon
              title={copy.checklistEmptyHint}
              style={{ marginBottom: 12 }}
            />
          ) : null}

          <div className="acf-swc-checklist-rows">
            {doc.lines.map((line) => {
              if (line.kind === 'blank') return null;
              if (line.kind === 'heading') {
                return (
                  <div key={line.lineIndex} className="acf-swc-checklist-heading">
                    {line.text}
                  </div>
                );
              }
              if (line.kind === 'text') {
                return (
                  <div key={line.lineIndex} className="acf-swc-checklist-note">
                    {line.text}
                  </div>
                );
              }
              return (
                <div
                  key={line.lineIndex}
                  className="acf-swc-checklist-row"
                  style={{ paddingLeft: 8 + line.indent * 18 }}
                  data-testid={`swc-checklist-line-${line.lineIndex}`}
                >
                  <Checkbox
                    checked={line.checked}
                    disabled={checklistSaving}
                    onChange={() => handleToggleChecklistRow(line.lineIndex)}
                  >
                    <span
                      className={`acf-swc-checklist-label${
                        line.checked ? ' acf-swc-checklist-label--done' : ''
                      }`}
                    >
                      {line.text || '—'}
                    </span>
                  </Checkbox>
                </div>
              );
            })}
          </div>

          <div className="acf-swc-checklist-add">
            <Input
              size="small"
              value={newChecklistText}
              disabled={checklistSaving}
              placeholder={copy.checklistAddPlaceholder}
              onChange={(e) => setNewChecklistText(e.target.value)}
              onPressEnter={handleAddChecklistItem}
              data-testid="swc-checklist-add-input"
            />
            <Button
              size="small"
              type="primary"
              icon={<PlusOutlined />}
              loading={checklistSaving}
              disabled={!newChecklistText.trim()}
              onClick={handleAddChecklistItem}
              data-testid="swc-checklist-add-btn"
            >
              {copy.checklistAddBtn}
            </Button>
          </div>
        </div>
      );
    }

    if (!content.trim()) {
      return (
        <div className="acf-swc-preview-card">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={copy.emptyContent}
          >
            <Button size="small" icon={<EditOutlined />} onClick={() => setActiveTab('edit')}>
              {copy.tabs.edit}
            </Button>
          </Empty>
        </div>
      );
    }

    if (item.artifactType === 'html_preview') {
      const hasRisk = Boolean(
        item.metadata?.htmlPreview?.hasScriptTag ||
          item.metadata?.htmlPreview?.hasInlineEventHandler,
      );
      return (
        <div
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
          data-testid="swc-preview-html"
        >
          {hasRisk ? (
            <Alert
              type="info"
              showIcon
              icon={<SafetyCertificateOutlined />}
              title={copy.htmlSandboxWarning}
            />
          ) : null}
          <SandboxedHtmlPreview content={content} title={item.title} height={420} />
        </div>
      );
    }

    if (item.artifactType === 'mermaid') {
      return (
        <div data-testid="swc-preview-mermaid">
          <MermaidDiagramCard lang="mermaid" text={content} />
        </div>
      );
    }

    if (item.artifactType === 'code') {
      return (
        <div data-testid="swc-preview-code">
          <CodeBlockCard lang={item.language || 'text'} text={content} />
        </div>
      );
    }

    if (item.artifactType === 'json') {
      const invalidJson = item.metadata?.json && !item.metadata.json.valid;
      return (
        <div
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
          data-testid="swc-preview-json"
        >
          {invalidJson ? (
            <Alert type="warning" showIcon title={copy.jsonInvalidHint} />
          ) : null}
          <JsonTreePreview
            content={content}
            fileName={`${item.title}.json`}
            maxHeight={420}
          />
        </div>
      );
    }

    if (item.artifactType === 'csv') {
      return (
        <div data-testid="swc-preview-csv">
          <CsvTablePreview
            content={content}
            format="csv"
            fileName={`${item.title}.csv`}
            scrollY={340}
          />
        </div>
      );
    }

    // markdown (default)
    return (
      <div className="acf-swc-preview-card" data-testid="swc-preview-markdown">
        <MarkdownView source={content} disableCollapse />
      </div>
    );
  };

  // ── 编辑页签渲染 ───────────────────────────────────────────────────────────

  const renderEditTab = (item: SessionWorkspaceItemView) => {
    const activeDraft = draft ?? createDraftFromItem(item);
    const lines = countLines(activeDraft.content);
    const chars = activeDraft.content.length;

    return (
      <div className="acf-swc-edit-form" data-testid="swc-edit-panel">
        {versionConflict ? (
          <Alert
            type="warning"
            showIcon
            icon={<WarningOutlined />}
            title={copy.conflictTitle}
            description={copy.conflictDesc(
              versionConflict.currentVersion,
              versionConflict.expectedVersion,
            )}
            action={
              <Space orientation="vertical" size={6}>
                <Button
                  size="small"
                  onClick={() => void loadDetail(item.id)}
                  data-testid="swc-conflict-reload-btn"
                >
                  {copy.conflictReloadBtn}
                </Button>
                <Button
                  size="small"
                  danger
                  loading={saveBusy}
                  onClick={() => void handleSaveEdit(true)}
                  data-testid="swc-conflict-overwrite-btn"
                >
                  {copy.conflictOverwriteBtn}
                </Button>
              </Space>
            }
          />
        ) : null}

        <div className="acf-swc-edit-grid">
          <div>
            <label className="acf-swc-field-label" htmlFor="swc-edit-title">
              {copy.fieldTitle}
            </label>
            <Input
              id="swc-edit-title"
              size="small"
              maxLength={SESSION_WORKSPACE_MAX_TITLE_LENGTH}
              value={activeDraft.title}
              placeholder={copy.fieldTitlePlaceholder}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...(prev ?? createDraftFromItem(item)),
                  title: e.target.value,
                }))
              }
            />
          </div>

          <div>
            <label className="acf-swc-field-label" htmlFor="swc-edit-type">
              {copy.fieldType}
            </label>
            <Select
              id="swc-edit-type"
              size="small"
              style={{ width: '100%' }}
              value={activeDraft.artifactType}
              onChange={(val) =>
                setDraft((prev) => ({
                  ...(prev ?? createDraftFromItem(item)),
                  artifactType: val,
                }))
              }
              options={SESSION_WORKSPACE_ARTIFACT_TYPES.map((typeKey) => ({
                value: typeKey,
                label: (
                  <Space size={6}>
                    {renderArtifactTypeIcon(typeKey)}
                    <span>{copy.typeLabels[typeKey]}</span>
                  </Space>
                ),
              }))}
            />
          </div>

          <div>
            <label className="acf-swc-field-label" htmlFor="swc-edit-lang">
              {copy.fieldLanguage}
            </label>
            <Input
              id="swc-edit-lang"
              size="small"
              maxLength={SESSION_WORKSPACE_MAX_LANGUAGE_LENGTH}
              value={activeDraft.language}
              placeholder={copy.fieldLanguagePlaceholder}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...(prev ?? createDraftFromItem(item)),
                  language: e.target.value,
                }))
              }
            />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
          <div>
            <label className="acf-swc-field-label" htmlFor="swc-edit-summary">
              {copy.fieldSummary}
            </label>
            <Input
              id="swc-edit-summary"
              size="small"
              maxLength={SESSION_WORKSPACE_MAX_SUMMARY_LENGTH}
              value={activeDraft.summary}
              placeholder={copy.fieldSummaryPlaceholder}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...(prev ?? createDraftFromItem(item)),
                  summary: e.target.value,
                }))
              }
            />
          </div>
          <div>
            <label className="acf-swc-field-label" htmlFor="swc-edit-tags">
              {copy.fieldTags}
            </label>
            <Select
              id="swc-edit-tags"
              mode="tags"
              size="small"
              style={{ width: '100%' }}
              maxCount={SESSION_WORKSPACE_MAX_TAGS}
              value={activeDraft.tags}
              placeholder={copy.fieldTagsPlaceholder}
              onChange={(vals) =>
                setDraft((prev) => ({
                  ...(prev ?? createDraftFromItem(item)),
                  tags: vals,
                }))
              }
            />
          </div>
        </div>

        <div>
          <label className="acf-swc-field-label" htmlFor="swc-edit-content">
            {copy.fieldContent}
          </label>
          <Input.TextArea
            id="swc-edit-content"
            className="acf-swc-editor-textarea"
            rows={14}
            maxLength={SESSION_WORKSPACE_MAX_CONTENT_LENGTH}
            value={activeDraft.content}
            placeholder={copy.fieldContentPlaceholder}
            onChange={(e) =>
              setDraft((prev) => ({
                ...(prev ?? createDraftFromItem(item)),
                content: e.target.value,
              }))
            }
            data-testid="swc-edit-content-textarea"
          />
        </div>

        <div>
          <label className="acf-swc-field-label" htmlFor="swc-edit-change-note">
            {copy.fieldChangeNote}
          </label>
          <Input
            id="swc-edit-change-note"
            size="small"
            maxLength={SESSION_WORKSPACE_MAX_CHANGE_NOTE_LENGTH}
            value={activeDraft.changeNote}
            placeholder={copy.fieldChangeNotePlaceholder}
            onChange={(e) =>
              setDraft((prev) => ({
                ...(prev ?? createDraftFromItem(item)),
                changeNote: e.target.value,
              }))
            }
          />
        </div>

        <div className="acf-swc-edit-bar">
          <Space size={8} wrap>
            <span className="acf-swc-edit-stats">{copy.lineCharStats(lines, chars)}</span>
            {draftDirty ? (
              <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                {copy.unsavedBadge}
              </Tag>
            ) : null}
          </Space>
          <Space size={8}>
            <Button
              size="small"
              disabled={!draftDirty || saveBusy}
              onClick={() => {
                setDraft(createDraftFromItem(item));
                setVersionConflict(null);
              }}
            >
              {copy.resetDraft}
            </Button>
            <Button
              size="small"
              type="primary"
              icon={<SaveOutlined />}
              loading={saveBusy}
              disabled={!draftDirty}
              onClick={() => void handleSaveEdit(false)}
              data-testid="swc-save-revision-btn"
            >
              {saveBusy ? copy.saving : copy.saveRevision(item.version + 1)}
            </Button>
          </Space>
        </div>
      </div>
    );
  };

  // ── 修订历史与 Diff 页签渲染 ────────────────────────────────────────────────

  const renderRevisionsTab = (detail: SessionWorkspaceItemDetail) => {
    const versions = detail.availableVersions ?? [];
    const revisionsDesc = [...(detail.revisions ?? [])].sort((a, b) => b.version - a.version);
    const hasComparableHistory = versions.length >= 2;
    const versionOptions = versions.map((v) => ({ value: v, label: `v${v}` }));

    return (
      <div data-testid="swc-revisions-panel">
        <div className="acf-swc-diff-toolbar">
          <Space size={8} wrap>
            <DiffOutlined style={{ color: token.colorPrimary }} />
            <Text style={{ fontSize: 12 }}>{copy.revCompareFrom}</Text>
            <Select
              size="small"
              style={{ width: 80 }}
              disabled={!hasComparableHistory}
              value={diffFromVersion}
              options={versionOptions}
              onChange={(v) => {
                setDiffFromVersion(v);
              }}
              data-testid="swc-diff-from-select"
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              →
            </Text>
            <Text style={{ fontSize: 12 }}>{copy.revCompareTo}</Text>
            <Select
              size="small"
              style={{ width: 80 }}
              disabled={!hasComparableHistory}
              value={diffToVersion}
              options={versionOptions}
              onChange={(v) => {
                setDiffToVersion(v);
              }}
              data-testid="swc-diff-to-select"
            />
            <Button
              size="small"
              icon={<DiffOutlined />}
              loading={diffLoading}
              disabled={!hasComparableHistory}
              onClick={() => void runDiff(detail.id, diffFromVersion, diffToVersion)}
              data-testid="swc-diff-run-btn"
            >
              {copy.revCompareBtn}
            </Button>
          </Space>

          {diffResult ? (
            <Text type="secondary" style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>
              {copy.revStats(
                diffResult.stats.additions,
                diffResult.stats.deletions,
                diffResult.stats.unchanged,
                diffResult.stats.hunkCount,
              )}
            </Text>
          ) : null}
        </div>

        {!hasComparableHistory ? (
          <Alert type="info" showIcon title={copy.revNoHistoryDiff} />
        ) : diffError ? (
          <Alert
            type="error"
            showIcon
            title={diffError}
            action={
              <Button
                size="small"
                onClick={() => void runDiff(detail.id, diffFromVersion, diffToVersion)}
              >
                {copy.retry}
              </Button>
            }
          />
        ) : diffLoading && !diffResult ? (
          <div style={{ padding: 28, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : diffResult ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {diffResult.titleChanged ? (
              <Alert
                type="info"
                showIcon
                title={copy.revTitleChanged(diffResult.fromTitle, diffResult.toTitle)}
              />
            ) : null}
            {diffResult.artifactTypeChanged ? (
              <Alert
                type="info"
                showIcon
                title={copy.revTypeChanged(
                  copy.typeLabels[diffResult.fromArtifactType],
                  copy.typeLabels[diffResult.toArtifactType],
                )}
              />
            ) : null}
            {diffResult.stats.fallbackBlockDiff ? (
              <Alert type="warning" showIcon title={copy.revFallbackBlockNote} />
            ) : null}

            {diffResult.unifiedDiff.trim() ? (
              <DiffCodePreview
                content={diffResult.unifiedDiff}
                defaultViewMode="split"
                fileName={`${detail.title} (v${diffResult.fromVersion} → v${diffResult.toVersion})`}
                maxHeight={320}
              />
            ) : (
              <Alert type="success" showIcon title={copy.revNoContentDiff} />
            )}
          </div>
        ) : null}

        <div className="acf-swc-rev-list">
          <Text strong style={{ fontSize: 12.5 }}>
            <HistoryOutlined style={{ marginInlineEnd: 6 }} />
            {copy.revHistoryHeading(revisionsDesc.length, 20)}
          </Text>

          {revisionsDesc.map((rev) => {
            const isCurrent = rev.version === detail.version;
            return (
              <div
                key={rev.version}
                className={`acf-swc-rev-row${isCurrent ? ' acf-swc-rev-row--current' : ''}`}
                data-testid={`swc-rev-row-v${rev.version}`}
              >
                <div className="acf-swc-rev-meta">
                  <Space size={6} wrap>
                    <Tag
                      color={isCurrent ? 'blue' : 'default'}
                      style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}
                    >
                      v{rev.version}
                    </Tag>
                    {isCurrent ? (
                      <Tag color="green" style={{ marginInlineEnd: 0 }}>
                        {copy.revCurrentTag}
                      </Tag>
                    ) : null}
                    {rev.restoredFromVersion ? (
                      <Tag color="purple" style={{ marginInlineEnd: 0 }}>
                        {copy.revRestoredFrom(rev.restoredFromVersion)}
                      </Tag>
                    ) : null}
                    <Text strong style={{ fontSize: 12.5 }}>
                      {rev.title}
                    </Text>
                  </Space>

                  {rev.changeNote ? (
                    <div className="acf-swc-rev-note">{rev.changeNote}</div>
                  ) : null}

                  <div className="acf-swc-rev-sub">
                    <span>{formatDateTime(rev.createdAt)}</span>
                    {rev.createdByUsername ? <span>@{rev.createdByUsername}</span> : null}
                    <span>
                      {rev.lineCount}L · {rev.charCount} chars
                    </span>
                    <span style={{ fontFamily: FONT_STACKS.mono }}>
                      #{shortSha(rev.contentSha256)}
                    </span>
                  </div>
                </div>

                <Space size={4} style={{ flexShrink: 0 }}>
                  {!isCurrent ? (
                    <Tooltip title={copy.revCompareWithLatest}>
                      <Button
                        size="small"
                        type="text"
                        icon={<DiffOutlined />}
                        onClick={() => {
                          setDiffFromVersion(rev.version);
                          setDiffToVersion(detail.version);
                          void runDiff(detail.id, rev.version, detail.version);
                        }}
                      />
                    </Tooltip>
                  ) : null}
                  {!isCurrent ? (
                    <Popconfirm
                      title={copy.revRestoreConfirmTitle(rev.version)}
                      description={copy.revRestoreConfirmDesc(rev.version, detail.version + 1)}
                      okText={copy.revRestoreBtn}
                      cancelText={copy.cancel}
                      onConfirm={() => void handleRestoreVersion(rev.version)}
                    >
                      <Button
                        size="small"
                        icon={<RollbackOutlined />}
                        loading={restoreBusyVersion === rev.version}
                        data-testid={`swc-restore-v${rev.version}-btn`}
                      >
                        {copy.revRestoreBtn}
                      </Button>
                    </Popconfirm>
                  ) : null}
                </Space>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  // ── 资产沉淀页签渲染 ───────────────────────────────────────────────────────

  const renderPromoteTab = (item: SessionWorkspaceItemView) => {
    const promotedHistory = [...(item.promotedAssets ?? [])].reverse();

    return (
      <div data-testid="swc-promote-panel">
        {/* 实时血缘凭证卡 */}
        <div className="acf-swc-provenance-card" data-testid="swc-provenance-badge">
          <Space size={6} wrap>
            <SafetyCertificateOutlined style={{ color: token.colorPrimary }} />
            <Text strong style={{ fontSize: 12.5 }}>
              {copy.provenanceHeading}
            </Text>
          </Space>
          <div className="acf-swc-provenance-row">
            <span>
              {copy.provenanceSession}:{' '}
              <Text strong style={{ fontSize: 12 }}>
                {sessionTitle?.trim() || item.sessionId.slice(0, 8)}
              </Text>
            </span>
            <span>·</span>
            <span>
              {copy.provenanceArtifact}:{' '}
              <Text code style={{ fontFamily: FONT_STACKS.mono, fontSize: 11.5 }}>
                v{item.version}
              </Text>
            </span>
            <span>·</span>
            <span>
              {copy.provenanceSha}:{' '}
              <Text code style={{ fontFamily: FONT_STACKS.mono, fontSize: 11.5 }}>
                {shortSha(item.metadata?.contentSha256)}
              </Text>
            </span>
            {item.sourceStepSeq !== null && item.sourceStepSeq !== undefined ? (
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                {copy.sourceStepTag(item.sourceStepSeq)}
              </Tag>
            ) : null}
          </div>
        </div>

        {/* 沉淀目标配置 */}
        <div
          className="acf-swc-preview-card"
          style={{ marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <Text strong style={{ fontSize: 12.5 }}>
            {copy.promoteOptionsTitle}
          </Text>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 160px', gap: 8 }}>
            <div>
              <label className="acf-swc-field-label" htmlFor="swc-promote-title">
                {copy.promoteOverrideTitle}
              </label>
              <Input
                id="swc-promote-title"
                size="small"
                maxLength={SESSION_WORKSPACE_MAX_TITLE_LENGTH}
                value={promoteTitle}
                placeholder={copy.promoteOverrideTitlePlaceholder}
                onChange={(e) => setPromoteTitle(e.target.value)}
              />
            </div>
            <div>
              <label className="acf-swc-field-label" htmlFor="swc-promote-folder">
                {copy.promoteFolder}
              </label>
              <Input
                id="swc-promote-folder"
                size="small"
                value={promoteFolder}
                onChange={(e) => setPromoteFolder(e.target.value)}
              />
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns:
                promoteVisibility === 'project'
                  ? 'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr)'
                  : 'minmax(0, 1fr) minmax(0, 1fr)',
              gap: 8,
            }}
          >
            <div>
              <label className="acf-swc-field-label" htmlFor="swc-promote-vis">
                {copy.promoteVisibility}
              </label>
              <Select
                id="swc-promote-vis"
                size="small"
                style={{ width: '100%' }}
                value={promoteVisibility}
                onChange={(val) => setPromoteVisibility(val)}
                options={SESSION_WORKSPACE_KB_VISIBILITIES.map((vis) => ({
                  value: vis,
                  label: copy.visibilityLabels[vis],
                }))}
              />
            </div>

            {promoteVisibility === 'project' ? (
              <div>
                <label className="acf-swc-field-label" htmlFor="swc-promote-project">
                  {copy.promoteProjectId}
                </label>
                <Input
                  id="swc-promote-project"
                  size="small"
                  value={promoteProjectId}
                  placeholder={copy.promoteProjectIdPlaceholder}
                  onChange={(e) => setPromoteProjectId(e.target.value)}
                />
              </div>
            ) : null}

            <div>
              <label className="acf-swc-field-label" htmlFor="swc-promote-sens">
                {copy.promoteSensitivity}
              </label>
              <Select
                id="swc-promote-sens"
                size="small"
                style={{ width: '100%' }}
                value={promoteSensitivity}
                onChange={(val) => setPromoteSensitivity(val)}
                options={SESSION_WORKSPACE_KB_SENSITIVITIES.map((sens) => ({
                  value: sens,
                  label: copy.sensitivityLabels[sens],
                }))}
              />
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Switch
              size="small"
              checked={promoteIncludeFooter}
              onChange={setPromoteIncludeFooter}
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.promoteFooterSwitch}
            </Text>
          </div>
        </div>

        {/* 三大企业资产一键沉淀卡片 */}
        <div className="acf-swc-promote-grid">
          <div className="acf-swc-promote-card">
            <div>
              <div className="acf-swc-promote-card-title">
                <BookOutlined style={{ color: token.colorPrimary }} />
                <span>{copy.promoteKbTitle}</span>
              </div>
              <div className="acf-swc-promote-card-desc" style={{ marginTop: 4 }}>
                {copy.promoteKbDesc}
              </div>
            </div>
            <Button
              size="small"
              type="primary"
              icon={<RocketOutlined />}
              loading={promoteBusyTarget === 'kb_doc'}
              disabled={promoteBusyTarget !== null && promoteBusyTarget !== 'kb_doc'}
              onClick={() => void handlePromote('kb_doc')}
              data-testid="swc-promote-kb-btn"
            >
              {copy.promoteKbAction}
            </Button>
          </div>

          <div className="acf-swc-promote-card">
            <div>
              <div className="acf-swc-promote-card-title">
                <PartitionOutlined style={{ color: token.colorPrimary }} />
                <span>{copy.promoteSopTitle}</span>
              </div>
              <div className="acf-swc-promote-card-desc" style={{ marginTop: 4 }}>
                {copy.promoteSopDesc}
              </div>
            </div>
            <Button
              size="small"
              icon={<CopyOutlined />}
              loading={promoteBusyTarget === 'sop_draft'}
              disabled={promoteBusyTarget !== null && promoteBusyTarget !== 'sop_draft'}
              onClick={() => void handlePromote('sop_draft')}
              data-testid="swc-promote-sop-btn"
            >
              {copy.promoteSopAction}
            </Button>
          </div>

          <div className="acf-swc-promote-card">
            <div>
              <div className="acf-swc-promote-card-title">
                <ScheduleOutlined style={{ color: token.colorPrimary }} />
                <span>{copy.promoteTaskTitle}</span>
              </div>
              <div className="acf-swc-promote-card-desc" style={{ marginTop: 4 }}>
                {copy.promoteTaskDesc}
              </div>
            </div>
            <Button
              size="small"
              icon={<CopyOutlined />}
              loading={promoteBusyTarget === 'task_draft'}
              disabled={promoteBusyTarget !== null && promoteBusyTarget !== 'task_draft'}
              onClick={() => void handlePromote('task_draft')}
              data-testid="swc-promote-task-btn"
            >
              {copy.promoteTaskAction}
            </Button>
          </div>
        </div>

        {/* 最近一次沉淀结果与直达链接 / JSON 预览 */}
        {lastPromoteResult ? (
          <Alert
            type="success"
            showIcon
            style={{ marginBottom: 14 }}
            data-testid="swc-promote-result-alert"
            title={
              lastPromoteResult.created
                ? copy.promoteKbSuccessTitle
                : copy.promoteDraftSuccessTitle(copy.targetLabels[lastPromoteResult.target])
            }
            description={
              <div>
                <Space size={8} wrap style={{ marginTop: 4 }}>
                  <Tag color="blue" style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}>
                    {lastPromoteResult.targetEndpoint}
                  </Tag>
                  <Tag style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}>
                    v{lastPromoteResult.provenance.itemVersion} · #
                    {shortSha(lastPromoteResult.provenance.contentSha256)}
                  </Tag>
                  {lastPromoteResult.assetUrl ? (
                    <Button
                      size="small"
                      type="link"
                      icon={<ExportOutlined />}
                      href={lastPromoteResult.assetUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ paddingInline: 4 }}
                      data-testid="swc-promote-open-link"
                    >
                      {copy.promoteOpenAsset}
                    </Button>
                  ) : null}
                  <Button
                    size="small"
                    type="link"
                    icon={<CopyOutlined />}
                    style={{ paddingInline: 4 }}
                    onClick={() => {
                      void copyText(JSON.stringify(lastPromoteResult.payload, null, 2)).then(
                        (ok) => {
                          if (ok) message.success(copy.promoteCopiedPayloadToast);
                          else message.error(copy.copyFailed);
                        },
                      );
                    }}
                  >
                    {copy.promoteCopyPayload}
                  </Button>
                </Space>
                <pre className="acf-swc-payload-pre">
                  <code>{JSON.stringify(lastPromoteResult.payload, null, 2)}</code>
                </pre>
              </div>
            }
          />
        ) : null}

        {/* 历史沉淀血缘列表 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Text strong style={{ fontSize: 12.5 }}>
            <LinkOutlined style={{ marginInlineEnd: 6 }} />
            {copy.promoteHistoryHeading(promotedHistory.length)}
          </Text>
          {promotedHistory.length === 0 ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.promoteHistoryEmpty}
            </Text>
          ) : (
            promotedHistory.map((rec, idx) => (
              <div
                key={`${rec.target}-${rec.promotedAt}-${idx}`}
                className="acf-swc-history-row"
              >
                <div style={{ minWidth: 0 }}>
                  <Space size={6} wrap>
                    <Tag color={rec.mode === 'created' ? 'green' : 'blue'} style={{ marginInlineEnd: 0 }}>
                      {copy.targetLabels[rec.target]}
                    </Tag>
                    <Tag style={{ marginInlineEnd: 0 }}>
                      {rec.mode === 'created' ? copy.promoteModeCreated : copy.promoteModePrefill}
                    </Tag>
                    <Text strong style={{ fontSize: 12.5 }}>
                      {rec.title}
                    </Text>
                  </Space>
                  <div className="acf-swc-rev-sub" style={{ marginTop: 4 }}>
                    <span style={{ fontFamily: FONT_STACKS.mono }}>v{rec.sourceVersion}</span>
                    <span>{formatDateTime(rec.promotedAt)}</span>
                    {rec.promotedByUsername ? <span>@{rec.promotedByUsername}</span> : null}
                  </div>
                </div>
                {rec.assetUrl ? (
                  <Button
                    size="small"
                    type="link"
                    icon={<ExportOutlined />}
                    href={rec.assetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {copy.promoteOpenAsset}
                  </Button>
                ) : null}
              </div>
            ))
          )}
        </div>
      </div>
    );
  };

  // ── 面板主体渲染 ───────────────────────────────────────────────────────────

  if (!activeSessionId) {
    return (
      <div className="acf-swc-empty-stage" data-testid="swc-no-session">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <div>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>{copy.noSessionTitle}</div>
              <Text type="secondary" style={{ fontSize: 12.5 }}>
                {copy.noSessionDesc}
              </Text>
            </div>
          }
        />
      </div>
    );
  }

  const body = (
    <div
      className={`acf-swc-shell${embedded ? ' acf-swc-shell--embedded' : ''}`}
      data-testid="session-workspace-canvas-panel"
    >
      {/* 左侧紧凑产物列表栏 */}
      <aside className="acf-swc-sidebar" aria-label={copy.drawerTitle}>
        <div className="acf-swc-sidebar-head">
          <div className="acf-swc-sidebar-actions">
            <Button
              size="small"
              type="primary"
              icon={<PlusOutlined />}
              onClick={openCreateModal}
              style={{ flex: 1 }}
              data-testid="swc-new-artifact-btn"
            >
              {copy.newArtifact}
            </Button>
            <Tooltip title={copy.refresh}>
              <Button
                size="small"
                icon={<ReloadOutlined spin={listLoading} />}
                aria-label={copy.refresh}
                onClick={() => void loadList()}
                data-testid="swc-refresh-btn"
              />
            </Tooltip>
          </div>

          <Input
            size="small"
            allowClear
            prefix={<SearchOutlined style={{ color: token.colorTextQuaternary }} />}
            placeholder={copy.searchPlaceholder}
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            data-testid="swc-search-input"
          />

          <div className="acf-swc-sidebar-filters">
            <Select
              size="small"
              style={{ flex: 1, minWidth: 0 }}
              value={typeFilter}
              onChange={(val) => setTypeFilter(val)}
              data-testid="swc-type-filter-select"
              options={[
                { value: 'all', label: copy.allTypes },
                ...SESSION_WORKSPACE_ARTIFACT_TYPES.map((typeKey) => ({
                  value: typeKey,
                  label: copy.typeLabels[typeKey],
                })),
              ]}
            />
            <Tooltip title={copy.pinnedOnlyTip}>
              <Button
                size="small"
                type={pinnedOnly ? 'primary' : 'default'}
                icon={pinnedOnly ? <PushpinFilled /> : <PushpinOutlined />}
                aria-pressed={pinnedOnly}
                onClick={() => setPinnedOnly((prev) => !prev)}
                data-testid="swc-pinned-only-btn"
              />
            </Tooltip>
          </div>

          <div className="acf-swc-sidebar-meta">
            <span>{copy.countSummary(items.length, pinnedCount)}</span>
            {filteredItems.length !== items.length ? (
              <span>{filteredItems.length}</span>
            ) : null}
          </div>
        </div>

        <div className="acf-swc-list" role="listbox" aria-label={copy.drawerTitle}>
          {listError ? (
            <Alert
              type="error"
              showIcon
              title={listError}
              action={
                <Button size="small" onClick={() => void loadList()}>
                  {copy.retry}
                </Button>
              }
            />
          ) : listLoading && items.length === 0 ? (
            <div style={{ padding: 28, textAlign: 'center' }}>
              <Spin size="small" />
            </div>
          ) : filteredItems.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                items.length === 0 ? copy.emptyListTitle : copy.emptyListFiltered
              }
              style={{ marginBlock: 24 }}
            >
              {items.length === 0 ? (
                <Button size="small" type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>
                  {copy.createFirstBtn}
                </Button>
              ) : null}
            </Empty>
          ) : (
            filteredItems.map((item) => {
              const selected = item.id === selectedId;
              const chip = buildCompactMetaChip(item, copy);
              const promotedCount = item.promotedAssets?.length ?? 0;

              return (
                <div
                  key={item.id}
                  role="option"
                  tabIndex={0}
                  aria-selected={selected}
                  data-testid={`swc-item-card-${item.id}`}
                  className={`acf-swc-item${selected ? ' acf-swc-item--selected' : ''}${
                    item.pinned ? ' acf-swc-item--pinned' : ''
                  }`}
                  onClick={() => setSelectedId(item.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedId(item.id);
                    }
                  }}
                >
                  <div className="acf-swc-item-top">
                    <div className="acf-swc-item-title-wrap">
                      <span
                        className={`acf-swc-type-badge acf-swc-type-badge--icon-only acf-swc-type-badge--${item.artifactType}`}
                        title={copy.typeLabels[item.artifactType]}
                      >
                        {renderArtifactTypeIcon(item.artifactType)}
                      </span>
                      <span className="acf-swc-item-title" title={item.title}>
                        {item.title}
                      </span>
                    </div>

                    <Tooltip title={item.pinned ? copy.unpinTip : copy.pinTip}>
                      <button
                        type="button"
                        className={`acf-swc-pin-btn${
                          item.pinned ? ' acf-swc-pin-btn--active' : ''
                        }`}
                        aria-label={item.pinned ? copy.unpinTip : copy.pinTip}
                        aria-pressed={item.pinned}
                        disabled={pinBusyId === item.id}
                        data-testid={`swc-pin-toggle-${item.id}`}
                        onClick={(e) => void handleTogglePin(item, e)}
                      >
                        {item.pinned ? <PushpinFilled /> : <PushpinOutlined />}
                      </button>
                    </Tooltip>
                  </div>

                  {item.summary ? (
                    <div className="acf-swc-item-summary">{item.summary}</div>
                  ) : null}

                  <div className="acf-swc-item-foot">
                    <Space size={4} wrap>
                      <span style={{ fontFamily: FONT_STACKS.mono }}>v{item.version}</span>
                      {chip ? <span>· {chip}</span> : null}
                      {promotedCount > 0 ? (
                        <Tag
                          color="green"
                          style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px', paddingInline: 4 }}
                        >
                          {copy.promotedBadge(promotedCount)}
                        </Tag>
                      ) : null}
                    </Space>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* 右侧交互预览 / 编辑 / 版本对比 / 资产沉淀工作区 */}
      <section className="acf-swc-main">
        {!selectedItem ? (
          <div className="acf-swc-empty-stage">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={copy.emptySelectHint}
            >
              <Button type="primary" size="small" icon={<PlusOutlined />} onClick={openCreateModal}>
                {copy.newArtifact}
              </Button>
            </Empty>
          </div>
        ) : (
          <>
            <header className="acf-swc-detail-head">
              <div className="acf-swc-detail-head-row">
                <div className="acf-swc-detail-title-group">
                  <span
                    className={`acf-swc-type-badge acf-swc-type-badge--${selectedItem.artifactType}`}
                  >
                    {renderArtifactTypeIcon(selectedItem.artifactType)}
                    <span>{copy.typeLabels[selectedItem.artifactType]}</span>
                  </span>
                  <h4 className="acf-swc-detail-title" title={selectedItem.title}>
                    {selectedItem.title}
                  </h4>
                  <Tag style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}>
                    v{selectedItem.version}
                  </Tag>
                </div>

                <Space size={4} style={{ flexShrink: 0 }}>
                  <Tooltip title={selectedItem.pinned ? copy.unpinTip : copy.pinTip}>
                    <Button
                      size="small"
                      type={selectedItem.pinned ? 'primary' : 'text'}
                      ghost={selectedItem.pinned}
                      icon={selectedItem.pinned ? <PushpinFilled /> : <PushpinOutlined />}
                      loading={pinBusyId === selectedItem.id}
                      onClick={() => void handleTogglePin(selectedItem)}
                      data-testid="swc-detail-pin-btn"
                    />
                  </Tooltip>
                  <Tooltip title={copy.copyContent}>
                    <Button
                      size="small"
                      type="text"
                      icon={
                        copiedRaw ? (
                          <CheckOutlined style={{ color: token.colorSuccess }} />
                        ) : (
                          <CopyOutlined />
                        )
                      }
                      onClick={() => void handleCopyRaw()}
                      data-testid="swc-detail-copy-btn"
                    />
                  </Tooltip>
                  <Tooltip title={copy.deleteBtn}>
                    <Button
                      size="small"
                      type="text"
                      danger
                      icon={<DeleteOutlined />}
                      loading={deleteBusy}
                      data-testid="swc-detail-delete-btn"
                      onClick={(event) => {
                        void dangerPopconfirm({
                          title: copy.deleteConfirmTitle,
                          description: copy.deleteConfirmDesc,
                          okText: copy.confirmDelete,
                          cancelText: copy.cancel,
                          event,
                        }).then((ok) => {
                          if (ok) void handleDeleteItem(selectedItem);
                        });
                      }}
                    />
                  </Tooltip>
                </Space>
              </div>

              <div className="acf-swc-detail-sub">
                {selectedItem.summary ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {selectedItem.summary}
                  </Text>
                ) : null}
                {selectedItem.language ? (
                  <Tag style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono, fontSize: 11 }}>
                    {selectedItem.language}
                  </Tag>
                ) : null}
                {selectedItem.sourceStepSeq !== null && selectedItem.sourceStepSeq !== undefined ? (
                  <Tag color="blue" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                    {copy.sourceStepTag(selectedItem.sourceStepSeq)}
                  </Tag>
                ) : null}
                {(selectedItem.tags ?? []).map((tag) => (
                  <Tag key={tag} style={{ marginInlineEnd: 0, fontSize: 11 }}>
                    #{tag}
                  </Tag>
                ))}
              </div>
            </header>

            <div className="acf-swc-tabs-wrap">
              <Tabs
                activeKey={activeTab}
                onChange={(key) => setActiveTab(key as DetailTabKey)}
                size="small"
                items={[
                  {
                    key: 'preview',
                    label: (
                      <Space size={4}>
                        <EyeOutlined />
                        <span>{copy.tabs.preview}</span>
                      </Space>
                    ),
                    children: renderPreviewTab(selectedItem),
                  },
                  {
                    key: 'edit',
                    label: (
                      <Space size={4}>
                        <EditOutlined />
                        <span>{copy.tabs.edit}</span>
                        {draftDirty ? <Badge status="warning" /> : null}
                      </Space>
                    ),
                    children: renderEditTab(selectedItem),
                  },
                  {
                    key: 'revisions',
                    label: (
                      <Space size={4}>
                        <HistoryOutlined />
                        <span>{copy.tabs.revisions}</span>
                        <Tag
                          style={{
                            marginInlineEnd: 0,
                            fontSize: 10,
                            lineHeight: '16px',
                            paddingInline: 4,
                          }}
                        >
                          {selectedItem.revisionCount}
                        </Tag>
                      </Space>
                    ),
                    children:
                      detailError ? (
                        <Alert
                          type="error"
                          showIcon
                          title={detailError}
                          action={
                            <Button
                              size="small"
                              onClick={() => {
                                if (selectedId) void loadDetail(selectedId);
                              }}
                              data-testid="swc-detail-retry-btn"
                            >
                              {copy.retry}
                            </Button>
                          }
                        />
                      ) : activeDetail ? (
                        renderRevisionsTab(activeDetail)
                      ) : detailLoading ? (
                        <div style={{ padding: 32, textAlign: 'center' }}>
                          <Spin />
                        </div>
                      ) : (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} />
                      ),
                  },
                  {
                    key: 'promote',
                    label: (
                      <Space size={4}>
                        <RocketOutlined />
                        <span>{copy.tabs.promote}</span>
                      </Space>
                    ),
                    children: renderPromoteTab(activeDetail ?? selectedItem),
                  },
                ]}
              />
            </div>
          </>
        )}
      </section>

      {/* 新建产物快速弹窗 */}
      <Modal
        open={createOpen}
        title={copy.createModalTitle}
        onCancel={() => setCreateOpen(false)}
        onOk={() => void handleCreateArtifact()}
        okText={copy.createSubmitBtn}
        cancelText={copy.cancel}
        confirmLoading={createBusy}
        width={620}
        destroyOnHidden
        data-testid="swc-create-modal"
      >
        <div className="acf-swc-edit-form" style={{ marginTop: 8 }}>
          <div className="acf-swc-edit-grid">
            <div>
              <label className="acf-swc-field-label" htmlFor="swc-create-title">
                {copy.fieldTitle}
              </label>
              <Input
                id="swc-create-title"
                size="small"
                maxLength={SESSION_WORKSPACE_MAX_TITLE_LENGTH}
                value={createTitle}
                placeholder={copy.fieldTitlePlaceholder}
                onChange={(e) => setCreateTitle(e.target.value)}
                data-testid="swc-create-title-input"
              />
            </div>
            <div>
              <label className="acf-swc-field-label" htmlFor="swc-create-type">
                {copy.fieldType}
              </label>
              <Select
                id="swc-create-type"
                size="small"
                style={{ width: '100%' }}
                value={createType}
                onChange={(val) => {
                  setCreateType(val);
                  if (!createLanguage.trim() && STARTER_TEMPLATES[val].language) {
                    setCreateLanguage(STARTER_TEMPLATES[val].language);
                  }
                }}
                options={SESSION_WORKSPACE_ARTIFACT_TYPES.map((typeKey) => ({
                  value: typeKey,
                  label: (
                    <Space size={6}>
                      {renderArtifactTypeIcon(typeKey)}
                      <span>{copy.typeLabels[typeKey]}</span>
                    </Space>
                  ),
                }))}
              />
            </div>
            <div>
              <label className="acf-swc-field-label" htmlFor="swc-create-lang">
                {copy.fieldLanguage}
              </label>
              <Input
                id="swc-create-lang"
                size="small"
                maxLength={SESSION_WORKSPACE_MAX_LANGUAGE_LENGTH}
                value={createLanguage}
                placeholder={copy.fieldLanguagePlaceholder}
                onChange={(e) => setCreateLanguage(e.target.value)}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
            <div>
              <label className="acf-swc-field-label" htmlFor="swc-create-summary">
                {copy.fieldSummary}
              </label>
              <Input
                id="swc-create-summary"
                size="small"
                maxLength={SESSION_WORKSPACE_MAX_SUMMARY_LENGTH}
                value={createSummary}
                placeholder={copy.fieldSummaryPlaceholder}
                onChange={(e) => setCreateSummary(e.target.value)}
              />
            </div>
            <div>
              <label className="acf-swc-field-label" htmlFor="swc-create-tags">
                {copy.fieldTags}
              </label>
              <Select
                id="swc-create-tags"
                mode="tags"
                size="small"
                style={{ width: '100%' }}
                maxCount={SESSION_WORKSPACE_MAX_TAGS}
                value={createTags}
                placeholder={copy.fieldTagsPlaceholder}
                onChange={setCreateTags}
              />
            </div>
          </div>

          <div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 4,
              }}
            >
              <label className="acf-swc-field-label" htmlFor="swc-create-content" style={{ marginBottom: 0 }}>
                {copy.fieldContent}
              </label>
              <Button
                size="small"
                type="link"
                style={{ padding: 0, height: 'auto', fontSize: 12 }}
                onClick={() => {
                  const starter = STARTER_TEMPLATES[createType];
                  setCreateContent(starter.content);
                  if (starter.language) setCreateLanguage(starter.language);
                }}
              >
                {copy.useStarterBtn}
              </Button>
            </div>
            <Input.TextArea
              id="swc-create-content"
              className="acf-swc-editor-textarea"
              rows={9}
              maxLength={SESSION_WORKSPACE_MAX_CONTENT_LENGTH}
              value={createContent}
              placeholder={copy.fieldContentPlaceholder}
              onChange={(e) => setCreateContent(e.target.value)}
              data-testid="swc-create-content-textarea"
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Switch size="small" checked={createPinned} onChange={setCreatePinned} />
            <Text style={{ fontSize: 12.5 }}>{copy.fieldPinnedOnCreate}</Text>
          </div>
        </div>
      </Modal>
    </div>
  );

  if (embedded) {
    return (
      <div className="acf-swc-embedded-wrap" data-testid="session-workspace-canvas-embedded">
        <div className="acf-swc-embedded-header">
          <Space size={8} wrap>
            <AppstoreOutlined style={{ color: token.colorPrimary }} />
            <Text strong style={{ fontSize: 13.5 }}>
              {copy.drawerTitle}
            </Text>
            {sessionTitle?.trim() ? (
              <Text type="secondary" ellipsis style={{ maxWidth: 220, fontSize: 12 }}>
                {sessionTitle.trim()}
              </Text>
            ) : null}
          </Space>
          {onClose ? (
            <Button size="small" type="text" onClick={onClose}>
              {copy.closePanel}
            </Button>
          ) : null}
        </div>
        {body}
      </div>
    );
  }

  return body;
}

// ── 默认导出：AntD Drawer 包装器（默认 width=760；传 embedded=true 时切换内嵌分栏） ──

export default function SessionWorkspaceCanvasDrawer({
  open,
  onClose,
  width = 760,
  embedded = false,
  sessionId,
  sessionTitle,
  initialItemId,
  refreshKey,
  onItemsChanged,
}: SessionWorkspaceCanvasDrawerProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;
  const isMobile = useIsMobile();
  const { token } = theme.useToken();

  if (embedded) {
    if (!open) return null;
    return (
      <SessionWorkspaceCanvasPanel
        sessionId={sessionId}
        sessionTitle={sessionTitle}
        embedded
        onClose={onClose}
        initialItemId={initialItemId}
        refreshKey={refreshKey}
        onItemsChanged={onItemsChanged}
      />
    );
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={isMobile ? '100%' : width}
      destroyOnHidden
      rootClassName="acf-swc-drawer"
      data-testid="session-workspace-canvas-drawer"
      title={
        <Space size={8} wrap>
          <AppstoreOutlined style={{ color: token.colorPrimary }} />
          <span>{copy.drawerTitle}</span>
          {sessionTitle?.trim() ? (
            <Text
              type="secondary"
              ellipsis
              style={{ maxWidth: 260, fontWeight: 400, fontSize: 13 }}
            >
              {sessionTitle.trim()}
            </Text>
          ) : null}
        </Space>
      }
    >
      <SessionWorkspaceCanvasPanel
        sessionId={sessionId}
        sessionTitle={sessionTitle}
        initialItemId={initialItemId}
        refreshKey={refreshKey}
        onItemsChanged={onItemsChanged}
      />
    </Drawer>
  );
}
