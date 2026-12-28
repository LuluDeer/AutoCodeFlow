// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2240 > 900、SessionProfilerAndGroundingDrawer@L614 函数体 1753 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 58 Workbench Drawer:
 *   1. Execution Flamegraph & Tool Bottlenecks (BE-10: GET /agent/session-profiler/:sessionId*)
 *   2. RAG Citation & Grounding Faithfulness Verifier (BE-9: POST /kb-retrieval/grounding/verify)
 *
 * Zero third-party chart dependencies (pure lightweight SVG waterfall, dual-axis token/cache
 * sparkline, and radial faithfulness gauge), bilingual ZH/EN copy, light/dark AA `--acf-*`
 * tokens, `useRaceGuard` + `AbortController`, and synchronous state reset on `sessionId` change.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  Select,
  Space,
  Spin,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import {
  BarChartOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  FileMarkdownOutlined,
  FireOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import {
  downloadProfilerMarkdownFile,
  exportSessionProfileReport,
  fetchSessionProfile,
  verifyGroundingFaithfulness,
} from '../../api/sessionProfiler';
import { useIsMobile } from '../../hooks/useIsMobile';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  GROUNDING_MAX_INLINE_SOURCES,
  GROUNDING_MAX_KB_DOC_IDS,
  GROUNDING_MAX_REPLY_CHARS,
  GROUNDING_STARTER_SAMPLE_EN,
  GROUNDING_STARTER_SAMPLE_ZH,
  SESSION_PROFILER_SPAN_LANES,
  computeFlamegraphLayout,
  computeGaugeArc,
  computeTokenCurveGeometry,
  formatCompactTokens,
  formatCostMicroUsd,
  formatDurationMs,
  parseKbDocIdList,
  shortSha256,
  type ConfidentialityAlertKind,
  type GroundingClaimStatus,
  type GroundingInlineSourceDraft,
  type GroundingSensitivity,
  type GroundingVerdict,
  type SessionProfileExportResponseDto,
  type SessionProfileResponseDto,
  type SessionProfilerAndGroundingDrawerProps,
  type SessionProfilerHintSeverity,
  type SessionProfilerSpanDto,
  type SessionProfilerSpanLane,
  type SessionProfilerTabKey,
  type VerifyGroundingResponse,
} from './sessionProfilerTypes';
import './session-profiler-grounding.css';

const { Text } = Typography;

type LaneFilter = 'all' | SessionProfilerSpanLane;
type ClaimFilter = 'all' | GroundingClaimStatus;

interface DrawerCopy {
  title: string;
  subtitle: string;
  readOnlyBadge: string;
  closeBtn: string;
  copySuccess: string;
  copyFailed: string;
  downloadSuccess: (filename: string) => string;
  downloadFailed: string;
  requestErrorFallback: string;
  listSep: string;
  tabs: {
    flamegraph: string;
    grounding: string;
  };
  profiler: {
    noSessionTitle: string;
    noSessionDesc: string;
    loadingLabel: string;
    refreshBtn: string;
    retryBtn: string;
    exportBtn: string;
    exportingLabel: string;
    degradedTitle: string;
    degradedDesc: (sources: string) => string;
    kpiTotalDuration: string;
    kpiSpans: string;
    kpiTokens: string;
    kpiCacheHit: string;
    kpiCost: string;
    kpiTopTool: string;
    kpiTurnsTools: (turns: number, tools: number) => string;
    kpiTokensSub: (inTok: string, outTok: string) => string;
    kpiCacheSub: (cached: string) => string;
    kpiTopToolShare: (pct: string) => string;
    kpiNoTool: string;
    flamegraphTitle: string;
    flamegraphAria: string;
    flamegraphEmpty: string;
    filterAll: string;
    laneLabels: Record<SessionProfilerSpanLane, string>;
    inspectorTitle: string;
    inspectorHint: string;
    inspectorOffset: string;
    inspectorDuration: string;
    inspectorShare: string;
    inspectorTokens: string;
    inspectorCacheRead: string;
    inspectorCost: string;
    inspectorModel: string;
    inspectorStatus: string;
    inspectorError: string;
    bottleneckTitle: string;
    bottleneckEmpty: string;
    colTool: string;
    colTier: string;
    colCalls: string;
    colErrors: string;
    colP95: string;
    colAvgMax: string;
    colShare: string;
    curveTitle: string;
    curveAria: string;
    curveEmpty: string;
    curveLegendTokens: string;
    curveLegendCache: string;
    curvePointSummary: (step: number, cumIn: string, turnIn: string, cachePct: string) => string;
    hintsTitle: string;
    hintsEmpty: string;
    hintRecPrefix: string;
    severityLabels: Record<SessionProfilerHintSeverity, string>;
    shaLabel: string;
    markdownShaLabel: string;
    copyShaBtn: string;
    generatedAtLabel: string;
    exportedAtLabel: string;
    exportResultTitle: string;
    copyMarkdownBtn: string;
    downloadMdBtn: string;
  };
  grounding: {
    inputTitle: string;
    replyLabel: string;
    replyPlaceholder: string;
    emptyReplyError: string;
    loadStarterBtn: string;
    useLatestReplyBtn: string;
    sourcesTitle: string;
    addSourceBtn: string;
    sourceTitlePlaceholder: (index: number) => string;
    sourceContentPlaceholder: string;
    removeSourceAria: string;
    sensitivityLabels: Record<GroundingSensitivity, string>;
    kbDocsLabel: string;
    kbDocsPlaceholder: string;
    kbDocsValidCount: (count: number) => string;
    kbDocsInvalidWarn: (bad: string) => string;
    kbDocsTruncatedWarn: (limit: number) => string;
    verifyBtn: string;
    verifyingLabel: string;
    scoreCardTitle: string;
    gaugeAria: (score: number) => string;
    faithfulnessLabel: string;
    coverageLabel: string;
    claimsSummaryLabel: (cited: number, total: number) => string;
    skippedKbNotice: (count: number) => string;
    maskedSourceNotice: (count: number) => string;
    verifiedAtLabel: string;
    verdictLabels: Record<GroundingVerdict, string>;
    alertsTitle: string;
    alertKindLabels: Record<ConfidentialityAlertKind, string>;
    alertClaimPrefix: (idx: number) => string;
    alertSourcePrefix: (idx: number, title: string) => string;
    alertMatchedLen: (len: number) => string;
    claimsTitle: string;
    claimsEmpty: string;
    filterAll: string;
    claimStatusLabels: Record<GroundingClaimStatus, string>;
    claimOrdinal: (idx: number) => string;
    overlapLabel: (pct: number) => string;
    brokenCitationTag: (idx: number) => string;
    validCitationTag: (idx: number) => string;
    numericMismatchBadge: string;
    matchedTermsLabel: string;
    suggestedMatchesLabel: string;
    maskedBadge: string;
    resolvedSourcesTitle: string;
    citedByCountLabel: (count: number) => string;
    originInline: string;
    originKbDoc: string;
  };
}

const ZH_COPY: DrawerCopy = {
  title: '会话性能剖析与 RAG 依据核验',
  subtitle: '零依赖火焰图、工具瓶颈排行、Token 缓存曲线与逐声明幻觉审计',
  readOnlyBadge: '只读诊断 · 零副作用',
  closeBtn: '关闭',
  copySuccess: '已复制到剪贴板',
  copyFailed: '复制失败，请检查剪贴板权限',
  downloadSuccess: (filename) => `已下载 ${filename}`,
  downloadFailed: '当前环境不支持直接下载文件',
  requestErrorFallback: '请求失败，请稍后重试',
  listSep: '、',
  tabs: {
    flamegraph: '执行火焰图与瓶颈',
    grounding: 'RAG 引用与忠实度核验',
  },
  profiler: {
    noSessionTitle: '尚未选择会话',
    noSessionDesc: '请先在工作台打开一个会话，即可查看执行时间线火焰图、工具瓶颈与 Token 曲线。',
    loadingLabel: '正在剖析会话执行轨迹…',
    refreshBtn: '刷新剖析',
    retryBtn: '重试加载',
    exportBtn: '导出 Markdown 报告',
    exportingLabel: '生成报告中…',
    degradedTitle: '部分遥测数据源已降级',
    degradedDesc: (sources) => `以下数据源暂不可用，其余指标已按容错口径展示：${sources}`,
    kpiTotalDuration: '总耗时',
    kpiSpans: '追踪跨度',
    kpiTokens: '输入 / 输出 Token',
    kpiCacheHit: '提示词缓存命中率',
    kpiCost: '估算成本',
    kpiTopTool: '首要瓶颈工具',
    kpiTurnsTools: (turns, tools) => `${turns} 轮 LLM · ${tools} 次工具`,
    kpiTokensSub: (inTok, outTok) => `入 ${inTok} / 出 ${outTok}`,
    kpiCacheSub: (cached) => `缓存命中 ${cached}`,
    kpiTopToolShare: (pct) => `占工具耗时 ${pct}%`,
    kpiNoTool: '无工具调用',
    flamegraphTitle: '执行时间线瀑布图',
    flamegraphAria: '会话执行时间线火焰图',
    flamegraphEmpty: '当前会话暂无可绘制的执行跨度',
    filterAll: '全部通道',
    laneLabels: {
      llm_turn: 'LLM 轮次',
      tool_call: '工具调用',
      approval_wait: '审批等待',
      retry_gap: '重试间隔',
    },
    inspectorTitle: '跨度检视器',
    inspectorHint: '悬停、点击或键盘聚焦任意条带以查看详细指标',
    inspectorOffset: '起始偏移',
    inspectorDuration: '持续时长',
    inspectorShare: '总耗时占比',
    inspectorTokens: 'Token (入/出)',
    inspectorCacheRead: '缓存读取',
    inspectorCost: '单步成本',
    inspectorModel: '模型 / 通道',
    inspectorStatus: '状态',
    inspectorError: '错误摘要',
    bottleneckTitle: '工具瓶颈排行榜',
    bottleneckEmpty: '本会话没有工具调用瓶颈记录',
    colTool: '工具名',
    colTier: '权限级',
    colCalls: '调用数',
    colErrors: '失败数',
    colP95: 'P95 耗时',
    colAvgMax: '均值 / 峰值',
    colShare: '工具耗时占比',
    curveTitle: '逐轮 Token 增长与提示词缓存命中曲线',
    curveAria: '逐轮 Token 累计增长与缓存命中率曲线',
    curveEmpty: '暂无逐轮 Token 曲线数据',
    curveLegendTokens: '累计输入 Token',
    curveLegendCache: '缓存命中率 (%)',
    curvePointSummary: (step, cumIn, turnIn, cachePct) =>
      `第 ${step} 步 · 累计入参 ${cumIn}（本轮 ${turnIn}）· 缓存命中 ${cachePct}%`,
    hintsTitle: '确定性优化建议',
    hintsEmpty: '未发现显著延迟、重试或上下文膨胀异常',
    hintRecPrefix: '建议操作：',
    severityLabels: {
      info: '提示',
      warn: '注意',
      critical: '严重',
    },
    shaLabel: 'profileSha256',
    markdownShaLabel: 'markdownSha256',
    copyShaBtn: '复制 SHA',
    generatedAtLabel: '生成时间',
    exportedAtLabel: '导出时间',
    exportResultTitle: 'Markdown 剖析报告已就绪',
    copyMarkdownBtn: '复制 Markdown',
    downloadMdBtn: '下载 .md',
  },
  grounding: {
    inputTitle: '待核验回复与参考依据',
    replyLabel: '模型回复正文（支持 [1] [2] 内联引用）',
    replyPlaceholder: '粘贴或编辑需要核验的回复文本…',
    emptyReplyError: '请输入需要核验的回复内容',
    loadStarterBtn: '载入示例',
    useLatestReplyBtn: '填入最新回复',
    sourcesTitle: '内联依据片段（按序编号 [1]..[N]）',
    addSourceBtn: '添加依据',
    sourceTitlePlaceholder: (idx) => `依据标题 #${idx}（可选）`,
    sourceContentPlaceholder: '粘贴原始文档摘录或检索片段…',
    removeSourceAria: '移除此依据',
    sensitivityLabels: {
      public: '公开',
      internal: '内部',
      confidential: '机密',
    },
    kbDocsLabel: '知识库文档 UUID（可选，逗号或换行分隔，最多 20 条）',
    kbDocsPlaceholder: '例如：550e8400-e29b-41d4-a716-446655440000',
    kbDocsValidCount: (count) => `已解析 ${count} 个有效 KB 文档 ID`,
    kbDocsInvalidWarn: (bad) => `以下条目不是有效 UUID 格式，将被忽略：${bad}`,
    kbDocsTruncatedWarn: (limit) => `超出上限，仅保留前 ${limit} 个文档 UUID`,
    verifyBtn: '开始核验忠实度',
    verifyingLabel: '核验中…',
    scoreCardTitle: 'RAG 忠实度评估结论',
    gaugeAria: (score) => `总体忠实度得分 ${score} 分（满分 100）`,
    faithfulnessLabel: '总体忠实度',
    coverageLabel: '引用覆盖率',
    claimsSummaryLabel: (cited, total) => `含引用声明 ${cited} / ${total}`,
    skippedKbNotice: (count) => `${count} 个 KB 文档因权限不可见、归档或不存在而被安全跳过`,
    maskedSourceNotice: (count) => `${count} 条机密依据正文已在返回结果中自动脱敏遮罩`,
    verifiedAtLabel: '核验时间',
    verdictLabels: {
      grounded: '依据充分',
      needs_review: '需人工复核',
      hallucination_risk: '存在幻觉风险',
    },
    alertsTitle: '机密与敏感信息告警',
    alertKindLabels: {
      confidential_verbatim_quote: '机密原文直引泄露',
      unredacted_secret: '未脱敏凭据风险',
    },
    alertClaimPrefix: (idx) => `声明 #${idx}`,
    alertSourcePrefix: (idx, title) => `依据 [${idx}] ${title}`,
    alertMatchedLen: (len) => `连续原文匹配 ${len} 字符`,
    claimsTitle: '逐声明核验明细',
    claimsEmpty: '当前筛选条件下没有声明记录',
    filterAll: '全部声明',
    claimStatusLabels: {
      supported: '已证实',
      partially_supported: '部分支持',
      unsupported: '无依据支撑',
      broken_citation: '引用失效',
    },
    claimOrdinal: (idx) => `声明 #${idx}`,
    overlapLabel: (pct) => `词项重叠 ${pct}%`,
    brokenCitationTag: (idx) => `失效引用 [${idx}]`,
    validCitationTag: (idx) => `引用 [${idx}]`,
    numericMismatchBadge: '数值/标识不一致',
    matchedTermsLabel: '命中关键词',
    suggestedMatchesLabel: '推荐改引来源',
    maskedBadge: '已脱敏',
    resolvedSourcesTitle: '已参与核验的来源清单',
    citedByCountLabel: (count) => `被引用 ${count} 次`,
    originInline: '内联依据',
    originKbDoc: '知识库文档',
  },
};

const EN_COPY: DrawerCopy = {
  title: 'Session Profiler & RAG Grounding Verifier',
  subtitle: 'Zero-dep SVG flamegraph, tool bottlenecks, token/cache curve & claim-level faithfulness audit',
  readOnlyBadge: 'Read-only · Zero side effects',
  closeBtn: 'Close',
  copySuccess: 'Copied to clipboard',
  copyFailed: 'Copy failed; check clipboard permissions',
  downloadSuccess: (filename) => `Downloaded ${filename}`,
  downloadFailed: 'File download is unavailable in this environment',
  requestErrorFallback: 'Request failed; please try again',
  listSep: ', ',
  tabs: {
    flamegraph: 'Execution Flamegraph',
    grounding: 'RAG Grounding Verifier',
  },
  profiler: {
    noSessionTitle: 'No active session selected',
    noSessionDesc: 'Open a workbench session to inspect its execution flamegraph, tool bottlenecks, and token curve.',
    loadingLabel: 'Profiling session execution trace…',
    refreshBtn: 'Refresh Profile',
    retryBtn: 'Retry',
    exportBtn: 'Export Markdown Report',
    exportingLabel: 'Exporting…',
    degradedTitle: 'Some telemetry sources degraded',
    degradedDesc: (sources) => `Degraded sources (fail-open): ${sources}`,
    kpiTotalDuration: 'Total Duration',
    kpiSpans: 'Spans',
    kpiTokens: 'In / Out Tokens',
    kpiCacheHit: 'Prompt Cache Hit',
    kpiCost: 'Est. Cost',
    kpiTopTool: 'Top Bottleneck Tool',
    kpiTurnsTools: (turns, tools) => `${turns} LLM turns · ${tools} tools`,
    kpiTokensSub: (inTok, outTok) => `In ${inTok} / Out ${outTok}`,
    kpiCacheSub: (cached) => `Cache read ${cached}`,
    kpiTopToolShare: (pct) => `${pct}% of tool time`,
    kpiNoTool: 'No tool calls',
    flamegraphTitle: 'Execution Timeline Waterfall',
    flamegraphAria: 'Session execution timeline flamegraph',
    flamegraphEmpty: 'No execution spans recorded for this session',
    filterAll: 'All Lanes',
    laneLabels: {
      llm_turn: 'LLM Turn',
      tool_call: 'Tool Call',
      approval_wait: 'Approval Wait',
      retry_gap: 'Retry Gap',
    },
    inspectorTitle: 'Span Inspector',
    inspectorHint: 'Hover, click, or focus any bar to inspect span metrics',
    inspectorOffset: 'Start Offset',
    inspectorDuration: 'Duration',
    inspectorShare: 'Total Share',
    inspectorTokens: 'Tokens (In/Out)',
    inspectorCacheRead: 'Cache Read',
    inspectorCost: 'Span Cost',
    inspectorModel: 'Provider / Model',
    inspectorStatus: 'Status',
    inspectorError: 'Error Summary',
    bottleneckTitle: 'Tool Bottleneck Leaderboard',
    bottleneckEmpty: 'No tool call bottlenecks recorded in this session',
    colTool: 'Tool',
    colTier: 'Tier',
    colCalls: 'Calls',
    colErrors: 'Errors',
    colP95: 'p95 Latency',
    colAvgMax: 'Avg / Max',
    colShare: 'Tool Time Share',
    curveTitle: 'Per-Turn Token Growth & Prompt-Cache Hit Curve',
    curveAria: 'Per-turn cumulative token growth and prompt cache hit curve',
    curveEmpty: 'No per-turn token curve points available',
    curveLegendTokens: 'Cumulative Input Tokens',
    curveLegendCache: 'Cache Hit Rate (%)',
    curvePointSummary: (step, cumIn, turnIn, cachePct) =>
      `Step ${step} · Cum In ${cumIn} (Turn ${turnIn}) · Cache Hit ${cachePct}%`,
    hintsTitle: 'Deterministic Optimization Hints',
    hintsEmpty: 'No latency, retry, or context-bloat anomalies detected',
    hintRecPrefix: 'Recommendation: ',
    severityLabels: {
      info: 'Info',
      warn: 'Warn',
      critical: 'Critical',
    },
    shaLabel: 'profileSha256',
    markdownShaLabel: 'markdownSha256',
    copyShaBtn: 'Copy SHA',
    generatedAtLabel: 'Generated',
    exportedAtLabel: 'Exported',
    exportResultTitle: 'Markdown Profile Report Ready',
    copyMarkdownBtn: 'Copy Markdown',
    downloadMdBtn: 'Download .md',
  },
  grounding: {
    inputTitle: 'Reply & Reference Sources',
    replyLabel: 'Assistant Reply Text (supports [1] [2] inline citations)',
    replyPlaceholder: 'Paste or edit the reply text to verify…',
    emptyReplyError: 'Please enter a reply text to verify',
    loadStarterBtn: 'Load Starter Sample',
    useLatestReplyBtn: 'Use Latest Reply',
    sourcesTitle: 'Inline Sources (indexed [1]..[N])',
    addSourceBtn: 'Add Source',
    sourceTitlePlaceholder: (idx) => `Source title #${idx} (optional)`,
    sourceContentPlaceholder: 'Paste source excerpt or retrieved chunk text…',
    removeSourceAria: 'Remove source',
    sensitivityLabels: {
      public: 'Public',
      internal: 'Internal',
      confidential: 'Confidential',
    },
    kbDocsLabel: 'KB Document UUIDs (optional, comma or newline separated, max 20)',
    kbDocsPlaceholder: 'e.g. 550e8400-e29b-41d4-a716-446655440000',
    kbDocsValidCount: (count) => `${count} valid KB doc ID(s) parsed`,
    kbDocsInvalidWarn: (bad) => `Ignoring invalid UUID entries: ${bad}`,
    kbDocsTruncatedWarn: (limit) => `Limit exceeded; only the first ${limit} KB doc IDs will be sent`,
    verifyBtn: 'Verify Grounding',
    verifyingLabel: 'Verifying…',
    scoreCardTitle: 'RAG Grounding Faithfulness Verdict',
    gaugeAria: (score) => `Overall faithfulness score ${score} out of 100`,
    faithfulnessLabel: 'Faithfulness Score',
    coverageLabel: 'Citation Coverage',
    claimsSummaryLabel: (cited, total) => `${cited} / ${total} claims cited`,
    skippedKbNotice: (count) => `${count} KB doc(s) skipped due to missing, archived, or RBAC-restricted access`,
    maskedSourceNotice: (count) => `${count} confidential source snippet(s) masked in output`,
    verifiedAtLabel: 'Verified',
    verdictLabels: {
      grounded: 'Grounded',
      needs_review: 'Needs Review',
      hallucination_risk: 'Hallucination Risk',
    },
    alertsTitle: 'Confidentiality & Secret Alerts',
    alertKindLabels: {
      confidential_verbatim_quote: 'Confidential Verbatim Quote',
      unredacted_secret: 'Unredacted Secret Risk',
    },
    alertClaimPrefix: (idx) => `Claim #${idx}`,
    alertSourcePrefix: (idx, title) => `Source [${idx}] ${title}`,
    alertMatchedLen: (len) => `${len}-char contiguous match`,
    claimsTitle: 'Claim-by-Claim Verification',
    claimsEmpty: 'No claims match the current status filter',
    filterAll: 'All Claims',
    claimStatusLabels: {
      supported: 'Supported',
      partially_supported: 'Partially Supported',
      unsupported: 'Unsupported',
      broken_citation: 'Broken Citation',
    },
    claimOrdinal: (idx) => `Claim #${idx}`,
    overlapLabel: (pct) => `Overlap ${pct}%`,
    brokenCitationTag: (idx) => `Broken [${idx}]`,
    validCitationTag: (idx) => `[${idx}]`,
    numericMismatchBadge: 'Numeric / ID Mismatch',
    matchedTermsLabel: 'Matched Terms',
    suggestedMatchesLabel: 'Suggested Source Matches',
    maskedBadge: 'Masked',
    resolvedSourcesTitle: 'Resolved Reference Sources',
    citedByCountLabel: (count) => `Cited ${count}x`,
    originInline: 'Inline',
    originKbDoc: 'KB Doc',
  },
};

function isAbortLikeError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (err && typeof err === 'object') {
    const rec = err as { name?: unknown; code?: unknown };
    if (rec.name === 'AbortError' || rec.name === 'CanceledError' || rec.code === 'ERR_CANCELED') {
      return true;
    }
  }
  return false;
}

function laneFillVar(lane: SessionProfilerSpanLane): string {
  switch (lane) {
    case 'llm_turn':
      return 'var(--acf-spg-lane-llm)';
    case 'tool_call':
      return 'var(--acf-spg-lane-tool)';
    case 'approval_wait':
      return 'var(--acf-spg-lane-approval)';
    case 'retry_gap':
      return 'var(--acf-spg-lane-retry)';
  }
}

function verdictStrokeVar(verdict: GroundingVerdict): string {
  switch (verdict) {
    case 'grounded':
      return 'var(--acf-spg-ok-ink)';
    case 'needs_review':
      return 'var(--acf-spg-warn-ink)';
    case 'hallucination_risk':
      return 'var(--acf-spg-danger-ink)';
  }
}

function isSpanErrorStatus(status: SessionProfilerSpanDto['status']): boolean {
  return (
    status === 'error' ||
    status === 'timeout' ||
    status === 'denied' ||
    status === 'circuit_open'
  );
}

function truncateLabel(text: string, maxChars = 24): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 1)}…`;
}

function buildInitialSources(
  hasLatestReply: boolean,
  isEn: boolean,
): GroundingInlineSourceDraft[] {
  if (hasLatestReply) {
    return [{ id: 'src-1', title: '', content: '', sensitivity: 'internal' }];
  }
  const starter = isEn ? GROUNDING_STARTER_SAMPLE_EN : GROUNDING_STARTER_SAMPLE_ZH;
  return starter.sources.map((src, idx) => ({
    id: `src-${idx + 1}`,
    title: src.title,
    content: src.content,
    sensitivity: src.sensitivity,
  }));
}

export function SessionProfilerAndGroundingDrawer({
  open,
  onClose,
  sessionId = null,
  latestReplyText,
  defaultTab = 'flamegraph',
}: SessionProfilerAndGroundingDrawerProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;
  const isMobile = useIsMobile();

  const trimmedSessionId = sessionId?.trim() || '';
  const trimmedLatestReply = latestReplyText?.trim() || '';

  const [activeTab, setActiveTab] = useState<SessionProfilerTabKey>(defaultTab);

  // Track previous sessionId in state so session switches synchronously reset
  // visible state in the same render frame (zero stale-session flash).
  const [trackedSessionId, setTrackedSessionId] = useState<string>(trimmedSessionId);

  // ── Tab 1 (Execution Flamegraph) State ───────────────────────────────────
  const [profile, setProfile] = useState<SessionProfileResponseDto | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [laneFilter, setLaneFilter] = useState<LaneFilter>('all');
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);
  const [hoveredCurveIdx, setHoveredCurveIdx] = useState<number | null>(null);
  const [exportLoading, setExportLoading] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<SessionProfileExportResponseDto | null>(null);

  // ── Tab 2 (RAG Grounding Verifier) State ─────────────────────────────────
  const [replyText, setReplyText] = useState<string>(() =>
    trimmedLatestReply ||
    (isEn ? GROUNDING_STARTER_SAMPLE_EN.replyText : GROUNDING_STARTER_SAMPLE_ZH.replyText),
  );
  const [inlineSources, setInlineSources] = useState<GroundingInlineSourceDraft[]>(() =>
    buildInitialSources(Boolean(trimmedLatestReply), isEn),
  );
  const [kbDocIdsInput, setKbDocIdsInput] = useState<string>('');
  const [groundingLoading, setGroundingLoading] = useState(false);
  const [groundingError, setGroundingError] = useState<string | null>(null);
  const [groundingResult, setGroundingResult] = useState<VerifyGroundingResponse | null>(null);
  const [claimFilter, setClaimFilter] = useState<ClaimFilter>('all');

  // Synchronous reset whenever `sessionId` prop changes.
  if (trackedSessionId !== trimmedSessionId) {
    setTrackedSessionId(trimmedSessionId);
    setProfile(null);
    setProfileLoading(false);
    setProfileError(null);
    setLaneFilter('all');
    setSelectedSpanId(null);
    setHoveredCurveIdx(null);
    setExportLoading(false);
    setExportError(null);
    setExportResult(null);
    setGroundingLoading(false);
    setGroundingError(null);
    setGroundingResult(null);
    setClaimFilter('all');
    setReplyText(
      trimmedLatestReply ||
        (isEn ? GROUNDING_STARTER_SAMPLE_EN.replyText : GROUNDING_STARTER_SAMPLE_ZH.replyText),
    );
    setInlineSources(buildInitialSources(Boolean(trimmedLatestReply), isEn));
    setKbDocIdsInput('');
  }

  // Race guards & AbortControllers
  const profileGuard = useRaceGuard();
  const exportGuard = useRaceGuard();
  const groundingGuard = useRaceGuard();

  const profileAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const groundingAbortRef = useRef<AbortController | null>(null);
  const sourceSeqRef = useRef<number>(10);

  const abortAllInFlight = useCallback(() => {
    profileAbortRef.current?.abort();
    profileAbortRef.current = null;
    exportAbortRef.current?.abort();
    exportAbortRef.current = null;
    groundingAbortRef.current?.abort();
    groundingAbortRef.current = null;
  }, []);

  const invalidateAllGuards = useCallback(() => {
    profileGuard.next();
    exportGuard.next();
    groundingGuard.next();
  }, [exportGuard, groundingGuard, profileGuard]);

  const loadProfile = useCallback(
    async (sid: string) => {
      if (!sid) return;
      profileAbortRef.current?.abort();
      const controller = new AbortController();
      profileAbortRef.current = controller;
      const seq = profileGuard.next();

      setProfileLoading(true);
      setProfileError(null);
      try {
        const res = await fetchSessionProfile(sid, controller.signal);
        if (controller.signal.aborted || !profileGuard.isLatest(seq)) return;
        setProfile(res);
        setSelectedSpanId(res.spans[0]?.spanId ?? null);
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortLikeError(err)) return;
        if (!profileGuard.isLatest(seq)) return;
        setProfileError(getErrMsg(err, copy.requestErrorFallback));
      } finally {
        if (!controller.signal.aborted && profileGuard.isLatest(seq)) {
          setProfileLoading(false);
        }
      }
    },
    [copy.requestErrorFallback, profileGuard],
  );

  // Sync tab when drawer opens
  useEffect(() => {
    if (open) {
      setActiveTab(defaultTab);
    }
  }, [open, defaultTab]);

  // Sync latestReplyText when drawer opens with a newly supplied reply (without clobbering mid-edit)
  const prevOpenRef = useRef(false);
  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (justOpened && trimmedLatestReply) {
      setReplyText(trimmedLatestReply);
    }
  }, [open, trimmedLatestReply]);

  // Manage in-flight requests on open / sessionId transitions & unmount
  useEffect(() => {
    abortAllInFlight();
    invalidateAllGuards();

    if (open && trimmedSessionId) {
      void loadProfile(trimmedSessionId);
    }

    return () => {
      abortAllInFlight();
      invalidateAllGuards();
    };
  }, [open, trimmedSessionId, abortAllInFlight, invalidateAllGuards, loadProfile]);

  const handleCopyText = useCallback(
    async (text: string) => {
      const ok = await copyText(text);
      if (ok) {
        message.success(copy.copySuccess);
      } else {
        message.error(copy.copyFailed);
      }
    },
    [copy.copyFailed, copy.copySuccess],
  );

  // ── Tab 1 Handlers ───────────────────────────────────────────────────────
  const handleExportReport = useCallback(async () => {
    if (!trimmedSessionId) return;
    exportAbortRef.current?.abort();
    const controller = new AbortController();
    exportAbortRef.current = controller;
    const seq = exportGuard.next();

    setExportLoading(true);
    setExportError(null);
    try {
      const res = await exportSessionProfileReport(trimmedSessionId, controller.signal);
      if (controller.signal.aborted || !exportGuard.isLatest(seq)) return;
      setExportResult(res);
    } catch (err: unknown) {
      if (controller.signal.aborted || isAbortLikeError(err)) return;
      if (!exportGuard.isLatest(seq)) return;
      setExportError(getErrMsg(err, copy.requestErrorFallback));
    } finally {
      if (!controller.signal.aborted && exportGuard.isLatest(seq)) {
        setExportLoading(false);
      }
    }
  }, [copy.requestErrorFallback, exportGuard, trimmedSessionId]);

  const handleDownloadExport = useCallback(() => {
    if (!exportResult) return;
    const ok = downloadProfilerMarkdownFile(exportResult.filename, exportResult.markdown);
    if (ok) {
      message.success(copy.downloadSuccess(exportResult.filename));
    } else {
      message.error(copy.downloadFailed);
    }
  }, [copy, exportResult]);

  // ── Tab 1 Derived Geometry ───────────────────────────────────────────────
  const visibleSpans = useMemo<SessionProfilerSpanDto[]>(() => {
    const all = profile?.spans ?? [];
    if (laneFilter === 'all') return all;
    return all.filter((span) => span.lane === laneFilter);
  }, [laneFilter, profile?.spans]);

  const laneCounts = useMemo<Record<SessionProfilerSpanLane, number>>(() => {
    const counts: Record<SessionProfilerSpanLane, number> = {
      llm_turn: 0,
      tool_call: 0,
      approval_wait: 0,
      retry_gap: 0,
    };
    for (const span of profile?.spans ?? []) {
      counts[span.lane] += 1;
    }
    return counts;
  }, [profile?.spans]);

  const flamegraphLayout = useMemo(
    () => computeFlamegraphLayout(visibleSpans, profile?.summary.totalDurationMs ?? 0),
    [profile?.summary.totalDurationMs, visibleSpans],
  );

  const inspectedSpan = useMemo<SessionProfilerSpanDto | null>(() => {
    if (visibleSpans.length === 0) return null;
    return visibleSpans.find((s) => s.spanId === selectedSpanId) ?? visibleSpans[0] ?? null;
  }, [selectedSpanId, visibleSpans]);

  const tokenCurveGeometry = useMemo(
    () => computeTokenCurveGeometry(profile?.tokenCurve ?? []),
    [profile?.tokenCurve],
  );

  const activeCurvePoint = useMemo(() => {
    const points = profile?.tokenCurve ?? [];
    if (points.length === 0) return null;
    if (hoveredCurveIdx !== null && points[hoveredCurveIdx]) {
      return points[hoveredCurveIdx];
    }
    return points[points.length - 1] ?? null;
  }, [hoveredCurveIdx, profile?.tokenCurve]);

  // ── Tab 2 Handlers & Derived Data ────────────────────────────────────────
  const parsedKbDocs = useMemo(() => parseKbDocIdList(kbDocIdsInput), [kbDocIdsInput]);

  const handleLoadStarter = () => {
    const starter = isEn ? GROUNDING_STARTER_SAMPLE_EN : GROUNDING_STARTER_SAMPLE_ZH;
    setReplyText(starter.replyText);
    setInlineSources(
      starter.sources.map((src, idx) => ({
        id: `starter-${++sourceSeqRef.current}-${idx}`,
        title: src.title,
        content: src.content,
        sensitivity: src.sensitivity,
      })),
    );
    setKbDocIdsInput('');
    setGroundingError(null);
  };

  const handleUseLatestReply = () => {
    if (!trimmedLatestReply) return;
    setReplyText(trimmedLatestReply);
    setGroundingError(null);
  };

  const handleAddInlineSource = () => {
    if (inlineSources.length >= GROUNDING_MAX_INLINE_SOURCES) return;
    setInlineSources((prev) => [
      ...prev,
      {
        id: `src-${++sourceSeqRef.current}`,
        title: '',
        content: '',
        sensitivity: 'internal',
      },
    ]);
  };

  const handleUpdateInlineSource = (
    id: string,
    patch: Partial<Omit<GroundingInlineSourceDraft, 'id'>>,
  ) => {
    setInlineSources((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  };

  const handleRemoveInlineSource = (id: string) => {
    setInlineSources((prev) => prev.filter((item) => item.id !== id));
  };

  const handleVerifyGrounding = useCallback(async () => {
    const trimmedReply = replyText.trim();
    if (!trimmedReply) {
      setGroundingError(copy.grounding.emptyReplyError);
      return;
    }

    groundingAbortRef.current?.abort();
    const controller = new AbortController();
    groundingAbortRef.current = controller;
    const seq = groundingGuard.next();

    setGroundingLoading(true);
    setGroundingError(null);

    try {
      const preparedSources = inlineSources
        .filter((item) => item.content.trim().length > 0)
        .map((item) => ({
          ...(item.title.trim() ? { title: item.title.trim() } : {}),
          content: item.content,
          sensitivity: item.sensitivity,
        }));

      const res = await verifyGroundingFaithfulness(
        {
          replyText: trimmedReply,
          ...(preparedSources.length > 0 ? { sources: preparedSources } : {}),
          ...(parsedKbDocs.validIds.length > 0 ? { kbDocIds: parsedKbDocs.validIds } : {}),
        },
        controller.signal,
      );
      if (controller.signal.aborted || !groundingGuard.isLatest(seq)) return;
      setGroundingResult(res);
      setClaimFilter('all');
    } catch (err: unknown) {
      if (controller.signal.aborted || isAbortLikeError(err)) return;
      if (!groundingGuard.isLatest(seq)) return;
      setGroundingError(getErrMsg(err, copy.requestErrorFallback));
    } finally {
      if (!controller.signal.aborted && groundingGuard.isLatest(seq)) {
        setGroundingLoading(false);
      }
    }
  }, [
    copy.grounding.emptyReplyError,
    copy.requestErrorFallback,
    groundingGuard,
    inlineSources,
    parsedKbDocs.validIds,
    replyText,
  ]);

  const filteredClaims = useMemo(() => {
    const all = groundingResult?.claims ?? [];
    if (claimFilter === 'all') return all;
    return all.filter((claim) => claim.status === claimFilter);
  }, [claimFilter, groundingResult?.claims]);

  // ── Tab 1 Render: Execution Flamegraph & Tool Bottlenecks ────────────────
  const renderFlamegraphTab = () => {
    if (!trimmedSessionId) {
      return (
        <div className="acf-spg-card" data-testid="profiler-no-session">
          <Empty
            description={
              <Space orientation="vertical" size={4}>
                <strong>{copy.profiler.noSessionTitle}</strong>
                <span className="acf-spg-subtle">{copy.profiler.noSessionDesc}</span>
              </Space>
            }
          />
        </div>
      );
    }

    if (profileLoading && !profile) {
      return (
        <div
          className="acf-spg-card"
          style={{ alignItems: 'center', paddingBlock: 40 }}
          data-testid="profiler-loading"
        >
          <Spin description={copy.profiler.loadingLabel} />
        </div>
      );
    }

    return (
      <div className="acf-spg-stack" data-testid="profiler-flamegraph-tab">
        <div className="acf-spg-row-between">
          <Space size={8} wrap>
            <Button
              size="small"
              icon={<ReloadOutlined aria-hidden />}
              loading={profileLoading}
              onClick={() => void loadProfile(trimmedSessionId)}
              data-testid="profiler-refresh-btn"
            >
              {copy.profiler.refreshBtn}
            </Button>
            <Button
              size="small"
              type="primary"
              icon={<FileMarkdownOutlined aria-hidden />}
              loading={exportLoading}
              disabled={!profile}
              onClick={() => void handleExportReport()}
              data-testid="profiler-export-btn"
            >
              {exportLoading ? copy.profiler.exportingLabel : copy.profiler.exportBtn}
            </Button>
          </Space>
          <span className="acf-spg-subtle acf-spg-mono">
            GET /agent/session-profiler/{trimmedSessionId.slice(0, 8)}…
          </span>
        </div>

        {profileError ? (
          <Alert
            type="error"
            showIcon
            data-testid="profiler-error-alert"
            title={profileError}
            action={
              <Button
                size="small"
                onClick={() => void loadProfile(trimmedSessionId)}
                data-testid="profiler-retry-btn"
              >
                {copy.profiler.retryBtn}
              </Button>
            }
          />
        ) : null}

        {exportError ? (
          <Alert
            type="error"
            showIcon
            data-testid="profiler-export-error-alert"
            title={exportError}
          />
        ) : null}

        {profile && profile.degradedSources.length > 0 ? (
          <Alert
            type="warning"
            showIcon
            data-testid="profiler-degraded-alert"
            title={copy.profiler.degradedTitle}
            description={copy.profiler.degradedDesc(
              profile.degradedSources.join(copy.listSep),
            )}
          />
        ) : null}

        {profile ? (
          <>
            {/* Summary KPI Strip */}
            <div className="acf-spg-kpi-grid" data-testid="profiler-kpi-grid">
              <div className="acf-spg-kpi-card">
                <span className="acf-spg-kpi-label">{copy.profiler.kpiTotalDuration}</span>
                <span className="acf-spg-kpi-value" data-testid="profiler-kpi-duration">
                  {formatDurationMs(profile.summary.totalDurationMs)}
                </span>
                <span className="acf-spg-kpi-sub">
                  {copy.profiler.kpiTurnsTools(
                    profile.summary.llmTurnCount,
                    profile.summary.toolCallCount,
                  )}
                </span>
              </div>

              <div className="acf-spg-kpi-card">
                <span className="acf-spg-kpi-label">{copy.profiler.kpiSpans}</span>
                <span className="acf-spg-kpi-value">
                  {groupDigits(profile.summary.spanCount)}
                </span>
                <span className="acf-spg-kpi-sub">
                  {copy.profiler.laneLabels.retry_gap}: {groupDigits(profile.summary.retryGapCount)}
                </span>
              </div>

              <div className="acf-spg-kpi-card">
                <span className="acf-spg-kpi-label">{copy.profiler.kpiTokens}</span>
                <span className="acf-spg-kpi-value">
                  {formatCompactTokens(
                    profile.summary.totalTokensIn + profile.summary.totalTokensOut,
                  )}
                </span>
                <span className="acf-spg-kpi-sub">
                  {copy.profiler.kpiTokensSub(
                    formatCompactTokens(profile.summary.totalTokensIn),
                    formatCompactTokens(profile.summary.totalTokensOut),
                  )}
                </span>
              </div>

              <div className="acf-spg-kpi-card">
                <span className="acf-spg-kpi-label">{copy.profiler.kpiCacheHit}</span>
                <span className="acf-spg-kpi-value" data-testid="profiler-kpi-cache">
                  {profile.summary.overallCacheHitPct.toFixed(1)}%
                </span>
                <span className="acf-spg-kpi-sub">
                  {copy.profiler.kpiCacheSub(
                    formatCompactTokens(profile.summary.totalCacheReadTokens),
                  )}
                </span>
              </div>

              <div className="acf-spg-kpi-card">
                <span className="acf-spg-kpi-label">{copy.profiler.kpiCost}</span>
                <span className="acf-spg-kpi-value">
                  {formatCostMicroUsd(profile.summary.totalCostMicroUsd)}
                </span>
                <span className="acf-spg-kpi-sub">{profile.session.status}</span>
              </div>

              <div className="acf-spg-kpi-card">
                <span className="acf-spg-kpi-label">{copy.profiler.kpiTopTool}</span>
                <span className="acf-spg-kpi-value acf-spg-mono" style={{ fontSize: 13 }}>
                  {profile.summary.bottleneckToolName ?? copy.profiler.kpiNoTool}
                </span>
                <span className="acf-spg-kpi-sub">
                  {profile.summary.bottleneckToolName
                    ? copy.profiler.kpiTopToolShare(
                        profile.summary.bottleneckToolSharePct.toFixed(1),
                      )
                    : '—'}
                </span>
              </div>
            </div>

            {/* Interactive SVG Flamegraph Waterfall */}
            <div className="acf-spg-card" data-testid="profiler-flamegraph-card">
              <div className="acf-spg-row-between">
                <h4 className="acf-spg-section-title">
                  <FireOutlined aria-hidden />
                  {copy.profiler.flamegraphTitle}
                </h4>
                <div className="acf-spg-legend-strip" role="group" aria-label={copy.profiler.flamegraphTitle}>
                  <button
                    type="button"
                    className={`acf-spg-lane-pill${laneFilter === 'all' ? ' acf-spg-lane-pill--active' : ''}`}
                    onClick={() => setLaneFilter('all')}
                    data-testid="lane-filter-all"
                  >
                    {copy.profiler.filterAll} ({profile.spans.length})
                  </button>
                  {SESSION_PROFILER_SPAN_LANES.map((lane) => (
                    <button
                      key={lane}
                      type="button"
                      className={`acf-spg-lane-pill${laneFilter === lane ? ' acf-spg-lane-pill--active' : ''}`}
                      onClick={() => setLaneFilter(lane)}
                      data-testid={`lane-filter-${lane}`}
                    >
                      <span className={`acf-spg-lane-dot acf-spg-lane-dot--${lane}`} aria-hidden />
                      {copy.profiler.laneLabels[lane]} ({laneCounts[lane]})
                    </button>
                  ))}
                </div>
              </div>

              {visibleSpans.length > 0 ? (
                <>
                  <div className="acf-spg-flamegraph-wrap">
                    <svg
                      className="acf-spg-flamegraph-svg"
                      viewBox={`0 0 ${flamegraphLayout.svgWidth} ${flamegraphLayout.svgHeight}`}
                      role="img"
                      aria-label={copy.profiler.flamegraphAria}
                      data-testid="profiler-flamegraph-svg"
                    >
                      {/* Axis header ticks & gridlines */}
                      {flamegraphLayout.axisTicks.map((tick, idx) => (
                        <g key={`${tick.x}-${idx}`}>
                          <line
                            x1={tick.x}
                            y1={20}
                            x2={tick.x}
                            y2={flamegraphLayout.svgHeight - 6}
                            stroke="var(--acf-spg-chart-grid)"
                            strokeDasharray="2 2"
                            strokeWidth={1}
                          />
                          <text
                            x={tick.x}
                            y={14}
                            textAnchor={idx === 0 ? 'start' : idx === flamegraphLayout.axisTicks.length - 1 ? 'end' : 'middle'}
                            fill="var(--acf-spg-chart-axis)"
                            fontSize={10}
                          >
                            {tick.label}
                          </text>
                        </g>
                      ))}

                      {/* Span Rows */}
                      {flamegraphLayout.bars.map((bar) => {
                        const isSelected = inspectedSpan?.spanId === bar.span.spanId;
                        const isErr = isSpanErrorStatus(bar.span.status);
                        return (
                          <g key={bar.span.spanId}>
                            <text
                              x={8}
                              y={bar.y + 13}
                              fill="var(--acf-spg-ink)"
                              fontSize={11}
                            >
                              {truncateLabel(bar.span.label, 22)}
                            </text>
                            <rect
                              x={bar.x}
                              y={bar.y}
                              width={bar.width}
                              height={bar.height}
                              rx={4}
                              fill={laneFillVar(bar.span.lane)}
                              stroke={
                                isSelected
                                  ? 'var(--acf-spg-ink)'
                                  : isErr
                                    ? 'var(--acf-spg-danger-ink)'
                                    : 'none'
                              }
                              strokeWidth={isSelected ? 2 : isErr ? 1.5 : 0}
                              className="acf-spg-span-rect"
                              tabIndex={0}
                              role="button"
                              aria-label={`${bar.span.label} ${formatDurationMs(bar.span.durationMs)}`}
                              data-testid={`flamegraph-span-${bar.span.spanId}`}
                              onMouseEnter={() => setSelectedSpanId(bar.span.spanId)}
                              onFocus={() => setSelectedSpanId(bar.span.spanId)}
                              onClick={() => setSelectedSpanId(bar.span.spanId)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  setSelectedSpanId(bar.span.spanId);
                                }
                              }}
                            />
                            {bar.width >= 54 ? (
                              <text
                                x={bar.x + 6}
                                y={bar.y + 13}
                                fill="#ffffff"
                                fontSize={10}
                                style={{ pointerEvents: 'none' }}
                              >
                                {formatDurationMs(bar.span.durationMs)}
                              </text>
                            ) : null}
                          </g>
                        );
                      })}
                    </svg>
                  </div>

                  {/* Active Span Inspector */}
                  {inspectedSpan ? (
                    <div className="acf-spg-inspector-box" data-testid="profiler-span-inspector">
                      <div className="acf-spg-row-between">
                        <Space size={6} wrap>
                          <strong>{copy.profiler.inspectorTitle}</strong>
                          <Tag>{copy.profiler.laneLabels[inspectedSpan.lane]}</Tag>
                          <Tag color={isSpanErrorStatus(inspectedSpan.status) ? 'error' : 'blue'}>
                            {inspectedSpan.status}
                          </Tag>
                          {inspectedSpan.toolName ? (
                            <Tag className="acf-spg-mono">{inspectedSpan.toolName}</Tag>
                          ) : null}
                          <span className="acf-spg-mono" style={{ fontSize: 12 }}>
                            {inspectedSpan.label}
                          </span>
                        </Space>
                        <span className="acf-spg-subtle">{copy.profiler.inspectorHint}</span>
                      </div>

                      <div className="acf-spg-inspector-grid">
                        <div className="acf-spg-inspector-item">
                          <span className="acf-spg-kpi-label">{copy.profiler.inspectorOffset}</span>
                          <span className="acf-spg-num" style={{ fontWeight: 600 }}>
                            +{formatDurationMs(inspectedSpan.offsetMs)}
                          </span>
                        </div>
                        <div className="acf-spg-inspector-item">
                          <span className="acf-spg-kpi-label">{copy.profiler.inspectorDuration}</span>
                          <span className="acf-spg-num" style={{ fontWeight: 600 }}>
                            {formatDurationMs(inspectedSpan.durationMs)}
                          </span>
                        </div>
                        <div className="acf-spg-inspector-item">
                          <span className="acf-spg-kpi-label">{copy.profiler.inspectorShare}</span>
                          <span className="acf-spg-num" style={{ fontWeight: 600 }}>
                            {inspectedSpan.shareOfTotalPct.toFixed(1)}%
                          </span>
                        </div>
                        <div className="acf-spg-inspector-item">
                          <span className="acf-spg-kpi-label">{copy.profiler.inspectorTokens}</span>
                          <span className="acf-spg-num">
                            {groupDigits(inspectedSpan.tokensIn)} / {groupDigits(inspectedSpan.tokensOut)}
                          </span>
                        </div>
                        <div className="acf-spg-inspector-item">
                          <span className="acf-spg-kpi-label">{copy.profiler.inspectorCacheRead}</span>
                          <span className="acf-spg-num">
                            {groupDigits(inspectedSpan.cacheReadTokens)}
                          </span>
                        </div>
                        <div className="acf-spg-inspector-item">
                          <span className="acf-spg-kpi-label">{copy.profiler.inspectorCost}</span>
                          <span className="acf-spg-num">
                            {formatCostMicroUsd(inspectedSpan.costMicroUsd)}
                          </span>
                        </div>
                        {inspectedSpan.provider || inspectedSpan.model ? (
                          <div className="acf-spg-inspector-item">
                            <span className="acf-spg-kpi-label">{copy.profiler.inspectorModel}</span>
                            <span className="acf-spg-mono" style={{ fontSize: 11 }}>
                              {[inspectedSpan.provider, inspectedSpan.model].filter(Boolean).join(' / ')}
                            </span>
                          </div>
                        ) : null}
                      </div>

                      {inspectedSpan.errorSummary ? (
                        <Alert
                          type="error"
                          showIcon
                          title={copy.profiler.inspectorError}
                          description={inspectedSpan.errorSummary}
                        />
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : (
                <span className="acf-spg-subtle" data-testid="profiler-flamegraph-empty">
                  {copy.profiler.flamegraphEmpty}
                </span>
              )}
            </div>

            {/* Tool Bottleneck Leaderboard */}
            <div className="acf-spg-card" data-testid="profiler-bottlenecks-card">
              <h4 className="acf-spg-section-title">
                <ThunderboltOutlined aria-hidden />
                {copy.profiler.bottleneckTitle}
              </h4>
              {profile.toolBottlenecks.length > 0 ? (
                <div className="acf-spg-table-wrap">
                  <table className="acf-spg-table" data-testid="profiler-bottlenecks-table">
                    <thead>
                      <tr>
                        <th>{copy.profiler.colTool}</th>
                        <th>{copy.profiler.colTier}</th>
                        <th className="acf-spg-col-num">{copy.profiler.colCalls}</th>
                        <th className="acf-spg-col-num">{copy.profiler.colErrors}</th>
                        <th className="acf-spg-col-num">{copy.profiler.colP95}</th>
                        <th className="acf-spg-col-num">{copy.profiler.colAvgMax}</th>
                        <th className="acf-spg-col-num">{copy.profiler.colShare}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {profile.toolBottlenecks.map((row) => (
                        <tr key={row.toolName} data-testid={`bottleneck-row-${row.toolName}`}>
                          <td className="acf-spg-mono">{row.toolName}</td>
                          <td>
                            <Tag>{row.tier}</Tag>
                          </td>
                          <td className="acf-spg-col-num">{groupDigits(row.callCount)}</td>
                          <td className="acf-spg-col-num">
                            {row.errorCount > 0 ? (
                              <Tag color="error">
                                {groupDigits(row.errorCount)} ({row.errorRatePct.toFixed(1)}%)
                              </Tag>
                            ) : (
                              '0'
                            )}
                          </td>
                          <td className="acf-spg-col-num">{formatDurationMs(row.p95Ms)}</td>
                          <td className="acf-spg-col-num">
                            {formatDurationMs(row.avgMs)} / {formatDurationMs(row.maxMs)}
                          </td>
                          <td className="acf-spg-col-num">
                            <span className="acf-spg-share-bar-track" aria-hidden>
                              <span
                                className="acf-spg-share-bar-fill"
                                style={{ width: `${Math.min(100, Math.max(0, row.shareOfToolTimePct))}%` }}
                              />
                            </span>
                            {row.shareOfToolTimePct.toFixed(1)}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <span className="acf-spg-subtle" data-testid="profiler-bottlenecks-empty">
                  {copy.profiler.bottleneckEmpty}
                </span>
              )}
            </div>

            {/* Per-Turn Token Growth & Prompt-Cache Hit Curve Sparkline */}
            <div className="acf-spg-card" data-testid="profiler-token-curve-card">
              <div className="acf-spg-row-between">
                <h4 className="acf-spg-section-title">
                  <BarChartOutlined aria-hidden />
                  {copy.profiler.curveTitle}
                </h4>
                <Space size={12} wrap>
                  <span className="acf-spg-subtle">
                    <span
                      style={{
                        display: 'inline-block',
                        width: 10,
                        height: 3,
                        background: 'var(--acf-spg-curve-tokens)',
                        marginRight: 5,
                        verticalAlign: 'middle',
                      }}
                      aria-hidden
                    />
                    {copy.profiler.curveLegendTokens}
                  </span>
                  <span className="acf-spg-subtle">
                    <span
                      style={{
                        display: 'inline-block',
                        width: 10,
                        height: 3,
                        background: 'var(--acf-spg-curve-cache)',
                        marginRight: 5,
                        verticalAlign: 'middle',
                      }}
                      aria-hidden
                    />
                    {copy.profiler.curveLegendCache}
                  </span>
                </Space>
              </div>

              {profile.tokenCurve.length > 0 ? (
                <>
                  <div className="acf-spg-sparkline-wrap">
                    <svg
                      className="acf-spg-sparkline-svg"
                      viewBox={`0 0 ${tokenCurveGeometry.svgWidth} ${tokenCurveGeometry.svgHeight}`}
                      role="img"
                      aria-label={copy.profiler.curveAria}
                      data-testid="profiler-token-curve-svg"
                    >
                      {/* Horizontal reference gridlines */}
                      {[0, 0.5, 1].map((ratio) => {
                        const y = Number((16 + ratio * (tokenCurveGeometry.svgHeight - 42)).toFixed(2));
                        return (
                          <line
                            key={ratio}
                            x1={48}
                            y1={y}
                            x2={tokenCurveGeometry.svgWidth - 44}
                            y2={y}
                            stroke="var(--acf-spg-chart-grid)"
                            strokeDasharray="2 3"
                            strokeWidth={1}
                          />
                        );
                      })}
                      {/* Left Y-axis labels (Tokens) */}
                      <text x={44} y={20} textAnchor="end" fill="var(--acf-spg-chart-axis)" fontSize={10}>
                        {formatCompactTokens(tokenCurveGeometry.maxTokens)}
                      </text>
                      <text
                        x={44}
                        y={tokenCurveGeometry.svgHeight - 24}
                        textAnchor="end"
                        fill="var(--acf-spg-chart-axis)"
                        fontSize={10}
                      >
                        0
                      </text>
                      {/* Right Y-axis labels (Cache Hit %) */}
                      <text
                        x={tokenCurveGeometry.svgWidth - 40}
                        y={20}
                        textAnchor="start"
                        fill="var(--acf-spg-curve-cache)"
                        fontSize={10}
                      >
                        100%
                      </text>
                      <text
                        x={tokenCurveGeometry.svgWidth - 40}
                        y={tokenCurveGeometry.svgHeight - 24}
                        textAnchor="start"
                        fill="var(--acf-spg-curve-cache)"
                        fontSize={10}
                      >
                        0%
                      </text>

                      {/* Token Growth Area + Line */}
                      <path
                        d={tokenCurveGeometry.tokenAreaPath}
                        fill="var(--acf-spg-curve-tokens-fill)"
                      />
                      <path
                        d={tokenCurveGeometry.tokenLinePath}
                        fill="none"
                        stroke="var(--acf-spg-curve-tokens)"
                        strokeWidth={2}
                      />

                      {/* Prompt-Cache Hit Curve */}
                      <path
                        d={tokenCurveGeometry.cacheLinePath}
                        fill="none"
                        stroke="var(--acf-spg-curve-cache)"
                        strokeWidth={2}
                        strokeDasharray="4 3"
                      />

                      {/* Interactive Turn Dots */}
                      {tokenCurveGeometry.tokenPoints.map((pt, idx) => (
                        <g key={`tok-${pt.point.stepSeq}-${idx}`}>
                          <circle
                            cx={pt.x}
                            cy={pt.y}
                            r={hoveredCurveIdx === idx ? 5 : 3.5}
                            fill="var(--acf-spg-curve-tokens)"
                            stroke="var(--acf-spg-surface)"
                            strokeWidth={1.5}
                            tabIndex={0}
                            role="button"
                            aria-label={copy.profiler.curvePointSummary(
                              pt.point.stepSeq,
                              formatCompactTokens(pt.point.cumulativeTokensIn),
                              formatCompactTokens(pt.point.tokensIn),
                              pt.point.cacheHitPct.toFixed(1),
                            )}
                            onMouseEnter={() => setHoveredCurveIdx(idx)}
                            onFocus={() => setHoveredCurveIdx(idx)}
                            onClick={() => setHoveredCurveIdx(idx)}
                          />
                          <text
                            x={pt.x}
                            y={tokenCurveGeometry.svgHeight - 8}
                            textAnchor="middle"
                            fill="var(--acf-spg-chart-axis)"
                            fontSize={10}
                          >
                            #{pt.point.stepSeq}
                          </text>
                        </g>
                      ))}

                      {tokenCurveGeometry.cachePoints.map((pt, idx) => (
                        <circle
                          key={`cache-${pt.point.stepSeq}-${idx}`}
                          cx={pt.x}
                          cy={pt.y}
                          r={3}
                          fill="var(--acf-spg-curve-cache)"
                          stroke="var(--acf-spg-surface)"
                          strokeWidth={1.2}
                        />
                      ))}
                    </svg>
                  </div>
                  {activeCurvePoint ? (
                    <span className="acf-spg-subtle acf-spg-num" data-testid="profiler-curve-summary">
                      {copy.profiler.curvePointSummary(
                        activeCurvePoint.stepSeq,
                        formatCompactTokens(activeCurvePoint.cumulativeTokensIn),
                        formatCompactTokens(activeCurvePoint.tokensIn),
                        activeCurvePoint.cacheHitPct.toFixed(1),
                      )}
                    </span>
                  ) : null}
                </>
              ) : (
                <span className="acf-spg-subtle" data-testid="profiler-token-curve-empty">
                  {copy.profiler.curveEmpty}
                </span>
              )}
            </div>

            {/* Deterministic Optimization Hints */}
            <div className="acf-spg-card" data-testid="profiler-hints-card">
              <h4 className="acf-spg-section-title">
                <WarningOutlined aria-hidden />
                {copy.profiler.hintsTitle}
              </h4>
              {profile.optimizationHints.length > 0 ? (
                <div className="acf-spg-hints-list">
                  {profile.optimizationHints.map((hint, idx) => (
                    <div
                      key={`${hint.code}-${idx}`}
                      className={`acf-spg-hint-chip acf-spg-hint-chip--${hint.severity}`}
                      data-testid={`profiler-hint-${hint.code}`}
                    >
                      <div className="acf-spg-row-between">
                        <span className="acf-spg-hint-title">{hint.title}</span>
                        <Space size={6} wrap>
                          <Tag className="acf-spg-mono">{hint.code}</Tag>
                          <Tag
                            color={
                              hint.severity === 'critical'
                                ? 'error'
                                : hint.severity === 'warn'
                                  ? 'warning'
                                  : 'processing'
                            }
                          >
                            {copy.profiler.severityLabels[hint.severity]}
                          </Tag>
                        </Space>
                      </div>
                      <span className="acf-spg-hint-detail">{hint.detail}</span>
                      <span className="acf-spg-hint-rec">
                        <strong>{copy.profiler.hintRecPrefix}</strong>
                        {hint.recommendation}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <span className="acf-spg-subtle" data-testid="profiler-hints-empty">
                  {copy.profiler.hintsEmpty}
                </span>
              )}
            </div>

            {/* Deterministic Profile SHA & Export Preview */}
            <div className="acf-spg-sha-bar" data-testid="profiler-sha-bar">
              <Space size={8} wrap>
                <span className="acf-spg-subtle">{copy.profiler.shaLabel}</span>
                <code className="acf-spg-mono" data-testid="profiler-sha256">
                  {shortSha256(profile.profileSha256)}
                </code>
                <Button
                  size="small"
                  type="text"
                  icon={<CopyOutlined aria-hidden />}
                  onClick={() => void handleCopyText(profile.profileSha256)}
                  data-testid="profiler-copy-sha-btn"
                >
                  {copy.profiler.copyShaBtn}
                </Button>
              </Space>
              {profile.generatedAt ? (
                <span className="acf-spg-subtle acf-spg-num">
                  {copy.profiler.generatedAtLabel} {formatDateTime(profile.generatedAt)}
                </span>
              ) : null}
            </div>

            {exportResult ? (
              <div className="acf-spg-card-raised" data-testid="profiler-export-result">
                <div className="acf-spg-row-between">
                  <Space size={8} wrap>
                    <CheckCircleOutlined style={{ color: 'var(--acf-spg-ok-ink)' }} aria-hidden />
                    <strong>{copy.profiler.exportResultTitle}</strong>
                    <Tag className="acf-spg-mono">{exportResult.filename}</Tag>
                  </Space>
                  <Space size={6} wrap>
                    <Button
                      size="small"
                      icon={<CopyOutlined aria-hidden />}
                      onClick={() => void handleCopyText(exportResult.markdown)}
                      data-testid="profiler-copy-markdown-btn"
                    >
                      {copy.profiler.copyMarkdownBtn}
                    </Button>
                    <Button
                      size="small"
                      type="primary"
                      icon={<DownloadOutlined aria-hidden />}
                      onClick={handleDownloadExport}
                      data-testid="profiler-download-markdown-btn"
                    >
                      {copy.profiler.downloadMdBtn}
                    </Button>
                  </Space>
                </div>

                <div className="acf-spg-row-between">
                  <Space size={12} wrap>
                    <span className="acf-spg-subtle acf-spg-mono">
                      {copy.profiler.shaLabel}={shortSha256(exportResult.profileSha256)}
                    </span>
                    {exportResult.markdownSha256 ? (
                      <span className="acf-spg-subtle acf-spg-mono">
                        {copy.profiler.markdownShaLabel}={shortSha256(exportResult.markdownSha256)}
                      </span>
                    ) : null}
                  </Space>
                  {exportResult.exportedAt ? (
                    <span className="acf-spg-subtle acf-spg-num">
                      {copy.profiler.exportedAtLabel} {formatDateTime(exportResult.exportedAt)}
                    </span>
                  ) : null}
                </div>

                <pre className="acf-spg-code-preview acf-spg-mono" data-testid="profiler-export-markdown">
                  {exportResult.markdown}
                </pre>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    );
  };

  // ── Tab 2 Render: RAG Citation & Grounding Faithfulness Verifier ─────────
  const renderGroundingTab = () => {
    const gauge = groundingResult ? computeGaugeArc(groundingResult.faithfulnessScore, 40) : null;

    return (
      <div className="acf-spg-stack" data-testid="grounding-verifier-tab">
        {/* Input Controls Card */}
        <div className="acf-spg-card">
          <div className="acf-spg-row-between">
            <h4 className="acf-spg-section-title">
              <SafetyCertificateOutlined aria-hidden />
              {copy.grounding.inputTitle}
            </h4>
            <Space size={6} wrap>
              {trimmedLatestReply ? (
                <Button
                  size="small"
                  onClick={handleUseLatestReply}
                  data-testid="grounding-use-latest-btn"
                >
                  {copy.grounding.useLatestReplyBtn}
                </Button>
              ) : null}
              <Button
                size="small"
                onClick={handleLoadStarter}
                data-testid="grounding-load-starter-btn"
              >
                {copy.grounding.loadStarterBtn}
              </Button>
            </Space>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="acf-spg-row-between">
              <label htmlFor="spg-reply-textarea" className="acf-spg-subtle">
                {copy.grounding.replyLabel}
              </label>
              <span className="acf-spg-subtle acf-spg-num">
                {groupDigits(replyText.length)} / {groupDigits(GROUNDING_MAX_REPLY_CHARS)}
              </span>
            </div>
            <Input.TextArea
              id="spg-reply-textarea"
              rows={4}
              maxLength={GROUNDING_MAX_REPLY_CHARS}
              value={replyText}
              onChange={(e) => {
                setReplyText(e.target.value);
                if (groundingError) setGroundingError(null);
              }}
              placeholder={copy.grounding.replyPlaceholder}
              data-testid="grounding-reply-input"
            />
          </div>

          {/* Inline Sources Editor */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="acf-spg-row-between">
              <span className="acf-spg-subtle">{copy.grounding.sourcesTitle}</span>
              <Button
                size="small"
                icon={<PlusOutlined aria-hidden />}
                disabled={inlineSources.length >= GROUNDING_MAX_INLINE_SOURCES}
                onClick={handleAddInlineSource}
                data-testid="grounding-add-source-btn"
              >
                {copy.grounding.addSourceBtn}
              </Button>
            </div>

            <div className="acf-spg-source-list">
              {inlineSources.map((src, idx) => (
                <div
                  key={src.id}
                  className="acf-spg-source-row"
                  data-testid={`grounding-inline-source-${idx}`}
                >
                  <div className="acf-spg-row-between">
                    <Space size={6} wrap style={{ flex: 1, minWidth: 200 }}>
                      <Tag color="blue" className="acf-spg-mono">
                        [{idx + 1}]
                      </Tag>
                      <Input
                        size="small"
                        style={{ maxWidth: 260 }}
                        maxLength={200}
                        value={src.title}
                        onChange={(e) =>
                          handleUpdateInlineSource(src.id, { title: e.target.value })
                        }
                        placeholder={copy.grounding.sourceTitlePlaceholder(idx + 1)}
                        data-testid={`grounding-source-title-${idx}`}
                      />
                    </Space>
                    <Space size={6}>
                      <Select<GroundingSensitivity>
                        size="small"
                        style={{ width: 118 }}
                        value={src.sensitivity}
                        onChange={(val) =>
                          handleUpdateInlineSource(src.id, { sensitivity: val })
                        }
                        options={[
                          { value: 'public', label: copy.grounding.sensitivityLabels.public },
                          { value: 'internal', label: copy.grounding.sensitivityLabels.internal },
                          {
                            value: 'confidential',
                            label: copy.grounding.sensitivityLabels.confidential,
                          },
                        ]}
                        data-testid={`grounding-source-sensitivity-${idx}`}
                      />
                      <Button
                        size="small"
                        type="text"
                        danger
                        icon={<DeleteOutlined aria-hidden />}
                        aria-label={copy.grounding.removeSourceAria}
                        onClick={() => handleRemoveInlineSource(src.id)}
                        data-testid={`grounding-remove-source-${idx}`}
                      />
                    </Space>
                  </div>
                  <Input.TextArea
                    rows={2}
                    maxLength={GROUNDING_MAX_REPLY_CHARS}
                    value={src.content}
                    onChange={(e) =>
                      handleUpdateInlineSource(src.id, { content: e.target.value })
                    }
                    placeholder={copy.grounding.sourceContentPlaceholder}
                    data-testid={`grounding-source-content-${idx}`}
                  />
                </div>
              ))}
            </div>
          </div>

          {/* Optional KB Doc UUIDs Input */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label htmlFor="spg-kb-docs-input" className="acf-spg-subtle">
              {copy.grounding.kbDocsLabel}
            </label>
            <Input
              id="spg-kb-docs-input"
              value={kbDocIdsInput}
              onChange={(e) => setKbDocIdsInput(e.target.value)}
              placeholder={copy.grounding.kbDocsPlaceholder}
              className="acf-spg-mono"
              data-testid="grounding-kb-doc-ids-input"
            />
            {parsedKbDocs.validIds.length > 0 ? (
              <span className="acf-spg-subtle" data-testid="grounding-kb-valid-count">
                {copy.grounding.kbDocsValidCount(parsedKbDocs.validIds.length)}
              </span>
            ) : null}
            {parsedKbDocs.invalidIds.length > 0 ? (
              <Alert
                type="warning"
                showIcon
                data-testid="grounding-kb-invalid-warn"
                title={copy.grounding.kbDocsInvalidWarn(
                  parsedKbDocs.invalidIds.join(copy.listSep),
                )}
              />
            ) : null}
            {parsedKbDocs.truncated ? (
              <Alert
                type="info"
                showIcon
                title={copy.grounding.kbDocsTruncatedWarn(GROUNDING_MAX_KB_DOC_IDS)}
              />
            ) : null}
          </div>

          <div className="acf-spg-row-between">
            <span className="acf-spg-subtle acf-spg-mono">POST /kb-retrieval/grounding/verify</span>
            <Button
              type="primary"
              icon={<SafetyCertificateOutlined aria-hidden />}
              loading={groundingLoading}
              onClick={() => void handleVerifyGrounding()}
              data-testid="grounding-verify-btn"
            >
              {groundingLoading ? copy.grounding.verifyingLabel : copy.grounding.verifyBtn}
            </Button>
          </div>
        </div>

        {groundingError ? (
          <Alert
            type="error"
            showIcon
            data-testid="grounding-error-alert"
            title={groundingError}
          />
        ) : null}

        {/* Verification Results */}
        {groundingResult && gauge ? (
          <>
            {/* Faithfulness Score Gauge & Verdict */}
            <div className="acf-spg-card" data-testid="grounding-score-card">
              <div className="acf-spg-row-between">
                <h4 className="acf-spg-section-title">{copy.grounding.scoreCardTitle}</h4>
                <span
                  className={`acf-spg-verdict-pill acf-spg-verdict-pill--${groundingResult.verdict}`}
                  data-testid="grounding-verdict-pill"
                >
                  {groundingResult.verdict === 'grounded' ? (
                    <CheckCircleOutlined aria-hidden />
                  ) : groundingResult.verdict === 'needs_review' ? (
                    <ExclamationCircleOutlined aria-hidden />
                  ) : (
                    <CloseCircleOutlined aria-hidden />
                  )}
                  {copy.grounding.verdictLabels[groundingResult.verdict]}
                </span>
              </div>

              <div className="acf-spg-grounding-hero">
                <div className="acf-spg-gauge-wrap">
                  <svg
                    width={104}
                    height={104}
                    viewBox="0 0 104 104"
                    className="acf-spg-gauge-svg"
                    role="img"
                    aria-label={copy.grounding.gaugeAria(gauge.clampedScore)}
                    data-testid="grounding-score-gauge"
                  >
                    <circle
                      cx={52}
                      cy={52}
                      r={40}
                      fill="none"
                      stroke="var(--acf-spg-border)"
                      strokeWidth={9}
                    />
                    <circle
                      cx={52}
                      cy={52}
                      r={40}
                      fill="none"
                      stroke={verdictStrokeVar(groundingResult.verdict)}
                      strokeWidth={9}
                      strokeLinecap="round"
                      strokeDasharray={gauge.circumference}
                      strokeDashoffset={gauge.dashOffset}
                      transform="rotate(-90 52 52)"
                      className="acf-spg-gauge-arc"
                    />
                    <text
                      x={52}
                      y={50}
                      textAnchor="middle"
                      fill="var(--acf-spg-ink)"
                      fontSize={22}
                      fontWeight={700}
                    >
                      {gauge.clampedScore}
                    </text>
                    <text
                      x={52}
                      y={66}
                      textAnchor="middle"
                      fill="var(--acf-spg-ink-2)"
                      fontSize={10}
                    >
                      / 100
                    </text>
                  </svg>
                </div>

                <div className="acf-spg-kpi-grid" style={{ flex: 1 }}>
                  <div className="acf-spg-kpi-card">
                    <span className="acf-spg-kpi-label">{copy.grounding.coverageLabel}</span>
                    <span className="acf-spg-kpi-value" data-testid="grounding-coverage-pct">
                      {groundingResult.citationCoveragePct.toFixed(1)}%
                    </span>
                    <span className="acf-spg-kpi-sub">
                      {copy.grounding.claimsSummaryLabel(
                        groundingResult.citedClaimCount,
                        groundingResult.totalClaims,
                      )}
                    </span>
                  </div>
                  <div className="acf-spg-kpi-card">
                    <span className="acf-spg-kpi-label">
                      {copy.grounding.claimStatusLabels.supported}
                    </span>
                    <span className="acf-spg-kpi-value" style={{ color: 'var(--acf-spg-ok-ink)' }}>
                      {groupDigits(groundingResult.supportedCount)}
                    </span>
                    <span className="acf-spg-kpi-sub">
                      {copy.grounding.claimStatusLabels.partially_supported}:{' '}
                      {groupDigits(groundingResult.partiallySupportedCount)}
                    </span>
                  </div>
                  <div className="acf-spg-kpi-card">
                    <span className="acf-spg-kpi-label">
                      {copy.grounding.claimStatusLabels.unsupported}
                    </span>
                    <span className="acf-spg-kpi-value" style={{ color: 'var(--acf-spg-danger-ink)' }}>
                      {groupDigits(groundingResult.unsupportedCount)}
                    </span>
                    <span className="acf-spg-kpi-sub">
                      {copy.grounding.claimStatusLabels.broken_citation}:{' '}
                      {groupDigits(groundingResult.brokenCitationCount)}
                    </span>
                  </div>
                </div>
              </div>

              {groundingResult.skippedKbDocCount > 0 ? (
                <Alert
                  type="info"
                  showIcon
                  data-testid="grounding-skipped-kb-alert"
                  title={copy.grounding.skippedKbNotice(groundingResult.skippedKbDocCount)}
                />
              ) : null}

              {groundingResult.maskedSourceCount > 0 ? (
                <Alert
                  type="info"
                  showIcon
                  icon={<LockOutlined aria-hidden />}
                  data-testid="grounding-masked-source-alert"
                  title={copy.grounding.maskedSourceNotice(groundingResult.maskedSourceCount)}
                />
              ) : null}

              {groundingResult.verifiedAt ? (
                <span className="acf-spg-subtle acf-spg-num">
                  {copy.grounding.verifiedAtLabel} {formatDateTime(groundingResult.verifiedAt)}
                </span>
              ) : null}
            </div>

            {/* Confidentiality & Secret Alerts */}
            {groundingResult.confidentialityAlerts.length > 0 ? (
              <div className="acf-spg-card" data-testid="grounding-confidentiality-alerts">
                <h4 className="acf-spg-section-title">
                  <LockOutlined aria-hidden />
                  {copy.grounding.alertsTitle} ({groundingResult.confidentialityAlerts.length})
                </h4>
                <div className="acf-spg-confidentiality-list">
                  {groundingResult.confidentialityAlerts.map((alert, idx) => (
                    <Alert
                      key={`${alert.kind}-${alert.claimIndex ?? 'x'}-${idx}`}
                      type={alert.severity === 'critical' ? 'error' : 'warning'}
                      showIcon
                      data-testid={`grounding-confidentiality-alert-${idx}`}
                      title={
                        <Space size={6} wrap>
                          <span>{copy.grounding.alertKindLabels[alert.kind]}</span>
                          <Tag color={alert.severity === 'critical' ? 'error' : 'warning'}>
                            {alert.severity}
                          </Tag>
                          {alert.claimIndex !== null ? (
                            <Tag>{copy.grounding.alertClaimPrefix(alert.claimIndex)}</Tag>
                          ) : null}
                          {alert.sourceIndex !== null ? (
                            <Tag>
                              {copy.grounding.alertSourcePrefix(
                                alert.sourceIndex,
                                alert.sourceTitle ?? '',
                              )}
                            </Tag>
                          ) : null}
                        </Space>
                      }
                      description={
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span>{alert.message}</span>
                          {alert.matchedLength !== null ? (
                            <span className="acf-spg-subtle">
                              {copy.grounding.alertMatchedLen(alert.matchedLength)}
                            </span>
                          ) : null}
                          {alert.redactedPreview ? (
                            <code className="acf-spg-mono" style={{ fontSize: 11 }}>
                              {alert.redactedPreview}
                            </code>
                          ) : null}
                        </div>
                      }
                    />
                  ))}
                </div>
              </div>
            ) : null}

            {/* Claim-by-Claim Cards */}
            <div className="acf-spg-card" data-testid="grounding-claims-card">
              <div className="acf-spg-row-between">
                <h4 className="acf-spg-section-title">
                  {copy.grounding.claimsTitle} ({groundingResult.claims.length})
                </h4>
                <div className="acf-spg-legend-strip" role="group" aria-label={copy.grounding.claimsTitle}>
                  <button
                    type="button"
                    className={`acf-spg-lane-pill${claimFilter === 'all' ? ' acf-spg-lane-pill--active' : ''}`}
                    onClick={() => setClaimFilter('all')}
                    data-testid="claim-filter-all"
                  >
                    {copy.grounding.filterAll} ({groundingResult.claims.length})
                  </button>
                  {(
                    [
                      ['supported', groundingResult.supportedCount],
                      ['partially_supported', groundingResult.partiallySupportedCount],
                      ['unsupported', groundingResult.unsupportedCount],
                      ['broken_citation', groundingResult.brokenCitationCount],
                    ] as Array<[GroundingClaimStatus, number]>
                  ).map(([status, count]) => (
                    <button
                      key={status}
                      type="button"
                      className={`acf-spg-lane-pill${claimFilter === status ? ' acf-spg-lane-pill--active' : ''}`}
                      onClick={() => setClaimFilter(status)}
                      data-testid={`claim-filter-${status}`}
                    >
                      {copy.grounding.claimStatusLabels[status]} ({count})
                    </button>
                  ))}
                </div>
              </div>

              {filteredClaims.length > 0 ? (
                <div className="acf-spg-claims-list">
                  {filteredClaims.map((claim) => (
                    <div
                      key={claim.index}
                      className={`acf-spg-claim-card acf-spg-claim-card--${claim.status}`}
                      data-testid={`grounding-claim-${claim.index}`}
                      data-claim-status={claim.status}
                    >
                      <div className="acf-spg-row-between">
                        <Space size={6} wrap>
                          <strong>{copy.grounding.claimOrdinal(claim.index)}</strong>
                          <span
                            className={`acf-spg-claim-badge acf-spg-claim-badge--${claim.status}`}
                            data-testid={`grounding-claim-status-${claim.index}`}
                          >
                            {copy.grounding.claimStatusLabels[claim.status]}
                          </span>
                          {claim.hasNumericMismatch ? (
                            <Tag color="error">{copy.grounding.numericMismatchBadge}</Tag>
                          ) : null}
                        </Space>
                        <Space size={6} wrap>
                          {claim.validCitations.map((citIdx) => (
                            <Tag key={`v-${citIdx}`} color="blue" className="acf-spg-mono">
                              {copy.grounding.validCitationTag(citIdx)}
                            </Tag>
                          ))}
                          {claim.brokenCitations.map((citIdx) => (
                            <Tag key={`b-${citIdx}`} color="magenta" className="acf-spg-mono">
                              {copy.grounding.brokenCitationTag(citIdx)}
                            </Tag>
                          ))}
                          <span className="acf-spg-subtle acf-spg-num">
                            {copy.grounding.overlapLabel(Math.round(claim.overlapScore * 100))}
                          </span>
                        </Space>
                      </div>

                      <p className="acf-spg-claim-text">{claim.text}</p>
                      {claim.reason ? (
                        <span className="acf-spg-subtle">{claim.reason}</span>
                      ) : null}

                      {claim.numericChecks.length > 0 ? (
                        <Space size={4} wrap>
                          {claim.numericChecks.map((chk, chkIdx) => (
                            <Tag
                              key={`${chk.kind}-${chk.value}-${chkIdx}`}
                              color={chk.matched ? 'success' : 'error'}
                              className="acf-spg-mono"
                            >
                              {chk.kind}: {chk.value}
                            </Tag>
                          ))}
                        </Space>
                      ) : null}

                      {claim.matchedTerms.length > 0 ? (
                        <div className="acf-spg-row-between" style={{ justifyContent: 'flex-start' }}>
                          <span className="acf-spg-subtle">{copy.grounding.matchedTermsLabel}</span>
                          <Space size={4} wrap>
                            {claim.matchedTerms.slice(0, 8).map((term) => (
                              <Tag key={term} className="acf-spg-mono">
                                {term}
                              </Tag>
                            ))}
                          </Space>
                        </div>
                      ) : null}

                      {claim.suggestedCitations.length > 0 ? (
                        <div
                          className="acf-spg-suggestion-box"
                          data-testid={`grounding-claim-suggestions-${claim.index}`}
                        >
                          <strong>{copy.grounding.suggestedMatchesLabel}</strong>
                          {claim.suggestedCitations.map((sug) => (
                            <div
                              key={`${claim.index}-sug-${sug.citationIndex}`}
                              className="acf-spg-row-between"
                            >
                              <Space size={6} wrap>
                                <Tag color="geekblue" className="acf-spg-mono">
                                  [{sug.citationIndex}]
                                </Tag>
                                <span>{sug.title}</span>
                                {sug.isMasked ? (
                                  <Tag icon={<LockOutlined aria-hidden />}>
                                    {copy.grounding.maskedBadge}
                                  </Tag>
                                ) : null}
                              </Space>
                              <span className="acf-spg-num">
                                {Math.round(sug.overlapScore * 100)}%
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : (
                <span className="acf-spg-subtle" data-testid="grounding-claims-empty">
                  {copy.grounding.claimsEmpty}
                </span>
              )}
            </div>

            {/* Resolved Sources Summary */}
            {groundingResult.sources.length > 0 ? (
              <div className="acf-spg-card" data-testid="grounding-resolved-sources">
                <h4 className="acf-spg-section-title">
                  {copy.grounding.resolvedSourcesTitle} ({groundingResult.sources.length})
                </h4>
                <div className="acf-spg-source-list">
                  {groundingResult.sources.map((src) => (
                    <div
                      key={`resolved-${src.citationIndex}`}
                      className="acf-spg-source-row"
                      data-testid={`grounding-resolved-source-${src.citationIndex}`}
                    >
                      <div className="acf-spg-row-between">
                        <Space size={6} wrap>
                          <Tag color="blue" className="acf-spg-mono">
                            [{src.citationIndex}]
                          </Tag>
                          <strong>{src.title}</strong>
                          <Tag>
                            {src.origin === 'kb_doc'
                              ? copy.grounding.originKbDoc
                              : copy.grounding.originInline}
                          </Tag>
                          <Tag color={src.sensitivity === 'confidential' ? 'warning' : 'default'}>
                            {copy.grounding.sensitivityLabels[src.sensitivity]}
                          </Tag>
                          {src.isMasked ? (
                            <Tag icon={<LockOutlined aria-hidden />}>
                              {copy.grounding.maskedBadge}
                            </Tag>
                          ) : null}
                        </Space>
                        <span className="acf-spg-subtle acf-spg-num">
                          {copy.grounding.citedByCountLabel(src.citedByCount)}
                        </span>
                      </div>
                      <span className="acf-spg-subtle">{src.snippet}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    );
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={isMobile ? '100%' : 860}
      destroyOnHidden
      data-testid="session-profiler-grounding-drawer"
      title={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <Space size={8} wrap>
            <FireOutlined style={{ color: 'var(--acf-color-primary)' }} aria-hidden />
            <span>{copy.title}</span>
            <span className="acf-spg-badge-pill">{copy.readOnlyBadge}</span>
          </Space>
          <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
            {copy.subtitle}
          </Text>
        </div>
      }
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button onClick={onClose} data-testid="session-profiler-close-btn">
            {copy.closeBtn}
          </Button>
        </div>
      }
    >
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as SessionProfilerTabKey)}
        items={[
          {
            key: 'flamegraph',
            label: (
              <span data-testid="profiler-tab-trigger">
                <FireOutlined aria-hidden /> {copy.tabs.flamegraph}
              </span>
            ),
            children: renderFlamegraphTab(),
          },
          {
            key: 'grounding',
            label: (
              <span data-testid="grounding-tab-trigger">
                <SafetyCertificateOutlined aria-hidden /> {copy.tabs.grounding}
              </span>
            ),
            children: renderGroundingTab(),
          },
        ]}
      />
    </Drawer>
  );
}

export default SessionProfilerAndGroundingDrawer;
