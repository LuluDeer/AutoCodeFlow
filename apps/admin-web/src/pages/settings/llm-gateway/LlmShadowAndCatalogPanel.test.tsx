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

import * as shadowCatalogApi from '../../../api/llmShadowCatalog';
import { setLanguage } from '../../../i18n';
import { useAuthStore } from '../../../store/auth';
import { message } from '../../../utils/toast';
import LlmShadowAndCatalogPanel from './LlmShadowAndCatalogPanel';
import {
  computeDailyBudgetUsagePct,
  computeLatencyDelta,
  computeProjectedMonthlyCostDeltaMicroUsd,
  computeSampleIsoForOffPeakWindow,
  formatMicroUsd,
  isDailyBudgetExhausted,
  normalizeSyncDiffRows,
  type BundledCatalogResponse,
  type CatalogSyncResponse,
  type LlmShadowReportResponse,
  type LlmShadowRuleView,
  type TariffPreviewResponse,
} from './llmShadowCatalogTypes';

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

vi.mock('../../../api/llmShadowCatalog', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../api/llmShadowCatalog')>();
  return {
    ...actual,
    listShadowRules: vi.fn(),
    createShadowRule: vi.fn(),
    updateShadowRule: vi.fn(),
    deleteShadowRule: vi.fn(),
    getShadowReports: vi.fn(),
    recordShadowSample: vi.fn(),
    getBundledCatalog: vi.fn(),
    runCatalogSync: vi.fn(),
    previewTariff: vi.fn(),
    getMyGatewayLimits: vi.fn(),
  };
});

vi.mock('../../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const mockedApi = vi.mocked(shadowCatalogApi, true);
const mockedMessage = vi.mocked(message, true);

const SAMPLE_RULES: LlmShadowRuleView[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'DeepSeek V3 vs Balanced',
    sourceAlias: 'balanced',
    shadowTargetModel: 'deepseek-chat',
    sampleRatePct: 20,
    maxDailyCostMicroUsd: 5_000_000,
    spentTodayMicroUsd: 1_250_000,
    spentDayKey: '2026-12-27',
    enabled: true,
    expiresAt: '2027-01-03T00:00:00.000Z',
    createdBy: 1,
    createdAt: '2026-12-20T08:00:00.000Z',
    updatedAt: '2026-12-27T01:00:00.000Z',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Claude 4 Reasoning Eval',
    sourceAlias: 'reasoning',
    shadowTargetModel: 'claude-sonnet-4-6',
    sampleRatePct: 10,
    maxDailyCostMicroUsd: 2_000_000,
    spentTodayMicroUsd: 2_000_000,
    spentDayKey: '2026-12-27',
    enabled: false,
    expiresAt: null,
    createdBy: 1,
    createdAt: '2026-12-21T08:00:00.000Z',
    updatedAt: '2026-12-27T02:00:00.000Z',
  },
];

const SAMPLE_REPORT: LlmShadowReportResponse = {
  windowHours: 24,
  generatedAt: '2026-12-27T02:45:00.000Z',
  rulesSummary: [
    {
      ruleId: SAMPLE_RULES[0].id,
      name: SAMPLE_RULES[0].name,
      sourceAlias: SAMPLE_RULES[0].sourceAlias,
      shadowTargetModel: SAMPLE_RULES[0].shadowTargetModel,
      enabled: true,
      sampleRatePct: 20,
      maxDailyCostMicroUsd: 5_000_000,
      spentTodayMicroUsd: 1_250_000,
      expiresAt: SAMPLE_RULES[0].expiresAt,
      sampleCount: 140,
      primaryP50Ms: 620,
      primaryP95Ms: 1480,
      shadowP50Ms: 490,
      shadowP95Ms: 1210,
      estimatedSavingsPct: 45.5,
      primaryTotalCostMicroUsd: 4_000_000,
      shadowTotalCostMicroUsd: 2_180_000,
      schemaPassRatePct: 99.3,
      finishParityPct: 97.1,
      errorRatePct: 0.7,
      recentSamples: [
        {
          id: 'aaaa1111-1111-4111-8111-111111111111',
          ruleId: SAMPLE_RULES[0].id,
          primaryModel: 'gpt-4o',
          shadowModel: 'deepseek-chat',
          primaryLatencyMs: 640,
          shadowLatencyMs: 470,
          primaryCostMicroUsd: 30_000,
          shadowCostMicroUsd: 14_000,
          finishReasonMatch: true,
          schemaValid: true,
          maskedDiffPreview: 'length_delta=-12; email=[REDACTED]',
          status: 'ok',
          createdAt: '2026-12-27T02:40:00.000Z',
        },
      ],
    },
  ],
};

const SAMPLE_BUNDLED_CATALOG: BundledCatalogResponse = {
  catalogVersion: '2026.12.1',
  models: [
    {
      modelPattern: 'deepseek-reasoner',
      family: 'deepseek-r1',
      vendor: 'deepseek',
      contextWindow: 128_000,
      maxOutputTokens: 32_000,
      visionSupported: false,
      toolCallingSupported: true,
      reasoningSupported: true,
      promptCacheSupported: true,
      effortLevels: ['medium', 'high'],
      defaultInputMicroUsdPer1M: 550_000,
      defaultOutputMicroUsdPer1M: 2_190_000,
      defaultCacheReadMicroUsdPer1M: 140_000,
    },
    {
      modelPattern: 'claude-sonnet-4*',
      family: 'claude-4',
      vendor: 'anthropic',
      contextWindow: 200_000,
      maxOutputTokens: 16_000,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: true,
      promptCacheSupported: true,
      effortLevels: ['low', 'medium', 'high', 'max'],
      defaultInputMicroUsdPer1M: 3_000_000,
      defaultOutputMicroUsdPer1M: 15_000_000,
      defaultCacheReadMicroUsdPer1M: 300_000,
    },
  ],
  offPeakTemplates: [
    {
      name: 'DeepSeek Off-Peak Night',
      modelPattern: 'deepseek-*',
      timezone: 'UTC',
      startTime: '16:30',
      endTime: '00:30',
      multiplier: 0.5,
    },
    {
      name: 'CN Late-Night Batch',
      modelPattern: '*',
      timezone: 'Asia/Shanghai',
      startTime: '00:30',
      endTime: '08:30',
      multiplier: 0.25,
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    },
  ],
  activeOffPeakNow: {
    evaluatedAt: '2026-12-27T02:45:00.000Z',
    activeTemplates: [
      {
        name: 'CN Late-Night Batch',
        modelPattern: '*',
        timezone: 'Asia/Shanghai',
        startTime: '00:30',
        endTime: '08:30',
        multiplier: 0.25,
        discountPercent: 75,
        evaluatedLocalTime: '02:45 (Asia/Shanghai)',
      },
    ],
  },
};

const SAMPLE_SYNC_DRY_RUN: CatalogSyncResponse = {
  dryRun: true,
  catalogVersion: '2026.12.1',
  overwriteUnlockedOnly: true,
  added: [
    {
      capabilityKey: 'anthropic/claude-sonnet-4-6',
      providerId: 'anthropic',
      model: 'claude-sonnet-4-6',
      matchedPattern: 'claude-sonnet-4*',
      family: 'claude-4',
      vendor: 'anthropic',
      before: null,
      after: {
        contextWindow: 200_000,
        maxOutputTokens: 16_000,
        visionSupported: true,
        toolCallingSupported: true,
        reasoningSupported: true,
        promptCacheSupported: true,
        effortLevels: ['low', 'medium', 'high', 'max'],
        lockedByAdmin: false,
      },
      changedFields: ['contextWindow', 'maxOutputTokens', 'reasoningSupported'],
      defaultInputMicroUsdPer1M: 3_000_000,
      defaultOutputMicroUsdPer1M: 15_000_000,
      hasConfiguredPrice: false,
    },
  ],
  updated: [
    {
      capabilityKey: 'deepseek/deepseek-reasoner',
      providerId: 'deepseek',
      model: 'deepseek-reasoner',
      matchedPattern: 'deepseek-reasoner',
      family: 'deepseek-r1',
      vendor: 'deepseek',
      before: {
        contextWindow: 64_000,
        maxOutputTokens: 8_000,
        visionSupported: false,
        toolCallingSupported: false,
        reasoningSupported: true,
        promptCacheSupported: false,
        effortLevels: ['high'],
        lockedByAdmin: false,
      },
      after: {
        contextWindow: 128_000,
        maxOutputTokens: 32_000,
        visionSupported: false,
        toolCallingSupported: true,
        reasoningSupported: true,
        promptCacheSupported: true,
        effortLevels: ['medium', 'high'],
        lockedByAdmin: false,
      },
      changedFields: ['contextWindow', 'toolCallingSupported'],
      defaultInputMicroUsdPer1M: 550_000,
      defaultOutputMicroUsdPer1M: 2_190_000,
      hasConfiguredPrice: true,
    },
  ],
  skippedLocked: [
    {
      capabilityKey: 'openai/gpt-4o-locked',
      providerId: 'openai',
      model: 'gpt-4o-locked',
      matchedPattern: 'gpt-4o*',
      reason: 'locked_by_admin',
      current: {
        contextWindow: 128_000,
        maxOutputTokens: 16_000,
        visionSupported: true,
        toolCallingSupported: true,
        reasoningSupported: false,
        promptCacheSupported: true,
        effortLevels: [],
        lockedByAdmin: true,
      },
      proposed: {
        contextWindow: 128_000,
        maxOutputTokens: 16_000,
        visionSupported: true,
        toolCallingSupported: true,
        reasoningSupported: false,
        promptCacheSupported: true,
        effortLevels: [],
        lockedByAdmin: false,
      },
    },
  ],
  unmatchedModels: [
    {
      capabilityKey: 'internal/legacy-v1-deprecated',
      providerId: 'internal',
      model: 'legacy-v1-deprecated',
      reason: 'no_bundled_pattern_match',
    },
  ],
  unchangedCount: 4,
  syncedAt: '2026-12-27T02:46:00.000Z',
};

const SAMPLE_TARIFF_LIVE: TariffPreviewResponse = {
  modelId: 'deepseek-reasoner',
  matchedPattern: 'deepseek-reasoner',
  pricingSource: 'bundled_catalog',
  pricingRates: {
    inputMicroUsdPer1M: 550_000,
    outputMicroUsdPer1M: 2_190_000,
    cacheReadMicroUsdPer1M: 140_000,
  },
  tokens: {
    inputTokens: 1_000_000,
    uncachedInputTokens: 1_000_000,
    cachedInputTokens: 0,
    outputTokens: 200_000,
  },
  offPeak: {
    isOffPeak: false,
    multiplier: 1.0,
    discountPercent: 0,
    evaluatedAt: '2026-12-27T10:00:00.000Z',
    evaluatedLocalTime: '10:00 (UTC)',
    matchedWindow: null,
    matchedWindows: [],
  },
  baseCost: {
    inputMicroUsd: 550_000,
    outputMicroUsd: 438_000,
    totalMicroUsd: 988_000,
    totalUsd: 0.988,
    cacheSavingsMicroUsd: 0,
  },
  discountedCost: {
    inputMicroUsd: 550_000,
    outputMicroUsd: 438_000,
    totalMicroUsd: 988_000,
    totalUsd: 0.988,
    offPeakSavingsMicroUsd: 0,
    totalSavingsMicroUsd: 0,
  },
};

const SAMPLE_TARIFF_OFFPEAK: TariffPreviewResponse = {
  ...SAMPLE_TARIFF_LIVE,
  offPeak: {
    isOffPeak: true,
    multiplier: 0.5,
    discountPercent: 50,
    evaluatedAt: '2026-12-27T17:00:00.000Z',
    evaluatedLocalTime: '17:00 (UTC)',
    matchedWindow: SAMPLE_BUNDLED_CATALOG.offPeakTemplates[0],
    matchedWindows: [SAMPLE_BUNDLED_CATALOG.offPeakTemplates[0]],
  },
  discountedCost: {
    inputMicroUsd: 275_000,
    outputMicroUsd: 219_000,
    totalMicroUsd: 494_000,
    totalUsd: 0.494,
    offPeakSavingsMicroUsd: 494_000,
    totalSavingsMicroUsd: 494_000,
  },
};

function renderPanel(props?: {
  compact?: boolean;
  defaultSection?: 'shadow' | 'catalog';
}) {
  return render(
    <ConfigProvider>
      <LlmShadowAndCatalogPanel {...props} />
    </ConfigProvider>,
  );
}

describe('llmShadowCatalogTypes pure helpers', () => {
  it('computes latency deltas and 30-day cost projections accurately', () => {
    expect(computeLatencyDelta(620, 490)).toEqual({
      deltaMs: -130,
      label: '-130ms',
      direction: 'faster',
    });
    expect(computeLatencyDelta(500, 1750)).toEqual({
      deltaMs: 1250,
      label: '+1.25s',
      direction: 'slower',
    });
    expect(computeLatencyDelta(0, 0).direction).toBe('none');

    // 24h delta of -$1.82 -> 30d delta of -$54.60
    expect(
      computeProjectedMonthlyCostDeltaMicroUsd(4_000_000, 2_180_000, 24),
    ).toBe(-54_600_000);
    expect(formatMicroUsd(-54_600_000)).toBe('-$54.60');
  });

  it('evaluates daily budget usage & exhaustion', () => {
    expect(computeDailyBudgetUsagePct(1_250_000, 5_000_000)).toBe(25);
    expect(computeDailyBudgetUsagePct(6_000_000, 5_000_000)).toBe(100);
    expect(
      isDailyBudgetExhausted({
        maxDailyCostMicroUsd: 2_000_000,
        spentTodayMicroUsd: 2_000_000,
      }),
    ).toBe(true);
    expect(
      isDailyBudgetExhausted({
        maxDailyCostMicroUsd: 0,
        spentTodayMicroUsd: 100,
      }),
    ).toBe(false);
  });

  it('computes valid sample ISO timestamp inside off-peak & overnight windows', () => {
    const isoUtc = computeSampleIsoForOffPeakWindow(
      {
        timezone: 'UTC',
        startTime: '16:30',
        endTime: '00:30',
        multiplier: 0.5,
      },
      new Date('2026-12-27T10:00:00.000Z'),
    );
    const parsed = new Date(isoUtc);
    expect(Number.isNaN(parsed.getTime())).toBe(false);
    expect(parsed.getUTCHours()).toBe(17);
    expect(parsed.getUTCMinutes()).toBe(0);

    const isoShanghai = computeSampleIsoForOffPeakWindow(
      {
        timezone: 'Asia/Shanghai',
        startTime: '00:30',
        endTime: '08:30',
        multiplier: 0.25,
      },
      new Date('2026-12-27T10:00:00.000Z'),
    );
    const shanghaiHour = Number(
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Shanghai',
        hour12: false,
        hour: '2-digit',
      }).format(new Date(isoShanghai)),
    );
    expect(shanghaiHour).toBe(1);
  });

  it('normalizes catalog sync diff rows across all four categories', () => {
    const rows = normalizeSyncDiffRows(SAMPLE_SYNC_DRY_RUN);
    expect(rows.map((r) => r.kind)).toEqual([
      'added',
      'updated',
      'skipped_locked',
      'unmatched',
    ]);
  });
});

describe('LlmShadowAndCatalogPanel', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await setLanguage('en');
    useAuthStore.setState({
      user: {
        id: 1,
        username: 'admin',
        role: 'admin',
        email: 'admin@example.com',
      } as never,
    });

    mockedApi.listShadowRules.mockResolvedValue({
      items: SAMPLE_RULES,
      total: SAMPLE_RULES.length,
    });
    mockedApi.getShadowReports.mockResolvedValue(SAMPLE_REPORT);
    mockedApi.createShadowRule.mockResolvedValue(SAMPLE_RULES[0]);
    mockedApi.updateShadowRule.mockResolvedValue({
      ...SAMPLE_RULES[0],
      enabled: false,
    });
    mockedApi.deleteShadowRule.mockResolvedValue({
      deleted: true,
      id: SAMPLE_RULES[0].id,
    });
    mockedApi.getBundledCatalog.mockResolvedValue(SAMPLE_BUNDLED_CATALOG);
    mockedApi.runCatalogSync.mockResolvedValue(SAMPLE_SYNC_DRY_RUN);
    mockedApi.previewTariff.mockResolvedValue(SAMPLE_TARIFF_LIVE);
  });

  afterEach(() => {
    cleanup();
  });

  it('renders shadow canary rules, KPI strip, and primary-vs-shadow comparison report', async () => {
    renderPanel({ defaultSection: 'shadow' });

    await waitFor(() => {
      expect(screen.getByTestId('shadow-rules-table')).toBeTruthy();
    });

    const rulesTable = screen.getByTestId('shadow-rules-table');
    expect(within(rulesTable).getByText('DeepSeek V3 vs Balanced')).toBeTruthy();
    expect(within(rulesTable).getByText('Claude 4 Reasoning Eval')).toBeTruthy();
    expect(within(rulesTable).getByText('Auto-paused (Cap)')).toBeTruthy();

    // Comparison report metrics
    const latencyBox = screen.getByTestId('shadow-compare-latency');
    expect(within(latencyBox).getByText('P50 -130ms')).toBeTruthy();
    expect(within(latencyBox).getByText('-270ms')).toBeTruthy();

    const costBox = screen.getByTestId('shadow-compare-cost');
    expect(within(costBox).getByText('-45.5% cheaper')).toBeTruthy();
    expect(within(costBox).getByText('-$54.60')).toBeTruthy();

    const qualityBox = screen.getByTestId('shadow-compare-quality');
    expect(within(qualityBox).getByText('97.1%')).toBeTruthy();
    expect(within(qualityBox).getByText('99.3%')).toBeTruthy();

    // Recent scrubbed sample preview
    expect(screen.getByText('length_delta=-12; email=[REDACTED]')).toBeTruthy();

    // EN surface must not contain fullwidth Chinese punctuation
    const rootText =
      screen.getByTestId('llm-shadow-and-catalog-panel').textContent ?? '';
    expect(/[，。：（）！？；、]/.test(rootText)).toBe(false);
  });

  it('creates a shadow rule with strictly declared BE-3 DTO fields', async () => {
    renderPanel({ defaultSection: 'shadow' });

    await waitFor(() => {
      expect(screen.getByTestId('shadow-create-rule-btn')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('shadow-create-rule-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('shadow-modal-name')).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId('shadow-modal-name'), {
      target: { value: 'Fast Alias Canary' },
    });
    fireEvent.change(screen.getByTestId('shadow-modal-alias'), {
      target: { value: 'fast' },
    });
    fireEvent.change(screen.getByTestId('shadow-modal-target'), {
      target: { value: 'gemini-2.5-flash' },
    });

    const okBtn = screen.getByRole('button', { name: 'Create Rule' });
    fireEvent.click(okBtn);

    await waitFor(() => {
      expect(mockedApi.createShadowRule).toHaveBeenCalledTimes(1);
    });

    const payload = mockedApi.createShadowRule.mock.calls[0][0];
    expect(payload).toEqual({
      name: 'Fast Alias Canary',
      sourceAlias: 'fast',
      shadowTargetModel: 'gemini-2.5-flash',
      sampleRatePct: 10,
      maxDailyCostMicroUsd: 5_000_000,
      enabled: true,
      expiresAt: null,
    });
    expect(Object.keys(payload).sort()).toEqual([
      'enabled',
      'expiresAt',
      'maxDailyCostMicroUsd',
      'name',
      'sampleRatePct',
      'shadowTargetModel',
      'sourceAlias',
    ]);
    expect(mockedMessage.success).toHaveBeenCalled();
  });

  it('toggles a shadow rule and updates report window cleanly', async () => {
    renderPanel({ defaultSection: 'shadow' });

    await waitFor(() => {
      expect(
        screen.getByTestId(`shadow-rule-toggle-${SAMPLE_RULES[0].id}`),
      ).toBeTruthy();
    });

    fireEvent.click(
      screen.getByTestId(`shadow-rule-toggle-${SAMPLE_RULES[0].id}`),
    );

    await waitFor(() => {
      expect(mockedApi.updateShadowRule).toHaveBeenCalledWith(
        SAMPLE_RULES[0].id,
        { enabled: false },
      );
    });
  });

  it('edits and deletes a shadow rule via modal and confirmation popover', async () => {
    renderPanel({ defaultSection: 'shadow' });

    await waitFor(() => {
      expect(
        screen.getByTestId(`shadow-rule-edit-${SAMPLE_RULES[0].id}`),
      ).toBeTruthy();
    });

    // Edit existing rule
    fireEvent.click(
      screen.getByTestId(`shadow-rule-edit-${SAMPLE_RULES[0].id}`),
    );
    await waitFor(() => {
      expect(screen.getByTestId('shadow-modal-name')).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId('shadow-modal-name'), {
      target: { value: 'DeepSeek V3 Updated' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => {
      expect(mockedApi.updateShadowRule).toHaveBeenCalledWith(
        SAMPLE_RULES[0].id,
        expect.objectContaining({
          name: 'DeepSeek V3 Updated',
          sourceAlias: 'balanced',
          shadowTargetModel: 'deepseek-chat',
          sampleRatePct: 20,
          maxDailyCostMicroUsd: 5_000_000,
        }),
      );
    });

    // Delete existing rule via Popconfirm
    fireEvent.click(
      screen.getByTestId(`shadow-rule-delete-${SAMPLE_RULES[0].id}`),
    );
    const deleteConfirmBtn = await screen.findByRole('button', {
      name: 'Delete',
    });
    fireEvent.click(deleteConfirmBtn);

    await waitFor(() => {
      expect(mockedApi.deleteShadowRule).toHaveBeenCalledWith(
        SAMPLE_RULES[0].id,
      );
    });
  });

  it('runs Dry-Run Catalog Sync preview, filters diff table, and applies sync', async () => {
    mockedApi.runCatalogSync
      .mockResolvedValueOnce(SAMPLE_SYNC_DRY_RUN)
      .mockResolvedValueOnce({
        ...SAMPLE_SYNC_DRY_RUN,
        dryRun: false,
      });

    renderPanel({ defaultSection: 'catalog' });

    await waitFor(() => {
      expect(screen.getByTestId('catalog-dry-run-btn')).toBeTruthy();
    });

    // Dry-run sync preview
    fireEvent.click(screen.getByTestId('catalog-dry-run-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('catalog-diff-table')).toBeTruthy();
    });

    expect(mockedApi.runCatalogSync).toHaveBeenCalledWith({
      dryRun: true,
      overwriteUnlockedOnly: true,
      includeProviderProbe: false,
      seedMissingPrices: false,
    });

    expect(screen.getByText('anthropic/claude-sonnet-4-6')).toBeTruthy();
    expect(screen.getByText('deepseek/deepseek-reasoner')).toBeTruthy();
    expect(screen.getByText('openai/gpt-4o-locked')).toBeTruthy();
    expect(screen.getByText('internal/legacy-v1-deprecated')).toBeTruthy();
    expect(screen.getByText('Ctx: 64K → 128K')).toBeTruthy();

    // Toggle seedMissingPrices and Apply Sync via Popconfirm
    fireEvent.click(screen.getByTestId('catalog-opt-seed-prices'));
    fireEvent.click(screen.getByTestId('catalog-apply-sync-btn'));

    const confirmBtns = await screen.findAllByRole('button', {
      name: 'Apply Sync',
    });
    // Popconfirm OK button is the second "Apply Sync" button in the DOM
    fireEvent.click(confirmBtns[confirmBtns.length - 1]);

    await waitFor(() => {
      expect(mockedApi.runCatalogSync).toHaveBeenLastCalledWith({
        dryRun: false,
        overwriteUnlockedOnly: true,
        includeProviderProbe: false,
        seedMissingPrices: true,
      });
    });
  });

  it('renders off-peak schedule banner and simulates off-peak tariff savings', async () => {
    mockedApi.previewTariff
      .mockResolvedValueOnce(SAMPLE_TARIFF_LIVE)
      .mockResolvedValueOnce(SAMPLE_TARIFF_OFFPEAK);

    renderPanel({ defaultSection: 'catalog' });

    await waitFor(() => {
      expect(screen.getByTestId('offpeak-status-banner')).toBeTruthy();
      expect(screen.getByTestId('tariff-estimate-results')).toBeTruthy();
    });

    // Live off-peak banner shows active CN Late-Night Batch (75% OFF)
    expect(
      screen.getByTestId('offpeak-status-banner').textContent,
    ).toContain('75% OFF');

    // Initial live preview for 1M input / 200K output
    expect(mockedApi.previewTariff).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: 'deepseek-reasoner',
        inputTokens: 1_000_000,
        outputTokens: 200_000,
        cachedInputTokens: 0,
      }),
      expect.anything(),
    );

    // Click Simulate on the first off-peak template (DeepSeek Off-Peak Night 0.5x)
    fireEvent.click(screen.getByTestId('offpeak-simulate-0'));

    await waitFor(() => {
      expect(mockedApi.previewTariff).toHaveBeenCalledTimes(2);
    });

    const simPayload = mockedApi.previewTariff.mock.calls[1][0];
    expect(simPayload.at).toBeTruthy();
    expect(simPayload.offPeakWindows?.[0]?.multiplier).toBe(0.5);

    await waitFor(() => {
      const offpeakCard = screen.getByTestId('tariff-offpeak-card');
      expect(within(offpeakCard).getByText('-50% OFF')).toBeTruthy();
      expect(within(offpeakCard).getAllByText('$0.49').length).toBeGreaterThanOrEqual(1);
    });
  });

  it('disables admin-only mutations for regular USER role and renders StateError on failure', async () => {
    useAuthStore.setState({
      user: {
        id: 2,
        username: 'member',
        role: 'user',
        email: 'member@example.com',
      } as never,
    });
    mockedApi.listShadowRules.mockRejectedValueOnce(new Error('Gateway 503'));

    renderPanel({ defaultSection: 'shadow' });

    await waitFor(() => {
      expect(
        screen.getByText('Failed to load shadow canary data'),
      ).toBeTruthy();
    });

    const createBtn = screen.getByTestId(
      'shadow-create-rule-btn',
    ) as HTMLButtonElement;
    expect(createBtn.disabled).toBe(true);
  });
});
