// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2662 > 900、McpHealthAndToolsPanel@L1336 函数体 1453 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * UI-22：入站 MCP 生产探活、工具漂移 Diff 与渐进式工具检索器（对接 W45-8）。
 *
 * 自包含双语面板，可直接嵌入 `McpServersPage` 或独立挂载：
 * 1. 顶部生产健康巡检区：
 *    - 「一键全量健康巡检（Probe All）」触发 `POST /api/mcp-servers/probe-all`
 *    - 4 项可点击筛选汇总 KPI（在线 / 异常 / 需重新认证 authRequired / 发生工具漂移）
 *    - 逐服务器探活结果表（状态、401/403 鉴权告警、探活耗时、漂移摘要、脱敏错误、单台重探 `POST /api/mcp-servers/:id/probe`）
 *    - 「工具漂移 Diff 抽屉」（`GET /api/mcp-servers/:id/drift`）：绿/红/黄对比 `added` / `removed` / `schemaChanged`
 * 2. 下部「跨 MCP 渐进式工具检索器」：
 *    - 对接 `GET /api/mcp-servers/tools/search?q=&serverId=&readOnlyOnly=&limit=`
 *    - 支持关键词检索、按服务器过滤、仅看可信只读工具开关、上限切换与截断提示
 *    - 展示工具名、所属服务器、单行紧凑描述、`readOnlyHint` 与「可信只读免审」徽标
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Descriptions,
  Drawer,
  Empty,
  Input,
  Row,
  Segmented,
  Select,
  Space,
  Spin,
  Statistic,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  CloudServerOutlined,
  DiffOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  EyeOutlined,
  FilterOutlined,
  KeyOutlined,
  MinusCircleOutlined,
  PlusCircleOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  SyncOutlined,
  ThunderboltOutlined,
  ToolOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  MCP_TOOL_SEARCH_DEFAULT_LIMIT,
  MCP_TOOL_SEARCH_MAX_LIMIT,
  mcpHealthApi,
  type McpClientStatus,
  type McpCompactToolItem,
  type McpDriftReport,
  type McpDriftSummary,
  type McpProbeAllResult,
  type McpProbeResult,
  type McpServerHealthSnapshot,
  type McpToolSearchResult,
} from '../../api/mcpHealth';
import { getErrMsg, showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  formatDateTime,
  formatLatencyMs,
  formatRelativeTime,
} from '../../utils/timeFormat';
import {
  McpToolPlaygroundDrawer,
  type McpPlaygroundTarget,
} from './McpToolPlaygroundDrawer';

const { Text, Paragraph } = Typography;

export interface McpHealthAndToolsPanelProps {
  /**
   * 可选：由父页面（如 `McpServersPage`）传入的服务器快照列表。
   * 省略时组件自动拉取 `GET /api/mcp-servers?page=1&pageSize=100` 初始化健康状态与服务器下拉项。
   */
  servers?: McpServerHealthSnapshot[];
  /** 可选：单台或全量探活完成后的回调（可用于通知父页面刷新列表）。 */
  onProbed?: () => void;
}

type HealthFilterKey = 'all' | 'healthy' | 'unhealthy' | 'authRequired' | 'drifted';

interface HealthServerRow {
  serverId: string;
  serverName: string;
  url: string | null;
  enabled: boolean;
  ok: boolean | null;
  status: McpClientStatus;
  probedAt: string | null;
  latencyMs: number | null;
  authRequired: boolean;
  toolCount: number;
  drift: McpDriftSummary | null;
  lastError: string | null;
  trustReadOnlyAnnotations: boolean;
  fromLiveProbe: boolean;
}

interface CopyBundle {
  healthTitle: string;
  healthSubtitle: string;
  liveProbeBadge: string;
  cachedSnapshotBadge: string;
  lastCheckedLabel: string;
  neverChecked: string;
  refreshSnapshot: string;
  probeAllBtn: string;
  probingAllBtn: string;
  probeAllSuccessAll: (total: number) => string;
  probeAllSummaryWarn: (
    healthy: number,
    unhealthy: number,
    authReq: number,
    drifted: number,
  ) => string;
  probeAllEmpty: string;
  probeAllFail: string;
  probeSingleOk: (name: string, latency: string, tools: number) => string;
  probeSingleOkDrift: (
    name: string,
    added: number,
    removed: number,
    changed: number,
  ) => string;
  probeSingleAuthWarn: (name: string) => string;
  probeSingleFail: (name: string, reason: string) => string;
  probeSingleReqFail: string;
  loadServersFail: string;
  retry: string;
  kpi: {
    healthy: string;
    unhealthy: string;
    authRequired: string;
    drifted: string;
    enabledHint: (total: number, unprobed: number) => string;
    unhealthyHint: string;
    authRequiredHint: string;
    driftedHint: string;
    clickFilterHint: string;
  };
  authBannerTitle: (count: number) => string;
  authBannerDesc: (names: string) => string;
  driftBannerTitle: (count: number) => string;
  driftBannerDesc: string;
  filter: {
    all: string;
    healthy: string;
    unhealthy: string;
    authRequired: string;
    drifted: string;
    showDisabled: string;
  };
  statusLabel: Record<McpClientStatus, string>;
  statusHealthy: string;
  statusUnhealthy: string;
  disabledTag: string;
  trustedServerTag: string;
  authRequiredTag: string;
  authRequiredTooltip: string;
  colHealth: {
    server: string;
    status: string;
    latencyAndTime: string;
    toolCount: string;
    drift: string;
    lastError: string;
    actions: string;
  };
  driftNotProbed: string;
  driftNone: string;
  driftPriorLabel: string;
  driftClickTooltip: string;
  driftSummaryTagAdded: (n: number) => string;
  driftSummaryTagRemoved: (n: number) => string;
  driftSummaryTagSchema: (n: number) => string;
  actionProbe: string;
  actionDriftDiff: string;
  actionFilterTools: string;
  actionPlayground: string;
  actionPlaygroundTooltip: string;
  healthEmptyAll: string;
  healthEmptyFiltered: string;
  resetFilter: string;
  drawer: {
    title: (name: string) => string;
    refresh: string;
    reprobeNow: string;
    loadFail: string;
    authAlertTitle: string;
    authAlertDesc: string;
    metaStatus: string;
    metaEnabled: string;
    metaLastProbe: string;
    metaLatency: string;
    metaToolCount: string;
    metaToolsHash: string;
    enabledYes: string;
    enabledNo: string;
    baselineTitle: string;
    baselineCount: (prev: number, curr: number) => string;
    baselineHash: string;
    baselineDetectedAt: string;
    noDriftYetDesc: string;
    probeToCreateBaseline: string;
    noDriftBannerTitle: string;
    noDriftBannerDesc: string;
    sectionAdded: (n: number) => string;
    sectionRemoved: (n: number) => string;
    sectionSchemaChanged: (n: number) => string;
    removedWarnNote: string;
    schemaChangedNote: string;
    sectionEmpty: string;
    priorHashLabel: string;
    currentHashLabel: string;
  };
  tools: {
    title: string;
    subtitle: string;
    searchPlaceholder: string;
    serverFilterPlaceholder: string;
    allEnabledServers: string;
    trustedSwitchLabel: string;
    trustedSwitchTooltip: string;
    limitLabel: (n: number) => string;
    resetBtn: string;
    refreshBtn: string;
    matchedSummary: (shown: number, total: number) => string;
    untrustedFilteredHint: (hidden: number) => string;
    showAllReadOnlyLink: string;
    truncatedAlert: (shown: number, total: number) => string;
    expandLimitBtn: (nextLimit: number) => string;
    loadFail: string;
    colToolName: string;
    colServer: string;
    colDescription: string;
    colReadOnlyHint: string;
    colTrustedReadOnly: string;
    colActions: string;
    actionPlayground: string;
    actionPlaygroundTooltip: string;
    readOnlyHintTrue: string;
    readOnlyHintFalse: string;
    trustedExemptBadge: string;
    trustedExemptTooltip: string;
    untrustedHintBadge: string;
    untrustedHintTooltip: string;
    standardApprovalBadge: string;
    standardApprovalTooltip: string;
    filterByServerTooltip: string;
    emptyMatched: string;
    emptyNoCache: string;
  };
}

const COPY: Record<'zh' | 'en', CopyBundle> = {
  zh: {
    healthTitle: '入站 MCP 生产探活与工具漂移监控',
    healthSubtitle:
      '对已启用的外部 MCP 服务器执行安全连通性探针，实时识别 401/403 鉴权失效并对比工具清单新增、移除与参数 Schema 变更。',
    liveProbeBadge: '实时巡检结果',
    cachedSnapshotBadge: '持久化健康快照',
    lastCheckedLabel: '最近巡检',
    neverChecked: '尚未巡检',
    refreshSnapshot: '刷新快照',
    probeAllBtn: '一键全量健康巡检',
    probingAllBtn: '全量巡检中…',
    probeAllSuccessAll: (total) =>
      `全量健康巡检完成：${total} 台已启用服务器全部在线且无漂移`,
    probeAllSummaryWarn: (healthy, unhealthy, authReq, drifted) =>
      `全量巡检完成：在线 ${healthy}、异常 ${unhealthy}、需重认证 ${authReq}、工具漂移 ${drifted}`,
    probeAllEmpty: '当前没有已启用的 MCP 服务器参与巡检',
    probeAllFail: '全量健康巡检失败',
    probeSingleOk: (name, latency, tools) =>
      `${name} 探活正常（${latency}，${tools} 个工具）`,
    probeSingleOkDrift: (name, added, removed, changed) =>
      `${name} 探活成功并检测到工具漂移（+${added} / -${removed} / ~${changed}）`,
    probeSingleAuthWarn: (name) =>
      `${name} 返回 401/403 鉴权失败，请尽快更新 Token 或重新授权`,
    probeSingleFail: (name, reason) => `${name} 探活异常：${reason}`,
    probeSingleReqFail: '单台探活请求失败',
    loadServersFail: '加载 MCP 服务器健康快照失败',
    retry: '重试',
    kpi: {
      healthy: '在线服务器',
      unhealthy: '异常服务器',
      authRequired: '需重新认证 (401/403)',
      drifted: '发生工具漂移',
      enabledHint: (total, unprobed) =>
        unprobed > 0
          ? `共 ${total} 台已启用 · ${unprobed} 台待首探`
          : `共 ${total} 台已启用服务器`,
      unhealthyHint: '握手、网络或协议校验失败',
      authRequiredHint: '凭据失效或权限不足，需刷新凭证',
      driftedHint: '远端工具列表或参数 Schema 发生变化',
      clickFilterHint: '点击按该状态筛选',
    },
    authBannerTitle: (count) =>
      `${count} 台 MCP 服务器检测到 401/403 鉴权告警（authRequired）`,
    authBannerDesc: (names) =>
      `受影响服务器：${names}。请检查静态 Bearer Token、绑定用户凭据或 OAuth 授权状态后点击「重探」验证恢复。`,
    driftBannerTitle: (count) =>
      `${count} 台 MCP 服务器检测到工具清单漂移`,
    driftBannerDesc:
      '远端工具已发生新增、移除或输入参数 Schema 变更。点击行内漂移徽标或「漂移 Diff」抽屉核对红/绿/黄明细。',
    filter: {
      all: '全部',
      healthy: '在线',
      unhealthy: '异常',
      authRequired: '需重认证',
      drifted: '有漂移',
      showDisabled: '显示已停用',
    },
    statusLabel: {
      connected: '在线',
      error: '异常',
      connecting: '连接中',
      disconnected: '未探活',
    },
    statusHealthy: '在线',
    statusUnhealthy: '异常',
    disabledTag: '已停用',
    trustedServerTag: '信任只读注解',
    authRequiredTag: '需重新认证',
    authRequiredTooltip: '远端返回 HTTP 401/403，请更新 Bearer Token 或重新授权',
    colHealth: {
      server: 'MCP 服务器',
      status: '健康 / 鉴权状态',
      latencyAndTime: '探活耗时与时间',
      toolCount: '工具数',
      drift: '工具漂移',
      lastError: '脱敏错误',
      actions: '操作',
    },
    driftNotProbed: '未巡检',
    driftNone: '无漂移',
    driftPriorLabel: '上次漂移',
    driftClickTooltip: '点击展开工具漂移 Diff 抽屉查看红/绿/黄明细',
    driftSummaryTagAdded: (n) => `+${n} 新增`,
    driftSummaryTagRemoved: (n) => `-${n} 移除`,
    driftSummaryTagSchema: (n) => `~${n} Schema`,
    actionProbe: '重探',
    actionDriftDiff: '漂移 Diff',
    actionFilterTools: '查工具',
    actionPlayground: '工具调试',
    actionPlaygroundTooltip: '打开该 MCP 服务器的工具调试台（JSON Schema 表单与实时调用）',
    healthEmptyAll: '暂无已登记的 MCP 服务器，请先登记并启用后执行探活巡检',
    healthEmptyFiltered: '当前筛选条件下无匹配服务器',
    resetFilter: '查看全部',
    drawer: {
      title: (name) => `工具漂移 Diff · ${name}`,
      refresh: '刷新',
      reprobeNow: '立即重探',
      loadFail: '加载工具漂移报告失败',
      authAlertTitle: '该服务器当前处于「需重新认证 (authRequired)」状态',
      authAlertDesc:
        '最近一次探活收到 401/403 鉴权错误，以下漂移数据可能来自上一次成功握手。请刷新凭据后点击右上角「立即重探」。',
      metaStatus: '连接状态',
      metaEnabled: '启用状态',
      metaLastProbe: '最近探活',
      metaLatency: '探活耗时',
      metaToolCount: '缓存工具数',
      metaToolsHash: '工具集合指纹',
      enabledYes: '已启用',
      enabledNo: '已停用',
      baselineTitle: '基线变更对比',
      baselineCount: (prev, curr) => `${prev} → ${curr} 个工具`,
      baselineHash: '指纹对比',
      baselineDetectedAt: '检测时间',
      noDriftYetDesc: '该服务器尚未生成工具漂移基线，点击下方按钮立即探活并建立快照。',
      probeToCreateBaseline: '立即探活建立基线',
      noDriftBannerTitle: '工具清单与基线完全一致（无漂移）',
      noDriftBannerDesc:
        '本次探活未发现工具新增、移除或 inputSchema 指纹变动，现有 Agent 编排调用安全兼容。',
      sectionAdded: (n) => `新增工具 Added (${n})`,
      sectionRemoved: (n) => `移除工具 Removed (${n})`,
      sectionSchemaChanged: (n) => `参数 Schema 变更 Schema Changed (${n})`,
      removedWarnNote:
        '已从远端移除，正在引用这些工具的 Agent 或工作流调用将报错，请及时核查。',
      schemaChangedNote:
        '参数 JSON Schema 指纹已变化，调用入参结构可能不兼容，建议确认参数定义。',
      sectionEmpty: '无变更',
      priorHashLabel: '旧指纹',
      currentHashLabel: '新指纹',
    },
    tools: {
      title: '跨 MCP 渐进式工具检索器',
      subtitle:
        '跨全部已启用 MCP 服务器按关键词与只读策略检索紧凑单行工具摘要（不含冗长 inputSchema），快速定位免审只读能力。',
      searchPlaceholder: '搜索工具名、功能描述或服务器名（支持空格多词）',
      serverFilterPlaceholder: '按 MCP 服务器过滤',
      allEnabledServers: '全部已启用服务器',
      trustedSwitchLabel: '仅看可信只读工具',
      trustedSwitchTooltip:
        '向服务端传 readOnlyOnly=true，并仅保留同时满足远端声明 readOnlyHint=true 且服务器开启「信任只读注解」的可信只读免审工具。',
      limitLabel: (n) => `最多 ${n} 条`,
      resetBtn: '重置',
      refreshBtn: '刷新',
      matchedSummary: (shown, total) => `展示 ${shown} / 命中 ${total} 条`,
      untrustedFilteredHint: (hidden) =>
        `另有 ${hidden} 个仅声明 readOnlyHint 但所属服务器未开启信任策略的工具已隐藏`,
      showAllReadOnlyLink: '查看全部工具',
      truncatedAlert: (shown, total) =>
        `渐进检索已按当前上限截断：展示前 ${shown} 条（共命中 ${total} 条），可缩小关键词或调高上限。`,
      expandLimitBtn: (nextLimit) => `展开至 ${nextLimit} 条`,
      loadFail: '检索 MCP 工具列表失败',
      colToolName: '工具名',
      colServer: '所属服务器',
      colDescription: '单行描述摘要',
      colReadOnlyHint: 'readOnlyHint',
      colTrustedReadOnly: '可信只读免审',
      colActions: '操作',
      actionPlayground: '工具调试',
      actionPlaygroundTooltip: '加载完整 Schema 并在调试台中演练与测试此工具',
      readOnlyHintTrue: '只读声明',
      readOnlyHintFalse: '未声明 / 读写',
      trustedExemptBadge: '可信只读免审',
      trustedExemptTooltip:
        '远端工具声明 readOnlyHint=true 且管理员已信任该服务器只读注解，运行时可豁免人工审批。',
      untrustedHintBadge: '注解未信任 · 需审批',
      untrustedHintTooltip:
        '远端工具虽声明 readOnlyHint=true，但该服务器未开启 trustReadOnlyAnnotations，调用仍受审批策略约束。',
      standardApprovalBadge: '标准审批',
      standardApprovalTooltip: '非只读工具，按平台默认工具权限与人工审批策略执行。',
      filterByServerTooltip: '点击仅查看该服务器的工具',
      emptyMatched: '没有符合当前关键词或筛选条件的工具',
      emptyNoCache: '暂无已缓存的外部 MCP 工具，请先执行「一键全量健康巡检」或单台连接同步',
    },
  },
  en: {
    healthTitle: 'Inbound MCP Production Health & Tool Drift Monitor',
    healthSubtitle:
      'Run safe connectivity probes across enabled external MCP servers, surface 401/403 auth expiry, and diff added, removed, or schema-changed tools.',
    liveProbeBadge: 'Live Probe',
    cachedSnapshotBadge: 'Persisted Snapshot',
    lastCheckedLabel: 'Last checked',
    neverChecked: 'Never probed',
    refreshSnapshot: 'Refresh Snapshot',
    probeAllBtn: 'Probe All Servers',
    probingAllBtn: 'Probing All…',
    probeAllSuccessAll: (total) =>
      `Probe All finished: all ${total} enabled server(s) healthy with zero drift`,
    probeAllSummaryWarn: (healthy, unhealthy, authReq, drifted) =>
      `Probe All finished: ${healthy} online, ${unhealthy} unhealthy, ${authReq} auth-required, ${drifted} drifted`,
    probeAllEmpty: 'No enabled MCP servers available to probe',
    probeAllFail: 'Failed to run global MCP health probe',
    probeSingleOk: (name, latency, tools) =>
      `${name} probe healthy (${latency}, ${tools} tools)`,
    probeSingleOkDrift: (name, added, removed, changed) =>
      `${name} probed with tool drift (+${added} / -${removed} / ~${changed})`,
    probeSingleAuthWarn: (name) =>
      `${name} returned 401/403 authentication error — please refresh token or re-authorize`,
    probeSingleFail: (name, reason) => `${name} probe failed: ${reason}`,
    probeSingleReqFail: 'Single server probe request failed',
    loadServersFail: 'Failed to load MCP server health snapshots',
    retry: 'Retry',
    kpi: {
      healthy: 'Online Servers',
      unhealthy: 'Unhealthy Servers',
      authRequired: 'Auth Required (401/403)',
      drifted: 'Tool Drift Detected',
      enabledHint: (total, unprobed) =>
        unprobed > 0
          ? `${total} enabled · ${unprobed} awaiting first probe`
          : `${total} enabled server(s) total`,
      unhealthyHint: 'Handshake, network, or protocol error',
      authRequiredHint: 'Token expired or forbidden — re-auth needed',
      driftedHint: 'Remote tool catalog or inputSchema changed',
      clickFilterHint: 'Click to filter table',
    },
    authBannerTitle: (count) =>
      `${count} MCP server(s) flagged with 401/403 authRequired`,
    authBannerDesc: (names) =>
      `Affected: ${names}. Update the Bearer Token, bound credential, or OAuth configuration and click "Probe" to verify recovery.`,
    driftBannerTitle: (count) =>
      `Tool catalog drift detected on ${count} MCP server(s)`,
    driftBannerDesc:
      'Remote tools were added, removed, or had inputSchema changes. Open the "Drift Diff" drawer to review red/green/yellow changes.',
    filter: {
      all: 'All',
      healthy: 'Online',
      unhealthy: 'Unhealthy',
      authRequired: 'Auth Required',
      drifted: 'Drifted',
      showDisabled: 'Show disabled',
    },
    statusLabel: {
      connected: 'Online',
      error: 'Error',
      connecting: 'Connecting',
      disconnected: 'Not Probed',
    },
    statusHealthy: 'Online',
    statusUnhealthy: 'Error',
    disabledTag: 'Disabled',
    trustedServerTag: 'Trusted Read-Only',
    authRequiredTag: 'Auth Required',
    authRequiredTooltip:
      'Remote server returned HTTP 401/403 — update Bearer Token or re-authenticate',
    colHealth: {
      server: 'MCP Server',
      status: 'Health / Auth',
      latencyAndTime: 'Latency & Probed At',
      toolCount: 'Tools',
      drift: 'Tool Drift',
      lastError: 'Sanitized Error',
      actions: 'Actions',
    },
    driftNotProbed: 'Not probed',
    driftNone: 'No drift',
    driftPriorLabel: 'Prior drift',
    driftClickTooltip: 'Open Tool Drift Diff drawer to inspect added/removed/schema diff',
    driftSummaryTagAdded: (n) => `+${n} added`,
    driftSummaryTagRemoved: (n) => `-${n} removed`,
    driftSummaryTagSchema: (n) => `~${n} schema`,
    actionProbe: 'Probe',
    actionDriftDiff: 'Drift Diff',
    actionFilterTools: 'Tools',
    actionPlayground: 'Playground',
    actionPlaygroundTooltip: 'Open Tool Playground for this MCP server',
    healthEmptyAll:
      'No registered MCP servers yet. Register and enable a server to run health probes.',
    healthEmptyFiltered: 'No servers match the active filter',
    resetFilter: 'Show All',
    drawer: {
      title: (name) => `Tool Drift Diff · ${name}`,
      refresh: 'Refresh',
      reprobeNow: 'Re-probe Now',
      loadFail: 'Failed to load tool drift report',
      authAlertTitle: 'Authentication Required (401/403)',
      authAlertDesc:
        'The last probe failed with 401/403. Drift data below may reflect a prior successful handshake. Refresh credentials and click "Re-probe Now".',
      metaStatus: 'Status',
      metaEnabled: 'Enabled',
      metaLastProbe: 'Last Probe',
      metaLatency: 'Probe Latency',
      metaToolCount: 'Cached Tools',
      metaToolsHash: 'Catalog Hash',
      enabledYes: 'Enabled',
      enabledNo: 'Disabled',
      baselineTitle: 'Baseline Comparison',
      baselineCount: (prev, curr) => `${prev} → ${curr} tool(s)`,
      baselineHash: 'Hash Transition',
      baselineDetectedAt: 'Detected At',
      noDriftYetDesc:
        'No probe baseline has been recorded for this server yet. Run a probe to capture the initial tool snapshot.',
      probeToCreateBaseline: 'Probe Now to Capture Baseline',
      noDriftBannerTitle: 'Tool catalog matches baseline (No Drift)',
      noDriftBannerDesc:
        'No tools were added, removed, or had inputSchema hash changes during the latest probe.',
      sectionAdded: (n) => `Added Tools (${n})`,
      sectionRemoved: (n) => `Removed Tools (${n})`,
      sectionSchemaChanged: (n) => `Schema Changed (${n})`,
      removedWarnNote:
        'Removed from remote server. Any Agent or workflow referencing these tools will fail until updated.',
      schemaChangedNote:
        'Input JSON Schema fingerprint changed. Verify parameter compatibility for dependent prompts or workflows.',
      sectionEmpty: 'No changes',
      priorHashLabel: 'Before',
      currentHashLabel: 'After',
    },
    tools: {
      title: 'Cross-MCP Progressive Tool Explorer',
      subtitle:
        'Search compact single-line tool summaries across all enabled MCP servers (without full JSON Schema payload) and audit approval-exempt read-only tools.',
      searchPlaceholder: 'Search tool name, description, or server (space-separated tokens)',
      serverFilterPlaceholder: 'Filter by MCP server',
      allEnabledServers: 'All enabled servers',
      trustedSwitchLabel: 'Trusted read-only only',
      trustedSwitchTooltip:
        'Sends readOnlyOnly=true to the server and keeps only tools where both remote readOnlyHint=true and server trustReadOnlyAnnotations=true.',
      limitLabel: (n) => `Limit ${n}`,
      resetBtn: 'Reset',
      refreshBtn: 'Refresh',
      matchedSummary: (shown, total) => `Showing ${shown} / ${total} matched`,
      untrustedFilteredHint: (hidden) =>
        `${hidden} readOnlyHint tool(s) hidden because their server has not enabled trustReadOnlyAnnotations`,
      showAllReadOnlyLink: 'Show all tools',
      truncatedAlert: (shown, total) =>
        `Progressive results truncated at current limit: showing top ${shown} of ${total} matches. Narrow your query or raise the limit.`,
      expandLimitBtn: (nextLimit) => `Expand to ${nextLimit}`,
      loadFail: 'Failed to search MCP tools',
      colToolName: 'Tool Name',
      colServer: 'Server',
      colDescription: 'Single-Line Summary',
      colReadOnlyHint: 'readOnlyHint',
      colTrustedReadOnly: 'Trusted Read-Only',
      colActions: 'Actions',
      actionPlayground: 'Tool Playground',
      actionPlaygroundTooltip: 'Inspect JSON Schema and test this tool interactively',
      readOnlyHintTrue: 'readOnlyHint',
      readOnlyHintFalse: 'Read-Write / Unspecified',
      trustedExemptBadge: 'Trusted Read-Only · Exempt',
      trustedExemptTooltip:
        'Remote tool declares readOnlyHint=true and server trusts read-only annotations — eligible for approval-exempt execution.',
      untrustedHintBadge: 'Untrusted Hint · Approval Req.',
      untrustedHintTooltip:
        'Remote tool declares readOnlyHint=true, but server trustReadOnlyAnnotations is disabled — approval policy still applies.',
      standardApprovalBadge: 'Standard Approval',
      standardApprovalTooltip:
        'Not marked read-only — governed by standard tool approval policies.',
      filterByServerTooltip: 'Click to filter tools from this server',
      emptyMatched: 'No tools match your current search or filters',
      emptyNoCache:
        'No cached MCP tools yet. Run "Probe All Servers" or connect a server to populate the catalog.',
    },
  },
};

function snapshotToHealthRow(snap: McpServerHealthSnapshot): HealthServerRow {
  const ok =
    snap.status === 'connected'
      ? true
      : snap.status === 'error'
        ? false
        : null;
  return {
    serverId: snap.id,
    serverName: snap.name,
    url: snap.url,
    enabled: snap.enabled,
    ok,
    status: snap.status,
    probedAt: snap.lastProbeAt ?? snap.lastConnectedAt ?? null,
    latencyMs: snap.lastProbeLatencyMs ?? null,
    authRequired: snap.authRequired === true,
    toolCount: snap.toolCount ?? 0,
    drift: snap.lastDriftSummary ?? null,
    lastError: snap.lastError ?? null,
    trustReadOnlyAnnotations: snap.trustReadOnlyAnnotations === true,
    fromLiveProbe: false,
  };
}

function mergeProbeIntoRow(
  existing: HealthServerRow | undefined,
  result: McpProbeResult,
): HealthServerRow {
  return {
    serverId: result.serverId,
    serverName: result.serverName,
    url: existing?.url ?? null,
    enabled: existing?.enabled ?? true,
    ok: result.ok,
    status: result.status,
    probedAt: result.probedAt,
    latencyMs: result.latencyMs,
    authRequired: result.authRequired,
    toolCount: result.toolCount,
    drift: result.drift,
    lastError: result.lastError,
    trustReadOnlyAnnotations: existing?.trustReadOnlyAnnotations ?? false,
    fromLiveProbe: true,
  };
}

function isRowHealthy(row: HealthServerRow): boolean {
  return row.ok === true || (row.ok === null && row.status === 'connected');
}

function isRowUnhealthy(row: HealthServerRow): boolean {
  return row.ok === false || (row.ok === null && row.status === 'error');
}

function isRowDrifted(row: HealthServerRow): boolean {
  return row.ok !== false && row.drift?.hasDrift === true;
}

function shortHash(hash: string | null | undefined): string {
  if (!hash) return '—';
  return hash.length > 12 ? hash.slice(0, 12) : hash;
}

function renderDeltaBadge(prev: number, curr: number) {
  const delta = curr - prev;
  if (delta > 0) return <Tag color="success">+{delta}</Tag>;
  if (delta < 0) return <Tag color="error">{delta}</Tag>;
  return <Tag color="default">±0</Tag>;
}

// ───────────────────────── 工具漂移 Diff 抽屉 ─────────────────────────

interface DriftDiffDrawerProps {
  serverId: string | null;
  fallbackRow: HealthServerRow | null;
  probing: boolean;
  copy: CopyBundle;
  onClose: () => void;
  onReprobe: (serverId: string) => Promise<void>;
  refreshNonce: number;
}

function DriftDiffDrawer({
  serverId,
  fallbackRow,
  probing,
  copy,
  onClose,
  onReprobe,
  refreshNonce,
}: DriftDiffDrawerProps) {
  const { token } = theme.useToken();
  const [report, setReport] = useState<McpDriftReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [manualReload, setManualReload] = useState(0);

  useEffect(() => {
    if (!serverId) {
      setReport(null);
      setErrorMsg(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setErrorMsg(null);
    mcpHealthApi
      .getDrift(serverId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setReport(res);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setErrorMsg(getErrMsg(err, copy.drawer.loadFail));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [serverId, refreshNonce, manualReload, copy.drawer.loadFail]);

  const activeName = report?.serverName ?? fallbackRow?.serverName ?? '';
  const activeStatus = report?.status ?? fallbackRow?.status ?? 'disconnected';
  const activeEnabled = report?.enabled ?? fallbackRow?.enabled ?? true;
  const activeAuthRequired =
    report?.authRequired ?? fallbackRow?.authRequired ?? false;
  const activeLastProbeAt = report?.lastProbeAt ?? fallbackRow?.probedAt ?? null;
  const activeLatency =
    report?.lastProbeLatencyMs ?? fallbackRow?.latencyMs ?? null;
  const activeToolCount = report?.toolCount ?? fallbackRow?.toolCount ?? 0;
  const activeToolsHash = report?.toolsHash ?? null;
  const activeDrift = report ? report.drift : (fallbackRow?.drift ?? null);

  const statusTagColor =
    activeStatus === 'connected'
      ? 'success'
      : activeStatus === 'error'
        ? 'error'
        : activeStatus === 'connecting'
          ? 'processing'
          : 'default';

  const added = activeDrift?.added ?? [];
  const removed = activeDrift?.removed ?? [];
  const schemaChanged = activeDrift?.schemaChanged ?? [];

  return (
    <Drawer
      title={
        <Space size={8}>
          <DiffOutlined style={{ color: token.colorPrimary }} />
          <span>{copy.drawer.title(activeName)}</span>
        </Space>
      }
      open={serverId !== null}
      onClose={onClose}
      size={640}
      extra={
        serverId ? (
          <Space size={8}>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => setManualReload((v) => v + 1)}
            >
              {copy.drawer.refresh}
            </Button>
            <Button
              size="small"
              type="primary"
              icon={<SyncOutlined />}
              loading={probing}
              onClick={() => void onReprobe(serverId)}
            >
              {copy.drawer.reprobeNow}
            </Button>
          </Space>
        ) : null
      }
    >
      <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        {activeAuthRequired && (
          <Alert
            type="error"
            showIcon
            icon={<KeyOutlined />}
            title={copy.drawer.authAlertTitle}
            description={copy.drawer.authAlertDesc}
          />
        )}

        {errorMsg && (
          <Alert
            type="error"
            showIcon
            title={copy.drawer.loadFail}
            description={errorMsg}
            action={
              <Button
                size="small"
                onClick={() => setManualReload((v) => v + 1)}
              >
                {copy.retry}
              </Button>
            }
          />
        )}

        <Descriptions
          size="small"
          bordered
          column={2}
          items={[
            {
              key: 'status',
              label: copy.drawer.metaStatus,
              children: (
                <Space size={6} wrap>
                  <Tag color={statusTagColor}>
                    {copy.statusLabel[activeStatus]}
                  </Tag>
                  {activeAuthRequired && (
                    <Tag color="volcano" icon={<KeyOutlined />}>
                      {copy.authRequiredTag}
                    </Tag>
                  )}
                </Space>
              ),
            },
            {
              key: 'enabled',
              label: copy.drawer.metaEnabled,
              children: activeEnabled ? (
                <Tag color="blue">{copy.drawer.enabledYes}</Tag>
              ) : (
                <Tag>{copy.drawer.enabledNo}</Tag>
              ),
            },
            {
              key: 'lastProbe',
              label: copy.drawer.metaLastProbe,
              children: activeLastProbeAt ? (
                <Tooltip title={formatRelativeTime(activeLastProbeAt)}>
                  <span>{formatDateTime(activeLastProbeAt)}</span>
                </Tooltip>
              ) : (
                <Text type="secondary">{copy.neverChecked}</Text>
              ),
            },
            {
              key: 'latency',
              label: copy.drawer.metaLatency,
              children:
                activeLatency !== null ? (
                  <Text code>{formatLatencyMs(activeLatency)}</Text>
                ) : (
                  <Text type="secondary">—</Text>
                ),
            },
            {
              key: 'toolCount',
              label: copy.drawer.metaToolCount,
              children: <Text strong>{activeToolCount}</Text>,
            },
            {
              key: 'toolsHash',
              label: copy.drawer.metaToolsHash,
              children: activeToolsHash ? (
                <Tooltip title={activeToolsHash}>
                  <Text code>{shortHash(activeToolsHash)}</Text>
                </Tooltip>
              ) : (
                <Text type="secondary">—</Text>
              ),
            },
          ]}
        />

        {loading && !report ? (
          <div style={{ textAlign: 'center', paddingBlock: 40 }}>
            <Spin />
          </div>
        ) : activeDrift === null ? (
          <Card size="small">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={copy.drawer.noDriftYetDesc}
            >
              {serverId && (
                <Button
                  type="primary"
                  icon={<ThunderboltOutlined />}
                  loading={probing}
                  onClick={() => void onReprobe(serverId)}
                >
                  {copy.drawer.probeToCreateBaseline}
                </Button>
              )}
            </Empty>
          </Card>
        ) : (
          <>
            <Card
              size="small"
              title={
                <Space size={8} wrap>
                  <Text strong>{copy.drawer.baselineTitle}</Text>
                  {renderDeltaBadge(
                    activeDrift.previousCount,
                    activeDrift.currentCount,
                  )}
                </Space>
              }
              extra={
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.drawer.baselineDetectedAt}:{' '}
                  {formatDateTime(activeDrift.detectedAt)}
                </Text>
              }
            >
              <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                <Space size={16} wrap>
                  <Text>
                    {copy.drawer.baselineCount(
                      activeDrift.previousCount,
                      activeDrift.currentCount,
                    )}
                  </Text>
                  <Space size={6}>
                    <Text type="secondary">{copy.drawer.baselineHash}:</Text>
                    <Tooltip title={activeDrift.previousHash ?? 'null'}>
                      <Text code>{shortHash(activeDrift.previousHash)}</Text>
                    </Tooltip>
                    <Text type="secondary">→</Text>
                    <Tooltip title={activeDrift.currentHash ?? 'null'}>
                      <Text code>{shortHash(activeDrift.currentHash)}</Text>
                    </Tooltip>
                  </Space>
                </Space>

                <Space size={8} wrap>
                  <Tag
                    color={added.length > 0 ? 'success' : 'default'}
                    icon={<PlusCircleOutlined />}
                  >
                    {copy.driftSummaryTagAdded(added.length)}
                  </Tag>
                  <Tag
                    color={removed.length > 0 ? 'error' : 'default'}
                    icon={<MinusCircleOutlined />}
                  >
                    {copy.driftSummaryTagRemoved(removed.length)}
                  </Tag>
                  <Tag
                    color={schemaChanged.length > 0 ? 'warning' : 'default'}
                    icon={<WarningOutlined />}
                  >
                    {copy.driftSummaryTagSchema(schemaChanged.length)}
                  </Tag>
                </Space>
              </Space>
            </Card>

            {!activeDrift.hasDrift ? (
              <Alert
                type="success"
                showIcon
                icon={<CheckCircleOutlined />}
                title={copy.drawer.noDriftBannerTitle}
                description={copy.drawer.noDriftBannerDesc}
              />
            ) : (
              <Space orientation="vertical" size={12} style={{ width: '100%' }}>
                {/* 绿色区块：新增工具 Added */}
                <div
                  data-testid="mcp-drift-added-section"
                  style={{
                    borderRadius: token.borderRadiusLG,
                    border: `1px solid ${
                      added.length > 0
                        ? token.colorSuccessBorder
                        : token.colorBorderSecondary
                    }`,
                    background:
                      added.length > 0
                        ? token.colorSuccessBg
                        : token.colorFillQuaternary,
                    padding: token.paddingSM,
                  }}
                >
                  <Space
                    size={8}
                    style={{
                      marginBottom: added.length > 0 ? 8 : 0,
                      width: '100%',
                      justifyContent: 'space-between',
                    }}
                  >
                    <Space size={6}>
                      <PlusCircleOutlined
                        style={{
                          color:
                            added.length > 0
                              ? token.colorSuccessText
                              : token.colorTextSecondary,
                        }}
                      />
                      <Text
                        strong
                        style={{
                          color:
                            added.length > 0
                              ? token.colorSuccessText
                              : token.colorTextSecondary,
                        }}
                      >
                        {copy.drawer.sectionAdded(added.length)}
                      </Text>
                    </Space>
                    {added.length === 0 && (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.drawer.sectionEmpty}
                      </Text>
                    )}
                  </Space>
                  {added.length > 0 && (
                    <Space
                      orientation="vertical"
                      size={6}
                      style={{ width: '100%' }}
                    >
                      {added.map((name) => (
                        <div
                          key={name}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: '6px 10px',
                            borderRadius: token.borderRadiusSM,
                            background: token.colorBgContainer,
                            borderLeft: `3px solid ${token.colorSuccess}`,
                          }}
                        >
                          <Text
                            strong
                            style={{
                              color: token.colorSuccessText,
                              fontFamily: 'monospace',
                              width: 14,
                              textAlign: 'center',
                            }}
                          >
                            +
                          </Text>
                          <Text code strong copyable={{ text: name }}>
                            {name}
                          </Text>
                        </div>
                      ))}
                    </Space>
                  )}
                </div>

                {/* 红色区块：移除工具 Removed */}
                <div
                  data-testid="mcp-drift-removed-section"
                  style={{
                    borderRadius: token.borderRadiusLG,
                    border: `1px solid ${
                      removed.length > 0
                        ? token.colorErrorBorder
                        : token.colorBorderSecondary
                    }`,
                    background:
                      removed.length > 0
                        ? token.colorErrorBg
                        : token.colorFillQuaternary,
                    padding: token.paddingSM,
                  }}
                >
                  <Space
                    size={8}
                    style={{
                      marginBottom: removed.length > 0 ? 8 : 0,
                      width: '100%',
                      justifyContent: 'space-between',
                    }}
                  >
                    <Space size={6}>
                      <MinusCircleOutlined
                        style={{
                          color:
                            removed.length > 0
                              ? token.colorErrorText
                              : token.colorTextSecondary,
                        }}
                      />
                      <Text
                        strong
                        style={{
                          color:
                            removed.length > 0
                              ? token.colorErrorText
                              : token.colorTextSecondary,
                        }}
                      >
                        {copy.drawer.sectionRemoved(removed.length)}
                      </Text>
                    </Space>
                    {removed.length === 0 && (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.drawer.sectionEmpty}
                      </Text>
                    )}
                  </Space>
                  {removed.length > 0 && (
                    <Space
                      orientation="vertical"
                      size={6}
                      style={{ width: '100%' }}
                    >
                      <Paragraph
                        style={{
                          margin: '0 0 4px',
                          fontSize: 12,
                          color: token.colorErrorText,
                        }}
                      >
                        {copy.drawer.removedWarnNote}
                      </Paragraph>
                      {removed.map((name) => (
                        <div
                          key={name}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: '6px 10px',
                            borderRadius: token.borderRadiusSM,
                            background: token.colorBgContainer,
                            borderLeft: `3px solid ${token.colorError}`,
                          }}
                        >
                          <Text
                            strong
                            style={{
                              color: token.colorErrorText,
                              fontFamily: 'monospace',
                              width: 14,
                              textAlign: 'center',
                            }}
                          >
                            -
                          </Text>
                          <Text code delete style={{ color: token.colorErrorText }}>
                            {name}
                          </Text>
                        </div>
                      ))}
                    </Space>
                  )}
                </div>

                {/* 黄色区块：参数 Schema 变更 Schema Changed */}
                <div
                  data-testid="mcp-drift-schema-section"
                  style={{
                    borderRadius: token.borderRadiusLG,
                    border: `1px solid ${
                      schemaChanged.length > 0
                        ? token.colorWarningBorder
                        : token.colorBorderSecondary
                    }`,
                    background:
                      schemaChanged.length > 0
                        ? token.colorWarningBg
                        : token.colorFillQuaternary,
                    padding: token.paddingSM,
                  }}
                >
                  <Space
                    size={8}
                    style={{
                      marginBottom: schemaChanged.length > 0 ? 8 : 0,
                      width: '100%',
                      justifyContent: 'space-between',
                    }}
                  >
                    <Space size={6}>
                      <WarningOutlined
                        style={{
                          color:
                            schemaChanged.length > 0
                              ? token.colorWarningText
                              : token.colorTextSecondary,
                        }}
                      />
                      <Text
                        strong
                        style={{
                          color:
                            schemaChanged.length > 0
                              ? token.colorWarningText
                              : token.colorTextSecondary,
                        }}
                      >
                        {copy.drawer.sectionSchemaChanged(schemaChanged.length)}
                      </Text>
                    </Space>
                    {schemaChanged.length === 0 && (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.drawer.sectionEmpty}
                      </Text>
                    )}
                  </Space>
                  {schemaChanged.length > 0 && (
                    <Space
                      orientation="vertical"
                      size={6}
                      style={{ width: '100%' }}
                    >
                      <Paragraph
                        style={{
                          margin: '0 0 4px',
                          fontSize: 12,
                          color: token.colorWarningText,
                        }}
                      >
                        {copy.drawer.schemaChangedNote}
                      </Paragraph>
                      {schemaChanged.map((item) => (
                        <div
                          key={item.name}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            flexWrap: 'wrap',
                            gap: 8,
                            padding: '6px 10px',
                            borderRadius: token.borderRadiusSM,
                            background: token.colorBgContainer,
                            borderLeft: `3px solid ${token.colorWarning}`,
                          }}
                        >
                          <Space size={8}>
                            <Text
                              strong
                              style={{
                                color: token.colorWarningText,
                                fontFamily: 'monospace',
                                width: 14,
                                textAlign: 'center',
                              }}
                            >
                              ~
                            </Text>
                            <Text code strong copyable={{ text: item.name }}>
                              {item.name}
                            </Text>
                          </Space>
                          <Space size={6} wrap>
                            <Tooltip
                              title={`${copy.drawer.priorHashLabel}: ${item.previousHash}`}
                            >
                              <Tag color="error" style={{ marginInlineEnd: 0 }}>
                                {copy.drawer.priorHashLabel}:{' '}
                                <span style={{ fontFamily: 'monospace' }}>
                                  {shortHash(item.previousHash)}
                                </span>
                              </Tag>
                            </Tooltip>
                            <Text type="secondary">→</Text>
                            <Tooltip
                              title={`${copy.drawer.currentHashLabel}: ${item.currentHash}`}
                            >
                              <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                                {copy.drawer.currentHashLabel}:{' '}
                                <span style={{ fontFamily: 'monospace' }}>
                                  {shortHash(item.currentHash)}
                                </span>
                              </Tag>
                            </Tooltip>
                          </Space>
                        </div>
                      ))}
                    </Space>
                  )}
                </div>
              </Space>
            )}
          </>
        )}
      </Space>
    </Drawer>
  );
}

// ───────────────────────── 主面板组件 ─────────────────────────

export function McpHealthAndToolsPanel({
  servers: externalServers,
  onProbed,
}: McpHealthAndToolsPanelProps = {}) {
  const { token } = theme.useToken();
  const { i18n } = useTranslation();
  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? COPY.en : COPY.zh;

  const toolsCardRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // ── 1. 健康探活状态 ──
  const [rows, setRows] = useState<HealthServerRow[]>(() =>
    externalServers ? externalServers.map(snapshotToHealthRow) : [],
  );
  const [serversLoading, setServersLoading] = useState(
    externalServers === undefined,
  );
  const [serversError, setServersError] = useState<string | null>(null);
  const [serversReloadToken, setServersReloadToken] = useState(0);

  const [probingAll, setProbingAll] = useState(false);
  const [lastProbeAll, setLastProbeAll] = useState<McpProbeAllResult | null>(
    null,
  );
  const [probingIds, setProbingIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [healthFilter, setHealthFilter] = useState<HealthFilterKey>('all');
  const [showDisabled, setShowDisabled] = useState(false);

  // ── 2. 漂移 Diff 抽屉与工具调试台抽屉状态 ──
  const [driftDrawerServerId, setDriftDrawerServerId] = useState<string | null>(
    null,
  );
  const [driftDrawerNonce, setDriftDrawerNonce] = useState(0);
  const [playgroundTarget, setPlaygroundTarget] =
    useState<McpPlaygroundTarget | null>(null);

  // ── 3. 渐进式工具检索器状态 ──
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [selectedServerId, setSelectedServerId] = useState<string | undefined>(
    undefined,
  );
  const [trustedOnly, setTrustedOnly] = useState(false);
  const [searchLimit, setSearchLimit] = useState<number>(
    MCP_TOOL_SEARCH_DEFAULT_LIMIT,
  );
  const [toolsReloadToken, setToolsReloadToken] = useState(0);
  const [toolsLoading, setToolsLoading] = useState(true);
  const [toolsError, setToolsError] = useState<string | null>(null);
  const [toolsResult, setToolsResult] = useState<McpToolSearchResult>({
    items: [],
    total: 0,
    truncated: false,
  });

  // 外部传入 servers 时同步初始快照（保留已存在的实时探活覆盖）
  useEffect(() => {
    if (externalServers === undefined) return;
    setRows((prev) => {
      const prevMap = new Map(prev.map((item) => [item.serverId, item]));
      return externalServers.map((snap) => {
        const nextRow = snapshotToHealthRow(snap);
        const existing = prevMap.get(snap.id);
        if (existing?.fromLiveProbe && existing.probedAt) {
          const snapTime = nextRow.probedAt ? Date.parse(nextRow.probedAt) : 0;
          const liveTime = Date.parse(existing.probedAt);
          if (liveTime >= snapTime) {
            return {
              ...existing,
              serverName: snap.name,
              url: snap.url,
              enabled: snap.enabled,
              trustReadOnlyAnnotations:
                snap.trustReadOnlyAnnotations ??
                existing.trustReadOnlyAnnotations,
            };
          }
        }
        return nextRow;
      });
    });
    setServersLoading(false);
    setServersError(null);
  }, [externalServers]);

  // 独立挂载（未传 servers）时自动拉取持久化健康快照
  useEffect(() => {
    if (externalServers !== undefined && serversReloadToken === 0) return;
    const controller = new AbortController();
    setServersLoading(true);
    setServersError(null);
    mcpHealthApi
      .listServers({ page: 1, pageSize: 100 }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        const list = Array.isArray(res.items)
          ? res.items
          : Array.isArray(res.list)
            ? res.list
            : [];
        setRows(list.map(snapshotToHealthRow));
        setLastProbeAll(null);
        setServersLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setServersError(getErrMsg(err, copy.loadServersFail));
        setServersLoading(false);
      });
    return () => controller.abort();
  }, [externalServers, serversReloadToken, copy.loadServersFail]);

  // 搜索词 250ms 防抖
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // 请求跨 MCP 渐进式工具搜索
  useEffect(() => {
    const controller = new AbortController();
    setToolsLoading(true);
    setToolsError(null);

    // 仅看可信只读工具时向服务端传 readOnlyOnly=true，并将 limit 放宽到最大 100，
    // 防止未开启 trustReadOnlyAnnotations 的只读工具占满前 N 条而漏掉可信只读工具。
    const effectiveLimit = trustedOnly
      ? MCP_TOOL_SEARCH_MAX_LIMIT
      : searchLimit;

    mcpHealthApi
      .searchTools(
        {
          q: debouncedQuery || undefined,
          serverId: selectedServerId,
          readOnlyOnly: trustedOnly ? true : undefined,
          limit: effectiveLimit,
        },
        controller.signal,
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        setToolsResult(res);
        setToolsLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setToolsError(getErrMsg(err, copy.tools.loadFail));
        setToolsLoading(false);
      });

    return () => controller.abort();
  }, [
    debouncedQuery,
    selectedServerId,
    trustedOnly,
    searchLimit,
    toolsReloadToken,
    copy.tools.loadFail,
  ]);

  // ── 一键全量健康巡检 ──
  const handleProbeAll = useCallback(async () => {
    setProbingAll(true);
    try {
      const report = await mcpHealthApi.probeAll();
      if (!mountedRef.current) return;
      setLastProbeAll(report);
      setRows((prev) => {
        const existingMap = new Map(prev.map((r) => [r.serverId, r]));
        const seen = new Set<string>();
        const updatedLive = report.results.map((item) => {
          seen.add(item.serverId);
          return mergeProbeIntoRow(existingMap.get(item.serverId), item);
        });
        // 保留已停用服务器行（不参与 probe-all，但允许用户切换查看）
        const preservedDisabled = prev.filter(
          (r) => !r.enabled && !seen.has(r.serverId),
        );
        return [...updatedLive, ...preservedDisabled];
      });
      setToolsReloadToken((v) => v + 1);
      if (driftDrawerServerId) {
        setDriftDrawerNonce((v) => v + 1);
      }
      onProbed?.();

      if (report.total === 0) {
        message.info(copy.probeAllEmpty);
      } else if (
        report.unhealthy === 0 &&
        report.authRequiredCount === 0 &&
        report.driftedCount === 0
      ) {
        message.success(copy.probeAllSuccessAll(report.total));
      } else {
        message.warning(
          copy.probeAllSummaryWarn(
            report.healthy,
            report.unhealthy,
            report.authRequiredCount,
            report.driftedCount,
          ),
        );
      }
    } catch (err: unknown) {
      if (mountedRef.current) {
        showApiError(err, copy.probeAllFail);
      }
    } finally {
      if (mountedRef.current) {
        setProbingAll(false);
      }
    }
  }, [copy, driftDrawerServerId, onProbed]);

  // ── 单台服务器重探 ──
  const handleProbeSingle = useCallback(
    async (serverId: string) => {
      setProbingIds((prev) => {
        const next = new Set(prev);
        next.add(serverId);
        return next;
      });
      try {
        const res = await mcpHealthApi.probeServer(serverId);
        if (!mountedRef.current) return;
        setRows((prev) => {
          const exists = prev.some((item) => item.serverId === res.serverId);
          if (!exists) {
            return [mergeProbeIntoRow(undefined, res), ...prev];
          }
          return prev.map((item) =>
            item.serverId === res.serverId
              ? mergeProbeIntoRow(item, res)
              : item,
          );
        });
        setToolsReloadToken((v) => v + 1);
        if (driftDrawerServerId === serverId) {
          setDriftDrawerNonce((v) => v + 1);
        }
        onProbed?.();

        if (res.ok) {
          if (res.drift?.hasDrift) {
            message.warning(
              copy.probeSingleOkDrift(
                res.serverName,
                res.drift.added.length,
                res.drift.removed.length,
                res.drift.schemaChanged.length,
              ),
            );
          } else {
            message.success(
              copy.probeSingleOk(
                res.serverName,
                formatLatencyMs(res.latencyMs),
                res.toolCount,
              ),
            );
          }
        } else if (res.authRequired) {
          message.warning(copy.probeSingleAuthWarn(res.serverName));
        } else {
          message.error(
            copy.probeSingleFail(
              res.serverName,
              res.lastError ?? copy.probeSingleReqFail,
            ),
          );
        }
      } catch (err: unknown) {
        if (mountedRef.current) {
          showApiError(err, copy.probeSingleReqFail);
        }
      } finally {
        if (mountedRef.current) {
          setProbingIds((prev) => {
            if (!prev.has(serverId)) return prev;
            const next = new Set(prev);
            next.delete(serverId);
            return next;
          });
        }
      }
    },
    [copy, driftDrawerServerId, onProbed],
  );

  // ── 汇总统计（基于已启用服务器，与后端 probe-all 口径 100% 一致） ──
  const summary = useMemo(() => {
    const enabledRows = rows.filter((r) => r.enabled);
    const disabledCount = rows.length - enabledRows.length;
    let healthy = 0;
    let unhealthy = 0;
    let unprobed = 0;
    let authRequiredCount = 0;
    let driftedCount = 0;
    const authRequiredNames: string[] = [];
    let latestProbedAt: string | null = lastProbeAll?.probedAt ?? null;

    for (const row of enabledRows) {
      if (isRowHealthy(row)) {
        healthy += 1;
      } else if (isRowUnhealthy(row)) {
        unhealthy += 1;
      } else {
        unprobed += 1;
      }
      if (row.authRequired) {
        authRequiredCount += 1;
        authRequiredNames.push(row.serverName);
      }
      if (isRowDrifted(row)) {
        driftedCount += 1;
      }
      if (row.probedAt) {
        if (
          !latestProbedAt ||
          Date.parse(row.probedAt) > Date.parse(latestProbedAt)
        ) {
          latestProbedAt = row.probedAt;
        }
      }
    }

    return {
      total: enabledRows.length,
      disabledCount,
      healthy,
      unhealthy,
      unprobed,
      authRequiredCount,
      driftedCount,
      authRequiredNames,
      latestProbedAt,
      hasLiveProbe:
        lastProbeAll !== null || enabledRows.some((r) => r.fromLiveProbe),
    };
  }, [rows, lastProbeAll]);

  const filteredHealthRows = useMemo(() => {
    const base = showDisabled ? rows : rows.filter((r) => r.enabled);
    switch (healthFilter) {
      case 'healthy':
        return base.filter((r) => r.enabled && isRowHealthy(r));
      case 'unhealthy':
        return base.filter((r) => r.enabled && isRowUnhealthy(r));
      case 'authRequired':
        return base.filter((r) => r.enabled && r.authRequired);
      case 'drifted':
        return base.filter((r) => r.enabled && isRowDrifted(r));
      case 'all':
      default:
        return base;
    }
  }, [rows, showDisabled, healthFilter]);

  const toggleKpiFilter = useCallback((target: HealthFilterKey) => {
    setHealthFilter((prev) => (prev === target ? 'all' : target));
  }, []);

  const handleJumpToServerTools = useCallback((serverId: string) => {
    setSelectedServerId(serverId);
    toolsCardRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  }, []);

  const handleOpenServerPlayground = useCallback((row: HealthServerRow) => {
    setPlaygroundTarget({
      serverId: row.serverId,
      serverName: row.serverName,
      name: '',
      trustReadOnlyAnnotations: row.trustReadOnlyAnnotations,
      serverUrl: row.url ?? undefined,
      serverEnabled: row.enabled,
    });
  }, []);

  const handleOpenToolPlayground = useCallback(
    (item: McpCompactToolItem) => {
      const serverRow = rows.find((r) => r.serverId === item.serverId);
      setPlaygroundTarget({
        serverId: item.serverId,
        serverName: item.serverName,
        name: item.name,
        description: item.description,
        readOnlyHint: item.readOnlyHint,
        trustedReadOnly: item.trustedReadOnly,
        trustReadOnlyAnnotations: serverRow?.trustReadOnlyAnnotations,
        serverUrl: serverRow?.url ?? undefined,
        serverEnabled: serverRow?.enabled,
      });
    },
    [rows],
  );

  // ── 渐进式工具过滤后的列表与统计 ──
  const displayedTools = useMemo(() => {
    if (!trustedOnly) return toolsResult.items;
    return toolsResult.items.filter((item) => item.trustedReadOnly);
  }, [toolsResult.items, trustedOnly]);

  const untrustedReadOnlyHiddenCount = useMemo(() => {
    if (!trustedOnly) return 0;
    return toolsResult.items.filter(
      (item) => item.readOnlyHint && !item.trustedReadOnly,
    ).length;
  }, [toolsResult.items, trustedOnly]);

  const serverSelectOptions = useMemo(() => {
    const seen = new Map<string, { label: string; value: string }>();
    for (const row of rows) {
      if (!row.enabled) continue;
      seen.set(row.serverId, {
        value: row.serverId,
        label: `${row.serverName} (${row.toolCount})`,
      });
    }
    for (const item of toolsResult.items) {
      if (!seen.has(item.serverId)) {
        seen.set(item.serverId, {
          value: item.serverId,
          label: item.serverName,
        });
      }
    }
    return Array.from(seen.values());
  }, [rows, toolsResult.items]);

  const driftFallbackRow = useMemo(
    () =>
      driftDrawerServerId
        ? (rows.find((r) => r.serverId === driftDrawerServerId) ?? null)
        : null,
    [rows, driftDrawerServerId],
  );

  // ── 健康结果表列定义 ──
  const healthColumns: ColumnsType<HealthServerRow> = useMemo(
    () => [
      {
        title: copy.colHealth.server,
        key: 'server',
        width: 240,
        render: (_: unknown, row: HealthServerRow) => (
          <Space orientation="vertical" size={2} style={{ maxWidth: 230 }}>
            <Space size={6} wrap>
              <Text strong>{row.serverName}</Text>
              {!row.enabled && <Tag>{copy.disabledTag}</Tag>}
              {row.trustReadOnlyAnnotations && (
                <Tag
                  color="cyan"
                  icon={<SafetyCertificateOutlined />}
                  style={{ marginInlineEnd: 0 }}
                >
                  {copy.trustedServerTag}
                </Tag>
              )}
            </Space>
            {row.url && (
              <Text
                type="secondary"
                code
                ellipsis={{ tooltip: row.url }}
                style={{ fontSize: 11, maxWidth: 224, display: 'inline-block' }}
              >
                {row.url}
              </Text>
            )}
          </Space>
        ),
      },
      {
        title: copy.colHealth.status,
        key: 'status',
        width: 170,
        render: (_: unknown, row: HealthServerRow) => {
          const healthy = isRowHealthy(row);
          const unhealthy = isRowUnhealthy(row);
          return (
            <Space orientation="vertical" size={4}>
              {healthy ? (
                <Tag color="success" icon={<CheckCircleOutlined />}>
                  {copy.statusHealthy}
                </Tag>
              ) : unhealthy ? (
                <Tag color="error" icon={<CloseCircleOutlined />}>
                  {copy.statusUnhealthy}
                </Tag>
              ) : (
                <Tag color={row.status === 'connecting' ? 'processing' : 'default'}>
                  {copy.statusLabel[row.status]}
                </Tag>
              )}
              {row.authRequired && (
                <Tooltip title={copy.authRequiredTooltip}>
                  <Tag color="volcano" icon={<KeyOutlined />}>
                    {copy.authRequiredTag}
                  </Tag>
                </Tooltip>
              )}
            </Space>
          );
        },
      },
      {
        title: copy.colHealth.latencyAndTime,
        key: 'latency',
        width: 175,
        render: (_: unknown, row: HealthServerRow) => {
          const latencyColor =
            row.latencyMs === null
              ? undefined
              : row.latencyMs >= 2000
                ? token.colorError
                : row.latencyMs >= 800
                  ? token.colorWarning
                  : token.colorSuccess;
          return (
            <Space orientation="vertical" size={2}>
              {row.latencyMs !== null ? (
                <Text
                  strong
                  style={{
                    fontFamily: 'monospace',
                    fontSize: 12,
                    color: latencyColor,
                  }}
                >
                  {formatLatencyMs(row.latencyMs)}
                </Text>
              ) : (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  —
                </Text>
              )}
              {row.probedAt ? (
                <Tooltip title={formatRelativeTime(row.probedAt)}>
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    {formatDateTime(row.probedAt)}
                  </Text>
                </Tooltip>
              ) : (
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {copy.neverChecked}
                </Text>
              )}
            </Space>
          );
        },
      },
      {
        title: copy.colHealth.toolCount,
        dataIndex: 'toolCount',
        key: 'toolCount',
        width: 84,
        align: 'center',
        render: (count: number) => <Badge count={count} showZero color={token.colorPrimary} />,
      },
      {
        title: copy.colHealth.drift,
        key: 'drift',
        width: 210,
        render: (_: unknown, row: HealthServerRow) => {
          if (!row.drift) {
            return (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.driftNotProbed}
              </Text>
            );
          }
          if (!row.drift.hasDrift) {
            return (
              <Tag color="default" icon={<CheckCircleOutlined />}>
                {copy.driftNone}
              </Tag>
            );
          }
          const { added, removed, schemaChanged } = row.drift;
          return (
            <Tooltip title={copy.driftClickTooltip}>
              <div
                role="button"
                tabIndex={0}
                onClick={() => setDriftDrawerServerId(row.serverId)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setDriftDrawerServerId(row.serverId);
                  }
                }}
                style={{ cursor: 'pointer', display: 'inline-block' }}
              >
                <Space size={4} wrap>
                  {row.ok === false && (
                    <Tag color="default" style={{ marginInlineEnd: 0 }}>
                      {copy.driftPriorLabel}
                    </Tag>
                  )}
                  {added.length > 0 && (
                    <Tag color="success" style={{ marginInlineEnd: 0 }}>
                      +{added.length}
                    </Tag>
                  )}
                  {removed.length > 0 && (
                    <Tag color="error" style={{ marginInlineEnd: 0 }}>
                      -{removed.length}
                    </Tag>
                  )}
                  {schemaChanged.length > 0 && (
                    <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                      ~{schemaChanged.length}
                    </Tag>
                  )}
                </Space>
              </div>
            </Tooltip>
          );
        },
      },
      {
        title: copy.colHealth.lastError,
        dataIndex: 'lastError',
        key: 'lastError',
        width: 210,
        render: (err: string | null) =>
          err ? (
            <Tooltip title={err}>
              <Text
                type="danger"
                ellipsis
                style={{ maxWidth: 196, display: 'inline-block', fontSize: 12 }}
              >
                {err}
              </Text>
            </Tooltip>
          ) : (
            <Text type="secondary">—</Text>
          ),
      },
      {
        title: copy.colHealth.actions,
        key: 'actions',
        width: 315,
        fixed: 'right',
        render: (_: unknown, row: HealthServerRow) => {
          const isProbing = probingIds.has(row.serverId);
          return (
            <Space size={4} wrap>
              <Tooltip title={copy.actionPlaygroundTooltip}>
                <Button
                  size="small"
                  type="link"
                  icon={<ExperimentOutlined />}
                  data-testid={`mcp-health-playground-btn-${row.serverId}`}
                  onClick={() => handleOpenServerPlayground(row)}
                >
                  {copy.actionPlayground}
                </Button>
              </Tooltip>
              <Button
                size="small"
                icon={<SyncOutlined />}
                loading={isProbing}
                disabled={probingAll}
                data-testid={`mcp-probe-server-${row.serverId}`}
                onClick={() => void handleProbeSingle(row.serverId)}
              >
                {copy.actionProbe}
              </Button>
              <Button
                size="small"
                type={row.drift?.hasDrift ? 'primary' : 'default'}
                ghost={row.drift?.hasDrift === true}
                icon={<DiffOutlined />}
                data-testid={`mcp-drift-btn-${row.serverId}`}
                onClick={() => setDriftDrawerServerId(row.serverId)}
              >
                {copy.actionDriftDiff}
              </Button>
              {row.enabled && (
                <Tooltip title={copy.tools.filterByServerTooltip}>
                  <Button
                    size="small"
                    type="text"
                    icon={<ToolOutlined />}
                    onClick={() => handleJumpToServerTools(row.serverId)}
                  >
                    {copy.actionFilterTools}
                  </Button>
                </Tooltip>
              )}
            </Space>
          );
        },
      },
    ],
    [
      copy,
      token.colorError,
      token.colorWarning,
      token.colorSuccess,
      token.colorPrimary,
      probingIds,
      probingAll,
      handleOpenServerPlayground,
      handleProbeSingle,
      handleJumpToServerTools,
    ],
  );

  // ── 渐进式工具检索表列定义 ──
  const toolColumns: ColumnsType<McpCompactToolItem> = useMemo(
    () => [
      {
        title: copy.tools.colToolName,
        dataIndex: 'name',
        key: 'name',
        width: 230,
        render: (name: string) => (
          <Text code strong copyable={{ text: name }}>
            {name}
          </Text>
        ),
      },
      {
        title: copy.tools.colServer,
        dataIndex: 'serverName',
        key: 'serverName',
        width: 170,
        render: (serverName: string, row: McpCompactToolItem) => (
          <Tooltip title={copy.tools.filterByServerTooltip}>
            <Tag
              icon={<CloudServerOutlined />}
              color={selectedServerId === row.serverId ? 'blue' : 'default'}
              style={{ cursor: 'pointer', marginInlineEnd: 0 }}
              onClick={() =>
                setSelectedServerId((prev) =>
                  prev === row.serverId ? undefined : row.serverId,
                )
              }
            >
              {serverName}
            </Tag>
          </Tooltip>
        ),
      },
      {
        title: copy.tools.colDescription,
        dataIndex: 'description',
        key: 'description',
        render: (desc: string | null) =>
          desc ? (
            <Text
              ellipsis={{ tooltip: desc }}
              style={{ maxWidth: 460, display: 'inline-block' }}
            >
              {desc}
            </Text>
          ) : (
            <Text type="secondary">—</Text>
          ),
      },
      {
        title: copy.tools.colReadOnlyHint,
        dataIndex: 'readOnlyHint',
        key: 'readOnlyHint',
        width: 140,
        render: (readOnlyHint: boolean) =>
          readOnlyHint ? (
            <Tag color="cyan" icon={<EyeOutlined />}>
              {copy.tools.readOnlyHintTrue}
            </Tag>
          ) : (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.tools.readOnlyHintFalse}
            </Text>
          ),
      },
      {
        title: copy.tools.colTrustedReadOnly,
        dataIndex: 'trustedReadOnly',
        key: 'trustedReadOnly',
        width: 185,
        render: (trustedReadOnly: boolean, row: McpCompactToolItem) => {
          if (trustedReadOnly) {
            return (
              <Tooltip title={copy.tools.trustedExemptTooltip}>
                <Tag color="success" icon={<SafetyCertificateOutlined />}>
                  {copy.tools.trustedExemptBadge}
                </Tag>
              </Tooltip>
            );
          }
          if (row.readOnlyHint) {
            return (
              <Tooltip title={copy.tools.untrustedHintTooltip}>
                <Tag color="warning" icon={<ExclamationCircleOutlined />}>
                  {copy.tools.untrustedHintBadge}
                </Tag>
              </Tooltip>
            );
          }
          return (
            <Tooltip title={copy.tools.standardApprovalTooltip}>
              <Tag color="default">{copy.tools.standardApprovalBadge}</Tag>
            </Tooltip>
          );
        },
      },
      {
        title: copy.tools.colActions,
        key: 'actions',
        width: 132,
        fixed: 'right',
        render: (_: unknown, row: McpCompactToolItem) => (
          <Tooltip title={copy.tools.actionPlaygroundTooltip}>
            <Button
              size="small"
              type="link"
              icon={<ExperimentOutlined />}
              data-testid={`mcp-catalog-playground-btn-${row.serverId}-${row.name}`}
              onClick={() => handleOpenToolPlayground(row)}
            >
              {copy.tools.actionPlayground}
            </Button>
          </Tooltip>
        ),
      },
    ],
    [copy, selectedServerId, handleOpenToolPlayground],
  );

  const hasToolFilters = Boolean(
    searchInput.trim() || selectedServerId || trustedOnly,
  );

  const kpiCards: Array<{
    key: HealthFilterKey;
    label: string;
    value: number;
    hint: string;
    color: string;
    activeBg: string;
    activeBorder: string;
    icon: React.ReactNode;
  }> = [
    {
      key: 'healthy',
      label: copy.kpi.healthy,
      value: summary.healthy,
      hint: copy.kpi.enabledHint(summary.total, summary.unprobed),
      color: token.colorSuccess,
      activeBg: token.colorSuccessBg,
      activeBorder: token.colorSuccessBorder,
      icon: <CheckCircleOutlined style={{ color: token.colorSuccess }} />,
    },
    {
      key: 'unhealthy',
      label: copy.kpi.unhealthy,
      value: summary.unhealthy,
      hint: copy.kpi.unhealthyHint,
      color: summary.unhealthy > 0 ? token.colorError : token.colorTextSecondary,
      activeBg: token.colorErrorBg,
      activeBorder: token.colorErrorBorder,
      icon: (
        <CloseCircleOutlined
          style={{
            color:
              summary.unhealthy > 0
                ? token.colorError
                : token.colorTextSecondary,
          }}
        />
      ),
    },
    {
      key: 'authRequired',
      label: copy.kpi.authRequired,
      value: summary.authRequiredCount,
      hint: copy.kpi.authRequiredHint,
      color:
        summary.authRequiredCount > 0
          ? token.colorError
          : token.colorTextSecondary,
      activeBg: token.colorWarningBg,
      activeBorder: token.colorWarningBorder,
      icon: (
        <KeyOutlined
          style={{
            color:
              summary.authRequiredCount > 0
                ? token.colorError
                : token.colorTextSecondary,
          }}
        />
      ),
    },
    {
      key: 'drifted',
      label: copy.kpi.drifted,
      value: summary.driftedCount,
      hint: copy.kpi.driftedHint,
      color:
        summary.driftedCount > 0
          ? token.colorWarningText
          : token.colorTextSecondary,
      activeBg: token.colorWarningBg,
      activeBorder: token.colorWarningBorder,
      icon: (
        <DiffOutlined
          style={{
            color:
              summary.driftedCount > 0
                ? token.colorWarning
                : token.colorTextSecondary,
          }}
        />
      ),
    },
  ];

  return (
    <Space
      orientation="vertical"
      size={token.paddingMD}
      style={{ width: '100%' }}
      data-testid="mcp-health-and-tools-panel"
    >
      {/* ──────────── 上部：入站 MCP 生产探活与工具漂移监控 ──────────── */}
      <Card
        size="small"
        data-testid="mcp-health-monitor-card"
        title={
          <Space orientation="vertical" size={2} style={{ paddingBlock: 4 }}>
            <Space size={8} wrap>
              <Text strong style={{ fontSize: token.fontSizeLG }}>
                {copy.healthTitle}
              </Text>
              <Tag color={summary.hasLiveProbe ? 'blue' : 'default'}>
                {summary.hasLiveProbe
                  ? copy.liveProbeBadge
                  : copy.cachedSnapshotBadge}
              </Tag>
              {summary.latestProbedAt && (
                <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
                  {copy.lastCheckedLabel}:{' '}
                  {formatDateTime(summary.latestProbedAt)}
                </Text>
              )}
            </Space>
            <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
              {copy.healthSubtitle}
            </Text>
          </Space>
        }
        extra={
          <Space size={8} wrap>
            <Button
              icon={<ReloadOutlined />}
              loading={serversLoading}
              disabled={probingAll}
              onClick={() => {
                setServersReloadToken((v) => v + 1);
                setToolsReloadToken((v) => v + 1);
              }}
            >
              {copy.refreshSnapshot}
            </Button>
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              loading={probingAll}
              data-testid="mcp-probe-all-btn"
              onClick={() => void handleProbeAll()}
            >
              {probingAll ? copy.probingAllBtn : copy.probeAllBtn}
            </Button>
          </Space>
        }
      >
        <Space orientation="vertical" size={14} style={{ width: '100%' }}>
          {/* 4 项汇总 KPI（点击可快捷筛选） */}
          <Row gutter={[12, 12]}>
            {kpiCards.map((card) => {
              const active = healthFilter === card.key;
              return (
                <Col key={card.key} xs={24} sm={12} lg={6}>
                  <Tooltip title={copy.kpi.clickFilterHint}>
                    <Card
                      size="small"
                      hoverable
                      data-testid={`mcp-health-kpi-${card.key}`}
                      onClick={() => toggleKpiFilter(card.key)}
                      style={{
                        height: '100%',
                        cursor: 'pointer',
                        background: active
                          ? card.activeBg
                          : token.colorBgContainer,
                        borderColor: active
                          ? card.activeBorder
                          : token.colorBorderSecondary,
                      }}
                    >
                      <Statistic
                        title={
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {card.label}
                          </Text>
                        }
                        value={card.value}
                        prefix={card.icon}
                        styles={{
                          content: {
                            color: card.color,
                            fontSize: token.fontSizeHeading3,
                          },
                        }}
                      />
                      <Text
                        type="secondary"
                        style={{
                          display: 'block',
                          marginTop: 4,
                          fontSize: 11,
                        }}
                      >
                        {card.hint}
                      </Text>
                    </Card>
                  </Tooltip>
                </Col>
              );
            })}
          </Row>

          {/* 401/403 鉴权告警提示条 */}
          {summary.authRequiredCount > 0 && (
            <Alert
              type="error"
              showIcon
              icon={<KeyOutlined />}
              title={copy.authBannerTitle(summary.authRequiredCount)}
              description={copy.authBannerDesc(
                summary.authRequiredNames.join(isEn ? ', ' : '\u3001'),
              )}
            />
          )}

          {/* 工具漂移提醒条 */}
          {summary.driftedCount > 0 && (
            <Alert
              type="warning"
              showIcon
              icon={<DiffOutlined />}
              title={copy.driftBannerTitle(summary.driftedCount)}
              description={copy.driftBannerDesc}
            />
          )}

          {serversError && (
            <Alert
              type="error"
              showIcon
              title={copy.loadServersFail}
              description={serversError}
              action={
                <Button
                  size="small"
                  onClick={() => setServersReloadToken((v) => v + 1)}
                >
                  {copy.retry}
                </Button>
              }
            />
          )}

          {/* 筛选工具栏 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 12,
            }}
          >
            <Space size={8} wrap>
              <FilterOutlined style={{ color: token.colorTextSecondary }} />
              <Segmented<HealthFilterKey>
                size="small"
                value={healthFilter}
                onChange={setHealthFilter}
                options={[
                  {
                    value: 'all',
                    label: `${copy.filter.all} (${
                      showDisabled ? rows.length : summary.total
                    })`,
                  },
                  {
                    value: 'healthy',
                    label: `${copy.filter.healthy} (${summary.healthy})`,
                  },
                  {
                    value: 'unhealthy',
                    label: `${copy.filter.unhealthy} (${summary.unhealthy})`,
                  },
                  {
                    value: 'authRequired',
                    label: `${copy.filter.authRequired} (${summary.authRequiredCount})`,
                  },
                  {
                    value: 'drifted',
                    label: `${copy.filter.drifted} (${summary.driftedCount})`,
                  },
                ]}
              />
            </Space>

            {summary.disabledCount > 0 && (
              <Space size={6}>
                <Switch
                  size="small"
                  checked={showDisabled}
                  onChange={setShowDisabled}
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {copy.filter.showDisabled} ({summary.disabledCount})
                </Text>
              </Space>
            )}
          </div>

          {/* 逐服务器探活结果表 */}
          <Table<HealthServerRow>
            rowKey="serverId"
            size="small"
            loading={serversLoading || probingAll}
            dataSource={filteredHealthRows}
            columns={healthColumns}
            scroll={{ x: 1200 }}
            pagination={{
              pageSize: 10,
              hideOnSinglePage: true,
              showSizeChanger: true,
            }}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    healthFilter === 'all'
                      ? copy.healthEmptyAll
                      : copy.healthEmptyFiltered
                  }
                >
                  {healthFilter !== 'all' && (
                    <Button
                      size="small"
                      onClick={() => setHealthFilter('all')}
                    >
                      {copy.resetFilter}
                    </Button>
                  )}
                </Empty>
              ),
            }}
          />
        </Space>
      </Card>

      {/* ──────────── 下部：跨 MCP 渐进式工具检索器 ──────────── */}
      <div ref={toolsCardRef}>
        <Card
          size="small"
          data-testid="mcp-progressive-tool-search-card"
          title={
            <Space orientation="vertical" size={2} style={{ paddingBlock: 4 }}>
              <Space size={8} wrap>
                <ToolOutlined style={{ color: token.colorPrimary }} />
                <Text strong style={{ fontSize: token.fontSizeLG }}>
                  {copy.tools.title}
                </Text>
                <Tag color="blue">
                  {copy.tools.matchedSummary(
                    displayedTools.length,
                    trustedOnly ? displayedTools.length : toolsResult.total,
                  )}
                </Tag>
              </Space>
              <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
                {copy.tools.subtitle}
              </Text>
            </Space>
          }
        >
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            {/* 搜索、服务器筛选与「仅看可信只读工具」开关 */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 10,
              }}
            >
              <Space size={8} wrap style={{ flex: 1, minWidth: 260 }}>
                <Input
                  allowClear
                  prefix={
                    <SearchOutlined style={{ color: token.colorTextTertiary }} />
                  }
                  placeholder={copy.tools.searchPlaceholder}
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  onPressEnter={() => setDebouncedQuery(searchInput.trim())}
                  style={{ width: 320, maxWidth: '100%' }}
                  data-testid="mcp-tool-search-input"
                />
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder={copy.tools.serverFilterPlaceholder}
                  value={selectedServerId}
                  onChange={(val) => setSelectedServerId(val)}
                  options={serverSelectOptions}
                  style={{ width: 220 }}
                  data-testid="mcp-tool-server-filter"
                />
                <Tooltip title={copy.tools.trustedSwitchTooltip}>
                  <Space
                    size={6}
                    style={{
                      padding: '4px 10px',
                      borderRadius: token.borderRadius,
                      border: `1px solid ${
                        trustedOnly
                          ? token.colorSuccessBorder
                          : token.colorBorderSecondary
                      }`,
                      background: trustedOnly
                        ? token.colorSuccessBg
                        : token.colorFillQuaternary,
                    }}
                  >
                    <SafetyCertificateOutlined
                      style={{
                        color: trustedOnly
                          ? token.colorSuccess
                          : token.colorTextSecondary,
                      }}
                    />
                    <Text style={{ fontSize: 12 }}>
                      {copy.tools.trustedSwitchLabel}
                    </Text>
                    <Switch
                      size="small"
                      checked={trustedOnly}
                      onChange={setTrustedOnly}
                      data-testid="mcp-tool-trusted-only-switch"
                    />
                  </Space>
                </Tooltip>
              </Space>

              <Space size={8} wrap>
                <Select<number>
                  size="small"
                  value={searchLimit}
                  disabled={trustedOnly}
                  onChange={setSearchLimit}
                  style={{ width: 112 }}
                  options={[
                    { value: 20, label: copy.tools.limitLabel(20) },
                    { value: 50, label: copy.tools.limitLabel(50) },
                    {
                      value: MCP_TOOL_SEARCH_MAX_LIMIT,
                      label: copy.tools.limitLabel(MCP_TOOL_SEARCH_MAX_LIMIT),
                    },
                  ]}
                />
                {hasToolFilters && (
                  <Button
                    size="small"
                    onClick={() => {
                      setSearchInput('');
                      setDebouncedQuery('');
                      setSelectedServerId(undefined);
                      setTrustedOnly(false);
                    }}
                  >
                    {copy.tools.resetBtn}
                  </Button>
                )}
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  loading={toolsLoading}
                  onClick={() => setToolsReloadToken((v) => v + 1)}
                >
                  {copy.tools.refreshBtn}
                </Button>
              </Space>
            </div>

            {/* 未开启信任策略的 readOnlyHint 过滤提示 */}
            {trustedOnly && untrustedReadOnlyHiddenCount > 0 && (
              <Alert
                type="info"
                showIcon
                title={copy.tools.untrustedFilteredHint(
                  untrustedReadOnlyHiddenCount,
                )}
                action={
                  <Button
                    size="small"
                    type="link"
                    onClick={() => setTrustedOnly(false)}
                  >
                    {copy.tools.showAllReadOnlyLink}
                  </Button>
                }
              />
            )}

            {/* 渐进式检索截断提示条 */}
            {toolsResult.truncated && (
              <Alert
                type="warning"
                showIcon
                title={copy.tools.truncatedAlert(
                  toolsResult.items.length,
                  toolsResult.total,
                )}
                action={
                  !trustedOnly && searchLimit < MCP_TOOL_SEARCH_MAX_LIMIT ? (
                    <Button
                      size="small"
                      onClick={() =>
                        setSearchLimit(
                          searchLimit < 50 ? 50 : MCP_TOOL_SEARCH_MAX_LIMIT,
                        )
                      }
                    >
                      {copy.tools.expandLimitBtn(
                        searchLimit < 50 ? 50 : MCP_TOOL_SEARCH_MAX_LIMIT,
                      )}
                    </Button>
                  ) : undefined
                }
              />
            )}

            {toolsError && (
              <Alert
                type="error"
                showIcon
                title={copy.tools.loadFail}
                description={toolsError}
                action={
                  <Button
                    size="small"
                    onClick={() => setToolsReloadToken((v) => v + 1)}
                  >
                    {copy.retry}
                  </Button>
                }
              />
            )}

            {/* 紧凑工具检索结果表 */}
            <Table<McpCompactToolItem>
              rowKey={(record) => `${record.serverId}:${record.name}`}
              size="small"
              loading={toolsLoading}
              dataSource={displayedTools}
              columns={toolColumns}
              scroll={{ x: 1090 }}
              pagination={{
                pageSize: 10,
                showSizeChanger: true,
                pageSizeOptions: [10, 20, 50],
              }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={
                      hasToolFilters
                        ? copy.tools.emptyMatched
                        : copy.tools.emptyNoCache
                    }
                  >
                    {hasToolFilters && (
                      <Button
                        size="small"
                        onClick={() => {
                          setSearchInput('');
                          setDebouncedQuery('');
                          setSelectedServerId(undefined);
                          setTrustedOnly(false);
                        }}
                      >
                        {copy.tools.resetBtn}
                      </Button>
                    )}
                  </Empty>
                ),
              }}
            />
          </Space>
        </Card>
      </div>

      {/* ──────────── 工具漂移 Diff 抽屉 ──────────── */}
      <DriftDiffDrawer
        serverId={driftDrawerServerId}
        fallbackRow={driftFallbackRow}
        probing={
          driftDrawerServerId !== null && probingIds.has(driftDrawerServerId)
        }
        copy={copy}
        onClose={() => setDriftDrawerServerId(null)}
        onReprobe={handleProbeSingle}
        refreshNonce={driftDrawerNonce}
      />

      {/* ──────────── MCP 工具 Schema 检查与实时调试抽屉 ──────────── */}
      <McpToolPlaygroundDrawer
        target={playgroundTarget}
        onClose={() => setPlaygroundTarget(null)}
      />
    </Space>
  );
}

export default McpHealthAndToolsPanel;
