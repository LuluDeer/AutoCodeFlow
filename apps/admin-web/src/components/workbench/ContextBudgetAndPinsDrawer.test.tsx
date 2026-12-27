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
import { ContextBudgetAndPinsDrawer } from './ContextBudgetAndPinsDrawer';
import { ToolPreflightSandboxModal } from './ToolPreflightSandboxModal';
import {
  CONTEXT_LAYER_KEYS,
  CONTEXT_PINS_MAX_ITEMS,
  computeLayerShares,
  formatWindowLabel,
  type PackPreviewResponseDto,
  type SessionBreakdownResponseDto,
  type ToolSandboxPreflightResponse,
  type UpdateContextPinsResponseDto,
} from './contextPinsSandboxTypes';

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

const mockedGet = vi.mocked(client.get);
const mockedPut = vi.mocked(client.put);
const mockedPost = vi.mocked(client.post);
const mockedCopyText = vi.mocked(copyText);

function makeBreakdown(
  overrides: Partial<SessionBreakdownResponseDto> = {},
): SessionBreakdownResponseDto {
  return {
    sessionId: 'sess-alpha',
    sessionKind: 'chat',
    stepCount: 14,
    maxPinnedItems: CONTEXT_PINS_MAX_ITEMS,
    maxPinnedContentChars: 8_000,
    pinnedItems: [
      {
        id: 'pin-sla',
        kind: 'rule',
        label: 'Payment SLA Constraint',
        content: 'P99 checkout latency must stay under 300ms.',
        priority: 'critical',
        estimatedTokens: 420,
        updatedAt: '2026-12-27T02:00:00.000Z',
      },
    ],
    breakdown: {
      systemPrompt: 2_500,
      workspaceRules: 1_500,
      toolSchemas: 4_000,
      pinnedContext: 1_000,
      kbRag: 6_000,
      conversationHistory: 18_000,
      toolOutputs: 12_904,
      reservedOutput: 4_096,
      totalEstimatedTokens: 50_000,
    },
    windows: [
      {
        targetWindowTokens: 32_000,
        reservedOutputTokens: 4_096,
        availableBudgetTokens: 27_904,
        requestedTokens: 45_904,
        packedTokens: 27_904,
        totalUsedTokens: 32_000,
        headroomTokens: 0,
        utilizationPct: 100,
        fitsCompletely: false,
        surviveCount: 2,
        truncatedCount: 1,
        evictedCount: 1,
        pinnedSurviveCount: 1,
        pinnedTotalCount: 1,
        evictedTokens: 18_000,
        items: [
          {
            id: 'pin-sla',
            label: 'Payment SLA Constraint',
            layer: 'pinnedContext',
            tier: 'pinned',
            priority: 'critical',
            pinnedKind: 'rule',
            estimatedTokens: 1_000,
            allocatedTokens: 1_000,
            truncatedTokens: 0,
            status: 'survive',
            evictionReason: null,
          },
          {
            id: 'sys-1',
            label: 'System Prompt + Workspace Rules',
            layer: 'systemPrompt',
            tier: 'system',
            estimatedTokens: 8_000,
            allocatedTokens: 8_000,
            truncatedTokens: 0,
            status: 'survive',
            evictionReason: null,
          },
          {
            id: 'kb-1',
            label: 'Runbook RAG Chunk',
            layer: 'kbRag',
            tier: 'kb_rag',
            estimatedTokens: 6_000,
            allocatedTokens: 2_904,
            truncatedTokens: 3_096,
            status: 'truncated',
            evictionReason: 'window_budget_truncated',
          },
          {
            id: 'tool-out-old',
            label: 'Verbose kubectl log output',
            layer: 'toolOutputs',
            tier: 'old_tool_outputs',
            estimatedTokens: 12_904,
            allocatedTokens: 0,
            truncatedTokens: 0,
            status: 'evicted',
            evictionReason: 'window_budget_exhausted',
          },
        ],
      },
      {
        targetWindowTokens: 64_000,
        reservedOutputTokens: 4_096,
        availableBudgetTokens: 59_904,
        requestedTokens: 45_904,
        packedTokens: 45_904,
        totalUsedTokens: 50_000,
        headroomTokens: 14_000,
        utilizationPct: 78.1,
        fitsCompletely: true,
        surviveCount: 4,
        truncatedCount: 0,
        evictedCount: 0,
        pinnedSurviveCount: 1,
        pinnedTotalCount: 1,
        evictedTokens: 0,
        items: [
          {
            id: 'pin-sla',
            label: 'Payment SLA Constraint',
            layer: 'pinnedContext',
            tier: 'pinned',
            priority: 'critical',
            pinnedKind: 'rule',
            estimatedTokens: 1_000,
            allocatedTokens: 1_000,
            truncatedTokens: 0,
            status: 'survive',
            evictionReason: null,
          },
        ],
      },
      {
        targetWindowTokens: 128_000,
        reservedOutputTokens: 4_096,
        availableBudgetTokens: 123_904,
        requestedTokens: 45_904,
        packedTokens: 45_904,
        totalUsedTokens: 50_000,
        headroomTokens: 78_000,
        utilizationPct: 39.1,
        fitsCompletely: true,
        surviveCount: 4,
        truncatedCount: 0,
        evictedCount: 0,
        pinnedSurviveCount: 1,
        pinnedTotalCount: 1,
        evictedTokens: 0,
        items: [
          {
            id: 'pin-sla',
            label: 'Payment SLA Constraint',
            layer: 'pinnedContext',
            tier: 'pinned',
            priority: 'critical',
            pinnedKind: 'rule',
            estimatedTokens: 1_000,
            allocatedTokens: 1_000,
            truncatedTokens: 0,
            status: 'survive',
            evictionReason: null,
          },
        ],
      },
      {
        targetWindowTokens: 200_000,
        reservedOutputTokens: 4_096,
        availableBudgetTokens: 195_904,
        requestedTokens: 45_904,
        packedTokens: 45_904,
        totalUsedTokens: 50_000,
        headroomTokens: 150_000,
        utilizationPct: 25,
        fitsCompletely: true,
        surviveCount: 4,
        truncatedCount: 0,
        evictedCount: 0,
        pinnedSurviveCount: 1,
        pinnedTotalCount: 1,
        evictedTokens: 0,
        items: [],
      },
    ],
    recommendedMinWindowTokens: 64_000,
    ...overrides,
  };
}

function makePackPreview(
  overrides: Partial<PackPreviewResponseDto> = {},
): PackPreviewResponseDto {
  const base = makeBreakdown();
  return {
    source: 'session',
    sessionId: base.sessionId,
    reservedOutputTokens: 4_096,
    targetWindows: [32_000, 64_000, 128_000, 200_000],
    breakdown: base.breakdown,
    windows: base.windows,
    recommendedMinWindowTokens: base.recommendedMinWindowTokens,
    ...overrides,
  };
}

function makePreflightResponse(
  overrides: Partial<ToolSandboxPreflightResponse> = {},
): ToolSandboxPreflightResponse {
  return {
    executed: false,
    dryRunOnly: true,
    evaluatedAt: '2026-12-27T03:55:00.000Z',
    toolName: 'run_shell',
    environment: 'prod',
    projectId: 'proj-1',
    employeeId: 'emp-1',
    hygiene: {
      passed: false,
      blocked: false,
      payloadBytes: 184,
      maxPayloadBytes: 65_536,
      prototypeKeysFound: [],
      nullBytePaths: [],
      oversized: false,
      secretLeakCount: 1,
      secretLeakFindings: [
        {
          path: '$.args.apiKey',
          kind: 'sensitive_field',
          redactedPreview: '[REDACTED]',
          severity: 'high',
        },
      ],
      issues: [
        {
          code: 'secret_leak_detected',
          severity: 'warning',
          path: '$.args.apiKey',
          message: 'Sensitive credential-like value detected in args.apiKey',
        },
      ],
    },
    shellClassification: {
      applicable: true,
      commandRedacted: 'git status && rm -rf /tmp/release',
      verdict: 'hard_denied',
      hardDenyCategory: 'destructive_filesystem',
      segments: [
        {
          raw: 'git status',
          command: 'git',
          verdict: 'read_only',
          reason: 'git status is read-only safe',
        },
        {
          raw: 'rm -rf /tmp/release',
          command: 'rm',
          verdict: 'hard_denied',
          reason: 'Matched destructive recursive delete pattern',
        },
      ],
      summary: 'Command contains a hard-denied destructive segment',
    },
    governance: {
      finalVerdict: 'deny',
      verdictSource: 'hard_denied',
      effectiveRiskTier: 'critical',
      isReadOnly: false,
      matchedRules: [
        {
          source: 'system_denylist',
          ruleId: 'sys-deny-rm-rf',
          ruleName: 'Non-Overridable Destructive Shell Denylist',
          scope: 'system',
          priority: 1000,
          effect: 'deny',
          winning: true,
          reason: 'Hard-denied by non-overridable destructive filesystem rule',
        },
      ],
      decisionTrace: [
        'Hygiene checked: 1 secret leak warning, not blocked.',
        'Shell classifier marked segment #2 (rm) as hard_denied.',
        'Final verdict: deny (hard_denied).',
      ],
      evaluatedRuleCounts: {
        permissionRules: 3,
        approvalAutoPolicies: 2,
      },
      degradedSources: [],
    },
    redactedPreview: {
      toolName: 'run_shell',
      command: 'git status && rm -rf /tmp/release',
      args: { apiKey: '[REDACTED]' },
      auditSummary: 'DRY-RUN run_shell (prod) -> deny [hard_denied]',
      redactedFieldPaths: ['$.args.apiKey'],
      truncated: false,
    },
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
    await setLanguage('zh');
  });
});

afterEach(() => {
  cleanup();
});

describe('contextPinsSandboxTypes pure helpers', () => {
  it('computes 8-layer shares and formats window labels accurately', () => {
    const shares = computeLayerShares(makeBreakdown().breakdown);
    expect(shares).toHaveLength(CONTEXT_LAYER_KEYS.length);
    const totalPct = shares.reduce((acc, s) => acc + s.pct, 0);
    expect(Math.round(totalPct)).toBe(100);
    expect(formatWindowLabel(32_000)).toBe('32k');
    expect(formatWindowLabel(64_000)).toBe('64k');
    expect(formatWindowLabel(128_000)).toBe('128k');
    expect(formatWindowLabel(200_000)).toBe('200k');
  });
});

describe('ContextBudgetAndPinsDrawer', () => {
  it('renders 8-layer breakdown and immediately clears stale state when sessionId changes while open', async () => {
    const alphaData = makeBreakdown({
      sessionId: 'sess-alpha',
      pinnedItems: [
        {
          id: 'pin-alpha',
          kind: 'rule',
          label: 'Alpha-Only Secret Constraint',
          content: 'Alpha session context body',
          priority: 'critical',
          estimatedTokens: 320,
        },
      ],
    });

    let resolveBeta!: (value: SessionBreakdownResponseDto) => void;
    const betaPending = new Promise<SessionBreakdownResponseDto>((resolve) => {
      resolveBeta = resolve;
    });

    mockedGet
      .mockResolvedValueOnce(alphaData)
      .mockReturnValueOnce(betaPending as Promise<unknown>);

    const { rerender } = renderWithTheme(
      <ContextBudgetAndPinsDrawer open sessionId="sess-alpha" onClose={vi.fn()} />,
    );

    await waitFor(() => {
      expect(screen.getByText('Alpha-Only Secret Constraint')).toBeTruthy();
    });

    // Verify all 8 layer legends are present
    for (const key of CONTEXT_LAYER_KEYS) {
      expect(screen.getByTestId(`context-layer-legend-${key}`)).toBeTruthy();
    }
    expect(screen.getByTestId('context-breakdown-total').textContent).toContain('50,000');

    // Switch sessionId while drawer remains open -> stale alpha data MUST clear synchronously!
    rerender(
      <ConfigProvider theme={{ algorithm: antdTheme.defaultAlgorithm, token: { motion: false } }}>
        <ContextBudgetAndPinsDrawer open sessionId="sess-beta" onClose={vi.fn()} />
      </ConfigProvider>,
    );

    expect(screen.queryByText('Alpha-Only Secret Constraint')).toBeNull();
    expect(screen.queryByTestId('context-breakdown-total')).toBeNull();

    // Now resolve beta
    const betaData = makeBreakdown({
      sessionId: 'sess-beta',
      pinnedItems: [
        {
          id: 'pin-beta',
          kind: 'file',
          label: 'Beta Fresh Pin',
          content: 'apps/admin-api/src/main.ts',
          priority: 'high',
          estimatedTokens: 120,
        },
      ],
      breakdown: {
        ...alphaData.breakdown,
        totalEstimatedTokens: 12_000,
      },
    });
    await act(async () => {
      resolveBeta(betaData);
    });

    await waitFor(() => {
      expect(screen.getByText('Beta Fresh Pin')).toBeTruthy();
    });
    expect(screen.queryByText('Alpha-Only Secret Constraint')).toBeNull();
    expect(mockedGet).toHaveBeenNthCalledWith(
      1,
      '/agent/context-pins/sessions/sess-alpha/breakdown',
      expect.objectContaining({ params: { reservedOutputTokens: 4096 }, skipGlobalToast: true }),
    );
    expect(mockedGet).toHaveBeenNthCalledWith(
      2,
      '/agent/context-pins/sessions/sess-beta/breakdown',
      expect.objectContaining({ params: { reservedOutputTokens: 4096 }, skipGlobalToast: true }),
    );
  });

  it('switches windows in Multi-Window Survival Simulator via POST /agent/context-pins/pack-preview', async () => {
    mockedGet.mockResolvedValueOnce(makeBreakdown());
    mockedPost.mockResolvedValueOnce(makePackPreview());

    renderWithTheme(
      <ContextBudgetAndPinsDrawer open sessionId="sess-alpha" onClose={vi.fn()} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('context-window-tab-32000')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('context-window-tab-32000'));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        '/agent/context-pins/pack-preview',
        expect.objectContaining({
          sessionId: 'sess-alpha',
          targetWindows: [32_000, 64_000, 128_000, 200_000],
          reservedOutputTokens: 4_096,
        }),
        expect.objectContaining({ skipGlobalToast: true }),
      );
    });

    // 32k window shows survive, truncated, and evicted items
    await waitFor(() => {
      expect(screen.getByTestId('context-survival-item-pin-sla')).toBeTruthy();
      expect(screen.getByTestId('context-survival-item-kb-1')).toBeTruthy();
      expect(screen.getByTestId('context-survival-item-tool-out-old')).toBeTruthy();
    });

    // Filter to evicted only
    fireEvent.click(screen.getByTestId('context-survival-filter-evicted'));
    expect(screen.queryByTestId('context-survival-item-pin-sla')).toBeNull();
    expect(screen.getByTestId('context-survival-item-tool-out-old')).toBeTruthy();
  });

  it('adds, edits, previews unsaved pins, and persists via PUT /agent/context-pins/sessions/:sessionId/pins', async () => {
    const initial = makeBreakdown();
    const savedResponse: UpdateContextPinsResponseDto = {
      ...initial,
      pinnedItems: [
        ...initial.pinnedItems,
        {
          id: 'pin-new',
          kind: 'fact',
          label: 'Database Failover Region',
          content: 'Primary replica sits in ap-southeast-1.',
          priority: 'high',
          estimatedTokens: 64,
        },
      ],
      updatedAt: '2026-12-27T04:00:00.000Z',
    };
    mockedGet.mockResolvedValueOnce(initial);
    mockedPost.mockResolvedValueOnce(makePackPreview());
    mockedPut.mockResolvedValueOnce(savedResponse);
    const onPinsSaved = vi.fn();

    renderWithTheme(
      <ContextBudgetAndPinsDrawer
        open
        sessionId="sess-alpha"
        onClose={vi.fn()}
        onPinsSaved={onPinsSaved}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('context-pins-add-btn')).toBeTruthy();
    });

    // Stage a new pin
    fireEvent.click(screen.getByTestId('context-pins-add-btn'));
    fireEvent.change(screen.getByTestId('context-pin-label-input'), {
      target: { value: 'Database Failover Region' },
    });
    fireEvent.change(screen.getByTestId('context-pin-content-input'), {
      target: { value: 'Primary replica sits in ap-southeast-1.' },
    });
    fireEvent.click(screen.getByTestId('context-pin-stage-btn'));

    expect(screen.getByText('Database Failover Region')).toBeTruthy();
    expect(screen.getByTestId('context-pins-count').textContent).toBe('2 / 20');

    // Preview unsaved pins via pack-preview with pinsOverride
    fireEvent.click(screen.getByTestId('context-pins-preview-unsaved-btn'));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        '/agent/context-pins/pack-preview',
        expect.objectContaining({
          sessionId: 'sess-alpha',
          pinsOverride: expect.arrayContaining([
            expect.objectContaining({ label: 'Database Failover Region' }),
          ]),
        }),
        expect.anything(),
      );
    });

    // Save pins via PUT
    fireEvent.click(screen.getByTestId('context-pins-save-btn'));
    await waitFor(() => {
      expect(mockedPut).toHaveBeenCalledWith(
        '/agent/context-pins/sessions/sess-alpha/pins',
        expect.objectContaining({
          items: expect.arrayContaining([
            expect.objectContaining({ id: 'pin-sla', kind: 'rule', priority: 'critical' }),
            expect.objectContaining({ label: 'Database Failover Region' }),
          ]),
        }),
        expect.objectContaining({ skipGlobalToast: true }),
      );
    });
    expect(onPinsSaved).toHaveBeenCalledTimes(1);
    expect(message.success).toHaveBeenCalled();
  });

  it('disables Add Pin button when session reaches the 20-pin limit', async () => {
    const twentyPins = Array.from({ length: 20 }, (_, i) => ({
      id: `pin-${i + 1}`,
      kind: 'fact' as const,
      label: `Pinned Fact #${i + 1}`,
      content: `Content ${i + 1}`,
      priority: 'normal' as const,
      estimatedTokens: 30,
    }));
    mockedGet.mockResolvedValueOnce(makeBreakdown({ pinnedItems: twentyPins }));

    renderWithTheme(
      <ContextBudgetAndPinsDrawer open sessionId="sess-alpha" onClose={vi.fn()} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('context-pins-count').textContent).toBe('20 / 20');
    });
    expect((screen.getByTestId('context-pins-add-btn') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('ToolPreflightSandboxModal', () => {
  it('evaluates POST /agent/tool-sandbox/preflight and renders all 4 diagnostic layers in EN dark mode', async () => {
    await act(async () => {
      await setLanguage('en');
    });
    mockedPost.mockResolvedValueOnce(makePreflightResponse());

    renderWithTheme(
      <ToolPreflightSandboxModal
        open
        onClose={vi.fn()}
        defaultProjectId="proj-1"
        defaultEmployeeId="emp-1"
      />,
      true,
    );

    // Apply destructive scenario preset & run preflight
    fireEvent.click(screen.getByTestId('tool-sandbox-preset-destructive-shell'));
    fireEvent.click(screen.getByTestId('tool-sandbox-run-btn'));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        '/agent/tool-sandbox/preflight',
        expect.objectContaining({
          toolName: 'run_shell',
          environment: 'prod',
          projectId: 'proj-1',
          employeeId: 'emp-1',
        }),
        expect.objectContaining({ skipGlobalToast: true }),
      );
    });

    // Verify all 4 diagnostic layers render
    await waitFor(() => {
      expect(screen.getByTestId('tool-sandbox-layer-hygiene')).toBeTruthy();
      expect(screen.getByTestId('tool-sandbox-layer-shell')).toBeTruthy();
      expect(screen.getByTestId('tool-sandbox-layer-governance')).toBeTruthy();
      expect(screen.getByTestId('tool-sandbox-layer-audit')).toBeTruthy();
    });

    expect(screen.getByTestId('tool-sandbox-secret-finding-0').textContent).toContain('$.args.apiKey');
    expect(screen.getByTestId('tool-sandbox-shell-verdict').textContent).toContain('Hard Denied');
    expect(screen.getByTestId('tool-sandbox-shell-segment-1').textContent).toContain('rm');
    expect(screen.getByTestId('tool-sandbox-governance-verdict').textContent).toContain('deny');
    expect(screen.getByTestId('tool-sandbox-rule-sys-deny-rm-rf').textContent).toContain('Winning');
    expect(screen.getByTestId('tool-sandbox-redacted-preview').textContent).toContain('[REDACTED]');

    // Copy redacted audit JSON
    fireEvent.click(screen.getByTestId('tool-sandbox-copy-audit-btn'));
    await waitFor(() => {
      expect(mockedCopyText).toHaveBeenCalledTimes(1);
    });
    expect(message.success).toHaveBeenCalled();
  });

  it('blocks submission when args JSON is invalid', async () => {
    renderWithTheme(<ToolPreflightSandboxModal open onClose={vi.fn()} />);

    fireEvent.change(screen.getByTestId('tool-sandbox-args-input'), {
      target: { value: '{broken json' },
    });

    expect((screen.getByTestId('tool-sandbox-run-btn') as HTMLButtonElement).disabled).toBe(true);
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('displays Layer 1 hygiene rejection when backend blocks prototype-pollution keys', async () => {
    mockedPost.mockResolvedValueOnce(
      makePreflightResponse({
        toolName: 'update_config',
        hygiene: {
          passed: false,
          blocked: true,
          payloadBytes: 56,
          maxPayloadBytes: 65_536,
          prototypeKeysFound: ['$.__proto__'],
          nullBytePaths: [],
          oversized: false,
          secretLeakCount: 0,
          secretLeakFindings: [],
          issues: [
            {
              code: 'prototype_pollution_key',
              severity: 'error',
              path: '$.__proto__',
              message: 'Disallowed prototype-pollution key "__proto__" detected',
            },
          ],
        },
        shellClassification: {
          applicable: false,
          commandRedacted: null,
          verdict: null,
          segments: [],
          summary: '',
        },
        governance: {
          finalVerdict: 'deny',
          verdictSource: 'hygiene_reject',
          effectiveRiskTier: 'high',
          isReadOnly: false,
          matchedRules: [],
          decisionTrace: ['Hygiene blocked payload due to prototype pollution key.'],
          evaluatedRuleCounts: { permissionRules: 0, approvalAutoPolicies: 0 },
          degradedSources: [],
        },
        redactedPreview: {
          toolName: 'update_config',
          command: null,
          args: { featureFlag: 'beta' },
          auditSummary: 'DRY-RUN update_config -> deny [hygiene_reject]',
          redactedFieldPaths: ['$.__proto__'],
          truncated: false,
        },
      }),
    );

    renderWithTheme(<ToolPreflightSandboxModal open onClose={vi.fn()} />);

    fireEvent.click(screen.getByTestId('tool-sandbox-preset-proto-pollution'));
    fireEvent.click(screen.getByTestId('tool-sandbox-run-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('tool-sandbox-hygiene-status').textContent).toContain('Deny');
    });
    expect(screen.getByTestId('tool-sandbox-layer-hygiene').textContent).toContain('$.__proto__');
    expect(screen.getByTestId('tool-sandbox-layer-shell').textContent).toContain('非 Shell');
  });
});
