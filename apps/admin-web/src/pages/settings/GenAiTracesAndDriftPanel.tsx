// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2536 > 900、GenAiTracesAndDriftPanel@L272 函数体 2464 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * OpenTelemetry `gen_ai.*` Trace Waterfall & Control-Plane Config Drift Panel.
 *
 * Two ADMIN-governed tabs (gracefully renders a read-only Admin notice without
 * issuing any privileged API calls when `!canManage`):
 * 1. OpenTelemetry `gen_ai.*` Traces & Waterfall (BE-2, `/metrics/genai-traces`):
 *    - Config status ribbon (spec version, OTel export state, ring buffer fill
 *      gauge, strict metadata-only privacy banner).
 *    - "Record Diagnostic Sample" CTA & "Export OTLP JSON" (payloadSha256,
 *      Copy JSON, Download `.json`).
 *    - Filterable traces list & zero-dependency CSS/SVG interactive Waterfall
 *      Viewer with nested `chat` / `execute_tool` spans, critical-path highlight,
 *      `gen_ai.usage.*` token & cache-read telemetry, and span attribute inspector.
 * 2. Control-Plane Config Drift & Executor Skew (BE-11, `/health/config-drift`):
 *    - Live 6-dimension drift report (`severity`, `driftScore`, `fingerprintSha256`,
 *      6 canonical dimension cards, filterable findings table, prioritized
 *      remediation checklist).
 *    - Save Baseline Snapshot + "Compare vs Saved Snapshot" modal
 *      (`POST /health/config-drift/compare`) highlighting added, removed, and
 *      changed findings plus config shape diffs.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Empty,
  Input,
  Modal,
  Segmented,
  Select,
  Skeleton,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  BranchesOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DiffOutlined,
  DownloadOutlined,
  ExperimentOutlined,
  ExportOutlined,
  LockOutlined,
  RadarChartOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SaveOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';

import {
  CONFIG_DRIFT_LABEL_MAX_LENGTH,
  CONFIG_DRIFT_SAVED_SNAPSHOT_STORAGE_KEY,
  GEN_AI_DEFAULT_EXPORT_LIMIT,
  GEN_AI_DEFAULT_LIST_LIMIT,
  GEN_AI_OPERATIONS,
  GEN_AI_SPAN_STATUSES,
  compareConfigDrift,
  exportGenAiOtlpJson,
  getConfigDriftReport,
  getGenAiOtelConfig,
  getGenAiTraceWaterfall,
  listGenAiTraces,
  recordGenAiSampleTrace,
  type ConfigDriftChangedFinding,
  type ConfigDriftCompareResponseDto,
  type ConfigDriftConfigShapeDiffItem,
  type ConfigDriftDimension,
  type ConfigDriftDimensionDelta,
  type ConfigDriftDimensionId,
  type ConfigDriftFinding,
  type ConfigDriftFindingSeverity,
  type ConfigDriftRemediationPriority,
  type ConfigDriftReportDto,
  type ConfigDriftSeverity,
  type ExportOtlpJsonResponse,
  type GenAiOperation,
  type GenAiOtelConfigResponse,
  type GenAiSpanStatus,
  type GenAiTraceListResponse,
  type GenAiTracesAndDriftPanelProps,
  type GenAiTracesAndDriftTabKey,
  type GenAiTraceSummary,
  type GenAiTraceWaterfallResponse,
  type GenAiWaterfallSpan,
  type SavedConfigDriftSnapshot,
} from '../../api/genAiTraces';
import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { showApiError } from '../../utils/error';
import { currentLocale } from '../../utils/locale';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime, formatLatencyMs } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  buildDriftSnapshotFilename,
  buildOtlpExportFilename,
  buildWaterfallTicks,
  computeDriftScoreDeltaText,
  computeRingFillRatio,
  computeRingTone,
  computeWaterfallBarGeometry,
  formatAttributeValue,
  formatCount,
  formatMicroUsd,
  formatPrimitiveValue,
  parseDriftSnapshotJson,
  shortenSha256,
  shortenTraceId,
} from './genAiTracesTypes';
import './genai-traces-drift.css';

const { Text } = Typography;

type OperationFilterValue = 'all' | GenAiOperation;
type StatusFilterValue = 'all' | GenAiSpanStatus;
type CompareSourceMode = 'saved' | 'paste';

function triggerJsonDownload(jsonContent: string, filename: string): void {
  const blob = new Blob([jsonContent], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

function loadSavedBaselineFromStorage(): SavedConfigDriftSnapshot | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(
      CONFIG_DRIFT_SAVED_SNAPSHOT_STORAGE_KEY,
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedConfigDriftSnapshot>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !parsed.payload ||
      typeof parsed.payload !== 'object' ||
      Array.isArray(parsed.payload)
    ) {
      return null;
    }
    return {
      label: typeof parsed.label === 'string' ? parsed.label : 'baseline',
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '',
      generatedAt:
        typeof parsed.generatedAt === 'string' ? parsed.generatedAt : '',
      fingerprintSha256:
        typeof parsed.fingerprintSha256 === 'string'
          ? parsed.fingerprintSha256
          : '',
      driftScore: typeof parsed.driftScore === 'number' ? parsed.driftScore : 0,
      severity:
        parsed.severity === 'clean' ||
        parsed.severity === 'watch' ||
        parsed.severity === 'drifted'
          ? parsed.severity
          : 'clean',
      payload: parsed.payload,
    };
  } catch {
    return null;
  }
}

function saveBaselineToStorage(snapshot: SavedConfigDriftSnapshot): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      CONFIG_DRIFT_SAVED_SNAPSHOT_STORAGE_KEY,
      JSON.stringify(snapshot),
    );
  } catch {
    /* ignore storage quota / private mode failures */
  }
}

function spanStatusTagColor(status: GenAiSpanStatus): string {
  switch (status) {
    case 'ok':
      return 'success';
    case 'error':
      return 'error';
    default:
      return 'default';
  }
}

function operationTagColor(op: GenAiOperation): string {
  switch (op) {
    case 'chat':
      return 'blue';
    case 'execute_tool':
      return 'cyan';
    case 'embeddings':
      return 'purple';
    case 'compaction':
      return 'gold';
    case 'roundtable':
      return 'geekblue';
    default:
      return 'default';
  }
}

function waterfallBarClass(span: GenAiWaterfallSpan): string {
  if (span.status === 'error') return 'gt-waterfall-bar--error';
  if (span.operation === 'chat') return 'gt-waterfall-bar--chat';
  if (span.operation === 'execute_tool') return 'gt-waterfall-bar--tool';
  return 'gt-waterfall-bar--other';
}

function driftSeverityTagColor(severity: ConfigDriftSeverity): string {
  switch (severity) {
    case 'clean':
      return 'success';
    case 'watch':
      return 'warning';
    case 'drifted':
      return 'error';
    default:
      return 'default';
  }
}

function findingSeverityTagColor(severity: ConfigDriftFindingSeverity): string {
  switch (severity) {
    case 'critical':
      return 'error';
    case 'warn':
      return 'warning';
    default:
      return 'processing';
  }
}

function priorityTagColor(priority: ConfigDriftRemediationPriority): string {
  switch (priority) {
    case 'p0':
      return 'error';
    case 'p1':
      return 'warning';
    default:
      return 'blue';
  }
}

export function GenAiTracesAndDriftPanel({
  canManage,
  defaultTab = 'genai-traces',
}: GenAiTracesAndDriftPanelProps = {}) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);
  const locale = currentLocale();

  const user = useAuthStore((s) => s.user);
  const effectiveCanManage = canManage ?? isAdminUser(user);

  const [activeTab, setActiveTab] =
    useState<GenAiTracesAndDriftTabKey>(defaultTab);

  // ── Tab 1: OpenTelemetry `gen_ai.*` Traces & Waterfall State (BE-2) ────
  const [otelConfig, setOtelConfig] = useState<GenAiOtelConfigResponse | null>(
    null,
  );
  const [traceList, setTraceList] = useState<GenAiTraceListResponse | null>(
    null,
  );
  const [tracesLoading, setTracesLoading] = useState(false);
  const [tracesError, setTracesError] = useState<unknown>(null);

  const [operationFilter, setOperationFilter] =
    useState<OperationFilterValue>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>('all');
  const [modelFilter, setModelFilter] = useState('');
  const [systemFilter, setSystemFilter] = useState('');
  const [sessionFilter, setSessionFilter] = useState('');

  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [waterfall, setWaterfall] =
    useState<GenAiTraceWaterfallResponse | null>(null);
  const [waterfallLoading, setWaterfallLoading] = useState(false);
  const [waterfallError, setWaterfallError] = useState<unknown>(null);
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);

  const [recordingSample, setRecordingSample] = useState(false);
  const [exportingOtlp, setExportingOtlp] = useState(false);
  const [otlpExport, setOtlpExport] = useState<ExportOtlpJsonResponse | null>(
    null,
  );
  const [showOtlpPreview, setShowOtlpPreview] = useState(false);

  // ── Tab 2: Control-Plane Config Drift & Executor Skew State (BE-11) ────
  const [driftReport, setDriftReport] = useState<ConfigDriftReportDto | null>(
    null,
  );
  const [driftLoading, setDriftLoading] = useState(false);
  const [driftError, setDriftError] = useState<unknown>(null);
  const [selectedDimensionId, setSelectedDimensionId] = useState<
    ConfigDriftDimensionId | 'all'
  >('all');
  const [savedBaseline, setSavedBaseline] =
    useState<SavedConfigDriftSnapshot | null>(() =>
      loadSavedBaselineFromStorage(),
    );

  // Compare Modal State
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [compareSourceMode, setCompareSourceMode] =
    useState<CompareSourceMode>('saved');
  const [pasteBaselineJson, setPasteBaselineJson] = useState('');
  const [baselineLabelInput, setBaselineLabelInput] = useState('');
  const [compareInputError, setCompareInputError] = useState<string | null>(
    null,
  );
  const [comparingDrift, setComparingDrift] = useState(false);
  const [compareResult, setCompareResult] =
    useState<ConfigDriftCompareResponseDto | null>(null);

  // ── Race Guards & Abort Controllers ────────────────────────────────────
  const tracesGuard = useRaceGuard();
  const waterfallGuard = useRaceGuard();
  const sampleGuard = useRaceGuard();
  const exportGuard = useRaceGuard();
  const driftGuard = useRaceGuard();
  const compareGuard = useRaceGuard();

  const tracesAbortRef = useRef<AbortController | null>(null);
  const waterfallAbortRef = useRef<AbortController | null>(null);
  const sampleAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const driftAbortRef = useRef<AbortController | null>(null);
  const compareAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      tracesAbortRef.current?.abort();
      waterfallAbortRef.current?.abort();
      sampleAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      driftAbortRef.current?.abort();
      compareAbortRef.current?.abort();
    };
  }, []);

  // ── Labels & Localization Helpers ──────────────────────────────────────

  const operationLabel = useCallback(
    (op: GenAiOperation): string => {
      switch (op) {
        case 'chat':
          return bi('对话 (chat)', 'Chat');
        case 'execute_tool':
          return bi('工具调用 (execute_tool)', 'Execute Tool');
        case 'embeddings':
          return bi('向量嵌入 (embeddings)', 'Embeddings');
        case 'compaction':
          return bi('上下文压缩 (compaction)', 'Compaction');
        case 'roundtable':
          return bi('圆桌协作 (roundtable)', 'Roundtable');
        default:
          return op;
      }
    },
    [bi],
  );

  const driftSeverityLabel = useCallback(
    (sev: ConfigDriftSeverity): string => {
      switch (sev) {
        case 'clean':
          return bi('一致 (Clean)', 'Clean');
        case 'watch':
          return bi('观察 (Watch)', 'Watch');
        case 'drifted':
          return bi('已漂移 (Drifted)', 'Drifted');
        default:
          return sev;
      }
    },
    [bi],
  );

  const findingSeverityLabel = useCallback(
    (sev: ConfigDriftFindingSeverity): string => {
      switch (sev) {
        case 'critical':
          return bi('严重', 'Critical');
        case 'warn':
          return bi('警告', 'Warn');
        default:
          return bi('提示', 'Info');
      }
    },
    [bi],
  );

  const dimensionLabel = useCallback(
    (id: ConfigDriftDimensionId, fallbackTitle?: string): string => {
      switch (id) {
        case 'executor_skew':
          return bi('执行器协议偏斜', 'Executor Protocol Skew');
        case 'migration_parity':
          return bi('数据库迁移一致性', 'Migration Parity');
        case 'mcp_health_drift':
          return bi('MCP 契约与健康漂移', 'MCP Schema & Health Drift');
        case 'cron_queue_health':
          return bi('定时任务与队列健康', 'Cron & Queue Health');
        case 'security_posture':
          return bi('安全基线姿态', 'Security Posture');
        case 'config_fingerprint':
          return bi('配置形态与指纹', 'Config Shape & Fingerprint');
        default:
          return fallbackTitle ?? id;
      }
    },
    [bi],
  );

  // ── Data Loaders: BE-2 GenAI Traces ────────────────────────────────────

  const loadWaterfall = useCallback(
    async (traceId: string) => {
      if (!effectiveCanManage || !traceId) return;

      waterfallAbortRef.current?.abort();
      const controller = new AbortController();
      waterfallAbortRef.current = controller;
      const seq = waterfallGuard.next();

      setWaterfallLoading(true);
      setWaterfallError(null);

      try {
        const res = await getGenAiTraceWaterfall(traceId, controller.signal);
        if (!waterfallGuard.isLatest(seq)) return;
        setWaterfall(res);
        setSelectedSpanId((prev) =>
          prev && res.spans.some((s) => s.spanId === prev)
            ? prev
            : (res.spans[0]?.spanId ?? null),
        );
      } catch (err: unknown) {
        if (isCancel(err) || !waterfallGuard.isLatest(seq)) return;
        setWaterfallError(err);
      } finally {
        if (waterfallGuard.isLatest(seq)) {
          setWaterfallLoading(false);
        }
      }
    },
    [effectiveCanManage, waterfallGuard],
  );

  const loadTracesOverview = useCallback(
    async (overrides?: {
      operation?: OperationFilterValue;
      status?: StatusFilterValue;
      model?: string;
      system?: string;
      sessionId?: string;
    }) => {
      if (!effectiveCanManage) return;

      tracesAbortRef.current?.abort();
      const controller = new AbortController();
      tracesAbortRef.current = controller;
      const seq = tracesGuard.next();

      const nextOp = overrides?.operation ?? operationFilter;
      const nextStatus = overrides?.status ?? statusFilter;
      const nextModel = overrides?.model ?? modelFilter;
      const nextSystem = overrides?.system ?? systemFilter;
      const nextSession = overrides?.sessionId ?? sessionFilter;

      setTracesLoading(true);
      setTracesError(null);

      try {
        const [cfgRes, listRes] = await Promise.all([
          getGenAiOtelConfig(controller.signal),
          listGenAiTraces(
            {
              ...(nextOp !== 'all' ? { operation: nextOp } : {}),
              ...(nextStatus !== 'all' ? { status: nextStatus } : {}),
              ...(nextModel.trim() ? { model: nextModel.trim() } : {}),
              ...(nextSystem.trim() ? { system: nextSystem.trim() } : {}),
              ...(nextSession.trim() ? { sessionId: nextSession.trim() } : {}),
              limit: GEN_AI_DEFAULT_LIST_LIMIT,
            },
            controller.signal,
          ),
        ]);

        if (!tracesGuard.isLatest(seq)) return;

        setOtelConfig(cfgRes);
        setTraceList(listRes);

        const nextSelectedId =
          selectedTraceId &&
          listRes.items.some((item) => item.traceId === selectedTraceId)
            ? selectedTraceId
            : (listRes.items[0]?.traceId ?? null);

        setSelectedTraceId(nextSelectedId);
        if (nextSelectedId) {
          void loadWaterfall(nextSelectedId);
        } else {
          setWaterfall(null);
          setSelectedSpanId(null);
        }
      } catch (err: unknown) {
        if (isCancel(err) || !tracesGuard.isLatest(seq)) return;
        setTracesError(err);
      } finally {
        if (tracesGuard.isLatest(seq)) {
          setTracesLoading(false);
        }
      }
    },
    [
      effectiveCanManage,
      loadWaterfall,
      modelFilter,
      operationFilter,
      selectedTraceId,
      sessionFilter,
      statusFilter,
      systemFilter,
      tracesGuard,
    ],
  );

  // ── Data Loaders: BE-11 Config Drift ───────────────────────────────────

  const loadDriftReport = useCallback(async () => {
    if (!effectiveCanManage) return;

    driftAbortRef.current?.abort();
    const controller = new AbortController();
    driftAbortRef.current = controller;
    const seq = driftGuard.next();

    setDriftLoading(true);
    setDriftError(null);

    try {
      const res = await getConfigDriftReport(controller.signal);
      if (!driftGuard.isLatest(seq)) return;
      setDriftReport(res);
    } catch (err: unknown) {
      if (isCancel(err) || !driftGuard.isLatest(seq)) return;
      setDriftError(err);
    } finally {
      if (driftGuard.isLatest(seq)) {
        setDriftLoading(false);
      }
    }
  }, [driftGuard, effectiveCanManage]);

  // Initial load on mount based on active tab, and lazy load second tab on visit
  useEffect(() => {
    if (!effectiveCanManage) return;
    if (activeTab === 'genai-traces' && !otelConfig && !tracesLoading) {
      void loadTracesOverview();
    } else if (activeTab === 'config-drift' && !driftReport && !driftLoading) {
      void loadDriftReport();
    }
    // Only trigger when permission or active tab changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveCanManage, activeTab]);

  // ── Actions: BE-2 Record Sample & Export OTLP ──────────────────────────

  const handleRecordSample = useCallback(async () => {
    if (!effectiveCanManage) return;

    sampleAbortRef.current?.abort();
    const controller = new AbortController();
    sampleAbortRef.current = controller;
    const seq = sampleGuard.next();
    setRecordingSample(true);

    try {
      const recorded = await recordGenAiSampleTrace({}, controller.signal);
      if (!sampleGuard.isLatest(seq)) return;

      setSelectedTraceId(recorded.traceId);
      setWaterfall(recorded.waterfall);
      setWaterfallError(null);
      setSelectedSpanId(recorded.waterfall.spans[0]?.spanId ?? null);

      setTraceList((prev) => {
        const existing = prev?.items ?? [];
        const merged = [
          recorded.summary,
          ...existing.filter((item) => item.traceId !== recorded.traceId),
        ];
        return {
          items: merged,
          total: (prev?.total ?? 0) + 1,
          ringSize: (prev?.ringSize ?? 0) + recorded.spanCount,
          ringCapacity: prev?.ringCapacity ?? otelConfig?.ringCapacity ?? 500,
          truncated: prev?.truncated ?? false,
        };
      });

      // Refresh config counters in background so ring utilization gauge stays exact
      void getGenAiOtelConfig()
        .then((cfg) => {
          if (sampleGuard.isLatest(seq)) setOtelConfig(cfg);
        })
        .catch(() => {
          /* non-fatal counter refresh */
        });

      message.success(
        bi(
          `已记录诊断样例链路（${recorded.spanCount} 个 Span）`,
          `Recorded diagnostic sample trace (${recorded.spanCount} spans)`,
        ),
      );
    } catch (err: unknown) {
      if (isCancel(err) || !sampleGuard.isLatest(seq)) return;
      showApiError(
        err,
        bi('记录诊断样例失败', 'Failed to record diagnostic sample trace'),
      );
    } finally {
      if (sampleGuard.isLatest(seq)) {
        setRecordingSample(false);
      }
    }
  }, [bi, effectiveCanManage, otelConfig?.ringCapacity, sampleGuard]);

  const handleExportOtlp = useCallback(
    async (traceId?: string) => {
      if (!effectiveCanManage) return;

      exportAbortRef.current?.abort();
      const controller = new AbortController();
      exportAbortRef.current = controller;
      const seq = exportGuard.next();
      setExportingOtlp(true);

      try {
        const res = await exportGenAiOtlpJson(
          traceId
            ? { traceId }
            : {
                limit: GEN_AI_DEFAULT_EXPORT_LIMIT,
                includeSampleWhenEmpty: true,
              },
          controller.signal,
        );
        if (!exportGuard.isLatest(seq)) return;
        setOtlpExport(res);
        message.success(
          bi(
            `已导出 OTLP JSON（${res.traceCount} 条链路，${res.spanCount} 个 Span）`,
            `Exported OTLP JSON (${res.traceCount} traces, ${res.spanCount} spans)`,
          ),
        );
      } catch (err: unknown) {
        if (isCancel(err) || !exportGuard.isLatest(seq)) return;
        showApiError(
          err,
          bi('导出 OTLP JSON 失败', 'Failed to export OTLP JSON'),
        );
      } finally {
        if (exportGuard.isLatest(seq)) {
          setExportingOtlp(false);
        }
      }
    },
    [bi, effectiveCanManage, exportGuard],
  );

  const serializedOtlpJson = useMemo(() => {
    if (!otlpExport) return '';
    return JSON.stringify(otlpExport.payload, null, 2);
  }, [otlpExport]);

  const handleCopyOtlpJson = useCallback(async () => {
    if (!serializedOtlpJson) return;
    const ok = await copyText(serializedOtlpJson);
    if (ok) {
      message.success(
        bi('已复制 OTLP JSON 到剪贴板', 'Copied OTLP JSON to clipboard'),
      );
    } else {
      message.error(
        bi(
          '复制失败，请改为下载 .json 文件',
          'Copy failed. Please download the .json file instead',
        ),
      );
    }
  }, [bi, serializedOtlpJson]);

  const handleDownloadOtlpJson = useCallback(() => {
    if (!otlpExport || !serializedOtlpJson) return;
    const filename = buildOtlpExportFilename(
      otlpExport.exportedAt,
      otlpExport.traceCount === 1 ? selectedTraceId : null,
    );
    triggerJsonDownload(serializedOtlpJson, filename);
    message.success(bi(`已下载 ${filename}`, `Downloaded ${filename}`));
  }, [bi, otlpExport, selectedTraceId, serializedOtlpJson]);

  const handleCopyValue = useCallback(
    async (text: string, labelZh: string, labelEn: string) => {
      const ok = await copyText(text);
      if (ok) {
        message.success(bi(`已复制${labelZh}`, `Copied ${labelEn}`));
      } else {
        message.error(bi(`复制${labelZh}失败`, `Failed to copy ${labelEn}`));
      }
    },
    [bi],
  );

  const handleSelectTrace = useCallback(
    (traceId: string) => {
      setSelectedTraceId(traceId);
      void loadWaterfall(traceId);
    },
    [loadWaterfall],
  );

  const handleResetFilters = useCallback(() => {
    setOperationFilter('all');
    setStatusFilter('all');
    setModelFilter('');
    setSystemFilter('');
    setSessionFilter('');
    void loadTracesOverview({
      operation: 'all',
      status: 'all',
      model: '',
      system: '',
      sessionId: '',
    });
  }, [loadTracesOverview]);

  // ── Actions: BE-11 Save Baseline, Download & Compare Modal ─────────────

  const handleSaveBaselineSnapshot = useCallback(() => {
    if (!driftReport) return;
    const saved: SavedConfigDriftSnapshot = {
      label: `${driftReport.replicaId} (${driftReport.generatedAt})`.slice(
        0,
        CONFIG_DRIFT_LABEL_MAX_LENGTH,
      ),
      savedAt: new Date().toISOString(),
      generatedAt: driftReport.generatedAt,
      fingerprintSha256: driftReport.fingerprintSha256,
      driftScore: driftReport.driftScore,
      severity: driftReport.severity,
      payload: driftReport as unknown as Record<string, unknown>,
    };
    saveBaselineToStorage(saved);
    setSavedBaseline(saved);
    message.success(
      bi(
        '已保存当前漂移报告为本地基线快照',
        'Saved current drift report as baseline snapshot',
      ),
    );
  }, [bi, driftReport]);

  const handleDownloadDriftSnapshot = useCallback(() => {
    if (!driftReport) return;
    const filename = buildDriftSnapshotFilename(driftReport.generatedAt);
    triggerJsonDownload(JSON.stringify(driftReport, null, 2), filename);
    message.success(bi(`已下载 ${filename}`, `Downloaded ${filename}`));
  }, [bi, driftReport]);

  const handleOpenCompareModal = useCallback(() => {
    setCompareInputError(null);
    setCompareResult(null);
    setCompareSourceMode(savedBaseline ? 'saved' : 'paste');
    setBaselineLabelInput(savedBaseline?.label ?? '');
    setCompareModalOpen(true);
  }, [savedBaseline]);

  const handleRunCompare = useCallback(async () => {
    if (!effectiveCanManage) return;

    let baselineObj: Record<string, unknown>;
    let resolvedLabel = baselineLabelInput.trim();

    if (compareSourceMode === 'saved') {
      if (!savedBaseline) {
        setCompareInputError(
          bi(
            '尚未保存本地基线快照，请先保存当前快照或切换到粘贴 JSON 模式',
            'No saved baseline snapshot found. Save the current report first or switch to Paste JSON mode.',
          ),
        );
        return;
      }
      baselineObj = savedBaseline.payload;
      if (!resolvedLabel) {
        resolvedLabel = savedBaseline.label;
      }
    } else {
      const parsed = parseDriftSnapshotJson(pasteBaselineJson);
      if (!parsed.ok) {
        if (parsed.error === 'empty') {
          setCompareInputError(
            bi(
              '请粘贴基线快照 JSON',
              'Please paste a baseline snapshot JSON payload.',
            ),
          );
        } else if (parsed.error === 'invalid_json') {
          setCompareInputError(
            bi(
              'JSON 语法无效，请检查后重试',
              'Invalid JSON syntax. Please check the payload and try again.',
            ),
          );
        } else {
          setCompareInputError(
            bi(
              '基线快照必须是 JSON 对象',
              'Baseline snapshot must be a JSON object.',
            ),
          );
        }
        return;
      }
      baselineObj = parsed.baseline;
      if (!resolvedLabel && parsed.inferredLabel) {
        resolvedLabel = parsed.inferredLabel;
      }
    }

    setCompareInputError(null);
    compareAbortRef.current?.abort();
    const controller = new AbortController();
    compareAbortRef.current = controller;
    const seq = compareGuard.next();
    setComparingDrift(true);

    try {
      const res = await compareConfigDrift(
        {
          baseline: baselineObj,
          ...(resolvedLabel ? { baselineLabel: resolvedLabel } : {}),
          currentLabel: 'live',
        },
        controller.signal,
      );
      if (!compareGuard.isLatest(seq)) return;
      setCompareResult(res);
      message.success(
        bi('已完成与基线快照的实时漂移比对', 'Completed drift comparison vs baseline'),
      );
    } catch (err: unknown) {
      if (isCancel(err) || !compareGuard.isLatest(seq)) return;
      showApiError(
        err,
        bi('漂移快照比对失败', 'Failed to compare drift snapshot'),
      );
    } finally {
      if (compareGuard.isLatest(seq)) {
        setComparingDrift(false);
      }
    }
  }, [
    baselineLabelInput,
    bi,
    compareGuard,
    compareSourceMode,
    effectiveCanManage,
    pasteBaselineJson,
    savedBaseline,
  ]);

  // ── Derived View Data ──────────────────────────────────────────────────

  const selectedSpan: GenAiWaterfallSpan | null = useMemo(() => {
    if (!waterfall || waterfall.spans.length === 0) return null;
    if (selectedSpanId) {
      const hit = waterfall.spans.find((s) => s.spanId === selectedSpanId);
      if (hit) return hit;
    }
    return waterfall.spans[0] ?? null;
  }, [selectedSpanId, waterfall]);

  const filteredDriftFindings = useMemo(() => {
    if (!driftReport) return [];
    if (selectedDimensionId === 'all') return driftReport.findings;
    return driftReport.findings.filter(
      (item) => item.dimension === selectedDimensionId,
    );
  }, [driftReport, selectedDimensionId]);

  const driftFindingColumns: TableProps<ConfigDriftFinding>['columns'] =
    useMemo(
      () => [
        {
          title: bi('严重级别', 'Severity'),
          dataIndex: 'severity',
          key: 'severity',
          width: 100,
          render: (sev: ConfigDriftFindingSeverity) => (
            <Tag color={findingSeverityTagColor(sev)}>
              {findingSeverityLabel(sev)}
            </Tag>
          ),
        },
        {
          title: bi('维度', 'Dimension'),
          dataIndex: 'dimension',
          key: 'dimension',
          width: 170,
          render: (dim: ConfigDriftDimensionId) => (
            <Tag className="gt-mono">{dimensionLabel(dim)}</Tag>
          ),
        },
        {
          title: bi('问题代码 / 目标', 'Code / Target'),
          key: 'codeTarget',
          width: 220,
          render: (_, record) => (
            <Space orientation="vertical" size={2}>
              <Text code className="gt-mono">
                {record.code}
              </Text>
              <Text type="secondary" className="gt-mono">
                {record.target}
              </Text>
            </Space>
          ),
        },
        {
          title: bi('详情与建议', 'Finding & Remediation'),
          key: 'detail',
          render: (_, record) => (
            <Space orientation="vertical" size={2}>
              <Text strong>{record.title}</Text>
              <Text type="secondary">{record.detail}</Text>
              <Text className="gt-mono">{record.remediation}</Text>
            </Space>
          ),
        },
      ],
      [bi, dimensionLabel, findingSeverityLabel],
    );

  const dimensionDeltaColumns: TableProps<ConfigDriftDimensionDelta>['columns'] =
    useMemo(
      () => [
        {
          title: bi('维度', 'Dimension'),
          dataIndex: 'id',
          key: 'id',
          render: (id: ConfigDriftDimensionId, record) =>
            dimensionLabel(id, record.title),
        },
        {
          title: bi('状态变化', 'Status'),
          key: 'status',
          width: 200,
          render: (_, record) => (
            <Space size={4} wrap>
              <Tag color={driftSeverityTagColor(record.baselineStatus)}>
                {driftSeverityLabel(record.baselineStatus)}
              </Tag>
              <span>-&gt;</span>
              <Tag color={driftSeverityTagColor(record.currentStatus)}>
                {driftSeverityLabel(record.currentStatus)}
              </Tag>
            </Space>
          ),
        },
        {
          title: bi('分数变化', 'Score Delta'),
          key: 'score',
          width: 160,
          render: (_, record) => (
            <span className="gt-mono">
              {record.baselineScore} -&gt; {record.currentScore} (
              {computeDriftScoreDeltaText(record.scoreDelta)})
            </span>
          ),
        },
        {
          title: bi('发现变更', 'Findings'),
          key: 'counts',
          width: 180,
          render: (_, record) => (
            <Space size={4} wrap>
              <Tag color={record.addedCount > 0 ? 'error' : 'default'}>
                +{record.addedCount}
              </Tag>
              <Tag color={record.removedCount > 0 ? 'success' : 'default'}>
                -{record.removedCount}
              </Tag>
              <Tag color={record.changedCount > 0 ? 'warning' : 'default'}>
                ~{record.changedCount}
              </Tag>
            </Space>
          ),
        },
      ],
      [bi, dimensionLabel, driftSeverityLabel],
    );

  const configShapeDiffColumns: TableProps<ConfigDriftConfigShapeDiffItem>['columns'] =
    useMemo(
      () => [
        {
          title: bi('配置路径', 'Config Path'),
          dataIndex: 'path',
          key: 'path',
          render: (p: string) => <Text code>{p}</Text>,
        },
        {
          title: bi('基线值', 'Baseline'),
          dataIndex: 'baseline',
          key: 'baseline',
          render: (v: unknown) => (
            <span className="gt-mono">{formatPrimitiveValue(v)}</span>
          ),
        },
        {
          title: bi('当前值', 'Current'),
          dataIndex: 'current',
          key: 'current',
          render: (v: unknown) => (
            <span className="gt-mono">{formatPrimitiveValue(v)}</span>
          ),
        },
      ],
      [bi],
    );

  // ── Non-Admin Read-Only Guard ──────────────────────────────────────────

  if (!effectiveCanManage) {
    return (
      <section
        className="gt-panel"
        data-testid="gt-admin-readonly-notice"
        aria-label={bi(
          'OpenTelemetry GenAI 链路追踪与配置漂移审计',
          'OpenTelemetry GenAI Traces & Config Drift',
        )}
      >
        <div className="gt-admin-notice">
          <h3 className="gt-admin-notice-title">
            <LockOutlined aria-hidden="true" />
            <span>
              {bi(
                '需要管理员权限查看 GenAI 链路与配置漂移审计',
                'Administrator Privileges Required for GenAI Traces & Config Drift',
              )}
            </span>
          </h3>
          <p className="gt-admin-notice-desc">
            {bi(
              'OpenTelemetry gen_ai.* 链路瀑布图、OTLP JSON 导出及控制面配置漂移巡检属于管理员专属能力。当前账号为只读状态，未发起任何特权诊断请求。',
              'OpenTelemetry gen_ai.* trace waterfalls, OTLP JSON export, and control-plane config drift inspection require Administrator privileges. Read-only mode is active with zero privileged requests issued.',
            )}
          </p>
        </div>
      </section>
    );
  }

  // ── Tab 1 Renderer: OpenTelemetry gen_ai.* Traces & Waterfall ──────────

  const renderGenAiTracesTab = () => {
    const ringRatio = otelConfig
      ? computeRingFillRatio(otelConfig.ringSize, otelConfig.ringCapacity)
      : 0;
    const ringTone = otelConfig
      ? computeRingTone(otelConfig.utilizationPercent)
      : 'healthy';
    const waterfallTicks = waterfall
      ? buildWaterfallTicks(waterfall.totalDurationMs)
      : (['0ms', '0ms', '0ms', '0ms', '0ms'] as const);

    return (
      <div className="gt-tab-body" data-testid="gt-genai-traces-tab">
        {/* Section 1A: Config Status Ribbon & Actions */}
        <section
          className="gt-section-card"
          aria-label={bi(
            'OpenTelemetry gen_ai.* 配置与环形缓冲状态',
            'OpenTelemetry gen_ai.* Configuration & Ring Buffer Status',
          )}
          data-testid="gt-otel-config-card"
        >
          <div className="gt-section-header">
            <div className="gt-section-title-group">
              <h3 className="gt-section-title">
                <BranchesOutlined aria-hidden="true" />
                <span>
                  {bi(
                    'OpenTelemetry gen_ai.* 链路追踪与瀑布图',
                    'OpenTelemetry gen_ai.* Traces & Waterfall',
                  )}
                </span>
                {otelConfig ? (
                  <Tag color="blue" className="gt-mono">
                    {bi(
                      `规范 v${otelConfig.specVersion}`,
                      `Spec v${otelConfig.specVersion}`,
                    )}
                  </Tag>
                ) : null}
                {otelConfig?.redactionPolicy.metadataOnlyDefault ? (
                  <Tag
                    color="success"
                    icon={<SafetyCertificateOutlined />}
                    data-testid="gt-metadata-only-badge"
                  >
                    {bi('严格仅元数据', 'Strict Metadata-Only')}
                  </Tag>
                ) : null}
              </h3>
              <p className="gt-section-desc">
                {bi(
                  '基于 OpenTelemetry gen_ai.* 语义约定采集模型对话与工具调用 Span，支持关键路径瀑布图分析与标准 OTLP/JSON 导出；默认零原始提示词与输出落盘。',
                  'Inspect gen_ai.* semantic-convention LLM and tool spans in a ring-buffered waterfall with critical-path highlighting and deterministic OTLP/JSON export. Strict metadata-only telemetry never captures raw prompts or completions.',
                )}
              </p>
            </div>

            <div className="gt-header-actions">
              <Button
                icon={<ReloadOutlined />}
                loading={tracesLoading}
                onClick={() => void loadTracesOverview()}
                data-testid="gt-traces-refresh-btn"
              >
                {bi('刷新', 'Refresh')}
              </Button>
              <Button
                icon={<ExperimentOutlined />}
                loading={recordingSample}
                onClick={() => void handleRecordSample()}
                data-testid="gt-record-sample-btn"
              >
                {bi('记录诊断样例', 'Record Diagnostic Sample')}
              </Button>
              <Button
                type="primary"
                icon={<ExportOutlined />}
                loading={exportingOtlp}
                onClick={() => void handleExportOtlp()}
                data-testid="gt-export-otlp-btn"
              >
                {bi('导出 OTLP JSON', 'Export OTLP JSON')}
              </Button>
            </div>
          </div>

          {tracesError && !otelConfig ? (
            <StateError
              error={tracesError}
              onRetry={() => void loadTracesOverview()}
            />
          ) : tracesLoading && !otelConfig ? (
            <Skeleton active paragraph={{ rows: 3 }} />
          ) : otelConfig ? (
            <>
              <div
                className="gt-status-ribbon"
                data-testid="gt-otel-status-ribbon"
              >
                <div className="gt-kpi-tile gt-kpi-tile--info">
                  <span className="gt-kpi-label">
                    {bi('语义规范与服务名', 'SemConv & Service')}
                  </span>
                  <span className="gt-kpi-value">
                    v{otelConfig.specVersion}
                  </span>
                  <span className="gt-kpi-sub gt-mono">
                    {otelConfig.serviceName}
                  </span>
                </div>

                <div
                  className={`gt-kpi-tile gt-kpi-tile--${ringTone}`}
                  data-testid="gt-ring-gauge-tile"
                >
                  <span className="gt-kpi-label">
                    {bi('环形缓冲水位', 'Ring Buffer Fill')}
                  </span>
                  <span className="gt-kpi-value">
                    {formatCount(otelConfig.ringSize, locale)} /{' '}
                    {formatCount(otelConfig.ringCapacity, locale)}
                  </span>
                  <div
                    className="gt-meter-track"
                    role="progressbar"
                    aria-label={bi('环形缓冲占用率', 'Ring buffer utilization')}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(otelConfig.utilizationPercent)}
                  >
                    <div
                      className={`gt-meter-fill${
                        ringTone === 'warning'
                          ? ' gt-meter-fill--warning'
                          : ringTone === 'danger'
                            ? ' gt-meter-fill--danger'
                            : ''
                      }`}
                      style={{ transform: `scaleX(${ringRatio})` }}
                    />
                  </div>
                  <span className="gt-kpi-sub">
                    {otelConfig.utilizationPercent}% ·{' '}
                    {bi('已淘汰', 'Evicted')}{' '}
                    {formatCount(otelConfig.evictedSpans, locale)}
                  </span>
                </div>

                <div className="gt-kpi-tile gt-kpi-tile--healthy">
                  <span className="gt-kpi-label">
                    {bi('缓冲内链路 / 累计 Span', 'Active Traces / Total Spans')}
                  </span>
                  <span className="gt-kpi-value">
                    {formatCount(otelConfig.traceCount, locale)}
                  </span>
                  <span className="gt-kpi-sub">
                    {bi('累计采集', 'Total recorded')}{' '}
                    {formatCount(otelConfig.totalRecordedSpans, locale)}
                  </span>
                </div>

                <div
                  className={`gt-kpi-tile ${
                    otelConfig.otelEnabled && otelConfig.otlpEndpointConfigured
                      ? 'gt-kpi-tile--healthy'
                      : 'gt-kpi-tile--info'
                  }`}
                >
                  <span className="gt-kpi-label">
                    {bi('OTLP 导出端点', 'OTLP Collector Endpoint')}
                  </span>
                  <span className="gt-kpi-value">
                    {otelConfig.otlpEndpointConfigured
                      ? bi('已配置', 'Configured')
                      : bi('仅内存缓冲', 'Ring-Only')}
                  </span>
                  <span className="gt-kpi-sub gt-mono">
                    {otelConfig.otlpEndpointHost ??
                      bi('无外发地址', 'No external endpoint')}
                  </span>
                </div>
              </div>

              <div className="gt-privacy-banner">
                <div className="gt-privacy-banner-text">
                  <SafetyCertificateOutlined aria-hidden="true" />
                  <span>
                    {bi(
                      '隐私防护已强制开启：默认仅记录元数据（rawContentCapture=false），密钥脱敏（secretScrubbing=true）始终生效，不采集任何原始提示词或模型输出正文。',
                      'Privacy guard enforced: metadata-only default (rawContentCapture=false) with secret scrubbing enabled. Raw prompts and completion bodies are never captured.',
                    )}
                  </span>
                </div>
                <Tag color="success" className="gt-mono">
                  {bi(
                    `白名单属性 ${otelConfig.redactionPolicy.allowedAttributeKeys.length} 项`,
                    `${otelConfig.redactionPolicy.allowedAttributeKeys.length} Allowed Keys`,
                  )}
                </Tag>
              </div>
            </>
          ) : null}

          {/* OTLP Export Result Banner */}
          {otlpExport ? (
            <div
              className="gt-export-banner"
              data-testid="gt-otlp-export-banner"
            >
              <div className="gt-export-banner-head">
                <div className="gt-export-banner-meta">
                  <span className="gt-export-banner-title">
                    {bi(
                      `OTLP JSON 导出就绪（${otlpExport.traceCount} 条链路，${otlpExport.spanCount} 个 Span）`,
                      `OTLP JSON Export Ready (${otlpExport.traceCount} traces, ${otlpExport.spanCount} spans)`,
                    )}
                    {otlpExport.synthesizedSample ? (
                      <>
                        {' '}
                        <Tag color="gold">
                          {bi('合成样例', 'Synthesized Sample')}
                        </Tag>
                      </>
                    ) : null}
                  </span>
                  <span className="gt-export-banner-sub">
                    {otlpExport.format} · v{otlpExport.specVersion} ·{' '}
                    {formatDateTime(otlpExport.exportedAt)}
                  </span>
                </div>

                <Space size={8} wrap>
                  <Tooltip title={otlpExport.payloadSha256}>
                    <span
                      className="gt-hash-chip"
                      data-testid="gt-otlp-sha256"
                    >
                      SHA-256: {shortenSha256(otlpExport.payloadSha256)}
                    </span>
                  </Tooltip>
                  <Button
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={() =>
                      void handleCopyValue(
                        otlpExport.payloadSha256,
                        ' SHA-256',
                        'payload SHA-256',
                      )
                    }
                    data-testid="gt-copy-otlp-sha-btn"
                  >
                    {bi('复制校验码', 'Copy SHA-256')}
                  </Button>
                  <Button
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={() => void handleCopyOtlpJson()}
                    data-testid="gt-copy-otlp-json-btn"
                  >
                    {bi('复制 JSON', 'Copy JSON')}
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    icon={<DownloadOutlined />}
                    onClick={handleDownloadOtlpJson}
                    data-testid="gt-download-otlp-json-btn"
                  >
                    {bi('下载 .json', 'Download .json')}
                  </Button>
                  <Button
                    size="small"
                    onClick={() => setShowOtlpPreview((prev) => !prev)}
                    data-testid="gt-toggle-otlp-preview-btn"
                  >
                    {showOtlpPreview
                      ? bi('收起预览', 'Hide JSON')
                      : bi('预览 JSON', 'Preview JSON')}
                  </Button>
                </Space>
              </div>

              {showOtlpPreview ? (
                <pre
                  className="gt-code-preview"
                  data-testid="gt-otlp-json-preview"
                >
                  {serializedOtlpJson}
                </pre>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* Section 1B: Filterable Traces List & Interactive Waterfall Viewer */}
        <section
          className="gt-section-card"
          aria-label={bi(
            '链路列表与交互式瀑布图',
            'Traces List & Interactive Waterfall',
          )}
          data-testid="gt-traces-waterfall-section"
        >
          {/* Filter Bar */}
          <div className="gt-toolbar" data-testid="gt-traces-filter-bar">
            <div className="gt-toolbar-group">
              <Select<OperationFilterValue>
                size="small"
                value={operationFilter}
                style={{ width: 170 }}
                aria-label={bi('按操作类型筛选', 'Filter by operation')}
                data-testid="gt-filter-operation"
                onChange={(val) => {
                  setOperationFilter(val);
                  void loadTracesOverview({ operation: val });
                }}
                options={[
                  { value: 'all', label: bi('全部操作', 'All Operations') },
                  ...GEN_AI_OPERATIONS.map((op) => ({
                    value: op,
                    label: operationLabel(op),
                  })),
                ]}
              />

              <Select<StatusFilterValue>
                size="small"
                value={statusFilter}
                style={{ width: 130 }}
                aria-label={bi('按状态筛选', 'Filter by status')}
                data-testid="gt-filter-status"
                onChange={(val) => {
                  setStatusFilter(val);
                  void loadTracesOverview({ status: val });
                }}
                options={[
                  { value: 'all', label: bi('全部状态', 'All Statuses') },
                  ...GEN_AI_SPAN_STATUSES.map((st) => ({
                    value: st,
                    label: st.toUpperCase(),
                  })),
                ]}
              />

              <Input
                size="small"
                allowClear
                style={{ width: 165 }}
                value={modelFilter}
                placeholder={bi('模型关键字 (model)', 'Model substring')}
                aria-label={bi('按模型筛选', 'Filter by model')}
                data-testid="gt-filter-model"
                onChange={(e) => setModelFilter(e.target.value)}
                onPressEnter={() => void loadTracesOverview()}
              />

              <Input
                size="small"
                allowClear
                style={{ width: 135 }}
                value={systemFilter}
                placeholder={bi('厂商 (anthropic)', 'System (e.g. openai)')}
                aria-label={bi('按模型厂商筛选', 'Filter by system')}
                data-testid="gt-filter-system"
                onChange={(e) => setSystemFilter(e.target.value)}
                onPressEnter={() => void loadTracesOverview()}
              />

              <Input
                size="small"
                allowClear
                style={{ width: 150 }}
                value={sessionFilter}
                placeholder={bi('会话 ID', 'Session ID')}
                aria-label={bi('按会话 ID 筛选', 'Filter by session ID')}
                data-testid="gt-filter-session"
                onChange={(e) => setSessionFilter(e.target.value)}
                onPressEnter={() => void loadTracesOverview()}
              />
            </div>

            <div className="gt-toolbar-group">
              <Button
                size="small"
                type="primary"
                loading={tracesLoading}
                onClick={() => void loadTracesOverview()}
                data-testid="gt-filter-apply-btn"
              >
                {bi('筛选', 'Apply')}
              </Button>
              <Button
                size="small"
                onClick={handleResetFilters}
                data-testid="gt-filter-reset-btn"
              >
                {bi('重置', 'Reset')}
              </Button>
            </div>
          </div>

          {!traceList || traceList.items.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={bi(
                '当前筛选条件下暂无链路记录，可点击上方「记录诊断样例」生成 3-Span 样例链路。',
                'No traces match the active filters. Click "Record Diagnostic Sample" above to generate a 3-span sample trace.',
              )}
            />
          ) : (
            <div className="gt-traces-layout">
              {/* Left Master List */}
              <div
                className="gt-trace-list"
                role="listbox"
                aria-label={bi('链路列表', 'GenAI traces list')}
                data-testid="gt-trace-list"
              >
                {traceList.items.map((item: GenAiTraceSummary) => {
                  const isActive = item.traceId === selectedTraceId;
                  return (
                    <button
                      key={item.traceId}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`gt-trace-item${
                        isActive ? ' gt-trace-item--active' : ''
                      }${item.status === 'error' ? ' gt-trace-item--error' : ''}`}
                      onClick={() => handleSelectTrace(item.traceId)}
                      data-testid={`gt-trace-item-${item.traceId}`}
                    >
                      <div className="gt-trace-item-top">
                        <span className="gt-trace-item-name">
                          {item.rootSpanName}
                        </span>
                        <Tag color={spanStatusTagColor(item.status)}>
                          {item.status.toUpperCase()}
                        </Tag>
                      </div>
                      <div className="gt-trace-item-meta">
                        <Tag color={operationTagColor(item.rootOperation)}>
                          {item.rootOperation}
                        </Tag>
                        <span>{item.system}</span>
                        {item.model ? <span>{item.model}</span> : null}
                      </div>
                      <div className="gt-trace-item-meta">
                        <span>{formatLatencyMs(item.totalDurationMs)}</span>
                        <span>
                          {item.spanCount} {bi('Span', 'spans')}
                        </span>
                        <span>
                          {formatCount(item.totalTokensIn, locale)}/
                          {formatCount(item.totalTokensOut, locale)} tok
                        </span>
                        {item.cacheReadTokens > 0 ? (
                          <span>
                            {bi('缓存读', 'cache')}{' '}
                            {formatCount(item.cacheReadTokens, locale)}
                          </span>
                        ) : null}
                      </div>
                      <div className="gt-trace-item-meta">
                        <span>{shortenTraceId(item.traceId)}</span>
                        <span>{formatDateTime(item.startedAt)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Right Waterfall Viewer */}
              <div
                className="gt-waterfall-panel"
                data-testid="gt-waterfall-viewer"
              >
                {waterfallLoading ? (
                  <Skeleton active paragraph={{ rows: 5 }} />
                ) : waterfallError ? (
                  <StateError
                    error={waterfallError}
                    onRetry={() => {
                      if (selectedTraceId) void loadWaterfall(selectedTraceId);
                    }}
                  />
                ) : waterfall ? (
                  <>
                    <div className="gt-waterfall-summary-bar">
                      <Space orientation="vertical" size={4}>
                        <Space size={8} wrap>
                          <strong>{waterfall.rootSpanName}</strong>
                          <Tag color={spanStatusTagColor(waterfall.status)}>
                            {waterfall.status.toUpperCase()}
                          </Tag>
                          <Tag color="blue" className="gt-mono">
                            {waterfall.system}
                            {waterfall.model ? ` / ${waterfall.model}` : ''}
                          </Tag>
                          <Tag
                            color="warning"
                            icon={<ThunderboltOutlined />}
                            className="gt-mono"
                          >
                            {bi('关键路径', 'Critical Path')}{' '}
                            {formatLatencyMs(waterfall.criticalPathDurationMs)} (
                            {waterfall.criticalPathSpanIds.length})
                          </Tag>
                        </Space>
                        <Space size={12} wrap className="gt-meta-stamp">
                          <span>Trace: {shortenTraceId(waterfall.traceId)}</span>
                          <span>
                            {bi('总耗时', 'Total')}:{' '}
                            {formatLatencyMs(waterfall.totalDurationMs)}
                          </span>
                          <span>
                            {bi('输入/输出 Token', 'In/Out Tokens')}:{' '}
                            {formatCount(waterfall.totalTokensIn, locale)} /{' '}
                            {formatCount(waterfall.totalTokensOut, locale)}
                          </span>
                          <span>
                            {bi('缓存命中 Token', 'Cache Read')}:{' '}
                            {formatCount(waterfall.cacheReadTokens, locale)}
                          </span>
                          <span>
                            {bi('估算成本', 'Est. Cost')}:{' '}
                            {formatMicroUsd(waterfall.totalCostMicroUsd)}
                          </span>
                        </Space>
                      </Space>

                      <Space size={8} wrap>
                        <Button
                          size="small"
                          icon={<CopyOutlined />}
                          onClick={() =>
                            void handleCopyValue(
                              waterfall.traceId,
                              ' Trace ID',
                              'Trace ID',
                            )
                          }
                        >
                          {bi('复制 Trace ID', 'Copy Trace ID')}
                        </Button>
                        <Button
                          size="small"
                          icon={<ExportOutlined />}
                          loading={exportingOtlp}
                          onClick={() => void handleExportOtlp(waterfall.traceId)}
                          data-testid="gt-export-single-trace-btn"
                        >
                          {bi('导出此链路 OTLP', 'Export Trace OTLP')}
                        </Button>
                      </Space>
                    </div>

                    {/* Waterfall Legend */}
                    <div className="gt-waterfall-legend">
                      <span className="gt-legend-item">
                        <span className="gt-legend-swatch gt-legend-swatch--chat" />
                        <span>chat</span>
                      </span>
                      <span className="gt-legend-item">
                        <span className="gt-legend-swatch gt-legend-swatch--tool" />
                        <span>execute_tool</span>
                      </span>
                      <span className="gt-legend-item">
                        <span className="gt-legend-swatch gt-legend-swatch--other" />
                        <span>{bi('其他操作', 'Other ops')}</span>
                      </span>
                      <span className="gt-legend-item">
                        <span className="gt-legend-swatch gt-legend-swatch--error" />
                        <span>{bi('错误 Span', 'Error')}</span>
                      </span>
                      <span className="gt-legend-item">
                        <span className="gt-legend-swatch gt-legend-swatch--critical" />
                        <span>{bi('关键路径描边', 'Critical Path')}</span>
                      </span>
                    </div>

                    {/* Zero-Dep CSS/SVG Waterfall Table */}
                    <div
                      className="gt-waterfall-table"
                      role="region"
                      aria-label={bi('Span 时间线瀑布图', 'Span timeline waterfall')}
                    >
                      <div className="gt-waterfall-header-row">
                        <span>{bi('Span 层级与操作', 'Span & Operation')}</span>
                        <div className="gt-waterfall-ruler">
                          {waterfallTicks.map((tick, idx) => (
                            <span key={`tick-${idx}`}>{tick}</span>
                          ))}
                        </div>
                        <span style={{ textAlign: 'right' }}>
                          {bi('耗时 / Token', 'Duration / Tokens')}
                        </span>
                      </div>

                      {waterfall.spans.map((span) => {
                        const geom = computeWaterfallBarGeometry(
                          span,
                          waterfall.totalDurationMs,
                        );
                        const isSelected = selectedSpan?.spanId === span.spanId;
                        const indentPx = Math.min(span.depth, 6) * 14;
                        return (
                          <button
                            key={span.spanId}
                            type="button"
                            className={`gt-waterfall-row${
                              isSelected ? ' gt-waterfall-row--selected' : ''
                            }`}
                            onClick={() => setSelectedSpanId(span.spanId)}
                            data-testid={`gt-waterfall-row-${span.spanId}`}
                            aria-pressed={isSelected}
                          >
                            <div
                              className="gt-waterfall-span-label"
                              style={{ paddingLeft: `${indentPx}px` }}
                            >
                              {span.depth > 0 ? (
                                <span
                                  className="gt-waterfall-tree-branch"
                                  aria-hidden="true"
                                >
                                  └─
                                </span>
                              ) : null}
                              <Tag color={operationTagColor(span.operation)}>
                                {span.operation}
                              </Tag>
                              <span
                                className="gt-waterfall-span-name"
                                title={span.name}
                              >
                                {span.toolName ?? span.name}
                              </span>
                              {span.criticalPath ? (
                                <Tag color="warning">CP</Tag>
                              ) : null}
                            </div>

                            <div className="gt-waterfall-track-cell">
                              <svg
                                className="gt-waterfall-svg"
                                viewBox="0 0 100 24"
                                preserveAspectRatio="none"
                                role="img"
                                aria-label={`${span.name} offset ${span.offsetMs}ms duration ${span.durationMs}ms`}
                              >
                                <line
                                  x1="25"
                                  y1="0"
                                  x2="25"
                                  y2="24"
                                  className="gt-waterfall-gridline"
                                />
                                <line
                                  x1="50"
                                  y1="0"
                                  x2="50"
                                  y2="24"
                                  className="gt-waterfall-gridline"
                                />
                                <line
                                  x1="75"
                                  y1="0"
                                  x2="75"
                                  y2="24"
                                  className="gt-waterfall-gridline"
                                />
                                <rect
                                  x={geom.leftPct}
                                  y={4}
                                  width={geom.widthPct}
                                  height={16}
                                  rx={2}
                                  className={`${waterfallBarClass(span)}${
                                    span.criticalPath
                                      ? ' gt-waterfall-bar--critical-stroke'
                                      : ''
                                  }`}
                                />
                              </svg>
                            </div>

                            <div className="gt-waterfall-metrics">
                              <span className="gt-waterfall-duration">
                                {formatLatencyMs(span.durationMs)} (+
                                {formatLatencyMs(span.offsetMs)})
                              </span>
                              <span className="gt-waterfall-tokens">
                                {span.tokensIn > 0 || span.tokensOut > 0
                                  ? `${formatCount(span.tokensIn, locale)}/${formatCount(span.tokensOut, locale)} tok`
                                  : `self ${formatLatencyMs(span.selfMs)}`}
                                {span.cacheReadTokens > 0
                                  ? ` · cache ${formatCount(span.cacheReadTokens, locale)}`
                                  : ''}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {/* Selected Span Detail Inspector */}
                    {selectedSpan ? (
                      <div
                        className="gt-span-inspector"
                        data-testid="gt-span-inspector"
                      >
                        <div className="gt-span-inspector-head">
                          <Space size={8} wrap>
                            <strong>{selectedSpan.name}</strong>
                            <Tag color={operationTagColor(selectedSpan.operation)}>
                              {selectedSpan.operation}
                            </Tag>
                            <Tag color={spanStatusTagColor(selectedSpan.status)}>
                              {selectedSpan.status.toUpperCase()}
                            </Tag>
                            <Tag className="gt-mono">{selectedSpan.kind}</Tag>
                            {selectedSpan.criticalPath ? (
                              <Tag color="warning">
                                {bi('位于关键路径', 'On Critical Path')}
                              </Tag>
                            ) : null}
                          </Space>
                          <span className="gt-meta-stamp">
                            spanId: {selectedSpan.spanId}
                          </span>
                        </div>

                        {selectedSpan.errorMessage ? (
                          <Alert
                            type="error"
                            showIcon
                            title={selectedSpan.errorMessage}
                          />
                        ) : null}

                        <Descriptions
                          size="small"
                          bordered
                          column={{ xs: 1, sm: 2, md: 3 }}
                        >
                          <Descriptions.Item label={bi('偏移 / 耗时', 'Offset / Duration')}>
                            <span className="gt-mono">
                              +{formatLatencyMs(selectedSpan.offsetMs)} /{' '}
                              {formatLatencyMs(selectedSpan.durationMs)} (self{' '}
                              {formatLatencyMs(selectedSpan.selfMs)})
                            </span>
                          </Descriptions.Item>
                          <Descriptions.Item label={bi('请求 / 响应模型', 'Request / Response Model')}>
                            <span className="gt-mono">
                              {selectedSpan.requestModel ?? '—'} /{' '}
                              {selectedSpan.responseModel ?? '—'}
                            </span>
                          </Descriptions.Item>
                          <Descriptions.Item label={bi('输入 / 输出 Token', 'Input / Output Tokens')}>
                            <span className="gt-mono">
                              {formatCount(selectedSpan.tokensIn, locale)} /{' '}
                              {formatCount(selectedSpan.tokensOut, locale)}
                            </span>
                          </Descriptions.Item>
                          <Descriptions.Item label={bi('缓存读取 / 写入 Token', 'Cache Read / Creation')}>
                            <span className="gt-mono">
                              {formatCount(selectedSpan.cacheReadTokens, locale)}{' '}
                              /{' '}
                              {formatCount(
                                selectedSpan.cacheCreationTokens,
                                locale,
                              )}
                            </span>
                          </Descriptions.Item>
                          <Descriptions.Item label={bi('估算成本', 'Cost')}>
                            <span className="gt-mono">
                              {formatMicroUsd(selectedSpan.costMicroUsd)}
                            </span>
                          </Descriptions.Item>
                          <Descriptions.Item label={bi('工具 / 父 Span', 'Tool / Parent Span')}>
                            <span className="gt-mono">
                              {selectedSpan.toolName ?? '—'} /{' '}
                              {selectedSpan.parentSpanId ?? 'root'}
                            </span>
                          </Descriptions.Item>
                        </Descriptions>

                        {Object.keys(selectedSpan.attributes).length > 0 ? (
                          <div className="gt-attr-grid">
                            {Object.entries(selectedSpan.attributes).map(
                              ([attrKey, attrVal]) => (
                                <div key={attrKey} className="gt-attr-row">
                                  <span className="gt-attr-key">{attrKey}</span>
                                  <span className="gt-attr-val">
                                    {formatAttributeValue(attrVal)}
                                  </span>
                                </div>
                              ),
                            )}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                ) : (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={bi(
                      '请选择左侧链路查看瀑布图详情',
                      'Select a trace on the left to inspect its waterfall',
                    )}
                  />
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    );
  };

  // ── Tab 2 Renderer: Control-Plane Config Drift & Executor Skew ─────────

  const renderConfigDriftTab = () => {
    const scoreRatio = driftReport
      ? Math.max(0, Math.min(1, driftReport.driftScore / 100))
      : 0;

    return (
      <div className="gt-tab-body" data-testid="gt-config-drift-tab">
        {/* Section 2A: Live Drift Report Summary & 6 Dimension Cards */}
        <section
          className="gt-section-card"
          aria-label={bi(
            '控制面配置漂移与执行器偏斜报告',
            'Control-Plane Config Drift & Executor Skew Report',
          )}
          data-testid="gt-drift-report-card"
        >
          <div className="gt-section-header">
            <div className="gt-section-title-group">
              <h3 className="gt-section-title">
                <RadarChartOutlined aria-hidden="true" />
                <span>
                  {bi(
                    '控制面配置漂移与执行器偏斜审计',
                    'Control-Plane Config Drift & Executor Skew',
                  )}
                </span>
                {driftReport ? (
                  <Tag className="gt-mono">{driftReport.schemaVersion}</Tag>
                ) : null}
              </h3>
              <p className="gt-section-desc">
                {bi(
                  '六维实时巡检（执行器协议偏斜、数据库迁移一致性、MCP 契约健康、定时任务与队列、安全基线、配置形态指纹），零原始密钥暴露，支持保存基线并与当前实时状态做增量 Diff。',
                  'Live 6-dimension fail-open audit across executor protocol skew, migration parity, MCP schema health, cron/queue health, security posture, and config fingerprint with secret-free snapshot diffing.',
                )}
              </p>
            </div>

            <div className="gt-header-actions">
              <Button
                icon={<ReloadOutlined />}
                loading={driftLoading}
                onClick={() => void loadDriftReport()}
                data-testid="gt-drift-refresh-btn"
              >
                {bi('重新巡检', 'Refresh Report')}
              </Button>
              <Button
                icon={<SaveOutlined />}
                disabled={!driftReport}
                onClick={handleSaveBaselineSnapshot}
                data-testid="gt-save-baseline-btn"
              >
                {bi('保存基线快照', 'Save Baseline Snapshot')}
              </Button>
              <Button
                icon={<DownloadOutlined />}
                disabled={!driftReport}
                onClick={handleDownloadDriftSnapshot}
                data-testid="gt-download-drift-btn"
              >
                {bi('下载快照 JSON', 'Download Snapshot')}
              </Button>
              <Button
                type="primary"
                icon={<DiffOutlined />}
                onClick={handleOpenCompareModal}
                data-testid="gt-open-compare-modal-btn"
              >
                {bi('与已保存快照比对', 'Compare vs Saved Snapshot')}
              </Button>
            </div>
          </div>

          {driftError && !driftReport ? (
            <StateError
              error={driftError}
              onRetry={() => void loadDriftReport()}
            />
          ) : driftLoading && !driftReport ? (
            <Skeleton active paragraph={{ rows: 5 }} />
          ) : driftReport ? (
            <>
              {/* Hero Drift Status Strip */}
              <div
                className={`gt-drift-hero gt-drift-hero--${driftReport.severity}`}
                data-testid="gt-drift-hero"
              >
                <Space orientation="vertical" size={6} style={{ flex: 1, minWidth: 220 }}>
                  <Space size={8} wrap>
                    <Tag color={driftSeverityTagColor(driftReport.severity)}>
                      {driftSeverityLabel(driftReport.severity)}
                    </Tag>
                    <span className="gt-meta-stamp">
                      {bi('副本', 'Replica')}: {driftReport.replicaId}
                    </span>
                    <span className="gt-meta-stamp">
                      {bi('生成于', 'Generated')}{' '}
                      {formatDateTime(driftReport.generatedAt)}
                    </span>
                  </Space>

                  <Space size={8} wrap>
                    <Tooltip title={driftReport.fingerprintSha256}>
                      <span
                        className="gt-hash-chip"
                        data-testid="gt-drift-fingerprint"
                      >
                        Fingerprint SHA-256:{' '}
                        {shortenSha256(driftReport.fingerprintSha256)}
                      </span>
                    </Tooltip>
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() =>
                        void handleCopyValue(
                          driftReport.fingerprintSha256,
                          '配置指纹 SHA-256',
                          'fingerprint SHA-256',
                        )
                      }
                    >
                      {bi('复制指纹', 'Copy Fingerprint')}
                    </Button>
                    {savedBaseline ? (
                      <Tag color="processing" data-testid="gt-saved-baseline-tag">
                        {bi('已存基线', 'Saved Baseline')}:{' '}
                        {shortenSha256(savedBaseline.fingerprintSha256)}
                      </Tag>
                    ) : null}
                  </Space>
                </Space>

                <div style={{ minWidth: 190 }}>
                  <div className="gt-drift-score-box">
                    <span
                      className="gt-drift-score-num"
                      data-testid="gt-drift-score"
                    >
                      {driftReport.driftScore}
                    </span>
                    <span className="gt-drift-score-max">
                      / 100 {bi('漂移分', 'Drift Score')}
                    </span>
                  </div>
                  <div
                    className="gt-meter-track"
                    role="progressbar"
                    aria-label={bi('总体漂移分数', 'Overall drift score')}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={driftReport.driftScore}
                    style={{ marginTop: 6 }}
                  >
                    <div
                      className={`gt-meter-fill${
                        driftReport.severity === 'watch'
                          ? ' gt-meter-fill--warning'
                          : driftReport.severity === 'drifted'
                            ? ' gt-meter-fill--danger'
                            : ''
                      }`}
                      style={{ transform: `scaleX(${scoreRatio})` }}
                    />
                  </div>
                  <div className="gt-meta-stamp" style={{ marginTop: 4 }}>
                    {bi('严重', 'Critical')}: {driftReport.counts.critical} ·{' '}
                    {bi('警告', 'Warn')}: {driftReport.counts.warn} ·{' '}
                    {bi('提示', 'Info')}: {driftReport.counts.info}
                  </div>
                </div>
              </div>

              {driftReport.degradedSources.length > 0 ? (
                <Alert
                  type="warning"
                  showIcon
                  data-testid="gt-degraded-sources-alert"
                  title={bi(
                    `部分探测数据源降级（fail-open）：${driftReport.degradedSources.join(', ')}`,
                    `Some audit sources degraded (fail-open): ${driftReport.degradedSources.join(', ')}`,
                  )}
                />
              ) : null}

              {/* 6 Canonical Dimension Cards */}
              <div
                className="gt-dimensions-grid"
                data-testid="gt-dimensions-grid"
              >
                {driftReport.dimensions.map((dim: ConfigDriftDimension) => {
                  const isSelected = selectedDimensionId === dim.id;
                  const metricEntries = Object.entries(dim.metrics ?? {}).slice(
                    0,
                    4,
                  );
                  return (
                    <button
                      key={dim.id}
                      type="button"
                      className={`gt-dimension-card gt-dimension-card--${dim.status}${
                        isSelected ? ' gt-dimension-card--selected' : ''
                      }`}
                      onClick={() =>
                        setSelectedDimensionId((prev) =>
                          prev === dim.id ? 'all' : dim.id,
                        )
                      }
                      aria-pressed={isSelected}
                      data-testid={`gt-dimension-card-${dim.id}`}
                    >
                      <div className="gt-dimension-head">
                        <h4 className="gt-dimension-title">
                          {dimensionLabel(dim.id, dim.title)}
                        </h4>
                        <Space size={4}>
                          {dim.degraded ? (
                            <Tag color="warning" icon={<WarningOutlined />}>
                              {bi('降级', 'Degraded')}
                            </Tag>
                          ) : null}
                          <Tag color={driftSeverityTagColor(dim.status)}>
                            {driftSeverityLabel(dim.status)}
                          </Tag>
                        </Space>
                      </div>

                      <p className="gt-dimension-summary">{dim.summary}</p>

                      {metricEntries.length > 0 ? (
                        <Space size={4} wrap>
                          {metricEntries.map(([k, v]) => (
                            <Tag key={k} className="gt-mono">
                              {k}: {formatPrimitiveValue(v)}
                            </Tag>
                          ))}
                        </Space>
                      ) : null}

                      <div className="gt-dimension-metrics">
                        <span>
                          {bi('得分', 'Score')}: {dim.score}/100
                        </span>
                        <span>
                          {bi('发现', 'Findings')}: {dim.findingCount} (C:
                          {dim.criticalCount} / W:{dim.warnCount})
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          ) : null}
        </section>

        {/* Section 2B: Prioritized Remediation Checklist */}
        {driftReport ? (
          <section
            className="gt-section-card"
            aria-label={bi('优先级修复清单', 'Prioritized Remediation Checklist')}
            data-testid="gt-remediation-card"
          >
            <div className="gt-section-header">
              <div className="gt-section-title-group">
                <h3 className="gt-section-title">
                  <CheckCircleOutlined aria-hidden="true" />
                  <span>
                    {bi('优先级修复清单', 'Prioritized Remediation Checklist')}
                  </span>
                  <Tag className="gt-mono">
                    {driftReport.remediationPlan.length}
                  </Tag>
                </h3>
                <p className="gt-section-desc">
                  {bi(
                    '按 P0 / P1 / P2 风险优先级排序的可执行修复步骤，覆盖所有已检出漂移项。',
                    'Actionable remediation steps prioritized by P0 / P1 / P2 risk across detected drift findings.',
                  )}
                </p>
              </div>
            </div>

            {driftReport.remediationPlan.length === 0 ? (
              <Alert
                type="success"
                showIcon
                title={bi(
                  '当前所有 6 个维度均保持一致，无需修复操作。',
                  'All 6 control-plane dimensions are clean. No remediation actions required.',
                )}
              />
            ) : (
              <div
                className="gt-remediation-list"
                data-testid="gt-remediation-list"
              >
                {driftReport.remediationPlan.map((step) => (
                  <div
                    key={step.id}
                    className={`gt-remediation-item gt-remediation-item--${step.priority}`}
                    data-testid={`gt-remediation-step-${step.id}`}
                  >
                    <div className="gt-remediation-body">
                      <div className="gt-remediation-title">
                        <Tag color={priorityTagColor(step.priority)}>
                          {step.priority.toUpperCase()} #{step.order}
                        </Tag>
                        <Tag color={findingSeverityTagColor(step.severity)}>
                          {findingSeverityLabel(step.severity)}
                        </Tag>
                        <Tag className="gt-mono">
                          {dimensionLabel(step.dimension)}
                        </Tag>
                        <span>{step.title}</span>
                      </div>
                      <p className="gt-remediation-action">{step.action}</p>
                      <span className="gt-remediation-desc gt-mono">
                        {bi('影响项', 'Affected')}: {step.affectedCount} ·{' '}
                        {step.findingCodes.join(', ')}
                      </span>
                    </div>

                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() =>
                        void handleCopyValue(
                          step.action,
                          '修复指令',
                          'remediation step',
                        )
                      }
                    >
                      {bi('复制步骤', 'Copy Step')}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : null}

        {/* Section 2C: Detailed Findings Table */}
        {driftReport ? (
          <section
            className="gt-section-card"
            aria-label={bi('漂移发现明细', 'Drift Findings Detail')}
            data-testid="gt-findings-card"
          >
            <div className="gt-section-header">
              <div className="gt-section-title-group">
                <h3 className="gt-section-title">
                  <span>{bi('漂移发现明细', 'Drift Findings')}</span>
                  <Tag className="gt-mono">{filteredDriftFindings.length}</Tag>
                  {selectedDimensionId !== 'all' ? (
                    <Tag
                      color="blue"
                      closable
                      onClose={() => setSelectedDimensionId('all')}
                    >
                      {dimensionLabel(selectedDimensionId)}
                    </Tag>
                  ) : null}
                </h3>
              </div>
              {selectedDimensionId !== 'all' ? (
                <Button
                  size="small"
                  onClick={() => setSelectedDimensionId('all')}
                >
                  {bi('显示全部维度', 'Show All Dimensions')}
                </Button>
              ) : null}
            </div>

            <Table<ConfigDriftFinding>
              rowKey="key"
              size="small"
              dataSource={filteredDriftFindings}
              columns={driftFindingColumns}
              pagination={{ pageSize: 10, hideOnSinglePage: true }}
              scroll={{ x: 760 }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={bi(
                      '该维度下未发现漂移问题',
                      'No drift findings detected for this scope',
                    )}
                  />
                ),
              }}
            />
          </section>
        ) : null}

        {/* Compare vs Saved Snapshot Modal */}
        <Modal
          open={compareModalOpen}
          destroyOnHidden
          width={860}
          title={bi(
            '与已保存快照比对（实时增量 Diff）',
            'Compare vs Saved Snapshot (Live Diff)',
          )}
          onCancel={() => setCompareModalOpen(false)}
          footer={[
            <Button key="close" onClick={() => setCompareModalOpen(false)}>
              {bi('关闭', 'Close')}
            </Button>,
            <Button
              key="run"
              type="primary"
              icon={<DiffOutlined />}
              loading={comparingDrift}
              onClick={() => void handleRunCompare()}
              data-testid="gt-run-compare-btn"
            >
              {bi('开始与实时状态比对', 'Compare Against Live State')}
            </Button>,
          ]}
          data-testid="gt-compare-modal"
        >
          <Space orientation="vertical" size={16} style={{ width: '100%' }}>
            <div className="gt-toolbar">
              <Segmented<CompareSourceMode>
                value={compareSourceMode}
                onChange={(val) => {
                  setCompareSourceMode(val);
                  setCompareInputError(null);
                }}
                options={[
                  {
                    value: 'saved',
                    label: bi('已保存的本地基线', 'Saved Local Baseline'),
                  },
                  {
                    value: 'paste',
                    label: bi('粘贴快照 JSON', 'Paste Snapshot JSON'),
                  },
                ]}
                data-testid="gt-compare-source-segmented"
              />
              <Input
                size="small"
                style={{ width: 260 }}
                maxLength={CONFIG_DRIFT_LABEL_MAX_LENGTH}
                value={baselineLabelInput}
                onChange={(e) => setBaselineLabelInput(e.target.value)}
                placeholder={bi('基线标签（可选）', 'Baseline label (optional)')}
                aria-label={bi('基线标签', 'Baseline label')}
                data-testid="gt-compare-label-input"
              />
            </div>

            {compareSourceMode === 'saved' ? (
              savedBaseline ? (
                <Alert
                  type="info"
                  showIcon
                  data-testid="gt-compare-saved-info"
                  title={bi(
                    `将使用已保存基线「${savedBaseline.label}」与控制面当前实时状态进行比对`,
                    `Comparing saved baseline "${savedBaseline.label}" against current live control-plane state`,
                  )}
                  description={
                    <span className="gt-mono">
                      Fingerprint: {shortenSha256(savedBaseline.fingerprintSha256)}{' '}
                      · Score: {savedBaseline.driftScore}/100 ·{' '}
                      {savedBaseline.generatedAt
                        ? formatDateTime(savedBaseline.generatedAt)
                        : '—'}
                    </span>
                  }
                />
              ) : (
                <Alert
                  type="warning"
                  showIcon
                  title={bi(
                    '尚未保存本地基线快照',
                    'No saved local baseline snapshot yet',
                  )}
                  description={bi(
                    '可点击下方按钮立即捕获当前报告作为基线，或切换到「粘贴快照 JSON」粘贴历史导出的 JSON。',
                    'Capture the current live report as a baseline first, or switch to "Paste Snapshot JSON" to paste an archived report.',
                  )}
                  action={
                    driftReport ? (
                      <Button
                        size="small"
                        onClick={handleSaveBaselineSnapshot}
                      >
                        {bi('立即保存当前基线', 'Save Current Now')}
                      </Button>
                    ) : null
                  }
                />
              )
            ) : (
              <Input.TextArea
                rows={6}
                value={pasteBaselineJson}
                onChange={(e) => {
                  setPasteBaselineJson(e.target.value);
                  setCompareInputError(null);
                }}
                placeholder={bi(
                  '粘贴历史保存的 ConfigDriftReportDto 或 ConfigDriftSnapshot JSON...',
                  'Paste an archived ConfigDriftReportDto or ConfigDriftSnapshot JSON object...',
                )}
                aria-label={bi('粘贴基线快照 JSON', 'Paste baseline snapshot JSON')}
                data-testid="gt-compare-paste-textarea"
                className="gt-mono"
              />
            )}

            {compareInputError ? (
              <Alert
                type="error"
                showIcon
                title={compareInputError}
                data-testid="gt-compare-input-error"
              />
            ) : null}

            {/* Comparison Diff Result */}
            {compareResult ? (
              <Space
                orientation="vertical"
                size={14}
                style={{ width: '100%' }}
                data-testid="gt-compare-result"
              >
                <div className="gt-drift-hero gt-drift-hero--info">
                  <Space orientation="vertical" size={4}>
                    <Space size={8} wrap>
                      <strong>
                        {compareResult.baselineLabel} -&gt;{' '}
                        {compareResult.currentLabel}
                      </strong>
                      <Tag color={driftSeverityTagColor(compareResult.severity)}>
                        {driftSeverityLabel(compareResult.severity)}
                      </Tag>
                      <Tag
                        color={
                          compareResult.fingerprintChanged
                            ? 'warning'
                            : 'success'
                        }
                      >
                        {compareResult.fingerprintChanged
                          ? bi('配置指纹已变更', 'Fingerprint Changed')
                          : bi('配置指纹未变', 'Fingerprint Unchanged')}
                      </Tag>
                    </Space>
                    <span className="gt-meta-stamp">
                      {bi('分数变化', 'Score')}:{' '}
                      {compareResult.baselineDriftScore} -&gt;{' '}
                      {compareResult.currentDriftScore} (
                      {computeDriftScoreDeltaText(compareResult.scoreDelta)}) ·{' '}
                      {formatDateTime(compareResult.comparedAt)}
                    </span>
                  </Space>
                </div>

                {/* Summary 4-Card Strip */}
                <div className="gt-diff-summary-grid">
                  <div className="gt-diff-card gt-diff-card--added">
                    <span className="gt-kpi-label">
                      {bi('新增问题', 'Added Findings')}
                    </span>
                    <span
                      className="gt-kpi-value"
                      data-testid="gt-diff-added-count"
                    >
                      +{compareResult.summary.addedCount}
                    </span>
                  </div>
                  <div className="gt-diff-card gt-diff-card--removed">
                    <span className="gt-kpi-label">
                      {bi('已消除问题', 'Removed / Resolved')}
                    </span>
                    <span
                      className="gt-kpi-value"
                      data-testid="gt-diff-removed-count"
                    >
                      -{compareResult.summary.removedCount}
                    </span>
                  </div>
                  <div className="gt-diff-card gt-diff-card--changed">
                    <span className="gt-kpi-label">
                      {bi('状态变更', 'Changed Findings')}
                    </span>
                    <span
                      className="gt-kpi-value"
                      data-testid="gt-diff-changed-count"
                    >
                      ~{compareResult.summary.changedCount}
                    </span>
                  </div>
                  <div className="gt-diff-card">
                    <span className="gt-kpi-label">
                      {bi('配置字段差异', 'Config Shape Diffs')}
                    </span>
                    <span className="gt-kpi-value">
                      {compareResult.summary.configShapeDiffCount}
                    </span>
                  </div>
                </div>

                {/* Added Findings */}
                {compareResult.addedFindings.length > 0 ? (
                  <div
                    className="gt-diff-section"
                    data-testid="gt-diff-added-list"
                  >
                    <strong>
                      <CloseCircleOutlined aria-hidden="true" />{' '}
                      {bi('新增漂移项', 'Added Findings')} (
                      {compareResult.addedFindings.length})
                    </strong>
                    {compareResult.addedFindings.map((item) => (
                      <div
                        key={item.key}
                        className="gt-diff-row gt-diff-row--added"
                      >
                        <Space size={6} wrap>
                          <Tag color="error">{bi('新增', 'ADDED')}</Tag>
                          <Tag color={findingSeverityTagColor(item.severity)}>
                            {findingSeverityLabel(item.severity)}
                          </Tag>
                          <Text code>{item.code}</Text>
                          <strong>{item.title}</strong>
                        </Space>
                        <Text type="secondary">{item.detail}</Text>
                      </div>
                    ))}
                  </div>
                ) : null}

                {/* Removed Findings */}
                {compareResult.removedFindings.length > 0 ? (
                  <div
                    className="gt-diff-section"
                    data-testid="gt-diff-removed-list"
                  >
                    <strong>
                      <CheckCircleOutlined aria-hidden="true" />{' '}
                      {bi('已消除漂移项', 'Removed / Resolved Findings')} (
                      {compareResult.removedFindings.length})
                    </strong>
                    {compareResult.removedFindings.map((item) => (
                      <div
                        key={item.key}
                        className="gt-diff-row gt-diff-row--removed"
                      >
                        <Space size={6} wrap>
                          <Tag color="success">{bi('已消除', 'REMOVED')}</Tag>
                          <Tag color={findingSeverityTagColor(item.severity)}>
                            {findingSeverityLabel(item.severity)}
                          </Tag>
                          <Text code>{item.code}</Text>
                          <strong>{item.title}</strong>
                        </Space>
                        <Text type="secondary">{item.detail}</Text>
                      </div>
                    ))}
                  </div>
                ) : null}

                {/* Changed Findings */}
                {compareResult.changedFindings.length > 0 ? (
                  <div
                    className="gt-diff-section"
                    data-testid="gt-diff-changed-list"
                  >
                    <strong>
                      <WarningOutlined aria-hidden="true" />{' '}
                      {bi('变更漂移项', 'Changed Findings')} (
                      {compareResult.changedFindings.length})
                    </strong>
                    {compareResult.changedFindings.map(
                      (item: ConfigDriftChangedFinding) => (
                        <div
                          key={item.key}
                          className="gt-diff-row gt-diff-row--changed"
                        >
                          <Space size={6} wrap>
                            <Tag
                              color={
                                item.direction === 'regressed'
                                  ? 'error'
                                  : item.direction === 'improved'
                                    ? 'success'
                                    : 'warning'
                              }
                            >
                              {item.direction.toUpperCase()}
                            </Tag>
                            <Tag
                              color={findingSeverityTagColor(
                                item.previousSeverity,
                              )}
                            >
                              {findingSeverityLabel(item.previousSeverity)}
                            </Tag>
                            <span>-&gt;</span>
                            <Tag
                              color={findingSeverityTagColor(
                                item.currentSeverity,
                              )}
                            >
                              {findingSeverityLabel(item.currentSeverity)}
                            </Tag>
                            <Text code>{item.code}</Text>
                            <strong>{item.after.title}</strong>
                          </Space>
                          <Text type="secondary" className="gt-mono">
                            {bi('变更字段', 'Changed fields')}:{' '}
                            {item.changedFields.join(', ')}
                          </Text>
                        </div>
                      ),
                    )}
                  </div>
                ) : null}

                {/* Dimension Deltas */}
                {compareResult.dimensionDeltas.length > 0 ? (
                  <Table<ConfigDriftDimensionDelta>
                    rowKey="id"
                    size="small"
                    pagination={false}
                    dataSource={compareResult.dimensionDeltas}
                    columns={dimensionDeltaColumns}
                    scroll={{ x: 640 }}
                  />
                ) : null}

                {/* Config Shape Diffs */}
                {compareResult.configShapeDiffs.length > 0 ? (
                  <div className="gt-diff-section">
                    <strong>
                      {bi('配置形态差异', 'Config Shape Diffs')} (
                      {compareResult.configShapeDiffs.length})
                    </strong>
                    <Table<ConfigDriftConfigShapeDiffItem>
                      rowKey="path"
                      size="small"
                      pagination={false}
                      dataSource={compareResult.configShapeDiffs}
                      columns={configShapeDiffColumns}
                    />
                  </div>
                ) : null}
              </Space>
            ) : null}
          </Space>
        </Modal>
      </div>
    );
  };

  return (
    <div className="gt-panel" data-testid="genai-traces-drift-panel">
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as GenAiTracesAndDriftTabKey)}
        items={[
          {
            key: 'genai-traces',
            label: (
              <Space size={6}>
                <BranchesOutlined aria-hidden="true" />
                <span>
                  {bi(
                    'OpenTelemetry gen_ai.* 链路瀑布图',
                    'OpenTelemetry gen_ai.* Traces & Waterfall',
                  )}
                </span>
              </Space>
            ),
            children: renderGenAiTracesTab(),
          },
          {
            key: 'config-drift',
            label: (
              <Space size={6}>
                <RadarChartOutlined aria-hidden="true" />
                <span>
                  {bi(
                    '控制面配置漂移与执行器偏斜',
                    'Control-Plane Config Drift & Executor Skew',
                  )}
                </span>
              </Space>
            ),
            children: renderConfigDriftTab(),
          },
        ]}
      />
    </div>
  );
}

export default GenAiTracesAndDriftPanel;
