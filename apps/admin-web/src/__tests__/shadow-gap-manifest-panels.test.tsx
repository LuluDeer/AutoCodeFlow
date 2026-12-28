// @vitest-environment jsdom
import { ConfigProvider, theme as antdTheme } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../api/client';
import { EmployeeShadowRunPanel } from '../components/employee/EmployeeShadowRunPanel';
import { CapabilityGapRadarPanel } from '../components/employee/CapabilityGapRadarPanel';
import { SessionCapabilityManifestDrawer } from '../components/workbench/SessionCapabilityManifestDrawer';
import { serializeSanitizedManifestJson } from '../components/workbench/sessionManifestTypes';
import { setLanguage } from '../i18n';
import { message } from '../utils/toast';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('../utils/toast', () => ({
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
const VER_PROD = '22222222-2222-4222-8222-222222222221';
const VER_CAND = '22222222-2222-4222-8222-222222222222';
const CAMP_ID = '33333333-3333-4333-8333-333333333333';
const COMP_ID = '44444444-4444-4444-8444-444444444444';
const MEM_ID = '55555555-5555-4555-8555-555555555555';
const SESS_ID = '66666666-6666-4666-8666-666666666666';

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

function makeCampaign(overrides: Record<string, unknown> = {}) {
  return {
    id: CAMP_ID,
    employeeId: EMP_ID,
    name: 'v2-canary-safety',
    prodVersionId: VER_PROD,
    candidateVersionId: VER_CAND,
    status: 'active',
    sampleRate: 0.25,
    sources: ['inbound_trigger', 'scheduled_trigger'],
    maxShadowRuns: 50,
    interceptMutatingTools: true,
    expiresAt: null,
    createdBy: 1,
    createdAt: '2026-12-26T09:00:00.000Z',
    updatedAt: '2026-12-26T09:10:00.000Z',
    ...overrides,
  };
}

function makeComparison(overrides: Record<string, unknown> = {}) {
  return {
    id: COMP_ID,
    campaignId: CAMP_ID,
    sourceEventRef: 'trigger-run-8812',
    prodSessionId: null,
    shadowSessionId: null,
    prodToolCalls: [{ toolName: 'bash_exec', latencyMs: 120, costMicroUsd: 500 }],
    shadowIntendedToolCalls: [
      { toolName: 'kubectl_describe', mutating: false, latencyMs: 260, costMicroUsd: 2000 },
      { toolName: 'deploy_patch', mutating: true, latencyMs: 0, costMicroUsd: 0 },
    ],
    divergenceScore: 0.28,
    divergenceSummary: {
      addedTools: ['kubectl_describe'],
      removedTools: ['bash_exec'],
      argDiffCount: 1,
      mutatingInterceptedCount: 1,
      latencyDeltaMs: 140,
      costDeltaMicroUsd: 1500,
      prodToolCount: 1,
      shadowToolCount: 2,
    },
    verdict: 'pending',
    reviewerNote: null,
    reviewedBy: null,
    createdAt: '2026-12-26T09:15:00.000Z',
    ...overrides,
  };
}

function makeRadarReport(overrides: Record<string, unknown> = {}) {
  return {
    employeeId: EMP_ID,
    employeeName: 'SRE On-Call Bot',
    windowDays: 14,
    healthScore: 74,
    gapCount: 2,
    p0Count: 1,
    p1Count: 1,
    p2Count: 0,
    gaps: [
      {
        id: 'gap-p0-1',
        category: 'tool_friction',
        toolName: 'kubectl_apply',
        severity: 'p0',
        count: 9,
        totalCalls: 12,
        failRate: 0.75,
        p95Ms: 4200,
        deniedCount: 5,
        failedCount: 4,
        approvalDeniedCount: 0,
        approvalExpiredCount: 0,
        sampleError: 'RBAC denied on namespace prod-payments',
        recommendation: {
          action: 'bind_catalog_capability',
          summary: 'Bind read-only k8s diagnostics capability and narrow approval policy',
          suggestedCapabilityKey: 'k8s.diagnostics.read',
          suggestedCapabilityKind: 'mcp_tool',
        },
        lastSeenAt: '2026-12-26T08:00:00.000Z',
      },
      {
        id: 'gap-p1-1',
        category: 'latency_bottleneck',
        toolName: 'log_query',
        severity: 'p1',
        count: 4,
        totalCalls: 15,
        failRate: 0.1,
        p95Ms: 12800,
        deniedCount: 0,
        failedCount: 1,
        approvalDeniedCount: 0,
        approvalExpiredCount: 0,
        sampleError: null,
        recommendation: {
          action: 'optimize_tool_latency',
          summary: 'Add time-range bounding to log_query prompts',
          suggestedCapabilityKey: null,
          suggestedCapabilityKind: null,
        },
        lastSeenAt: '2026-12-26T07:30:00.000Z',
      },
    ],
    promotionCandidates: [
      {
        memoryId: MEM_ID,
        scope: 'role',
        kind: 'procedure',
        outcome: 'resolved',
        importance: 0.92,
        accessCount: 14,
        vitality: 0.95,
        confidenceScore: 0.91,
        excerpt: 'Check PgBouncer saturation before restarting payment pods',
        suggestedTitle: 'PgBouncer Saturation Triage SOP',
        tags: ['postgres', 'triage'],
        updatedAt: '2026-12-26T06:00:00.000Z',
      },
    ],
    signals: {
      toolCallsAvailable: true,
      approvalsAvailable: true,
      memoriesAvailable: true,
      capabilitiesAvailable: true,
    },
    generatedAt: '2026-12-26T10:00:00.000Z',
    ...overrides,
  };
}

function makeManifest(confinementHonesty: 'enforced' | 'best_effort' | 'unconfined' = 'enforced') {
  return {
    session: {
      sessionId: SESS_ID,
      status: 'running',
      mode: 'employee_chat',
      employeeId: EMP_ID,
      projectId: null,
      createdAt: '2026-12-26T09:00:00.000Z',
    },
    toolSurface: {
      observedTools: [
        {
          toolName: 'kb_search',
          callsCount: 5,
          allowedCount: 5,
          deniedCount: 0,
          approvalCount: 0,
          lastStatus: 'completed',
        },
        {
          toolName: 'shell_exec',
          callsCount: 2,
          allowedCount: 1,
          deniedCount: 1,
          approvalCount: 1,
          lastStatus: 'denied',
        },
      ],
      durableGrants: [
        {
          id: 'grant-1',
          toolName: 'kb_search',
          scope: 'session',
          expiresAt: '2026-12-27T09:00:00.000Z',
          active: true,
        },
      ],
    },
    sandbox: {
      resolvedMode: confinementHonesty === 'enforced' ? 'strict_confined' : 'standard',
      networkMode: 'allowlist',
      allowedHostsCount: 3,
      writablePathsCount: 1,
      confinementHonesty,
      confinementNote: 'Fail-closed workspace sandbox enforced by executor runtime.',
    },
    hooks: {
      totalRuns: 2,
      blockedCount: 1,
      escalatedCount: 0,
      recentTraces: [
        {
          id: 'trace-1',
          event: 'PreToolUse',
          hookName: 'prod-guard-hook',
          status: 'ok',
          decision: 'deny',
          durationMs: 14,
          createdAt: '2026-12-26T09:05:00.000Z',
          handlerType: 'command',
          handler: null,
        },
      ],
    },
    credentials: {
      boundCount: 2,
      secretValuesExposed: false as const,
    },
    generatedAt: '2026-12-26T09:20:00.000Z',
  };
}

beforeAll(() => {
  stubBrowserApis();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await setLanguage('en');
});

afterEach(() => {
  cleanup();
});

describe('EmployeeShadowRunPanel', () => {
  it('renders KPI strip, tool diff, submits 1-click verdict, and runs guarded promote-check', async () => {
    const onPromoted = vi.fn();
    mockedGet.mockImplementation(async (url: string) => {
      if (url.endsWith('/shadow-campaigns')) {
        return { items: [makeCampaign()], total: 1 };
      }
      if (url.endsWith('/comparisons')) {
        return {
          campaign: makeCampaign(),
          summary: {
            total: 4,
            pending: 1,
            better: 2,
            equivalent: 1,
            regressed: 0,
            avgDivergenceScore: 0.145,
            readyToPromote: true,
          },
          items: [makeComparison()],
        };
      }
      return {};
    });

    mockedPost.mockImplementation(async (url: string, body?: unknown) => {
      if (url.endsWith('/verdict')) {
        return makeComparison({ verdict: 'better' });
      }
      if (url.endsWith('/promote-check')) {
        const confirm = Boolean((body as { confirmPromote?: boolean } | undefined)?.confirmPromote);
        return {
          ready: true,
          promoted: confirm,
          blockers: [],
          summary: {
            total: 4,
            pending: 0,
            better: 3,
            equivalent: 1,
            regressed: 0,
            avgDivergenceScore: 0.145,
            readyToPromote: true,
          },
          campaign: makeCampaign({ status: confirm ? 'promoted' : 'active' }),
        };
      }
      return {};
    });

    renderWithTheme(
      <EmployeeShadowRunPanel
        employeeId={EMP_ID}
        versions={[
          { id: VER_PROD, version: 1, status: 'published' },
          { id: VER_CAND, version: 2, status: 'draft' },
        ]}
        canManage
        onPromoted={onPromoted}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('shadow-kpi-strip')).toBeTruthy();
      expect(screen.getByText('+kubectl_describe')).toBeTruthy();
    });

    expect(screen.getByText('-bash_exec')).toBeTruthy();
    expect(screen.getByText('1 intercepted')).toBeTruthy();
    expect(screen.getByText('+140ms')).toBeTruthy();
    expect(screen.getByText('+$0.0015')).toBeTruthy();
    expect(screen.getByText('14.5%')).toBeTruthy();

    fireEvent.click(screen.getByTestId(`shadow-verdict-${COMP_ID}-better`));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        `/employees/${EMP_ID}/shadow-campaigns/${CAMP_ID}/comparisons/${COMP_ID}/verdict`,
        { verdict: 'better' },
        expect.any(Object),
      );
    });

    fireEvent.click(screen.getByTestId('shadow-promote-check-btn'));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        `/employees/${EMP_ID}/shadow-campaigns/${CAMP_ID}/promote-check`,
        { confirmPromote: false },
        expect.any(Object),
      );
      expect(screen.getByTestId('shadow-promote-confirm-btn')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('shadow-promote-confirm-btn'));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        `/employees/${EMP_ID}/shadow-campaigns/${CAMP_ID}/promote-check`,
        { confirmPromote: true },
        expect.any(Object),
      );
      expect(onPromoted).toHaveBeenCalledTimes(1);
    });
  });

  it('guards promote confirm when blockers exist and supports creating a shadow campaign', async () => {
    mockedGet.mockImplementation(async (url: string) => {
      if (url.endsWith('/shadow-campaigns')) {
        return { items: [makeCampaign()], total: 1 };
      }
      return {
        campaign: makeCampaign(),
        summary: {
          total: 2,
          pending: 1,
          better: 0,
          equivalent: 0,
          regressed: 1,
          avgDivergenceScore: 0.62,
          readyToPromote: false,
        },
        items: [makeComparison({ verdict: 'regressed', divergenceScore: 0.62 })],
      };
    });

    mockedPost.mockImplementation(async (url: string) => {
      if (url.endsWith('/promote-check')) {
        return {
          ready: false,
          promoted: false,
          blockers: ['1 regressed comparison sample(s) block promotion.'],
          summary: {
            total: 2,
            pending: 1,
            better: 0,
            equivalent: 0,
            regressed: 1,
            avgDivergenceScore: 0.62,
            readyToPromote: false,
          },
          campaign: makeCampaign(),
        };
      }
      if (url.endsWith('/shadow-campaigns')) {
        return makeCampaign({ id: '99999999-9999-4999-8999-999999999999', name: 'new-canary' });
      }
      return {};
    });

    renderWithTheme(
      <EmployeeShadowRunPanel
        employeeId={EMP_ID}
        versions={[
          { id: VER_PROD, version: 1, status: 'published' },
          { id: VER_CAND, version: 2, status: 'draft' },
        ]}
        canManage
      />,
      true,
    );

    // campaign 未加载完时按钮是 disabled，必须等可用再点，否则 CI 分片慢时点击被吞
    await waitFor(() => {
      expect(
        (screen.getByTestId('shadow-promote-check-btn') as HTMLButtonElement).disabled,
      ).toBe(false);
    });

    fireEvent.click(screen.getByTestId('shadow-promote-check-btn'));
    // CI 四分片并行下 promote-check 的 mock 回执可能慢于默认 10s waitFor
    expect(
      await screen.findByText(
        '1 regressed comparison sample(s) block promotion.',
        {},
        { timeout: 20000 },
      ),
    ).toBeTruthy();
    expect(
      (screen.getByTestId('shadow-promote-confirm-btn') as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(screen.getByTestId('shadow-create-campaign-btn'));
    const nameInput = await screen.findByLabelText('Campaign Name');
    fireEvent.change(nameInput, { target: { value: 'new-canary' } });
    fireEvent.click(screen.getByText('Create Campaign'));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        `/employees/${EMP_ID}/shadow-campaigns`,
        expect.objectContaining({
          name: 'new-canary',
          prodVersionId: VER_PROD,
          candidateVersionId: VER_CAND,
          interceptMutatingTools: true,
        }),
        expect.any(Object),
      );
    });
  });

  it('disables Promote Gate Check button and blocks promote-check API call when canManage is false (Bug 5)', async () => {
    mockedGet.mockImplementation(async (url: string) => {
      if (url.endsWith('/shadow-campaigns')) {
        return { items: [makeCampaign()], total: 1 };
      }
      return {
        campaign: makeCampaign(),
        summary: {
          total: 2,
          pending: 0,
          better: 2,
          equivalent: 0,
          regressed: 0,
          avgDivergenceScore: 0.1,
          readyToPromote: true,
        },
        items: [makeComparison({ verdict: 'better' })],
      };
    });

    renderWithTheme(
      <EmployeeShadowRunPanel
        employeeId={EMP_ID}
        versions={[
          { id: VER_PROD, version: 1, status: 'published' },
          { id: VER_CAND, version: 2, status: 'draft' },
        ]}
        canManage={false}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('shadow-kpi-strip')).toBeTruthy();
    });

    const promoteCheckBtn = screen.getByTestId(
      'shadow-promote-check-btn',
    ) as HTMLButtonElement;
    expect(promoteCheckBtn.disabled).toBe(true);
    fireEvent.click(promoteCheckBtn);
    expect(mockedPost).not.toHaveBeenCalled();
  });
});

describe('CapabilityGapRadarPanel', () => {
  it('renders health score, P0/P1 gap cards, switches windows, and runs dry-run + create draft SOP flow', async () => {
    const onSopCreated = vi.fn();
    mockedGet.mockResolvedValue(makeRadarReport());
    mockedPost.mockImplementation(async (_url: string, body?: unknown) => {
      const payload = body as { dryRun?: boolean; title?: string };
      return {
        employeeId: EMP_ID,
        memoryId: MEM_ID,
        targetKind: 'sop_draft',
        dryRun: Boolean(payload.dryRun),
        created: !payload.dryRun,
        sopId: payload.dryRun ? null : '77777777-7777-4777-8777-777777777777',
        slug: 'pgbouncer-saturation-triage',
        title: payload.title ?? 'PgBouncer Saturation Triage SOP',
        status: 'draft',
        frontMatter: {
          sourceMemoryId: MEM_ID,
          promotedFromEmployeeId: EMP_ID,
          capabilities: ['k8s.diagnostics.read'],
          acceptance: [],
          constraints: { maxDurationSec: 600 },
        },
        markdown: '---\ntitle: PgBouncer Saturation Triage SOP\n---\n1. Inspect pool saturation',
        audited: !payload.dryRun,
        generatedAt: '2026-12-26T10:05:00.000Z',
      };
    });

    renderWithTheme(
      <CapabilityGapRadarPanel employeeId={EMP_ID} canManage onSopCreated={onSopCreated} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('gap-radar-health-score')).toBeTruthy();
      expect(screen.getByTestId('capability-gap-card-gap-p0-1')).toBeTruthy();
    });

    expect(screen.getByText('74')).toBeTruthy();
    expect(
      screen.getByText('Bind read-only k8s diagnostics capability and narrow approval policy'),
    ).toBeTruthy();
    expect(screen.getByText('PgBouncer Saturation Triage SOP')).toBeTruthy();

    // Switch window to 30d
    fireEvent.click(screen.getByText('30d'));
    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalledWith(
        `/capability-gap-radar/employees/${EMP_ID}`,
        expect.objectContaining({ params: { windowDays: 30 } }),
      );
    });

    // Dry-run preview SOP draft
    fireEvent.click(screen.getByTestId(`craft-preview-btn-${MEM_ID}`));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        `/capability-gap-radar/employees/${EMP_ID}/promote-memory`,
        expect.objectContaining({
          memoryId: MEM_ID,
          targetKind: 'sop_draft',
          dryRun: true,
        }),
        expect.any(Object),
      );
      expect(screen.getByTestId('craft-sop-markdown-preview')).toBeTruthy();
    });

    // Confirm create draft SOP from preview modal
    fireEvent.click(screen.getByTestId('craft-modal-create-sop-btn'));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        `/capability-gap-radar/employees/${EMP_ID}/promote-memory`,
        expect.objectContaining({
          memoryId: MEM_ID,
          targetKind: 'sop_draft',
          dryRun: false,
        }),
        expect.any(Object),
      );
      expect(onSopCreated).toHaveBeenCalledTimes(1);
    });
  });

  it('disables Preview SOP button and prevents promote-memory API call when canManage is false (Bug 6)', async () => {
    mockedGet.mockResolvedValue(makeRadarReport());

    renderWithTheme(
      <CapabilityGapRadarPanel employeeId={EMP_ID} canManage={false} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId(`craft-preview-btn-${MEM_ID}`)).toBeTruthy();
    });

    const previewBtn = screen.getByTestId(
      `craft-preview-btn-${MEM_ID}`,
    ) as HTMLButtonElement;
    expect(previewBtn.disabled).toBe(true);
    fireEvent.click(previewBtn);
    expect(mockedPost).not.toHaveBeenCalled();
  });
});

describe('SessionCapabilityManifestDrawer', () => {
  it('renders tools/grants, confinement honesty badge, hook traces, and copies sanitized audit JSON', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    mockedGet.mockImplementation(async (url: string) => {
      if (url.endsWith('/hook-traces')) {
        return {
          sessionId: SESS_ID,
          total: 1,
          limit: 50,
          items: [
            {
              id: 'trace-1',
              hookId: 'hook-1',
              hookName: 'prod-guard-hook',
              event: 'PreToolUse',
              handlerType: 'command',
              handler: null,
              handlerRedacted: true,
              status: 'ok',
              decision: 'deny',
              durationMs: 14,
              error: null,
              createdAt: '2026-12-26T09:05:00.000Z',
            },
          ],
        };
      }
      return makeManifest('best_effort');
    });

    renderWithTheme(
      <SessionCapabilityManifestDrawer
        open
        sessionId={SESS_ID}
        sessionTitle="Incident #42"
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('manifest-confinement-status-badge')).toBeTruthy();
      expect(screen.getAllByText('kb_search').length).toBeGreaterThan(0);
    });

    expect(screen.getByTestId('manifest-confinement-status-badge').textContent).toContain(
      'Best-Effort',
    );
    expect(screen.getByText('shell_exec')).toBeTruthy();

    // Switch to Sandbox & Confinement Honesty tab
    fireEvent.click(screen.getByText('Sandbox & Confinement Honesty'));
    await waitFor(() => {
      expect(screen.getByTestId('manifest-confinement-honesty-card')).toBeTruthy();
      expect(
        screen.getByText('Fail-closed workspace sandbox enforced by executor runtime.'),
      ).toBeTruthy();
    });

    // Switch to Hook Traces tab
    fireEvent.click(screen.getByText('Hook Traces'));
    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalledWith(
        `/agent/sessions/${SESS_ID}/manifest/hook-traces`,
        expect.objectContaining({ params: { limit: 50 } }),
      );
      expect(screen.getByText('prod-guard-hook')).toBeTruthy();
      expect(screen.getByText('Handler redacted')).toBeTruthy();
    });

    // 1-click Copy Audit JSON
    fireEvent.click(screen.getByTestId('manifest-copy-audit-json-btn'));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(message.success).toHaveBeenCalled();
    });
    const copiedJson = writeText.mock.calls[0][0] as string;
    expect(copiedJson).toContain('"secretValuesExposed": false');
    expect(copiedJson).toContain('"confinementHonesty": "best_effort"');
  });

  it('defensively scrubs secret-like tokens in serialized audit JSON and supports zh locale', async () => {
    await setLanguage('zh');
    mockedGet.mockResolvedValue(makeManifest('unconfined'));

    renderWithTheme(
      <SessionCapabilityManifestDrawer open sessionId={SESS_ID} onClose={vi.fn()} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('manifest-confinement-status-badge').textContent).toContain(
        'Unconfined',
      );
    });

    const dirtyManifest = makeManifest('enforced');
    dirtyManifest.sandbox.confinementNote = 'Bearer supersecrettoken12345 acf_liveSecretKey999';
    const serialized = serializeSanitizedManifestJson(dirtyManifest);
    expect(serialized).not.toContain('supersecrettoken12345');
    expect(serialized).not.toContain('acf_liveSecretKey999');
    expect(serialized).toContain('[REDACTED]');
  });

  it('resets manifest and hookTraces immediately on session switch so Session B never leaks Session A data (Bug 4)', async () => {
    const SESS_A = '66666666-6666-4666-8666-666666666661';
    const SESS_B = '66666666-6666-4666-8666-666666666662';
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    let resolveManifestB!: (value: unknown) => void;
    const manifestBPromise = new Promise((resolve) => {
      resolveManifestB = resolve;
    });

    const manifestA = {
      ...makeManifest('enforced'),
      session: { ...makeManifest('enforced').session, sessionId: SESS_A },
      toolSurface: {
        observedTools: [
          {
            toolName: 'tool_only_in_session_a',
            callsCount: 1,
            allowedCount: 1,
            deniedCount: 0,
            approvalCount: 0,
            lastStatus: 'completed',
          },
        ],
        durableGrants: [],
      },
    };
    const manifestB = {
      ...makeManifest('best_effort'),
      session: { ...makeManifest('best_effort').session, sessionId: SESS_B },
      toolSurface: {
        observedTools: [
          {
            toolName: 'tool_only_in_session_b',
            callsCount: 2,
            allowedCount: 2,
            deniedCount: 0,
            approvalCount: 0,
            lastStatus: 'completed',
          },
        ],
        durableGrants: [],
      },
    };

    mockedGet.mockImplementation((url: string) => {
      if (url === `/agent/sessions/${SESS_A}/manifest`) {
        return Promise.resolve(manifestA);
      }
      if (url === `/agent/sessions/${SESS_A}/manifest/hook-traces`) {
        return Promise.resolve({
          sessionId: SESS_A,
          total: 1,
          limit: 50,
          items: [
            {
              id: 'trace-a',
              hookId: 'hook-a',
              hookName: 'hook-from-session-a',
              event: 'PreToolUse',
              handlerType: 'command',
              handler: null,
              handlerRedacted: true,
              status: 'ok',
              decision: 'allow',
              durationMs: 10,
              error: null,
              createdAt: '2026-12-26T09:05:00.000Z',
            },
          ],
        });
      }
      if (url === `/agent/sessions/${SESS_B}/manifest`) {
        return manifestBPromise;
      }
      if (url === `/agent/sessions/${SESS_B}/manifest/hook-traces`) {
        return Promise.resolve({
          sessionId: SESS_B,
          total: 1,
          limit: 50,
          items: [
            {
              id: 'trace-b',
              hookId: 'hook-b',
              hookName: 'hook-from-session-b',
              event: 'PreToolUse',
              handlerType: 'command',
              handler: null,
              handlerRedacted: true,
              status: 'ok',
              decision: 'deny',
              durationMs: 22,
              error: null,
              createdAt: '2026-12-26T09:15:00.000Z',
            },
          ],
        });
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`));
    });

    const { rerender } = renderWithTheme(
      <SessionCapabilityManifestDrawer open sessionId={SESS_A} onClose={vi.fn()} />,
    );

    await waitFor(() => {
      expect(screen.getByText('tool_only_in_session_a')).toBeTruthy();
    });

    // Load hook traces for Session A
    fireEvent.click(screen.getByText('Hook Traces'));
    await waitFor(() => {
      expect(screen.getByText('hook-from-session-a')).toBeTruthy();
    });

    // Switch drawer to Session B while Session B manifest is still pending
    rerender(
      <ConfigProvider theme={{ algorithm: antdTheme.defaultAlgorithm }}>
        <SessionCapabilityManifestDrawer open sessionId={SESS_B} onClose={vi.fn()} />
      </ConfigProvider>,
    );

    // Session A's data must vanish immediately and Copy Audit JSON must be disabled
    await waitFor(() => {
      expect(screen.queryByText('hook-from-session-a')).toBeNull();
      expect(screen.queryByText('tool_only_in_session_a')).toBeNull();
    });
    const copyBtn = screen.getByTestId(
      'manifest-copy-audit-json-btn',
    ) as HTMLButtonElement;
    expect(copyBtn.disabled).toBe(true);
    fireEvent.click(copyBtn);
    expect(writeText).not.toHaveBeenCalled();

    // Now resolve Session B manifest -> Session B hook traces must also be fetched fresh!
    resolveManifestB(manifestB);
    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalledWith(
        `/agent/sessions/${SESS_B}/manifest/hook-traces`,
        expect.objectContaining({ params: { limit: 50 } }),
      );
      expect(screen.getByText('hook-from-session-b')).toBeTruthy();
    });
    expect(screen.queryByText('hook-from-session-a')).toBeNull();
  });
});
