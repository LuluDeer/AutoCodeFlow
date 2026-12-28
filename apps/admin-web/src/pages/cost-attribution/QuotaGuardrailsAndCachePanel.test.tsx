// @vitest-environment jsdom
import {
  act,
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

import * as quotaAndCacheApi from '../../api/quotaAndCache';
import { setLanguage } from '../../i18n';
import { useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import QuotaGuardrailsAndCachePanel, {
  QuotaGuardrailsAndCachePanel as NamedQuotaGuardrailsAndCachePanel,
} from './QuotaGuardrailsAndCachePanel';
import {
  computeBudgetProgressPct,
  formatCompactTokens,
  formatMicroUsdAmount,
  formatPercent,
  formatRatioAsPercent,
  getDecisionRank,
  microUsdToUsd,
  parseToolNamesInput,
  usdToMicroUsd,
  type AnalyzePromptPrefixResponse,
  type EvaluateQuotaResponse,
  type PromptCacheReportResponse,
  type QuotaBudgetEnrichedView,
  type QuotaBudgetListResponse,
} from './quotaAndCacheTypes';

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

vi.mock('../../api/quotaAndCache', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../api/quotaAndCache')>();
  return {
    ...actual,
    listQuotaBudgets: vi.fn(),
    createQuotaBudget: vi.fn(),
    updateQuotaBudget: vi.fn(),
    deleteQuotaBudget: vi.fn(),
    evaluateQuotaGuardrails: vi.fn(),
    getPromptCacheReport: vi.fn(),
    analyzePromptPrefix: vi.fn(),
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

vi.mock('../../utils/clipboard', () => ({
  copyText: vi.fn().mockResolvedValue(true),
}));

const mockedApi = vi.mocked(quotaAndCacheApi, true);
const mockedMessage = vi.mocked(message, true);
const mockedCopyText = vi.mocked(copyText);

const SAMPLE_BUDGETS: QuotaBudgetEnrichedView[] = [
  {
    id: 'budget-org-daily',
    name: 'Org Daily Hard Cap',
    scopeType: 'org',
    scopeId: null,
    period: 'daily',
    limitMicroUsd: 100_000_000, // $100.00
    limitTokens: 5_000_000,
    softWarnPct: 80,
    hardAction: 'block',
    downgradeTargetModel: null,
    enabled: true,
    createdBy: 1,
    createdAt: '2026-12-20T08:00:00.000Z',
    updatedAt: '2026-12-27T01:00:00.000Z',
    spentMicroUsd: 85_000_000, // $85.00
    spentTokens: 3_200_000,
    utilizationPct: 85.0,
    tokenUtilizationPct: 64.0,
    projectedEndOfPeriodMicroUsd: 142_000_000, // $142.00 -> breach
    projectedEndOfPeriodTokens: 5_333_333,
    projectedBreach: true,
    status: 'soft_warn',
    recommendedAction: 'warn_only',
    periodStart: '2026-12-27T00:00:00.000Z',
    periodEnd: '2026-12-28T00:00:00.000Z',
    elapsedFractionOfPeriod: 0.6,
    unpricedCalls: 0,
  },
  {
    id: 'budget-proj-monthly',
    name: 'Checkout Project Monthly Throttle',
    scopeType: 'project',
    scopeId: 'proj-checkout',
    period: 'monthly',
    limitMicroUsd: 10_000_000, // $10.00
    limitTokens: null,
    softWarnPct: 75,
    hardAction: 'downgrade_model',
    downgradeTargetModel: 'deepseek-chat',
    enabled: true,
    createdBy: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-27T02:00:00.000Z',
    spentMicroUsd: 10_500_000, // $10.50 -> hard breach
    spentTokens: 420_000,
    utilizationPct: 105.0,
    tokenUtilizationPct: null,
    projectedEndOfPeriodMicroUsd: 12_200_000,
    projectedEndOfPeriodTokens: 488_000,
    projectedBreach: true,
    status: 'hard_breach',
    recommendedAction: 'downgrade_model',
    periodStart: '2026-12-01T00:00:00.000Z',
    periodEnd: '2027-01-01T00:00:00.000Z',
    elapsedFractionOfPeriod: 0.86,
    unpricedCalls: 2,
  },
];

const SAMPLE_BUDGET_LIST: QuotaBudgetListResponse = {
  items: SAMPLE_BUDGETS,
  total: SAMPLE_BUDGETS.length,
  evaluatedAt: '2026-12-27T03:45:00.000Z',
  ledgerDegraded: false,
};

const SAMPLE_EVAL_RESULT: EvaluateQuotaResponse = {
  decision: 'downgrade_model',
  downgradeTargetModel: 'deepseek-chat',
  evaluatedAt: '2026-12-27T03:46:00.000Z',
  ledgerDegraded: false,
  matchedBudgets: [
    {
      budgetId: 'budget-org-daily',
      name: 'Org Daily Hard Cap',
      scopeType: 'org',
      scopeId: null,
      period: 'daily',
      limitMicroUsd: 100_000_000,
      limitTokens: 5_000_000,
      softWarnPct: 80,
      hardAction: 'block',
      downgradeTargetModel: null,
      spentMicroUsd: 85_000_000,
      spentTokens: 3_200_000,
      effectiveMicroUsd: 86_250_000,
      effectiveTokens: 3_212_000,
      utilizationPct: 86.25,
      tokenUtilizationPct: 64.24,
      projectedEndOfPeriodMicroUsd: 142_000_000,
      projectedEndOfPeriodTokens: 5_333_333,
      projectedBreach: true,
      status: 'soft_warn',
      recommendedAction: 'warn_only',
    },
    {
      budgetId: 'budget-proj-monthly',
      name: 'Checkout Project Monthly Throttle',
      scopeType: 'project',
      scopeId: 'proj-checkout',
      period: 'monthly',
      limitMicroUsd: 10_000_000,
      limitTokens: null,
      softWarnPct: 75,
      hardAction: 'downgrade_model',
      downgradeTargetModel: 'deepseek-chat',
      spentMicroUsd: 10_500_000,
      spentTokens: 420_000,
      effectiveMicroUsd: 11_750_000,
      effectiveTokens: 432_000,
      utilizationPct: 117.5,
      tokenUtilizationPct: null,
      projectedEndOfPeriodMicroUsd: 12_200_000,
      projectedEndOfPeriodTokens: 488_000,
      projectedBreach: true,
      status: 'hard_breach',
      recommendedAction: 'downgrade_model',
    },
  ],
};

const SAMPLE_CACHE_REPORT: PromptCacheReportResponse = {
  windowDays: 14,
  windowStart: '2026-12-13T03:45:00.000Z',
  windowEnd: '2026-12-27T03:45:00.000Z',
  generatedAt: '2026-12-27T03:45:00.000Z',
  degraded: false,
  degradedReason: null,
  summary: {
    totalCalls: 4200,
    totalInputTokens: 1_830_000,
    totalOutputTokens: 310_000,
    cacheReadTokens: 1_250_000,
    uncachedInputTokens: 580_000,
    cacheHitRatio: 0.68306,
    cacheHitRatePct: 68.31,
    targetCacheHitRatio: 0.75,
    targetCacheHitRatePct: 75.0,
    cacheSavingsMicroUsd: 18_420_000, // $18.42
    cacheSavingsUsd: 18.42,
    missedSavingsMicroUsd: 6_150_000, // $6.15
    missedSavingsUsd: 6.15,
    estimatedMonthlyMissedSavingsMicroUsd: 13_178_571,
    estimatedMonthlyMissedSavingsUsd: 13.178571,
    unpricedModelCount: 0,
    healthGrade: 'moderate',
  },
  byProvider: [
    {
      providerId: 'anthropic-main',
      totalCalls: 3000,
      totalInputTokens: 1_400_000,
      totalOutputTokens: 210_000,
      cacheReadTokens: 1_050_000,
      uncachedInputTokens: 350_000,
      cacheHitRatio: 0.75,
      cacheHitRatePct: 75.0,
      cacheSavingsMicroUsd: 15_100_000,
      cacheSavingsUsd: 15.1,
      missedSavingsMicroUsd: 2_050_000,
      missedSavingsUsd: 2.05,
      modelsCount: 1,
      healthGrade: 'optimal',
    },
    {
      providerId: 'openai-main',
      totalCalls: 1200,
      totalInputTokens: 430_000,
      totalOutputTokens: 100_000,
      cacheReadTokens: 200_000,
      uncachedInputTokens: 230_000,
      cacheHitRatio: 0.465116,
      cacheHitRatePct: 46.51,
      cacheSavingsMicroUsd: 3_320_000,
      cacheSavingsUsd: 3.32,
      missedSavingsMicroUsd: 4_100_000,
      missedSavingsUsd: 4.1,
      modelsCount: 1,
      healthGrade: 'low',
    },
  ],
  byModel: [
    {
      providerId: 'anthropic-main',
      model: 'claude-sonnet-4-6',
      totalCalls: 3000,
      totalInputTokens: 1_400_000,
      totalOutputTokens: 210_000,
      cacheReadTokens: 1_050_000,
      uncachedInputTokens: 350_000,
      cacheHitRatio: 0.75,
      cacheHitRatePct: 75.0,
      cacheSavingsMicroUsd: 15_100_000,
      cacheSavingsUsd: 15.1,
      missedSavingsMicroUsd: 2_050_000,
      missedSavingsUsd: 2.05,
      pricingSource: 'model_price_table',
      promptCacheSupported: true,
      healthGrade: 'optimal',
    },
    {
      providerId: 'openai-main',
      model: 'gpt-4o',
      totalCalls: 1200,
      totalInputTokens: 430_000,
      totalOutputTokens: 100_000,
      cacheReadTokens: 200_000,
      uncachedInputTokens: 230_000,
      cacheHitRatio: 0.465116,
      cacheHitRatePct: 46.51,
      cacheSavingsMicroUsd: 3_320_000,
      cacheSavingsUsd: 3.32,
      missedSavingsMicroUsd: 4_100_000,
      missedSavingsUsd: 4.1,
      pricingSource: 'bundled_catalog',
      promptCacheSupported: true,
      healthGrade: 'low',
    },
  ],
  recommendations: [
    'Move volatile request timestamps to the tail user message on gpt-4o traffic.',
  ],
};

const SAMPLE_PREFIX_ANALYSIS: AnalyzePromptPrefixResponse = {
  stabilityScore: 42,
  grade: 'fair',
  estimatedPrefixTokens: 2450,
  cacheMinTokensThreshold: 1024,
  ephemeralTtlThresholdSec: 300,
  baselineHitRatePct: 18.5,
  projectedHitRatePct: 76.0,
  projectedHitRateLiftPct: 57.5,
  projectedMonthlySavingsMicroUsd: 142_500_000, // $142.50
  projectedMonthlySavingsUsd: 142.5,
  savingsAssumptions: {
    monthlyRequests: 10_000,
    model: 'claude-sonnet-4-6',
    pricingSource: 'model_price_table',
    inputMicroUsdPer1k: 3_000,
    cacheReadMicroUsdPer1k: 300,
  },
  findings: [
    {
      code: 'volatile_timestamp_in_prefix',
      severity: 'high',
      title: 'Volatile ISO timestamp detected in leading system prompt',
      detail:
        'A per-request timestamp appears in the first 10% of the prompt, invalidating the shared cache prefix on every turn.',
      remediation:
        'Move current date/time metadata into the final runtime tail or latest user message.',
      scorePenalty: 30,
      estimatedHitRateImpactPct: 35.0,
      evidenceSnippet: 'Current timestamp: 2026-12-27T03:50:12Z',
      relativePosition: 0.02,
    },
    {
      code: 'unsorted_or_unstable_tools',
      severity: 'medium',
      title: 'Tool definitions are not deterministically sorted',
      detail:
        'Tool list order shifts prefix bytes when tool schemas are injected dynamically.',
      remediation:
        'Sort tool definitions lexicographically before serializing them into the request payload.',
      scorePenalty: 16,
      estimatedHitRateImpactPct: 14.5,
      evidenceSnippet: 'run_sql_query, fetch_metrics, audit_logs',
      relativePosition: null,
    },
  ],
  reorderedPrefixPlan: {
    segments: [
      {
        kind: 'static_persona',
        label: 'Static Persona & Role',
        cacheable: true,
        estimatedTokens: 640,
        preview: 'You are AutoCodeFlow FinOps Engineering Assistant.',
      },
      {
        kind: 'sorted_tools',
        label: 'Sorted Tool Definitions',
        cacheable: true,
        estimatedTokens: 980,
        preview: 'audit_logs, fetch_metrics, run_sql_query',
      },
      {
        kind: 'volatile_runtime_tail',
        label: 'Volatile Runtime Metadata (Tail)',
        cacheable: false,
        estimatedTokens: 120,
        preview: 'Current timestamp & per-request correlation metadata',
      },
    ],
    sortedToolNames: ['audit_logs', 'fetch_metrics', 'run_sql_query'],
    layoutDiff: [
      {
        segmentKind: 'volatile_runtime_tail',
        label: 'Volatile Runtime Metadata (Tail)',
        currentPosition: 1,
        recommendedPosition: 3,
        moved: true,
        reason: 'Keep dynamic timestamps after the stable cache breakpoint.',
      },
    ],
    recommendedOutline:
      '[1. Static Persona]\n[2. Sorted Tools: audit_logs, fetch_metrics, run_sql_query]\n[3. Volatile Tail]',
    cacheablePrefixTokens: 2180,
    cacheablePrefixRatio: 0.8898,
  },
  analyzedAt: '2026-12-27T03:48:00.000Z',
};

function renderPanel(props?: {
  canManage?: boolean;
  defaultSection?: 'guardrails' | 'prompt-cache';
}) {
  return render(
    <ConfigProvider>
      <QuotaGuardrailsAndCachePanel {...props} />
    </ConfigProvider>,
  );
}

describe('quotaAndCacheTypes pure utilities', () => {
  it('accurately converts micro-USD and formats small & large values without drift', () => {
    expect(microUsdToUsd(10_000_000)).toBe(10);
    expect(microUsdToUsd(2_500)).toBe(0.0025);
    expect(usdToMicroUsd(12.3456)).toBe(12_345_600);
    expect(usdToMicroUsd(-5)).toBe(0);

    expect(formatMicroUsdAmount(10_000_000)).toBe('$10.00');
    expect(formatMicroUsdAmount(8_500_000)).toBe('$8.50');
    expect(formatMicroUsdAmount(1_234_560_000)).toBe('$1,234.56');
    expect(formatMicroUsdAmount(2_500)).toBe('$0.0025');
    expect(formatMicroUsdAmount(0)).toBe('$0.00');
    expect(formatMicroUsdAmount(null)).toBe('—');
  });

  it('formats tokens, percentages, ratios, tool lists, and decision ranks cleanly', () => {
    expect(formatCompactTokens(1_250_000)).toBe('1.25M');
    expect(formatCompactTokens(42_500)).toBe('42.5K');
    expect(formatCompactTokens(950)).toBe('950');

    expect(formatPercent(82.54, 1)).toBe('82.5%');
    expect(formatRatioAsPercent(0.683, 1)).toBe('68.3%');
    expect(computeBudgetProgressPct(12_000_000, 10_000_000)).toBe(100);
    expect(computeBudgetProgressPct(2_500_000, 10_000_000)).toBe(25);

    // Must preserve caller's unsorted order so BE-6 detects unsorted tools!
    expect(parseToolNamesInput('zeta_tool, alpha_tool\n beta_tool , ')).toEqual([
      'zeta_tool',
      'alpha_tool',
      'beta_tool',
    ]);

    expect(getDecisionRank('block')).toBeGreaterThan(
      getDecisionRank('require_approval'),
    );
    expect(getDecisionRank('require_approval')).toBeGreaterThan(
      getDecisionRank('downgrade_model'),
    );
    expect(getDecisionRank('downgrade_model')).toBeGreaterThan(
      getDecisionRank('warn_only'),
    );
    expect(getDecisionRank('warn_only')).toBeGreaterThan(
      getDecisionRank('allow'),
    );
  });
});

describe('QuotaGuardrailsAndCachePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setLanguage('zh');
    useAuthStore.setState({
      user: { id: 1, username: 'admin', role: 'admin' },
    });
    mockedApi.listQuotaBudgets.mockResolvedValue(SAMPLE_BUDGET_LIST);
    mockedApi.createQuotaBudget.mockResolvedValue(SAMPLE_BUDGETS[0]);
    mockedApi.updateQuotaBudget.mockResolvedValue({
      ...SAMPLE_BUDGETS[0],
      enabled: false,
    });
    mockedApi.deleteQuotaBudget.mockResolvedValue({
      deleted: true,
      id: 'budget-org-daily',
    });
    mockedApi.evaluateQuotaGuardrails.mockResolvedValue(SAMPLE_EVAL_RESULT);
    mockedApi.getPromptCacheReport.mockResolvedValue(SAMPLE_CACHE_REPORT);
    mockedApi.analyzePromptPrefix.mockResolvedValue(SAMPLE_PREFIX_ANALYSIS);
  });

  afterEach(() => {
    cleanup();
  });

  it('renders multi-scope budgets with accurate micro-USD conversion, breach badges, and hardAction tags', async () => {
    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(mockedApi.listQuotaBudgets).toHaveBeenCalledTimes(1);
    });

    const table = await screen.findByTestId('quota-budgets-table');
    expect(within(table).getByText('Org Daily Hard Cap')).toBeTruthy();
    expect(
      within(table).getByText('Checkout Project Monthly Throttle'),
    ).toBeTruthy();
    // 85_000_000 -> $85.00, 100_000_000 -> $100.00
    expect(within(table).getByText('$85.00')).toBeTruthy();
    expect(within(table).getByText(/\$100\.00/)).toBeTruthy();
    expect(within(table).getByText('$10.50')).toBeTruthy();
    // Projected breach badges & hardAction tags
    expect(
      screen.getByTestId('projected-breach-badge-budget-org-daily'),
    ).toBeTruthy();
    expect(
      screen.getByTestId('hard-action-tag-budget-proj-monthly'),
    ).toBeTruthy();
    expect(within(table).getByText('deepseek-chat')).toBeTruthy();
  });

  it('disables Create, Edit, Toggle, and Delete controls when canManage is false', async () => {
    renderPanel({ canManage: false });

    await waitFor(() => {
      expect(screen.getByTestId('quota-readonly-note')).toBeTruthy();
    });

    // 4 个控件来自异步加载的预算表，CI 四分片负载下须逐个等待渲染，
    // 不能只等只读提示就假定预算行已就位。
    const createBtn = (await screen.findByTestId('quota-create-btn')) as HTMLButtonElement;
    expect(createBtn.disabled).toBe(true);

    const editBtn = (await screen.findByTestId(
      'budget-edit-budget-org-daily',
    )) as HTMLButtonElement;
    expect(editBtn.disabled).toBe(true);

    const deleteBtn = (await screen.findByTestId(
      'budget-delete-budget-org-daily',
    )) as HTMLButtonElement;
    expect(deleteBtn.disabled).toBe(true);

    const toggleSwitch = (await screen.findByTestId(
      'budget-toggle-budget-org-daily',
    )) as HTMLButtonElement;
    expect(toggleSwitch.disabled).toBe(true);
  });

  it('creates a new budget (USD -> integer microUsd), toggles enabled, and validates required inputs when canManage is true', async () => {
    renderPanel({ canManage: true });
    await screen.findByTestId('quota-budgets-table');

    // Toggle existing budget via PATCH
    fireEvent.click(screen.getByTestId('budget-toggle-budget-org-daily'));
    await waitFor(() => {
      expect(mockedApi.updateQuotaBudget).toHaveBeenCalledWith(
        'budget-org-daily',
        { enabled: false },
      );
    });
    expect(mockedMessage.success).toHaveBeenCalled();

    // Open Create modal and validate missing name
    fireEvent.click(screen.getByTestId('quota-create-btn'));
    const saveBtn = await screen.findByRole('button', { name: '保 存' });
    fireEvent.click(saveBtn);
    expect(await screen.findByTestId('budget-form-error')).toBeTruthy();
    expect(mockedApi.createQuotaBudget).not.toHaveBeenCalled();

    // Fill valid org budget ($25 -> 25_000_000 micro-USD)
    fireEvent.change(screen.getByTestId('budget-form-name'), {
      target: { value: 'FinOps Monthly Cap' },
    });
    fireEvent.change(screen.getByTestId('budget-form-limit-usd'), {
      target: { value: '25' },
    });

    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect(mockedApi.createQuotaBudget).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'FinOps Monthly Cap',
          scopeType: 'org',
          scopeId: null,
          period: 'monthly',
          limitMicroUsd: 25_000_000,
          hardAction: 'warn_only',
          enabled: true,
        }),
      );
    });
  });

  it('runs Pre-Flight Quota Evaluator and renders winning decision and matched budgets', async () => {
    renderPanel({ canManage: false });
    await screen.findByTestId('preflight-evaluator-card');

    fireEvent.change(screen.getByTestId('eval-project-input'), {
      target: { value: 'proj-checkout' },
    });
    fireEvent.change(screen.getByTestId('eval-user-input'), {
      target: { value: '42' },
    });
    fireEvent.change(screen.getByTestId('eval-usd-input'), {
      target: { value: '1.25' },
    });
    fireEvent.change(screen.getByTestId('eval-tokens-input'), {
      target: { value: '12000' },
    });

    fireEvent.click(screen.getByTestId('eval-submit-btn'));

    await waitFor(() => {
      expect(mockedApi.evaluateQuotaGuardrails).toHaveBeenCalledWith(
        {
          projectId: 'proj-checkout',
          userId: '42',
          estimatedRequestMicroUsd: 1_250_000,
          estimatedRequestTokens: 12000,
        },
        expect.any(AbortSignal),
      );
    });

    expect(await screen.findByTestId('eval-result-box')).toBeTruthy();
    expect(screen.getByTestId('eval-winning-decision').textContent).toContain(
      'downgrade_model',
    );
    expect(screen.getByTestId('eval-downgrade-target').textContent).toContain(
      'deepseek-chat',
    );
    const matchedTable = screen.getByTestId('eval-matched-table');
    expect(within(matchedTable).getByText('Org Daily Hard Cap')).toBeTruthy();
    expect(
      within(matchedTable).getByText('Checkout Project Monthly Throttle'),
    ).toBeTruthy();
  });

  it('loads 14d Prompt-Cache Advisor KPIs, switches model/provider tables, and runs Analyze Prompt Prefix Lab', async () => {
    renderPanel({ canManage: true, defaultSection: 'prompt-cache' });

    await waitFor(() => {
      expect(mockedApi.getPromptCacheReport).toHaveBeenCalledWith(
        { windowDays: 14 },
        expect.anything(),
      );
    });

    // Verify 14d KPI cards
    expect(
      (await screen.findByTestId('cache-kpi-hit-rate')).textContent,
    ).toBe('68.3%');
    expect(screen.getByTestId('cache-kpi-usd-saved').textContent).toBe(
      '$18.42',
    );
    expect(screen.getByTestId('cache-kpi-missed-savings').textContent).toBe(
      '$6.15',
    );

    // Per-model table initially rendered
    const modelTable = screen.getByTestId('cache-model-table');
    expect(within(modelTable).getByText('claude-sonnet-4-6')).toBeTruthy();
    expect(within(modelTable).getByText('gpt-4o')).toBeTruthy();

    // Switch to per-provider table
    fireEvent.click(screen.getByText('按提供商'));
    const providerTable = await screen.findByTestId('cache-provider-table');
    expect(within(providerTable).getByText('anthropic-main')).toBeTruthy();
    expect(within(providerTable).getByText('openai-main')).toBeTruthy();

    // Run Analyze Prompt Prefix Lab
    fireEvent.change(screen.getByTestId('lab-system-prompt-input'), {
      target: {
        value:
          'Current timestamp: 2026-12-27T03:50:12Z\nYou are AutoCodeFlow FinOps Assistant.',
      },
    });
    fireEvent.change(screen.getByTestId('lab-tools-input'), {
      target: { value: 'run_sql_query, fetch_metrics, audit_logs' },
    });
    fireEvent.change(screen.getByTestId('lab-interval-input'), {
      target: { value: '420' },
    });

    fireEvent.click(screen.getByTestId('lab-analyze-btn'));

    await waitFor(() => {
      expect(mockedApi.analyzePromptPrefix).toHaveBeenCalledWith(
        expect.objectContaining({
          systemPrompt:
            'Current timestamp: 2026-12-27T03:50:12Z\nYou are AutoCodeFlow FinOps Assistant.',
          toolNames: ['run_sql_query', 'fetch_metrics', 'audit_logs'],
          requestIntervalSec: 420,
          monthlyRequests: 10_000,
        }),
        expect.any(AbortSignal),
      );
    });

    // Stability score, anti-pattern findings, reordered plan & projected monthly USD savings
    expect(
      (await screen.findByTestId('lab-stability-score')).textContent,
    ).toBe('42');
    expect(
      screen.getByTestId('lab-projected-monthly-savings').textContent,
    ).toBe('$142.50');
    expect(
      screen.getByTestId('lab-finding-volatile_timestamp_in_prefix'),
    ).toBeTruthy();
    expect(
      screen.getByTestId('lab-finding-unsorted_or_unstable_tools'),
    ).toBeTruthy();
    expect(
      screen.getByTestId('lab-layout-segment-static_persona'),
    ).toBeTruthy();
    expect(
      screen.getByTestId('lab-layout-segment-volatile_runtime_tail'),
    ).toBeTruthy();

    // Copy recommended outline calls clipboard helper
    fireEvent.click(screen.getByTestId('lab-copy-outline-btn'));
    await waitFor(() => {
      expect(mockedCopyText).toHaveBeenCalledWith(
        SAMPLE_PREFIX_ANALYSIS.reorderedPrefixPlan.recommendedOutline,
      );
    });
  });

  it('renders clean English copy with zero fullwidth punctuation leaks when locale is en', async () => {
    setLanguage('en');
    renderPanel({ canManage: false });

    await screen.findByTestId('quota-budgets-table');
    const rootText =
      screen.getByTestId('quota-guardrails-and-cache-panel').textContent ?? '';
    expect(rootText).toContain('Budget Guardrails & Auto-Throttle');
    expect(rootText).toContain('Pre-Flight Quota Evaluator');
    expect(rootText).not.toMatch(/[，。：；（）！？、]/);
  });

  it('supports named + default export, editing/deleting budgets, error retry, and tab/window switching', async () => {
    expect(NamedQuotaGuardrailsAndCachePanel).toBe(
      QuotaGuardrailsAndCachePanel,
    );

    // Simulate initial load error then recover on retry
    mockedApi.listQuotaBudgets
      .mockRejectedValueOnce(new Error('ledger temporarily unavailable'))
      .mockResolvedValue(SAMPLE_BUDGET_LIST);

    renderPanel({ canManage: true });

    const retryBtn = await screen.findByRole('button', { name: /重试|Retry/ });
    fireEvent.click(retryBtn);
    await screen.findByTestId('quota-budgets-table');

    // Edit existing budget via modal
    fireEvent.click(screen.getByTestId('budget-edit-budget-proj-monthly'));
    const nameInput = await screen.findByTestId('budget-form-name');
    fireEvent.change(nameInput, {
      target: { value: 'Checkout Project Monthly Updated' },
    });
    fireEvent.click(await screen.findByRole('button', { name: '保 存' }));
    await waitFor(() => {
      expect(mockedApi.updateQuotaBudget).toHaveBeenCalledWith(
        'budget-proj-monthly',
        expect.objectContaining({
          name: 'Checkout Project Monthly Updated',
          scopeType: 'project',
          scopeId: 'proj-checkout',
          hardAction: 'downgrade_model',
          downgradeTargetModel: 'deepseek-chat',
        }),
      );
    });

    // Delete budget via Popconfirm
    fireEvent.click(screen.getByTestId('budget-delete-budget-org-daily'));
    const confirmDeleteBtn = await screen.findByRole('button', {
      name: '删 除',
    });
    fireEvent.click(confirmDeleteBtn);
    await waitFor(() => {
      expect(mockedApi.deleteQuotaBudget).toHaveBeenCalledWith(
        'budget-org-daily',
      );
    });

    // Switch tab to Prompt-Cache Advisor and change window to 30d + load sample
    fireEvent.click(screen.getByText('Prompt 缓存前缀稳定性顾问'));
    await waitFor(() => {
      expect(mockedApi.getPromptCacheReport).toHaveBeenCalledWith(
        { windowDays: 14 },
        expect.anything(),
      );
    });

    fireEvent.click(screen.getByText('近 30 天'));
    await waitFor(() => {
      expect(mockedApi.getPromptCacheReport).toHaveBeenCalledWith(
        { windowDays: 30 },
        expect.anything(),
      );
    });

    fireEvent.click(screen.getByTestId('lab-load-sample-btn'));
    expect(
      (screen.getByTestId('lab-tools-input') as HTMLInputElement).value,
    ).toContain('run_sql_query');
  });

  it('guards Pre-Flight Quota Evaluator and Prompt Prefix Lab against out-of-order responses and aborts on unmount', async () => {
    // 1. Out-of-order Pre-Flight Quota Evaluator race
    let resolveEval1!: (val: EvaluateQuotaResponse) => void;
    let resolveEval2!: (val: EvaluateQuotaResponse) => void;
    const evalSignals: Array<AbortSignal | undefined> = [];

    mockedApi.evaluateQuotaGuardrails
      .mockImplementationOnce((_payload, signal) => {
        evalSignals.push(signal);
        return new Promise<EvaluateQuotaResponse>((resolve) => {
          resolveEval1 = resolve;
        });
      })
      .mockImplementationOnce((_payload, signal) => {
        evalSignals.push(signal);
        return new Promise<EvaluateQuotaResponse>((resolve) => {
          resolveEval2 = resolve;
        });
      });

    const { unmount } = renderPanel({ canManage: true });
    await screen.findByTestId('preflight-evaluator-card');

    const evalBtn = screen.getByTestId('eval-submit-btn');
    act(() => {
      evalBtn.click();
      evalBtn.click();
    });

    await waitFor(() => {
      expect(mockedApi.evaluateQuotaGuardrails).toHaveBeenCalledTimes(2);
    });
    expect(evalSignals[0]?.aborted).toBe(true);
    expect(evalSignals[1]?.aborted).toBe(false);

    // Newer request (#2: allow) resolves before stale request (#1: block)
    await act(async () => {
      resolveEval2({
        decision: 'allow',
        downgradeTargetModel: null,
        evaluatedAt: '2026-12-27T04:01:00.000Z',
        ledgerDegraded: false,
        matchedBudgets: [],
      });
    });

    await waitFor(() => {
      expect(
        screen.getByTestId('eval-winning-decision').textContent,
      ).toContain('allow');
    });

    await act(async () => {
      resolveEval1({
        decision: 'block',
        downgradeTargetModel: null,
        evaluatedAt: '2026-12-27T04:00:00.000Z',
        ledgerDegraded: false,
        matchedBudgets: [],
      });
    });

    // Must keep newer #2 result, never overwritten by stale #1
    expect(screen.getByTestId('eval-winning-decision').textContent).toContain(
      'allow',
    );

    // 2. Out-of-order Prompt Prefix Lab race + unmount abort
    let resolveLab1!: (val: AnalyzePromptPrefixResponse) => void;
    let resolveLab2!: (val: AnalyzePromptPrefixResponse) => void;
    const labSignals: Array<AbortSignal | undefined> = [];

    mockedApi.analyzePromptPrefix
      .mockImplementationOnce((_payload, signal) => {
        labSignals.push(signal);
        return new Promise<AnalyzePromptPrefixResponse>((resolve) => {
          resolveLab1 = resolve;
        });
      })
      .mockImplementationOnce((_payload, signal) => {
        labSignals.push(signal);
        return new Promise<AnalyzePromptPrefixResponse>((resolve) => {
          resolveLab2 = resolve;
        });
      })
      .mockImplementationOnce((_payload, signal) => {
        labSignals.push(signal);
        return new Promise<AnalyzePromptPrefixResponse>(() => {});
      });

    fireEvent.click(screen.getByText('Prompt 缓存前缀稳定性顾问'));
    await screen.findByTestId('lab-system-prompt-input');
    fireEvent.change(screen.getByTestId('lab-system-prompt-input'), {
      target: { value: 'Static system instructions for FinOps.' },
    });

    const labBtn = screen.getByTestId('lab-analyze-btn');
    act(() => {
      labBtn.click();
      labBtn.click();
    });

    await waitFor(() => {
      expect(mockedApi.analyzePromptPrefix).toHaveBeenCalledTimes(2);
    });
    expect(labSignals[0]?.aborted).toBe(true);
    expect(labSignals[1]?.aborted).toBe(false);

    // Resolve newer #2 (score 91) before stale #1 (score 18)
    await act(async () => {
      resolveLab2({
        ...SAMPLE_PREFIX_ANALYSIS,
        stabilityScore: 91,
        grade: 'excellent',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('lab-stability-score').textContent).toBe('91');
    });

    await act(async () => {
      resolveLab1({
        ...SAMPLE_PREFIX_ANALYSIS,
        stabilityScore: 18,
        grade: 'poor',
      });
    });

    expect(screen.getByTestId('lab-stability-score').textContent).toBe('91');

    // Start a 3rd in-flight request and verify unmount aborts its signal
    fireEvent.click(screen.getByTestId('lab-analyze-btn'));
    await waitFor(() => {
      expect(mockedApi.analyzePromptPrefix).toHaveBeenCalledTimes(3);
    });
    expect(labSignals[2]?.aborted).toBe(false);

    unmount();
    expect(labSignals[2]?.aborted).toBe(true);
  });

  it('skips admin prompt-cache report API when canManage is false while keeping Prefix Analyzer Lab usable', async () => {
    setLanguage('en');
    renderPanel({ canManage: false, defaultSection: 'prompt-cache' });

    const notice = await screen.findByTestId('cache-report-admin-notice');
    expect(notice.textContent).toContain('Administrator');
    expect(mockedApi.getPromptCacheReport).not.toHaveBeenCalled();

    // Prompt Prefix Analyzer Lab remains fully usable for non-admin users
    fireEvent.change(screen.getByTestId('lab-system-prompt-input'), {
      target: { value: 'Static enterprise prompt prefix.' },
    });
    fireEvent.click(screen.getByTestId('lab-analyze-btn'));

    await waitFor(() => {
      expect(mockedApi.analyzePromptPrefix).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('lab-stability-score').textContent).toBe('42');
  });
});
