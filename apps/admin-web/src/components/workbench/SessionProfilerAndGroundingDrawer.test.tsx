// @vitest-environment jsdom
import { ConfigProvider, theme as antdTheme } from 'antd';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../api/client';
import { setLanguage } from '../../i18n';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import DefaultSessionProfilerAndGroundingDrawer, {
  SessionProfilerAndGroundingDrawer,
} from './SessionProfilerAndGroundingDrawer';
import {
  computeFlamegraphLayout,
  computeGaugeArc,
  computeTokenCurveGeometry,
  formatCompactTokens,
  formatCostMicroUsd,
  formatDurationMs,
  parseKbDocIdList,
  shortSha256,
  type SessionProfileExportResponseDto,
  type SessionProfileResponseDto,
  type VerifyGroundingResponse,
} from './sessionProfilerTypes';

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock('../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock('../../utils/clipboard', () => ({
  copyText: vi.fn().mockResolvedValue(true),
}));

const mockedGet = vi.mocked(client.get);
const mockedPost = vi.mocked(client.post);
const mockedCopyText = vi.mocked(copyText);

const SESSION_A_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_B_ID = '22222222-2222-4222-8222-222222222222';
const KB_DOC_UUID = '550e8400-e29b-41d4-a716-446655440000';

function makeProfileResponse(
  overrides: Partial<SessionProfileResponseDto> = {},
): SessionProfileResponseDto {
  return {
    schemaVersion: 'acf-session-profile/v1',
    session: {
      sessionId: SESSION_A_ID,
      kind: 'chat',
      status: 'completed',
      title: 'Production Incident Triage',
      startedAt: '2026-12-27T04:00:00.000Z',
      finishedAt: '2026-12-27T04:00:12.400Z',
      createdAt: '2026-12-27T04:00:00.000Z',
    },
    summary: {
      totalDurationMs: 12_400,
      llmDurationMs: 5_200,
      toolDurationMs: 4_800,
      approvalWaitMs: 1_800,
      retryGapMs: 600,
      spanCount: 5,
      llmTurnCount: 2,
      toolCallCount: 2,
      toolErrorCount: 1,
      approvalWaitCount: 1,
      retryGapCount: 1,
      totalTokensIn: 14_200,
      totalTokensOut: 1_850,
      totalCacheReadTokens: 8_400,
      overallCacheHitPct: 59.15,
      totalCostMicroUsd: 42_500,
      bottleneckToolName: 'search_kb',
      bottleneckToolSharePct: 68.75,
      usageLedgerAvailable: true,
    },
    spans: [
      {
        spanId: 'span-llm-1',
        parentId: null,
        lane: 'llm_turn',
        label: 'LLM Turn #1',
        stepSeq: 1,
        status: 'ok',
        offsetMs: 0,
        durationMs: 2_400,
        shareOfTotalPct: 19.35,
        tokensIn: 5_200,
        tokensOut: 620,
        cacheReadTokens: 2_600,
        costMicroUsd: 16_000,
        provider: 'openai',
        model: 'gpt-4.1',
        errorSummary: null,
      },
      {
        spanId: 'span-tool-1',
        parentId: 'span-llm-1',
        lane: 'tool_call',
        label: 'search_kb',
        stepSeq: 2,
        toolName: 'search_kb',
        status: 'ok',
        offsetMs: 2_400,
        durationMs: 3_300,
        shareOfTotalPct: 26.61,
        tokensIn: 0,
        tokensOut: 0,
        cacheReadTokens: 0,
        costMicroUsd: 0,
        provider: null,
        model: null,
        errorSummary: null,
      },
      {
        spanId: 'span-approval-1',
        parentId: 'span-llm-1',
        lane: 'approval_wait',
        label: 'deploy_canary approval',
        stepSeq: 3,
        toolName: 'deploy_canary',
        status: 'awaiting_approval',
        offsetMs: 5_700,
        durationMs: 1_800,
        shareOfTotalPct: 14.52,
        tokensIn: 0,
        tokensOut: 0,
        cacheReadTokens: 0,
        costMicroUsd: 0,
        provider: null,
        model: null,
        errorSummary: null,
      },
      {
        spanId: 'span-retry-1',
        parentId: 'span-tool-2',
        lane: 'retry_gap',
        label: 'Retry backoff #1',
        stepSeq: 4,
        status: 'retry',
        offsetMs: 7_500,
        durationMs: 600,
        shareOfTotalPct: 4.84,
        tokensIn: 0,
        tokensOut: 0,
        cacheReadTokens: 0,
        costMicroUsd: 0,
        provider: null,
        model: null,
        errorSummary: 'Transient 503 upstream timeout',
      },
      {
        spanId: 'span-llm-2',
        parentId: null,
        lane: 'llm_turn',
        label: 'LLM Turn #2',
        stepSeq: 5,
        status: 'ok',
        offsetMs: 8_100,
        durationMs: 2_800,
        shareOfTotalPct: 22.58,
        tokensIn: 9_000,
        tokensOut: 1_230,
        cacheReadTokens: 5_800,
        costMicroUsd: 26_500,
        provider: 'openai',
        model: 'gpt-4.1',
        errorSummary: null,
      },
    ],
    toolBottlenecks: [
      {
        toolName: 'search_kb',
        tier: 'read',
        callCount: 4,
        errorCount: 0,
        errorRatePct: 0,
        totalMs: 3_300,
        avgMs: 825,
        p95Ms: 1_420,
        maxMs: 1_510,
        shareOfToolTimePct: 68.75,
      },
      {
        toolName: 'deploy_canary',
        tier: 'write',
        callCount: 2,
        errorCount: 1,
        errorRatePct: 50,
        totalMs: 1_500,
        avgMs: 750,
        p95Ms: 1_100,
        maxMs: 1_100,
        shareOfToolTimePct: 31.25,
      },
    ],
    tokenCurve: [
      {
        stepSeq: 1,
        tokensIn: 5_200,
        cumulativeTokensIn: 5_200,
        tokensOut: 620,
        cumulativeTokensOut: 620,
        cacheReadTokens: 2_600,
        cacheHitPct: 50,
        costMicroUsd: 16_000,
        cumulativeCostMicroUsd: 16_000,
        provider: 'openai',
        model: 'gpt-4.1',
      },
      {
        stepSeq: 5,
        tokensIn: 9_000,
        cumulativeTokensIn: 14_200,
        tokensOut: 1_230,
        cumulativeTokensOut: 1_850,
        cacheReadTokens: 5_800,
        cacheHitPct: 64.44,
        costMicroUsd: 26_500,
        cumulativeCostMicroUsd: 42_500,
        provider: 'openai',
        model: 'gpt-4.1',
      },
    ],
    optimizationHints: [
      {
        code: 'serial_read_batch_candidate',
        severity: 'warn',
        title: 'Serial read-only tool calls can be batched',
        detail: 'search_kb executed 4 sequential read calls in a single turn.',
        recommendation: 'Batch read-only queries or enable PTC dry-run batching.',
        evidence: { toolName: 'search_kb', callCount: 4 },
      },
      {
        code: 'high_retry_tool',
        severity: 'critical',
        title: 'Elevated failure rate on deploy_canary',
        detail: '50% of calls failed with transient errors.',
        recommendation: 'Inspect executor preflight health before retrying writes.',
        evidence: { toolName: 'deploy_canary', errorRatePct: 50 },
      },
    ],
    degradedSources: [],
    profileSha256: 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0',
    generatedAt: '2026-12-27T05:00:00.000Z',
    ...overrides,
  };
}

function makeExportResponse(
  overrides: Partial<SessionProfileExportResponseDto> = {},
): SessionProfileExportResponseDto {
  const base = makeProfileResponse();
  return {
    schemaVersion: 'acf-session-profile-export/v1',
    sessionId: SESSION_A_ID,
    filename: 'session-profile-11111111.md',
    profileSha256: base.profileSha256,
    markdownSha256: 'ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100',
    markdown: '# Session Execution Profile\n\n- Total Duration: 12.40s\n- Top Bottleneck: search_kb',
    session: base.session,
    summary: base.summary,
    toolBottlenecks: base.toolBottlenecks,
    tokenCurve: base.tokenCurve,
    optimizationHints: base.optimizationHints,
    degradedSources: [],
    exportedAt: '2026-12-27T05:01:00.000Z',
    ...overrides,
  };
}

function makeGroundingResponse(
  overrides: Partial<VerifyGroundingResponse> = {},
): VerifyGroundingResponse {
  return {
    faithfulnessScore: 68,
    citationCoveragePct: 75,
    verdict: 'needs_review',
    totalClaims: 4,
    citedClaimCount: 3,
    supportedCount: 1,
    partiallySupportedCount: 1,
    unsupportedCount: 1,
    brokenCitationCount: 1,
    skippedKbDocCount: 1,
    maskedSourceCount: 1,
    claims: [
      {
        index: 1,
        text: 'The gateway listens on port 8080 and returns ERR_UPSTREAM_504 [1].',
        citationIndices: [1],
        validCitations: [1],
        brokenCitations: [],
        status: 'supported',
        overlapScore: 0.91,
        matchedTerms: ['gateway', '8080', 'err_upstream_504'],
        numericChecks: [
          { kind: 'port', value: '8080', matched: true },
          { kind: 'error_code', value: 'ERR_UPSTREAM_504', matched: true },
        ],
        hasNumericMismatch: false,
        suggestedCitations: [],
        reason: 'All key terms and numeric identifiers match source [1].',
      },
      {
        index: 2,
        text: 'Cache hit rate averages 82.5% across production shards [2].',
        citationIndices: [2],
        validCitations: [2],
        brokenCitations: [],
        status: 'partially_supported',
        overlapScore: 0.56,
        matchedTerms: ['cache', '82.5%'],
        numericChecks: [{ kind: 'percentage', value: '82.5%', matched: true }],
        hasNumericMismatch: false,
        suggestedCitations: [],
        reason: 'Partially overlaps source [2]; shard scope is unverified.',
      },
      {
        index: 3,
        text: 'Peak memory stayed below 4096 MB during failover.',
        citationIndices: [],
        validCitations: [],
        brokenCitations: [],
        status: 'unsupported',
        overlapScore: 0.12,
        matchedTerms: [],
        numericChecks: [{ kind: 'number', value: '4096', matched: false }],
        hasNumericMismatch: true,
        suggestedCitations: [
          {
            citationIndex: 2,
            docId: KB_DOC_UUID,
            title: 'Ops Telemetry Note',
            overlapScore: 0.44,
            sensitivity: 'confidential',
            isMasked: true,
          },
        ],
        reason: 'No inline citation and numeric identifier 4096 not found in sources.',
      },
      {
        index: 4,
        text: 'Logs mirror automatically to an external archive [9].',
        citationIndices: [9],
        validCitations: [],
        brokenCitations: [9],
        status: 'broken_citation',
        overlapScore: 0,
        matchedTerms: [],
        numericChecks: [],
        hasNumericMismatch: false,
        suggestedCitations: [
          {
            citationIndex: 1,
            docId: null,
            title: 'Gateway Runbook v2.4',
            overlapScore: 0.25,
            sensitivity: 'internal',
            isMasked: false,
          },
        ],
        reason: 'Citation [9] exceeds available source count (2).',
      },
    ],
    sources: [
      {
        citationIndex: 1,
        origin: 'inline',
        docId: null,
        chunkId: null,
        title: 'Gateway Runbook v2.4',
        sensitivity: 'internal',
        isMasked: false,
        snippet: 'Core gateway listens on port 8080 and returns ERR_UPSTREAM_504 on timeout.',
        citedByCount: 1,
      },
      {
        citationIndex: 2,
        origin: 'kb_doc',
        docId: KB_DOC_UUID,
        chunkId: 'chunk-2',
        title: 'Ops Telemetry Note',
        sensitivity: 'confidential',
        isMasked: true,
        snippet: '[Masked confidential source excerpt]',
        citedByCount: 1,
      },
    ],
    confidentialityAlerts: [
      {
        kind: 'confidential_verbatim_quote',
        severity: 'high',
        claimIndex: 2,
        sourceIndex: 2,
        docId: KB_DOC_UUID,
        sourceTitle: 'Ops Telemetry Note',
        matchedLength: 64,
        redactedPreview: null,
        message: 'Claim #2 quotes 64 contiguous characters from a confidential source.',
      },
      {
        kind: 'unredacted_secret',
        severity: 'critical',
        claimIndex: 4,
        sourceIndex: null,
        docId: null,
        sourceTitle: null,
        matchedLength: null,
        redactedPreview: 'sk-****REDACTED****',
        message: 'Detected potential unredacted API token pattern in reply text.',
      },
    ],
    verifiedAt: '2026-12-27T05:05:00.000Z',
    ...overrides,
  };
}

function stubBrowserApis() {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  });
  if (typeof window.ResizeObserver === 'undefined') {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
}

describe('SessionProfilerAndGroundingDrawer pure helpers', () => {
  it('formats durations, micro-USD costs, compact tokens, and short SHA-256 deterministically', () => {
    expect(formatDurationMs(420)).toBe('420 ms');
    expect(formatDurationMs(1_550)).toBe('1.55 s');
    expect(formatDurationMs(125_000)).toBe('2m 5s');
    expect(formatDurationMs(-1)).toBe('—');

    expect(formatCostMicroUsd(0)).toBe('$0.00');
    expect(formatCostMicroUsd(50)).toBe('<$0.0001');
    expect(formatCostMicroUsd(42_500)).toBe('$0.0425');
    expect(formatCostMicroUsd(2_500_000)).toBe('$2.50');

    expect(formatCompactTokens(850)).toBe('850');
    expect(formatCompactTokens(14_200)).toBe('14.2k');
    expect(formatCompactTokens(1_500_000)).toBe('1.50M');

    expect(shortSha256('a1b2c3d4e5f60718293a')).toBe('a1b2c3d4e5f6');
    expect(shortSha256('')).toBe('—');
  });

  it('parses and deduplicates KB document UUIDs while flagging invalid entries', () => {
    const parsed = parseKbDocIdList(
      `${KB_DOC_UUID}, not-a-uuid\n${KB_DOC_UUID.toUpperCase()}; ${SESSION_A_ID}`,
    );
    expect(parsed.validIds).toEqual([KB_DOC_UUID, SESSION_A_ID]);
    expect(parsed.invalidIds).toEqual(['not-a-uuid']);
    expect(parsed.truncated).toBe(false);
  });

  it('computes non-empty flamegraph bars, token curve paths, and gauge arc geometry', () => {
    const profile = makeProfileResponse();
    const layout = computeFlamegraphLayout(profile.spans, profile.summary.totalDurationMs);
    expect(layout.bars).toHaveLength(5);
    expect(layout.bars.every((bar) => bar.width >= 6)).toBe(true);
    expect(layout.axisTicks).toHaveLength(5);

    const curve = computeTokenCurveGeometry(profile.tokenCurve);
    expect(curve.tokenLinePath.startsWith('M ')).toBe(true);
    expect(curve.tokenAreaPath.endsWith('Z')).toBe(true);
    expect(curve.cacheLinePath.startsWith('M ')).toBe(true);
    expect(curve.tokenPoints).toHaveLength(2);

    const gauge = computeGaugeArc(75, 40);
    expect(gauge.clampedScore).toBe(75);
    expect(gauge.dashOffset).toBeCloseTo(gauge.circumference * 0.25, 1);
  });
});

describe('SessionProfilerAndGroundingDrawer component', () => {
  beforeAll(() => {
    stubBrowserApis();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    setLanguage('en');
    mockedCopyText.mockResolvedValue(true);
  });

  afterEach(() => {
    cleanup();
  });

  it('exposes identical named and default exports for React.lazy', () => {
    expect(DefaultSessionProfilerAndGroundingDrawer).toBe(SessionProfilerAndGroundingDrawer);
  });

  it('renders empty state when opened without a sessionId without calling profiler API', () => {
    render(
      <ConfigProvider>
        <SessionProfilerAndGroundingDrawer open onClose={vi.fn()} sessionId={null} />
      </ConfigProvider>,
    );

    expect(screen.getByTestId('profiler-no-session')).toBeTruthy();
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it('loads execution flamegraph, inspects hovered/clicked spans, renders bottlenecks/curve/hints, and exports Markdown report', async () => {
    const profileResp = makeProfileResponse();
    const exportResp = makeExportResponse();

    mockedGet.mockImplementation(async (url: string) => {
      if (url.endsWith('/export')) return exportResp;
      return profileResp;
    });

    render(
      <ConfigProvider>
        <SessionProfilerAndGroundingDrawer open onClose={vi.fn()} sessionId={SESSION_A_ID} />
      </ConfigProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('profiler-flamegraph-svg')).toBeTruthy();
    });

    expect(mockedGet).toHaveBeenCalledWith(
      `/agent/session-profiler/${encodeURIComponent(SESSION_A_ID)}`,
      expect.objectContaining({ skipGlobalToast: true, signal: expect.any(AbortSignal) }),
    );

    // KPI & bottleneck leaderboard assertions
    expect(screen.getByTestId('profiler-kpi-duration').textContent).toBe('12.40 s');
    expect(screen.getByTestId('profiler-kpi-cache').textContent).toBe('59.1%');
    expect(screen.getByTestId('bottleneck-row-search_kb')).toBeTruthy();
    expect(screen.getByTestId('bottleneck-row-deploy_canary')).toBeTruthy();
    expect(screen.getByTestId('profiler-token-curve-svg')).toBeTruthy();
    expect(screen.getByTestId('profiler-hint-serial_read_batch_candidate')).toBeTruthy();
    expect(screen.getByTestId('profiler-hint-high_retry_tool')).toBeTruthy();
    expect(screen.getByTestId('profiler-sha256').textContent).toBe('a1b2c3d4e5f6');

    // Interactive span inspection on hover/click/focus
    const retrySpan = screen.getByTestId('flamegraph-span-span-retry-1');
    fireEvent.mouseEnter(retrySpan);
    expect(screen.getByTestId('profiler-span-inspector').textContent).toContain(
      'Transient 503 upstream timeout',
    );

    // Filter by lane
    fireEvent.click(screen.getByTestId('lane-filter-tool_call'));
    expect(screen.getByTestId('flamegraph-span-span-tool-1')).toBeTruthy();
    expect(screen.queryByTestId('flamegraph-span-span-llm-1')).toBeNull();
    fireEvent.click(screen.getByTestId('lane-filter-all'));

    // Copy profile SHA
    fireEvent.click(screen.getByTestId('profiler-copy-sha-btn'));
    await waitFor(() => {
      expect(mockedCopyText).toHaveBeenCalledWith(profileResp.profileSha256);
    });
    expect(message.success).toHaveBeenCalled();

    // 1-click Export Markdown Report
    fireEvent.click(screen.getByTestId('profiler-export-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('profiler-export-result')).toBeTruthy();
    });
    expect(mockedGet).toHaveBeenCalledWith(
      `/agent/session-profiler/${encodeURIComponent(SESSION_A_ID)}/export`,
      expect.objectContaining({ skipGlobalToast: true, signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByTestId('profiler-export-markdown').textContent).toContain(
      '# Session Execution Profile',
    );

    // Copy exported Markdown
    fireEvent.click(screen.getByTestId('profiler-copy-markdown-btn'));
    await waitFor(() => {
      expect(mockedCopyText).toHaveBeenCalledWith(exportResp.markdown);
    });
  });

  it('synchronously resets profiler state and ignores stale responses when sessionId changes', async () => {
    let resolveSessionA!: (v: SessionProfileResponseDto) => void;
    let resolveSessionB!: (v: SessionProfileResponseDto) => void;
    let sessionACallCount = 0;

    mockedGet.mockImplementation((url: string) => {
      if (url.includes(SESSION_A_ID)) {
        sessionACallCount += 1;
        if (sessionACallCount === 1) {
          return Promise.resolve(makeProfileResponse());
        }
        return new Promise((resolve) => {
          resolveSessionA = resolve;
        });
      }
      return new Promise((resolve) => {
        resolveSessionB = resolve;
      });
    });

    const { rerender } = render(
      <ConfigProvider>
        <SessionProfilerAndGroundingDrawer open onClose={vi.fn()} sessionId={SESSION_A_ID} />
      </ConfigProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('profiler-sha256').textContent).toBe('a1b2c3d4e5f6');
    });

    // Trigger a manual refresh on A that stays pending, then switch immediately to B
    fireEvent.click(screen.getByTestId('profiler-refresh-btn'));

    rerender(
      <ConfigProvider>
        <SessionProfilerAndGroundingDrawer open onClose={vi.fn()} sessionId={SESSION_B_ID} />
      </ConfigProvider>,
    );

    // Synchronously wiped before B resolves — zero flash of A's SHA
    expect(screen.queryByTestId('profiler-sha256')).toBeNull();

    // Late resolution from stale session A MUST be discarded
    await act(async () => {
      resolveSessionA?.(
        makeProfileResponse({
          profileSha256: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
        }),
      );
    });
    expect(screen.queryByTestId('profiler-sha256')).toBeNull();

    // Now session B resolves and renders cleanly
    await act(async () => {
      resolveSessionB?.(
        makeProfileResponse({
          session: {
            sessionId: SESSION_B_ID,
            kind: 'chat',
            status: 'running',
            title: 'Session B',
            startedAt: '2026-12-27T05:10:00.000Z',
            finishedAt: null,
            createdAt: '2026-12-27T05:10:00.000Z',
          },
          profileSha256: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('profiler-sha256').textContent).toBe('bbbbbbbbbbbb');
    });
  });

  it('verifies RAG citations & grounding faithfulness with latestReplyText, inline sources, KB doc IDs, confidentiality alerts, and 4 claim statuses', async () => {
    const groundingResp = makeGroundingResponse();
    mockedPost.mockResolvedValueOnce(groundingResp);

    render(
      <ConfigProvider theme={{ algorithm: antdTheme.darkAlgorithm }}>
        <SessionProfilerAndGroundingDrawer
          open
          onClose={vi.fn()}
          sessionId={null}
          defaultTab="grounding"
          latestReplyText="The gateway listens on port 8080 and returns ERR_UPSTREAM_504 [1]."
        />
      </ConfigProvider>,
    );

    const replyInput = screen.getByTestId('grounding-reply-input') as HTMLTextAreaElement;
    expect(replyInput.value).toBe(
      'The gateway listens on port 8080 and returns ERR_UPSTREAM_504 [1].',
    );

    // Fill inline source #1
    fireEvent.change(screen.getByTestId('grounding-source-title-0'), {
      target: { value: 'Gateway Runbook v2.4' },
    });
    fireEvent.change(screen.getByTestId('grounding-source-content-0'), {
      target: { value: 'Gateway listens on port 8080 and returns ERR_UPSTREAM_504.' },
    });

    // Enter KB doc UUID + an invalid token to verify live validation warning
    fireEvent.change(screen.getByTestId('grounding-kb-doc-ids-input'), {
      target: { value: `${KB_DOC_UUID}, bad-id` },
    });
    expect(screen.getByTestId('grounding-kb-valid-count')).toBeTruthy();
    expect(screen.getByTestId('grounding-kb-invalid-warn')).toBeTruthy();

    fireEvent.click(screen.getByTestId('grounding-verify-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('grounding-score-gauge')).toBeTruthy();
    });

    // Strictly whitelisted payload verified
    expect(mockedPost).toHaveBeenCalledWith(
      '/kb-retrieval/grounding/verify',
      {
        replyText: 'The gateway listens on port 8080 and returns ERR_UPSTREAM_504 [1].',
        sources: [
          {
            title: 'Gateway Runbook v2.4',
            content: 'Gateway listens on port 8080 and returns ERR_UPSTREAM_504.',
            sensitivity: 'internal',
          },
        ],
        kbDocIds: [KB_DOC_UUID],
      },
      expect.objectContaining({ skipGlobalToast: true, signal: expect.any(AbortSignal) }),
    );

    expect(screen.getByTestId('grounding-verdict-pill').textContent).toContain('Needs Review');
    expect(screen.getByTestId('grounding-coverage-pct').textContent).toBe('75.0%');
    expect(screen.getByTestId('grounding-skipped-kb-alert')).toBeTruthy();
    expect(screen.getByTestId('grounding-masked-source-alert')).toBeTruthy();

    // Confidentiality alerts rendered
    expect(screen.getByTestId('grounding-confidentiality-alert-0')).toBeTruthy();
    expect(screen.getByTestId('grounding-confidentiality-alert-1')).toBeTruthy();

    // All 4 claim verdict statuses rendered with distinct classes & suggestions
    expect(screen.getByTestId('grounding-claim-1').getAttribute('data-claim-status')).toBe(
      'supported',
    );
    expect(screen.getByTestId('grounding-claim-2').getAttribute('data-claim-status')).toBe(
      'partially_supported',
    );
    expect(screen.getByTestId('grounding-claim-3').getAttribute('data-claim-status')).toBe(
      'unsupported',
    );
    expect(screen.getByTestId('grounding-claim-4').getAttribute('data-claim-status')).toBe(
      'broken_citation',
    );
    expect(screen.getByTestId('grounding-claim-suggestions-3')).toBeTruthy();
    expect(screen.getByTestId('grounding-claim-suggestions-4')).toBeTruthy();

    // Claim filter works
    fireEvent.click(screen.getByTestId('claim-filter-broken_citation'));
    expect(screen.getByTestId('grounding-claim-4')).toBeTruthy();
    expect(screen.queryByTestId('grounding-claim-1')).toBeNull();
  });

  it('blocks empty grounding verification inline without sending HTTP request (zh locale)', async () => {
    setLanguage('zh');
    render(
      <ConfigProvider>
        <SessionProfilerAndGroundingDrawer
          open
          onClose={vi.fn()}
          sessionId={null}
          defaultTab="grounding"
        />
      </ConfigProvider>,
    );

    fireEvent.change(screen.getByTestId('grounding-reply-input'), {
      target: { value: '   ' },
    });
    fireEvent.click(screen.getByTestId('grounding-verify-btn'));

    expect(screen.getByTestId('grounding-error-alert')).toBeTruthy();
    expect(mockedPost).not.toHaveBeenCalled();
  });
});
