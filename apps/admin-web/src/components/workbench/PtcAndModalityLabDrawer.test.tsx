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
import DefaultPtcAndModalityLabDrawer, {
  PtcAndModalityLabDrawer,
} from './PtcAndModalityLabDrawer';
import {
  clampPtcMaxInnerCalls,
  clampPtcTimeoutMs,
  clampScore01,
  formatBytesShort,
  formatModalityDegradedPill,
  formatPtcBatchSummaryChip,
  type ActiveMemoryRecallPreviewResponse,
  type ModalitySanitizerPreviewResponse,
  type PtcDryRunResponse,
} from './ptcModalityRecallTypes';

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    put: vi.fn(),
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

const mockedPost = vi.mocked(client.post);
const mockedCopyText = vi.mocked(copyText);

function makePtcResponse(overrides: Partial<PtcDryRunResponse> = {}): PtcDryRunResponse {
  return {
    ok: true,
    dryRunOnly: true,
    availableTools: [
      'list_tasks',
      'get_execution_summary',
      'search_kb',
      'get_fleet_clashes',
    ],
    value: {
      failedCount: 2,
      audited: [
        { taskId: 'task-1', title: 'Nightly DB Sync' },
        { taskId: 'task-2', title: 'Checkout Canary' },
      ],
    },
    consoleTail: ['Audited failed tasks: 2'],
    innerCalls: [
      { seq: 1, tool: 'list_tasks', durationMs: 14, status: 'ok', summaryBytes: 1280 },
      { seq: 2, tool: 'get_execution_summary', durationMs: 15, status: 'ok', summaryBytes: 820 },
      { seq: 3, tool: 'get_execution_summary', durationMs: 13, status: 'ok', summaryBytes: 790 },
    ],
    totalDurationMs: 42,
    estimatedTokensSaved: 3_200,
    truncated: false,
    ...overrides,
  };
}

function makeModalityResponse(
  overrides: Partial<ModalitySanitizerPreviewResponse> = {},
): ModalitySanitizerPreviewResponse {
  return {
    targetModel: 'deepseek-chat',
    catalogMatched: true,
    resolvedCapabilities: {
      model: 'deepseek-chat',
      visionSupported: false,
      videoSupported: false,
      toolCallingSupported: true,
      reasoningSupported: false,
      effortLevels: [],
      vendor: 'deepseek',
      family: 'deepseek-v3',
    },
    imageOffload: {
      enabled: true,
      keepRecentImages: 2,
      offloadedCount: 2,
      keptCount: 2,
      estimatedVisionTokensSaved: 2_048,
      offloadedRefs: [
        { messageIndex: 0, partIndex: 1, ref: 'a1b2c3d4e5f6', estimatedTokensSaved: 1024 },
        { messageIndex: 0, partIndex: 2, ref: 'f6e5d4c3b2a1', estimatedTokensSaved: 1024 },
      ],
    },
    sanitization: {
      messages: [
        {
          role: 'user',
          content:
            '[Historical image offloaded (~1024 vision tokens saved); ref=a1b2c3d4e5f6; re-read attachment if needed]',
        },
        {
          role: 'user',
          content:
            '[Media omitted: target model "deepseek-chat" does not support vision; ref=img-canary-3]',
        },
      ],
      requestParams: {},
      stats: {
        degraded: true,
        imagesOmitted: 2,
        videosOmitted: 0,
        reasoningStripped: true,
        effortClampedFrom: 'max',
        effortClampedTo: 'none',
        warnings: ['Stripped unsupported thinking block for deepseek-chat'],
      },
    },
    lengthRecovery: {
      shouldContinue: true,
      mode: 'truncated_text',
      skipReason: null,
      continuationAttempt: 1,
      maxContinuations: 2,
      continuationPrompt:
        'Continue seamlessly from the exact cutoff without repeating prior lines.',
      anchoredTail: '3. Recommended mitigation is to cap retry jitter and',
      truncatedToolCalls: [],
      shouldStitchReply: true,
      suppressToolExecution: false,
      stitchedReply:
        'Root cause analysis:\n1. Connection pool exhaustion on shard-b\n2. Retry storm amplified queue depth\n3. Recommended mitigation is to cap retry jitter and enable circuit-breaker shedding at 75% pool saturation.',
    },
    ...overrides,
  };
}

function makeRecallResponse(
  overrides: Partial<ActiveMemoryRecallPreviewResponse> = {},
): ActiveMemoryRecallPreviewResponse {
  return {
    decision: 'escalate',
    reason: 'deep_recall_triggered',
    intentSignals: ['上周', '之前决定', '临时绕过'],
    latencyMs: 18,
    capsuleTokens: 214,
    capsuleText:
      '<active-memory-capsule count="2" tokens="214">\n  <item source="memory" id="mem-101">Agreed to cap Redis fallback rate at 200 rps.</item>\n</active-memory-capsule>',
    citations: [
      {
        source: 'memory',
        id: 'mem-101',
        title: 'Redis Rate Limit Fallback Decision',
        snippet: 'Team agreed last week to cap fallback traffic at 200 rps with jitter.',
        updatedAt: '2026-12-20T08:30:00.000Z',
        score: 0.92,
        redacted: false,
        sensitivity: 'internal',
      },
      {
        source: 'kb_docs',
        id: 'kb-sec-9',
        title: 'Production Incident Secret Rotation SOP',
        snippet: '[Redacted confidential KB document content]',
        updatedAt: '2026-12-22T14:15:00.000Z',
        score: 0.78,
        redacted: true,
        sensitivity: 'confidential',
      },
    ],
    overlapThreshold: 0.35,
    flatOverlapScore: 0.15,
    turnKind: 'chat',
    maxCapsuleTokens: 500,
    degradedSources: [],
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

function renderWithTheme(ui: React.ReactElement, dark = false) {
  return render(
    <ConfigProvider
      theme={{
        algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        token: { motion: false },
      }}
    >
      {ui}
    </ConfigProvider>,
  );
}

beforeAll(() => {
  stubBrowserApis();
});

beforeEach(async () => {
  vi.clearAllMocks();
  stubBrowserApis();
  await act(async () => {
    await setLanguage('en');
  });
});

afterEach(() => {
  cleanup();
});

describe('ptcModalityRecallTypes pure helpers', () => {
  it('formats PTC batch summary chip and modality degraded pill accurately in EN and ZH', () => {
    const ptc = makePtcResponse();
    expect(formatPtcBatchSummaryChip(ptc, true)).toBe(
      'Batch script · 3 read calls · 42ms · ~3.2k tokens saved',
    );
    expect(formatPtcBatchSummaryChip(ptc, false)).toContain('3 次只读调用');
    expect(formatPtcBatchSummaryChip(ptc, false)).toContain('42ms');

    expect(
      formatModalityDegradedPill(
        { degraded: true, imagesOmitted: 2, videosOmitted: 0 },
        true,
      ),
    ).toBe('Fallback: text-only · 2 images substituted');
    expect(
      formatModalityDegradedPill(
        { degraded: true, imagesOmitted: 1, videosOmitted: 1 },
        true,
      ),
    ).toBe('Fallback: text-only · 1 image substituted · 1 video omitted');
    expect(
      formatModalityDegradedPill(
        { degraded: false, imagesOmitted: 0, videosOmitted: 0 },
        true,
      ),
    ).toBe('Native multimodal · no degradation');

    expect(clampPtcMaxInnerCalls(99)).toBe(25);
    expect(clampPtcMaxInnerCalls(0)).toBe(1);
    expect(clampPtcTimeoutMs(100)).toBe(500);
    expect(clampPtcTimeoutMs(60_000)).toBe(15_000);
    expect(clampScore01(1.4)).toBe(1);
    expect(clampScore01(-0.2)).toBe(0);
    expect(formatBytesShort(1536)).toBe('1.5 KiB');
    expect(formatBytesShort(512)).toBe('512 B');
  });

  it('exports both named and default component for React.lazy compatibility', () => {
    expect(DefaultPtcAndModalityLabDrawer).toBe(PtcAndModalityLabDrawer);
  });
});

describe('PtcAndModalityLabDrawer', () => {
  it('runs Code-Mode PTC Batch dry-run, toggles collapsible summary chip, and renders inner traces', async () => {
    mockedPost.mockResolvedValueOnce(makePtcResponse());

    renderWithTheme(<PtcAndModalityLabDrawer open onClose={vi.fn()} defaultTab="ptc" />);

    // Switch starter preset to KB + Fleet Clashes Summary
    fireEvent.click(screen.getByTestId('ptc-preset-kb-fleet-clashes-summary'));
    expect((screen.getByTestId('ptc-script-editor') as HTMLTextAreaElement).value).toContain(
      'get_fleet_clashes',
    );

    // Run dry-run
    fireEvent.click(screen.getByTestId('ptc-run-btn'));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        '/agent/ptc/dry-run',
        expect.objectContaining({
          maxInnerCalls: 15,
          timeoutMs: 5000,
        }),
        expect.objectContaining({ skipGlobalToast: true }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('ptc-batch-summary-chip').textContent).toContain(
        'Batch script · 3 read calls · 42ms · ~3.2k tokens saved',
      );
    });

    expect(screen.getByTestId('ptc-inner-call-1').textContent).toContain('list_tasks');
    expect(screen.getByTestId('ptc-inner-call-2').textContent).toContain('get_execution_summary');
    expect(screen.getByTestId('ptc-console-output').textContent).toContain(
      'Audited failed tasks: 2',
    );

    // Copy return value JSON
    fireEvent.click(screen.getByTestId('ptc-copy-value-btn'));
    await waitFor(() => {
      expect(mockedCopyText).toHaveBeenCalledTimes(1);
    });
    expect(message.success).toHaveBeenCalled();

    // Collapse & re-expand batch summary chip
    fireEvent.click(screen.getByTestId('ptc-batch-summary-chip'));
    expect(screen.queryByTestId('ptc-batch-details')).toBeNull();
    fireEvent.click(screen.getByTestId('ptc-batch-summary-chip'));
    expect(screen.getByTestId('ptc-batch-details')).toBeTruthy();
  });

  it('displays sandbox-escape block alert when backend rejects escape probe', async () => {
    mockedPost.mockResolvedValueOnce(
      makePtcResponse({
        ok: false,
        value: null,
        consoleTail: [],
        innerCalls: [],
        totalDurationMs: 2,
        estimatedTokensSaved: 0,
        errorCode: 'PTC_ESCAPE_BLOCKED',
        blockedToken: 'constructor',
        error: 'Forbidden sandbox escape token "constructor" detected',
      }),
    );

    renderWithTheme(<PtcAndModalityLabDrawer open onClose={vi.fn()} defaultTab="ptc" />);

    fireEvent.click(screen.getByTestId('ptc-preset-sandbox-escape-probe'));
    fireEvent.click(screen.getByTestId('ptc-run-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('ptc-escape-alert')).toBeTruthy();
    });
    expect(screen.getByTestId('ptc-escape-alert').textContent).toContain('constructor');
    expect(screen.getByTestId('ptc-escape-alert').textContent).toContain('PTC_ESCAPE_BLOCKED');
  });

  it('previews modality degradation, image offload savings, and finishReason:length continuation in dark mode', async () => {
    mockedPost.mockResolvedValueOnce(makeModalityResponse());

    renderWithTheme(
      <PtcAndModalityLabDrawer open onClose={vi.fn()} defaultTab="modality" />,
      true,
    );

    fireEvent.click(screen.getByTestId('modality-run-btn'));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        '/ai/modality-sanitizer/preview',
        expect.objectContaining({
          targetModel: 'deepseek-chat',
          imageOffload: expect.objectContaining({
            enabled: true,
            keepRecentImages: 2,
          }),
          lengthRecovery: expect.objectContaining({
            finishReason: 'length',
          }),
        }),
        expect.objectContaining({ skipGlobalToast: true }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('modality-degraded-pill').textContent).toContain(
        'Fallback: text-only · 2 images substituted',
      );
    });

    expect(screen.getByTestId('modality-offloaded-count').textContent).toBe('2');
    expect(screen.getByTestId('modality-kept-count').textContent).toBe('2');
    expect(screen.getByTestId('modality-tokens-saved').textContent).toContain('2,048');
    const savingsFill = screen.getByTestId('modality-savings-bar-fill');
    expect(savingsFill.style.transform).toBe('scaleX(0.5)');
    expect(savingsFill.style.width).toBe('');
    expect(screen.getByTestId('modality-offloaded-ref-0').textContent).toContain('a1b2c3d4e5f6');
    expect(screen.getByTestId('modality-effort-clamp-alert').textContent).toContain('max -> none');
    expect(screen.getByTestId('modality-length-decision-pill').textContent).toContain(
      'Auto-Continue Planned',
    );
    expect(screen.getByTestId('modality-stitched-reply').textContent).toContain(
      'circuit-breaker shedding at 75% pool saturation',
    );
  });

  it('blocks modality preview submit when messages JSON is malformed', () => {
    renderWithTheme(<PtcAndModalityLabDrawer open onClose={vi.fn()} defaultTab="modality" />);

    fireEvent.change(screen.getByTestId('modality-messages-input'), {
      target: { value: '{not valid json' },
    });

    expect((screen.getByTestId('modality-run-btn') as HTMLButtonElement).disabled).toBe(true);
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('previews conditional deep-recall escalate and skip decisions with temporal signals and capsule citations', async () => {
    await act(async () => {
      await setLanguage('zh');
    });

    mockedPost.mockResolvedValueOnce(makeRecallResponse());

    renderWithTheme(<PtcAndModalityLabDrawer open onClose={vi.fn()} defaultTab="recall" />);

    fireEvent.click(screen.getByTestId('recall-run-btn'));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        '/memory/active-recall/preview',
        expect.objectContaining({
          flatOverlapScore: 0.15,
          overlapThreshold: 0.35,
          turnKind: 'chat',
        }),
        expect.objectContaining({ skipGlobalToast: true }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('recall-decision-chip').textContent).toContain('escalate');
    });
    expect(screen.getByTestId('recall-latency-pill').textContent).toContain('18ms');
    expect(screen.getByTestId('recall-signal-0').textContent).toBe('上周');
    expect(screen.getByTestId('recall-signal-1').textContent).toBe('之前决定');
    expect(screen.getByTestId('recall-capsule-block').textContent).toContain(
      '<active-memory-capsule',
    );
    expect(screen.getByTestId('recall-citation-0').textContent).toContain(
      'Redis Rate Limit Fallback Decision',
    );
    expect(screen.getByTestId('recall-citation-redacted-1').textContent).toContain('机密脱敏');

    // Copy capsule XML
    fireEvent.click(screen.getByTestId('recall-copy-capsule-btn'));
    await waitFor(() => {
      expect(mockedCopyText).toHaveBeenCalledWith(
        expect.stringContaining('<active-memory-capsule'),
      );
    });

    // Switch to high-overlap preset and verify skip decision rendering
    mockedPost.mockResolvedValueOnce(
      makeRecallResponse({
        decision: 'skip',
        reason: 'flat_overlap_sufficient',
        intentSignals: ['last week'],
        latencyMs: 1,
        capsuleTokens: 0,
        capsuleText: '',
        citations: [],
        flatOverlapScore: 0.75,
      }),
    );

    fireEvent.click(screen.getByTestId('recall-preset-skip-high-overlap'));
    fireEvent.click(screen.getByTestId('recall-run-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('recall-decision-chip').textContent).toContain('skip');
    });
    expect(screen.getByTestId('recall-reason-badge').textContent).toContain(
      'flat_overlap_sufficient',
    );
    expect(screen.getByTestId('recall-capsule-empty')).toBeTruthy();
    expect(screen.getByTestId('recall-citations-empty')).toBeTruthy();
  });
});
