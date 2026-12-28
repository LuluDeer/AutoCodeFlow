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

import * as complianceChaosApi from '../../api/complianceAndChaos';
import { setLanguage } from '../../i18n';
import FallbackChaosSimulatorPanel from '../../pages/settings/llm-gateway/FallbackChaosSimulatorPanel';
import { useAuthStore } from '../../store/auth';
import { message } from '../../utils/toast';
import ComplianceEvidenceExportModal from './ComplianceEvidenceExportModal';
import {
  computeParetoChartGeometry,
  formatSignedLatencyDeltaMs,
  formatSignedPct,
  parseComplianceVerifyJson,
  parseRateLimitedModelsInput,
  resilienceScoreTone,
  shortenSha256,
  type ComplianceExportGenerateResponse,
  type ComplianceExportVerifyResponse,
  type FallbackSimulationResponse,
  type ParetoFrontierResponse,
} from './complianceAndChaosTypes';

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

vi.mock('../../api/complianceAndChaos', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../api/complianceAndChaos')>();
  return {
    ...actual,
    generateComplianceExport: vi.fn(),
    verifyComplianceBundle: vi.fn(),
    runFallbackChaosSimulation: vi.fn(),
    getFallbackParetoFrontier: vi.fn(),
  };
});

vi.mock('../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const mockedApi = vi.mocked(complianceChaosApi, true);
const mockedMessage = vi.mocked(message, true);

const SAMPLE_HEAD_SHA =
  'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

const SAMPLE_GENERATE_RESPONSE: ComplianceExportGenerateResponse = {
  schemaVersion: 'compliance-evidence-bundle.v1',
  framework: 'iso27001',
  format: 'json',
  generatedAt: '2026-12-27T03:50:00.000Z',
  from: '2026-09-28T03:50:00.000Z',
  to: '2026-12-27T03:50:00.000Z',
  windowDays: 90,
  chainAlgorithm: 'SHA-256',
  genesis: 'GENESIS',
  chainHeadSha256: SAMPLE_HEAD_SHA,
  contentSha256:
    'ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100',
  recordCount: 42,
  truncated: false,
  scrubbed: true,
  filename: 'compliance-evidence-iso27001-2026-09-28_2026-12-27.json',
  mimeType: 'application/json',
  controlSummary: {
    access_and_rbac: {
      pillar: 'access_and_rbac',
      label: 'Access & RBAC',
      controlRefs: ['A.5.15', 'A.8.2'],
      count: 14,
      failureOrDeniedCount: 1,
      earliestAt: '2026-10-01T00:00:00.000Z',
      latestAt: '2026-12-26T12:00:00.000Z',
    },
    human_in_the_loop_approvals: {
      pillar: 'human_in_the_loop_approvals',
      label: 'Human-in-the-Loop Approvals',
      controlRefs: ['A.5.3', 'A.8.32'],
      count: 11,
      failureOrDeniedCount: 0,
      earliestAt: '2026-10-05T00:00:00.000Z',
      latestAt: '2026-12-26T14:00:00.000Z',
    },
    high_risk_blocks_and_guardrails: {
      pillar: 'high_risk_blocks_and_guardrails',
      label: 'High-Risk Blocks & Guardrails',
      controlRefs: ['A.8.16'],
      count: 9,
      failureOrDeniedCount: 4,
      earliestAt: '2026-10-10T00:00:00.000Z',
      latestAt: '2026-12-26T18:00:00.000Z',
    },
    change_management_and_promotions: {
      pillar: 'change_management_and_promotions',
      label: 'Change Management & Promotions',
      controlRefs: ['A.8.32'],
      count: 8,
      failureOrDeniedCount: 0,
      earliestAt: '2026-10-12T00:00:00.000Z',
      latestAt: '2026-12-27T01:00:00.000Z',
    },
    totalClassified: 42,
    unclassifiedCount: 0,
  },
  sources: [
    { source: 'audit_logs', available: true, fetchedCount: 30 },
    { source: 'agent_approvals', available: true, fetchedCount: 9 },
    { source: 'approval_auto_policy_rules', available: true, fetchedCount: 3 },
  ],
  degradedSources: [],
  content: JSON.stringify(
    {
      schemaVersion: 'compliance-evidence-bundle.v1',
      chainHeadSha256: SAMPLE_HEAD_SHA,
      records: [
        {
          sequence: 0,
          id: 'audit:101',
          summary: 'Rotated API key [REDACTED]',
        },
      ],
    },
    null,
    2,
  ),
  bundle: {
    schemaVersion: 'compliance-evidence-bundle.v1',
    framework: 'iso27001',
    generatedAt: '2026-12-27T03:50:00.000Z',
    from: '2026-09-28T03:50:00.000Z',
    to: '2026-12-27T03:50:00.000Z',
    windowDays: 90,
    chainAlgorithm: 'SHA-256',
    genesis: 'GENESIS',
    chainHeadSha256: SAMPLE_HEAD_SHA,
    recordCount: 1,
    truncated: false,
    scrubbed: true,
    controlSummary: {
      access_and_rbac: {
        pillar: 'access_and_rbac',
        label: 'Access & RBAC',
        controlRefs: ['A.5.15'],
        count: 14,
        failureOrDeniedCount: 1,
        earliestAt: null,
        latestAt: null,
      },
      human_in_the_loop_approvals: {
        pillar: 'human_in_the_loop_approvals',
        label: 'Human-in-the-Loop Approvals',
        controlRefs: ['A.5.3'],
        count: 11,
        failureOrDeniedCount: 0,
        earliestAt: null,
        latestAt: null,
      },
      high_risk_blocks_and_guardrails: {
        pillar: 'high_risk_blocks_and_guardrails',
        label: 'High-Risk Blocks & Guardrails',
        controlRefs: ['A.8.16'],
        count: 9,
        failureOrDeniedCount: 4,
        earliestAt: null,
        latestAt: null,
      },
      change_management_and_promotions: {
        pillar: 'change_management_and_promotions',
        label: 'Change Management & Promotions',
        controlRefs: ['A.8.32'],
        count: 8,
        failureOrDeniedCount: 0,
        earliestAt: null,
        latestAt: null,
      },
      totalClassified: 42,
      unclassifiedCount: 0,
    },
    sources: [{ source: 'audit_logs', available: true, fetchedCount: 30 }],
    degradedSources: [],
    records: [
      {
        sequence: 0,
        id: 'audit:101',
        source: 'audit_logs',
        timestamp: '2026-12-27T01:00:00.000Z',
        pillar: 'access_and_rbac',
        action: 'apikey.rotate',
        actor: 'admin',
        resource: 'apikey',
        resourceId: 'key-1',
        outcome: 'success',
        summary: 'Rotated API key [REDACTED]',
        metadata: {},
        scrubbed: true,
        prevHash: 'GENESIS',
        entryHash: SAMPLE_HEAD_SHA,
      },
    ],
  },
};

const SAMPLE_VERIFY_OK: ComplianceExportVerifyResponse = {
  valid: true,
  verifiedCount: 42,
  totalRecords: 42,
  chainAlgorithm: 'SHA-256',
  genesis: 'GENESIS',
  computedChainHeadSha256: SAMPLE_HEAD_SHA,
  expectedChainHeadSha256: SAMPLE_HEAD_SHA,
  message: 'All 42 compliance evidence records verified with zero hash mismatches.',
};

const SAMPLE_VERIFY_FAIL: ComplianceExportVerifyResponse = {
  valid: false,
  verifiedCount: 2,
  totalRecords: 42,
  chainAlgorithm: 'SHA-256',
  genesis: 'GENESIS',
  computedChainHeadSha256:
    '0000000000000000000000000000000000000000000000000000000000000000',
  expectedChainHeadSha256: SAMPLE_HEAD_SHA,
  firstMismatchIndex: 2,
  expectedHash:
    '1111111111111111111111111111111111111111111111111111111111111111',
  actualHash:
    '9999999999999999999999999999999999999999999999999999999999999999',
  reason: 'entry_hash_mismatch',
  message: 'Entry hash mismatch detected at sequence index 2.',
};

const SAMPLE_CHAOS_RESPONSE: FallbackSimulationResponse = {
  readOnly: true,
  configSource: 'live',
  budgetMode: 'balanced',
  resilienceScore: 62,
  survivingPct: 66.7,
  totalWorkloads: 3,
  survivingCount: 2,
  healthyPrimaryCount: 1,
  degradedFailoverCount: 1,
  outageCount: 1,
  spofCount: 1,
  projectedLatencyDeltaMs: 420,
  projectedCostDeltaPct: -18.5,
  workloads: [
    {
      id: 'alias:fast',
      name: 'fast',
      kind: 'alias',
      status: 'healthy_primary',
      critical: false,
      trafficWeight: 30,
      strategy: 'fastest',
      isSpof: false,
      singleVendorRisk: false,
      primaryTarget: {
        providerId: 'deepseek',
        model: 'deepseek-chat',
        vendor: 'deepseek',
        estimatedCostPer1M: 0.42,
        estimatedLatencyMs: 650,
        effectiveLatencyMs: 650,
        capabilityTierScore: 76,
      },
      selectedTarget: {
        providerId: 'deepseek',
        model: 'deepseek-chat',
        vendor: 'deepseek',
        estimatedCostPer1M: 0.42,
        estimatedLatencyMs: 650,
        effectiveLatencyMs: 650,
        capabilityTierScore: 76,
      },
      latencyDeltaMs: 0,
      costDeltaPct: 0,
      hops: [],
      remediationHint: null,
    },
    {
      id: 'alias:balanced',
      name: 'balanced',
      kind: 'alias',
      status: 'degraded_failover',
      critical: true,
      trafficWeight: 50,
      strategy: 'weighted',
      isSpof: false,
      singleVendorRisk: false,
      primaryTarget: {
        providerId: 'openai',
        model: 'gpt-4o',
        vendor: 'openai',
        estimatedCostPer1M: 4.38,
        estimatedLatencyMs: 920,
        effectiveLatencyMs: 920,
        capabilityTierScore: 88,
      },
      selectedTarget: {
        providerId: 'google',
        model: 'gemini-2.5-pro',
        vendor: 'google',
        estimatedCostPer1M: 3.12,
        estimatedLatencyMs: 1340,
        effectiveLatencyMs: 1340,
        capabilityTierScore: 89,
      },
      latencyDeltaMs: 420,
      costDeltaPct: -28.8,
      hops: [],
      remediationHint: null,
    },
    {
      id: 'alias:reasoning',
      name: 'reasoning',
      kind: 'alias',
      status: 'outage_503',
      critical: true,
      trafficWeight: 20,
      strategy: 'context_fit',
      isSpof: true,
      singleVendorRisk: true,
      primaryTarget: {
        providerId: 'openai',
        model: 'o3',
        vendor: 'openai',
        estimatedCostPer1M: 12.5,
        estimatedLatencyMs: 2400,
        effectiveLatencyMs: 2400,
        capabilityTierScore: 96,
      },
      selectedTarget: null,
      latencyDeltaMs: 0,
      costDeltaPct: 0,
      hops: [],
      remediationHint: 'Add an Anthropic or DeepSeek reasoning fallback hop for alias reasoning.',
    },
  ],
  remediationHints: [
    'Add a cross-vendor fallback model for critical workload reasoning to remove single-point-of-failure (SPOF).',
  ],
  providers: [
    {
      id: 'openai',
      label: 'OpenAI',
      vendor: 'openai',
      enabled: true,
      deniedForUse: false,
      inCooldown: false,
      simulatedDisabled: true,
      injectedLatencyMs: 0,
      models: ['gpt-4o', 'o3'],
    },
    {
      id: 'anthropic',
      label: 'Anthropic',
      vendor: 'anthropic',
      enabled: true,
      deniedForUse: false,
      inCooldown: false,
      simulatedDisabled: false,
      injectedLatencyMs: 0,
      models: ['claude-3-5-sonnet'],
    },
    {
      id: 'google',
      label: 'Google',
      vendor: 'google',
      enabled: true,
      deniedForUse: false,
      inCooldown: false,
      simulatedDisabled: false,
      injectedLatencyMs: 0,
      models: ['gemini-2.5-pro'],
    },
    {
      id: 'deepseek',
      label: 'DeepSeek',
      vendor: 'deepseek',
      enabled: true,
      deniedForUse: false,
      inCooldown: false,
      simulatedDisabled: false,
      injectedLatencyMs: 0,
      models: ['deepseek-chat'],
    },
  ],
  scenario: {
    disabledProviders: ['openai'],
    rateLimitedModels: ['gpt-4o*'],
    latencyPenaltyByProviderMs: {},
    budgetMode: 'balanced',
  },
  simulatedAt: '2026-12-27T03:55:00.000Z',
};

const SAMPLE_PARETO_RESPONSE: ParetoFrontierResponse = {
  dimensions: '3d',
  catalogVersion: '2026.12.27',
  items: [
    {
      id: 'deepseek-chat',
      providerId: 'deepseek',
      model: 'deepseek-chat',
      vendor: 'deepseek',
      family: 'deepseek-v3',
      source: 'configured',
      active: true,
      estimatedCostPer1M: 0.42,
      inputCostPer1M: 0.27,
      outputCostPer1M: 0.88,
      estimatedLatencyMs: 620,
      latencySource: 'observed',
      capabilityTierScore: 78,
      contextWindow: 128000,
      reasoningSupported: false,
      visionSupported: false,
      toolCallingSupported: true,
      paretoOptimal: true,
      dominatedBy: [],
      valueScore: 95,
    },
    {
      id: 'claude-3-5-sonnet',
      providerId: 'anthropic',
      model: 'claude-3-5-sonnet',
      vendor: 'anthropic',
      family: 'claude-3.5',
      source: 'configured',
      active: true,
      estimatedCostPer1M: 6.0,
      inputCostPer1M: 3.0,
      outputCostPer1M: 15.0,
      estimatedLatencyMs: 1120,
      latencySource: 'observed',
      capabilityTierScore: 93,
      contextWindow: 200000,
      reasoningSupported: true,
      visionSupported: true,
      toolCallingSupported: true,
      paretoOptimal: true,
      dominatedBy: [],
      valueScore: 86,
    },
    {
      id: 'legacy-heavy-model',
      providerId: 'openai',
      model: 'legacy-heavy-model',
      vendor: 'openai',
      family: 'gpt-legacy',
      source: 'bundled',
      active: false,
      estimatedCostPer1M: 9.5,
      inputCostPer1M: 8.0,
      outputCostPer1M: 14.0,
      estimatedLatencyMs: 1850,
      latencySource: 'heuristic',
      capabilityTierScore: 72,
      contextWindow: 64000,
      reasoningSupported: false,
      visionSupported: false,
      toolCallingSupported: true,
      paretoOptimal: false,
      dominatedBy: ['deepseek-chat', 'claude-3-5-sonnet'],
      valueScore: 41,
    },
  ],
  optimalCount: 2,
  dominatedCount: 1,
  totalCount: 3,
  availableProviders: [
    { id: 'deepseek', label: 'DeepSeek', vendor: 'deepseek', enabled: true },
    { id: 'anthropic', label: 'Anthropic', vendor: 'anthropic', enabled: true },
    { id: 'openai', label: 'OpenAI', vendor: 'openai', enabled: true },
  ],
  generatedAt: '2026-12-27T03:56:00.000Z',
};

describe('complianceAndChaosTypes pure helpers', () => {
  it('parses raw and wrapped compliance JSON bundles cleanly', () => {
    const raw = parseComplianceVerifyJson(
      JSON.stringify({ chainHeadSha256: SAMPLE_HEAD_SHA, records: [] }),
    );
    expect(raw.ok).toBe(true);
    if (raw.ok) {
      expect(raw.payload.chainHeadSha256).toBe(SAMPLE_HEAD_SHA);
    }

    const wrapped = parseComplianceVerifyJson(
      JSON.stringify({ bundle: { chainHeadSha256: SAMPLE_HEAD_SHA, records: [] } }),
    );
    expect(wrapped.ok).toBe(true);
    if (wrapped.ok) {
      expect(wrapped.payload.bundle?.chainHeadSha256).toBe(SAMPLE_HEAD_SHA);
    }

    expect(parseComplianceVerifyJson('').ok).toBe(false);
    expect(parseComplianceVerifyJson('[]').ok).toBe(false);
    expect(parseComplianceVerifyJson('{bad json').ok).toBe(false);
  });

  it('parses rate-limited model lists and formats metrics deterministically', () => {
    expect(parseRateLimitedModelsInput('gpt-4o*, claude-3-5-sonnet\ngpt-4o*; o3')).toEqual([
      'gpt-4o*',
      'claude-3-5-sonnet',
      'o3',
    ]);
    expect(shortenSha256(SAMPLE_HEAD_SHA)).toBe('a1b2c3d4e5f6…6d7e8f90');
    expect(formatSignedLatencyDeltaMs(420)).toBe('+420ms');
    expect(formatSignedLatencyDeltaMs(-1500)).toBe('-1.50s');
    expect(formatSignedPct(-18.5)).toBe('-18.5%');
    expect(resilienceScoreTone(85)).toBe('good');
    expect(resilienceScoreTone(62)).toBe('warn');
    expect(resilienceScoreTone(30)).toBe('bad');
  });

  it('computes Pareto SVG geometry with sorted frontier polyline', () => {
    const geo = computeParetoChartGeometry(SAMPLE_PARETO_RESPONSE.items, '3d');
    expect(geo.points).toHaveLength(3);
    expect(geo.frontierPolyline.split(' ')).toHaveLength(2);
    const emptyGeo = computeParetoChartGeometry([], '2d');
    expect(emptyGeo.points).toHaveLength(0);
    expect(emptyGeo.frontierPolyline).toBe('');
  });
});

describe('ComplianceEvidenceExportModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setLanguage('en');
    useAuthStore.setState({
      token: 'test-token',
      refreshToken: 'test-refresh',
      user: { id: 1, username: 'admin', role: 'admin' },
      _hasHydrated: true,
      profileError: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('generates compliance bundle with 4 pillar counts, chainHeadSha256 badge, copy & download', async () => {
    mockedApi.generateComplianceExport.mockResolvedValueOnce(
      SAMPLE_GENERATE_RESPONSE,
    );

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:compliance-test');
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {});

    render(
      <ConfigProvider>
        <ComplianceEvidenceExportModal open onClose={vi.fn()} />
      </ConfigProvider>,
    );

    // Select ISO-27001 and 90d range
    fireEvent.click(screen.getByText('ISO-27001'));
    fireEvent.click(screen.getByText('90d'));
    fireEvent.click(screen.getByTestId('compliance-generate-btn'));

    await waitFor(() => {
      expect(mockedApi.generateComplianceExport).toHaveBeenCalledWith(
        { framework: 'iso27001', days: 90, format: 'json' },
        expect.any(AbortSignal),
      );
    });

    // Verify chainHeadSha256 & 4 control pillar counts
    expect((await screen.findByTestId('compliance-chain-head-sha256')).textContent).toBe(
      SAMPLE_HEAD_SHA,
    );
    expect(
      within(screen.getByTestId('compliance-pillar-access_and_rbac')).getByText(
        '14',
      ),
    ).toBeTruthy();
    expect(
      within(
        screen.getByTestId('compliance-pillar-human_in_the_loop_approvals'),
      ).getByText('11'),
    ).toBeTruthy();
    expect(
      within(
        screen.getByTestId('compliance-pillar-high_risk_blocks_and_guardrails'),
      ).getByText('9'),
    ).toBeTruthy();
    expect(
      within(
        screen.getByTestId('compliance-pillar-change_management_and_promotions'),
      ).getByText('8'),
    ).toBeTruthy();

    // Redacted preview visible
    expect(
      screen.getByTestId('compliance-redacted-preview').textContent,
    ).toContain('[REDACTED]');

    // Copy & Download actions
    fireEvent.click(screen.getByTestId('compliance-copy-bundle-btn'));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(SAMPLE_GENERATE_RESPONSE.content);
    });
    expect(mockedMessage.success).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('compliance-download-bundle-btn'));
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);

    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
  });

  it('verifies chain integrity and renders green verified badge and red mismatch index alert', async () => {
    mockedApi.verifyComplianceBundle
      .mockResolvedValueOnce(SAMPLE_VERIFY_OK)
      .mockResolvedValueOnce(SAMPLE_VERIFY_FAIL);

    render(
      <ConfigProvider>
        <ComplianceEvidenceExportModal open canManage onClose={vi.fn()} />
      </ConfigProvider>,
    );

    fireEvent.click(screen.getByText('Verify Chain Integrity'));

    const textarea = screen.getByTestId('compliance-verify-textarea');
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify({
          chainHeadSha256: SAMPLE_HEAD_SHA,
          records: [],
        }),
      },
    });
    fireEvent.click(screen.getByTestId('compliance-verify-submit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('compliance-verify-pass')).toBeTruthy();
    });
    expect(screen.getByTestId('compliance-verify-pass').textContent).toContain(
      'Tamper-Free Verified',
    );

    // Run tampered check
    fireEvent.click(screen.getByTestId('compliance-verify-submit-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('compliance-verify-fail')).toBeTruthy();
    });
    expect(
      screen.getByTestId('compliance-mismatch-index-tag').textContent,
    ).toContain('#2');
    expect(screen.getByTestId('compliance-expected-hash').textContent).toBe(
      SAMPLE_VERIFY_FAIL.expectedHash,
    );
    expect(screen.getByTestId('compliance-actual-hash').textContent).toBe(
      SAMPLE_VERIFY_FAIL.actualHash,
    );
  });

  it('enforces ADMIN-only gate when canManage is false', () => {
    render(
      <ConfigProvider>
        <ComplianceEvidenceExportModal open canManage={false} onClose={vi.fn()} />
      </ConfigProvider>,
    );

    expect(screen.getByTestId('compliance-admin-only-alert')).toBeTruthy();
    const generateBtn = screen.getByTestId(
      'compliance-generate-btn',
    ) as HTMLButtonElement;
    expect(generateBtn.disabled).toBe(true);
  });
});

describe('FallbackChaosSimulatorPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setLanguage('en');
  });

  afterEach(() => {
    cleanup();
  });

  it('runs failover chaos simulation and renders resilience score, survival statuses, SPOF alert, and hints', async () => {
    mockedApi.runFallbackChaosSimulation.mockResolvedValueOnce(
      SAMPLE_CHAOS_RESPONSE,
    );

    render(
      <ConfigProvider>
        <FallbackChaosSimulatorPanel />
      </ConfigProvider>,
    );

    // Toggle Anthropic in addition to default OpenAI & enter rate-limited model
    fireEvent.click(screen.getByTestId('chaos-provider-checkbox-anthropic'));
    fireEvent.change(screen.getByTestId('chaos-rate-limited-input'), {
      target: { value: 'gpt-4o*, claude-3-5-sonnet' },
    });

    fireEvent.click(screen.getByTestId('chaos-run-simulation-btn'));

    await waitFor(() => {
      expect(mockedApi.runFallbackChaosSimulation).toHaveBeenCalledWith(
        expect.objectContaining({
          disabledProviders: ['openai', 'anthropic'],
          rateLimitedModels: ['gpt-4o*', 'claude-3-5-sonnet'],
          budgetMode: 'balanced',
        }),
        expect.any(AbortSignal),
      );
    });

    expect(screen.getByTestId('chaos-resilience-score').textContent).toBe('62');
    expect(screen.getByTestId('chaos-spof-alert')).toBeTruthy();
    expect(
      screen.getByTestId('chaos-workload-status-alias:fast').textContent,
    ).toContain('Healthy Primary');
    expect(
      screen.getByTestId('chaos-workload-status-alias:balanced').textContent,
    ).toContain('Degraded Failover');
    expect(
      screen.getByTestId('chaos-workload-status-alias:reasoning').textContent,
    ).toContain('Outage 503');
    expect(
      screen.getByTestId('chaos-workload-status-alias:reasoning').textContent,
    ).toContain('SPOF');
    expect(
      screen.getByTestId('chaos-remediation-hints').textContent,
    ).toContain('single-point-of-failure');
  });

  it('loads Pareto frontier tab and renders SVG scatter plot with interactive point inspector', async () => {
    mockedApi.getFallbackParetoFrontier.mockResolvedValueOnce(
      SAMPLE_PARETO_RESPONSE,
    );

    render(
      <ConfigProvider>
        <FallbackChaosSimulatorPanel compact />
      </ConfigProvider>,
    );

    fireEvent.click(screen.getByText('Pareto Frontier'));

    await waitFor(() => {
      expect(mockedApi.getFallbackParetoFrontier).toHaveBeenCalledWith(
        expect.objectContaining({ dimensions: '3d', includeBundled: true }),
        expect.any(AbortSignal),
      );
    });

    expect(await screen.findByTestId('pareto-scatter-svg')).toBeTruthy();
    expect(await screen.findByTestId('pareto-frontier-polyline')).toBeTruthy();
    expect(
      await screen.findByTestId('pareto-point-optimal-deepseek-chat'),
    ).toBeTruthy();

    const dominatedDot = screen.getByTestId(
      'pareto-point-dominated-legacy-heavy-model',
    );
    fireEvent.click(dominatedDot);

    expect(screen.getByTestId('pareto-model-inspector').textContent).toContain(
      'legacy-heavy-model',
    );
    expect(screen.getByTestId('pareto-model-inspector').textContent).toContain(
      'deepseek-chat',
    );
  });
});
