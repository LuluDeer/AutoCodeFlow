// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { ConfigProvider } from 'antd';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import * as genAiApi from '../../api/genAiTraces';
import { setLanguage } from '../../i18n';
import { useAuthStore } from '../../store/auth';
import * as clipboardUtil from '../../utils/clipboard';
import { message } from '../../utils/toast';
import GenAiTracesAndDriftPanel from './GenAiTracesAndDriftPanel';
import {
  CONFIG_DRIFT_DIMENSION_IDS,
  CONFIG_DRIFT_SAVED_SNAPSHOT_STORAGE_KEY,
  buildDriftSnapshotFilename,
  buildOtlpExportFilename,
  buildWaterfallTicks,
  computeDriftScoreDeltaText,
  computeRingFillRatio,
  computeRingTone,
  computeWaterfallBarGeometry,
  formatMicroUsd,
  parseDriftSnapshotJson,
  shortenSha256,
  shortenTraceId,
  type ConfigDriftCompareResponseDto,
  type ConfigDriftReportDto,
  type ExportOtlpJsonResponse,
  type GenAiOtelConfigResponse,
  type GenAiTraceListResponse,
  type GenAiTraceWaterfallResponse,
  type RecordSampleTraceResponse,
} from './genAiTracesTypes';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!window.matchMedia) {
    window.matchMedia = ((q: string) => ({
      matches: false,
      media: q,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
});

vi.mock('../../api/genAiTraces', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../api/genAiTraces')>();
  return {
    ...actual,
    getGenAiOtelConfig: vi.fn(),
    listGenAiTraces: vi.fn(),
    getGenAiTraceWaterfall: vi.fn(),
    recordGenAiSampleTrace: vi.fn(),
    exportGenAiOtlpJson: vi.fn(),
    getConfigDriftReport: vi.fn(),
    compareConfigDrift: vi.fn(),
  };
});

vi.mock('../../utils/clipboard', () => ({
  copyText: vi.fn(),
}));

vi.mock('../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const mockedApi = vi.mocked(genAiApi, true);
const mockedClipboard = vi.mocked(clipboardUtil, true);
const mockedMessage = vi.mocked(message, true);

const TRACE_ID_1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TRACE_ID_2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const SAMPLE_OTEL_CONFIG: GenAiOtelConfigResponse = {
  otelEnabled: true,
  otlpEndpointConfigured: true,
  otlpEndpointHost: 'otel-collector.internal:4318',
  serviceName: 'acf-admin-api',
  specVersion: '1.29.0',
  ringCapacity: 500,
  ringSize: 36,
  traceCount: 12,
  utilizationPercent: 7.2,
  totalRecordedSpans: 140,
  evictedSpans: 0,
  redactionPolicy: {
    metadataOnlyDefault: true,
    rawContentCaptureEnabled: false,
    secretScrubbingEnabled: true,
    allowedAttributeKeys: [
      'gen_ai.system',
      'gen_ai.operation.name',
      'gen_ai.request.model',
      'gen_ai.usage.input_tokens',
      'gen_ai.usage.output_tokens',
    ],
    blockedKeyPatterns: ['prompt', 'completion', 'authorization'],
  },
  supportedOperations: [
    'chat',
    'execute_tool',
    'embeddings',
    'compaction',
    'roundtable',
  ],
  supportedStatuses: ['ok', 'error', 'unset'],
  supportedSpanKinds: ['CLIENT', 'INTERNAL', 'SERVER', 'PRODUCER', 'CONSUMER'],
};

const SAMPLE_WATERFALL_1: GenAiTraceWaterfallResponse = {
  traceId: TRACE_ID_1,
  rootOperation: 'chat',
  rootSpanName: 'chat claude-sonnet-4-5',
  system: 'anthropic',
  model: 'claude-sonnet-4-5',
  sessionId: 'sess-101',
  employeeId: 'emp-7',
  status: 'ok',
  startedAt: '2026-12-27T05:10:00.000Z',
  endedAt: '2026-12-27T05:10:01.200Z',
  totalDurationMs: 1200,
  spanCount: 3,
  maxDepth: 1,
  criticalPathSpanIds: ['1111111111111111', '2222222222222222'],
  criticalPathDurationMs: 1200,
  totalTokensIn: 3200,
  totalTokensOut: 480,
  cacheReadTokens: 1600,
  cacheCreationTokens: 200,
  totalCostMicroUsd: 14500,
  errorCount: 0,
  roots: [],
  spans: [
    {
      spanId: '1111111111111111',
      parentSpanId: null,
      traceId: TRACE_ID_1,
      name: 'chat claude-sonnet-4-5',
      operation: 'chat',
      kind: 'CLIENT',
      status: 'ok',
      system: 'anthropic',
      requestModel: 'claude-sonnet-4-5',
      responseModel: 'claude-sonnet-4-5-20260901',
      sessionId: 'sess-101',
      employeeId: 'emp-7',
      toolName: null,
      errorMessage: null,
      startTimeMs: 1766812200000,
      endTimeMs: 1766812201200,
      startedAt: '2026-12-27T05:10:00.000Z',
      endedAt: '2026-12-27T05:10:01.200Z',
      offsetMs: 0,
      durationMs: 1200,
      depth: 0,
      selfMs: 420,
      criticalPath: true,
      tokensIn: 1800,
      tokensOut: 220,
      cacheReadTokens: 1200,
      cacheCreationTokens: 200,
      costMicroUsd: 8200,
      attributes: {
        'gen_ai.system': 'anthropic',
        'gen_ai.operation.name': 'chat',
        'gen_ai.usage.input_tokens': 1800,
        'gen_ai.usage.output_tokens': 220,
        'gen_ai.usage.cache_read_input_tokens': 1200,
      },
    },
    {
      spanId: '2222222222222222',
      parentSpanId: '1111111111111111',
      traceId: TRACE_ID_1,
      name: 'execute_tool search_kb',
      operation: 'execute_tool',
      kind: 'INTERNAL',
      status: 'ok',
      system: 'anthropic',
      requestModel: null,
      responseModel: null,
      sessionId: 'sess-101',
      employeeId: 'emp-7',
      toolName: 'search_kb',
      errorMessage: null,
      startTimeMs: 1766812200300,
      endTimeMs: 1766812200800,
      startedAt: '2026-12-27T05:10:00.300Z',
      endedAt: '2026-12-27T05:10:00.800Z',
      offsetMs: 300,
      durationMs: 500,
      depth: 1,
      selfMs: 500,
      criticalPath: true,
      tokensIn: 0,
      tokensOut: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      costMicroUsd: 0,
      attributes: {
        'gen_ai.operation.name': 'execute_tool',
        'gen_ai.tool.name': 'search_kb',
      },
    },
    {
      spanId: '3333333333333333',
      parentSpanId: '1111111111111111',
      traceId: TRACE_ID_1,
      name: 'chat claude-sonnet-4-5 synthesis',
      operation: 'chat',
      kind: 'CLIENT',
      status: 'ok',
      system: 'anthropic',
      requestModel: 'claude-sonnet-4-5',
      responseModel: 'claude-sonnet-4-5-20260901',
      sessionId: 'sess-101',
      employeeId: 'emp-7',
      toolName: null,
      errorMessage: null,
      startTimeMs: 1766812200800,
      endTimeMs: 1766812201080,
      startedAt: '2026-12-27T05:10:00.800Z',
      endedAt: '2026-12-27T05:10:01.080Z',
      offsetMs: 800,
      durationMs: 280,
      depth: 1,
      selfMs: 280,
      criticalPath: false,
      tokensIn: 1400,
      tokensOut: 260,
      cacheReadTokens: 400,
      cacheCreationTokens: 0,
      costMicroUsd: 6300,
      attributes: {
        'gen_ai.system': 'anthropic',
        'gen_ai.operation.name': 'chat',
        'gen_ai.usage.input_tokens': 1400,
      },
    },
  ],
};

const SAMPLE_TRACE_LIST: GenAiTraceListResponse = {
  items: [
    {
      traceId: TRACE_ID_1,
      rootOperation: 'chat',
      rootSpanName: 'chat claude-sonnet-4-5',
      system: 'anthropic',
      model: 'claude-sonnet-4-5',
      sessionId: 'sess-101',
      employeeId: 'emp-7',
      status: 'ok',
      totalDurationMs: 1200,
      spanCount: 3,
      totalTokensIn: 3200,
      totalTokensOut: 480,
      cacheReadTokens: 1600,
      cacheCreationTokens: 200,
      totalCostMicroUsd: 14500,
      errorCount: 0,
      startedAt: '2026-12-27T05:10:00.000Z',
      endedAt: '2026-12-27T05:10:01.200Z',
    },
  ],
  total: 1,
  ringSize: 36,
  ringCapacity: 500,
  truncated: false,
};

const SAMPLE_RECORDED_TRACE: RecordSampleTraceResponse = {
  traceId: TRACE_ID_2,
  spanCount: 3,
  recordedAt: '2026-12-27T05:15:00.000Z',
  summary: {
    traceId: TRACE_ID_2,
    rootOperation: 'chat',
    rootSpanName: 'chat diagnostic-sample',
    system: 'anthropic',
    model: 'claude-sonnet-4-5',
    sessionId: 'diag-sample-01',
    employeeId: null,
    status: 'ok',
    totalDurationMs: 850,
    spanCount: 3,
    totalTokensIn: 1500,
    totalTokensOut: 320,
    cacheReadTokens: 600,
    cacheCreationTokens: 0,
    totalCostMicroUsd: 5400,
    errorCount: 0,
    startedAt: '2026-12-27T05:15:00.000Z',
    endedAt: '2026-12-27T05:15:00.850Z',
  },
  waterfall: {
    ...SAMPLE_WATERFALL_1,
    traceId: TRACE_ID_2,
    rootSpanName: 'chat diagnostic-sample',
    totalDurationMs: 850,
  },
};

const SAMPLE_OTLP_EXPORT: ExportOtlpJsonResponse = {
  format: 'otlp/json',
  specVersion: '1.29.0',
  exportedAt: '2026-12-27T05:16:00.000Z',
  traceCount: 1,
  spanCount: 3,
  synthesizedSample: false,
  payloadSha256:
    'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
  payload: {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: 'service.name', value: { stringValue: 'acf-admin-api' } },
          ],
        },
        scopeSpans: [
          {
            scope: { name: 'acf.genai.otel', version: '1.29.0' },
            spans: [
              {
                traceId: TRACE_ID_1,
                spanId: '1111111111111111',
                name: 'chat claude-sonnet-4-5',
                kind: 3,
                startTimeUnixNano: '1766812200000000000',
                endTimeUnixNano: '1766812201200000000',
                attributes: [],
                status: { code: 1 },
              },
            ],
          },
        ],
        schemaUrl: 'https://opentelemetry.io/schemas/1.29.0',
      },
    ],
  },
};

const SAMPLE_DRIFT_REPORT: ConfigDriftReportDto = {
  schemaVersion: 'acf-config-drift/1',
  generatedAt: '2026-12-27T05:20:00.000Z',
  replicaId: 'api-pod-01',
  fingerprintSha256:
    'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f',
  severity: 'watch',
  driftScore: 34,
  counts: {
    totalFindings: 2,
    critical: 1,
    warn: 1,
    info: 0,
    cleanDimensions: 4,
    watchDimensions: 1,
    driftedDimensions: 1,
    degradedDimensions: 0,
  },
  dimensions: [
    {
      id: 'executor_skew',
      title: 'Executor Protocol Skew',
      status: 'drifted',
      score: 40,
      degraded: false,
      degradedReason: null,
      summary: '1 online executor runs older protocol v1.9 vs control-plane v2.0',
      findingCount: 1,
      criticalCount: 1,
      warnCount: 0,
      metrics: { onlineExecutors: 3, skewedExecutors: 1 },
    },
    {
      id: 'migration_parity',
      title: 'Migration Parity',
      status: 'clean',
      score: 0,
      degraded: false,
      degradedReason: null,
      summary: 'All TypeORM migrations applied in parity',
      findingCount: 0,
      criticalCount: 0,
      warnCount: 0,
      metrics: { pendingMigrations: 0 },
    },
    {
      id: 'mcp_health_drift',
      title: 'MCP Schema Drift',
      status: 'watch',
      score: 20,
      degraded: false,
      degradedReason: null,
      summary: '1 MCP server schema hash stale',
      findingCount: 1,
      criticalCount: 0,
      warnCount: 1,
      metrics: { staleServers: 1 },
    },
    {
      id: 'cron_queue_health',
      title: 'Cron & Queue Health',
      status: 'clean',
      score: 0,
      degraded: false,
      degradedReason: null,
      summary: 'Queues and cron schedules nominal',
      findingCount: 0,
      criticalCount: 0,
      warnCount: 0,
      metrics: { stalledJobs: 0 },
    },
    {
      id: 'security_posture',
      title: 'Security Posture',
      status: 'clean',
      score: 0,
      degraded: false,
      degradedReason: null,
      summary: 'All 7 security posture controls satisfied',
      findingCount: 0,
      criticalCount: 0,
      warnCount: 0,
      metrics: {
        jwtSecretStrong: true,
        metricsAuthEnabled: true,
        ssrfStrict: true,
        dbSynchronizeDisabled: true,
      },
    },
    {
      id: 'config_fingerprint',
      title: 'Config Shape',
      status: 'clean',
      score: 0,
      degraded: false,
      degradedReason: null,
      summary: 'Canonical non-secret config shape fingerprinted',
      findingCount: 0,
      criticalCount: 0,
      warnCount: 0,
      metrics: { keysAudited: 42 },
    },
  ],
  findings: [
    {
      key: 'executor_skew:EXECUTOR_PROTOCOL_SKEW:exec-west-02',
      dimension: 'executor_skew',
      code: 'EXECUTOR_PROTOCOL_SKEW',
      severity: 'critical',
      target: 'exec-west-02',
      title: 'Executor protocol behind control plane',
      detail: 'Executor exec-west-02 reports protocol 1.9; expected 2.0',
      remediation: 'Upgrade executor-python on exec-west-02 to v2.0+',
      metadata: { reported: '1.9', expected: '2.0' },
    },
    {
      key: 'mcp_health_drift:MCP_SCHEMA_STALE:github-mcp',
      dimension: 'mcp_health_drift',
      code: 'MCP_SCHEMA_STALE',
      severity: 'warn',
      target: 'github-mcp',
      title: 'MCP tool schema hash drift detected',
      detail: 'github-mcp tool list hash changed since last sync',
      remediation: 'Re-sync github-mcp catalog in MCP Servers panel',
      metadata: { toolsChanged: 2 },
    },
  ],
  remediationPlan: [
    {
      id: 'rem-p0-exec',
      order: 1,
      priority: 'p0',
      dimension: 'executor_skew',
      severity: 'critical',
      title: 'Upgrade skewed executor nodes',
      action: 'Upgrade executor-python on exec-west-02 to protocol v2.0',
      findingCodes: ['EXECUTOR_PROTOCOL_SKEW'],
      affectedCount: 1,
    },
    {
      id: 'rem-p1-mcp',
      order: 2,
      priority: 'p1',
      dimension: 'mcp_health_drift',
      severity: 'warn',
      title: 'Refresh stale MCP tool catalogs',
      action: 'Trigger schema sync for github-mcp',
      findingCodes: ['MCP_SCHEMA_STALE'],
      affectedCount: 1,
    },
  ],
  degradedSources: [],
  snapshot: {
    schemaVersion: 'acf-config-drift/1',
    generatedAt: '2026-12-27T05:20:00.000Z',
    fingerprintSha256:
      'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f',
  },
};

const SAMPLE_COMPARE_RESULT: ConfigDriftCompareResponseDto = {
  schemaVersion: 'acf-config-drift/1',
  comparedAt: '2026-12-27T05:25:00.000Z',
  comparedAgainstLive: true,
  baselineLabel: 'api-pod-01 (2026-12-27T05:20:00.000Z)',
  currentLabel: 'live',
  baselineGeneratedAt: '2026-12-27T05:20:00.000Z',
  currentGeneratedAt: '2026-12-27T05:25:00.000Z',
  baselineFingerprintSha256:
    'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f',
  currentFingerprintSha256:
    '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff',
  fingerprintChanged: true,
  severity: 'drifted',
  driftScore: 52,
  baselineDriftScore: 34,
  currentDriftScore: 52,
  scoreDelta: 18,
  summary: {
    addedCount: 1,
    removedCount: 1,
    changedCount: 1,
    unchangedCount: 0,
    regressedCount: 1,
    improvedCount: 0,
    configShapeDiffCount: 1,
  },
  addedFindings: [
    {
      key: 'security_posture:METRICS_AUTH_DISABLED:metrics',
      dimension: 'security_posture',
      code: 'METRICS_AUTH_DISABLED',
      severity: 'critical',
      target: 'metrics',
      title: 'Metrics scraper auth disabled',
      detail: 'METRICS_AUTH_TOKEN is unset on live replica',
      remediation: 'Set METRICS_AUTH_TOKEN and reload API replica',
      metadata: {},
    },
  ],
  removedFindings: [
    {
      key: 'mcp_health_drift:MCP_SCHEMA_STALE:github-mcp',
      dimension: 'mcp_health_drift',
      code: 'MCP_SCHEMA_STALE',
      severity: 'warn',
      target: 'github-mcp',
      title: 'MCP tool schema hash drift detected',
      detail: 'Resolved after catalog refresh',
      remediation: 'No action needed',
      metadata: {},
    },
  ],
  changedFindings: [
    {
      key: 'executor_skew:EXECUTOR_PROTOCOL_SKEW:exec-west-02',
      dimension: 'executor_skew',
      code: 'EXECUTOR_PROTOCOL_SKEW',
      target: 'exec-west-02',
      previousSeverity: 'warn',
      currentSeverity: 'critical',
      direction: 'regressed',
      before: SAMPLE_DRIFT_REPORT.findings[0],
      after: SAMPLE_DRIFT_REPORT.findings[0],
      changedFields: ['severity', 'detail'],
    },
  ],
  dimensionDeltas: [
    {
      id: 'security_posture',
      title: 'Security Posture',
      baselineStatus: 'clean',
      currentStatus: 'drifted',
      baselineScore: 0,
      currentScore: 35,
      scoreDelta: 35,
      addedCount: 1,
      removedCount: 0,
      changedCount: 0,
    },
  ],
  configShapeDiffs: [
    {
      path: 'security.metricsAuthEnabled',
      baseline: true,
      current: false,
    },
  ],
  remediationPlan: SAMPLE_DRIFT_REPORT.remediationPlan,
  degradedSources: [],
};

function renderPanel(
  props: Parameters<typeof GenAiTracesAndDriftPanel>[0] = {},
) {
  return render(
    <ConfigProvider>
      <GenAiTracesAndDriftPanel {...props} />
    </ConfigProvider>,
  );
}

describe('genAiTracesTypes pure helpers', () => {
  it('computes ring buffer fill ratio, tone, and waterfall bar geometry', () => {
    expect(computeRingFillRatio(100, 500)).toBeCloseTo(0.2);
    expect(computeRingFillRatio(600, 500)).toBe(1);
    expect(computeRingFillRatio(10, 0)).toBe(0);

    expect(computeRingTone(30)).toBe('healthy');
    expect(computeRingTone(75)).toBe('warning');
    expect(computeRingTone(95)).toBe('danger');

    expect(
      computeWaterfallBarGeometry({ offsetMs: 300, durationMs: 600 }, 1200),
    ).toEqual({ leftPct: 25, widthPct: 50 });

    // Micro span stays visible at >= 1.5%
    expect(
      computeWaterfallBarGeometry({ offsetMs: 0, durationMs: 0 }, 1000),
    ).toEqual({ leftPct: 0, widthPct: 1.5 });

    expect(buildWaterfallTicks(2000)).toEqual([
      '0ms',
      '500ms',
      '1.00s',
      '1.50s',
      '2.00s',
    ]);
  });

  it('formats costs, hashes, filenames, score deltas, and parses drift JSON', () => {
    expect(formatMicroUsd(14500)).toBe('$0.015');
    expect(formatMicroUsd(420)).toBe('$0.0004');
    expect(formatMicroUsd(0)).toBe('$0.0000');

    expect(shortenSha256(SAMPLE_OTLP_EXPORT.payloadSha256)).toBe(
      'a1b2c3d4e5f6...6d7e8f90',
    );
    expect(shortenTraceId(TRACE_ID_1)).toBe('aaaaaaaa...aaaaaaaa');

    expect(
      buildOtlpExportFilename('2026-12-27T05:16:00.000Z', TRACE_ID_1),
    ).toMatch(/^acf-genai-otlp-aaaaaaaaaaaa-2026-12-27T05-16-00.*\.json$/);
    expect(buildDriftSnapshotFilename('2026-12-27T05:20:00.000Z')).toMatch(
      /^acf-config-drift-snapshot-2026-12-27T05-20-00.*\.json$/,
    );

    expect(computeDriftScoreDeltaText(18)).toBe('+18');
    expect(computeDriftScoreDeltaText(-5)).toBe('-5');
    expect(computeDriftScoreDeltaText(0)).toBe('0');

    expect(parseDriftSnapshotJson('   ')).toEqual({
      ok: false,
      error: 'empty',
    });
    expect(parseDriftSnapshotJson('{bad')).toEqual({
      ok: false,
      error: 'invalid_json',
    });
    expect(parseDriftSnapshotJson('[1,2]')).toEqual({
      ok: false,
      error: 'not_object',
    });
    expect(
      parseDriftSnapshotJson(
        '{"replicaId":"api-1","generatedAt":"2026-12-27T05:00:00Z"}',
      ),
    ).toEqual({
      ok: true,
      baseline: {
        replicaId: 'api-1',
        generatedAt: '2026-12-27T05:00:00Z',
      },
      inferredLabel: 'api-1 @ 2026-12-27T05:00:00Z',
    });
  });
});

describe('GenAiTracesAndDriftPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.removeItem(CONFIG_DRIFT_SAVED_SNAPSHOT_STORAGE_KEY);
    setLanguage('en');
    useAuthStore.setState({
      user: { id: 1, username: 'admin', role: 'admin' } as never,
    });

    mockedApi.getGenAiOtelConfig.mockResolvedValue(SAMPLE_OTEL_CONFIG);
    mockedApi.listGenAiTraces.mockResolvedValue(SAMPLE_TRACE_LIST);
    mockedApi.getGenAiTraceWaterfall.mockResolvedValue(SAMPLE_WATERFALL_1);
    mockedApi.recordGenAiSampleTrace.mockResolvedValue(SAMPLE_RECORDED_TRACE);
    mockedApi.exportGenAiOtlpJson.mockResolvedValue(SAMPLE_OTLP_EXPORT);
    mockedApi.getConfigDriftReport.mockResolvedValue(SAMPLE_DRIFT_REPORT);
    mockedApi.compareConfigDrift.mockResolvedValue(SAMPLE_COMPARE_RESULT);
    mockedClipboard.copyText.mockResolvedValue(true);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders read-only Admin notice with ZERO privileged API calls when canManage is false', () => {
    renderPanel({ canManage: false });

    expect(screen.getByTestId('gt-admin-readonly-notice')).toBeTruthy();
    expect(
      screen.getByText(/Administrator Privileges Required/i),
    ).toBeTruthy();
    expect(mockedApi.getGenAiOtelConfig).not.toHaveBeenCalled();
    expect(mockedApi.listGenAiTraces).not.toHaveBeenCalled();
    expect(mockedApi.getGenAiTraceWaterfall).not.toHaveBeenCalled();
    expect(mockedApi.recordGenAiSampleTrace).not.toHaveBeenCalled();
    expect(mockedApi.exportGenAiOtlpJson).not.toHaveBeenCalled();
    expect(mockedApi.getConfigDriftReport).not.toHaveBeenCalled();
    expect(mockedApi.compareConfigDrift).not.toHaveBeenCalled();
  });

  it('falls back to non-admin auth store guard and blocks all privileged calls', () => {
    useAuthStore.setState({
      user: { id: 2, username: 'viewer', role: 'user' } as never,
    });
    renderPanel();

    expect(screen.getByTestId('gt-admin-readonly-notice')).toBeTruthy();
    expect(mockedApi.getGenAiOtelConfig).not.toHaveBeenCalled();
    expect(mockedApi.getConfigDriftReport).not.toHaveBeenCalled();
  });

  it('loads GenAI OTel config, traces list, interactive SVG waterfall, and span inspector', async () => {
    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(screen.getByTestId('gt-otel-status-ribbon')).toBeTruthy();
    });

    expect(screen.getByTestId('gt-metadata-only-badge')).toBeTruthy();
    expect(screen.getByText('v1.29.0')).toBeTruthy();
    expect(screen.getByTestId('gt-ring-gauge-tile').textContent).toContain(
      '36 / 500',
    );

    await waitFor(() => {
      expect(screen.getByTestId('gt-waterfall-row-1111111111111111')).toBeTruthy();
    });

    // Click nested execute_tool span row and assert inspector updates
    fireEvent.click(screen.getByTestId('gt-waterfall-row-2222222222222222'));
    const inspector = screen.getByTestId('gt-span-inspector');
    expect(within(inspector).getByText('execute_tool search_kb')).toBeTruthy();
    expect(within(inspector).getByText('gen_ai.tool.name')).toBeTruthy();

    // Apply model filter and assert query param propagation
    fireEvent.change(screen.getByTestId('gt-filter-model'), {
      target: { value: 'claude-sonnet' },
    });
    fireEvent.click(screen.getByTestId('gt-filter-apply-btn'));
    await waitFor(() => {
      expect(mockedApi.listGenAiTraces).toHaveBeenLastCalledWith(
        expect.objectContaining({ model: 'claude-sonnet' }),
        expect.any(AbortSignal),
      );
    });
  });

  it('records a diagnostic sample and exports OTLP JSON with SHA-256 copy & download', async () => {
    const createObjectURLSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-otlp');
    const revokeObjectURLSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {});
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(screen.getByTestId('gt-record-sample-btn')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('gt-record-sample-btn'));
    await waitFor(() => {
      expect(mockedApi.recordGenAiSampleTrace).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId(`gt-trace-item-${TRACE_ID_2}`)).toBeTruthy();

    fireEvent.click(screen.getByTestId('gt-export-otlp-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('gt-otlp-export-banner')).toBeTruthy();
    });

    expect(screen.getByTestId('gt-otlp-sha256').textContent).toContain(
      'a1b2c3d4e5f6',
    );

    fireEvent.click(screen.getByTestId('gt-copy-otlp-json-btn'));
    await waitFor(() => {
      expect(mockedClipboard.copyText).toHaveBeenCalledTimes(1);
    });
    expect(mockedMessage.success).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('gt-download-otlp-json-btn'));
    expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('gt-toggle-otlp-preview-btn'));
    expect(screen.getByTestId('gt-otlp-json-preview').textContent).toContain(
      'resourceSpans',
    );

    revokeObjectURLSpy.mockRestore();
  });

  it('renders Tab 2 live drift report with all 6 dimension cards, remediation checklist, and snapshot compare modal', async () => {
    renderPanel({ canManage: true, defaultTab: 'config-drift' });

    await waitFor(() => {
      expect(screen.getByTestId('gt-drift-hero')).toBeTruthy();
    });

    expect(screen.getByTestId('gt-drift-score').textContent).toBe('34');
    expect(screen.getByTestId('gt-drift-fingerprint').textContent).toContain(
      'f0e1d2c3b4a5',
    );

    // Assert all 6 canonical dimensions are rendered
    for (const dimId of CONFIG_DRIFT_DIMENSION_IDS) {
      expect(screen.getByTestId(`gt-dimension-card-${dimId}`)).toBeTruthy();
    }

    // Clicking a dimension card filters the findings table to that dimension
    fireEvent.click(screen.getByTestId('gt-dimension-card-executor_skew'));
    expect(screen.getByText('EXECUTOR_PROTOCOL_SKEW')).toBeTruthy();
    expect(screen.queryByText('MCP_SCHEMA_STALE')).toBeNull();
    // Click again to clear filter
    fireEvent.click(screen.getByTestId('gt-dimension-card-executor_skew'));
    expect(screen.getByText('MCP_SCHEMA_STALE')).toBeTruthy();

    // Assert prioritized remediation steps are rendered
    expect(screen.getByTestId('gt-remediation-step-rem-p0-exec')).toBeTruthy();
    expect(screen.getByTestId('gt-remediation-step-rem-p1-mcp')).toBeTruthy();

    // Save baseline snapshot and open Compare Modal
    fireEvent.click(screen.getByTestId('gt-save-baseline-btn'));
    expect(screen.getByTestId('gt-saved-baseline-tag')).toBeTruthy();

    fireEvent.click(screen.getByTestId('gt-open-compare-modal-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('gt-compare-modal')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('gt-run-compare-btn'));
    await waitFor(() => {
      expect(mockedApi.compareConfigDrift).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(screen.getByTestId('gt-compare-result')).toBeTruthy();
    });
    expect(screen.getByTestId('gt-diff-added-count').textContent).toBe('+1');
    expect(screen.getByTestId('gt-diff-removed-count').textContent).toBe('-1');
    expect(screen.getByTestId('gt-diff-changed-count').textContent).toBe('~1');
    expect(screen.getByTestId('gt-diff-added-list')).toBeTruthy();
    expect(screen.getByTestId('gt-diff-removed-list')).toBeTruthy();
    expect(screen.getByTestId('gt-diff-changed-list')).toBeTruthy();
  });

  it('validates invalid pasted JSON inside Compare Modal without issuing an API call', async () => {
    renderPanel({ canManage: true, defaultTab: 'config-drift' });

    await waitFor(() => {
      expect(screen.getByTestId('gt-open-compare-modal-btn')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('gt-open-compare-modal-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('gt-compare-paste-textarea')).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId('gt-compare-paste-textarea'), {
      target: { value: '{invalid json' },
    });
    fireEvent.click(screen.getByTestId('gt-run-compare-btn'));

    expect(screen.getByTestId('gt-compare-input-error')).toBeTruthy();
    expect(mockedApi.compareConfigDrift).not.toHaveBeenCalled();
  });

  it('renders cleanly in Chinese locale', async () => {
    setLanguage('zh');
    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(
        screen.getByText('OpenTelemetry gen_ai.* 链路追踪与瀑布图'),
      ).toBeTruthy();
    });
    expect(await screen.findByText('严格仅元数据')).toBeTruthy();
  });
});
