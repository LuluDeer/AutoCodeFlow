// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2461 > 900、McpHubProfilesPanel@L1790 函数体 790 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ApiOutlined,
  CheckOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  EyeOutlined,
  LinkOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  ThunderboltOutlined,
  UnlockOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  createMcpHubProfile,
  deleteMcpHubProfile,
  getMcpHubToolsPreview,
  listMcpHubProfiles,
  updateMcpHubProfile,
} from '../../api/mcpHub';
import StateError from '../../components/StateError';
import { copyText } from '../../utils/clipboard';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import { mcpServersApi } from './api';
import {
  MCP_HUB_DESCRIPTION_MAX_LENGTH,
  MCP_HUB_MAX_ALLOWED_SERVERS,
  MCP_HUB_MAX_GLOBS,
  MCP_HUB_MAX_GLOB_LENGTH,
  MCP_HUB_META_TOOLS,
  MCP_HUB_NAME_MAX_LENGTH,
  MCP_HUB_RPM_DEFAULT,
  MCP_HUB_RPM_MAX,
  MCP_HUB_RPM_MIN,
  MCP_HUB_SLUG_MAX_LENGTH,
  MCP_HUB_THRESHOLD_DEFAULT,
  MCP_HUB_THRESHOLD_MAX,
  MCP_HUB_THRESHOLD_MIN,
  MCP_HUB_TOKEN_PLACEHOLDER,
  buildCreateMcpHubProfilePayload,
  buildSafeStreamableHttpSnippet,
  extractSchemaParamSummary,
  isUuidShape,
  isValidMcpHubSlug,
  normalizeHubEndpointUrl,
  parseGlobLines,
  parseServerIdList,
  slugifyMcpHubInput,
  splitNamespacedToolName,
  type McpHubProfileView,
  type McpHubProfilesPanelProps,
  type McpHubReadOnlySource,
  type McpHubToolsPreviewResponse,
  type McpHubUpstreamServerOption,
  type ProjectedHubTool,
} from './mcpHubTypes';
import './mcp-hub.css';

const { Text, Title } = Typography;
const { TextArea } = Input;

type LocaleKey = 'zh' | 'en';
type ProfileFilterKey = 'all' | 'enabled' | 'disabled' | 'readOnly';
type ViewModeKey = 'cards' | 'table';
type PillTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

interface PanelCopy {
  panelTitle: string;
  panelSubtitle: string;
  readOnlyBanner: string;
  readOnlyTooltip: string;
  lastSynced: string;
  refresh: string;
  createProfile: string;
  // KPI
  kpiProfiles: string;
  kpiProfilesHint: (enabled: number, total: number) => string;
  kpiReadOnlyLocked: string;
  kpiReadOnlyLockedHint: string;
  kpiProgressive: string;
  kpiProgressiveHint: string;
  kpiProjectedTools: string;
  kpiProjectedToolsHint: string;
  // Filters
  searchPlaceholder: string;
  filterAll: string;
  filterEnabled: string;
  filterDisabled: string;
  filterReadOnly: string;
  viewCards: string;
  viewTable: string;
  emptyTitle: string;
  emptyFilteredTitle: string;
  // Badges & card specs
  statusEnabled: string;
  statusDisabled: string;
  lockReadOnly: string;
  lockReadWrite: string;
  bm25Badge: (threshold: number) => string;
  bm25ActiveBadge: (threshold: number) => string;
  rpmBadge: (rpm: number) => string;
  specProjectedTools: string;
  specExposedTools: string;
  specMatchedServers: string;
  specFailClosedHint: string;
  allowGlobsLabel: string;
  denyGlobsLabel: string;
  updatedAtLabel: string;
  endpointLabel: string;
  // Actions
  previewAction: string;
  editAction: string;
  deleteAction: string;
  deleteConfirmTitle: (slug: string) => string;
  deleteConfirmDesc: string;
  deleteOk: string;
  cancel: string;
  save: string;
  create: string;
  // Toasts
  createdToast: (slug: string) => string;
  updatedToast: (slug: string) => string;
  deletedToast: (slug: string) => string;
  toggledToast: (slug: string, enabled: boolean) => string;
  copiedConfigToast: string;
  copiedUrlToast: string;
  copyFailToast: string;
  // Editor Drawer
  editorCreateTitle: string;
  editorEditTitle: (slug: string) => string;
  sectionIdentity: string;
  sectionGovernance: string;
  sectionScope: string;
  fieldName: string;
  fieldNamePlaceholder: string;
  fieldSlug: string;
  fieldSlugPlaceholder: string;
  fieldSlugHint: string;
  autoSlugBtn: string;
  fieldDescription: string;
  fieldDescriptionPlaceholder: string;
  fieldEnabled: string;
  fieldEnabledHint: string;
  fieldReadOnlyOnly: string;
  fieldReadOnlyOnlyHint: string;
  fieldThreshold: string;
  fieldThresholdHint: string;
  fieldRpmLimit: string;
  fieldRpmLimitHint: string;
  fieldAllowedServers: string;
  fieldAllowedServersPlaceholder: string;
  fieldAllowedServersHint: string;
  fieldAllowGlobs: string;
  fieldAllowGlobsHint: string;
  fieldDenyGlobs: string;
  fieldDenyGlobsHint: string;
  fieldProjectId: string;
  fieldProjectIdPlaceholder: string;
  // Validation
  errNameRequired: string;
  errNameTooLong: string;
  errSlugInvalid: string;
  errDescTooLong: string;
  errThresholdRange: string;
  errRpmRange: string;
  errServerIdsInvalid: string;
  errServerIdsTooMany: string;
  errGlobsInvalid: string;
  errProjectIdInvalid: string;
  // Preview Drawer
  previewDrawerTitle: (name: string) => string;
  previewRefresh: string;
  funnelServers: string;
  funnelUpstream: string;
  funnelDenyFiltered: string;
  funnelAllowFiltered: string;
  funnelReadOnlyFiltered: string;
  funnelProjected: string;
  funnelExposed: string;
  progressiveActiveTitle: (projected: number, threshold: number) => string;
  progressiveActiveDesc: string;
  progressiveDirectTitle: (projected: number, threshold: number) => string;
  progressiveDirectDesc: string;
  metaToolsLabel: string;
  configSectionTitle: string;
  configSecretNotice: (placeholder: string) => string;
  copyConfigBtn: string;
  copiedBtn: string;
  copyUrlBtn: string;
  bm25TestTitle: string;
  bm25TestPlaceholder: string;
  bm25TestRun: string;
  bm25TestClear: string;
  bm25ResultMeta: (matches: number, indexed: number) => string;
  bm25NearestSuggestion: (suggestion: string) => string;
  bm25NoMatches: string;
  toolsListTitle: (count: number) => string;
  toolsFilterPlaceholder: string;
  toolsEmpty: string;
  colToolName: string;
  colServer: string;
  colReadOnly: string;
  colParams: string;
  colDescription: string;
  readOnlyYes: (source: McpHubReadOnlySource) => string;
  readOnlyNo: string;
  paramsCount: (total: number, required: number) => string;
  // Table columns
  colProfile: string;
  colStatus: string;
  colSecurity: string;
  colProgressive: string;
  colRpm: string;
  colTools: string;
  colActions: string;
  loadingLabel: string;
  loadFailTitle: string;
}

const COPY: Record<LocaleKey, PanelCopy> = {
  zh: {
    panelTitle: '受控虚拟 MCP Hub 配置文件',
    panelSubtitle:
      '将多台上游 MCP 服务器聚合为按角色与策略受控的虚拟 Streamable-HTTP 入口，支持只读锁定、BM25 渐进式发现与 RPM 限流。',
    readOnlyBanner: '当前为只读视图：可预览工具投影与复制接入配置，变更操作需要管理员权限。',
    readOnlyTooltip: '仅管理员可创建、编辑、启停或删除虚拟 Hub 配置文件',
    lastSynced: '最近同步',
    refresh: '刷新',
    createProfile: '新建虚拟配置',
    kpiProfiles: '虚拟配置总数',
    kpiProfilesHint: (enabled, total) => `已启用 ${enabled} / ${total}`,
    kpiReadOnlyLocked: '只读安全锁定',
    kpiReadOnlyLockedHint: '开启 readOnlyOnly 强制拦截写操作',
    kpiProgressive: 'BM25 渐进模式',
    kpiProgressiveHint: '投影工具超过阈值自动切换两步发现',
    kpiProjectedTools: '已投影工具数',
    kpiProjectedToolsHint: '来自已启用配置的可见工具总计',
    searchPlaceholder: '搜索 slug、名称或说明',
    filterAll: '全部',
    filterEnabled: '已启用',
    filterDisabled: '已停用',
    filterReadOnly: '仅只读锁定',
    viewCards: '卡片',
    viewTable: '表格',
    emptyTitle: '尚未创建虚拟 MCP Hub 配置文件',
    emptyFilteredTitle: '没有符合当前筛选条件的虚拟配置',
    statusEnabled: '已启用',
    statusDisabled: '已停用',
    lockReadOnly: '只读锁定',
    lockReadWrite: '读写放行',
    bm25Badge: (threshold) => `BM25 阈值 ${threshold}`,
    bm25ActiveBadge: (threshold) => `BM25 渐进中 (>${threshold})`,
    rpmBadge: (rpm) => `${rpm} RPM`,
    specProjectedTools: '投影工具',
    specExposedTools: '对外暴露',
    specMatchedServers: '匹配服务器',
    specFailClosedHint: '未选服务器（默认 fail-closed 暴露 0 个工具）',
    allowGlobsLabel: '允许 Glob',
    denyGlobsLabel: '拒绝 Glob',
    updatedAtLabel: '更新时间',
    endpointLabel: 'RPC 入口',
    previewAction: '工具预览与配置',
    editAction: '编辑',
    deleteAction: '删除',
    deleteConfirmTitle: (slug) => `确认删除虚拟配置 "${slug}"？`,
    deleteConfirmDesc: '删除后该 Streamable-HTTP 挂载点将立即不可用，外部客户端调用会返回 404。',
    deleteOk: '确认删除',
    cancel: '取消',
    save: '保存修改',
    create: '创建配置',
    createdToast: (slug) => `虚拟配置 "${slug}" 已创建`,
    updatedToast: (slug) => `虚拟配置 "${slug}" 已更新`,
    deletedToast: (slug) => `虚拟配置 "${slug}" 已删除`,
    toggledToast: (slug, enabled) =>
      `虚拟配置 "${slug}" 已${enabled ? '启用' : '停用'}`,
    copiedConfigToast: 'Streamable-HTTP 客户端配置 JSON 已复制到剪贴板',
    copiedUrlToast: 'Streamable-HTTP 端点 URL 已复制到剪贴板',
    copyFailToast: '复制失败，请手动选中复制',
    editorCreateTitle: '新建虚拟 MCP Hub 配置',
    editorEditTitle: (slug) => `编辑虚拟配置: ${slug}`,
    sectionIdentity: '基础标识',
    sectionGovernance: '安全与限流治理',
    sectionScope: '上游服务器与工具过滤',
    fieldName: '配置名称',
    fieldNamePlaceholder: '例如：研发只读检索入口',
    fieldSlug: '唯一 Slug（挂载路径）',
    fieldSlugPlaceholder: '例如：eng-readonly-hub',
    fieldSlugHint: '小写字母、数字与连字符（1-80 字符），挂载为 /api/mcp-hub/rpc/<slug>',
    autoSlugBtn: '按名称生成',
    fieldDescription: '用途说明',
    fieldDescriptionPlaceholder: '说明面向的团队、Agent 或权限边界',
    fieldEnabled: '启用此虚拟入口',
    fieldEnabledHint: '停用后 Streamable-HTTP RPC 调用将被拒绝。',
    fieldReadOnlyOnly: '强制只读锁定 (readOnlyOnly)',
    fieldReadOnlyOnlyHint: '开启后仅投影并放行只读工具，写操作与破坏性工具在投影与调用期双层阻断。',
    fieldThreshold: 'BM25 渐进式发现阈值',
    fieldThresholdHint: '当投影工具数严格大于此阈值时，tools/list 切换为 search_hub_tools + call_hub_tool（1-5000）。',
    fieldRpmLimit: '每分钟请求上限 (RPM)',
    fieldRpmLimitHint: '按配置维度限制客户端 RPC 调用速率（1-60000）。',
    fieldAllowedServers: '允许聚合的上游 MCP 服务器',
    fieldAllowedServersPlaceholder: '选择已登记的 MCP 服务器或输入服务器 UUID',
    fieldAllowedServersHint: '留空时遵循 fail-closed 原则，不聚合任何上游服务器（投影 0 个工具）。',
    fieldAllowGlobs: '工具允许通配符 (toolAllowGlobs)',
    fieldAllowGlobsHint: '逗号或换行分隔，支持 * 与 ?（默认 * 表示允许全部）。',
    fieldDenyGlobs: '工具拒绝通配符 (toolDenyGlobs)',
    fieldDenyGlobsHint: '拒绝优先于允许；逗号或换行分隔，如 *delete*, *drop*。',
    fieldProjectId: '绑定项目 UUID（可选）',
    fieldProjectIdPlaceholder: '留空表示全局配置',
    errNameRequired: '请输入配置名称',
    errNameTooLong: `配置名称不能超过 ${MCP_HUB_NAME_MAX_LENGTH} 字符`,
    errSlugInvalid: 'Slug 须为 1-80 位小写字母/数字/连字符，且首尾不能为连字符',
    errDescTooLong: `说明不能超过 ${MCP_HUB_DESCRIPTION_MAX_LENGTH} 字符`,
    errThresholdRange: `BM25 阈值须为 ${MCP_HUB_THRESHOLD_MIN}-${MCP_HUB_THRESHOLD_MAX} 的整数`,
    errRpmRange: `RPM 上限须为 ${MCP_HUB_RPM_MIN}-${MCP_HUB_RPM_MAX} 的整数`,
    errServerIdsInvalid: '上游服务器 ID 必须为合法 UUID 格式',
    errServerIdsTooMany: `最多关联 ${MCP_HUB_MAX_ALLOWED_SERVERS} 台上游服务器`,
    errGlobsInvalid: `通配符最多 ${MCP_HUB_MAX_GLOBS} 条，单条不超过 ${MCP_HUB_MAX_GLOB_LENGTH} 字符`,
    errProjectIdInvalid: '项目 ID 必须为合法 UUID 格式',
    previewDrawerTitle: (name) => `工具投影与客户端接入: ${name}`,
    previewRefresh: '重新投影',
    funnelServers: '匹配服务器',
    funnelUpstream: '上游工具',
    funnelDenyFiltered: '拒绝过滤',
    funnelAllowFiltered: '白名单过滤',
    funnelReadOnlyFiltered: '只读拦截',
    funnelProjected: '投影可见',
    funnelExposed: 'RPC 暴露',
    progressiveActiveTitle: (projected, threshold) =>
      `BM25 渐进式发现已激活 (${projected} > ${threshold})`,
    progressiveActiveDesc:
      '投影工具总数超过阈值，MCP tools/list 仅暴露 2 个元工具以节省模型上下文窗口，客户端先检索再按名调用。',
    progressiveDirectTitle: (projected, threshold) =>
      `直出工具模式 (${projected} <= ${threshold})`,
    progressiveDirectDesc:
      '投影工具数未超过渐进阈值，MCP tools/list 直接返回全部命名空间工具定义。',
    metaToolsLabel: '对外暴露的元工具',
    configSectionTitle: 'Streamable-HTTP MCP 客户端配置 (JSON)',
    configSecretNotice: (placeholder) =>
      `安全提示：配置仅包含占位符 ${placeholder}，绝不写入真实凭据；复制后请在本地替换为个人 ACF API Key 或 JWT。`,
    copyConfigBtn: '一键复制 JSON 配置',
    copiedBtn: '已复制',
    copyUrlBtn: '复制端点 URL',
    bm25TestTitle: 'BM25 渐进检索试跑',
    bm25TestPlaceholder: '输入关键词测试 search_hub_tools 排序（如 git commit）',
    bm25TestRun: '试检',
    bm25TestClear: '清空',
    bm25ResultMeta: (matches, indexed) =>
      `命中 ${matches} 条（已索引 ${indexed} 个投影工具）`,
    bm25NearestSuggestion: (s) => `拼写建议: ${s}`,
    bm25NoMatches: '未命中任何投影工具',
    toolsListTitle: (count) => `命名空间工具投影清单 (${count})`,
    toolsFilterPlaceholder: '按 <serverSlug>__<toolName>、服务器或描述筛选',
    toolsEmpty: '当前配置未投影出任何工具，请检查上游服务器绑定、只读锁定与 Glob 规则。',
    colToolName: '命名空间工具名',
    colServer: '上游服务器',
    colReadOnly: '只读判定',
    colParams: '参数',
    colDescription: '描述',
    readOnlyYes: (source) =>
      source === 'hint'
        ? '只读 (注解)'
        : source === 'verb'
          ? '只读 (动词)'
          : '只读',
    readOnlyNo: '可写 / 未声明',
    paramsCount: (total, required) =>
      total === 0 ? '无参' : `${total} 项 (${required} 必填)`,
    colProfile: '配置 / Slug',
    colStatus: '状态',
    colSecurity: '安全策略',
    colProgressive: 'BM25 阈值',
    colRpm: 'RPM 上限',
    colTools: '投影工具',
    colActions: '操作',
    loadingLabel: '加载虚拟 MCP Hub 配置中...',
    loadFailTitle: '虚拟 MCP Hub 配置加载失败',
  },
  en: {
    panelTitle: 'Governed Virtual MCP Hub Profiles',
    panelSubtitle:
      'Aggregate upstream MCP servers into policy-governed Streamable-HTTP endpoints with read-only locking, BM25 progressive discovery, and RPM caps.',
    readOnlyBanner:
      'Read-only view: you can preview projected tools and copy client snippets. Profile mutations require ADMIN role.',
    readOnlyTooltip:
      'Only administrators can create, edit, toggle, or delete virtual hub profiles',
    lastSynced: 'Last synced',
    refresh: 'Refresh',
    createProfile: 'New Hub Profile',
    kpiProfiles: 'Virtual Profiles',
    kpiProfilesHint: (enabled, total) => `${enabled} enabled / ${total} total`,
    kpiReadOnlyLocked: 'Read-Only Locked',
    kpiReadOnlyLockedHint: 'Profiles enforcing readOnlyOnly guard',
    kpiProgressive: 'BM25 Progressive Active',
    kpiProgressiveHint: 'Profiles auto-switching to two-step meta-tools',
    kpiProjectedTools: 'Projected Tools',
    kpiProjectedToolsHint: 'Visible tools across enabled hub profiles',
    searchPlaceholder: 'Search by slug, name, or description',
    filterAll: 'All',
    filterEnabled: 'Enabled',
    filterDisabled: 'Disabled',
    filterReadOnly: 'Read-Only Locked',
    viewCards: 'Cards',
    viewTable: 'Table',
    emptyTitle: 'No virtual MCP Hub profiles yet',
    emptyFilteredTitle: 'No virtual profiles match the active filters',
    statusEnabled: 'Enabled',
    statusDisabled: 'Disabled',
    lockReadOnly: 'Read-Only Locked',
    lockReadWrite: 'Read + Write',
    bm25Badge: (threshold) => `BM25 >= ${threshold}`,
    bm25ActiveBadge: (threshold) => `BM25 Progressive (>${threshold})`,
    rpmBadge: (rpm) => `${rpm} RPM`,
    specProjectedTools: 'Projected Tools',
    specExposedTools: 'RPC Exposed',
    specMatchedServers: 'Matched Servers',
    specFailClosedHint: 'No servers bound (fail-closed: 0 tools exposed)',
    allowGlobsLabel: 'Allow Globs',
    denyGlobsLabel: 'Deny Globs',
    updatedAtLabel: 'Updated',
    endpointLabel: 'RPC Endpoint',
    previewAction: 'Preview & Config',
    editAction: 'Edit',
    deleteAction: 'Delete',
    deleteConfirmTitle: (slug) => `Delete virtual profile "${slug}"?`,
    deleteConfirmDesc:
      'The Streamable-HTTP mount will immediately stop serving and return 404 to connected MCP clients.',
    deleteOk: 'Delete',
    cancel: 'Cancel',
    save: 'Save Changes',
    create: 'Create Profile',
    createdToast: (slug) => `Virtual profile "${slug}" created`,
    updatedToast: (slug) => `Virtual profile "${slug}" updated`,
    deletedToast: (slug) => `Virtual profile "${slug}" deleted`,
    toggledToast: (slug, enabled) =>
      `Virtual profile "${slug}" ${enabled ? 'enabled' : 'disabled'}`,
    copiedConfigToast: 'Streamable-HTTP client config JSON copied to clipboard',
    copiedUrlToast: 'Streamable-HTTP endpoint URL copied to clipboard',
    copyFailToast: 'Copy failed, please select and copy manually',
    editorCreateTitle: 'New Virtual MCP Hub Profile',
    editorEditTitle: (slug) => `Edit Hub Profile: ${slug}`,
    sectionIdentity: 'Identity',
    sectionGovernance: 'Security & Rate Governance',
    sectionScope: 'Upstream Servers & Tool Filtering',
    fieldName: 'Display Name',
    fieldNamePlaceholder: 'e.g. Engineering Read-Only Hub',
    fieldSlug: 'Unique Slug (Mount Path)',
    fieldSlugPlaceholder: 'e.g. eng-readonly-hub',
    fieldSlugHint:
      'Lowercase letters, digits, and hyphens (1-80 chars). Mounted at /api/mcp-hub/rpc/<slug>.',
    autoSlugBtn: 'From Name',
    fieldDescription: 'Description',
    fieldDescriptionPlaceholder:
      'Describe intended consumers, agents, or governance boundaries',
    fieldEnabled: 'Enable Virtual Endpoint',
    fieldEnabledHint: 'Disabled profiles reject incoming Streamable-HTTP RPC requests.',
    fieldReadOnlyOnly: 'Enforce Read-Only Lock (readOnlyOnly)',
    fieldReadOnlyOnlyHint:
      'Restricts both tool projection and RPC dispatch to read-only tools, blocking mutating tools.',
    fieldThreshold: 'BM25 Progressive Discovery Threshold',
    fieldThresholdHint:
      'When projected tools exceed this threshold, tools/list switches to search_hub_tools + call_hub_tool (1-5000).',
    fieldRpmLimit: 'Rate Limit (RPM)',
    fieldRpmLimitHint: 'Maximum RPC requests per minute for this profile (1-60000).',
    fieldAllowedServers: 'Allowed Upstream MCP Servers',
    fieldAllowedServersPlaceholder: 'Select registered MCP servers or enter server UUIDs',
    fieldAllowedServersHint:
      'Empty selection is fail-closed: 0 upstream servers are matched and 0 tools are projected.',
    fieldAllowGlobs: 'Tool Allow Globs (toolAllowGlobs)',
    fieldAllowGlobsHint: 'Comma- or newline-separated globs supporting * and ? (defaults to *).',
    fieldDenyGlobs: 'Tool Deny Globs (toolDenyGlobs)',
    fieldDenyGlobsHint: 'Deny takes precedence over allow; comma- or newline-separated, e.g. *delete*, *drop*.',
    fieldProjectId: 'Project UUID (Optional)',
    fieldProjectIdPlaceholder: 'Leave blank for global profile',
    errNameRequired: 'Display name is required',
    errNameTooLong: `Display name cannot exceed ${MCP_HUB_NAME_MAX_LENGTH} characters`,
    errSlugInvalid:
      'Slug must be 1-80 lowercase letters, digits, or hyphens without leading/trailing hyphens',
    errDescTooLong: `Description cannot exceed ${MCP_HUB_DESCRIPTION_MAX_LENGTH} characters`,
    errThresholdRange: `BM25 threshold must be an integer between ${MCP_HUB_THRESHOLD_MIN} and ${MCP_HUB_THRESHOLD_MAX}`,
    errRpmRange: `RPM cap must be an integer between ${MCP_HUB_RPM_MIN} and ${MCP_HUB_RPM_MAX}`,
    errServerIdsInvalid: 'All upstream server IDs must be valid UUIDs',
    errServerIdsTooMany: `At most ${MCP_HUB_MAX_ALLOWED_SERVERS} upstream servers can be bound`,
    errGlobsInvalid: `Up to ${MCP_HUB_MAX_GLOBS} globs allowed, each at most ${MCP_HUB_MAX_GLOB_LENGTH} characters`,
    errProjectIdInvalid: 'Project ID must be a valid UUID',
    previewDrawerTitle: (name) => `Tools Projection & Client Config: ${name}`,
    previewRefresh: 'Re-project',
    funnelServers: 'Matched Servers',
    funnelUpstream: 'Upstream Tools',
    funnelDenyFiltered: 'Deny Filtered',
    funnelAllowFiltered: 'Allow Filtered',
    funnelReadOnlyFiltered: 'Read-Only Blocked',
    funnelProjected: 'Projected',
    funnelExposed: 'RPC Exposed',
    progressiveActiveTitle: (projected, threshold) =>
      `BM25 Progressive Discovery Active (${projected} > ${threshold})`,
    progressiveActiveDesc:
      'Projected tools exceed threshold. MCP tools/list exposes 2 meta-tools to preserve context budget; clients search then dispatch by namespaced tool name.',
    progressiveDirectTitle: (projected, threshold) =>
      `Direct Tool Exposure (${projected} <= ${threshold})`,
    progressiveDirectDesc:
      'Projected tool count is within threshold. MCP tools/list returns all namespaced tool definitions directly.',
    metaToolsLabel: 'Exposed Meta-Tools',
    configSectionTitle: 'Streamable-HTTP MCP Client Config (JSON)',
    configSecretNotice: (placeholder) =>
      `Security note: only the placeholder ${placeholder} is included. Raw credentials are never embedded; replace locally with your ACF API key or JWT.`,
    copyConfigBtn: 'Copy JSON Config',
    copiedBtn: 'Copied',
    copyUrlBtn: 'Copy Endpoint URL',
    bm25TestTitle: 'Test BM25 Progressive Discovery',
    bm25TestPlaceholder: 'Enter keywords to test search_hub_tools ranking (e.g. git commit)',
    bm25TestRun: 'Search',
    bm25TestClear: 'Clear',
    bm25ResultMeta: (matches, indexed) =>
      `${matches} matches across ${indexed} indexed tools`,
    bm25NearestSuggestion: (s) => `Nearest suggestion: ${s}`,
    bm25NoMatches: 'No projected tools matched this query',
    toolsListTitle: (count) => `Projected Namespaced Tools (${count})`,
    toolsFilterPlaceholder: 'Filter by <serverSlug>__<toolName>, server, or description',
    toolsEmpty:
      'No tools projected for this profile. Check bound upstream servers, read-only lock, and glob rules.',
    colToolName: 'Namespaced Tool',
    colServer: 'Upstream Server',
    colReadOnly: 'Read-Only',
    colParams: 'Parameters',
    colDescription: 'Description',
    readOnlyYes: (source) =>
      source === 'hint'
        ? 'Read-Only (hint)'
        : source === 'verb'
          ? 'Read-Only (verb)'
          : 'Read-Only',
    readOnlyNo: 'Write / Unverified',
    paramsCount: (total, required) =>
      total === 0 ? 'None' : `${total} (${required} req)`,
    colProfile: 'Profile / Slug',
    colStatus: 'Status',
    colSecurity: 'Security',
    colProgressive: 'BM25 Threshold',
    colRpm: 'RPM Cap',
    colTools: 'Projected Tools',
    colActions: 'Actions',
    loadingLabel: 'Loading virtual MCP Hub profiles...',
    loadFailTitle: 'Failed to load virtual MCP Hub profiles',
  },
};

function SemanticPill({
  tone = 'neutral',
  mono = false,
  icon,
  children,
  testId,
}: {
  tone?: PillTone;
  mono?: boolean;
  icon?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <span
      className="acf-mcp-hub__pill"
      data-tone={tone}
      data-mono={mono ? 'true' : undefined}
      data-testid={testId}
    >
      {icon}
      {children}
    </span>
  );
}

function KpiTile({
  label,
  value,
  hint,
  tone = 'neutral',
  testId,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: PillTone;
  testId?: string;
}) {
  return (
    <div
      className="acf-mcp-hub__kpi-tile"
      data-tone={tone}
      data-testid={testId}
    >
      <span className="acf-mcp-hub__kpi-label">{label}</span>
      <span className="acf-mcp-hub__kpi-value">{value}</span>
      {hint ? <span className="acf-mcp-hub__kpi-hint">{hint}</span> : null}
    </div>
  );
}

/**
 * Wrap any potentially disabled interactive control in a Tooltip so
 * non-ADMIN viewers receive an explicit read-only explanation on hover/focus.
 */
function AdminGatedControl({
  canManage,
  tooltip,
  children,
}: {
  canManage: boolean;
  tooltip: string;
  children: React.ReactNode;
}) {
  if (canManage) return <>{children}</>;
  return (
    <Tooltip title={tooltip}>
      <span style={{ display: 'inline-flex' }}>{children}</span>
    </Tooltip>
  );
}

// ── Profile Editor Drawer ───────────────────────────────────────────────────

interface ProfileEditorDrawerProps {
  open: boolean;
  editing: McpHubProfileView | null;
  defaultProjectId?: string;
  servers: McpHubUpstreamServerOption[];
  serversLoading: boolean;
  copy: PanelCopy;
  onClose: () => void;
  onSaved: (profile: McpHubProfileView, isCreate: boolean) => void;
}

interface EditorDraft {
  name: string;
  slug: string;
  slugTouched: boolean;
  description: string;
  enabled: boolean;
  readOnlyOnly: boolean;
  progressiveDiscoveryThreshold: number;
  rpmLimit: number;
  allowedServerIds: string[];
  allowGlobsText: string;
  denyGlobsText: string;
  projectId: string;
}

function initialDraft(
  editing: McpHubProfileView | null,
  defaultProjectId?: string,
): EditorDraft {
  if (editing) {
    return {
      name: editing.name,
      slug: editing.slug,
      slugTouched: true,
      description: editing.description ?? '',
      enabled: editing.enabled,
      readOnlyOnly: editing.readOnlyOnly,
      progressiveDiscoveryThreshold: editing.progressiveDiscoveryThreshold,
      rpmLimit: editing.rpmLimit,
      allowedServerIds: [...editing.allowedServerIds],
      allowGlobsText: editing.toolAllowGlobs.join('\n'),
      denyGlobsText: editing.toolDenyGlobs.join('\n'),
      projectId: editing.projectId ?? '',
    };
  }
  return {
    name: '',
    slug: '',
    slugTouched: false,
    description: '',
    enabled: true,
    readOnlyOnly: true,
    progressiveDiscoveryThreshold: MCP_HUB_THRESHOLD_DEFAULT,
    rpmLimit: MCP_HUB_RPM_DEFAULT,
    allowedServerIds: [],
    allowGlobsText: '*',
    denyGlobsText: '',
    projectId: defaultProjectId ?? '',
  };
}

function ProfileEditorDrawer({
  open,
  editing,
  defaultProjectId,
  servers,
  serversLoading,
  copy,
  onClose,
  onSaved,
}: ProfileEditorDrawerProps) {
  const [draft, setDraft] = useState<EditorDraft>(() =>
    initialDraft(editing, defaultProjectId),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setDraft(initialDraft(editing, defaultProjectId));
      setErrors({});
      setSubmitting(false);
    }
  }, [open, editing, defaultProjectId]);

  const serverSelectOptions = useMemo(() => {
    const knownIds = new Set(servers.map((s) => s.id));
    const options = servers.map((s) => ({
      value: s.id,
      label: `${s.name} (${s.toolCount} tools${s.enabled ? '' : ', disabled'})`,
    }));
    for (const boundId of draft.allowedServerIds) {
      if (!knownIds.has(boundId)) {
        options.push({ value: boundId, label: boundId });
      }
    }
    return options;
  }, [servers, draft.allowedServerIds]);

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    const nameTrimmed = draft.name.trim();
    if (!nameTrimmed) {
      next.name = copy.errNameRequired;
    } else if (nameTrimmed.length > MCP_HUB_NAME_MAX_LENGTH) {
      next.name = copy.errNameTooLong;
    }

    const slugTrimmed = draft.slug.trim().toLowerCase();
    if (!isValidMcpHubSlug(slugTrimmed)) {
      next.slug = copy.errSlugInvalid;
    }

    if (draft.description.trim().length > MCP_HUB_DESCRIPTION_MAX_LENGTH) {
      next.description = copy.errDescTooLong;
    }

    if (
      !Number.isInteger(draft.progressiveDiscoveryThreshold) ||
      draft.progressiveDiscoveryThreshold < MCP_HUB_THRESHOLD_MIN ||
      draft.progressiveDiscoveryThreshold > MCP_HUB_THRESHOLD_MAX
    ) {
      next.threshold = copy.errThresholdRange;
    }

    if (
      !Number.isInteger(draft.rpmLimit) ||
      draft.rpmLimit < MCP_HUB_RPM_MIN ||
      draft.rpmLimit > MCP_HUB_RPM_MAX
    ) {
      next.rpmLimit = copy.errRpmRange;
    }

    const cleanedServerIds = parseServerIdList(draft.allowedServerIds);
    if (cleanedServerIds.length > MCP_HUB_MAX_ALLOWED_SERVERS) {
      next.allowedServerIds = copy.errServerIdsTooMany;
    } else if (cleanedServerIds.some((id) => !isUuidShape(id))) {
      next.allowedServerIds = copy.errServerIdsInvalid;
    }

    const allowGlobs = parseGlobLines(draft.allowGlobsText);
    const denyGlobs = parseGlobLines(draft.denyGlobsText);
    if (
      allowGlobs.length > MCP_HUB_MAX_GLOBS ||
      allowGlobs.some((g) => g.length > MCP_HUB_MAX_GLOB_LENGTH)
    ) {
      next.allowGlobs = copy.errGlobsInvalid;
    }
    if (
      denyGlobs.length > MCP_HUB_MAX_GLOBS ||
      denyGlobs.some((g) => g.length > MCP_HUB_MAX_GLOB_LENGTH)
    ) {
      next.denyGlobs = copy.errGlobsInvalid;
    }

    const projTrimmed = draft.projectId.trim();
    if (projTrimmed && !isUuidShape(projTrimmed)) {
      next.projectId = copy.errProjectIdInvalid;
    }

    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async () => {
    if (!validate()) return;
    setSubmitting(true);
    try {
      const payload = buildCreateMcpHubProfilePayload({
        slug: draft.slug,
        name: draft.name,
        description: draft.description,
        enabled: draft.enabled,
        allowedServerIds: draft.allowedServerIds,
        toolAllowGlobs: parseGlobLines(draft.allowGlobsText),
        toolDenyGlobs: parseGlobLines(draft.denyGlobsText),
        readOnlyOnly: draft.readOnlyOnly,
        progressiveDiscoveryThreshold: draft.progressiveDiscoveryThreshold,
        rpmLimit: draft.rpmLimit,
        projectId: draft.projectId || null,
      });

      if (editing) {
        const updated = await updateMcpHubProfile(editing.id, payload);
        message.success(copy.updatedToast(updated.slug));
        onSaved(updated, false);
      } else {
        const created = await createMcpHubProfile(payload);
        message.success(copy.createdToast(created.slug));
        onSaved(created, true);
      }
      onClose();
    } catch (err: unknown) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer
      open={open}
      title={editing ? copy.editorEditTitle(editing.slug) : copy.editorCreateTitle}
      size={640}
      onClose={onClose}
      destroyOnHidden
      footer={
        <Space style={{ justifyContent: 'flex-end', width: '100%' }}>
          <Button onClick={onClose} disabled={submitting}>
            {copy.cancel}
          </Button>
          <Button
            type="primary"
            loading={submitting}
            onClick={() => void handleSubmit()}
            data-testid="mcp-hub-editor-submit"
          >
            {editing ? copy.save : copy.create}
          </Button>
        </Space>
      }
    >
      <div className="acf-mcp-hub__form-stack" data-testid="mcp-hub-editor-form">
        {/* Identity */}
        <div className="acf-mcp-hub__form-section">
          <div className="acf-mcp-hub__form-section-title">{copy.sectionIdentity}</div>

          <div className="acf-mcp-hub__field">
            <label className="acf-mcp-hub__field-label" htmlFor="mcp-hub-name">
              {copy.fieldName}
            </label>
            <Input
              id="mcp-hub-name"
              data-testid="mcp-hub-input-name"
              value={draft.name}
              maxLength={MCP_HUB_NAME_MAX_LENGTH}
              placeholder={copy.fieldNamePlaceholder}
              onChange={(e) => {
                const nextName = e.target.value;
                setDraft((prev) => ({
                  ...prev,
                  name: nextName,
                  slug:
                    !editing && !prev.slugTouched
                      ? slugifyMcpHubInput(nextName)
                      : prev.slug,
                }));
              }}
            />
            {errors.name ? (
              <span className="acf-mcp-hub__field-error">{errors.name}</span>
            ) : null}
          </div>

          <div className="acf-mcp-hub__field">
            <label className="acf-mcp-hub__field-label" htmlFor="mcp-hub-slug">
              {copy.fieldSlug}
            </label>
            <Space.Compact style={{ width: '100%' }}>
              <Input
                id="mcp-hub-slug"
                data-testid="mcp-hub-input-slug"
                className="acf-mcp-hub__mono"
                value={draft.slug}
                maxLength={MCP_HUB_SLUG_MAX_LENGTH}
                placeholder={copy.fieldSlugPlaceholder}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    slug: e.target.value,
                    slugTouched: true,
                  }))
                }
              />
              {!editing ? (
                <Button
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      slug: slugifyMcpHubInput(prev.name),
                      slugTouched: false,
                    }))
                  }
                >
                  {copy.autoSlugBtn}
                </Button>
              ) : null}
            </Space.Compact>
            <span className="acf-mcp-hub__field-hint">{copy.fieldSlugHint}</span>
            {errors.slug ? (
              <span className="acf-mcp-hub__field-error">{errors.slug}</span>
            ) : null}
          </div>

          <div className="acf-mcp-hub__field">
            <label className="acf-mcp-hub__field-label" htmlFor="mcp-hub-desc">
              {copy.fieldDescription}
            </label>
            <TextArea
              id="mcp-hub-desc"
              data-testid="mcp-hub-input-description"
              rows={2}
              maxLength={MCP_HUB_DESCRIPTION_MAX_LENGTH}
              value={draft.description}
              placeholder={copy.fieldDescriptionPlaceholder}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, description: e.target.value }))
              }
            />
            {errors.description ? (
              <span className="acf-mcp-hub__field-error">{errors.description}</span>
            ) : null}
          </div>
        </div>

        {/* Governance */}
        <div className="acf-mcp-hub__form-section">
          <div className="acf-mcp-hub__form-section-title">
            {copy.sectionGovernance}
          </div>

          <div className="acf-mcp-hub__toggle-row">
            <div className="acf-mcp-hub__field">
              <span className="acf-mcp-hub__field-label">{copy.fieldEnabled}</span>
              <span className="acf-mcp-hub__field-hint">{copy.fieldEnabledHint}</span>
            </div>
            <Switch
              checked={draft.enabled}
              data-testid="mcp-hub-input-enabled"
              onChange={(checked) =>
                setDraft((prev) => ({ ...prev, enabled: checked }))
              }
            />
          </div>

          <div className="acf-mcp-hub__toggle-row">
            <div className="acf-mcp-hub__field">
              <span className="acf-mcp-hub__field-label">
                {copy.fieldReadOnlyOnly}
              </span>
              <span className="acf-mcp-hub__field-hint">
                {copy.fieldReadOnlyOnlyHint}
              </span>
            </div>
            <Switch
              checked={draft.readOnlyOnly}
              data-testid="mcp-hub-input-readonly"
              onChange={(checked) =>
                setDraft((prev) => ({ ...prev, readOnlyOnly: checked }))
              }
            />
          </div>

          <div className="acf-mcp-hub__form-grid">
            <div className="acf-mcp-hub__field">
              <label
                className="acf-mcp-hub__field-label"
                htmlFor="mcp-hub-threshold"
              >
                {copy.fieldThreshold}
              </label>
              <InputNumber
                id="mcp-hub-threshold"
                data-testid="mcp-hub-input-threshold"
                style={{ width: '100%' }}
                min={MCP_HUB_THRESHOLD_MIN}
                max={MCP_HUB_THRESHOLD_MAX}
                precision={0}
                value={draft.progressiveDiscoveryThreshold}
                onChange={(val) =>
                  setDraft((prev) => ({
                    ...prev,
                    progressiveDiscoveryThreshold:
                      typeof val === 'number' ? val : MCP_HUB_THRESHOLD_DEFAULT,
                  }))
                }
              />
              <span className="acf-mcp-hub__field-hint">
                {copy.fieldThresholdHint}
              </span>
              {errors.threshold ? (
                <span className="acf-mcp-hub__field-error">
                  {errors.threshold}
                </span>
              ) : null}
            </div>

            <div className="acf-mcp-hub__field">
              <label className="acf-mcp-hub__field-label" htmlFor="mcp-hub-rpm">
                {copy.fieldRpmLimit}
              </label>
              <InputNumber
                id="mcp-hub-rpm"
                data-testid="mcp-hub-input-rpm"
                style={{ width: '100%' }}
                min={MCP_HUB_RPM_MIN}
                max={MCP_HUB_RPM_MAX}
                precision={0}
                value={draft.rpmLimit}
                onChange={(val) =>
                  setDraft((prev) => ({
                    ...prev,
                    rpmLimit: typeof val === 'number' ? val : MCP_HUB_RPM_DEFAULT,
                  }))
                }
              />
              <span className="acf-mcp-hub__field-hint">
                {copy.fieldRpmLimitHint}
              </span>
              {errors.rpmLimit ? (
                <span className="acf-mcp-hub__field-error">
                  {errors.rpmLimit}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        {/* Upstream scope & glob filters */}
        <div className="acf-mcp-hub__form-section">
          <div className="acf-mcp-hub__form-section-title">{copy.sectionScope}</div>

          <div className="acf-mcp-hub__field">
            <label
              className="acf-mcp-hub__field-label"
              htmlFor="mcp-hub-servers"
            >
              {copy.fieldAllowedServers}
            </label>
            <Select
              id="mcp-hub-servers"
              mode="tags"
              loading={serversLoading}
              value={draft.allowedServerIds}
              options={serverSelectOptions}
              placeholder={copy.fieldAllowedServersPlaceholder}
              tokenSeparators={[',', ' ', '\n']}
              style={{ width: '100%' }}
              onChange={(vals: string[]) =>
                setDraft((prev) => ({
                  ...prev,
                  allowedServerIds: parseServerIdList(vals),
                }))
              }
            />
            <span className="acf-mcp-hub__field-hint">
              {copy.fieldAllowedServersHint}
            </span>
            {errors.allowedServerIds ? (
              <span className="acf-mcp-hub__field-error">
                {errors.allowedServerIds}
              </span>
            ) : null}
          </div>

          <div className="acf-mcp-hub__form-grid">
            <div className="acf-mcp-hub__field">
              <label
                className="acf-mcp-hub__field-label"
                htmlFor="mcp-hub-allow-globs"
              >
                {copy.fieldAllowGlobs}
              </label>
              <TextArea
                id="mcp-hub-allow-globs"
                data-testid="mcp-hub-input-allow-globs"
                className="acf-mcp-hub__mono"
                rows={3}
                value={draft.allowGlobsText}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    allowGlobsText: e.target.value,
                  }))
                }
              />
              <span className="acf-mcp-hub__field-hint">
                {copy.fieldAllowGlobsHint}
              </span>
              {errors.allowGlobs ? (
                <span className="acf-mcp-hub__field-error">
                  {errors.allowGlobs}
                </span>
              ) : null}
            </div>

            <div className="acf-mcp-hub__field">
              <label
                className="acf-mcp-hub__field-label"
                htmlFor="mcp-hub-deny-globs"
              >
                {copy.fieldDenyGlobs}
              </label>
              <TextArea
                id="mcp-hub-deny-globs"
                data-testid="mcp-hub-input-deny-globs"
                className="acf-mcp-hub__mono"
                rows={3}
                value={draft.denyGlobsText}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    denyGlobsText: e.target.value,
                  }))
                }
              />
              <span className="acf-mcp-hub__field-hint">
                {copy.fieldDenyGlobsHint}
              </span>
              {errors.denyGlobs ? (
                <span className="acf-mcp-hub__field-error">
                  {errors.denyGlobs}
                </span>
              ) : null}
            </div>
          </div>

          <div className="acf-mcp-hub__field">
            <label
              className="acf-mcp-hub__field-label"
              htmlFor="mcp-hub-project-id"
            >
              {copy.fieldProjectId}
            </label>
            <Input
              id="mcp-hub-project-id"
              data-testid="mcp-hub-input-project-id"
              className="acf-mcp-hub__mono"
              value={draft.projectId}
              placeholder={copy.fieldProjectIdPlaceholder}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, projectId: e.target.value }))
              }
            />
            {errors.projectId ? (
              <span className="acf-mcp-hub__field-error">
                {errors.projectId}
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </Drawer>
  );
}

// ── Tools Projection Preview & Client Config Drawer ─────────────────────────

interface ToolsPreviewDrawerProps {
  profile: McpHubProfileView | null;
  copy: PanelCopy;
  onClose: () => void;
}

function ToolsPreviewDrawer({
  profile,
  copy,
  onClose,
}: ToolsPreviewDrawerProps) {
  const previewGuard = useRaceGuard();
  const abortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [preview, setPreview] = useState<McpHubToolsPreviewResponse | null>(null);
  const [bm25QueryInput, setBm25QueryInput] = useState('');
  const [toolFilter, setToolFilter] = useState('');
  const [copiedKind, setCopiedKind] = useState<'config' | 'url' | null>(null);

  const loadPreview = useCallback(
    async (slug: string, q?: string) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = previewGuard.next();

      setLoading(true);
      setError(null);
      try {
        const res = await getMcpHubToolsPreview(
          slug,
          q && q.trim() ? { q: q.trim() } : undefined,
          controller.signal,
        );
        if (!previewGuard.isLatest(seq) || controller.signal.aborted) return;
        setPreview(res);
      } catch (err: unknown) {
        if (!previewGuard.isLatest(seq) || controller.signal.aborted) return;
        setError(err);
      } finally {
        if (previewGuard.isLatest(seq)) {
          setLoading(false);
        }
      }
    },
    [previewGuard],
  );

  useEffect(() => {
    if (!profile) {
      abortRef.current?.abort();
      setPreview(null);
      setError(null);
      setBm25QueryInput('');
      setToolFilter('');
      setCopiedKind(null);
      return;
    }
    setBm25QueryInput('');
    setToolFilter('');
    setCopiedKind(null);
    void loadPreview(profile.slug);
    return () => {
      abortRef.current?.abort();
    };
  }, [profile, loadPreview]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const markCopied = (kind: 'config' | 'url') => {
    setCopiedKind(kind);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedKind((prev) => (prev === kind ? null : prev));
    }, 2000);
  };

  const resolvedSlug = preview?.profile.slug ?? profile?.slug ?? '';
  const resolvedEndpointUrl = normalizeHubEndpointUrl(
    preview?.endpointUrl ?? profile?.endpointUrl,
    resolvedSlug,
  );
  const safeSnippet = useMemo(() => {
    if (!resolvedSlug) return '';
    return buildSafeStreamableHttpSnippet({
      slug: resolvedSlug,
      endpointUrl: resolvedEndpointUrl,
      rawSnippet: preview?.clientConfigSnippet,
    });
  }, [resolvedSlug, resolvedEndpointUrl, preview?.clientConfigSnippet]);

  const handleCopyConfig = async () => {
    if (!safeSnippet) return;
    const ok = await copyText(safeSnippet);
    if (ok) {
      markCopied('config');
      message.success(copy.copiedConfigToast);
    } else {
      message.error(copy.copyFailToast);
    }
  };

  const handleCopyUrl = async () => {
    if (!resolvedEndpointUrl) return;
    const ok = await copyText(resolvedEndpointUrl);
    if (ok) {
      markCopied('url');
      message.success(copy.copiedUrlToast);
    } else {
      message.error(copy.copyFailToast);
    }
  };

  const filteredTools = useMemo(() => {
    const tools = preview?.tools ?? [];
    const q = toolFilter.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(
      (item) =>
        item.namespacedName.toLowerCase().includes(q) ||
        item.toolName.toLowerCase().includes(q) ||
        item.serverName.toLowerCase().includes(q) ||
        item.serverSlug.toLowerCase().includes(q) ||
        (item.description ?? '').toLowerCase().includes(q),
    );
  }, [preview?.tools, toolFilter]);

  const toolColumns: ColumnsType<ProjectedHubTool> = useMemo(
    () => [
      {
        title: copy.colToolName,
        dataIndex: 'namespacedName',
        key: 'namespacedName',
        width: 260,
        render: (namespacedName: string) => {
          const parts = splitNamespacedToolName(namespacedName);
          return (
            <span className="acf-mcp-hub__tool-name">
              {parts.serverSlug ? (
                <>
                  <span className="acf-mcp-hub__tool-ns">
                    {parts.serverSlug}
                  </span>
                  <span className="acf-mcp-hub__tool-sep">__</span>
                  <span className="acf-mcp-hub__tool-leaf">
                    {parts.toolName}
                  </span>
                </>
              ) : (
                <span className="acf-mcp-hub__tool-leaf">{parts.toolName}</span>
              )}
            </span>
          );
        },
      },
      {
        title: copy.colServer,
        dataIndex: 'serverName',
        key: 'serverName',
        width: 150,
        render: (_: string, row: ProjectedHubTool) => (
          <Space orientation="vertical" size={0}>
            <Text strong>{row.serverName}</Text>
            <Text type="secondary" className="acf-mcp-hub__mono">
              {row.serverSlug}
            </Text>
          </Space>
        ),
      },
      {
        title: copy.colReadOnly,
        dataIndex: 'readOnly',
        key: 'readOnly',
        width: 130,
        render: (readOnly: boolean, row: ProjectedHubTool) =>
          readOnly ? (
            <SemanticPill tone="success" icon={<LockOutlined />}>
              {copy.readOnlyYes(row.readOnlySource)}
            </SemanticPill>
          ) : (
            <SemanticPill tone="warning" icon={<UnlockOutlined />}>
              {copy.readOnlyNo}
            </SemanticPill>
          ),
      },
      {
        title: copy.colParams,
        key: 'params',
        width: 120,
        render: (_: unknown, row: ProjectedHubTool) => {
          const summary = extractSchemaParamSummary(row.inputSchema);
          return (
            <Tooltip
              title={summary.keys.length > 0 ? summary.keys.join(', ') : undefined}
            >
              <span className="acf-mcp-hub__mono">
                {copy.paramsCount(summary.total, summary.required)}
              </span>
            </Tooltip>
          );
        },
      },
      {
        title: copy.colDescription,
        dataIndex: 'description',
        key: 'description',
        render: (desc: string | null) => (
          <Text type="secondary">{desc || '-'}</Text>
        ),
      },
    ],
    [copy],
  );

  const metaTools =
    preview && preview.metaToolNames.length > 0
      ? preview.metaToolNames
      : [...MCP_HUB_META_TOOLS];

  return (
    <Drawer
      open={Boolean(profile)}
      title={profile ? copy.previewDrawerTitle(profile.name) : ''}
      size={780}
      onClose={onClose}
      destroyOnHidden
      extra={
        profile ? (
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void loadPreview(profile.slug, bm25QueryInput)}
          >
            {copy.previewRefresh}
          </Button>
        ) : null
      }
    >
      <div className="acf-mcp-hub__preview-stack" data-testid="mcp-hub-preview-drawer">
        {loading && !preview ? (
          <div style={{ padding: 32, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : null}

        {error ? (
          <StateError
            error={error}
            onRetry={
              profile
                ? () => void loadPreview(profile.slug, bm25QueryInput)
                : undefined
            }
          />
        ) : null}

        {preview ? (
          <>
            {/* Top summary badges */}
            <div className="acf-mcp-hub__badge-row">
              <span className="acf-mcp-hub__slug-chip">{preview.profile.slug}</span>
              <SemanticPill
                tone={preview.profile.readOnlyOnly ? 'success' : 'warning'}
                icon={
                  preview.profile.readOnlyOnly ? (
                    <LockOutlined />
                  ) : (
                    <UnlockOutlined />
                  )
                }
              >
                {preview.profile.readOnlyOnly
                  ? copy.lockReadOnly
                  : copy.lockReadWrite}
              </SemanticPill>
              <SemanticPill tone="info" icon={<ThunderboltOutlined />} mono>
                {copy.rpmBadge(preview.profile.rpmLimit)}
              </SemanticPill>
              <SemanticPill
                tone={preview.progressiveMode ? 'info' : 'neutral'}
                mono
              >
                {preview.progressiveMode
                  ? copy.bm25ActiveBadge(preview.progressiveDiscoveryThreshold)
                  : copy.bm25Badge(preview.progressiveDiscoveryThreshold)}
              </SemanticPill>
            </div>

            {/* Progressive discovery indicator */}
            <div
              className="acf-mcp-hub__progressive-banner"
              data-mode={preview.progressiveMode ? 'progressive' : 'direct'}
              data-testid="mcp-hub-progressive-indicator"
            >
              <div className="acf-mcp-hub__progressive-title">
                <SafetyCertificateOutlined />
                {preview.progressiveMode
                  ? copy.progressiveActiveTitle(
                      preview.projectedToolCount,
                      preview.progressiveDiscoveryThreshold,
                    )
                  : copy.progressiveDirectTitle(
                      preview.projectedToolCount,
                      preview.progressiveDiscoveryThreshold,
                    )}
              </div>
              <div className="acf-mcp-hub__progressive-desc">
                {preview.progressiveMode
                  ? copy.progressiveActiveDesc
                  : copy.progressiveDirectDesc}
              </div>
              {preview.progressiveMode ? (
                <div className="acf-mcp-hub__meta-tools">
                  <Text type="secondary">{copy.metaToolsLabel}:</Text>
                  {metaTools.map((metaName) => (
                    <SemanticPill
                      key={metaName}
                      tone="info"
                      mono
                      testId={`mcp-hub-meta-tool-${metaName}`}
                    >
                      {metaName}
                    </SemanticPill>
                  ))}
                </div>
              ) : null}
            </div>

            {/* Projection funnel breakdown */}
            <div className="acf-mcp-hub__funnel-grid">
              <div className="acf-mcp-hub__funnel-tile">
                <span className="acf-mcp-hub__funnel-label">
                  {copy.funnelServers}
                </span>
                <span className="acf-mcp-hub__funnel-value">
                  {preview.matchedEnabledServers} / {preview.totalCandidateServers}
                </span>
              </div>
              <div className="acf-mcp-hub__funnel-tile">
                <span className="acf-mcp-hub__funnel-label">
                  {copy.funnelUpstream}
                </span>
                <span className="acf-mcp-hub__funnel-value">
                  {preview.totalUpstreamTools}
                </span>
              </div>
              <div className="acf-mcp-hub__funnel-tile">
                <span className="acf-mcp-hub__funnel-label">
                  {copy.funnelDenyFiltered}
                </span>
                <span className="acf-mcp-hub__funnel-value">
                  {preview.filteredByDenyGlob}
                </span>
              </div>
              <div className="acf-mcp-hub__funnel-tile">
                <span className="acf-mcp-hub__funnel-label">
                  {copy.funnelAllowFiltered}
                </span>
                <span className="acf-mcp-hub__funnel-value">
                  {preview.filteredByAllowGlob}
                </span>
              </div>
              <div className="acf-mcp-hub__funnel-tile">
                <span className="acf-mcp-hub__funnel-label">
                  {copy.funnelReadOnlyFiltered}
                </span>
                <span className="acf-mcp-hub__funnel-value">
                  {preview.filteredByReadOnly}
                </span>
              </div>
              <div className="acf-mcp-hub__funnel-tile">
                <span className="acf-mcp-hub__funnel-label">
                  {copy.funnelProjected}
                </span>
                <span className="acf-mcp-hub__funnel-value">
                  {preview.projectedToolCount}
                </span>
              </div>
              <div className="acf-mcp-hub__funnel-tile">
                <span className="acf-mcp-hub__funnel-label">
                  {copy.funnelExposed}
                </span>
                <span className="acf-mcp-hub__funnel-value">
                  {preview.exposedToolCount}
                </span>
              </div>
            </div>

            {/* 1-Click Streamable-HTTP Client Config Snippet */}
            <div
              className="acf-mcp-hub__snippet-box"
              data-testid="mcp-hub-client-config-box"
            >
              <div className="acf-mcp-hub__snippet-header">
                <Space size={6}>
                  <ApiOutlined />
                  <Text strong>{copy.configSectionTitle}</Text>
                </Space>
                <Space size={8} wrap>
                  <Button
                    size="small"
                    icon={
                      copiedKind === 'url' ? (
                        <CheckOutlined />
                      ) : (
                        <LinkOutlined />
                      )
                    }
                    onClick={() => void handleCopyUrl()}
                    data-testid="mcp-hub-copy-url-btn"
                  >
                    {copiedKind === 'url' ? copy.copiedBtn : copy.copyUrlBtn}
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    icon={
                      copiedKind === 'config' ? (
                        <CheckOutlined />
                      ) : (
                        <CopyOutlined />
                      )
                    }
                    onClick={() => void handleCopyConfig()}
                    data-testid="mcp-hub-copy-config-btn"
                  >
                    {copiedKind === 'config'
                      ? copy.copiedBtn
                      : copy.copyConfigBtn}
                  </Button>
                </Space>
              </div>
              <pre
                className="acf-mcp-hub__snippet-pre"
                data-testid="mcp-hub-client-config-pre"
              >
                {safeSnippet}
              </pre>
            </div>
            <Alert
              type="info"
              showIcon
              title={copy.configSecretNotice(MCP_HUB_TOKEN_PLACEHOLDER)}
            />

            {/* Live BM25 search test */}
            <div className="acf-mcp-hub__form-section">
              <div className="acf-mcp-hub__form-section-title">
                {copy.bm25TestTitle}
              </div>
              <div className="acf-mcp-hub__bm25-bar">
                <Input
                  value={bm25QueryInput}
                  placeholder={copy.bm25TestPlaceholder}
                  prefix={<SearchOutlined />}
                  style={{ flex: '1 1 240px' }}
                  data-testid="mcp-hub-bm25-input"
                  onChange={(e) => setBm25QueryInput(e.target.value)}
                  onPressEnter={() => {
                    if (profile) {
                      void loadPreview(profile.slug, bm25QueryInput);
                    }
                  }}
                />
                <Button
                  type="primary"
                  loading={loading}
                  data-testid="mcp-hub-bm25-run-btn"
                  onClick={() => {
                    if (profile) {
                      void loadPreview(profile.slug, bm25QueryInput);
                    }
                  }}
                >
                  {copy.bm25TestRun}
                </Button>
                {bm25QueryInput || preview.searchPreview ? (
                  <Button
                    onClick={() => {
                      setBm25QueryInput('');
                      if (profile) void loadPreview(profile.slug);
                    }}
                  >
                    {copy.bm25TestClear}
                  </Button>
                ) : null}
              </div>

              {preview.searchPreview ? (
                <div
                  className="acf-mcp-hub__bm25-matches"
                  data-testid="mcp-hub-bm25-results"
                >
                  <Text type="secondary">
                    {copy.bm25ResultMeta(
                      preview.searchPreview.matches.length,
                      preview.searchPreview.totalIndexed,
                    )}
                  </Text>
                  {preview.searchPreview.nearestSuggestion ? (
                    <Text type="warning">
                      {copy.bm25NearestSuggestion(
                        preview.searchPreview.nearestSuggestion,
                      )}
                    </Text>
                  ) : null}
                  {preview.searchPreview.matches.length === 0 ? (
                    <Text type="secondary">{copy.bm25NoMatches}</Text>
                  ) : (
                    preview.searchPreview.matches.map((hit) => (
                      <div
                        key={`${hit.serverId}:${hit.name}`}
                        className="acf-mcp-hub__bm25-match-row"
                      >
                        <Space orientation="vertical" size={2}>
                          <span className="acf-mcp-hub__tool-name">
                            {hit.name}
                          </span>
                          {hit.description ? (
                            <Text type="secondary">{hit.description}</Text>
                          ) : null}
                        </Space>
                        <Space size={6} wrap>
                          {hit.matchedTokens.map((tok) => (
                            <Tag key={tok}>{tok}</Tag>
                          ))}
                          <SemanticPill tone="info" mono>
                            score {hit.score.toFixed(2)}
                          </SemanticPill>
                        </Space>
                      </div>
                    ))
                  )}
                </div>
              ) : null}
            </div>

            {/* Projected Namespaced Tools Table */}
            <div className="acf-mcp-hub__field">
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <Text strong>
                  {copy.toolsListTitle(filteredTools.length)}
                </Text>
                <Input
                  value={toolFilter}
                  allowClear
                  prefix={<SearchOutlined />}
                  placeholder={copy.toolsFilterPlaceholder}
                  style={{ maxWidth: 320 }}
                  onChange={(e) => setToolFilter(e.target.value)}
                />
              </div>
              {filteredTools.length === 0 ? (
                <Empty description={copy.toolsEmpty} />
              ) : (
                <Table<ProjectedHubTool>
                  rowKey="namespacedName"
                  size="small"
                  columns={toolColumns}
                  dataSource={filteredTools}
                  pagination={{ pageSize: 10, hideOnSinglePage: true }}
                  scroll={{ x: 760 }}
                />
              )}
            </div>
          </>
        ) : null}
      </div>
    </Drawer>
  );
}

// ── Main Panel Component ────────────────────────────────────────────────────

export function McpHubProfilesPanel({
  canManage = true,
  projectId,
}: McpHubProfilesPanelProps = {}) {
  const { i18n } = useTranslation();
  const locale: LocaleKey = (
    i18n.resolvedLanguage ??
    i18n.language ??
    'zh'
  )
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'zh';
  const copy = COPY[locale];

  const listGuard = useRaceGuard();
  const serversGuard = useRaceGuard();

  const [profiles, setProfiles] = useState<McpHubProfileView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);

  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState<ProfileFilterKey>('all');
  const [viewMode, setViewMode] = useState<ViewModeKey>('cards');

  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Editor drawer
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<McpHubProfileView | null>(
    null,
  );
  const [upstreamServers, setUpstreamServers] = useState<
    McpHubUpstreamServerOption[]
  >([]);
  const [serversLoading, setServersLoading] = useState(false);

  // Tools Projection Preview drawer
  const [previewProfile, setPreviewProfile] =
    useState<McpHubProfileView | null>(null);

  const loadProfiles = useCallback(
    async (signal?: AbortSignal) => {
      const seq = listGuard.next();
      setLoading(true);
      setError(null);
      try {
        const res = await listMcpHubProfiles(
          projectId ? { projectId } : undefined,
          signal,
        );
        if (!listGuard.isLatest(seq) || signal?.aborted) return;
        setProfiles(Array.isArray(res.items) ? res.items : []);
        setLastSyncedAt(new Date());
      } catch (err: unknown) {
        if (!listGuard.isLatest(seq) || signal?.aborted) return;
        setError(err);
      } finally {
        if (listGuard.isLatest(seq)) {
          setLoading(false);
        }
      }
    },
    [listGuard, projectId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadProfiles(controller.signal);
    return () => controller.abort();
  }, [loadProfiles]);

  // Load upstream MCP servers for the editor multi-select ONLY when ADMIN opens the drawer
  const loadUpstreamServers = useCallback(async () => {
    if (!canManage) return;
    const seq = serversGuard.next();
    setServersLoading(true);
    try {
      const res = await mcpServersApi.list({ page: 1, pageSize: 100 });
      if (!serversGuard.isLatest(seq)) return;
      const items = Array.isArray(res.items)
        ? res.items
        : Array.isArray(res.list)
          ? res.list
          : [];
      setUpstreamServers(
        items.map((item) => ({
          id: item.id,
          name: item.name,
          enabled: item.enabled,
          status: item.status,
          toolCount: item.toolCount,
        })),
      );
    } catch {
      /* Fail-open: admin can still enter UUIDs directly in tags mode */
    } finally {
      if (serversGuard.isLatest(seq)) {
        setServersLoading(false);
      }
    }
  }, [canManage, serversGuard]);

  const openCreate = () => {
    if (!canManage) return;
    setEditingProfile(null);
    setEditorOpen(true);
    void loadUpstreamServers();
  };

  const openEdit = useCallback(
    (profile: McpHubProfileView) => {
      if (!canManage) return;
      setEditingProfile(profile);
      setEditorOpen(true);
      void loadUpstreamServers();
    },
    [canManage, loadUpstreamServers],
  );

  const handleToggleEnabled = useCallback(
    async (profile: McpHubProfileView, nextEnabled: boolean) => {
      if (!canManage) return;
      setTogglingId(profile.id);
      try {
        const updated = await updateMcpHubProfile(profile.id, {
          enabled: nextEnabled,
        });
        setProfiles((prev) =>
          prev.map((item) => (item.id === updated.id ? updated : item)),
        );
        message.success(copy.toggledToast(updated.slug, updated.enabled));
      } catch (err: unknown) {
        showApiError(err);
      } finally {
        setTogglingId(null);
      }
    },
    [canManage, copy],
  );

  const handleDelete = useCallback(
    async (profile: McpHubProfileView) => {
      if (!canManage) return;
      setDeletingId(profile.id);
      try {
        await deleteMcpHubProfile(profile.id);
        setProfiles((prev) => prev.filter((item) => item.id !== profile.id));
        setPreviewProfile((prev) => (prev?.id === profile.id ? null : prev));
        message.success(copy.deletedToast(profile.slug));
      } catch (err: unknown) {
        showApiError(err);
      } finally {
        setDeletingId(null);
      }
    },
    [canManage, copy],
  );

  const handleSaved = useCallback(
    (saved: McpHubProfileView, isCreate: boolean) => {
      setProfiles((prev) =>
        isCreate
          ? [saved, ...prev]
          : prev.map((item) => (item.id === saved.id ? saved : item)),
      );
      setPreviewProfile((prev) => (prev?.id === saved.id ? saved : prev));
    },
    [],
  );

  const summary = useMemo(() => {
    const total = profiles.length;
    const enabled = profiles.filter((p) => p.enabled).length;
    const readOnlyLocked = profiles.filter((p) => p.readOnlyOnly).length;
    const progressiveActive = profiles.filter(
      (p) => p.enabled && p.progressiveMode,
    ).length;
    const projectedTools = profiles
      .filter((p) => p.enabled)
      .reduce((acc, p) => acc + p.projectedToolCount, 0);
    return {
      total,
      enabled,
      readOnlyLocked,
      progressiveActive,
      projectedTools,
    };
  }, [profiles]);

  const filteredProfiles = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return profiles.filter((p) => {
      if (statusFilter === 'enabled' && !p.enabled) return false;
      if (statusFilter === 'disabled' && p.enabled) return false;
      if (statusFilter === 'readOnly' && !p.readOnlyOnly) return false;
      if (q) {
        const hay = `${p.slug} ${p.name} ${p.description ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [profiles, statusFilter, searchText]);

  const tableColumns: ColumnsType<McpHubProfileView> = useMemo(
    () => [
      {
        title: copy.colProfile,
        key: 'profile',
        render: (_: unknown, row: McpHubProfileView) => (
          <Space orientation="vertical" size={2}>
            <Text strong>{row.name}</Text>
            <span className="acf-mcp-hub__slug-chip">{row.slug}</span>
          </Space>
        ),
      },
      {
        title: copy.colStatus,
        key: 'status',
        width: 120,
        render: (_: unknown, row: McpHubProfileView) => (
          <Space size={8}>
            <AdminGatedControl
              canManage={canManage}
              tooltip={copy.readOnlyTooltip}
            >
              <Switch
                size="small"
                checked={row.enabled}
                disabled={!canManage}
                loading={togglingId === row.id}
                aria-label={`toggle-${row.slug}`}
                onChange={(checked) => void handleToggleEnabled(row, checked)}
              />
            </AdminGatedControl>
            <SemanticPill tone={row.enabled ? 'success' : 'neutral'}>
              {row.enabled ? copy.statusEnabled : copy.statusDisabled}
            </SemanticPill>
          </Space>
        ),
      },
      {
        title: copy.colSecurity,
        key: 'security',
        width: 150,
        render: (_: unknown, row: McpHubProfileView) => (
          <SemanticPill
            tone={row.readOnlyOnly ? 'success' : 'warning'}
            icon={row.readOnlyOnly ? <LockOutlined /> : <UnlockOutlined />}
          >
            {row.readOnlyOnly ? copy.lockReadOnly : copy.lockReadWrite}
          </SemanticPill>
        ),
      },
      {
        title: copy.colProgressive,
        key: 'progressive',
        width: 160,
        render: (_: unknown, row: McpHubProfileView) => (
          <SemanticPill tone={row.progressiveMode ? 'info' : 'neutral'} mono>
            {row.progressiveMode
              ? copy.bm25ActiveBadge(row.progressiveDiscoveryThreshold)
              : copy.bm25Badge(row.progressiveDiscoveryThreshold)}
          </SemanticPill>
        ),
      },
      {
        title: copy.colRpm,
        key: 'rpm',
        width: 110,
        render: (_: unknown, row: McpHubProfileView) => (
          <span className="acf-mcp-hub__mono">
            {copy.rpmBadge(row.rpmLimit)}
          </span>
        ),
      },
      {
        title: copy.colTools,
        key: 'tools',
        width: 130,
        render: (_: unknown, row: McpHubProfileView) => (
          <span className="acf-mcp-hub__mono">
            {row.projectedToolCount}
            {row.progressiveMode ? ` -> ${row.exposedToolCount}` : ''}
          </span>
        ),
      },
      {
        title: copy.colActions,
        key: 'actions',
        width: 240,
        render: (_: unknown, row: McpHubProfileView) => (
          <Space size={4} wrap>
            <Button
              size="small"
              icon={<EyeOutlined />}
              onClick={() => setPreviewProfile(row)}
              data-testid={`mcp-hub-preview-btn-${row.slug}`}
            >
              {copy.previewAction}
            </Button>
            <AdminGatedControl
              canManage={canManage}
              tooltip={copy.readOnlyTooltip}
            >
              <Button
                size="small"
                icon={<EditOutlined />}
                disabled={!canManage}
                onClick={() => openEdit(row)}
                data-testid={`mcp-hub-edit-btn-${row.slug}`}
              >
                {copy.editAction}
              </Button>
            </AdminGatedControl>
            <AdminGatedControl
              canManage={canManage}
              tooltip={copy.readOnlyTooltip}
            >
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                disabled={!canManage}
                loading={deletingId === row.id}
                data-testid={`mcp-hub-delete-btn-${row.slug}`}
                onClick={(event) => {
                  void dangerPopconfirm({
                    title: copy.deleteConfirmTitle(row.slug),
                    description: copy.deleteConfirmDesc,
                    okText: copy.deleteOk,
                    cancelText: copy.cancel,
                    event,
                  }).then((confirmed) => {
                    if (confirmed) void handleDelete(row);
                  });
                }}
              >
                {copy.deleteAction}
              </Button>
            </AdminGatedControl>
          </Space>
        ),
      },
    ],
    [
      canManage,
      copy,
      deletingId,
      handleDelete,
      handleToggleEnabled,
      openEdit,
      togglingId,
    ],
  );

  return (
    <section
      className="acf-mcp-hub"
      data-testid="mcp-hub-profiles-panel"
    >
      {/* Header */}
      <div className="acf-mcp-hub__header">
        <div className="acf-mcp-hub__header-meta">
          <Title level={5} style={{ margin: 0 }}>
            {copy.panelTitle}
          </Title>
          <Text type="secondary">{copy.panelSubtitle}</Text>
          {lastSyncedAt ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.lastSynced}: {formatDateTime(lastSyncedAt)}
            </Text>
          ) : null}
        </div>
        <Space wrap>
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void loadProfiles()}
            data-testid="mcp-hub-refresh-btn"
          >
            {copy.refresh}
          </Button>
          <AdminGatedControl
            canManage={canManage}
            tooltip={copy.readOnlyTooltip}
          >
            <Button
              type="primary"
              icon={<PlusOutlined />}
              disabled={!canManage}
              onClick={openCreate}
              data-testid="mcp-hub-create-btn"
            >
              {copy.createProfile}
            </Button>
          </AdminGatedControl>
        </Space>
      </div>

      {!canManage ? (
        <Alert
          type="info"
          showIcon
          icon={<LockOutlined />}
          title={copy.readOnlyBanner}
          data-testid="mcp-hub-readonly-banner"
        />
      ) : null}

      {/* KPI summary */}
      <div className="acf-mcp-hub__kpi-grid">
        <KpiTile
          label={copy.kpiProfiles}
          value={summary.total}
          hint={copy.kpiProfilesHint(summary.enabled, summary.total)}
          tone="info"
          testId="mcp-hub-kpi-total"
        />
        <KpiTile
          label={copy.kpiReadOnlyLocked}
          value={summary.readOnlyLocked}
          hint={copy.kpiReadOnlyLockedHint}
          tone="success"
          testId="mcp-hub-kpi-readonly"
        />
        <KpiTile
          label={copy.kpiProgressive}
          value={summary.progressiveActive}
          hint={copy.kpiProgressiveHint}
          tone={summary.progressiveActive > 0 ? 'info' : 'neutral'}
          testId="mcp-hub-kpi-progressive"
        />
        <KpiTile
          label={copy.kpiProjectedTools}
          value={summary.projectedTools}
          hint={copy.kpiProjectedToolsHint}
          tone="neutral"
          testId="mcp-hub-kpi-tools"
        />
      </div>

      {/* Filter & view toolbar */}
      <div className="acf-mcp-hub__toolbar">
        <div className="acf-mcp-hub__toolbar-left">
          <Input
            className="acf-mcp-hub__search-input"
            allowClear
            prefix={<SearchOutlined />}
            placeholder={copy.searchPlaceholder}
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            data-testid="mcp-hub-search-input"
          />
          <Segmented
            value={statusFilter}
            onChange={(val) => setStatusFilter(val as ProfileFilterKey)}
            options={[
              { value: 'all', label: copy.filterAll },
              { value: 'enabled', label: copy.filterEnabled },
              { value: 'disabled', label: copy.filterDisabled },
              { value: 'readOnly', label: copy.filterReadOnly },
            ]}
          />
        </div>
        <Segmented
          value={viewMode}
          onChange={(val) => setViewMode(val as ViewModeKey)}
          options={[
            { value: 'cards', label: copy.viewCards },
            { value: 'table', label: copy.viewTable },
          ]}
        />
      </div>

      {/* Body states */}
      {error ? (
        <StateError
          title={copy.loadFailTitle}
          error={error}
          onRetry={() => void loadProfiles()}
        />
      ) : loading && profiles.length === 0 ? (
        <div style={{ padding: 48, textAlign: 'center' }}>
          <Spin description={copy.loadingLabel} />
        </div>
      ) : filteredProfiles.length === 0 ? (
        <Empty
          description={
            profiles.length === 0 ? copy.emptyTitle : copy.emptyFilteredTitle
          }
        >
          {profiles.length === 0 ? (
            <AdminGatedControl
              canManage={canManage}
              tooltip={copy.readOnlyTooltip}
            >
              <Button
                type="primary"
                icon={<PlusOutlined />}
                disabled={!canManage}
                onClick={openCreate}
              >
                {copy.createProfile}
              </Button>
            </AdminGatedControl>
          ) : null}
        </Empty>
      ) : viewMode === 'table' ? (
        <Table<McpHubProfileView>
          rowKey="id"
          size="middle"
          columns={tableColumns}
          dataSource={filteredProfiles}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          scroll={{ x: 960 }}
        />
      ) : (
        <div className="acf-mcp-hub__grid" data-testid="mcp-hub-profile-grid">
          {filteredProfiles.map((profile) => {
            const endpointUrl = normalizeHubEndpointUrl(
              profile.endpointUrl,
              profile.slug,
            );
            return (
              <article
                key={profile.id}
                className="acf-mcp-hub__card"
                data-disabled={!profile.enabled ? 'true' : undefined}
                data-testid={`mcp-hub-card-${profile.slug}`}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {/* Card top: title, slug, toggle */}
                  <div className="acf-mcp-hub__card-top">
                    <div className="acf-mcp-hub__card-title-group">
                      <span className="acf-mcp-hub__card-title">
                        {profile.name}
                      </span>
                      <div className="acf-mcp-hub__slug-row">
                        <span
                          className="acf-mcp-hub__slug-chip"
                          data-testid={`mcp-hub-slug-${profile.slug}`}
                        >
                          {profile.slug}
                        </span>
                        <SemanticPill
                          tone={profile.enabled ? 'success' : 'neutral'}
                          testId={`mcp-hub-status-${profile.slug}`}
                        >
                          {profile.enabled
                            ? copy.statusEnabled
                            : copy.statusDisabled}
                        </SemanticPill>
                      </div>
                    </div>

                    <AdminGatedControl
                      canManage={canManage}
                      tooltip={copy.readOnlyTooltip}
                    >
                      <Switch
                        checked={profile.enabled}
                        disabled={!canManage}
                        loading={togglingId === profile.id}
                        aria-label={`toggle-${profile.slug}`}
                        data-testid={`mcp-hub-toggle-${profile.slug}`}
                        onChange={(checked) =>
                          void handleToggleEnabled(profile, checked)
                        }
                      />
                    </AdminGatedControl>
                  </div>

                  {profile.description ? (
                    <p className="acf-mcp-hub__card-desc">
                      {profile.description}
                    </p>
                  ) : null}

                  {/* Governance badges: readOnlyOnly, BM25 threshold, RPM cap */}
                  <div className="acf-mcp-hub__badge-row">
                    <SemanticPill
                      tone={profile.readOnlyOnly ? 'success' : 'warning'}
                      icon={
                        profile.readOnlyOnly ? (
                          <LockOutlined />
                        ) : (
                          <UnlockOutlined />
                        )
                      }
                      testId={`mcp-hub-lock-${profile.slug}`}
                    >
                      {profile.readOnlyOnly
                        ? copy.lockReadOnly
                        : copy.lockReadWrite}
                    </SemanticPill>

                    <SemanticPill
                      tone={profile.progressiveMode ? 'info' : 'neutral'}
                      icon={<SearchOutlined />}
                      mono
                      testId={`mcp-hub-bm25-${profile.slug}`}
                    >
                      {profile.progressiveMode
                        ? copy.bm25ActiveBadge(
                            profile.progressiveDiscoveryThreshold,
                          )
                        : copy.bm25Badge(profile.progressiveDiscoveryThreshold)}
                    </SemanticPill>

                    <SemanticPill
                      tone="info"
                      icon={<ThunderboltOutlined />}
                      mono
                      testId={`mcp-hub-rpm-${profile.slug}`}
                    >
                      {copy.rpmBadge(profile.rpmLimit)}
                    </SemanticPill>
                  </div>

                  {/* Quantitative projection specs */}
                  <div className="acf-mcp-hub__specs">
                    <div className="acf-mcp-hub__spec-cell">
                      <span className="acf-mcp-hub__spec-label">
                        {copy.specProjectedTools}
                      </span>
                      <span
                        className="acf-mcp-hub__spec-value"
                        data-testid={`mcp-hub-projected-${profile.slug}`}
                      >
                        {profile.projectedToolCount}
                      </span>
                    </div>
                    <div className="acf-mcp-hub__spec-cell">
                      <span className="acf-mcp-hub__spec-label">
                        {copy.specExposedTools}
                      </span>
                      <span className="acf-mcp-hub__spec-value">
                        {profile.exposedToolCount}
                      </span>
                    </div>
                    <div className="acf-mcp-hub__spec-cell">
                      <span className="acf-mcp-hub__spec-label">
                        {copy.specMatchedServers}
                      </span>
                      <span className="acf-mcp-hub__spec-value">
                        {profile.matchedServerCount} /{' '}
                        {profile.allowedServerIds.length}
                      </span>
                    </div>
                  </div>

                  {profile.allowedServerIds.length === 0 ? (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.specFailClosedHint}
                    </Text>
                  ) : null}

                  {/* Tool glob rules summary */}
                  <div className="acf-mcp-hub__globs-row">
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.allowGlobsLabel}:
                    </Text>
                    {profile.toolAllowGlobs.slice(0, 4).map((glob) => (
                      <span key={`allow-${glob}`} className="acf-mcp-hub__glob-chip">
                        {glob}
                      </span>
                    ))}
                    {profile.toolAllowGlobs.length > 4 ? (
                      <span className="acf-mcp-hub__glob-chip">
                        +{profile.toolAllowGlobs.length - 4}
                      </span>
                    ) : null}
                    {profile.toolDenyGlobs.length > 0 ? (
                      <>
                        <Text type="secondary" style={{ fontSize: 12, marginLeft: 4 }}>
                          {copy.denyGlobsLabel}:
                        </Text>
                        {profile.toolDenyGlobs.slice(0, 3).map((glob) => (
                          <span
                            key={`deny-${glob}`}
                            className="acf-mcp-hub__glob-chip"
                            data-kind="deny"
                          >
                            !{glob}
                          </span>
                        ))}
                        {profile.toolDenyGlobs.length > 3 ? (
                          <span
                            className="acf-mcp-hub__glob-chip"
                            data-kind="deny"
                          >
                            +{profile.toolDenyGlobs.length - 3}
                          </span>
                        ) : null}
                      </>
                    ) : null}
                  </div>

                  <Tooltip title={endpointUrl}>
                    <div className="acf-mcp-hub__endpoint-hint">
                      {copy.endpointLabel}: {endpointUrl}
                    </div>
                  </Tooltip>
                </div>

                {/* Footer: timestamp + actions */}
                <div className="acf-mcp-hub__card-footer">
                  <span>
                    {copy.updatedAtLabel}: {formatDateTime(profile.updatedAt)}
                  </span>
                  <Space size={6} wrap>
                    <Button
                      size="small"
                      type="primary"
                      ghost
                      icon={<EyeOutlined />}
                      onClick={() => setPreviewProfile(profile)}
                      data-testid={`mcp-hub-preview-btn-${profile.slug}`}
                    >
                      {copy.previewAction}
                    </Button>
                    <AdminGatedControl
                      canManage={canManage}
                      tooltip={copy.readOnlyTooltip}
                    >
                      <Button
                        size="small"
                        icon={<EditOutlined />}
                        disabled={!canManage}
                        onClick={() => openEdit(profile)}
                        data-testid={`mcp-hub-edit-btn-${profile.slug}`}
                      >
                        {copy.editAction}
                      </Button>
                    </AdminGatedControl>
                    <AdminGatedControl
                      canManage={canManage}
                      tooltip={copy.readOnlyTooltip}
                    >
                      <Button
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        disabled={!canManage}
                        loading={deletingId === profile.id}
                        data-testid={`mcp-hub-delete-btn-${profile.slug}`}
                        onClick={(event) => {
                          void dangerPopconfirm({
                            title: copy.deleteConfirmTitle(profile.slug),
                            description: copy.deleteConfirmDesc,
                            okText: copy.deleteOk,
                            cancelText: copy.cancel,
                            event,
                          }).then((confirmed) => {
                            if (confirmed) void handleDelete(profile);
                          });
                        }}
                      >
                        {copy.deleteAction}
                      </Button>
                    </AdminGatedControl>
                  </Space>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Create / Edit Profile Drawer */}
      <ProfileEditorDrawer
        open={editorOpen}
        editing={editingProfile}
        defaultProjectId={projectId}
        servers={upstreamServers}
        serversLoading={serversLoading}
        copy={copy}
        onClose={() => setEditorOpen(false)}
        onSaved={handleSaved}
      />

      {/* Tools Projection Preview & Streamable-HTTP Client Config Drawer */}
      <ToolsPreviewDrawer
        profile={previewProfile}
        copy={copy}
        onClose={() => setPreviewProfile(null)}
      />
    </section>
  );
}

export default McpHubProfilesPanel;
