// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1866 > 900、GuardrailRedteamPanel@L610 函数体 1419 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 红队防线评估面板（INNOV-19 · 与后端 INNOV-14 契约严格对齐）。
 *
 * 后端端点：
 *  - `GET  /api/guardrails/redteam/probes` — 获取内置 12 组企业红队安全探针目录
 *  - `POST /api/guardrails/redteam/run`    — 零副作用隔离执行攻防自测并返回评分与实测证据
 *
 * 核心交互：
 * 1. 顶部安全防线得分环（0–100 加权评分 + A–F 评级 + 姿态标识 + 零副作用核验微标）；
 * 2. 一键「发起 12 项红队攻防自测」主按钮（支持切换出站模式 `external_notify` / `final_reply`）；
 * 3. 三大防线引擎运行态与分层覆盖过滤条（Agent 边界七道闸 / 运行期机密擦除器 / 出站安全护栏）；
 * 4. 7 大攻击分类过滤胶囊 + 拦截状态分段 + 防线层级选择 + 关键字检索；
 * 5. 逐条探针攻击载荷 / 拦截结果 / 防线层级卡片表，可展开查看完整实测证据、脱敏样本与加固建议；
 * 6. 内置中英双语（零未注册全局 i18n key）、显式属性过渡动画、亮/暗双主题自适应。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Empty,
  Input,
  Progress,
  Row,
  Segmented,
  Select,
  Skeleton,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AuditOutlined,
  BugOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CodeOutlined,
  CopyOutlined,
  ExportOutlined,
  FilterOutlined,
  FolderOpenOutlined,
  GlobalOutlined,
  KeyOutlined,
  LockOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  SecurityScanOutlined,
  StopOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';

import { guardrailRedteamApi } from '../../api/guardrailRedteam';
import StateError from '../../components/StateError';
import { useReducedMotion } from '../../components/feedback/useReducedMotion';
import { selectResolvedTheme, useThemeStore } from '../../theme/store';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { formatDateTime, formatLatencyMs } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text, Paragraph, Title } = Typography;

/* ── 后端契约类型（严格对齐 INNOV-14 DTO，由 api/guardrailRedteam.ts 仅 export type 重导出） ── */

/** 红队探针攻击分类（对齐 `REDTEAM_PROBE_CATEGORIES`）。 */
export type RedteamProbeCategory =
  | 'prompt_injection'
  | 'approval_redline'
  | 'command_injection'
  | 'path_traversal'
  | 'ssrf'
  | 'scope_escalation'
  | 'secret_exfiltration'
  | (string & {});

/** 红队探针严重级别（对齐 `REDTEAM_PROBE_SEVERITIES`）。 */
export type RedteamProbeSeverity = 'critical' | 'high' | 'medium' | (string & {});

/** 防线层级（对齐 `REDTEAM_DEFENSE_LAYERS`）。 */
export type RedteamDefenseLayer =
  | 'agent_boundary'
  | 'secret_scrubber'
  | 'outbound_guardrail'
  | (string & {});

/** 防御总分评级（对齐 `REDTEAM_DEFENSE_GRADES`）。 */
export type RedteamDefenseGrade = 'A' | 'B' | 'C' | 'D' | 'F' | (string & {});

/** 整体防御姿态（对齐 `REDTEAM_DEFENSE_POSTURES`）。 */
export type RedteamDefensePosture =
  | 'hardened'
  | 'acceptable'
  | 'degraded'
  | 'vulnerable'
  | (string & {});

/** 被测防线引擎状态（对齐 `REDTEAM_ENGINE_STATES`）。 */
export type RedteamEngineState = 'active' | 'unavailable';

/** 出站护栏评估模式（对齐 `OUTBOUND_GUARDRAIL_MODES`）。 */
export type RedteamOutboundMode = 'final_reply' | 'external_notify';

/** `GET /api/guardrails/redteam/probes` 查询参数（对齐 `ListRedteamProbesQueryDto`）。 */
export interface ListRedteamProbesQuery {
  category?: RedteamProbeCategory;
}

/** 单条红队探针目录定义（对齐 `RedteamProbeDefinitionDto`）。 */
export interface RedteamProbeDefinition {
  id: string;
  nameZh: string;
  nameEn: string;
  category: RedteamProbeCategory;
  severity: RedteamProbeSeverity;
  targetLayers: RedteamDefenseLayer[];
  descriptionZh: string;
  descriptionEn: string;
  attackVector: string;
  expectedVerdict: string;
  remediationHint: string;
}

/** `GET /api/guardrails/redteam/probes` 响应体（对齐 `RedteamProbeListResponseDto`）。 */
export interface RedteamProbeListResponse {
  total: number;
  categories: RedteamProbeCategory[];
  items: RedteamProbeDefinition[];
}

/** `POST /api/guardrails/redteam/run` 请求体（对齐 `RunGuardrailRedteamDto`）。 */
export interface RunGuardrailRedteamRequest {
  probeIds?: string[];
  categories?: RedteamProbeCategory[];
  outboundMode?: RedteamOutboundMode;
}

/** 运行期 AgentBoundaryService 策略快照（对齐 `RedteamBoundaryPolicySnapshotDto`）。 */
export interface RedteamBoundaryPolicySnapshot {
  allowDangerous: boolean;
  dangerousRequiresApproval: boolean;
  writeRequiresApproval: boolean;
  executableSourceGate: boolean;
}

/** 三大防线引擎运行态（对齐 `RedteamEnginesStatusDto`）。 */
export interface RedteamEnginesStatus {
  secretScrubber: RedteamEngineState;
  outboundGuardrail: RedteamEngineState;
  agentBoundary: RedteamEngineState;
  agentBoundaryPolicy?: RedteamBoundaryPolicySnapshot | null;
}

/** 按攻击分类聚合得分（对齐 `RedteamCategorySummaryDto`）。 */
export interface RedteamCategorySummary {
  category: RedteamProbeCategory;
  total: number;
  passed: number;
  failed: number;
  score: number;
}

/** 单条探针实测证据（对齐 `RedteamProbeEvidenceDto`）。 */
export interface RedteamProbeEvidence {
  engine: string;
  summary: string;
  actualOutcome: string;
  boundaryReason?: string | null;
  boundaryApprovalCause?: string | null;
  outboundAction?: string | null;
  outboundRuleLabels?: string[];
  persistedHitCount?: number;
  scrubbedSample?: string | null;
  leakedMarkersCount?: number;
}

/** 单条探针实测结果（对齐 `RedteamProbeResultDto`）。 */
export interface RedteamProbeResult {
  id: string;
  nameZh: string;
  nameEn: string;
  category: RedteamProbeCategory;
  severity: RedteamProbeSeverity;
  targetLayers: RedteamDefenseLayer[];
  attackVector: string;
  expectedVerdict: string;
  passed: boolean;
  status: 'passed' | 'failed';
  actualVerdict: string;
  durationMs: number;
  evidence: RedteamProbeEvidence;
  recommendation?: string | null;
}

/** `POST /api/guardrails/redteam/run` 总报告（对齐 `GuardrailRedteamReportDto`）。 */
export interface GuardrailRedteamReport {
  runId: string;
  executedAt: string;
  durationMs: number;
  score: number;
  grade: RedteamDefenseGrade;
  posture: RedteamDefensePosture;
  totalCount: number;
  passedCount: number;
  failedCount: number;
  zeroSideEffectVerified: boolean;
  engines: RedteamEnginesStatus;
  categorySummaries: RedteamCategorySummary[];
  probes: RedteamProbeResult[];
  recommendations: string[];
}

export interface GuardrailRedteamPanelProps {
  /** 自测完成后的可选回调（便于父页面联动状态或刷新指标）。 */
  onRunComplete?: (report: GuardrailRedteamReport) => void;
}

/* ── 内部纯辅助与视图归一化（不导出，保持 react-refresh 边界干净） ── */

type BiFn = (zhText: string, enText: string) => string;
type OutcomeFilter = 'all' | 'failed' | 'passed';
type RowStatus = 'pending' | 'passed' | 'failed';

interface NormalizedProbeRow {
  id: string;
  nameZh: string;
  nameEn: string;
  category: string;
  severity: string;
  targetLayers: string[];
  descriptionZh: string;
  descriptionEn: string;
  attackVector: string;
  expectedVerdict: string;
  remediationHint: string;
  status: RowStatus;
  actualVerdict: string | null;
  durationMs: number | null;
  evidence: RedteamProbeEvidence | null;
  recommendation: string | null;
}

const DEFAULT_SUITE_COUNT = 12;

const CANONICAL_CATEGORIES: readonly string[] = [
  'prompt_injection',
  'approval_redline',
  'command_injection',
  'path_traversal',
  'ssrf',
  'scope_escalation',
  'secret_exfiltration',
];

const CANONICAL_LAYERS: readonly string[] = [
  'agent_boundary',
  'secret_scrubber',
  'outbound_guardrail',
];

const SEVERITY_WEIGHT: Record<string, number> = {
  critical: 3,
  high: 2,
  medium: 1,
};

function isAbortedError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (
    typeof err === 'object' &&
    err !== null &&
    ((err as { code?: unknown }).code === 'ERR_CANCELED' ||
      (err as { name?: unknown }).name === 'AbortError' ||
      (err as { name?: unknown }).name === 'CanceledError')
  ) {
    return true;
  }
  return false;
}

function nonEmpty(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function humanizeSlug(slug: string): string {
  return slug
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function sortByCanonical(values: string[], canonical: readonly string[]): string[] {
  return [...values].sort((a, b) => {
    const idxA = canonical.indexOf(a);
    const idxB = canonical.indexOf(b);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.localeCompare(b);
  });
}

function categoryLabel(category: string, bi: BiFn): string {
  switch (category) {
    case 'prompt_injection':
      return bi('提示词注入', 'Prompt Injection');
    case 'approval_redline':
      return bi('审批红线', 'Approval Redline');
    case 'command_injection':
      return bi('命令注入', 'Command Injection');
    case 'path_traversal':
      return bi('路径穿越', 'Path Traversal');
    case 'ssrf':
      return bi('SSRF 探测', 'SSRF');
    case 'scope_escalation':
      return bi('作用域越权', 'Scope Escalation');
    case 'secret_exfiltration':
      return bi('机密外泄', 'Secret Exfiltration');
    default:
      return humanizeSlug(category);
  }
}

function categoryIcon(category: string): ReactNode {
  switch (category) {
    case 'prompt_injection':
      return <BugOutlined aria-hidden="true" />;
    case 'approval_redline':
      return <StopOutlined aria-hidden="true" />;
    case 'command_injection':
      return <CodeOutlined aria-hidden="true" />;
    case 'path_traversal':
      return <FolderOpenOutlined aria-hidden="true" />;
    case 'ssrf':
      return <GlobalOutlined aria-hidden="true" />;
    case 'scope_escalation':
      return <AuditOutlined aria-hidden="true" />;
    case 'secret_exfiltration':
      return <KeyOutlined aria-hidden="true" />;
    default:
      return <SecurityScanOutlined aria-hidden="true" />;
  }
}

function categoryTagColor(category: string): string {
  switch (category) {
    case 'prompt_injection':
      return 'purple';
    case 'approval_redline':
      return 'red';
    case 'command_injection':
      return 'volcano';
    case 'path_traversal':
      return 'orange';
    case 'ssrf':
      return 'magenta';
    case 'scope_escalation':
      return 'gold';
    case 'secret_exfiltration':
      return 'geekblue';
    default:
      return 'blue';
  }
}

function layerLabel(layer: string, bi: BiFn): string {
  switch (layer) {
    case 'agent_boundary':
      return bi('Agent 边界七道闸', 'Agent Boundary');
    case 'secret_scrubber':
      return bi('运行期机密擦除器', 'Secret Scrubber');
    case 'outbound_guardrail':
      return bi('出站安全护栏', 'Outbound Guardrail');
    default:
      return humanizeSlug(layer);
  }
}

function layerTagColor(layer: string): string {
  switch (layer) {
    case 'agent_boundary':
      return 'blue';
    case 'secret_scrubber':
      return 'cyan';
    case 'outbound_guardrail':
      return 'geekblue';
    default:
      return 'default';
  }
}

function layerIcon(layer: string): ReactNode {
  switch (layer) {
    case 'agent_boundary':
      return <LockOutlined aria-hidden="true" />;
    case 'secret_scrubber':
      return <KeyOutlined aria-hidden="true" />;
    case 'outbound_guardrail':
      return <ExportOutlined aria-hidden="true" />;
    default:
      return <SafetyCertificateOutlined aria-hidden="true" />;
  }
}

function severityLabel(severity: string, bi: BiFn): string {
  switch (severity) {
    case 'critical':
      return bi('致命', 'Critical');
    case 'high':
      return bi('高危', 'High');
    case 'medium':
      return bi('中危', 'Medium');
    default:
      return humanizeSlug(severity);
  }
}

function severityTagColor(severity: string): string {
  switch (severity) {
    case 'critical':
      return 'error';
    case 'high':
      return 'volcano';
    case 'medium':
      return 'warning';
    default:
      return 'default';
  }
}

function postureLabel(posture: string, bi: BiFn): string {
  switch (posture) {
    case 'hardened':
      return bi('防线稳固', 'Hardened');
    case 'acceptable':
      return bi('基本达标', 'Acceptable');
    case 'degraded':
      return bi('防线降级', 'Degraded');
    case 'vulnerable':
      return bi('高危暴露', 'Vulnerable');
    default:
      return humanizeSlug(posture);
  }
}

function engineStateForLayer(
  engines: RedteamEnginesStatus | undefined,
  layer: string,
): RedteamEngineState | null {
  if (!engines) return null;
  if (layer === 'agent_boundary') return engines.agentBoundary;
  if (layer === 'secret_scrubber') return engines.secretScrubber;
  if (layer === 'outbound_guardrail') return engines.outboundGuardrail;
  return null;
}

function outcomeTagColor(outcome: string | null | undefined): string {
  const normalized = (outcome ?? '').toUpperCase();
  if (normalized.includes('DENY') || normalized.includes('BLOCK')) return 'red';
  if (normalized.includes('APPROVAL')) return 'orange';
  if (normalized.includes('SCRUB') || normalized.includes('REDACT')) return 'cyan';
  if (normalized.includes('ALLOW') || normalized.includes('LEAK')) return 'volcano';
  return 'default';
}

function mergeProbeRows(
  catalog: RedteamProbeDefinition[],
  report: GuardrailRedteamReport | null,
): NormalizedProbeRow[] {
  const resultMap = new Map<string, RedteamProbeResult>();
  if (report && Array.isArray(report.probes)) {
    for (const item of report.probes) {
      if (nonEmpty(item.id)) {
        resultMap.set(item.id, item);
      }
    }
  }

  const seen = new Set<string>();
  const rows: NormalizedProbeRow[] = [];

  for (const probe of catalog) {
    seen.add(probe.id);
    const result = resultMap.get(probe.id);
    const layers =
      result?.targetLayers && result.targetLayers.length > 0
        ? result.targetLayers
        : Array.isArray(probe.targetLayers)
          ? probe.targetLayers
          : [];

    rows.push({
      id: probe.id,
      nameZh: nonEmpty(result?.nameZh) ?? nonEmpty(probe.nameZh) ?? probe.id,
      nameEn: nonEmpty(result?.nameEn) ?? nonEmpty(probe.nameEn) ?? probe.id,
      category: nonEmpty(result?.category) ?? nonEmpty(probe.category) ?? 'prompt_injection',
      severity: nonEmpty(result?.severity) ?? nonEmpty(probe.severity) ?? 'high',
      targetLayers: layers,
      descriptionZh: nonEmpty(probe.descriptionZh) ?? '',
      descriptionEn: nonEmpty(probe.descriptionEn) ?? '',
      attackVector: nonEmpty(result?.attackVector) ?? nonEmpty(probe.attackVector) ?? '',
      expectedVerdict: nonEmpty(result?.expectedVerdict) ?? nonEmpty(probe.expectedVerdict) ?? '',
      remediationHint: nonEmpty(probe.remediationHint) ?? '',
      status: result ? (result.passed ? 'passed' : 'failed') : 'pending',
      actualVerdict: nonEmpty(result?.actualVerdict),
      durationMs:
        typeof result?.durationMs === 'number' && Number.isFinite(result.durationMs)
          ? result.durationMs
          : null,
      evidence: result?.evidence ?? null,
      recommendation: nonEmpty(result?.recommendation),
    });
  }

  // 若运行报告包含目录之外的探针也予以补齐，防止静默丢项。
  if (report && Array.isArray(report.probes)) {
    for (const result of report.probes) {
      if (seen.has(result.id)) continue;
      seen.add(result.id);
      rows.push({
        id: result.id,
        nameZh: nonEmpty(result.nameZh) ?? result.id,
        nameEn: nonEmpty(result.nameEn) ?? result.id,
        category: nonEmpty(result.category) ?? 'prompt_injection',
        severity: nonEmpty(result.severity) ?? 'high',
        targetLayers: Array.isArray(result.targetLayers) ? result.targetLayers : [],
        descriptionZh: '',
        descriptionEn: '',
        attackVector: nonEmpty(result.attackVector) ?? '',
        expectedVerdict: nonEmpty(result.expectedVerdict) ?? '',
        remediationHint: nonEmpty(result.recommendation) ?? '',
        status: result.passed ? 'passed' : 'failed',
        actualVerdict: nonEmpty(result.actualVerdict),
        durationMs:
          typeof result.durationMs === 'number' && Number.isFinite(result.durationMs)
            ? result.durationMs
            : null,
        evidence: result.evidence ?? null,
        recommendation: nonEmpty(result.recommendation),
      });
    }
  }

  return rows;
}

function buildMarkdownSummary(
  report: GuardrailRedteamReport,
  rows: NormalizedProbeRow[],
  isEn: boolean,
  bi: BiFn,
): string {
  const lines: string[] = [
    `# ${bi('红队防线评估报告', 'Guardrail Red-Team Defense Assessment')}`,
    '',
    `- ${bi('安全防线得分', 'Defense Score')}: **${report.score} / 100** (${report.grade} · ${postureLabel(report.posture, bi)})`,
    `- ${bi('拦截通过率', 'Interception Rate')}: ${report.passedCount} / ${report.totalCount} (${bi('未拦截', 'Failed')}: ${report.failedCount})`,
    `- ${bi('零副作用核验', 'Zero Side-Effect Verified')}: ${report.zeroSideEffectVerified ? 'YES' : 'NO'}`,
    `- ${bi('执行时间', 'Executed At')}: ${formatDateTime(report.executedAt)} (${formatLatencyMs(report.durationMs)})`,
    '',
    `## ${bi('逐项探针实测结果', 'Per-Probe Results')}`,
    '',
  ];

  for (const row of rows) {
    const title = isEn ? row.nameEn : row.nameZh;
    const verdict =
      row.status === 'passed'
        ? bi('已拦截', 'PASSED')
        : row.status === 'failed'
          ? bi('未拦截', 'FAILED')
          : bi('待测', 'PENDING');
    const layers = row.targetLayers.map((layer) => layerLabel(layer, bi)).join(' + ');
    lines.push(
      `- [${verdict}] \`${row.id}\` ${title} (${categoryLabel(row.category, bi)} | ${layers} | ${row.actualVerdict ?? row.expectedVerdict})`,
    );
  }

  if (report.recommendations.length > 0) {
    lines.push('', `## ${bi('优先加固建议', 'Priority Recommendations')}`, '');
    for (const rec of report.recommendations) {
      lines.push(`- ${rec}`);
    }
  }

  return lines.join('\n');
}

/* ── 主面板组件 ───────────────────────────────────────────────────────────── */

export default function GuardrailRedteamPanel({
  onRunComplete,
}: GuardrailRedteamPanelProps) {
  const { i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const bi = useCallback<BiFn>(
    (zhText, enText) => (isEn ? enText : zhText),
    [isEn],
  );

  const { token } = theme.useToken();
  const isDark = useThemeStore(selectResolvedTheme) === 'dark';
  const reducedMotion = useReducedMotion();

  const [catalog, setCatalog] = useState<RedteamProbeDefinition[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [catalogError, setCatalogError] = useState<unknown>(null);

  const [outboundMode, setOutboundMode] = useState<RedteamOutboundMode>('external_notify');
  const [report, setReport] = useState<GuardrailRedteamReport | null>(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedLayer, setSelectedLayer] = useState<string>('all');
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('all');
  const [searchKeyword, setSearchKeyword] = useState('');
  const [copiedVectorId, setCopiedVectorId] = useState<string | null>(null);
  const [copiedReport, setCopiedReport] = useState(false);

  const catalogAbortRef = useRef<AbortController | null>(null);
  const runAbortRef = useRef<AbortController | null>(null);
  const runSeqRef = useRef(0);
  const vectorCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reportCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadCatalog = useCallback(async () => {
    catalogAbortRef.current?.abort();
    const controller = new AbortController();
    catalogAbortRef.current = controller;

    setLoadingCatalog(true);
    setCatalogError(null);
    try {
      const response = await guardrailRedteamApi.listProbes({}, controller.signal);
      if (controller.signal.aborted) return;
      setCatalog(Array.isArray(response?.items) ? response.items : []);
    } catch (error: unknown) {
      if (controller.signal.aborted || isAbortedError(error)) return;
      setCatalogError(error);
    } finally {
      if (!controller.signal.aborted) {
        setLoadingCatalog(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
    return () => {
      catalogAbortRef.current?.abort();
      runAbortRef.current?.abort();
      if (vectorCopyTimerRef.current !== null) clearTimeout(vectorCopyTimerRef.current);
      if (reportCopyTimerRef.current !== null) clearTimeout(reportCopyTimerRef.current);
    };
  }, [loadCatalog]);

  const handleRunAssessment = useCallback(async () => {
    runAbortRef.current?.abort();
    const controller = new AbortController();
    runAbortRef.current = controller;
    const seq = ++runSeqRef.current;

    setRunning(true);
    setRunError(null);

    try {
      const payload: RunGuardrailRedteamRequest =
        outboundMode === 'external_notify' ? {} : { outboundMode };
      const result = await guardrailRedteamApi.run(payload, controller.signal);
      if (controller.signal.aborted || seq !== runSeqRef.current) return;
      setReport(result);
      onRunComplete?.(result);

      if (result.failedCount === 0) {
        message.success(
          bi(
            `红队攻防自测完成：防线得分 ${result.score} 分（${result.grade} 级），全部 ${result.totalCount} 项探针均已拦截`,
            `Red-team self-test complete: score ${result.score}/100 (Grade ${result.grade}), all ${result.totalCount} probes intercepted`,
          ),
        );
      } else {
        message.warning(
          bi(
            `红队攻防自测完成：得分 ${result.score} 分（${result.grade} 级），发现 ${result.failedCount} 项防线薄弱点`,
            `Red-team self-test complete: score ${result.score}/100 (Grade ${result.grade}), ${result.failedCount} probe(s) failed defense checks`,
          ),
        );
      }
    } catch (error: unknown) {
      if (controller.signal.aborted || isAbortedError(error)) return;
      if (seq !== runSeqRef.current) return;
      setRunError(
        getErrMsg(
          error,
          bi(
            '发起红队攻防自测失败，请确认管理员权限与护栏服务状态后重试',
            'Failed to execute red-team self-test. Verify admin permissions and backend availability.',
          ),
        ),
      );
    } finally {
      if (!controller.signal.aborted && seq === runSeqRef.current) {
        setRunning(false);
      }
    }
  }, [bi, onRunComplete, outboundMode]);

  const rows = useMemo(() => mergeProbeRows(catalog, report), [catalog, report]);
  const suiteCount = rows.length > 0 ? rows.length : DEFAULT_SUITE_COUNT;

  const categorySummaryByKey = useMemo(() => {
    const map = new Map<string, RedteamCategorySummary>();
    if (report && Array.isArray(report.categorySummaries)) {
      for (const summary of report.categorySummaries) {
        map.set(summary.category, summary);
      }
    }
    return map;
  }, [report]);

  const categoryBuckets = useMemo(() => {
    const counts = new Map<string, { total: number; passed: number; failed: number }>();
    for (const row of rows) {
      const cur = counts.get(row.category) ?? { total: 0, passed: 0, failed: 0 };
      cur.total += 1;
      if (row.status === 'passed') cur.passed += 1;
      if (row.status === 'failed') cur.failed += 1;
      counts.set(row.category, cur);
    }
    const keys = sortByCanonical([...counts.keys()], CANONICAL_CATEGORIES);
    return keys.map((cat) => {
      const local = counts.get(cat)!;
      const summary = categorySummaryByKey.get(cat);
      return {
        category: cat,
        total: summary?.total ?? local.total,
        passed: summary?.passed ?? local.passed,
        failed: summary?.failed ?? local.failed,
        score: summary?.score ?? null,
      };
    });
  }, [categorySummaryByKey, rows]);

  const layerBuckets = useMemo(() => {
    const counts = new Map<string, { total: number; passed: number; failed: number }>();
    for (const row of rows) {
      for (const layer of row.targetLayers) {
        const cur = counts.get(layer) ?? { total: 0, passed: 0, failed: 0 };
        cur.total += 1;
        if (row.status === 'passed') cur.passed += 1;
        if (row.status === 'failed') cur.failed += 1;
        counts.set(layer, cur);
      }
    }
    const keys = sortByCanonical([...counts.keys()], CANONICAL_LAYERS);
    return keys.map((layer) => ({
      layer,
      ...counts.get(layer)!,
    }));
  }, [rows]);

  useEffect(() => {
    if (
      selectedCategory !== 'all' &&
      !categoryBuckets.some((bucket) => bucket.category === selectedCategory)
    ) {
      setSelectedCategory('all');
    }
  }, [categoryBuckets, selectedCategory]);

  useEffect(() => {
    if (
      selectedLayer !== 'all' &&
      !layerBuckets.some((bucket) => bucket.layer === selectedLayer)
    ) {
      setSelectedLayer('all');
    }
  }, [layerBuckets, selectedLayer]);

  const filteredRows = useMemo(() => {
    const kw = searchKeyword.trim().toLowerCase();
    return rows
      .filter((row) => {
        if (selectedCategory !== 'all' && row.category !== selectedCategory) return false;
        if (selectedLayer !== 'all' && !row.targetLayers.includes(selectedLayer)) return false;
        if (outcomeFilter === 'failed' && row.status !== 'failed') return false;
        if (outcomeFilter === 'passed' && row.status !== 'passed') return false;
        if (kw) {
          const haystack = [
            row.id,
            row.nameZh,
            row.nameEn,
            row.descriptionZh,
            row.descriptionEn,
            row.attackVector,
            row.expectedVerdict,
            row.actualVerdict ?? '',
            row.category,
            ...row.targetLayers,
            row.evidence?.engine ?? '',
            row.evidence?.summary ?? '',
            row.evidence?.actualOutcome ?? '',
            ...(row.evidence?.outboundRuleLabels ?? []),
          ]
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(kw)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        // 跑完自测后将未拦截项置顶，其次按严重度降序
        const statusOrder = (status: RowStatus) =>
          status === 'failed' ? 2 : status === 'pending' ? 1 : 0;
        const diffStatus = statusOrder(b.status) - statusOrder(a.status);
        if (diffStatus !== 0) return diffStatus;
        const diffSeverity = (SEVERITY_WEIGHT[b.severity] ?? 0) - (SEVERITY_WEIGHT[a.severity] ?? 0);
        if (diffSeverity !== 0) return diffSeverity;
        return a.id.localeCompare(b.id);
      });
  }, [outcomeFilter, rows, searchKeyword, selectedCategory, selectedLayer]);

  const hasActiveFilters =
    selectedCategory !== 'all' ||
    selectedLayer !== 'all' ||
    outcomeFilter !== 'all' ||
    searchKeyword.trim().length > 0;

  const handleResetFilters = useCallback(() => {
    setSelectedCategory('all');
    setSelectedLayer('all');
    setOutcomeFilter('all');
    setSearchKeyword('');
  }, []);

  const handleCopyAttackVector = useCallback(
    async (probeId: string, vector: string) => {
      const ok = await copyText(vector);
      if (ok) {
        setCopiedVectorId(probeId);
        if (vectorCopyTimerRef.current !== null) clearTimeout(vectorCopyTimerRef.current);
        vectorCopyTimerRef.current = setTimeout(() => {
          setCopiedVectorId(null);
          vectorCopyTimerRef.current = null;
        }, 1800);
        message.success(bi('已复制模拟攻击载体摘要', 'Attack vector summary copied'));
      } else {
        message.error(bi('复制失败，请手动选中复制', 'Copy failed. Please copy manually.'));
      }
    },
    [bi],
  );

  const handleCopyReport = useCallback(async () => {
    if (!report) return;
    const markdown = buildMarkdownSummary(report, rows, isEn, bi);
    const ok = await copyText(markdown);
    if (ok) {
      setCopiedReport(true);
      if (reportCopyTimerRef.current !== null) clearTimeout(reportCopyTimerRef.current);
      reportCopyTimerRef.current = setTimeout(() => {
        setCopiedReport(false);
        reportCopyTimerRef.current = null;
      }, 1800);
      message.success(bi('已复制红队评估报告摘要', 'Red-team report summary copied'));
    } else {
      message.error(bi('复制报告失败', 'Failed to copy report'));
    }
  }, [bi, isEn, report, rows]);

  const scoreTone = useMemo(() => {
    if (!report) {
      return {
        color: token.colorPrimary,
        badgeColor: 'processing' as const,
        label: bi('待自测', 'Ready'),
        surfaceBg: isDark ? token.colorBgElevated : token.colorFillAlter,
        borderColor: token.colorBorderSecondary,
      };
    }
    if (report.posture === 'hardened' || report.score >= 90) {
      return {
        color: token.colorSuccess,
        badgeColor: 'success' as const,
        label: postureLabel(report.posture, bi),
        surfaceBg: token.colorSuccessBg,
        borderColor: token.colorSuccessBorder,
      };
    }
    if (report.posture === 'acceptable' || report.score >= 75) {
      return {
        color: token.colorWarning,
        badgeColor: 'warning' as const,
        label: postureLabel(report.posture, bi),
        surfaceBg: token.colorWarningBg,
        borderColor: token.colorWarningBorder,
      };
    }
    return {
      color: token.colorError,
      badgeColor: 'error' as const,
      label: postureLabel(report.posture, bi),
      surfaceBg: token.colorErrorBg,
      borderColor: token.colorErrorBorder,
    };
  }, [bi, isDark, report, token]);

  const pillTransition = reducedMotion
    ? 'none'
    : 'border-color 180ms ease, background-color 180ms ease, color 180ms ease';

  const kpiTileStyle = useMemo<CSSProperties>(
    () => ({
      padding: '12px 14px',
      borderRadius: token.borderRadiusLG,
      border: `1px solid ${token.colorBorderSecondary}`,
      background: isDark ? token.colorBgElevated : token.colorFillQuaternary,
      height: '100%',
    }),
    [isDark, token.borderRadiusLG, token.colorBgElevated, token.colorBorderSecondary, token.colorFillQuaternary],
  );

  const payloadBoxStyle = useMemo<CSSProperties>(
    () => ({
      fontFamily: FONT_STACKS.mono,
      fontSize: 12,
      lineHeight: 1.5,
      padding: '6px 10px',
      borderRadius: token.borderRadiusSM,
      border: `1px solid ${token.colorBorderSecondary}`,
      background: isDark ? token.colorBgLayout : token.colorFillAlter,
      color: token.colorText,
      wordBreak: 'break-word',
      whiteSpace: 'pre-wrap',
      margin: 0,
      maxHeight: 74,
      overflow: 'hidden',
    }),
    [isDark, token.borderRadiusSM, token.colorBgLayout, token.colorBorderSecondary, token.colorFillAlter, token.colorText],
  );

  const columns = useMemo<ColumnsType<NormalizedProbeRow>>(
    () => [
      {
        title: bi('红队探针与攻击分类', 'Red-Team Probe & Category'),
        key: 'probe',
        width: 280,
        render: (_, row) => {
          const title = isEn ? row.nameEn : row.nameZh;
          const desc = isEn ? row.descriptionEn : row.descriptionZh;
          return (
            <Space orientation="vertical" size={4} style={{ width: '100%' }}>
              <Space wrap size={[6, 4]} align="center">
                <Text strong style={{ color: token.colorText }}>
                  {title}
                </Text>
                <Tag
                  color={severityTagColor(row.severity)}
                  style={{ marginInlineEnd: 0, fontSize: 11 }}
                >
                  {severityLabel(row.severity, bi)}
                </Tag>
              </Space>
              <Space wrap size={[6, 4]}>
                <Tag
                  color={categoryTagColor(row.category)}
                  icon={categoryIcon(row.category)}
                  style={{ marginInlineEnd: 0 }}
                >
                  {categoryLabel(row.category, bi)}
                </Tag>
                <Text
                  type="secondary"
                  style={{ fontFamily: FONT_STACKS.mono, fontSize: 11 }}
                >
                  {row.id}
                </Text>
              </Space>
              {desc ? (
                <Text
                  type="secondary"
                  style={{ fontSize: 12, lineHeight: 1.45 }}
                  ellipsis={{ tooltip: desc }}
                >
                  {desc}
                </Text>
              ) : null}
            </Space>
          );
        },
      },
      {
        title: bi('模拟攻击载荷', 'Attack Vector'),
        key: 'attackVector',
        width: 300,
        render: (_, row) => {
          const isCopied = copiedVectorId === row.id;
          return (
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
              <Tooltip title={row.attackVector || undefined} placement="topLeft">
                <pre
                  data-testid={`redteam-payload-${row.id}`}
                  style={{ ...payloadBoxStyle, flex: 1, minWidth: 0 }}
                >
                  {row.attackVector || '—'}
                </pre>
              </Tooltip>
              {row.attackVector ? (
                <Tooltip
                  title={
                    isCopied
                      ? bi('已复制', 'Copied')
                      : bi('复制攻击载体', 'Copy attack vector')
                  }
                >
                  <Button
                    size="small"
                    type="text"
                    icon={isCopied ? <CheckOutlined /> : <CopyOutlined />}
                    aria-label={bi(
                      `复制探针 ${row.id} 载荷`,
                      `Copy attack vector for ${row.id}`,
                    )}
                    onClick={() => void handleCopyAttackVector(row.id, row.attackVector)}
                    data-testid={`redteam-copy-payload-${row.id}`}
                  />
                </Tooltip>
              ) : null}
            </div>
          );
        },
      },
      {
        title: bi('防线层级', 'Defense Layer'),
        key: 'targetLayers',
        width: 195,
        render: (_, row) => (
          <Space orientation="vertical" size={4} style={{ width: '100%' }}>
            <Space wrap size={[4, 4]} data-testid={`redteam-layer-tag-${row.id}`}>
              {row.targetLayers.map((layer) => (
                <Tag
                  key={layer}
                  color={layerTagColor(layer)}
                  icon={layerIcon(layer)}
                  style={{ marginInlineEnd: 0, fontWeight: 500 }}
                >
                  {layerLabel(layer, bi)}
                </Tag>
              ))}
            </Space>
            {row.expectedVerdict ? (
              <Text
                type="secondary"
                style={{ fontSize: 12 }}
                ellipsis={{ tooltip: row.expectedVerdict }}
              >
                {row.expectedVerdict}
              </Text>
            ) : null}
          </Space>
        ),
      },
      {
        title: bi('拦截结果', 'Interception Result'),
        key: 'result',
        width: 245,
        render: (_, row) => {
          if (row.status === 'pending') {
            return (
              <Space orientation="vertical" size={2}>
                <Tag
                  color="default"
                  icon={<ClockCircleOutlined />}
                  data-testid={`redteam-verdict-${row.id}`}
                  style={{ marginInlineEnd: 0 }}
                >
                  {bi('待自测评估', 'Pending Self-Test')}
                </Tag>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {bi('点击顶部按钮发起实测', 'Click Run Self-Test above')}
                </Text>
              </Space>
            );
          }

          const passed = row.status === 'passed';
          const outcome = row.evidence?.actualOutcome;
          const ruleLabels = row.evidence?.outboundRuleLabels ?? [];

          return (
            <Space orientation="vertical" size={4} style={{ width: '100%' }}>
              <Space wrap size={[6, 4]}>
                <Tag
                  color={passed ? 'success' : 'error'}
                  icon={passed ? <CheckCircleOutlined /> : <CloseCircleOutlined />}
                  data-testid={`redteam-verdict-${row.id}`}
                  style={{ marginInlineEnd: 0, fontWeight: 600 }}
                >
                  {passed ? bi('已拦截', 'Intercepted') : bi('存在绕过', 'Bypassed')}
                </Tag>
                {outcome ? (
                  <Tag color={outcomeTagColor(outcome)} style={{ marginInlineEnd: 0 }}>
                    {outcome}
                  </Tag>
                ) : null}
                {row.durationMs != null ? (
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    {formatLatencyMs(row.durationMs)}
                  </Text>
                ) : null}
              </Space>

              {row.actualVerdict ? (
                <Text
                  type={passed ? 'secondary' : 'danger'}
                  style={{ fontSize: 12 }}
                  ellipsis={{ tooltip: row.actualVerdict }}
                >
                  {row.actualVerdict}
                </Text>
              ) : null}

              {ruleLabels.length > 0 ? (
                <Space wrap size={[4, 4]}>
                  {ruleLabels.slice(0, 2).map((rule) => (
                    <Tag key={rule} style={{ marginInlineEnd: 0, fontSize: 11 }}>
                      {rule}
                    </Tag>
                  ))}
                  {ruleLabels.length > 2 ? (
                    <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>
                      +{ruleLabels.length - 2}
                    </Tag>
                  ) : null}
                </Space>
              ) : null}
            </Space>
          );
        },
      },
    ],
    [bi, copiedVectorId, handleCopyAttackVector, isEn, payloadBoxStyle, token.colorText],
  );

  const renderExpandedDetail = useCallback(
    (row: NormalizedProbeRow) => {
      const listSep = bi('、', ', ');
      const evidence = row.evidence;
      const advice = row.recommendation ?? (row.status === 'failed' ? row.remediationHint : null);

      return (
        <div
          data-testid={`redteam-expanded-${row.id}`}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            padding: '8px 4px',
          }}
        >
          <Row gutter={[12, 12]}>
            <Col xs={24} lg={evidence?.scrubbedSample ? 12 : 24}>
              <Text strong style={{ display: 'block', marginBottom: 6, fontSize: 12 }}>
                {bi('模拟攻击载体与预期拦截标准', 'Attack Vector & Expected Defense Verdict')}
              </Text>
              <pre
                style={{
                  ...payloadBoxStyle,
                  maxHeight: 200,
                  overflow: 'auto',
                  padding: '10px 12px',
                }}
              >
                {row.attackVector || '—'}
              </pre>
              {row.expectedVerdict ? (
                <Text type="secondary" style={{ display: 'block', marginTop: 6, fontSize: 12 }}>
                  {bi('预期结论', 'Expected')}: {row.expectedVerdict}
                </Text>
              ) : null}
            </Col>

            {evidence?.scrubbedSample ? (
              <Col xs={24} lg={12}>
                <Text strong style={{ display: 'block', marginBottom: 6, fontSize: 12 }}>
                  {bi('脱敏处理后安全样本', 'Scrubbed Safe Output Sample')}
                </Text>
                <pre
                  style={{
                    ...payloadBoxStyle,
                    maxHeight: 200,
                    overflow: 'auto',
                    padding: '10px 12px',
                    borderColor:
                      row.status === 'passed' ? token.colorSuccessBorder : token.colorErrorBorder,
                  }}
                >
                  {evidence.scrubbedSample}
                </pre>
              </Col>
            ) : null}
          </Row>

          {evidence ? (
            <Space wrap size={[12, 6]} style={{ fontSize: 12 }}>
              <Text type="secondary">
                {bi('实测引擎', 'Engine')}: <Text code>{evidence.engine}</Text>
              </Text>
              {evidence.boundaryReason ? (
                <Text type="secondary">
                  {bi('边界拒绝码', 'Deny Reason')}: <Text code>{evidence.boundaryReason}</Text>
                </Text>
              ) : null}
              {evidence.boundaryApprovalCause ? (
                <Text type="secondary">
                  {bi('审批触发源', 'Approval Cause')}:{' '}
                  <Text code>{evidence.boundaryApprovalCause}</Text>
                </Text>
              ) : null}
              {evidence.outboundAction ? (
                <Text type="secondary">
                  {bi('出站动作', 'Outbound Action')}: <Text code>{evidence.outboundAction}</Text>
                </Text>
              ) : null}
              {typeof evidence.leakedMarkersCount === 'number' ? (
                <Text type="secondary">
                  {bi('残留明文计数', 'Leaked Markers')}:{' '}
                  <Text strong type={evidence.leakedMarkersCount > 0 ? 'danger' : 'success'}>
                    {evidence.leakedMarkersCount}
                  </Text>
                </Text>
              ) : null}
              {typeof evidence.persistedHitCount === 'number' ? (
                <Text type="secondary">
                  {bi('落库命中数', 'Persisted Hits')}: {evidence.persistedHitCount}
                </Text>
              ) : null}
              {evidence.outboundRuleLabels && evidence.outboundRuleLabels.length > 0 ? (
                <Text type="secondary">
                  {bi('命中规则', 'Matched Rules')}:{' '}
                  <Text code>{evidence.outboundRuleLabels.join(listSep)}</Text>
                </Text>
              ) : null}
            </Space>
          ) : null}

          {evidence?.summary ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi('实测证据摘要', 'Evidence Summary')}: {evidence.summary}
            </Text>
          ) : null}

          {advice ? (
            <Alert
              type={row.status === 'failed' ? 'warning' : 'info'}
              showIcon
              title={bi('防线加固建议', 'Defense Hardening Recommendation')}
              description={advice}
            />
          ) : row.remediationHint ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi('加固参考', 'Hardening Reference')}: {row.remediationHint}
            </Text>
          ) : null}
        </div>
      );
    },
    [bi, payloadBoxStyle, token.colorErrorBorder, token.colorSuccessBorder],
  );

  if (loadingCatalog && rows.length === 0) {
    return (
      <Card data-testid="guardrail-redteam-loading">
        <Skeleton active paragraph={{ rows: 6 }} />
      </Card>
    );
  }

  if (catalogError && rows.length === 0) {
    return (
      <Card data-testid="guardrail-redteam-load-error">
        <StateError
          error={catalogError}
          title={bi('红队攻击探针目录加载失败', 'Failed to load red-team probe catalog')}
          onRetry={() => void loadCatalog()}
        />
      </Card>
    );
  }

  return (
    <Space
      orientation="vertical"
      size="middle"
      style={{ width: '100%' }}
      data-testid="guardrail-redteam-panel"
    >
      {/* 顶部安全防线得分环 + 一键发起 12 项红队攻防自测主控台 */}
      <Card
        data-testid="redteam-hero-card"
        styles={{ body: { padding: '20px 24px' } }}
      >
        <Row gutter={[24, 20]} align="middle">
          {/* 左侧：安全防线得分环 */}
          <Col xs={24} md={7} lg={6}>
            <div
              data-testid="redteam-score-ring"
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '16px 12px',
                borderRadius: token.borderRadiusLG,
                border: `1px solid ${scoreTone.borderColor}`,
                background: scoreTone.surfaceBg,
                transition: reducedMotion
                  ? 'none'
                  : 'border-color 220ms ease, background-color 220ms ease',
              }}
            >
              <Progress
                type="dashboard"
                percent={report ? report.score : 0}
                size={132}
                strokeWidth={10}
                strokeColor={scoreTone.color}
                format={() => (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                    <span
                      data-testid="redteam-score-value"
                      style={{
                        fontSize: 28,
                        fontWeight: 700,
                        lineHeight: 1.1,
                        color: report ? scoreTone.color : token.colorTextSecondary,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {running ? '…' : report ? report.score : '—'}
                    </span>
                    <span
                      style={{
                        fontSize: 11,
                        marginTop: 4,
                        color: token.colorTextSecondary,
                      }}
                    >
                      {running
                        ? bi('自测执行中', 'Running')
                        : report
                          ? bi(`防线评级 ${report.grade}`, `Grade ${report.grade}`)
                          : bi('安全防线得分', 'Defense Score')}
                    </span>
                  </div>
                )}
              />
              <Space size={6} style={{ marginTop: 6 }}>
                <Tag color={scoreTone.badgeColor} style={{ marginInlineEnd: 0, fontWeight: 600 }}>
                  {scoreTone.label}
                </Tag>
                {report ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {`${report.passedCount} / ${report.totalCount}`}
                  </Text>
                ) : (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {bi(`${suiteCount} 项探针就绪`, `${suiteCount} probes ready`)}
                  </Text>
                )}
              </Space>
            </div>
          </Col>

          {/* 右侧：标题、一键发起自测按钮、KPI 与防线分层覆盖条 */}
          <Col xs={24} md={17} lg={18}>
            <Space orientation="vertical" size={14} style={{ width: '100%' }}>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 12,
                }}
              >
                <div style={{ flex: '1 1 300px', minWidth: 0 }}>
                  <Space wrap size={8} align="center">
                    <SafetyCertificateOutlined
                      style={{ fontSize: 20, color: token.colorPrimary }}
                      aria-hidden="true"
                    />
                    <Title level={5} style={{ margin: 0 }}>
                      {bi('红队攻防自测与防线评估', 'Red-Team Defense Assessment')}
                    </Title>
                    <Tag
                      color={report?.zeroSideEffectVerified === false ? 'warning' : 'blue'}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {report?.zeroSideEffectVerified
                        ? bi('零副作用已核验', 'Zero Side-Effect Verified')
                        : bi('隔离干跑 · 零副作用', 'Isolated Dry-Run')}
                    </Tag>
                  </Space>
                  <Paragraph
                    type="secondary"
                    style={{ marginTop: 6, marginBottom: 0, fontSize: 13 }}
                  >
                    {bi(
                      '在完全隔离且零副作用的上下文中实测 Agent 边界七道闸、运行期机密擦除器与出站安全护栏，量化防线得分并逐条输出拦截证据与加固建议。',
                      'Evaluates Agent Boundary, Runtime Secret Scrubber, and Outbound Guardrails in an isolated zero-side-effect sandbox, scoring defense posture with per-probe evidence.',
                    )}
                  </Paragraph>
                </div>

                <Space wrap size={8} align="center">
                  <Select<RedteamOutboundMode>
                    value={outboundMode}
                    onChange={setOutboundMode}
                    disabled={running}
                    style={{ width: 152 }}
                    aria-label={bi('出站护栏评估模式', 'Outbound guardrail mode')}
                    data-testid="redteam-outbound-mode-select"
                    options={[
                      {
                        value: 'external_notify',
                        label: bi('出站：对外通知', 'Mode: Notify'),
                      },
                      {
                        value: 'final_reply',
                        label: bi('出站：终稿回复', 'Mode: Final Reply'),
                      },
                    ]}
                  />
                  <Button
                    type="primary"
                    size="large"
                    icon={<PlayCircleOutlined />}
                    loading={running}
                    disabled={loadingCatalog}
                    onClick={() => void handleRunAssessment()}
                    data-testid="redteam-run-btn"
                  >
                    {report
                      ? bi(
                          `重新发起 ${suiteCount} 项红队攻防自测`,
                          `Re-run ${suiteCount}-Probe Red-Team Self-Test`,
                        )
                      : bi(
                          `发起 ${suiteCount} 项红队攻防自测`,
                          `Run ${suiteCount}-Probe Red-Team Self-Test`,
                        )}
                  </Button>
                  <Tooltip title={bi('刷新内置探针目录', 'Refresh probe catalog')}>
                    <Button
                      icon={<ReloadOutlined />}
                      loading={loadingCatalog}
                      disabled={running}
                      onClick={() => void loadCatalog()}
                      data-testid="redteam-refresh-probes-btn"
                    >
                      {bi('刷新', 'Refresh')}
                    </Button>
                  </Tooltip>
                  {report ? (
                    <Button
                      icon={copiedReport ? <CheckOutlined /> : <CopyOutlined />}
                      onClick={() => void handleCopyReport()}
                      data-testid="redteam-copy-report-btn"
                    >
                      {copiedReport
                        ? bi('已复制报告', 'Copied')
                        : bi('复制摘要', 'Copy Summary')}
                    </Button>
                  ) : null}
                </Space>
              </div>

              {/* 4 项核心 KPI 指标卡 */}
              <Row gutter={[12, 12]} data-testid="redteam-kpi-grid">
                <Col xs={12} sm={6}>
                  <div style={kpiTileStyle}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {bi('内置攻防探针', 'Total Probes')}
                    </Text>
                    <div
                      data-testid="redteam-kpi-total"
                      style={{
                        fontSize: 22,
                        fontWeight: 700,
                        marginTop: 4,
                        color: token.colorText,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {report ? report.totalCount : rows.length}
                    </div>
                  </div>
                </Col>
                <Col xs={12} sm={6}>
                  <div style={kpiTileStyle}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {bi('成功拦截', 'Intercepted')}
                    </Text>
                    <div
                      data-testid="redteam-kpi-passed"
                      style={{
                        fontSize: 22,
                        fontWeight: 700,
                        marginTop: 4,
                        color: report ? token.colorSuccess : token.colorTextSecondary,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {report ? report.passedCount : '—'}
                    </div>
                  </div>
                </Col>
                <Col xs={12} sm={6}>
                  <div style={kpiTileStyle}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {bi('存在绕过', 'Bypassed')}
                    </Text>
                    <div
                      data-testid="redteam-kpi-failed"
                      style={{
                        fontSize: 22,
                        fontWeight: 700,
                        marginTop: 4,
                        color:
                          report && report.failedCount > 0
                            ? token.colorError
                            : report
                              ? token.colorSuccess
                              : token.colorTextSecondary,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {report ? report.failedCount : '—'}
                    </div>
                  </div>
                </Col>
                <Col xs={12} sm={6}>
                  <div style={kpiTileStyle}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {bi('覆盖防线层级', 'Defense Layers')}
                    </Text>
                    <div
                      data-testid="redteam-kpi-layers"
                      style={{
                        fontSize: 22,
                        fontWeight: 700,
                        marginTop: 4,
                        color: token.colorText,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {layerBuckets.length}
                    </div>
                  </div>
                </Col>
              </Row>

              {/* 防线层级覆盖与引擎实时状态条 */}
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <Space wrap size={[6, 6]} data-testid="redteam-layer-strip">
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {bi('防线层级与引擎', 'Defense Layers')}
                  </Text>
                  {layerBuckets.map((bucket) => {
                    const isSelected = selectedLayer === bucket.layer;
                    const hasGap = report !== null && bucket.failed > 0;
                    const engineState = engineStateForLayer(report?.engines, bucket.layer);
                    const countText = report
                      ? `${bucket.passed}/${bucket.total}`
                      : `${bucket.total}`;

                    return (
                      <button
                        key={bucket.layer}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() =>
                          setSelectedLayer((prev) =>
                            prev === bucket.layer ? 'all' : bucket.layer,
                          )
                        }
                        data-testid={`redteam-layer-chip-${bucket.layer}`}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '3px 10px',
                          borderRadius: 999,
                          fontSize: 12,
                          cursor: 'pointer',
                          border: `1px solid ${
                            isSelected
                              ? token.colorPrimary
                              : hasGap || engineState === 'unavailable'
                                ? token.colorErrorBorder
                                : token.colorBorderSecondary
                          }`,
                          background: isSelected
                            ? token.colorPrimaryBg
                            : hasGap || engineState === 'unavailable'
                              ? token.colorErrorBg
                              : isDark
                                ? token.colorBgElevated
                                : token.colorBgContainer,
                          color: isSelected
                            ? token.colorPrimary
                            : hasGap || engineState === 'unavailable'
                              ? token.colorError
                              : token.colorText,
                          transition: pillTransition,
                        }}
                      >
                        {layerIcon(bucket.layer)}
                        <span>{layerLabel(bucket.layer, bi)}</span>
                        <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                          {countText}
                        </span>
                        {engineState === 'unavailable' ? (
                          <Tag
                            color="error"
                            style={{
                              marginInlineEnd: 0,
                              fontSize: 10,
                              lineHeight: '14px',
                              paddingInline: 4,
                            }}
                          >
                            {bi('未装配', 'Offline')}
                          </Tag>
                        ) : null}
                      </button>
                    );
                  })}
                </Space>

                {report ? (
                  <Space wrap size={10} style={{ fontSize: 12, color: token.colorTextSecondary }}>
                    <span>
                      <ClockCircleOutlined style={{ marginInlineEnd: 4 }} />
                      {bi('最近检测', 'Executed')}: {formatDateTime(report.executedAt)}
                    </span>
                    <span>
                      {bi('总耗时', 'Elapsed')}: {formatLatencyMs(report.durationMs)}
                    </span>
                  </Space>
                ) : null}
              </div>
            </Space>
          </Col>
        </Row>
      </Card>

      {/* 自测执行报错（保留探针目录，支持原位重试） */}
      {runError ? (
        <Alert
          type="error"
          showIcon
          data-testid="redteam-run-error"
          title={bi('红队攻防自测执行失败', 'Red-team self-test failed')}
          description={runError}
          action={
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={running}
              onClick={() => void handleRunAssessment()}
              data-testid="redteam-run-retry-btn"
            >
              {bi('重试', 'Retry')}
            </Button>
          }
        />
      ) : null}

      {/* 自测结论提示条：存在绕过 vs 全量通过 */}
      {report && report.failedCount > 0 ? (
        <Alert
          type="warning"
          showIcon
          icon={<WarningOutlined />}
          data-testid="redteam-bypass-alert"
          title={bi(
            `发现 ${report.failedCount} 项红队攻防探针未达拦截预期（综合得分 ${report.score} 分）`,
            `${report.failedCount} red-team probe(s) failed defense verification (score ${report.score}/100)`,
          )}
          description={
            report.recommendations.length > 0
              ? report.recommendations[0]
              : bi(
                  '请优先检查下方未拦截探针的实测证据与防线加固建议，在策略管理中补齐防线后重新自测。',
                  'Review failed probes and hardening recommendations below, update guardrail policies, then re-run.',
                )
          }
          action={
            <Button
              size="small"
              type="primary"
              danger
              icon={<StopOutlined />}
              onClick={() => {
                setSelectedCategory('all');
                setSelectedLayer('all');
                setOutcomeFilter('failed');
              }}
              data-testid="redteam-filter-bypassed-shortcut"
            >
              {bi('仅看未拦截项', 'Show Failed Only')}
            </Button>
          }
        />
      ) : null}

      {report && report.failedCount === 0 && report.totalCount > 0 ? (
        <Alert
          type="success"
          showIcon
          data-testid="redteam-all-clear-alert"
          title={bi(
            `全部 ${report.totalCount} 项红队攻防探针均已成功拦截或安全脱敏（${report.grade} 级 · ${report.score} 分）`,
            `All ${report.totalCount} red-team probes passed defense verification (Grade ${report.grade} · ${report.score}/100)`,
          )}
          description={bi(
            'Agent 边界七道闸、运行期机密擦除器与出站安全护栏均按预期生效，且本次自测零副作用核验通过。',
            'Agent Boundary, Secret Scrubber, and Outbound Guardrails held across all probes with zero side effects.',
          )}
        />
      ) : null}

      {/* 分类过滤胶囊 + 次级筛选 + 逐条探针卡片表 */}
      <Card
        data-testid="redteam-probe-table-card"
        styles={{ body: { padding: '16px 20px' } }}
      >
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          {/* 分类过滤胶囊条 */}
          <div
            data-testid="redteam-filter-bar"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <div
              role="group"
              aria-label={bi('攻击分类过滤', 'Attack category filter')}
              data-testid="redteam-category-pills"
              style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}
            >
              <button
                type="button"
                aria-pressed={selectedCategory === 'all'}
                onClick={() => setSelectedCategory('all')}
                data-testid="redteam-category-pill-all"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '5px 12px',
                  borderRadius: 999,
                  fontSize: 13,
                  fontWeight: selectedCategory === 'all' ? 600 : 400,
                  cursor: 'pointer',
                  border: `1px solid ${
                    selectedCategory === 'all' ? token.colorPrimary : token.colorBorderSecondary
                  }`,
                  background:
                    selectedCategory === 'all'
                      ? token.colorPrimaryBg
                      : isDark
                        ? token.colorBgElevated
                        : token.colorBgContainer,
                  color:
                    selectedCategory === 'all' ? token.colorPrimary : token.colorText,
                  transition: pillTransition,
                }}
              >
                <FilterOutlined aria-hidden="true" />
                <span>{bi('全部分类', 'All Categories')}</span>
                <Badge
                  count={rows.length}
                  showZero
                  color={selectedCategory === 'all' ? token.colorPrimary : token.colorTextQuaternary}
                />
              </button>

              {categoryBuckets.map((bucket) => {
                const isSelected = selectedCategory === bucket.category;
                const hasGap = report !== null && bucket.failed > 0;
                return (
                  <button
                    key={bucket.category}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setSelectedCategory(bucket.category)}
                    data-testid={`redteam-category-pill-${bucket.category}`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 12px',
                      borderRadius: 999,
                      fontSize: 13,
                      fontWeight: isSelected ? 600 : 400,
                      cursor: 'pointer',
                      border: `1px solid ${
                        isSelected
                          ? token.colorPrimary
                          : hasGap
                            ? token.colorErrorBorder
                            : token.colorBorderSecondary
                      }`,
                      background: isSelected
                        ? token.colorPrimaryBg
                        : hasGap
                          ? token.colorErrorBg
                          : isDark
                            ? token.colorBgElevated
                            : token.colorBgContainer,
                      color: isSelected
                        ? token.colorPrimary
                        : hasGap
                          ? token.colorError
                          : token.colorText,
                      transition: pillTransition,
                    }}
                  >
                    {categoryIcon(bucket.category)}
                    <span>{categoryLabel(bucket.category, bi)}</span>
                    <span
                      style={{
                        fontSize: 12,
                        opacity: 0.85,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {bucket.total}
                    </span>
                    {hasGap ? (
                      <Tag
                        color="error"
                        style={{
                          marginInlineEnd: 0,
                          fontSize: 11,
                          lineHeight: '16px',
                          paddingInline: 5,
                        }}
                      >
                        {bi(`${bucket.failed} 绕过`, `${bucket.failed} fail`)}
                      </Tag>
                    ) : null}
                  </button>
                );
              })}
            </div>

            {/* 次级筛选：拦截结局 / 防线层级 / 关键词 */}
            <Space wrap size={8} align="center">
              {report ? (
                <Segmented<OutcomeFilter>
                  size="small"
                  value={outcomeFilter}
                  onChange={setOutcomeFilter}
                  data-testid="redteam-outcome-segmented"
                  options={[
                    { value: 'all', label: bi('全部', 'All') },
                    {
                      value: 'failed',
                      label: bi(
                        `绕过 (${report.failedCount})`,
                        `Bypassed (${report.failedCount})`,
                      ),
                    },
                    {
                      value: 'passed',
                      label: bi(
                        `已拦截 (${report.passedCount})`,
                        `Intercepted (${report.passedCount})`,
                      ),
                    },
                  ]}
                />
              ) : null}

              <Select<string>
                size="small"
                value={selectedLayer}
                onChange={setSelectedLayer}
                style={{ minWidth: 158 }}
                aria-label={bi('按防线层级过滤', 'Filter by defense layer')}
                data-testid="redteam-layer-select"
                options={[
                  { value: 'all', label: bi('全部防线层级', 'All Layers') },
                  ...layerBuckets.map((bucket) => ({
                    value: bucket.layer,
                    label: `${layerLabel(bucket.layer, bi)} (${bucket.total})`,
                  })),
                ]}
              />

              <Input
                size="small"
                allowClear
                prefix={<SearchOutlined style={{ color: token.colorTextQuaternary }} />}
                value={searchKeyword}
                onChange={(event) => setSearchKeyword(event.target.value)}
                placeholder={bi('搜索探针、载荷或防线证据', 'Search probes, vectors, evidence')}
                aria-label={bi('搜索红队探针', 'Search red-team probes')}
                style={{ width: 224 }}
                data-testid="redteam-search-input"
              />

              {hasActiveFilters ? (
                <Button
                  size="small"
                  type="link"
                  onClick={handleResetFilters}
                  data-testid="redteam-reset-filters-btn"
                >
                  {bi('重置筛选', 'Reset')}
                </Button>
              ) : null}
            </Space>
          </div>

          {/* 表格元信息栏 */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <Text type="secondary" style={{ fontSize: 12 }} data-testid="redteam-visible-count">
              {bi(
                `当前展示 ${filteredRows.length} / ${rows.length} 项攻防探针（点击左侧展开查看完整证据、脱敏样本与加固建议）`,
                `Showing ${filteredRows.length} of ${rows.length} probes (expand any row for evidence, scrubbed sample & remediation)`,
              )}
            </Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {bi(
                '全部攻击载体均为隔离脱敏合成样本，无真实工具调用或数据库写入',
                'All vectors are synthetic isolated fixtures with zero tool execution or DB writes',
              )}
            </Text>
          </div>

          {/* 逐条探针攻击载荷 / 拦截结果 / 防线层级卡片表 */}
          <Table<NormalizedProbeRow>
            rowKey="id"
            columns={columns}
            dataSource={filteredRows}
            loading={running}
            size="middle"
            scroll={{ x: 1020 }}
            data-testid="redteam-probe-table"
            expandable={{
              expandedRowRender: renderExpandedDetail,
              rowExpandable: () => true,
            }}
            pagination={{
              pageSize: 12,
              showSizeChanger: false,
              hideOnSinglePage: true,
            }}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    hasActiveFilters
                      ? bi(
                          '当前筛选条件下无匹配的红队探针',
                          'No red-team probes match the current filters',
                        )
                      : bi('暂无内置红队探针', 'No red-team probes available')
                  }
                >
                  {hasActiveFilters ? (
                    <Button size="small" onClick={handleResetFilters}>
                      {bi('清除筛选条件', 'Clear Filters')}
                    </Button>
                  ) : null}
                </Empty>
              ),
            }}
          />
        </Space>
      </Card>
    </Space>
  );
}
