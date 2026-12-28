// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigProvider, theme as antdTheme } from 'antd';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { client } from '../../api/client';
import { setLanguage } from '../../i18n';
import { message } from '../../utils/toast';
import { EmployeeActivityReplayPanel } from './EmployeeActivityReplayPanel';
import {
  ACTIVITY_REPLAY_COPY,
  PLAYBACK_CADENCE_MS,
  buildClientFallbackExportDossier,
  findNextErrorIndex,
  redactValueForClientFallback,
  type ActivityReplayFrame,
  type ActivityReplayTimeline,
} from './employeeActivityReplayTypes';

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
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

const mockedGet = vi.mocked(client.get);
const mockedPost = vi.mocked(client.post);

const EMP_ID = '11111111-1111-4111-8111-111111111111';
const SESS_ID = '22222222-2222-4222-8222-222222222222';
const APPROVAL_ID = '33333333-3333-4333-8333-333333333333';
const TRIG_ID = '44444444-4444-4444-8444-444444444444';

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
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof Element !== 'undefined') {
    Element.prototype.scrollIntoView = vi.fn();
  }
}

function renderWithTheme(ui: React.ReactElement, dark = false) {
  return render(
    <ConfigProvider
      theme={{
        algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
      }}
    >
      {ui}
    </ConfigProvider>,
  );
}

/**
 * Frames returned in occurredAt DESC order matching BE-7 contract.
 * Chronological playback order (ASC) will be:
 *  0: trigger:trig-1 (09:00, ok)
 *  1: session:sess-1 (09:01, ok)
 *  2: tool:tool-1    (09:02, error)
 *  3: approval:app-1 (09:03, blocked)
 *  4: memory:mem-1   (09:04, ok)
 *  5: audit:aud-1    (09:05, warn)
 */
function makeFramesDesc(): ActivityReplayFrame[] {
  return [
    {
      eventId: 'audit:aud-1',
      lane: 'audit',
      occurredAt: '2026-12-26T09:05:00.000Z',
      title: 'Policy guardrail warning logged',
      status: 'warn',
      summary: 'High-risk namespace probe flagged for review',
      entityId: '9001',
      sessionId: SESS_ID,
      correlationId: 'corr-audit-9001',
      metadata: {
        action: 'employee.tool.policy_warn',
        resource: 'agent_session',
        resourceId: SESS_ID,
        username: 'ops-reviewer',
        result: 'warn',
      },
    },
    {
      eventId: 'memory:mem-1',
      lane: 'memory',
      occurredAt: '2026-12-26T09:04:00.000Z',
      title: 'Role triage note updated',
      status: 'ok',
      summary: '[REDACTED_SENSITIVE_MEMORY]',
      entityId: '55555555-5555-4555-8555-555555555555',
      correlationId: 'src-mem-1',
      metadata: {
        scope: 'role',
        kind: 'procedure',
        sensitivity: 'sensitive',
        outcome: 'resolved',
        tags: ['k8s', 'triage'],
        vitality: 0.94,
      },
    },
    {
      eventId: 'approval:app-1',
      lane: 'approval',
      occurredAt: '2026-12-26T09:03:00.000Z',
      title: 'Approval denied for kubectl_apply',
      status: 'blocked',
      summary: 'Production deployment denied by policy gate',
      entityId: APPROVAL_ID,
      sessionId: SESS_ID,
      correlationId: 'apkey-prod-deploy',
      metadata: {
        approvalKey: 'apkey-prod-deploy',
        toolName: 'kubectl_apply',
        rawStatus: 'denied',
        scope: 'single_call',
        decidedBy: 'sec-lead',
        cosignStatus: 'rejected',
      },
    },
    {
      eventId: 'tool:tool-1',
      lane: 'tool',
      occurredAt: '2026-12-26T09:02:00.000Z',
      title: 'kubectl_apply failed with RBAC error',
      status: 'error',
      summary: 'RBAC denied on namespace prod-payments',
      entityId: '66666666-6666-4666-8666-666666666666',
      sessionId: SESS_ID,
      correlationId: 'corr-tool-1',
      metadata: {
        toolName: 'kubectl_apply',
        tier: 'mutating',
        rawStatus: 'failed',
        durationMs: 1520,
        approvalId: APPROVAL_ID,
        stepId: 'step-4',
        resultTruncated: false,
        apiKey: 'sk-should-be-redacted-1234567890',
      },
    },
    {
      eventId: 'session:sess-1',
      lane: 'session',
      occurredAt: '2026-12-26T09:01:00.000Z',
      title: 'On-call incident session started',
      status: 'ok',
      summary: 'Investigating payment latency alert',
      entityId: SESS_ID,
      sessionId: SESS_ID,
      correlationId: TRIG_ID,
      metadata: {
        kind: 'incident',
        rawStatus: 'completed',
        triggerSource: 'scheduled_trigger',
        totalSteps: 6,
        totalToolCalls: 3,
        totalTokensIn: 2400,
        totalTokensOut: 820,
      },
    },
    {
      eventId: 'trigger:trig-1',
      lane: 'trigger',
      occurredAt: '2026-12-26T09:00:00.000Z',
      title: 'Scheduled health probe fired',
      status: 'ok',
      summary: 'Cron dispatch for payment cluster check',
      entityId: TRIG_ID,
      sessionId: SESS_ID,
      correlationId: 'cron-pay-01',
      metadata: {
        triggerId: TRIG_ID,
        triggerSource: 'cron',
        rawStatus: 'succeeded',
        durationMs: 320,
        resultRef: 'exec-run-991',
      },
    },
  ];
}

function makeTimeline(
  overrides: Partial<ActivityReplayTimeline> = {},
): ActivityReplayTimeline {
  const frames = overrides.frames ?? makeFramesDesc();
  return {
    employeeId: EMP_ID,
    employeeName: 'SRE On-Call Bot',
    from: '2026-12-12T09:00:00.000Z',
    to: '2026-12-26T09:10:00.000Z',
    laneCounts: {
      trigger: 1,
      session: 1,
      tool: 1,
      approval: 1,
      memory: 1,
      audit: 1,
    },
    totalFrames: frames.length,
    nextCursor: null,
    frames,
    degradedLanes: [],
    generatedAt: '2026-12-26T09:10:00.000Z',
    ...overrides,
  };
}

describe('EmployeeActivityReplayPanel', () => {
  beforeAll(() => {
    stubBrowserApis();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    setLanguage('en');
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('loads timeline, sorts chronologically across all 6 lanes, shows degraded lanes alert, and populates Detail Inspector', async () => {
    mockedGet.mockResolvedValueOnce(
      makeTimeline({ degradedLanes: ['memory'] }),
    );

    renderWithTheme(
      <EmployeeActivityReplayPanel
        employeeId={EMP_ID}
        employeeName="SRE On-Call Bot"
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('replay-swimlane-matrix')).toBeTruthy();
    });

    expect(mockedGet).toHaveBeenCalledWith(
      `/employees/${EMP_ID}/activity-replay`,
      expect.objectContaining({
        params: expect.objectContaining({ limit: 80 }),
        skipGlobalToast: true,
      }),
    );

    // Degraded lanes warning visible
    expect(screen.getByTestId('replay-degraded-alert')).toBeTruthy();

    // Oldest frame (trigger:trig-1) is selected first in chronological order
    expect(screen.getByTestId('inspector-event-id').textContent).toBe(
      'trigger:trig-1',
    );
    expect(screen.getByTestId('inspector-correlation-id').textContent).toBe(
      'cron-pay-01',
    );
    expect(screen.getByTestId('cross-link-session').getAttribute('href')).toBe(
      `/agent-sessions?sessionId=${encodeURIComponent(SESS_ID)}`,
    );
    expect(screen.getByTestId('cross-link-execution').getAttribute('href')).toBe(
      '/executions?ref=exec-run-991',
    );
    expect(screen.getByTestId('replay-cursor-position').textContent).toBe(
      'Event 1 of 6',
    );

    // Clicking tool frame tick updates inspector and redacts sensitive fields
    fireEvent.click(screen.getByTestId('replay-tick-2'));
    expect(screen.getByTestId('inspector-event-id').textContent).toBe(
      'tool:tool-1',
    );
    expect(screen.getByTestId('cross-link-approval').getAttribute('href')).toBe(
      `/inbox?approvalId=${encodeURIComponent(APPROVAL_ID)}`,
    );
    expect(screen.getByTestId('activity-replay-inspector').textContent).toContain(
      '1.5s',
    );
    expect(screen.getByTestId('activity-replay-inspector').textContent).not.toContain(
      'sk-should-be-redacted-1234567890',
    );
  });

  it('supports lane filter chips, severity filter, search box, and empty-filter reset', async () => {
    mockedGet.mockResolvedValueOnce(makeTimeline());

    renderWithTheme(<EmployeeActivityReplayPanel employeeId={EMP_ID} />);
    await waitFor(() => {
      expect(screen.getByTestId('replay-event-stream')).toBeTruthy();
    });

    // Toggle off trigger lane
    const triggerChip = screen.getByTestId('lane-chip-trigger');
    expect(triggerChip.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(triggerChip);
    expect(triggerChip.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('replay-row-trigger:trig-1')).toBeNull();

    // Filter by Errors / Blocked
    fireEvent.click(screen.getByText('Errors / Blocked'));
    expect(screen.getByTestId('replay-cursor-position').textContent).toBe(
      'Event 1 of 2',
    );
    expect(screen.getByTestId('replay-row-tool:tool-1')).toBeTruthy();
    expect(screen.getByTestId('replay-row-approval:app-1')).toBeTruthy();
    expect(screen.queryByTestId('replay-row-session:sess-1')).toBeNull();

    // Search narrows further to approval
    const searchInput = screen.getByTestId('replay-search-input');
    fireEvent.change(searchInput, { target: { value: 'apkey-prod-deploy' } });
    expect(screen.getByTestId('replay-cursor-position').textContent).toBe(
      'Event 1 of 1',
    );
    expect(screen.getByTestId('inspector-event-id').textContent).toBe(
      'approval:app-1',
    );

    // Non-matching search shows empty filtered state with Reset Filters
    fireEvent.change(searchInput, { target: { value: 'no-such-event-xyz' } });
    expect(screen.getByText('No events match your active filters')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reset Filters' }));
    expect(screen.getByTestId('replay-cursor-position').textContent).toBe(
      'Event 1 of 6',
    );
  });

  it('scrubs via range slider, jumps to next error via button & Shift+E, and handles guarded keyboard navigation', async () => {
    mockedGet.mockResolvedValueOnce(makeTimeline());

    renderWithTheme(<EmployeeActivityReplayPanel employeeId={EMP_ID} />);
    await waitFor(() => {
      expect(screen.getByTestId('replay-scrubber-slider')).toBeTruthy();
    });

    // Range slider moves cursor to index 4 (memory:mem-1)
    fireEvent.change(screen.getByTestId('replay-scrubber-slider'), {
      target: { value: '4' },
    });
    expect(screen.getByTestId('inspector-event-id').textContent).toBe(
      'memory:mem-1',
    );

    // ArrowLeft steps back to index 3 (approval:app-1)
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByTestId('inspector-event-id').textContent).toBe(
      'approval:app-1',
    );

    // ArrowRight steps forward to index 4 (memory:mem-1)
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByTestId('inspector-event-id').textContent).toBe(
      'memory:mem-1',
    );

    // Jump to Next Error button wraps around to tool:tool-1 (index 2)
    fireEvent.click(screen.getByTestId('replay-jump-next-error-btn'));
    expect(screen.getByTestId('inspector-event-id').textContent).toBe(
      'tool:tool-1',
    );

    // Shift+E jumps to next failure/blocked frame: approval:app-1 (index 3)
    fireEvent.keyDown(window, { key: 'E', shiftKey: true });
    expect(screen.getByTestId('inspector-event-id').textContent).toBe(
      'approval:app-1',
    );

    // Guard check: keyboard events targeting search input must NOT change active frame or play state
    const searchInput = screen.getByTestId('replay-search-input');
    fireEvent.keyDown(searchInput, { key: 'ArrowLeft' });
    fireEvent.keyDown(searchInput, { key: ' ', code: 'Space' });
    fireEvent.keyDown(searchInput, { key: 'E', shiftKey: true });
    expect(screen.getByTestId('inspector-event-id').textContent).toBe(
      'approval:app-1',
    );
    expect(screen.getByTestId('replay-play-toggle').textContent).toContain(
      'Play',
    );

    // Guard check: Space on focused button or tab must NOT hijack native activation / toggle playback
    const playBtn = screen.getByTestId('replay-play-toggle');
    fireEvent.keyDown(playBtn, { key: ' ', code: 'Space' });
    expect(playBtn.textContent).toContain('Play');

    const tickTab = screen.getByTestId('replay-tick-0');
    fireEvent.keyDown(tickTab, { key: ' ', code: 'Space' });
    expect(playBtn.textContent).toContain('Play');
  });

  it('advances playback at 1x/2x/4x cadence and toggles with Space key', async () => {
    mockedGet.mockResolvedValueOnce(makeTimeline());

    renderWithTheme(<EmployeeActivityReplayPanel employeeId={EMP_ID} />);
    await waitFor(() => {
      expect(screen.getByTestId('replay-play-toggle')).toBeTruthy();
    });

    vi.useFakeTimers();

    // Switch speed to 4x
    fireEvent.click(screen.getByText('4x'));

    // Start playback with Space key
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    expect(screen.getByTestId('replay-play-toggle').textContent).toContain(
      'Pause',
    );

    act(() => {
      vi.advanceTimersByTime(PLAYBACK_CADENCE_MS[4] * 2);
    });
    expect(screen.getByTestId('inspector-event-id').textContent).toBe(
      'tool:tool-1',
    );

    // Pause with Space key
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    expect(screen.getByTestId('replay-play-toggle').textContent).toContain(
      'Play',
    );

    // Advancing timer while paused keeps cursor steady
    act(() => {
      vi.advanceTimersByTime(PLAYBACK_CADENCE_MS[4] * 3);
    });
    expect(screen.getByTestId('inspector-event-id').textContent).toBe(
      'tool:tool-1',
    );
  });

  it('exports redacted JSON & Markdown via BE-7 endpoint and falls back to client-redacted download on server error', async () => {
    mockedGet.mockResolvedValueOnce(makeTimeline());

    const createObjectURL = vi.fn(() => 'blob:mock-url');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      writable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      writable: true,
      value: revokeObjectURL,
    });

    mockedPost.mockResolvedValueOnce({
      employeeId: EMP_ID,
      filename: 'activity-replay-11111111-20261226.json',
      format: 'json',
      content: '{"scrubbed":true,"frames":[]}',
      contentSha256: 'a'.repeat(64),
      frameCount: 6,
      scrubbed: true,
      generatedAt: '2026-12-26T09:11:00.000Z',
    });

    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    try {
      renderWithTheme(<EmployeeActivityReplayPanel employeeId={EMP_ID} />);
      await waitFor(() => {
        expect(screen.getByTestId('replay-export-json-btn')).toBeTruthy();
      });

      fireEvent.click(screen.getByTestId('replay-export-json-btn'));

      await waitFor(() => {
        expect(screen.getByTestId('replay-export-receipt')).toBeTruthy();
      });

      expect(mockedPost).toHaveBeenCalledWith(
        `/employees/${EMP_ID}/activity-replay/export`,
        expect.objectContaining({ format: 'json', limit: 200 }),
        expect.objectContaining({ skipGlobalToast: true }),
      );
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledTimes(1);
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      expect(message.success).toHaveBeenCalled();

      // Server export failure -> client-side redacted fallback download
      mockedPost.mockRejectedValueOnce(new Error('503 Service Unavailable'));
      fireEvent.click(screen.getByTestId('replay-export-md-btn'));

      await waitFor(() => {
        expect(message.warning).toHaveBeenCalled();
      });
      expect(createObjectURL).toHaveBeenCalledTimes(2);
      expect(anchorClickSpy).toHaveBeenCalledTimes(2);
    } finally {
      anchorClickSpy.mockRestore();
    }
  });

  it('loads older pages via keyset cursor and merges chronologically without duplicates', async () => {
    mockedGet
      .mockResolvedValueOnce(
        makeTimeline({ nextCursor: '2026-12-26T09:00:00.000Z' }),
      )
      .mockResolvedValueOnce(
        makeTimeline({
          nextCursor: null,
          frames: [
            {
              eventId: 'trigger:trig-0',
              lane: 'trigger',
              occurredAt: '2026-12-26T08:50:00.000Z',
              title: 'Earlier baseline probe',
              status: 'ok',
              summary: 'Baseline telemetry check',
              entityId: '00000000-0000-4000-8000-000000000000',
              metadata: { triggerSource: 'cron', durationMs: 110 },
            },
            // Duplicate of existing frame to verify dedup
            makeFramesDesc()[5],
          ],
        }),
      );

    renderWithTheme(<EmployeeActivityReplayPanel employeeId={EMP_ID} />);
    await waitFor(() => {
      expect(screen.getByTestId('replay-load-older-btn')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('replay-load-older-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('replay-row-trigger:trig-0')).toBeTruthy();
    });
    expect(mockedGet).toHaveBeenLastCalledWith(
      `/employees/${EMP_ID}/activity-replay`,
      expect.objectContaining({
        params: expect.objectContaining({ cursor: '2026-12-26T09:00:00.000Z' }),
      }),
    );
    expect(screen.getByTestId('replay-cursor-position').textContent).toBe(
      'Event 2 of 7',
    );
  });

  it('renders error state with retry and supports zh locale + dark theme cleanly', async () => {
    setLanguage('zh');
    mockedGet
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce(makeTimeline());

    renderWithTheme(<EmployeeActivityReplayPanel employeeId={EMP_ID} />, true);

    await waitFor(() => {
      expect(screen.getByText('跨实体活动审计回放')).toBeTruthy();
    });

    const retryBtn = await screen.findByRole('button', { name: /重试/ });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByTestId('replay-swimlane-matrix')).toBeTruthy();
    });
  });

  it('aborts in-flight handleLoadOlder on windowPreset change, resets state on employeeId change, and surfaces loadError even when prior frames existed', async () => {
    const EMP_B = '99999999-9999-4999-8999-999999999999';
    let resolveOlder!: (value: ActivityReplayTimeline) => void;
    let olderSignal: AbortSignal | undefined;

    mockedGet.mockImplementation((url, config) => {
      const cfg = config as {
        params?: { cursor?: string };
        signal?: AbortSignal;
      };
      if (url === `/employees/${EMP_ID}/activity-replay` && cfg?.params?.cursor) {
        olderSignal = cfg.signal;
        return new Promise((resolve) => {
          resolveOlder = resolve;
        });
      }
      if (url === `/employees/${EMP_ID}/activity-replay`) {
        if (mockedGet.mock.calls.length === 1) {
          return Promise.resolve(
            makeTimeline({ nextCursor: '2026-12-26T09:00:00.000Z' }),
          );
        }
        // Second full fetch (after windowPreset switch) fails -> StateError MUST show despite prior frames
        return Promise.reject(new Error('Window reload failed'));
      }
      if (url === `/employees/${EMP_B}/activity-replay`) {
        return Promise.resolve(
          makeTimeline({
            employeeId: EMP_B,
            employeeName: 'Employee B',
            frames: [],
            totalFrames: 0,
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`));
    });

    const { rerender } = renderWithTheme(
      <EmployeeActivityReplayPanel employeeId={EMP_ID} employeeName="Employee A" />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('replay-load-older-btn')).toBeTruthy();
    });

    // Trigger load older (stays in-flight)
    fireEvent.click(screen.getByTestId('replay-load-older-btn'));
    await waitFor(() => {
      expect(olderSignal).toBeDefined();
    });
    expect(olderSignal?.aborted).toBe(false);

    // Switch window preset -> aborts in-flight handleLoadOlder and triggers failing reload
    fireEvent.click(screen.getByText('24h'));
    expect(olderSignal?.aborted).toBe(true);

    // StateError must render even though allFrames was previously non-empty
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /retry|重试/i })).toBeTruthy();
    });

    // Stale older response resolving late must not merge into state
    await act(async () => {
      resolveOlder(
        makeTimeline({
          nextCursor: null,
          frames: [
            {
              eventId: 'trigger:stale-older',
              lane: 'trigger',
              occurredAt: '2026-12-26T08:00:00.000Z',
              title: 'Stale older event',
              status: 'ok',
              summary: 'Must be discarded',
              entityId: 'stale-1',
              metadata: {},
            },
          ],
        }),
      );
      await Promise.resolve();
    });
    expect(screen.queryByTestId('replay-row-trigger:stale-older')).toBeNull();

    // Switching employeeId clears previous frames/errors immediately and loads Employee B
    rerender(
      <ConfigProvider theme={{ algorithm: antdTheme.defaultAlgorithm }}>
        <EmployeeActivityReplayPanel employeeId={EMP_B} employeeName="Employee B" />
      </ConfigProvider>,
    );

    await waitFor(() => {
      expect(screen.queryByTestId('replay-row-trigger:trig-1')).toBeNull();
      expect(screen.getByText(ACTIVITY_REPLAY_COPY.en.emptyTitle)).toBeTruthy();
    });
  });

  it('enforces redaction, next-error cycling, EN punctuation hygiene, and CSS motion/token invariants', () => {
    const frames = makeFramesDesc().reverse();
    expect(findNextErrorIndex(frames, 0)).toBe(2);
    expect(findNextErrorIndex(frames, 2)).toBe(3);
    expect(findNextErrorIndex(frames, 3)).toBe(2);
    expect(findNextErrorIndex([], 0)).toBe(-1);

    const scrubbed = redactValueForClientFallback({
      authorization: 'Bearer abcdef123456',
      note: 'token sk-liveSecretKey987654321 leaked',
      nested: { password: 'secret', ok: 'value' },
    }) as Record<string, unknown>;
    expect(scrubbed.authorization).toBe('[REDACTED]');
    expect(scrubbed.note).toBe('token [REDACTED] leaked');
    expect((scrubbed.nested as Record<string, unknown>).password).toBe(
      '[REDACTED]',
    );

    const dossier = buildClientFallbackExportDossier({
      employeeId: EMP_ID,
      employeeName: 'Bot',
      from: '2026-12-26T00:00:00.000Z',
      to: '2026-12-26T10:00:00.000Z',
      format: 'json',
      frames,
    });
    expect(dossier.scrubbed).toBe(true);
    expect(dossier.content).not.toContain('sk-should-be-redacted-1234567890');
    expect(dossier.content).toContain('[REDACTED]');

    // Zero fullwidth Chinese punctuation in EN copy
    const enValues = Object.values(ACTIVITY_REPLAY_COPY.en).flatMap((val) => {
      if (typeof val === 'string') return [val];
      if (typeof val === 'object' && val !== null) return Object.values(val);
      return [];
    });
    for (const text of enValues) {
      expect(text).not.toMatch(/[：（）【】，。、；！？\u3000]/);
    }

    // CSS guard: zero `transition: all`, has prefers-reduced-motion, uses --acf-* tokens
    const css = readFileSync(
      join(__dirname, 'employee-activity-replay.css'),
      'utf-8',
    );
    expect(css).not.toMatch(/transition\s*:\s*all\b/i);
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('var(--acf-color-focus-ring)');
    expect(css).toContain('var(--acf-color-link)');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
