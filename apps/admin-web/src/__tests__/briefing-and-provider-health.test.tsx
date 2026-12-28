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
import { MemoryRouter } from 'react-router-dom';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import * as briefingApi from '../api/briefingSchedules';
import { projectsApi } from '../api/projects';
import * as providerHealthApiModule from '../api/providerHealth';
import { setLanguage } from '../i18n';
import BriefingSchedulesPage from '../pages/briefing-schedules/BriefingSchedulesPage';
import { isBasicCron5Field } from '../pages/briefing-schedules/types';
import ProviderHealthBoardPanel from '../pages/settings/ai-ops/ProviderHealthBoardPanel';
import {
  computeBudgetUsagePct,
  formatErrorRatePct,
  formatExhaustionEta,
  formatMicroUsd,
} from '../pages/settings/ai-ops/providerHealthTypes';
import { useAuthStore } from '../store/auth';
import { message } from '../utils/toast';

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

vi.mock('../api/briefingSchedules', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../api/briefingSchedules')>();
  return {
    ...actual,
    listBriefingSchedules: vi.fn(),
    createBriefingSchedule: vi.fn(),
    updateBriefingSchedule: vi.fn(),
    deleteBriefingSchedule: vi.fn(),
    previewBriefingSchedule: vi.fn(),
    runBriefingScheduleNow: vi.fn(),
  };
});

vi.mock('../api/providerHealth', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../api/providerHealth')>();
  return {
    ...actual,
    getProviderHealthBoard: vi.fn(),
    getProviderQuotaBurn: vi.fn(),
    updateProviderCircuit: vi.fn(),
  };
});

vi.mock('../api/projects', () => ({
  projectsApi: {
    list: vi.fn(),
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

const mockedBriefingApi = vi.mocked(briefingApi, true);
const mockedProviderApi = vi.mocked(providerHealthApiModule, true);
const mockedProjectsList = vi.mocked(projectsApi.list);
const mockedMessage = vi.mocked(message, true);

const SAMPLE_SCHEDULES: briefingApi.BriefingScheduleView[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Morning Ops Digest',
    digestKind: 'ops_briefing',
    enabled: true,
    cronExpr: '0 9 * * *',
    timezone: 'Asia/Shanghai',
    windowHours: 24,
    projectId: null,
    deliveryChannel: 'inbox',
    deliveryTarget: 'admins',
    deliveryTargetMasked: false,
    onlyIfAnomalies: true,
    lastRunAt: '2026-12-26T01:00:00.000Z',
    lastStatus: 'skipped_quiet',
    lastSummary: 'No anomalies detected in last 24h',
    createdBy: 1,
    createdAt: '2026-12-20T01:00:00.000Z',
    updatedAt: '2026-12-26T01:00:00.000Z',
    nextRunAt: '2026-12-27T01:00:00.000Z',
    nextRunsPreview: [
      '2026-12-27T01:00:00.000Z',
      '2026-12-28T01:00:00.000Z',
    ],
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Cost Spike Watch',
    digestKind: 'cost_anomaly',
    enabled: true,
    cronExpr: '0 8,20 * * *',
    timezone: 'UTC',
    windowHours: 24,
    projectId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    deliveryChannel: 'webhook',
    deliveryTarget: 'https://hooks.example.com/***',
    deliveryTargetMasked: true,
    onlyIfAnomalies: false,
    lastRunAt: '2026-12-26T08:00:00.000Z',
    lastStatus: 'sent',
    lastSummary: 'Sent cost anomaly digest (2 models flagged)',
    createdBy: 1,
    createdAt: '2026-12-20T01:00:00.000Z',
    updatedAt: '2026-12-26T08:00:00.000Z',
    nextRunAt: '2026-12-26T20:00:00.000Z',
    nextRunsPreview: ['2026-12-26T20:00:00.000Z'],
  },
];

const SAMPLE_PREVIEW: briefingApi.BriefingDigestPreviewResponse = {
  scheduleId: SAMPLE_SCHEDULES[0].id,
  digestKind: 'ops_briefing',
  windowHours: 24,
  hasAnomalies: false,
  wouldSkipQuiet: true,
  headline: 'All platform checks green across 24h',
  markdown:
    '## Platform Ops Digest\n\n- Executions passed: **99.2%**\n- Pending approvals: `0`\n\n| Metric | Value |\n| --- | --- |\n| Pass Rate | 99.2% |',
  metrics: {
    executionsTotal: 120,
    pendingApprovals: 0,
    anomalyReasons: [],
    degradedSections: [],
  },
  generatedAt: '2026-12-26T10:00:00.000Z',
};

const SAMPLE_HEALTH_BOARD: providerHealthApiModule.ProviderHealthBoardResponse =
  {
    totalProviders: 2,
    healthyCount: 1,
    degradedCount: 0,
    criticalCount: 1,
    openCircuitCount: 1,
    generatedAt: '2026-12-26T10:15:00.000Z',
    providers: [
      {
        providerId: 'openai-prod',
        providerName: 'OpenAI Production',
        baseUrlHost: 'api.openai.internal:443',
        circuitState: 'closed',
        activeKeys: 4,
        cooledDownKeys: 0,
        disabledKeys: 1,
        errorRate5m: 0.012,
        errorRate1h: 0.025,
        p50TtftMs: 380,
        p95TtftMs: 1120,
        avgTps: 72.4,
        spendTodayMicroUsd: 18_500_000,
        dailyBudgetMicroUsd: 50_000_000,
        projectedExhaustionHours: 14.5,
        statusLevel: 'healthy',
      },
      {
        providerId: 'anthropic-edge',
        providerName: 'Anthropic Edge Pool',
        baseUrlHost: 'gateway.anthropic.example.net',
        circuitState: 'open',
        activeKeys: 0,
        cooledDownKeys: 2,
        disabledKeys: 0,
        errorRate5m: 0.42,
        errorRate1h: 0.28,
        p50TtftMs: 920,
        p95TtftMs: 2850,
        avgTps: 31.2,
        spendTodayMicroUsd: 46_000_000,
        dailyBudgetMicroUsd: 50_000_000,
        projectedExhaustionHours: 1.5,
        statusLevel: 'critical',
      },
    ],
  };

const SAMPLE_QUOTA_BURN: providerHealthApiModule.QuotaBurnBoardResponse = {
  windowHours: 24,
  generatedAt: '2026-12-26T10:15:00.000Z',
  totalHourlyBurnMicroUsd: 4_250_000,
  totalHourlyTokens: 480_000,
  spikeAlertCount: 1,
  providers: [
    {
      providerId: 'openai-prod',
      providerName: 'OpenAI Production',
      baseUrlHost: 'api.openai.internal:443',
      windowHours: 24,
      windowSpendMicroUsd: 18_500_000,
      windowTokens: 220_000,
      windowCalls: 410,
      unpricedCalls: 0,
      hourlyBurnMicroUsd: 1_250_000,
      hourlyTokens: 180_000,
      recentHourlyBurnMicroUsd: 1_400_000,
      baselineHourlyBurnMicroUsd: 1_200_000,
      recentHourlyTokens: 190_000,
      baselineHourlyTokens: 170_000,
      burnMultiplier: 1.17,
      isBurnSpike: false,
      spendTodayMicroUsd: 18_500_000,
      dailyBudgetMicroUsd: 50_000_000,
      spendMonthMicroUsd: 180_000_000,
      monthlyBudgetMicroUsd: 1_000_000_000,
      projectedDailyExhaustionHours: 14.5,
      projectedMonthlyExhaustionHours: 220,
      projectedExhaustionHours: 14.5,
      projectedExhaustionAt: '2026-12-27T00:45:00.000Z',
    },
    {
      providerId: 'anthropic-edge',
      providerName: 'Anthropic Edge Pool',
      baseUrlHost: 'gateway.anthropic.example.net',
      windowHours: 24,
      windowSpendMicroUsd: 46_000_000,
      windowTokens: 960_000,
      windowCalls: 820,
      unpricedCalls: 0,
      hourlyBurnMicroUsd: 3_000_000,
      hourlyTokens: 300_000,
      recentHourlyBurnMicroUsd: 9_600_000,
      baselineHourlyBurnMicroUsd: 2_800_000,
      recentHourlyTokens: 780_000,
      baselineHourlyTokens: 240_000,
      burnMultiplier: 3.43,
      isBurnSpike: true,
      spendTodayMicroUsd: 46_000_000,
      dailyBudgetMicroUsd: 50_000_000,
      spendMonthMicroUsd: 320_000_000,
      monthlyBudgetMicroUsd: 500_000_000,
      projectedDailyExhaustionHours: 1.5,
      projectedMonthlyExhaustionHours: 48,
      projectedExhaustionHours: 1.5,
      projectedExhaustionAt: '2026-12-26T11:45:00.000Z',
    },
  ],
  alerts: [
    {
      providerId: 'anthropic-edge',
      providerName: 'Anthropic Edge Pool',
      severity: 'critical',
      burnMultiplier: 3.43,
      recentHourlyBurnMicroUsd: 9_600_000,
      baselineHourlyBurnMicroUsd: 2_800_000,
      recentHourlyTokens: 780_000,
      baselineHourlyTokens: 240_000,
      projectedExhaustionHours: 1.5,
      message: 'Hourly spend surged 3.43x above rolling baseline',
    },
  ],
};

function setRole(role: 'admin' | 'user') {
  useAuthStore.setState({
    token: 'test-token',
    user: { id: 1, username: role, role },
  });
}

function renderWithProviders(node: React.ReactNode) {
  return render(
    <ConfigProvider>
      <MemoryRouter>{node}</MemoryRouter>
    </ConfigProvider>,
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  await setLanguage('en');
  setRole('admin');
  mockedProjectsList.mockResolvedValue([
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      name: 'Core Platform',
      description: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      myRole: 'admin',
    },
  ]);
  mockedBriefingApi.listBriefingSchedules.mockResolvedValue({
    items: SAMPLE_SCHEDULES,
    total: SAMPLE_SCHEDULES.length,
  });
  mockedBriefingApi.previewBriefingSchedule.mockResolvedValue(SAMPLE_PREVIEW);
  mockedBriefingApi.runBriefingScheduleNow.mockResolvedValue({
    scheduleId: SAMPLE_SCHEDULES[0].id,
    digestKind: 'ops_briefing',
    windowHours: 24,
    deliveryChannel: 'inbox',
    deliveryTarget: 'admins',
    status: 'skipped_quiet',
    delivered: false,
    hasAnomalies: false,
    reason: 'NO_ANOMALIES',
    headline: 'All green',
    markdown: '# All green',
    metrics: {},
    executedAt: '2026-12-26T10:20:00.000Z',
    error: null,
  });
  mockedBriefingApi.createBriefingSchedule.mockResolvedValue(
    SAMPLE_SCHEDULES[0],
  );
  mockedProviderApi.getProviderHealthBoard.mockResolvedValue(
    SAMPLE_HEALTH_BOARD,
  );
  mockedProviderApi.getProviderQuotaBurn.mockResolvedValue(SAMPLE_QUOTA_BURN);
  mockedProviderApi.updateProviderCircuit.mockResolvedValue({
    providerId: 'openai-prod',
    action: 'trip',
    previousState: 'closed',
    circuitState: 'open',
    reason: 'Upstream 5xx spike',
    ttlSeconds: 300,
    expiresAt: '2026-12-26T10:20:00.000Z',
    affectedKeys: 4,
    updatedAt: '2026-12-26T10:15:00.000Z',
  });
});

afterEach(() => {
  cleanup();
});

describe('BriefingSchedulesPage', () => {
  it('renders schedule list with quiet badge, filters by digest kind, previews markdown, and triggers run-now', async () => {
    renderWithProviders(<BriefingSchedulesPage />);

    await waitFor(() => {
      expect(screen.getByText('Morning Ops Digest')).toBeTruthy();
      expect(screen.getByText('Cost Spike Watch')).toBeTruthy();
    });

    // Quiet badge on onlyIfAnomalies schedule
    expect(
      screen.getByTestId(`briefing-quiet-badge-${SAMPLE_SCHEDULES[0].id}`),
    ).toBeTruthy();
    expect(
      screen.queryByTestId(`briefing-quiet-badge-${SAMPLE_SCHEDULES[1].id}`),
    ).toBeNull();

    // 4-digest-kind filter triggers server re-query with digestKind
    const digestFilter = screen.getByTestId('briefing-digest-filter');
    fireEvent.click(within(digestFilter).getByText('Cost Anomaly'));
    await waitFor(() => {
      expect(mockedBriefingApi.listBriefingSchedules).toHaveBeenLastCalledWith(
        expect.objectContaining({ digestKind: 'cost_anomaly' }),
        expect.any(AbortSignal),
      );
    });

    // 1-click Dry-Run Preview opens drawer & renders Markdown safely
    fireEvent.click(
      screen.getByTestId(`briefing-preview-btn-${SAMPLE_SCHEDULES[0].id}`),
    );
    await waitFor(() => {
      expect(mockedBriefingApi.previewBriefingSchedule).toHaveBeenCalledWith(
        SAMPLE_SCHEDULES[0].id,
        expect.any(AbortSignal),
      );
      expect(screen.getByTestId('briefing-preview-quiet-alert')).toBeTruthy();
      expect(
        screen.getByTestId('briefing-preview-markdown-body').textContent,
      ).toContain('Platform Ops Digest');
    });

    // 1-click Run Now invokes API & shows skipped_quiet toast
    fireEvent.click(
      screen.getByTestId(`briefing-run-now-btn-${SAMPLE_SCHEDULES[0].id}`),
    );
    await waitFor(() => {
      expect(mockedBriefingApi.runBriefingScheduleNow).toHaveBeenCalledWith(
        SAMPLE_SCHEDULES[0].id,
      );
      expect(mockedMessage.info).toHaveBeenCalled();
    });
  });

  it('supports Cron quick presets in Create modal and submits new schedule', async () => {
    renderWithProviders(<BriefingSchedulesPage />);

    await waitFor(() => {
      expect(screen.getByTestId('briefing-create-btn')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('briefing-create-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('briefing-form-name')).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId('briefing-form-name'), {
      target: { value: 'Shift Handoff Digest' },
    });
    fireEvent.click(screen.getByTestId('cron-preset-shift_08_20'));
    expect(
      (screen.getByTestId('briefing-form-cron') as HTMLInputElement).value,
    ).toBe('0 8,20 * * *');

    fireEvent.click(screen.getByTestId('cron-preset-weekly_mon_09'));
    expect(
      (screen.getByTestId('briefing-form-cron') as HTMLInputElement).value,
    ).toBe('0 9 * * 1');

    const okBtn = screen.getByRole('button', { name: 'Create Schedule' });
    fireEvent.click(okBtn);

    await waitFor(() => {
      expect(mockedBriefingApi.createBriefingSchedule).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Shift Handoff Digest',
          cronExpr: '0 9 * * 1',
          digestKind: 'ops_briefing',
          deliveryChannel: 'inbox',
          deliveryTarget: 'admins',
        }),
      );
    });
  });

  it('hides admin mutation buttons for non-admin users while keeping dry-run preview', async () => {
    setRole('user');
    renderWithProviders(<BriefingSchedulesPage />);

    await waitFor(() => {
      expect(screen.getByText('Morning Ops Digest')).toBeTruthy();
    });

    expect(screen.queryByTestId('briefing-create-btn')).toBeNull();
    expect(
      screen.queryByTestId(`briefing-run-now-btn-${SAMPLE_SCHEDULES[0].id}`),
    ).toBeNull();
    expect(
      screen.getByTestId(`briefing-preview-btn-${SAMPLE_SCHEDULES[0].id}`),
    ).toBeTruthy();
  });
});

describe('ProviderHealthBoardPanel', () => {
  it('renders KPI rollups, LiveStatusPulse cards, burn-spike alerts, and Screenshot-Safe Blur toggle', async () => {
    renderWithProviders(<ProviderHealthBoardPanel />);

    await waitFor(() => {
      expect(screen.getByText('OpenAI Production')).toBeTruthy();
      expect(
        within(
          screen.getByTestId('provider-health-card-anthropic-edge'),
        ).getByText('Anthropic Edge Pool'),
      ).toBeTruthy();
    });

    // KPI rollups
    expect(screen.getByTestId('ph-kpi-total').textContent).toContain('2');
    expect(screen.getByTestId('ph-kpi-healthy').textContent).toContain('1');
    expect(screen.getByTestId('ph-kpi-critical').textContent).toContain('1');
    expect(screen.getByTestId('ph-kpi-open-circuits').textContent).toContain(
      '1',
    );

    // LiveStatusPulse and circuit pills
    expect(screen.getByTestId('provider-pulse-openai-prod')).toBeTruthy();
    expect(
      screen.getByTestId('circuit-pill-anthropic-edge').textContent,
    ).toContain('Open');

    // Telemetry & Burn-Spike alerts
    expect(screen.getByTestId('provider-burn-alerts-section').textContent).toContain(
      '3.43x',
    );
    expect(screen.getByTestId('provider-burn-alerts-section').textContent).toContain(
      'Hourly spend surged 3.43x above rolling baseline',
    );

    // Screenshot-Safe Blur toggle blurs hostnames
    const hostEl = screen.getByTestId('provider-host-openai-prod');
    expect(hostEl.getAttribute('data-blurred')).toBe('false');
    expect(hostEl.style.filter).toBe('none');

    fireEvent.click(screen.getByTestId('provider-health-blur-toggle'));
    expect(hostEl.getAttribute('data-blurred')).toBe('true');
    expect(hostEl.style.filter).toBe('blur(5px)');

    // Window change re-fetches quota-burn
    const windowSeg = screen.getByTestId('provider-health-window-selector');
    fireEvent.click(within(windowSeg).getByText('72h'));
    await waitFor(() => {
      expect(mockedProviderApi.getProviderQuotaBurn).toHaveBeenLastCalledWith(
        72,
        expect.any(AbortSignal),
      );
    });
  });

  it('executes Admin 1-click Trip circuit action with reason and TTL', async () => {
    renderWithProviders(<ProviderHealthBoardPanel />);

    await waitFor(() => {
      expect(
        screen.getByTestId('circuit-action-trip-openai-prod'),
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('circuit-action-trip-openai-prod'));

    await waitFor(() => {
      expect(screen.getByTestId('circuit-modal-reason-input')).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId('circuit-modal-reason-input'), {
      target: { value: 'Upstream 5xx spike' },
    });

    const modal = screen.getByTestId('provider-circuit-action-modal');
    const confirmBtn = within(modal).getByRole('button', { name: 'Trip' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockedProviderApi.updateProviderCircuit).toHaveBeenCalledWith(
        'openai-prod',
        {
          action: 'trip',
          reason: 'Upstream 5xx spike',
          ttlSeconds: 300,
        },
      );
      expect(mockedMessage.success).toHaveBeenCalled();
    });
  });

  it('hides Admin circuit controls for non-admin users', async () => {
    setRole('user');
    renderWithProviders(<ProviderHealthBoardPanel />);

    await waitFor(() => {
      expect(screen.getByText('OpenAI Production')).toBeTruthy();
    });

    expect(
      screen.queryByTestId('circuit-action-trip-openai-prod'),
    ).toBeNull();
    expect(
      screen.queryByTestId('circuit-action-reset-anthropic-edge'),
    ).toBeNull();
  });
});

describe('Pure formatters and validators', () => {
  it('validates 5-field numeric cron expressions', () => {
    expect(isBasicCron5Field('0 9 * * *')).toBe(true);
    expect(isBasicCron5Field('0 8,20 * * 1-5')).toBe(true);
    expect(isBasicCron5Field('@daily')).toBe(false);
    expect(isBasicCron5Field('0 9 * *')).toBe(false);
  });

  it('formats micro-USD, error rates, budget usage, and exhaustion ETA accurately', () => {
    const bi = (_zh: string, en: string) => en;
    expect(formatMicroUsd(0)).toBe('$0.00');
    expect(formatMicroUsd(1_250_000)).toBe('$1.25');
    expect(formatMicroUsd(4_200)).toBe('$0.0042');
    expect(formatErrorRatePct(0.125)).toBe('12.5%');
    expect(computeBudgetUsagePct(25_000_000, 50_000_000)).toBe(50);
    expect(computeBudgetUsagePct(25_000_000, null)).toBeNull();
    expect(formatExhaustionEta(0.5, bi)).toBe('~30m');
    expect(formatExhaustionEta(14.5, bi)).toBe('~14.5h');
    expect(formatExhaustionEta(72, bi)).toBe('~3.0d');
    expect(formatExhaustionEta(null, bi)).toBe('No ETA');
  });
});
