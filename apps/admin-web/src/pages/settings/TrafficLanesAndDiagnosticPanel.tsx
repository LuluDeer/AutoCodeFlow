// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2081 > 900、TrafficLanesAndDiagnosticPanel@L190 函数体 2053 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Traffic Lanes Bulkhead, Live In-Flight Hang Diagnostics & Consistent-Alias
 * Diagnostic Archive / Pre-Deploy Egress Proxy Validator Panel.
 *
 * Two ADMIN-governed tabs (gracefully renders a read-only Admin notice without
 * issuing privileged API calls when `!canManage`):
 * 1. Traffic Lanes Bulkhead & Live In-Flight Diagnostics (BE-9, `/runtime-ops/traffic-lanes`):
 *    - 3 bulkhead lane cards (`control` reserved, `interactive`, `background_data`)
 *      with live concurrency vs cap bars, utilization %, admitted vs shed (`429`) counters.
 *    - Live slow in-flight requests table (`reqId`, `lane`, `method`, `routePattern`, `elapsedMs`)
 *      + "Capture Hang Snapshot" action + ring-buffered snapshot viewer.
 * 2. Consistent-Alias Diagnostic Archive & Egress Proxy Validator (BE-8, `/health/diagnostic-bundle`):
 *    - One-click "Export Redacted Diagnostic Bundle" showing consistent alias counts
 *      (`[SECRET_01]`, `[IP_01]`, `[HOST_01]`, `[EMAIL_01]`), per-file SHA-256 table,
 *      Copy JSON & Download `.json` bundle.
 *    - Pre-Deploy Egress Proxy Validator (`proxyUrl`, `allowedUrls`, `deniedUrls`,
 *      optional `customCaPem`) showing static dry-run pass/fail probes & PEM validation.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Empty,
  Input,
  InputNumber,
  Segmented,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  CameraOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DownloadOutlined,
  EyeOutlined,
  FileProtectOutlined,
  GlobalOutlined,
  LockOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';

import {
  DEFAULT_INFLIGHT_LIMIT,
  DEFAULT_SNAPSHOTS_LIMIT,
  DIAGNOSTIC_MAX_ITEMS_DEFAULT,
  DIAGNOSTIC_MAX_ITEMS_MAX,
  DIAGNOSTIC_MAX_ITEMS_MIN,
  PROXY_MAX_CA_PEM_CHARS,
  SNAPSHOT_REASON_MAX_LENGTH,
  TRAFFIC_LANES,
  captureTrafficSnapshot,
  exportDiagnosticBundle,
  getTrafficLanesStatus,
  listInFlightRequests,
  listTrafficSnapshots,
  validateEgressProxy,
  type DiagnosticBundleArchiveResponse,
  type DiagnosticBundleFile,
  type InFlightRequestEntry,
  type InFlightRequestsResponse,
  type ProxyTargetEvaluation,
  type TrafficDiagnosticSnapshot,
  type TrafficDiagnosticTabKey,
  type TrafficLane,
  type TrafficLaneStats,
  type TrafficLaneStatusResponse,
  type TrafficLanesAndDiagnosticPanelProps,
  type TrafficSnapshotsListResponse,
  type ValidateEgressProxyResponse,
} from '../../api/trafficAndDiagnostic';
import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { currentLocale } from '../../utils/locale';
import {
  formatDateTime,
  formatDurationShort,
  formatLatencyMs,
} from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  buildDiagnosticBundleFilename,
  computeLaneFillRatio,
  computeLaneTone,
  formatByteSize,
  formatCount,
  formatUptimeSeconds,
  parseLineSeparatedList,
  shortenSha256,
} from './trafficAndDiagnosticTypes';
import './traffic-and-diagnostic.css';

const { Text } = Typography;

type LaneFilterValue = 'all' | TrafficLane;
type MinElapsedPreset = 'all' | 'slow' | '5s' | '10s';

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback.
    }
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function triggerJsonDownload(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function laneTagColor(lane: TrafficLane): string {
  switch (lane) {
    case 'control':
      return 'blue';
    case 'interactive':
      return 'cyan';
    case 'background_data':
      return 'default';
  }
}

function methodTagColor(method: string): string {
  const upper = method.toUpperCase();
  if (upper === 'GET' || upper === 'HEAD') return 'blue';
  if (upper === 'POST') return 'green';
  if (upper === 'PUT' || upper === 'PATCH') return 'orange';
  if (upper === 'DELETE') return 'red';
  return 'default';
}

function eventLoopStatusColor(status: string): string {
  if (status === 'stalled') return 'error';
  if (status === 'degraded') return 'warning';
  return 'success';
}

function routingTagColor(routing: ProxyTargetEvaluation['routing']): string {
  if (routing === 'via_proxy') return 'blue';
  if (routing === 'direct_bypass') return 'cyan';
  return 'error';
}

export function TrafficLanesAndDiagnosticPanel({
  canManage,
  defaultTab = 'traffic-lanes',
}: TrafficLanesAndDiagnosticPanelProps = {}) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);

  const user = useAuthStore((s) => s.user);
  const effectiveCanManage = canManage ?? isAdminUser(user);

  const [activeTab, setActiveTab] =
    useState<TrafficDiagnosticTabKey>(defaultTab);

  // ── Tab 1: Traffic Lanes & In-Flight Diagnostics State (BE-9) ───────────
  const [laneStatus, setLaneStatus] =
    useState<TrafficLaneStatusResponse | null>(null);
  const [inFlight, setInFlight] = useState<InFlightRequestsResponse | null>(
    null,
  );
  const [snapshotsList, setSnapshotsList] =
    useState<TrafficSnapshotsListResponse | null>(null);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string | null>(
    null,
  );

  const [trafficLoading, setTrafficLoading] = useState(false);
  const [trafficError, setTrafficError] = useState<unknown>(null);

  const [laneFilter, setLaneFilter] = useState<LaneFilterValue>('all');
  const [minElapsedPreset, setMinElapsedPreset] =
    useState<MinElapsedPreset>('all');
  const [inFlightLoading, setInFlightLoading] = useState(false);

  const [snapshotReason, setSnapshotReason] = useState('');
  const [capturingSnapshot, setCapturingSnapshot] = useState(false);

  // ── Tab 2: Diagnostic Archive & Egress Proxy Validator State (BE-8) ─────
  const [maxItemsPerSection, setMaxItemsPerSection] = useState<number>(
    DIAGNOSTIC_MAX_ITEMS_DEFAULT,
  );
  const [exportingBundle, setExportingBundle] = useState(false);
  const [bundle, setBundle] = useState<DiagnosticBundleArchiveResponse | null>(
    null,
  );
  const [previewFilePath, setPreviewFilePath] = useState<string | null>(null);

  const [proxyUrl, setProxyUrl] = useState('');
  const [allowedUrlsText, setAllowedUrlsText] = useState('');
  const [deniedUrlsText, setDeniedUrlsText] = useState('');
  const [noProxyHostsText, setNoProxyHostsText] = useState('');
  const [allowPrivateNetwork, setAllowPrivateNetwork] = useState(false);
  const [customCaPem, setCustomCaPem] = useState('');
  const [proxyFormError, setProxyFormError] = useState<string | null>(null);
  const [validatingProxy, setValidatingProxy] = useState(false);
  const [proxyResult, setProxyResult] =
    useState<ValidateEgressProxyResponse | null>(null);

  // ── Race Guards & Abort Controllers ─────────────────────────────────────
  const trafficGuard = useRaceGuard();
  const inFlightGuard = useRaceGuard();
  const snapshotGuard = useRaceGuard();
  const exportGuard = useRaceGuard();
  const proxyGuard = useRaceGuard();

  const trafficAbortRef = useRef<AbortController | null>(null);
  const inFlightAbortRef = useRef<AbortController | null>(null);
  const snapshotAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const proxyAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      trafficAbortRef.current?.abort();
      inFlightAbortRef.current?.abort();
      snapshotAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      proxyAbortRef.current?.abort();
    };
  }, []);

  const resolveMinElapsedMs = useCallback(
    (preset: MinElapsedPreset, slowThresholdMs: number): number => {
      switch (preset) {
        case 'slow':
          return slowThresholdMs > 0 ? slowThresholdMs : 2000;
        case '5s':
          return 5000;
        case '10s':
          return 10000;
        default:
          return 0;
      }
    },
    [],
  );

  // ── Data Loaders (BE-9) ─────────────────────────────────────────────────

  const loadTrafficOverview = useCallback(
    async (
      nextLane: LaneFilterValue = laneFilter,
      nextPreset: MinElapsedPreset = minElapsedPreset,
    ) => {
      if (!effectiveCanManage) return;

      trafficAbortRef.current?.abort();
      const controller = new AbortController();
      trafficAbortRef.current = controller;
      const seq = trafficGuard.next();

      setTrafficLoading(true);
      setTrafficError(null);

      const thresholdGuess = laneStatus?.slowRequestThresholdMs ?? 2000;
      const minElapsedMs = resolveMinElapsedMs(nextPreset, thresholdGuess);

      try {
        const [statusRes, inflightRes, snapshotsRes] = await Promise.all([
          getTrafficLanesStatus(controller.signal),
          listInFlightRequests(
            {
              minElapsedMs,
              ...(nextLane !== 'all' ? { lane: nextLane } : {}),
              limit: DEFAULT_INFLIGHT_LIMIT,
            },
            controller.signal,
          ),
          listTrafficSnapshots(DEFAULT_SNAPSHOTS_LIMIT, controller.signal),
        ]);

        if (!trafficGuard.isLatest(seq)) return;

        setLaneStatus(statusRes);
        setInFlight(inflightRes);
        setSnapshotsList(snapshotsRes);
        setSelectedSnapshotId((prev) => {
          if (
            prev &&
            snapshotsRes.items.some((item) => item.id === prev)
          ) {
            return prev;
          }
          return snapshotsRes.items[0]?.id ?? null;
        });
      } catch (err: unknown) {
        if (isCancel(err) || !trafficGuard.isLatest(seq)) return;
        setTrafficError(err);
      } finally {
        if (trafficGuard.isLatest(seq)) {
          setTrafficLoading(false);
        }
      }
    },
    [
      effectiveCanManage,
      laneFilter,
      laneStatus?.slowRequestThresholdMs,
      minElapsedPreset,
      resolveMinElapsedMs,
      trafficGuard,
    ],
  );

  const loadFilteredInFlight = useCallback(
    async (nextLane: LaneFilterValue, nextPreset: MinElapsedPreset) => {
      if (!effectiveCanManage) return;

      inFlightAbortRef.current?.abort();
      const controller = new AbortController();
      inFlightAbortRef.current = controller;
      const seq = inFlightGuard.next();

      setInFlightLoading(true);
      const slowMs =
        laneStatus?.slowRequestThresholdMs ??
        inFlight?.slowThresholdMs ??
        2000;
      const minElapsedMs = resolveMinElapsedMs(nextPreset, slowMs);

      try {
        const res = await listInFlightRequests(
          {
            minElapsedMs,
            ...(nextLane !== 'all' ? { lane: nextLane } : {}),
            limit: DEFAULT_INFLIGHT_LIMIT,
          },
          controller.signal,
        );
        if (!inFlightGuard.isLatest(seq)) return;
        setInFlight(res);
      } catch (err: unknown) {
        if (isCancel(err) || !inFlightGuard.isLatest(seq)) return;
        showApiError(
          err,
          bi('加载在途请求失败', 'Failed to load in-flight requests'),
        );
      } finally {
        if (inFlightGuard.isLatest(seq)) {
          setInFlightLoading(false);
        }
      }
    },
    [
      bi,
      effectiveCanManage,
      inFlight?.slowThresholdMs,
      inFlightGuard,
      laneStatus?.slowRequestThresholdMs,
      resolveMinElapsedMs,
    ],
  );

  useEffect(() => {
    if (!effectiveCanManage) return;
    void loadTrafficOverview('all', 'all');
    // Only trigger initial mount load when admin permission activates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveCanManage]);

  const handleLaneFilterChange = useCallback(
    (value: LaneFilterValue) => {
      setLaneFilter(value);
      void loadFilteredInFlight(value, minElapsedPreset);
    },
    [loadFilteredInFlight, minElapsedPreset],
  );

  const handleMinElapsedPresetChange = useCallback(
    (value: MinElapsedPreset) => {
      setMinElapsedPreset(value);
      void loadFilteredInFlight(laneFilter, value);
    },
    [laneFilter, loadFilteredInFlight],
  );

  const handleCaptureSnapshot = useCallback(async () => {
    if (!effectiveCanManage) return;

    snapshotAbortRef.current?.abort();
    const controller = new AbortController();
    snapshotAbortRef.current = controller;
    const seq = snapshotGuard.next();
    setCapturingSnapshot(true);

    try {
      const captured = await captureTrafficSnapshot(
        { reason: snapshotReason.trim() || 'manual' },
        controller.signal,
      );
      if (!snapshotGuard.isLatest(seq)) return;

      setSnapshotReason('');
      setSelectedSnapshotId(captured.id);
      setSnapshotsList((prev) => {
        const capacity = prev?.capacity ?? DEFAULT_SNAPSHOTS_LIMIT;
        const existing = prev?.items ?? [];
        const merged = [
          captured,
          ...existing.filter((item) => item.id !== captured.id),
        ].slice(0, capacity);
        return {
          capturedAt: captured.capturedAt,
          capacity,
          count: merged.length,
          items: merged,
        };
      });
      setLaneStatus((prev) =>
        prev
          ? {
              ...prev,
              recentSnapshotsCount: Math.min(
                prev.snapshotRingCapacity,
                prev.recentSnapshotsCount + 1,
              ),
              lastSnapshotAt: captured.capturedAt,
            }
          : prev,
      );
      message.success(
        bi('已采集挂起诊断快照并写入环形缓冲', 'Captured hang diagnostic snapshot'),
      );
    } catch (err: unknown) {
      if (isCancel(err) || !snapshotGuard.isLatest(seq)) return;
      showApiError(
        err,
        bi('采集挂起诊断快照失败', 'Failed to capture hang diagnostic snapshot'),
      );
    } finally {
      if (snapshotGuard.isLatest(seq)) {
        setCapturingSnapshot(false);
      }
    }
  }, [bi, effectiveCanManage, snapshotGuard, snapshotReason]);

  // ── Actions (BE-8) ──────────────────────────────────────────────────────

  const handleExportBundle = useCallback(async () => {
    if (!effectiveCanManage) return;

    exportAbortRef.current?.abort();
    const controller = new AbortController();
    exportAbortRef.current = controller;
    const seq = exportGuard.next();
    setExportingBundle(true);

    try {
      const res = await exportDiagnosticBundle(
        { maxItemsPerSection },
        controller.signal,
      );
      if (!exportGuard.isLatest(seq)) return;
      setBundle(res);
      setPreviewFilePath(res.files[0]?.path ?? null);
      message.success(
        bi(
          `已导出脱敏诊断包（共 ${res.files.length} 个文件）`,
          `Exported redacted diagnostic bundle (${res.files.length} files)`,
        ),
      );
    } catch (err: unknown) {
      if (isCancel(err) || !exportGuard.isLatest(seq)) return;
      showApiError(
        err,
        bi('导出脱敏诊断包失败', 'Failed to export diagnostic bundle'),
      );
    } finally {
      if (exportGuard.isLatest(seq)) {
        setExportingBundle(false);
      }
    }
  }, [bi, effectiveCanManage, exportGuard, maxItemsPerSection]);

  const serializedBundleJson = useMemo(() => {
    if (!bundle) return '';
    return JSON.stringify(bundle, null, 2);
  }, [bundle]);

  const handleCopyBundle = useCallback(async () => {
    if (!serializedBundleJson) return;
    const ok = await copyTextToClipboard(serializedBundleJson);
    if (ok) {
      message.success(
        bi('已复制诊断包 JSON 到剪贴板', 'Copied diagnostic bundle JSON to clipboard'),
      );
    } else {
      message.error(
        bi('复制失败，请改为下载 .json 文件', 'Copy failed. Please download the .json file instead'),
      );
    }
  }, [bi, serializedBundleJson]);

  const handleDownloadBundle = useCallback(() => {
    if (!bundle || !serializedBundleJson) return;
    const filename = buildDiagnosticBundleFilename(bundle.generatedAt);
    triggerJsonDownload(serializedBundleJson, filename);
    message.success(
      bi(`已下载 ${filename}`, `Downloaded ${filename}`),
    );
  }, [bi, bundle, serializedBundleJson]);

  const handleCopySha256 = useCallback(
    async (sha256: string, label: string) => {
      const ok = await copyTextToClipboard(sha256);
      if (ok) {
        message.success(
          bi(`已复制 ${label} 的 SHA-256`, `Copied SHA-256 for ${label}`),
        );
      } else {
        message.error(bi('复制 SHA-256 失败', 'Failed to copy SHA-256'));
      }
    },
    [bi],
  );

  const handleValidateProxy = useCallback(async () => {
    if (!effectiveCanManage) return;

    const trimmedProxyUrl = proxyUrl.trim();
    if (!trimmedProxyUrl) {
      setProxyFormError(
        bi(
          '请输入待校验的出口代理地址（例如 http://proxy.corp.internal:8080）',
          'Please enter an egress proxy URL (for example, http://proxy.corp.internal:8080)',
        ),
      );
      return;
    }

    setProxyFormError(null);
    proxyAbortRef.current?.abort();
    const controller = new AbortController();
    proxyAbortRef.current = controller;
    const seq = proxyGuard.next();
    setValidatingProxy(true);

    try {
      const allowedUrls = parseLineSeparatedList(allowedUrlsText);
      const deniedUrls = parseLineSeparatedList(deniedUrlsText);
      const noProxyHosts = parseLineSeparatedList(noProxyHostsText);

      const res = await validateEgressProxy(
        {
          proxyUrl: trimmedProxyUrl,
          ...(allowedUrls.length > 0 ? { allowedUrls } : {}),
          ...(deniedUrls.length > 0 ? { deniedUrls } : {}),
          ...(noProxyHosts.length > 0 ? { noProxyHosts } : {}),
          ...(customCaPem.trim() ? { customCaPem: customCaPem.trim() } : {}),
          allowPrivateNetwork,
        },
        controller.signal,
      );

      if (!proxyGuard.isLatest(seq)) return;
      setProxyResult(res);
      if (res.valid) {
        message.success(
          bi('出口代理预检通过', 'Egress proxy pre-deploy validation passed'),
        );
      } else {
        message.warning(
          bi(
            `出口代理预检发现 ${res.summary.errorCount} 项错误与 ${res.summary.failed} 项探针失败`,
            `Validation found ${res.summary.errorCount} errors and ${res.summary.failed} failed probes`,
          ),
        );
      }
    } catch (err: unknown) {
      if (isCancel(err) || !proxyGuard.isLatest(seq)) return;
      showApiError(
        err,
        bi('执行出口代理预检失败', 'Failed to validate egress proxy configuration'),
      );
    } finally {
      if (proxyGuard.isLatest(seq)) {
        setValidatingProxy(false);
      }
    }
  }, [
    allowPrivateNetwork,
    allowedUrlsText,
    bi,
    customCaPem,
    deniedUrlsText,
    effectiveCanManage,
    noProxyHostsText,
    proxyGuard,
    proxyUrl,
  ]);

  // ── Derived View Helpers ────────────────────────────────────────────────

  const laneLabel = useCallback(
    (lane: TrafficLane): string => {
      switch (lane) {
        case 'control':
          return bi('控制面预留车道', 'Control Plane');
        case 'interactive':
          return bi('交互请求车道', 'Interactive');
        case 'background_data':
          return bi('后台数据车道', 'Background / Data');
      }
    },
    [bi],
  );

  const orderedLanes = useMemo<TrafficLaneStats[]>(() => {
    if (!laneStatus) return [];
    const byId = new Map(laneStatus.lanes.map((item) => [item.lane, item]));
    return TRAFFIC_LANES.map((id) => byId.get(id)).filter(
      (item): item is TrafficLaneStats => Boolean(item),
    );
  }, [laneStatus]);

  const anySheddingActive = useMemo(
    () => orderedLanes.some((lane) => lane.sheddingActive),
    [orderedLanes],
  );

  const selectedSnapshot = useMemo<TrafficDiagnosticSnapshot | null>(() => {
    const items = snapshotsList?.items ?? [];
    if (items.length === 0) return null;
    if (selectedSnapshotId) {
      const hit = items.find((item) => item.id === selectedSnapshotId);
      if (hit) return hit;
    }
    return items[0] ?? null;
  }, [selectedSnapshotId, snapshotsList]);

  const previewFile = useMemo<DiagnosticBundleFile | null>(() => {
    if (!bundle || !previewFilePath) return null;
    return bundle.files.find((f) => f.path === previewFilePath) ?? null;
  }, [bundle, previewFilePath]);

  // ── Table Column Definitions ────────────────────────────────────────────

  const inFlightColumns = useMemo<TableProps<InFlightRequestEntry>['columns']>(
    () => [
      {
        title: bi('请求 ID', 'Request ID'),
        dataIndex: 'reqId',
        key: 'reqId',
        width: 170,
        render: (val: string) => (
          <Text className="td-mono" code>
            {val}
          </Text>
        ),
      },
      {
        title: bi('车道', 'Lane'),
        dataIndex: 'lane',
        key: 'lane',
        width: 150,
        render: (lane: TrafficLane) => (
          <Tag color={laneTagColor(lane)}>{laneLabel(lane)}</Tag>
        ),
      },
      {
        title: bi('方法', 'Method'),
        dataIndex: 'method',
        key: 'method',
        width: 90,
        render: (method: string) => (
          <Tag color={methodTagColor(method)} className="td-mono">
            {method}
          </Tag>
        ),
      },
      {
        title: bi('路由模板', 'Route Pattern'),
        dataIndex: 'routePattern',
        key: 'routePattern',
        ellipsis: true,
        render: (route: string) => <span className="td-mono">{route}</span>,
      },
      {
        title: bi('已耗时', 'Elapsed'),
        dataIndex: 'elapsedMs',
        key: 'elapsedMs',
        width: 150,
        render: (ms: number, row: InFlightRequestEntry) => {
          const slowThreshold =
            inFlight?.slowThresholdMs ??
            laneStatus?.slowRequestThresholdMs ??
            2000;
          const chipClass =
            ms >= slowThreshold * 2
              ? 'td-elapsed-chip td-elapsed-chip--danger'
              : row.isSlow || ms >= slowThreshold
                ? 'td-elapsed-chip td-elapsed-chip--warn'
                : 'td-elapsed-chip';
          return (
            <Space size={6}>
              <span className={chipClass}>{formatDurationShort(ms)}</span>
              {row.isSlow ? (
                <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                  {bi('慢请求', 'Slow')}
                </Tag>
              ) : null}
            </Space>
          );
        },
      },
      {
        title: bi('开始时间', 'Started'),
        dataIndex: 'startedAt',
        key: 'startedAt',
        width: 170,
        render: (iso: string) => (
          <span className="td-meta-stamp">{formatDateTime(iso)}</span>
        ),
      },
    ],
    [
      bi,
      inFlight?.slowThresholdMs,
      laneLabel,
      laneStatus?.slowRequestThresholdMs,
    ],
  );

  const snapshotTopColumns = useMemo<
    TableProps<InFlightRequestEntry>['columns']
  >(
    () => [
      {
        title: bi('请求 ID', 'Req ID'),
        dataIndex: 'reqId',
        key: 'reqId',
        width: 145,
        render: (val: string) => <span className="td-mono">{val}</span>,
      },
      {
        title: bi('车道', 'Lane'),
        dataIndex: 'lane',
        key: 'lane',
        width: 120,
        render: (lane: TrafficLane) => (
          <Tag color={laneTagColor(lane)}>{lane}</Tag>
        ),
      },
      {
        title: bi('方法与路由', 'Method & Route'),
        key: 'route',
        ellipsis: true,
        render: (_: unknown, row: InFlightRequestEntry) => (
          <Space size={6}>
            <Tag color={methodTagColor(row.method)} className="td-mono">
              {row.method}
            </Tag>
            <span className="td-mono">{row.routePattern}</span>
          </Space>
        ),
      },
      {
        title: bi('已耗时', 'Elapsed'),
        dataIndex: 'elapsedMs',
        key: 'elapsedMs',
        width: 110,
        render: (ms: number, row: InFlightRequestEntry) => (
          <span
            className={
              row.isSlow
                ? 'td-elapsed-chip td-elapsed-chip--warn'
                : 'td-elapsed-chip'
            }
          >
            {formatDurationShort(ms)}
          </span>
        ),
      },
    ],
    [bi],
  );

  const bundleFileColumns = useMemo<
    TableProps<DiagnosticBundleFile>['columns']
  >(
    () => [
      {
        title: bi('归档文件', 'Archive File'),
        dataIndex: 'path',
        key: 'path',
        render: (path: string) => (
          <span className="td-mono" style={{ fontWeight: 600 }}>
            {path}
          </span>
        ),
      },
      {
        title: bi('大小', 'Size'),
        dataIndex: 'bytes',
        key: 'bytes',
        width: 110,
        render: (bytes: number) => (
          <span className="td-mono">{formatByteSize(bytes)}</span>
        ),
      },
      {
        title: 'SHA-256',
        dataIndex: 'sha256',
        key: 'sha256',
        render: (sha256: string, row: DiagnosticBundleFile) => (
          <Space size={6}>
            <Tooltip title={sha256}>
              <span
                className="td-hash-chip"
                data-testid={`td-file-sha-${row.path}`}
              >
                {shortenSha256(sha256)}
              </span>
            </Tooltip>
            <Button
              size="small"
              type="text"
              icon={<CopyOutlined />}
              aria-label={bi(
                `复制 ${row.path} 的 SHA-256`,
                `Copy SHA-256 for ${row.path}`,
              )}
              onClick={() => void handleCopySha256(sha256, row.path)}
            />
          </Space>
        ),
      },
      {
        title: bi('预览', 'Inspect'),
        key: 'inspect',
        width: 110,
        render: (_: unknown, row: DiagnosticBundleFile) => {
          const active = previewFilePath === row.path;
          return (
            <Button
              size="small"
              type={active ? 'primary' : 'default'}
              icon={<EyeOutlined />}
              onClick={() => setPreviewFilePath(active ? null : row.path)}
            >
              {active ? bi('收起', 'Hide') : bi('查看', 'View')}
            </Button>
          );
        },
      },
    ],
    [bi, handleCopySha256, previewFilePath],
  );

  const proxyProbeColumns = useMemo<
    TableProps<ProxyTargetEvaluation>['columns']
  >(
    () => [
      {
        title: bi('规则清单', 'List'),
        dataIndex: 'list',
        key: 'list',
        width: 115,
        render: (list: ProxyTargetEvaluation['list']) => (
          <Tag color={list === 'allowedUrls' ? 'green' : 'volcano'}>
            {list === 'allowedUrls'
              ? bi('允许清单', 'Allowed')
              : bi('拒绝清单', 'Denied')}
          </Tag>
        ),
      },
      {
        title: bi('目标地址（脱敏）', 'Target URL (Sanitized)'),
        dataIndex: 'sanitizedUrl',
        key: 'sanitizedUrl',
        ellipsis: true,
        render: (url: string) => <span className="td-mono">{url}</span>,
      },
      {
        title: bi('预期 / 实际', 'Expected / Effective'),
        key: 'actions',
        width: 160,
        render: (_: unknown, row: ProxyTargetEvaluation) => (
          <Space size={4}>
            <Tag>{row.expectedAction}</Tag>
            <span aria-hidden="true">-&gt;</span>
            <Tag color={row.effectiveAction === 'allow' ? 'green' : 'red'}>
              {row.effectiveAction}
            </Tag>
          </Space>
        ),
      },
      {
        title: bi('路由策略', 'Routing'),
        dataIndex: 'routing',
        key: 'routing',
        width: 135,
        render: (routing: ProxyTargetEvaluation['routing']) => (
          <Tag color={routingTagColor(routing)} className="td-mono">
            {routing}
          </Tag>
        ),
      },
      {
        title: bi('结果', 'Result'),
        key: 'passed',
        width: 150,
        render: (_: unknown, row: ProxyTargetEvaluation) => (
          <Space size={4} wrap>
            <Tag
              color={row.passed ? 'success' : 'error'}
              icon={
                row.passed ? (
                  <CheckCircleOutlined />
                ) : (
                  <CloseCircleOutlined />
                )
              }
            >
              {row.passed ? bi('通过', 'Pass') : bi('失败', 'Fail')}
            </Tag>
            {row.ssrfBlocked ? (
              <Tag color="error">SSRF</Tag>
            ) : null}
          </Space>
        ),
      },
      {
        title: bi('命中规则与原因', 'Matched Rule & Reason'),
        key: 'reason',
        render: (_: unknown, row: ProxyTargetEvaluation) => (
          <Space orientation="vertical" size={2}>
            <Text className="td-mono" type="secondary" style={{ fontSize: 12 }}>
              {row.matchedRule}
            </Text>
            <span>{row.reason}</span>
          </Space>
        ),
      },
    ],
    [bi],
  );

  // ── Non-Admin Graceful Read-Only Notice ─────────────────────────────────

  if (!effectiveCanManage) {
    return (
      <div
        className="td-panel"
        data-testid="traffic-lanes-diagnostic-panel"
      >
        <section
          className="td-admin-notice"
          role="status"
          data-testid="td-admin-readonly-notice"
        >
          <h3 className="td-admin-notice-title">
            <LockOutlined aria-hidden="true" />
            <span>
              {bi(
                '需要管理员权限（只读保护模式）',
                'Administrator Privileges Required (Read-Only Guard)',
              )}
            </span>
          </h3>
          <p className="td-admin-notice-desc">
            {bi(
              '流量车道舱壁监控、在途慢请求追踪、挂起诊断快照、一致别名脱敏诊断归档及出口代理预检仅向系统管理员开放。当前会话已自动跳过特权接口调用，不会触发 403 权限告警。',
              'Traffic lanes bulkhead telemetry, live slow in-flight tracking, hang snapshots, consistent-alias diagnostic archives, and pre-deploy egress proxy validation are restricted to administrators. Privileged API calls have been skipped for this session to avoid 403 responses.',
            )}
          </p>
        </section>
      </div>
    );
  }

  // ── Tab 1 Content: Traffic Lanes & Live In-Flight Diagnostics ─────────────

  const renderTrafficLanesTab = () => {
    if (trafficError && !laneStatus) {
      return (
        <StateError
          error={trafficError}
          onRetry={() => void loadTrafficOverview()}
        />
      );
    }

    if (trafficLoading && !laneStatus) {
      return (
        <section className="td-section-card">
          <Skeleton active paragraph={{ rows: 5 }} />
        </section>
      );
    }

    const slowThresholdMs = laneStatus?.slowRequestThresholdMs ?? 2000;

    return (
      <div className="td-tab-body" data-testid="td-traffic-lanes-tab">
        {/* Section 1A: 3-Lane Bulkhead Overview */}
        <section
          className="td-section-card"
          aria-label={bi('流量车道舱壁监控', 'Traffic Lanes Bulkhead Telemetry')}
          data-testid="td-lanes-overview-card"
        >
          <div className="td-section-header">
            <div className="td-section-title-group">
              <h3 className="td-section-title">
                <ThunderboltOutlined aria-hidden="true" />
                <span>
                  {bi(
                    '三车道流量舱壁与限流监控',
                    'Traffic Lanes Bulkhead & Concurrency Isolation',
                  )}
                </span>
                <Tag color={anySheddingActive ? 'error' : 'success'}>
                  {anySheddingActive
                    ? bi('正在限流丢弃 (429)', 'Shedding Active (429)')
                    : bi('隔离健康', 'Bulkhead Healthy')}
                </Tag>
              </h3>
              <p className="td-section-desc">
                {bi(
                  '将控制面、交互请求与后台数据请求隔离在不同并发舱壁中，确保控制面健康检查与管理操作在突发流量下始终保持可达。',
                  'Isolates control-plane, interactive, and background data traffic into separate concurrency bulkheads so control endpoints remain responsive under burst load.',
                )}
              </p>
            </div>

            <div className="td-header-actions">
              {laneStatus?.capturedAt ? (
                <span className="td-meta-stamp">
                  {bi('采样于', 'Captured')}{' '}
                  {formatDateTime(laneStatus.capturedAt)}
                </span>
              ) : null}
              <Button
                icon={<ReloadOutlined />}
                loading={trafficLoading}
                onClick={() => void loadTrafficOverview()}
                data-testid="td-refresh-traffic-btn"
              >
                {bi('刷新', 'Refresh')}
              </Button>
            </div>
          </div>

          {laneStatus ? (
            <>
              <div className="td-kpi-grid" data-testid="td-traffic-kpi-grid">
                <div className="td-kpi-tile td-kpi-tile--info">
                  <span className="td-kpi-label">
                    {bi('当前在途并发', 'Active In-Flight')}
                  </span>
                  <span className="td-kpi-value">
                    {laneStatus.totalInFlight}
                  </span>
                  <span className="td-kpi-sub">
                    {bi(
                      `已追踪 ${laneStatus.trackedInFlight} / ${laneStatus.maxTrackedInFlight}`,
                      `Tracked ${laneStatus.trackedInFlight} / ${laneStatus.maxTrackedInFlight}`,
                    )}
                  </span>
                </div>

                <div className="td-kpi-tile td-kpi-tile--healthy">
                  <span className="td-kpi-label">
                    {bi('累计放行请求', 'Total Admitted')}
                  </span>
                  <span className="td-kpi-value">
                    {formatCount(laneStatus.totalAdmitted, currentLocale())}
                  </span>
                  <span className="td-kpi-sub">
                    {bi(
                      `统计始于 ${formatDateTime(laneStatus.windowStartedAt)}`,
                      `Since ${formatDateTime(laneStatus.windowStartedAt)}`,
                    )}
                  </span>
                </div>

                <div
                  className={`td-kpi-tile ${
                    laneStatus.totalShed > 0
                      ? 'td-kpi-tile--danger'
                      : 'td-kpi-tile--healthy'
                  }`}
                >
                  <span className="td-kpi-label">
                    {bi('累计限流丢弃 (429)', 'Total Shed (429)')}
                  </span>
                  <span className="td-kpi-value">
                    {formatCount(laneStatus.totalShed, currentLocale())}
                  </span>
                  <span className="td-kpi-sub">
                    {laneStatus.totalShed > 0
                      ? bi('触发过舱壁限流保护', 'Bulkhead shedding triggered')
                      : bi('零 429 限流拒绝', 'Zero 429 shed rejections')}
                  </span>
                </div>

                <div
                  className={`td-kpi-tile ${
                    laneStatus.slowInFlightCount > 0
                      ? 'td-kpi-tile--warning'
                      : 'td-kpi-tile--info'
                  }`}
                >
                  <span className="td-kpi-label">
                    {bi('当前慢请求数', 'Slow In-Flight')}
                  </span>
                  <span className="td-kpi-value">
                    {laneStatus.slowInFlightCount}
                  </span>
                  <span className="td-kpi-sub">
                    {bi(
                      `阈值 > ${formatDurationShort(slowThresholdMs)}`,
                      `Threshold > ${formatDurationShort(slowThresholdMs)}`,
                    )}
                  </span>
                </div>
              </div>

              <div className="td-lanes-grid" data-testid="td-lanes-grid">
                {orderedLanes.map((lane) => {
                  const tone = computeLaneTone(lane);
                  const fillRatio = computeLaneFillRatio(lane);
                  const laneVariantClass =
                    tone === 'danger'
                      ? 'td-lane-card--danger'
                      : tone === 'warning'
                        ? 'td-lane-card--warning'
                        : lane.lane === 'control'
                          ? 'td-lane-card--control'
                          : lane.lane === 'interactive'
                            ? 'td-lane-card--interactive'
                            : 'td-lane-card--background';

                  const meterFillClass =
                    tone === 'danger'
                      ? 'td-lane-meter-fill td-lane-meter-fill--danger'
                      : tone === 'warning'
                        ? 'td-lane-meter-fill td-lane-meter-fill--warning'
                        : 'td-lane-meter-fill';

                  return (
                    <article
                      key={lane.lane}
                      className={`td-lane-card ${laneVariantClass}`}
                      data-testid={`td-lane-card-${lane.lane}`}
                    >
                      <div className="td-lane-head">
                        <div className="td-lane-title-wrap">
                          <h4 className="td-lane-name">
                            <span>{laneLabel(lane.lane)}</span>
                          </h4>
                          <span className="td-lane-code">{lane.lane}</span>
                        </div>
                        <Space size={4} wrap>
                          {lane.reserved ? (
                            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                              {bi('预留车道', 'Reserved')}
                            </Tag>
                          ) : null}
                          {lane.sheddingActive ? (
                            <Tag color="error" style={{ marginInlineEnd: 0 }}>
                              {bi('限流中 429', 'Shedding 429')}
                            </Tag>
                          ) : null}
                        </Space>
                      </div>

                      <div className="td-lane-concurrency-row">
                        <span className="td-lane-concurrency-val">
                          {lane.inFlight}{' '}
                          <span className="td-lane-concurrency-cap">
                            / {lane.cap === null ? bi('无上限', '∞') : lane.cap}
                          </span>
                        </span>
                        <span
                          className="td-lane-util-pct"
                          data-testid={`td-lane-util-${lane.lane}`}
                        >
                          {lane.cap === null
                            ? bi('预留免限流', 'Unbounded')
                            : `${lane.utilizationPct.toFixed(1)}%`}
                        </span>
                      </div>

                      <div
                        className="td-lane-meter-track"
                        role="progressbar"
                        aria-label={`${laneLabel(lane.lane)} ${bi('并发利用率', 'concurrency utilization')}`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={
                          lane.cap === null
                            ? Math.round(fillRatio * 100)
                            : Math.min(100, Math.round(lane.utilizationPct))
                        }
                      >
                        <div
                          className={meterFillClass}
                          style={{ transform: `scaleX(${fillRatio})` }}
                        />
                      </div>

                      <div className="td-lane-stats-grid">
                        <div className="td-lane-stat">
                          <span className="td-lane-stat-label">
                            {bi('已放行', 'Admitted')}
                          </span>
                          <span className="td-lane-stat-val td-lane-stat-val--success">
                            {formatCount(lane.totalAdmitted, currentLocale())}
                          </span>
                        </div>
                        <div className="td-lane-stat">
                          <span className="td-lane-stat-label">
                            {bi('限流丢弃 (429)', 'Shed (429)')}
                          </span>
                          <span
                            className={`td-lane-stat-val ${
                              lane.totalShed > 0 ? 'td-lane-stat-val--danger' : ''
                            }`}
                          >
                            {formatCount(lane.totalShed, currentLocale())}
                          </span>
                        </div>
                        <div className="td-lane-stat">
                          <span className="td-lane-stat-label">
                            {bi('峰值并发', 'Peak')}
                          </span>
                          <span className="td-lane-stat-val">
                            {lane.peakInFlight}
                          </span>
                        </div>
                        <div className="td-lane-stat">
                          <span className="td-lane-stat-label">
                            {bi('完成 / 异常', 'Done / Err')}
                          </span>
                          <span className="td-lane-stat-val">
                            {lane.totalCompleted} / {lane.totalErrored}
                          </span>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          ) : null}
        </section>

        {/* Section 1B: Live Slow In-Flight Requests + Capture Hang Snapshot */}
        <section
          className="td-section-card"
          aria-label={bi('在途慢请求追踪', 'Live Slow In-Flight Requests')}
          data-testid="td-inflight-card"
        >
          <div className="td-section-header">
            <div className="td-section-title-group">
              <h3 className="td-section-title">
                <WarningOutlined aria-hidden="true" />
                <span>
                  {bi('实时在途与慢请求追踪', 'Live Slow In-Flight Requests')}
                </span>
                {inFlight ? (
                  <Tag color={inFlight.slowCount > 0 ? 'warning' : 'default'}>
                    {bi(
                      `慢请求 ${inFlight.slowCount} / 共 ${inFlight.totalInFlight}`,
                      `${inFlight.slowCount} slow / ${inFlight.totalInFlight} active`,
                    )}
                  </Tag>
                ) : null}
              </h3>
              <p className="td-section-desc">
                {bi(
                  '按已耗时倒序展示当前在途请求（所有路由模板均已去除查询参数与敏感信息），可随时一键采集挂起诊断快照。',
                  'Lists active requests sorted slowest first (route patterns are sanitized without query strings or secrets). Capture a hang snapshot on demand.',
                )}
              </p>
            </div>
          </div>

          <div className="td-toolbar">
            <div className="td-toolbar-group">
              <Select<LaneFilterValue>
                value={laneFilter}
                onChange={handleLaneFilterChange}
                style={{ minWidth: 165 }}
                aria-label={bi('按车道筛选', 'Filter by lane')}
                data-testid="td-inflight-lane-filter"
                options={[
                  { value: 'all', label: bi('全部车道', 'All Lanes') },
                  { value: 'control', label: laneLabel('control') },
                  { value: 'interactive', label: laneLabel('interactive') },
                  {
                    value: 'background_data',
                    label: laneLabel('background_data'),
                  },
                ]}
              />
              <Segmented<MinElapsedPreset>
                value={minElapsedPreset}
                onChange={(val) =>
                  handleMinElapsedPresetChange(val as MinElapsedPreset)
                }
                data-testid="td-inflight-threshold-filter"
                options={[
                  { value: 'all', label: bi('全部', 'All') },
                  {
                    value: 'slow',
                    label: bi(
                      `慢请求 (>${formatDurationShort(slowThresholdMs)})`,
                      `Slow (>${formatDurationShort(slowThresholdMs)})`,
                    ),
                  },
                  { value: '5s', label: '> 5s' },
                  { value: '10s', label: '> 10s' },
                ]}
              />
            </div>

            <div className="td-toolbar-group">
              <Input
                value={snapshotReason}
                onChange={(e) => setSnapshotReason(e.target.value)}
                maxLength={SNAPSHOT_REASON_MAX_LENGTH}
                placeholder={bi(
                  '快照备注（可选，例如 api-hang-check）',
                  'Snapshot reason (optional, e.g. api-hang-check)',
                )}
                style={{ width: 240 }}
                data-testid="td-snapshot-reason-input"
              />
              <Button
                type="primary"
                icon={<CameraOutlined />}
                loading={capturingSnapshot}
                onClick={() => void handleCaptureSnapshot()}
                data-testid="td-capture-snapshot-btn"
              >
                {bi('采集挂起快照', 'Capture Hang Snapshot')}
              </Button>
            </div>
          </div>

          <Table<InFlightRequestEntry>
            rowKey="reqId"
            size="small"
            loading={inFlightLoading}
            columns={inFlightColumns}
            dataSource={inFlight?.items ?? []}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            scroll={{ x: 760 }}
            data-testid="td-inflight-table"
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={bi(
                    '当前筛选条件下无在途请求',
                    'No in-flight requests match the current filter',
                  )}
                />
              ),
            }}
          />
        </section>

        {/* Section 1C: Ring-Buffered Hang Snapshots Viewer */}
        <section
          className="td-section-card"
          aria-label={bi('环形缓冲挂起诊断快照', 'Ring-Buffered Hang Snapshots')}
          data-testid="td-snapshots-viewer"
        >
          <div className="td-section-header">
            <div className="td-section-title-group">
              <h3 className="td-section-title">
                <CameraOutlined aria-hidden="true" />
                <span>
                  {bi(
                    '环形缓冲挂起快照浏览器',
                    'Ring-Buffered Hang Snapshot Viewer',
                  )}
                </span>
                {snapshotsList ? (
                  <Tag color="blue" className="td-mono">
                    {snapshotsList.count} / {snapshotsList.capacity}
                  </Tag>
                ) : null}
              </h3>
              <p className="td-section-desc">
                {bi(
                  '内存中按时间倒序保留最近诊断快照，包含进程内存、事件循环延迟摘要、各车道统计及 Top 慢请求明细。',
                  'In-memory ring buffer of recent hang diagnostic snapshots including process memory, event-loop lag summary, lane counters, and top slowest in-flight requests.',
                )}
              </p>
            </div>
          </div>

          {!snapshotsList || snapshotsList.items.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={bi(
                '暂无挂起诊断快照，点击上方“采集挂起快照”按钮立即创建。',
                'No hang snapshots captured yet. Click "Capture Hang Snapshot" above to record one.',
              )}
            />
          ) : (
            <div className="td-snapshot-layout">
              <div
                className="td-snapshot-list"
                role="listbox"
                aria-label={bi('挂起快照列表', 'Hang snapshot list')}
              >
                {snapshotsList.items.map((snap) => {
                  const isActive = selectedSnapshot?.id === snap.id;
                  return (
                    <button
                      key={snap.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`td-snapshot-item ${
                        isActive ? 'td-snapshot-item--active' : ''
                      }`}
                      onClick={() => setSelectedSnapshotId(snap.id)}
                      data-testid={`td-snapshot-item-${snap.id}`}
                    >
                      <div className="td-snapshot-item-top">
                        <span>{snap.reason || 'manual'}</span>
                        <Tag
                          color={
                            snap.slowInFlightCount > 0 ? 'warning' : 'success'
                          }
                          style={{ marginInlineEnd: 0 }}
                        >
                          {bi(
                            `${snap.slowInFlightCount} 慢`,
                            `${snap.slowInFlightCount} slow`,
                          )}
                        </Tag>
                      </div>
                      <span className="td-snapshot-item-meta">
                        {formatDateTime(snap.capturedAt)}
                      </span>
                      <span className="td-snapshot-item-meta">
                        {bi(
                          `在途 ${snap.totalInFlight} · RSS ${snap.memory.rssMb}MB`,
                          `In-Flight ${snap.totalInFlight} · RSS ${snap.memory.rssMb}MB`,
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>

              {selectedSnapshot ? (
                <div
                  className="td-snapshot-detail"
                  data-testid="td-snapshot-detail"
                >
                  <div className="td-snapshot-detail-head">
                    <Space size={8} wrap>
                      <Text strong className="td-mono">
                        {selectedSnapshot.id}
                      </Text>
                      <Tag color="blue">{selectedSnapshot.reason}</Tag>
                      {selectedSnapshot.eventLoop ? (
                        <Tag
                          color={eventLoopStatusColor(
                            selectedSnapshot.eventLoop.status,
                          )}
                        >
                          {bi('事件循环', 'Event Loop')}:{' '}
                          {selectedSnapshot.eventLoop.status}
                        </Tag>
                      ) : null}
                    </Space>
                    <span className="td-meta-stamp">
                      {formatDateTime(selectedSnapshot.capturedAt)}
                    </span>
                  </div>

                  <Descriptions size="small" column={{ xs: 1, sm: 2, md: 3 }} bordered>
                    <Descriptions.Item label={bi('进程 PID / Node', 'PID / Node')}>
                      <span className="td-mono">
                        {selectedSnapshot.pid} / {selectedSnapshot.nodeVersion}
                      </span>
                    </Descriptions.Item>
                    <Descriptions.Item label={bi('运行时长', 'Uptime')}>
                      <span className="td-mono">
                        {formatUptimeSeconds(selectedSnapshot.uptimeSec)}
                      </span>
                    </Descriptions.Item>
                    <Descriptions.Item label={bi('在途 / 慢请求', 'Active / Slow')}>
                      <span className="td-mono">
                        {selectedSnapshot.totalInFlight} /{' '}
                        {selectedSnapshot.slowInFlightCount}
                      </span>
                    </Descriptions.Item>
                    <Descriptions.Item label={bi('V8 堆内存', 'V8 Heap')}>
                      <span className="td-mono">
                        {selectedSnapshot.memory.heapUsedMb} /{' '}
                        {selectedSnapshot.memory.heapTotalMb} MB
                      </span>
                    </Descriptions.Item>
                    <Descriptions.Item label={bi('RSS / External', 'RSS / External')}>
                      <span className="td-mono">
                        {selectedSnapshot.memory.rssMb} /{' '}
                        {selectedSnapshot.memory.externalMb} MB
                      </span>
                    </Descriptions.Item>
                    <Descriptions.Item label={bi('事件循环延迟', 'Event-Loop Lag')}>
                      {selectedSnapshot.eventLoop ? (
                        <span className="td-mono">
                          P95 {formatLatencyMs(selectedSnapshot.eventLoop.p95Ms)}{' '}
                          / P99{' '}
                          {formatLatencyMs(selectedSnapshot.eventLoop.p99Ms)} (
                          {selectedSnapshot.eventLoop.stallCount}{' '}
                          {bi('卡顿', 'stalls')})
                        </span>
                      ) : (
                        <span>—</span>
                      )}
                    </Descriptions.Item>
                  </Descriptions>

                  <Table<InFlightRequestEntry>
                    rowKey="reqId"
                    size="small"
                    columns={snapshotTopColumns}
                    dataSource={selectedSnapshot.topInFlight}
                    pagination={false}
                    scroll={{ x: 560 }}
                    locale={{
                      emptyText: bi(
                        '快照采样时刻无在途请求',
                        'No in-flight requests recorded in this snapshot',
                      ),
                    }}
                  />
                </div>
              ) : null}
            </div>
          )}
        </section>
      </div>
    );
  };

  // ── Tab 2 Content: Consistent-Alias Diagnostic Archive & Proxy Validator ─

  const renderDiagnosticBundleTab = () => {
    const aliasTiles = bundle
      ? [
          {
            key: 'secrets',
            token: '[SECRET_01]',
            count: bundle.aliasStats.secretsAliased,
            desc: bi('密钥 / 令牌 / 凭证一致脱敏', 'Consistent secret & token aliases'),
          },
          {
            key: 'ips',
            token: '[IP_01]',
            count: bundle.aliasStats.ipsAliased,
            desc: bi('内网与外网 IP 地址脱敏', 'Consistent IPv4 / IPv6 aliases'),
          },
          {
            key: 'hosts',
            token: '[HOST_01]',
            count: bundle.aliasStats.hostsAliased,
            desc: bi('内部主机名与域名脱敏', 'Consistent host & domain aliases'),
          },
          {
            key: 'emails',
            token: '[EMAIL_01]',
            count: bundle.aliasStats.emailsAliased,
            desc: bi('账号邮箱地址一致脱敏', 'Consistent email address aliases'),
          },
        ]
      : [];

    return (
      <div className="td-tab-body" data-testid="td-diagnostic-bundle-tab">
        {/* Section 2A: Consistent-Alias Diagnostic Archive */}
        <section
          className="td-section-card"
          aria-label={bi('一致别名脱敏诊断归档', 'Consistent-Alias Diagnostic Archive')}
          data-testid="td-diagnostic-archive-card"
        >
          <div className="td-section-header">
            <div className="td-section-title-group">
              <h3 className="td-section-title">
                <FileProtectOutlined aria-hidden="true" />
                <span>
                  {bi(
                    '一致别名脱敏诊断归档',
                    'Consistent-Alias Diagnostic Archive',
                  )}
                </span>
                {bundle ? (
                  <Tag color="success" className="td-mono">
                    {bundle.format}
                  </Tag>
                ) : null}
              </h3>
              <p className="td-section-desc">
                {bi(
                  '一键导出跨文件一致别名的只读诊断归档：相同敏感值在所有文件中稳定映射为同一占位符（[SECRET_01]、[IP_01]、[HOST_01]、[EMAIL_01]），并附带逐文件 SHA-256 校验摘要，可直接安全提交给工单排查。',
                  'Export a redacted diagnostic archive where identical sensitive values deterministically map to consistent aliases ([SECRET_01], [IP_01], [HOST_01], [EMAIL_01]) across every file, complete with per-file SHA-256 checksums for safe sharing.',
                )}
              </p>
            </div>
          </div>

          <div className="td-toolbar">
            <div className="td-toolbar-group">
              <span className="td-form-label">
                {bi('单节最大条目数', 'Max Items / Section')}
              </span>
              <InputNumber
                min={DIAGNOSTIC_MAX_ITEMS_MIN}
                max={DIAGNOSTIC_MAX_ITEMS_MAX}
                value={maxItemsPerSection}
                onChange={(val) =>
                  setMaxItemsPerSection(
                    typeof val === 'number' && Number.isFinite(val)
                      ? val
                      : DIAGNOSTIC_MAX_ITEMS_DEFAULT,
                  )
                }
                aria-label={bi('单节最大条目数', 'Max items per section')}
                data-testid="td-export-max-items-input"
              />
            </div>

            <div className="td-toolbar-group">
              <Button
                type="primary"
                icon={<FileProtectOutlined />}
                loading={exportingBundle}
                onClick={() => void handleExportBundle()}
                data-testid="td-export-bundle-btn"
              >
                {bi('导出脱敏诊断包', 'Export Redacted Diagnostic Bundle')}
              </Button>
            </div>
          </div>

          {bundle ? (
            <>
              <div className="td-manifest-banner" data-testid="td-bundle-manifest">
                <div className="td-manifest-meta">
                  <span className="td-manifest-title">
                    {bi(
                      `脱敏诊断归档已就绪（${bundle.files.length} 个文件）`,
                      `Redacted Diagnostic Archive Ready (${bundle.files.length} files)`,
                    )}
                  </span>
                  <span className="td-manifest-sub">
                    {bi('生成于', 'Generated')}{' '}
                    {formatDateTime(bundle.generatedAt)} · Bundle SHA-256:{' '}
                    {shortenSha256(bundle.bundleSha256)}
                  </span>
                </div>
                <Space size={8} wrap>
                  <Button
                    icon={<CopyOutlined />}
                    onClick={() => void handleCopyBundle()}
                    data-testid="td-copy-bundle-btn"
                  >
                    {bi('复制 JSON', 'Copy JSON')}
                  </Button>
                  <Button
                    type="primary"
                    icon={<DownloadOutlined />}
                    onClick={handleDownloadBundle}
                    data-testid="td-download-bundle-btn"
                  >
                    {bi('下载 .json', 'Download .json')}
                  </Button>
                </Space>
              </div>

              <div
                className="td-alias-grid"
                data-testid="td-alias-stats-grid"
              >
                {aliasTiles.map((tile) => (
                  <div
                    key={tile.key}
                    className="td-alias-card"
                    data-testid={`td-alias-tile-${tile.key}`}
                  >
                    <span className="td-alias-token">{tile.token}</span>
                    <span className="td-alias-count">{tile.count}</span>
                    <span className="td-alias-desc">{tile.desc}</span>
                  </div>
                ))}
              </div>

              <Table<DiagnosticBundleFile>
                rowKey="path"
                size="small"
                columns={bundleFileColumns}
                dataSource={bundle.files}
                pagination={false}
                scroll={{ x: 640 }}
                data-testid="td-bundle-files-table"
              />

              {previewFile ? (
                <div data-testid="td-bundle-file-preview">
                  <div
                    className="td-snapshot-detail-head"
                    style={{ marginBottom: 8 }}
                  >
                    <Text strong className="td-mono">
                      {previewFile.path}
                    </Text>
                    <span className="td-meta-stamp">
                      {formatByteSize(previewFile.bytes)} · SHA-256{' '}
                      {shortenSha256(previewFile.sha256)}
                    </span>
                  </div>
                  <pre className="td-code-preview">
                    {JSON.stringify(previewFile.content, null, 2)}
                  </pre>
                </div>
              ) : null}
            </>
          ) : (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={bi(
                '点击“导出脱敏诊断包”以生成带一致别名与逐文件 SHA-256 的诊断归档。',
                'Click "Export Redacted Diagnostic Bundle" to generate a consistent-alias archive with per-file SHA-256 checksums.',
              )}
            />
          )}
        </section>

        {/* Section 2B: Pre-Deploy Egress Proxy Validator */}
        <section
          className="td-section-card"
          aria-label={bi('部署前出口代理预检器', 'Pre-Deploy Egress Proxy Validator')}
          data-testid="td-proxy-validator-card"
        >
          <div className="td-section-header">
            <div className="td-section-title-group">
              <h3 className="td-section-title">
                <GlobalOutlined aria-hidden="true" />
                <span>
                  {bi(
                    '部署前出口代理与自定义 CA 预检',
                    'Pre-Deploy Egress Proxy Validator',
                  )}
                </span>
                <Tag color="blue">
                  {bi('静态零出网演练', 'Static Dry-Run')}
                </Tag>
              </h3>
              <p className="td-section-desc">
                {bi(
                  '离线校验代理地址、允许/拒绝 URL 规则冲突、SSRF 元数据拦截策略以及可选自定义 CA PEM 证书链。不会发起真实出网请求，也不会回显代理基本认证密码。',
                  'Validates proxy URL syntax, allow/deny URL probes, SSRF metadata guards, and optional custom CA PEM certificates offline with zero outbound network egress. Proxy credentials are never echoed.',
                )}
              </p>
            </div>
          </div>

          <div
            className="td-proxy-form-grid"
            data-testid="td-proxy-validator-form"
          >
            <div className="td-form-field td-form-field--full">
              <label className="td-form-label" htmlFor="td-proxy-url-input">
                {bi('出口代理地址 (proxyUrl) *', 'Egress Proxy URL (proxyUrl) *')}
              </label>
              <Input
                id="td-proxy-url-input"
                value={proxyUrl}
                onChange={(e) => {
                  setProxyUrl(e.target.value);
                  if (proxyFormError) setProxyFormError(null);
                }}
                placeholder="http://proxy.corp.internal:8080"
                className="td-mono"
                data-testid="td-proxy-url-input"
              />
            </div>

            <div className="td-form-field">
              <label className="td-form-label" htmlFor="td-proxy-allowed-input">
                {bi(
                  '预期放行 URL（每行或逗号分隔）',
                  'Allowed Target URLs (newline or comma separated)',
                )}
              </label>
              <Input.TextArea
                id="td-proxy-allowed-input"
                rows={4}
                value={allowedUrlsText}
                onChange={(e) => setAllowedUrlsText(e.target.value)}
                placeholder={
                  'https://api.openai.com/v1/models\nhttps://api.anthropic.com/v1/messages'
                }
                className="td-mono"
                data-testid="td-proxy-allowed-input"
              />
            </div>

            <div className="td-form-field">
              <label className="td-form-label" htmlFor="td-proxy-denied-input">
                {bi(
                  '预期拒绝 URL（每行或逗号分隔）',
                  'Denied Target URLs (newline or comma separated)',
                )}
              </label>
              <Input.TextArea
                id="td-proxy-denied-input"
                rows={4}
                value={deniedUrlsText}
                onChange={(e) => setDeniedUrlsText(e.target.value)}
                placeholder={
                  'http://169.254.169.254/latest/meta-data/\nhttps://blocked.example.com'
                }
                className="td-mono"
                data-testid="td-proxy-denied-input"
              />
            </div>

            <div className="td-form-field">
              <label className="td-form-label" htmlFor="td-proxy-noproxy-input">
                {bi(
                  '直连绕过主机（noProxyHosts，可选）',
                  'No-Proxy Bypass Hosts (optional)',
                )}
              </label>
              <Input
                id="td-proxy-noproxy-input"
                value={noProxyHostsText}
                onChange={(e) => setNoProxyHostsText(e.target.value)}
                placeholder="localhost, .corp.internal"
                className="td-mono"
                data-testid="td-proxy-noproxy-input"
              />
            </div>

            <div className="td-form-field">
              <span className="td-form-label">
                {bi('允许私网地址目标 (allowPrivateNetwork)', 'Allow Private Network Targets')}
              </span>
              <Space size={10} style={{ paddingTop: 4 }}>
                <Switch
                  checked={allowPrivateNetwork}
                  onChange={setAllowPrivateNetwork}
                  data-testid="td-proxy-private-switch"
                />
                <span className="td-form-hint">
                  {allowPrivateNetwork
                    ? bi(
                        '已放行 RFC1918 私网目标（云元数据仍强制拦截）',
                        'Private RFC1918 targets permitted (cloud metadata still blocked)',
                      )
                    : bi(
                        '默认拦截所有私网与回环地址',
                        'Blocks private and loopback targets by default',
                      )}
                </span>
              </Space>
            </div>

            <div className="td-form-field td-form-field--full">
              <label className="td-form-label" htmlFor="td-proxy-ca-pem-input">
                {bi(
                  '自定义 CA 证书 PEM（customCaPem，可选）',
                  'Custom CA Certificate PEM (optional)',
                )}
              </label>
              <Input.TextArea
                id="td-proxy-ca-pem-input"
                rows={4}
                maxLength={PROXY_MAX_CA_PEM_CHARS}
                value={customCaPem}
                onChange={(e) => setCustomCaPem(e.target.value)}
                placeholder="-----BEGIN CERTIFICATE-----&#10;...&#10;-----END CERTIFICATE-----"
                className="td-mono"
                data-testid="td-proxy-ca-pem-input"
              />
            </div>
          </div>

          {proxyFormError ? (
            <Alert type="error" showIcon title={proxyFormError} />
          ) : null}

          <div className="td-header-actions">
            <Button
              type="primary"
              icon={<SafetyCertificateOutlined />}
              loading={validatingProxy}
              onClick={() => void handleValidateProxy()}
              data-testid="td-validate-proxy-btn"
            >
              {bi('执行代理预检', 'Validate Egress Proxy')}
            </Button>
          </div>

          {proxyResult ? (
            <div className="td-tab-body" data-testid="td-proxy-result">
              <div
                className={`td-result-banner ${
                  proxyResult.valid
                    ? 'td-result-banner--pass'
                    : 'td-result-banner--fail'
                }`}
                data-testid="td-proxy-result-banner"
              >
                <Space size={8} wrap>
                  {proxyResult.valid ? (
                    <CheckCircleOutlined />
                  ) : (
                    <CloseCircleOutlined />
                  )}
                  <strong>
                    {proxyResult.valid
                      ? bi('出口代理预检通过', 'Pre-Deploy Egress Proxy Validation Passed')
                      : bi('出口代理预检未通过', 'Pre-Deploy Egress Proxy Validation Failed')}
                  </strong>
                  <span className="td-meta-stamp">
                    {formatDateTime(proxyResult.checkedAt)}
                  </span>
                </Space>

                <Space size={6} wrap>
                  <Tag color="success">
                    {bi(
                      `通过 ${proxyResult.summary.passed}`,
                      `Passed ${proxyResult.summary.passed}`,
                    )}
                  </Tag>
                  <Tag
                    color={
                      proxyResult.summary.failed > 0 ? 'error' : 'default'
                    }
                  >
                    {bi(
                      `失败 ${proxyResult.summary.failed}`,
                      `Failed ${proxyResult.summary.failed}`,
                    )}
                  </Tag>
                  {proxyResult.summary.ssrfBlocked > 0 ? (
                    <Tag color="warning">
                      {bi(
                        `SSRF 拦截 ${proxyResult.summary.ssrfBlocked}`,
                        `SSRF Blocked ${proxyResult.summary.ssrfBlocked}`,
                      )}
                    </Tag>
                  ) : null}
                  {proxyResult.summary.errorCount > 0 ? (
                    <Tag color="error">
                      {bi(
                        `错误 ${proxyResult.summary.errorCount}`,
                        `Errors ${proxyResult.summary.errorCount}`,
                      )}
                    </Tag>
                  ) : null}
                  {proxyResult.summary.warningCount > 0 ? (
                    <Tag color="warning">
                      {bi(
                        `警告 ${proxyResult.summary.warningCount}`,
                        `Warnings ${proxyResult.summary.warningCount}`,
                      )}
                    </Tag>
                  ) : null}
                </Space>
              </div>

              <Descriptions
                size="small"
                bordered
                column={{ xs: 1, sm: 2, md: 3 }}
                data-testid="td-proxy-sanitized-summary"
              >
                <Descriptions.Item label={bi('脱敏代理地址', 'Sanitized Proxy URL')}>
                  <span className="td-mono">{proxyResult.proxy.sanitizedUrl}</span>
                </Descriptions.Item>
                <Descriptions.Item label={bi('协议 / 主机 / 端口', 'Protocol / Host / Port')}>
                  <span className="td-mono">
                    {proxyResult.proxy.protocol ?? '—'} /{' '}
                    {proxyResult.proxy.host ?? '—'}:
                    {proxyResult.proxy.port ?? '—'}
                  </span>
                </Descriptions.Item>
                <Descriptions.Item label={bi('安全检查', 'Security Checks')}>
                  <Space size={4} wrap>
                    <Tag color={proxyResult.proxy.valid ? 'success' : 'error'}>
                      {proxyResult.proxy.valid
                        ? bi('代理有效', 'Proxy Valid')
                        : bi('代理无效', 'Proxy Invalid')}
                    </Tag>
                    {proxyResult.proxy.hasCredentials ? (
                      <Tag color="blue">
                        {bi('凭据已脱敏', 'Credentials Redacted')}
                      </Tag>
                    ) : null}
                    {proxyResult.proxy.ssrfBlocked ? (
                      <Tag color="error">
                        {bi('SSRF 拦截', 'SSRF Blocked')}
                      </Tag>
                    ) : null}
                  </Space>
                </Descriptions.Item>
              </Descriptions>

              {proxyResult.issues.length > 0 ? (
                <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                  {proxyResult.issues.map((issue, idx) => (
                    <Alert
                      key={`${issue.code}-${idx}`}
                      type={issue.severity === 'error' ? 'error' : 'warning'}
                      showIcon
                      title={
                        <Space size={8} wrap>
                          <Tag className="td-mono">{issue.field}</Tag>
                          <Tag className="td-mono">{issue.code}</Tag>
                          <span>{issue.message}</span>
                        </Space>
                      }
                    />
                  ))}
                </Space>
              ) : null}

              {/* Custom CA PEM Validation Result */}
              <div className="td-pem-card" data-testid="td-proxy-pem-result">
                <div className="td-pem-header">
                  <Space size={8} wrap>
                    <SafetyCertificateOutlined aria-hidden="true" />
                    <strong>
                      {bi('自定义 CA PEM 校验结果', 'Custom CA PEM Validation')}
                    </strong>
                    {!proxyResult.customCa.provided ? (
                      <Tag>{bi('未提供', 'Not Provided')}</Tag>
                    ) : proxyResult.customCa.valid ? (
                      <Tag color="success">
                        {bi(
                          `PEM 有效（${proxyResult.customCa.certificateCount} 张证书）`,
                          `Valid PEM (${proxyResult.customCa.certificateCount} certs)`,
                        )}
                      </Tag>
                    ) : (
                      <Tag color="error">
                        {bi('PEM 校验失败', 'Invalid PEM')}
                      </Tag>
                    )}
                  </Space>
                </div>

                {proxyResult.customCa.errors.map((errMsg, idx) => (
                  <Alert
                    key={`pem-err-${idx}`}
                    type="error"
                    showIcon
                    title={errMsg}
                  />
                ))}
                {proxyResult.customCa.warnings.map((warnMsg, idx) => (
                  <Alert
                    key={`pem-warn-${idx}`}
                    type="warning"
                    showIcon
                    title={warnMsg}
                  />
                ))}

                {proxyResult.customCa.certificates.length > 0 ? (
                  <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                    {proxyResult.customCa.certificates.map((cert) => (
                      <Descriptions
                        key={`${cert.index}-${cert.fingerprint256}`}
                        size="small"
                        bordered
                        column={{ xs: 1, sm: 2, md: 3 }}
                      >
                        <Descriptions.Item label={bi('主题 (Subject)', 'Subject')}>
                          <span className="td-mono">{cert.subject}</span>
                        </Descriptions.Item>
                        <Descriptions.Item label={bi('签发方 (Issuer)', 'Issuer')}>
                          <span className="td-mono">{cert.issuer}</span>
                        </Descriptions.Item>
                        <Descriptions.Item label={bi('证书状态', 'Status')}>
                          <Space size={4} wrap>
                            <Tag color={cert.isCa ? 'blue' : 'warning'}>
                              {cert.isCa ? 'CA:TRUE' : 'Non-CA'}
                            </Tag>
                            {cert.expired ? (
                              <Tag color="error">{bi('已过期', 'Expired')}</Tag>
                            ) : cert.notYetValid ? (
                              <Tag color="warning">
                                {bi('尚未生效', 'Not Yet Valid')}
                              </Tag>
                            ) : (
                              <Tag color="success">
                                {bi('有效期内', 'Valid Window')}
                              </Tag>
                            )}
                          </Space>
                        </Descriptions.Item>
                        <Descriptions.Item label={bi('生效起止', 'Validity Window')}>
                          <span className="td-mono">
                            {formatDateTime(cert.validFrom)} -&gt;{' '}
                            {formatDateTime(cert.validTo)}
                          </span>
                        </Descriptions.Item>
                        <Descriptions.Item
                          label="SHA-256 Fingerprint"
                          span={2}
                        >
                          <span className="td-hash-chip">
                            {cert.fingerprint256}
                          </span>
                        </Descriptions.Item>
                      </Descriptions>
                    ))}
                  </Space>
                ) : null}
              </div>

              {/* Per-URL Probe Evaluations Table */}
              <Table<ProxyTargetEvaluation>
                rowKey={(row) => `${row.list}-${row.inputIndex}-${row.sanitizedUrl}`}
                size="small"
                columns={proxyProbeColumns}
                dataSource={proxyResult.evaluations}
                pagination={false}
                scroll={{ x: 820 }}
                data-testid="td-proxy-probes-table"
                locale={{
                  emptyText: bi(
                    '未提供允许/拒绝目标 URL 探针',
                    'No allowed/denied target URL probes provided',
                  ),
                }}
              />
            </div>
          ) : null}
        </section>
      </div>
    );
  };

  return (
    <div
      className="td-panel"
      data-testid="traffic-lanes-diagnostic-panel"
    >
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as TrafficDiagnosticTabKey)}
        items={[
          {
            key: 'traffic-lanes',
            label: (
              <Space size={6}>
                <ThunderboltOutlined />
                <span>
                  {bi(
                    '流量车道与挂起诊断',
                    'Traffic Lanes & In-Flight Diagnostics',
                  )}
                </span>
              </Space>
            ),
            children: renderTrafficLanesTab(),
          },
          {
            key: 'diagnostic-bundle',
            label: (
              <Space size={6}>
                <FileProtectOutlined />
                <span>
                  {bi(
                    '脱敏诊断归档与代理预检',
                    'Diagnostic Archive & Proxy Validator',
                  )}
                </span>
              </Space>
            ),
            children: renderDiagnosticBundleTab(),
          },
        ]}
      />
    </div>
  );
}

export default TrafficLanesAndDiagnosticPanel;
