import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import {
  agentTopicBusApi,
  type AgentTopicSubscriptionListResponse,
  type AgentTopicSubscriptionView,
  type PublishTopicEventResponse,
  type SimulateTopicSubscriptionResponse,
} from '../../api/agentTopicBus';
import {
  diffCapabilitySurface,
  inspectCapabilitySurface,
  scanCapabilityCode,
  type CapabilityCodeSafetyScanResponse,
  type CapabilitySurfaceDiffResponse,
} from '../../api/capabilitySurface';
import {
  getCronFleetClashes,
  simulateCronGovernance,
  type FleetClashReportResponse,
  type SimulateCronGovernanceResponse,
} from '../../api/cronGovernance';
import CapabilitySurfaceConsentModal from '../../components/capabilities/CapabilitySurfaceConsentModal';
import CronGovernanceDrawer from '../../components/scheduler/CronGovernanceDrawer';
import i18n from '../../i18n';
import { useAuthStore } from '../../store/auth';
import AgentTopicBusPage from './AgentTopicBusPage';

vi.mock('../../api/agentTopicBus', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../api/agentTopicBus')>();
  return {
    ...actual,
    agentTopicBusApi: {
      listSubscriptions: vi.fn(),
      createSubscription: vi.fn(),
      updateSubscription: vi.fn(),
      deleteSubscription: vi.fn(),
      publish: vi.fn(),
      simulateSubscription: vi.fn(),
    },
  };
});

vi.mock('../../api/capabilitySurface', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../api/capabilitySurface')>();
  return {
    ...actual,
    diffCapabilitySurface: vi.fn(),
    scanCapabilityCode: vi.fn(),
    inspectCapabilitySurface: vi.fn(),
  };
});

vi.mock('../../api/cronGovernance', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../api/cronGovernance')>();
  return {
    ...actual,
    simulateCronGovernance: vi.fn(),
    getCronFleetClashes: vi.fn(),
  };
});

vi.mock('../../api/projects', () => ({
  projectsApi: {
    list: vi.fn().mockResolvedValue([
      { id: '11111111-1111-4111-8111-111111111111', name: 'Core Payments' },
    ]),
  },
}));

vi.mock('../../api/employees', () => ({
  employeesApi: {
    list: vi.fn().mockResolvedValue({
      items: [
        { id: '22222222-2222-4222-8222-222222222222', name: 'On-Call SRE' },
      ],
      total: 1,
    }),
  },
}));

vi.mock('../../api/sops', () => ({
  sopsApi: {
    list: vi.fn().mockResolvedValue({
      items: [
        { id: '33333333-3333-4333-8333-333333333333', name: 'Rollback Runbook' },
      ],
      total: 1,
    }),
  },
}));

const mockedTopicBus = vi.mocked(agentTopicBusApi, true);
const mockedDiffSurface = vi.mocked(diffCapabilitySurface);
const mockedInspectSurface = vi.mocked(inspectCapabilitySurface);
const mockedScanCode = vi.mocked(scanCapabilityCode);
const mockedSimCron = vi.mocked(simulateCronGovernance);
const mockedFleetClashes = vi.mocked(getCronFleetClashes);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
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

const SUB_FIXTURES: AgentTopicSubscriptionView[] = [
  {
    id: 'aaaa1111-1111-4111-8111-111111111111',
    name: 'P1 Incident Auto Triage',
    description: 'Routes severe incidents to On-Call SRE',
    projectId: '11111111-1111-4111-8111-111111111111',
    topicPattern: 'ops.incident.*',
    filterRules: [{ path: 'severity', op: 'eq', value: 'p1' }],
    targetKind: 'employee',
    targetId: '22222222-2222-4222-8222-222222222222',
    sessionStrategy: 'reuse_or_steer',
    promptTemplate: 'Investigate {{topic}} for {{payload.service}}',
    maxCascadeDepth: 3,
    cooldownSec: 60,
    enabled: true,
    lastMatchedAt: '2026-12-27T01:30:00.000Z',
    matchCount: 14,
    createdBy: 1,
    createdAt: '2026-12-26T10:00:00.000Z',
    updatedAt: '2026-12-27T01:30:00.000Z',
  },
  {
    id: 'bbbb2222-2222-4222-8222-222222222222',
    name: 'Deployment Audit Recorder',
    description: 'Records production rollbacks',
    projectId: null,
    topicPattern: 'deployment.**',
    filterRules: [],
    targetKind: 'sop',
    targetId: '33333333-3333-4333-8333-333333333333',
    sessionStrategy: 'new',
    promptTemplate: null,
    maxCascadeDepth: 2,
    cooldownSec: 120,
    enabled: false,
    lastMatchedAt: null,
    matchCount: 3,
    createdBy: 1,
    createdAt: '2026-12-26T11:00:00.000Z',
    updatedAt: '2026-12-26T12:00:00.000Z',
  },
];

const LIST_FIXTURE: AgentTopicSubscriptionListResponse = {
  items: SUB_FIXTURES,
  total: 2,
};

const PUBLISH_FIXTURE: PublishTopicEventResponse = {
  topic: 'ops.incident.opened',
  dryRun: true,
  cascadeDepth: 0,
  matchedCount: 1,
  dispatchedCount: 0,
  suppressedCount: 0,
  results: [
    {
      subscriptionId: SUB_FIXTURES[0].id,
      name: SUB_FIXTURES[0].name,
      targetKind: 'employee',
      targetId: SUB_FIXTURES[0].targetId,
      sessionStrategy: 'reuse_or_steer',
      outcome: 'matched',
      renderedPromptPreview:
        'Investigate ops.incident.opened for checkout-api',
    },
  ],
};

const SIMULATE_SUB_FIXTURE: SimulateTopicSubscriptionResponse = {
  subscriptionId: SUB_FIXTURES[0].id,
  name: SUB_FIXTURES[0].name,
  topicPattern: 'ops.incident.*',
  topic: 'ops.incident.opened',
  targetKind: 'employee',
  targetId: SUB_FIXTURES[0].targetId,
  sessionStrategy: 'reuse_or_steer',
  enabled: true,
  topicMatched: true,
  filterMatched: true,
  filterResults: [
    { path: 'severity', op: 'eq', matched: true, actualPreview: 'p1' },
  ],
  cascadeDepth: 0,
  maxCascadeDepth: 3,
  cascadeAllowed: true,
  cooldownSec: 60,
  cooldownActive: false,
  wouldDispatch: true,
  outcome: 'matched',
  renderedPromptPreview: 'Investigate ops.incident.opened for checkout-api',
};

const SURFACE_DIFF_FIXTURE: CapabilitySurfaceDiffResponse = {
  hasWidening: true,
  added: {
    tools: ['shell.exec'],
    egressHosts: ['api.partner-billing.example.com'],
    hooks: [],
    mcpServers: [],
    envKeys: ['BILLING_API_TOKEN'],
    fsScopes: ['/var/lib/acf'],
    dangerousFlags: ['allow_shell'],
  },
  removed: {
    tools: ['legacy.ping'],
    egressHosts: [],
    hooks: [],
    mcpServers: [],
    envKeys: [],
    fsScopes: [],
    dangerousFlags: [],
  },
  previousSurface: {
    tools: ['legacy.ping'],
    egressHosts: [],
    hooks: [],
    mcpServers: [],
    envKeys: [],
    fsScopes: [],
    dangerousFlags: [],
  },
  nextSurface: {
    tools: ['shell.exec'],
    egressHosts: ['api.partner-billing.example.com'],
    hooks: [],
    mcpServers: [],
    envKeys: ['BILLING_API_TOKEN'],
    fsScopes: ['/var/lib/acf'],
    dangerousFlags: ['allow_shell'],
  },
  previousHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  nextHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  riskLevel: 'high',
  highRiskReasons: [
    'Added dangerous flag: allow_shell',
    'Added outbound egress host: api.partner-billing.example.com',
  ],
  acceptedSurfaceHash: null,
  requiresConsent: true,
  consent: {
    statusCode: 409,
    code: 'CAPABILITY_SURFACE_WIDENING_CONSENT_REQUIRED',
    requiredSurfaceHash:
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    riskLevel: 'high',
    added: {
      tools: ['shell.exec'],
      egressHosts: ['api.partner-billing.example.com'],
      hooks: [],
      mcpServers: [],
      envKeys: ['BILLING_API_TOKEN'],
      fsScopes: ['/var/lib/acf'],
      dangerousFlags: ['allow_shell'],
    },
    highRiskReasons: ['Added dangerous flag: allow_shell'],
    message: 'Surface widening requires explicit consent',
  },
};

const CRITICAL_SCAN_FIXTURE: CapabilityCodeSafetyScanResponse = {
  safe: false,
  riskScore: 88,
  scannedFiles: 2,
  totalBytes: 4096,
  findings: [
    {
      ruleId: 'dynamic-code-eval',
      severity: 'critical',
      path: 'src/plugin.ts',
      line: 42,
      message: 'Dynamic eval() invocation detected',
    },
    {
      ruleId: 'unpinned-latest-spec',
      severity: 'medium',
      path: 'package.json',
      line: 12,
      message: 'Dependency pinned to latest tag',
    },
  ],
};

const CRON_SIM_FIXTURE: SimulateCronGovernanceResponse = {
  jobId: 'schedule-ops-hourly-audit',
  cronExpr: '0 * * * *',
  timezone: 'Asia/Shanghai',
  from: '2026-12-27T02:00:00.000Z',
  staggerWindowMs: 300_000,
  staggerOffsetMs: 127_450,
  activeHours: { start: '09:00', end: '18:00', timezone: 'Asia/Shanghai' },
  isOvernightWindow: false,
  fromWithinActiveHours: false,
  nextActiveWindowStartAt: '2026-12-27T01:00:00.000Z',
  requestedCount: 6,
  totalSkippedByActiveHours: 14,
  truncated: false,
  fires: [
    {
      index: 1,
      baseFireAt: '2026-12-27T03:00:00.000Z',
      staggerOffsetMs: 127_450,
      effectiveFireAt: '2026-12-27T03:02:07.450Z',
      skippedBefore: 0,
    },
    {
      index: 2,
      baseFireAt: '2026-12-27T04:00:00.000Z',
      staggerOffsetMs: 127_450,
      effectiveFireAt: '2026-12-27T04:02:07.450Z',
      skippedBefore: 0,
    },
  ],
};

const FLEET_CLASH_FIXTURE: FleetClashReportResponse = {
  analyzedAt: '2026-12-27T02:00:00.000Z',
  analysisWindowHours: 168,
  totalJobsScanned: 12,
  validCronJobs: 12,
  invalidCronJobsSkipped: 0,
  topOfHourJobCount: 6,
  halfHourJobCount: 2,
  peakConcurrencyBefore: 6,
  peakConcurrencyAfter: 2,
  peakReductionCount: 4,
  peakReductionPercent: 67,
  peakSlotBeforeAt: '2026-12-27T03:00:00.000Z',
  peakSlotAfterAt: '2026-12-27T03:02:00.000Z',
  sourcesScanned: { tasks: 9, personalAutomations: 3, degradedSources: [] },
  peakClusters: [
    {
      minute: 0,
      category: 'top_of_hour',
      jobCount: 6,
      peakConcurrent: 6,
      peakSlotAt: '2026-12-27T03:00:00.000Z',
      jobs: [
        {
          id: 'job-billing-01',
          name: 'Hourly Billing Audit',
          cronExpr: '0 * * * *',
          timezone: 'Asia/Shanghai',
          source: 'task',
        },
      ],
    },
  ],
  recommendations: [
    {
      jobId: 'job-billing-01',
      jobName: 'Hourly Billing Audit',
      source: 'task',
      cronExpr: '0 * * * *',
      timezone: 'Asia/Shanghai',
      clusterCategory: 'top_of_hour',
      clashingMinute: 0,
      recommendedStaggerWindowMs: 300_000,
      deterministicStaggerMs: 142_000,
      reason: 'Top-of-hour cluster with 6 concurrent jobs',
    },
  ],
};

describe('Wave 55 FE-10 — AgentTopicBusPage, CapabilitySurfaceConsentModal, CronGovernanceDrawer', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('en');
    useAuthStore.setState({
      user: {
        id: 1,
        username: 'admin',
        role: 'admin',
        email: 'admin@example.com',
      } as never,
    });
    mockedTopicBus.listSubscriptions.mockResolvedValue(LIST_FIXTURE);
    mockedTopicBus.publish.mockResolvedValue(PUBLISH_FIXTURE);
    mockedTopicBus.simulateSubscription.mockResolvedValue(SIMULATE_SUB_FIXTURE);
    mockedTopicBus.createSubscription.mockResolvedValue(SUB_FIXTURES[0]);
    mockedTopicBus.updateSubscription.mockResolvedValue({
      ...SUB_FIXTURES[0],
      enabled: false,
    });
    mockedTopicBus.deleteSubscription.mockResolvedValue({
      deleted: true,
      id: SUB_FIXTURES[0].id,
    });
    mockedDiffSurface.mockResolvedValue(SURFACE_DIFF_FIXTURE);
    mockedScanCode.mockResolvedValue(CRITICAL_SCAN_FIXTURE);
    mockedSimCron.mockResolvedValue(CRON_SIM_FIXTURE);
    mockedFleetClashes.mockResolvedValue(FLEET_CLASH_FIXTURE);
  });

  afterEach(() => {
    cleanup();
  });

  it('renders AgentTopicBusPage directory, stats, publishes a test event, and inspects fanout payload', async () => {
    render(
      <MemoryRouter>
        <AgentTopicBusPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('P1 Incident Auto Triage')).toBeTruthy();
      expect(screen.getByText('Deployment Audit Recorder')).toBeTruthy();
    });

    // Directory chips filter subscriptions
    const dir = screen.getByTestId('topic-bus-directory');
    fireEvent.click(within(dir).getByText('ops.incident.*'));
    expect(screen.getByText('P1 Incident Auto Triage')).toBeTruthy();
    expect(screen.queryByText('Deployment Audit Recorder')).toBeNull();

    // Publish test event
    fireEvent.click(screen.getByTestId('topic-bus-publish-submit-btn'));
    await waitFor(() => {
      expect(mockedTopicBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          topic: 'ops.incident.opened',
          dryRun: true,
          cascadeDepth: 0,
        }),
      );
    });

    // Inspector drawer auto-opens with redacted prompt preview
    await waitFor(() => {
      expect(screen.getByTestId('topic-bus-inspector-drawer')).toBeTruthy();
      expect(
        screen.getByText('Investigate ops.incident.opened for checkout-api'),
      ).toBeTruthy();
    });
  });

  it('creates a subscription and runs zero-side-effect single-subscription simulation', async () => {
    render(
      <MemoryRouter>
        <AgentTopicBusPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('P1 Incident Auto Triage')).toBeTruthy();
    });

    // Open Create modal and submit
    fireEvent.click(screen.getByTestId('topic-bus-create-btn'));
    const nameInput = await screen.findByTestId('topic-bus-form-name');
    fireEvent.change(nameInput, { target: { value: 'Billing Alert Router' } });

    const targetWrapper = screen.getByTestId('topic-bus-form-target-id');
    const targetInput = targetWrapper.querySelector('input') as HTMLInputElement;
    fireEvent.change(targetInput, {
      target: { value: '22222222-2222-4222-8222-222222222222' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Subscribe' }));
    await waitFor(() => {
      expect(mockedTopicBus.createSubscription).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Billing Alert Router',
          topicPattern: 'ops.incident.*',
          targetKind: 'employee',
          targetId: '22222222-2222-4222-8222-222222222222',
        }),
      );
    });

    // Open Simulator for first subscription
    fireEvent.click(
      screen.getByTestId(`topic-bus-simulate-${SUB_FIXTURES[0].id}`),
    );
    const runSimBtn = await screen.findByTestId('topic-bus-simulator-run-btn');
    fireEvent.click(runSimBtn);

    await waitFor(() => {
      expect(mockedTopicBus.simulateSubscription).toHaveBeenCalledWith(
        SUB_FIXTURES[0].id,
        expect.objectContaining({
          cascadeDepth: 0,
        }),
      );
      expect(screen.getByTestId('topic-bus-simulator-result')).toBeTruthy();
    });
  });

  it('blocks CapabilitySurfaceConsentModal on critical scan findings until widening ack and admin override are checked', async () => {
    const onConfirm = vi.fn();
    mockedDiffSurface
      .mockResolvedValueOnce(SURFACE_DIFF_FIXTURE)
      .mockResolvedValueOnce({
        ...SURFACE_DIFF_FIXTURE,
        acceptedSurfaceHash: SURFACE_DIFF_FIXTURE.nextHash,
        requiresConsent: false,
        consent: null,
      });

    render(
      <CapabilitySurfaceConsentModal
        open
        onCancel={vi.fn()}
        onConfirm={onConfirm}
        capabilityKey="billing-mcp"
        capabilityName="Billing MCP"
        currentVersion="1.0.0"
        nextVersion="2.0.0"
        previousManifest={{ tools: ['legacy.ping'] }}
        nextManifest={{ tools: ['shell.exec'] }}
        filesToScan={[{ path: 'src/plugin.ts', content: 'eval(x)' }]}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('surface-diff-dim-tools')).toBeTruthy();
      expect(screen.getByTestId('surface-diff-dim-egressHosts')).toBeTruthy();
      expect(screen.getByTestId('capability-surface-critical-blocker')).toBeTruthy();
    });

    const confirmBtn = screen.getByTestId(
      'capability-surface-confirm-btn',
    ) as HTMLButtonElement;
    // Blocked initially
    expect(confirmBtn.disabled).toBe(true);

    // Check widening ack only -> still blocked because of critical finding
    fireEvent.click(screen.getByTestId('capability-surface-consent-ack'));
    expect(confirmBtn.disabled).toBe(true);

    // Check ADMIN critical override -> unlocks confirm button
    fireEvent.click(screen.getByTestId('capability-surface-admin-override'));
    expect(confirmBtn.disabled).toBe(false);

    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(mockedDiffSurface).toHaveBeenLastCalledWith({
        previousManifest: { tools: ['legacy.ping'] },
        nextManifest: { tools: ['shell.exec'] },
        acceptedSurfaceHash: SURFACE_DIFF_FIXTURE.nextHash,
      });
      expect(onConfirm).toHaveBeenCalledWith(
        expect.objectContaining({
          acceptedSurfaceHash: SURFACE_DIFF_FIXTURE.nextHash,
          riskLevel: 'high',
          hasWidening: true,
          adminOverrideUsed: true,
        }),
      );
    });
  });

  it('prevents non-ADMIN users from overriding critical blockers in CapabilitySurfaceConsentModal', async () => {
    useAuthStore.setState({
      user: {
        id: 2,
        username: 'operator',
        role: 'user',
        email: 'op@example.com',
      } as never,
    });

    render(
      <CapabilitySurfaceConsentModal
        open
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        initialDiff={SURFACE_DIFF_FIXTURE}
        initialScan={CRITICAL_SCAN_FIXTURE}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId('capability-surface-critical-blocker'),
      ).toBeTruthy();
    });

    expect(
      screen.queryByTestId('capability-surface-admin-override'),
    ).toBeNull();
    fireEvent.click(screen.getByTestId('capability-surface-consent-ack'));
    const confirmBtn = screen.getByTestId(
      'capability-surface-confirm-btn',
    ) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);
  });

  it('locks non-ADMIN AgentTopicBusPage publish switch to dryRun:true so live publish never 403s', async () => {
    useAuthStore.setState({
      user: {
        id: 2,
        username: 'operator',
        role: 'user',
        email: 'op@example.com',
      } as never,
    });

    render(
      <MemoryRouter>
        <AgentTopicBusPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('P1 Incident Auto Triage')).toBeTruthy();
    });

    const dryRunSwitch = screen.getByTestId(
      'topic-bus-publish-dryrun-switch',
    ) as HTMLButtonElement;
    expect(dryRunSwitch.disabled).toBe(true);
    expect(dryRunSwitch.getAttribute('aria-checked')).toBe('true');

    // Attempt clicking disabled switch + publish -> always dispatches dryRun:true
    fireEvent.click(dryRunSwitch);
    fireEvent.click(screen.getByTestId('topic-bus-publish-submit-btn'));

    await waitFor(() => {
      expect(mockedTopicBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          topic: 'ops.incident.opened',
          dryRun: true,
        }),
      );
    });
  });

  it('supports standalone live-surface inspect input and aborts stale inspect requests on close or key change', async () => {
    let resolveFirst!: (value: never) => void;
    let firstSignal: AbortSignal | undefined;

    mockedInspectSurface.mockImplementation((key, signal) => {
      if (key === 'billing-mcp') {
        firstSignal = signal;
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({
        key,
        name: 'K8s Triage Skill',
        version: '1.2.0',
        kind: 'skill',
        declaredSurfaceHash: 'c'.repeat(64),
        declaredSurface: {
          tools: ['k8s.pods.list'],
          egressHosts: [],
          hooks: [],
          mcpServers: [],
          envKeys: [],
          fsScopes: [],
          dangerousFlags: [],
        },
        updatedAt: '2026-12-27T02:00:00.000Z',
      });
    });

    const { rerender } = render(
      <CapabilitySurfaceConsentModal
        open
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(
      screen.getByTestId('capability-surface-standalone-inspect'),
    ).toBeTruthy();
    const keyInput = screen.getByTestId(
      'capability-surface-inspect-key-input',
    ) as HTMLInputElement;
    const inspectBtn = screen.getByTestId(
      'capability-surface-inspect-live-btn',
    ) as HTMLButtonElement;
    expect(inspectBtn.disabled).toBe(true);

    // Start slow inspect for billing-mcp
    fireEvent.change(keyInput, { target: { value: 'billing-mcp' } });
    expect(inspectBtn.disabled).toBe(false);
    fireEvent.click(inspectBtn);

    await waitFor(() => {
      expect(mockedInspectSurface).toHaveBeenCalledWith(
        'billing-mcp',
        expect.any(AbortSignal),
      );
    });
    expect(firstSignal?.aborted).toBe(false);

    // Change to a second key and inspect -> aborts first request & shows second result
    fireEvent.change(keyInput, { target: { value: 'skill.k8s-triage' } });
    fireEvent.click(inspectBtn);

    expect(firstSignal?.aborted).toBe(true);
    await waitFor(() => {
      expect(
        screen.getByTestId('capability-surface-live-inspect-result').textContent,
      ).toContain('skill.k8s-triage@1.2.0');
    });

    // Late resolution of first inspect must not overwrite second result
    resolveFirst({
      key: 'billing-mcp',
      name: 'Billing MCP',
      version: '9.9.9',
      kind: 'mcp',
      declaredSurfaceHash: 'd'.repeat(64),
      declaredSurface: {
        tools: [],
        egressHosts: [],
        hooks: [],
        mcpServers: [],
        envKeys: [],
        fsScopes: [],
        dangerousFlags: [],
      },
      updatedAt: '2026-12-27T02:00:00.000Z',
    } as never);
    await Promise.resolve();
    expect(
      screen.getByTestId('capability-surface-live-inspect-result').textContent,
    ).toContain('skill.k8s-triage@1.2.0');

    // Closing modal while a new inspect is in flight aborts it cleanly
    let closeSignal: AbortSignal | undefined;
    mockedInspectSurface.mockImplementationOnce((_key, signal) => {
      closeSignal = signal;
      return new Promise(() => {});
    });
    fireEvent.click(inspectBtn);
    await waitFor(() => {
      expect(closeSignal).toBeDefined();
    });
    expect(closeSignal?.aborted).toBe(false);

    rerender(
      <CapabilitySurfaceConsentModal
        open={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(closeSignal?.aborted).toBe(true);
  });

  it('renders CronGovernanceDrawer stagger calculator, active-hours timestamp evaluator, and fleet clash flattening', async () => {
    const onApply = vi.fn();

    render(
      <CronGovernanceDrawer
        open
        onClose={vi.fn()}
        initialJobId="schedule-ops-hourly-audit"
        initialCronExpr="0 * * * *"
        initialTimezone="Asia/Shanghai"
        initialStaggerWindowSec={300}
        onApplyPolicy={onApply}
      />,
    );

    await waitFor(() => {
      expect(mockedSimCron).toHaveBeenCalledWith(
        expect.objectContaining({
          jobId: 'schedule-ops-hourly-audit',
          cronExpr: '0 * * * *',
          staggerMs: 300_000,
        }),
        expect.any(AbortSignal),
      );
      expect(mockedFleetClashes).toHaveBeenCalledWith(
        168,
        expect.any(AbortSignal),
      );
      expect(screen.getByTestId('cron-gov-stagger-summary')).toBeTruthy();
    });

    // Switch to Active Hours & Evaluator tab
    fireEvent.click(screen.getByText('Active Hours & Evaluator'));
    fireEvent.click(await screen.findByTestId('cron-gov-active-hours-switch'));
    fireEvent.click(screen.getByTestId('cron-gov-eval-timestamp-btn'));

    await waitFor(() => {
      expect(mockedSimCron).toHaveBeenLastCalledWith(
        expect.objectContaining({
          activeHours: {
            start: '09:00',
            end: '18:00',
            timezone: 'Asia/Shanghai',
          },
        }),
        expect.any(AbortSignal),
      );
      expect(screen.getByTestId('cron-gov-eval-result')).toBeTruthy();
    });

    // Switch to Fleet Clashes tab and verify spike flattening metrics
    fireEvent.click(screen.getByText(/Fleet Clashes/));
    await waitFor(() => {
      expect(screen.getByTestId('cron-gov-fleet-flattening')).toBeTruthy();
      expect(screen.getByText('Hourly Billing Audit')).toBeTruthy();
    });

    // Apply policy callback emits structured governance draft
    fireEvent.click(screen.getByTestId('cron-gov-apply-btn'));
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'schedule-ops-hourly-audit',
        staggerWindowSec: 300,
        activeHoursEnabled: true,
        overflowPolicy: 'skip',
      }),
    );
  });
});
