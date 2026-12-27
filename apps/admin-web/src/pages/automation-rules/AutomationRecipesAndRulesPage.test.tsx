// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 942 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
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
  automationRulesApi,
  sopRecipesApi,
  type AutomationEventRuleView,
  type AutomationRuleDetailView,
  type AutomationRuleListResponse,
  type DryRunSopRecipeResponse,
  type InstantiateSopRecipeDraftResponse,
  type SimulateAutomationRulesResponse,
  type SopRecipeListResponse,
  type SopRecipeView,
} from '../../api/automationRules';
import { sopsApi } from '../../api/sops';
import i18n from '../../i18n';
import { useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import AutomationRecipesAndRulesPage, {
  AutomationRecipesAndRulesPage as NamedPage,
} from './AutomationRecipesAndRulesPage';
import {
  buildDefaultRecipeParams,
  formatConditionPill,
  normalizeRecipeParams,
  parseConditionValueInput,
  parseJsonObjectInput,
  shortSha256,
} from './automationRulesTypes';

vi.mock('../../api/automationRules', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../api/automationRules')>();
  return {
    ...actual,
    sopRecipesApi: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      dryRun: vi.fn(),
      instantiateDraft: vi.fn(),
    },
    automationRulesApi: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      simulate: vi.fn(),
    },
  };
});

vi.mock('../../api/projects', () => ({
  projectsApi: {
    list: vi.fn().mockResolvedValue([
      { id: '11111111-1111-4111-8111-111111111111', name: 'Core Payments' },
    ]),
  },
}));

vi.mock('../../api/sops', () => ({
  sopsApi: {
    draft: vi.fn(),
  },
}));

vi.mock('../../utils/clipboard', () => ({
  copyText: vi.fn().mockResolvedValue(true),
}));

vi.mock('../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(),
    open: vi.fn(),
    destroy: vi.fn(),
  },
}));

const mockedRecipesApi = vi.mocked(sopRecipesApi, true);
const mockedRulesApi = vi.mocked(automationRulesApi, true);
const mockedSopsApi = vi.mocked(sopsApi, true);
const mockedCopyText = vi.mocked(copyText);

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

const BUILTIN_SRE_RECIPE: SopRecipeView = {
  id: '00000000-0000-4000-8000-000000000581',
  slug: 'prod-error-spike-triage',
  name: 'Prod Error Spike Triage',
  category: 'sre_incident',
  description:
    'Correlate error spikes, consult SRE playbooks, and gate mitigation behind approval.',
  version: 1,
  projectId: null,
  paramsSchema: [
    {
      key: 'serviceName',
      label: 'Service Name',
      type: 'string',
      required: true,
      defaultValue: 'checkout-api',
      placeholder: 'checkout-api',
      description: 'Primary microservice affected',
    },
    {
      key: 'env',
      label: 'Environment',
      type: 'env',
      required: true,
      defaultValue: 'prod',
      options: ['staging', 'prod'],
    },
    {
      key: 'errorRateThreshold',
      label: 'Error Rate Threshold (%)',
      type: 'number',
      required: false,
      defaultValue: 5,
      min: 1,
      max: 100,
    },
    {
      key: 'autoNotify',
      label: 'Notify Incident Channel',
      type: 'boolean',
      required: false,
      defaultValue: true,
    },
  ],
  steps: [
    {
      stepKey: 'kb_lookup',
      order: 1,
      kind: 'kb_query',
      title: 'Lookup runbook for {{serviceName}}',
      instruction: 'Search SRE playbooks for {{serviceName}} in {{env}}.',
      targetRef: 'kb:sre-runbooks',
      riskLevel: 'low',
      requiresApproval: false,
      estimatedDurationSec: 45,
      onFailure: 'continue',
      dependsOn: [],
    },
    {
      stepKey: 'rollback_mitigation',
      order: 2,
      kind: 'sop_step',
      title: 'Execute rollback in {{env}}',
      instruction:
        'Roll back {{serviceName}} when error rate exceeds {{errorRateThreshold}}%.',
      targetRef: null,
      riskLevel: 'high',
      requiresApproval: true,
      estimatedDurationSec: 180,
      onFailure: 'escalate',
      dependsOn: ['kb_lookup'],
    },
  ],
  defaultRiskLevel: 'high',
  isBuiltin: true,
  source: 'builtin',
  usageCount: 4,
  stepCount: 2,
  paramCount: 4,
  hasApprovalGate: false,
  estimatedDurationSec: 225,
  createdBy: null,
  createdAt: null,
  updatedAt: null,
};

const CUSTOM_COST_RECIPE: SopRecipeView = {
  id: '22222222-2222-4222-8222-222222222222',
  slug: 'custom-gpu-cost-sweep',
  name: 'Custom GPU Idle Sweep',
  category: 'cost_ops',
  description: 'Detect idle GPU runners and compile weekly savings digest.',
  version: 2,
  projectId: '11111111-1111-4111-8111-111111111111',
  paramsSchema: [],
  steps: [
    {
      stepKey: 'scan_idle',
      order: 1,
      kind: 'sop_step',
      title: 'Scan idle GPU executors',
      instruction: 'Aggregate GPU utilization over the last 72h.',
      targetRef: null,
      riskLevel: 'low',
      requiresApproval: false,
      estimatedDurationSec: 90,
      onFailure: 'abort',
      dependsOn: [],
    },
  ],
  defaultRiskLevel: 'low',
  isBuiltin: false,
  source: 'custom',
  usageCount: 2,
  stepCount: 1,
  paramCount: 0,
  hasApprovalGate: false,
  estimatedDurationSec: 90,
  createdBy: 7,
  createdAt: '2026-12-25T10:00:00.000Z',
  updatedAt: '2026-12-26T12:00:00.000Z',
};

const DRY_RUN_RES: DryRunSopRecipeResponse = {
  valid: true,
  recipeId: BUILTIN_SRE_RECIPE.id,
  recipeSlug: BUILTIN_SRE_RECIPE.slug,
  recipeName: BUILTIN_SRE_RECIPE.name,
  recipeVersion: 1,
  isBuiltin: true,
  effectiveRiskLevel: 'high',
  requiresApprovalGate: true,
  hasExplicitApprovalGate: false,
  approvalGateMissing: true,
  highRiskStepKeys: ['rollback_mitigation'],
  resolvedParams: {
    serviceName: 'checkout-api',
    env: 'prod',
    errorRateThreshold: 5,
    autoNotify: true,
  },
  errors: [],
  warnings: [
    {
      code: 'APPROVAL_GATE_RECOMMENDED',
      stepKey: 'rollback_mitigation',
      message: 'High-risk step rollback_mitigation has no preceding approval_gate.',
    },
  ],
  renderedTitle: 'Prod Error Spike Triage (checkout-api / prod)',
  suggestedSlug: 'prod-error-spike-triage-checkout-api',
  renderedSteps: [
    {
      ...BUILTIN_SRE_RECIPE.steps[0],
      title: 'Lookup runbook for checkout-api',
      instruction: 'Search SRE playbooks for checkout-api in prod.',
      referencedParams: ['serviceName', 'env'],
    },
    {
      ...BUILTIN_SRE_RECIPE.steps[1],
      title: 'Execute rollback in prod',
      instruction: 'Roll back checkout-api when error rate exceeds 5%.',
      referencedParams: ['serviceName', 'errorRateThreshold'],
    },
  ],
  stepGraph: {
    nodes: [
      {
        stepKey: 'kb_lookup',
        order: 1,
        kind: 'kb_query',
        title: 'Lookup runbook for checkout-api',
        riskLevel: 'low',
        requiresApproval: false,
        estimatedDurationSec: 45,
      },
      {
        stepKey: 'rollback_mitigation',
        order: 2,
        kind: 'sop_step',
        title: 'Execute rollback in prod',
        riskLevel: 'high',
        requiresApproval: true,
        estimatedDurationSec: 180,
      },
    ],
    edges: [{ from: 'kb_lookup', to: 'rollback_mitigation' }],
  },
  estimatedDurationSec: 225,
  payloadSha256:
    'a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556677889900aabbccddeeff',
  draftPreview: {
    slug: 'prod-error-spike-triage-checkout-api',
    title: 'Prod Error Spike Triage (checkout-api / prod)',
    frontMatterYaml: 'category: sre_incident\nriskLevel: high',
    bodyMarkdown: '# Prod Error Spike Triage\n\n1. Lookup runbook for checkout-api',
  },
};

const INSTANTIATE_RES: InstantiateSopRecipeDraftResponse = {
  recipeId: BUILTIN_SRE_RECIPE.id,
  recipeSlug: BUILTIN_SRE_RECIPE.slug,
  recipeName: BUILTIN_SRE_RECIPE.name,
  recipeVersion: 1,
  isBuiltin: true,
  usageCount: 5,
  usageCountIncremented: true,
  effectiveRiskLevel: 'high',
  requiresApprovalGate: true,
  hasExplicitApprovalGate: false,
  approvalGateMissing: true,
  highRiskStepKeys: ['rollback_mitigation'],
  resolvedParams: DRY_RUN_RES.resolvedParams,
  warnings: DRY_RUN_RES.warnings,
  renderedTitle: DRY_RUN_RES.renderedTitle,
  renderedSteps: DRY_RUN_RES.renderedSteps,
  estimatedDurationSec: 225,
  payloadSha256: DRY_RUN_RES.payloadSha256,
  sopDraft: {
    slug: 'prod-error-spike-triage-checkout-api',
    title: 'Prod Error Spike Triage (checkout-api / prod)',
    frontMatterYaml: 'category: sre_incident\nriskLevel: high',
    bodyMarkdown: '# Prod Error Spike Triage\n\n1. Lookup runbook for checkout-api',
    applicationId: null,
  },
};

const RULE_PROD_WAR_ROOM: AutomationEventRuleView = {
  id: '33333333-3333-4333-8333-333333333331',
  name: 'Prod Checkout Spike -> War Room',
  description: 'Open SEV1 war room when checkout error rate breaches 5%.',
  projectId: '11111111-1111-4111-8111-111111111111',
  enabled: true,
  eventSource: 'task_failed',
  eventPattern: 'prod.checkout.*',
  conditions: [
    { field: 'severity', op: 'eq', value: 'critical' },
    { field: 'errorRate', op: 'gte', value: 5 },
  ],
  actionKind: 'open_war_room',
  actionConfig: {
    titleTemplate: 'Checkout Spike {{eventKey}}',
    severity: 'sev1',
  },
  dedupKeyTemplate: '{{eventKey}}:{{payload.service}}',
  cooldownSeconds: 300,
  maxFiresPerHour: 10,
  firesLastHour: 3,
  suppressedCount: 7,
  lastFiredAt: '2026-12-27T05:10:00.000Z',
  createdBy: 1,
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-27T05:10:00.000Z',
};

const RULE_QUOTA_DRAFT: AutomationEventRuleView = {
  id: '33333333-3333-4333-8333-333333333332',
  name: 'Quota Spike Briefing Draft',
  description: 'Disabled draft rule for quota anomaly notifications.',
  projectId: null,
  enabled: false,
  eventSource: 'quota_alert',
  eventPattern: 'quota.*.exceeded',
  conditions: [{ field: 'ratio', op: 'gt', value: 0.9 }],
  actionKind: 'send_briefing',
  actionConfig: { channel: 'finops' },
  dedupKeyTemplate: null,
  cooldownSeconds: 600,
  maxFiresPerHour: 6,
  firesLastHour: 0,
  suppressedCount: 0,
  lastFiredAt: null,
  createdBy: 1,
  createdAt: '2026-12-21T00:00:00.000Z',
  updatedAt: '2026-12-21T00:00:00.000Z',
};

const RULE_DETAIL_RES: AutomationRuleDetailView = {
  ...RULE_PROD_WAR_ROOM,
  recentEvaluations: [
    {
      id: '44444444-4444-4444-8444-444444444441',
      ruleId: RULE_PROD_WAR_ROOM.id,
      eventSource: 'task_failed',
      eventKey: 'prod.checkout.error_spike',
      dedupFingerprint:
        '1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff',
      outcome: 'suppressed_cooldown',
      reason: 'Cooldown active (240s remaining)',
      createdAt: '2026-12-27T05:11:00.000Z',
    },
  ],
};

const SIMULATE_RES: SimulateAutomationRulesResponse = {
  eventSource: 'task_failed',
  eventKey: 'prod.checkout.error_spike',
  simulatedAt: '2026-12-27T05:59:00.000Z',
  evaluatedCount: 3,
  matchedCount: 2,
  wouldFireCount: 1,
  firedCount: 1,
  suppressedCount: 1,
  notMatchedCount: 1,
  results: [
    {
      ruleId: RULE_PROD_WAR_ROOM.id,
      ruleName: RULE_PROD_WAR_ROOM.name,
      enabled: true,
      eventSource: 'task_failed',
      eventPattern: 'prod.checkout.*',
      actionKind: 'open_war_room',
      sourceMatched: true,
      patternMatched: true,
      conditionsMatched: true,
      conditionTraces: [
        {
          field: 'severity',
          op: 'eq',
          expected: 'critical',
          actual: 'critical',
          passed: true,
        },
        {
          field: 'errorRate',
          op: 'gte',
          expected: 5,
          actual: 12.5,
          passed: true,
        },
      ],
      outcome: 'suppressed_cooldown',
      wouldFire: false,
      reason: 'Suppressed by 300s cooldown window',
      dedupKey: 'prod.checkout.error_spike:checkout-api',
      dedupFingerprint:
        'ffff111122223333444455556666777788889999aaaabbbbccccddddeeee0000',
      suppression: {
        dedupHit: false,
        cooldownActive: true,
        cooldownSeconds: 300,
        cooldownRemainingSeconds: 270,
        rateCapHit: false,
        firesInLastHour: 3,
        maxFiresPerHour: 10,
      },
    },
    {
      ruleId: '33333333-3333-4333-8333-333333333333',
      ruleName: 'Immediate SRE Wakeup',
      enabled: true,
      eventSource: 'task_failed',
      eventPattern: 'prod.*',
      actionKind: 'wake_employee',
      sourceMatched: true,
      patternMatched: true,
      conditionsMatched: true,
      conditionTraces: [
        {
          field: 'severity',
          op: 'eq',
          expected: 'critical',
          actual: 'critical',
          passed: true,
        },
      ],
      outcome: 'matched_fired',
      wouldFire: true,
      reason: 'All checks passed',
      dedupKey: 'prod.checkout.error_spike',
      dedupFingerprint:
        'aaaa111122223333444455556666777788889999aaaabbbbccccddddeeee1111',
      suppression: {
        dedupHit: false,
        cooldownActive: false,
        cooldownSeconds: 60,
        cooldownRemainingSeconds: 0,
        rateCapHit: false,
        firesInLastHour: 0,
        maxFiresPerHour: 12,
      },
    },
    {
      ruleId: RULE_QUOTA_DRAFT.id,
      ruleName: RULE_QUOTA_DRAFT.name,
      enabled: false,
      eventSource: 'quota_alert',
      eventPattern: 'quota.*.exceeded',
      actionKind: 'send_briefing',
      sourceMatched: false,
      patternMatched: false,
      conditionsMatched: false,
      conditionTraces: [
        {
          field: 'ratio',
          op: 'gt',
          expected: 0.9,
          actual: null,
          passed: false,
        },
      ],
      outcome: 'not_matched',
      wouldFire: false,
      reason: 'eventSource mismatch',
      dedupKey: 'prod.checkout.error_spike',
      dedupFingerprint:
        'bbbb111122223333444455556666777788889999aaaabbbbccccddddeeee2222',
      suppression: {
        dedupHit: false,
        cooldownActive: false,
        cooldownSeconds: 600,
        cooldownRemainingSeconds: 0,
        rateCapHit: false,
        firesInLastHour: 0,
        maxFiresPerHour: 6,
      },
    },
  ],
};

function setRole(role: 'admin' | 'user') {
  useAuthStore.setState({
    user: {
      id: role === 'admin' ? 1 : 7,
      username: role === 'admin' ? 'ops-admin' : 'ops-user',
      role,
    },
    token: 'test-token',
    _hasHydrated: true,
  });
}

function renderPage(defaultTab?: 'recipes' | 'rules') {
  return render(
    <MemoryRouter>
      <AutomationRecipesAndRulesPage defaultTab={defaultTab} />
    </MemoryRouter>,
  );
}

describe('AutomationRecipesAndRulesPage & helpers', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('en');
    setRole('admin');

    const recipesListRes: SopRecipeListResponse = {
      items: [BUILTIN_SRE_RECIPE, CUSTOM_COST_RECIPE],
      total: 2,
      categories: ['sre_incident', 'cost_ops'],
      builtinCount: 1,
      customCount: 1,
    };
    const rulesListRes: AutomationRuleListResponse = {
      items: [RULE_PROD_WAR_ROOM, RULE_QUOTA_DRAFT],
      total: 2,
    };

    mockedRecipesApi.list.mockResolvedValue(recipesListRes);
    mockedRecipesApi.dryRun.mockResolvedValue(DRY_RUN_RES);
    mockedRecipesApi.instantiateDraft.mockResolvedValue(INSTANTIATE_RES);
    mockedRecipesApi.create.mockResolvedValue(CUSTOM_COST_RECIPE);
    mockedRecipesApi.remove.mockResolvedValue({
      deleted: true,
      id: CUSTOM_COST_RECIPE.id,
      slug: CUSTOM_COST_RECIPE.slug,
    });

    mockedRulesApi.list.mockResolvedValue(rulesListRes);
    mockedRulesApi.get.mockResolvedValue(RULE_DETAIL_RES);
    mockedRulesApi.create.mockResolvedValue(RULE_QUOTA_DRAFT);
    mockedRulesApi.update.mockResolvedValue({
      ...RULE_PROD_WAR_ROOM,
      enabled: false,
    });
    mockedRulesApi.remove.mockResolvedValue({
      deleted: true,
      id: RULE_PROD_WAR_ROOM.id,
    });
    mockedRulesApi.simulate.mockResolvedValue(SIMULATE_RES);
    mockedSopsApi.draft.mockResolvedValue({
      id: 'sop-new-1',
      slug: INSTANTIATE_RES.sopDraft.slug,
      title: INSTANTIATE_RES.sopDraft.title,
    } as never);
  });

  afterEach(() => {
    cleanup();
  });

  it('exports both named and default page component for React.lazy', () => {
    expect(NamedPage).toBe(AutomationRecipesAndRulesPage);
  });

  it('pure helpers normalize typed recipe params, parse JSON, and format predicates', () => {
    expect(shortSha256(DRY_RUN_RES.payloadSha256)).toBe('a1b2c3d4e5f6…eeff');
    expect(shortSha256(null)).toBe('—');

    const defaults = buildDefaultRecipeParams(BUILTIN_SRE_RECIPE);
    expect(defaults).toEqual({
      serviceName: 'checkout-api',
      env: 'prod',
      errorRateThreshold: 5,
      autoNotify: true,
    });

    const normalized = normalizeRecipeParams(BUILTIN_SRE_RECIPE, {
      serviceName: '  billing-api  ',
      env: 'staging',
      errorRateThreshold: 10,
      autoNotify: false,
    });
    expect(normalized).toEqual({
      serviceName: 'billing-api',
      env: 'staging',
      errorRateThreshold: 10,
      autoNotify: false,
    });

    expect(parseJsonObjectInput('{"a": 1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseJsonObjectInput('[1,2]').ok).toBe(false);
    expect(parseConditionValueInput('in', 'prod, staging, 42')).toEqual([
      'prod',
      'staging',
      42,
    ]);
    expect(parseConditionValueInput('gte', '12.5')).toBe(12.5);
    expect(
      formatConditionPill({ field: 'severity', op: 'eq', value: 'critical' }),
    ).toBe('severity eq critical');
  });

  it('Tab 1: renders recipe gallery, filters by category, runs dry-run drawer, and instantiates SOP draft', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderPage('recipes');

    await waitFor(() => {
      expect(
        screen.getByTestId(`recipe-card-${BUILTIN_SRE_RECIPE.slug}`),
      ).toBeTruthy();
    });
    expect(
      screen.getByTestId(`recipe-card-${CUSTOM_COST_RECIPE.slug}`),
    ).toBeTruthy();

    // Filter by category pill
    fireEvent.click(screen.getByTestId('recipe-category-pill-sre_incident'));
    await waitFor(() => {
      expect(mockedRecipesApi.list).toHaveBeenCalledWith(
        expect.objectContaining({ category: 'sre_incident' }),
        expect.any(AbortSignal),
      );
    });

    // Open Interactive Dry-Run & Instantiate Drawer
    fireEvent.click(
      screen.getByTestId(`open-dry-run-btn-${BUILTIN_SRE_RECIPE.slug}`),
    );
    await waitFor(() => {
      expect(mockedRecipesApi.dryRun).toHaveBeenCalledWith(
        BUILTIN_SRE_RECIPE.slug,
        expect.objectContaining({
          params: expect.objectContaining({
            serviceName: 'checkout-api',
            env: 'prod',
          }),
        }),
        expect.any(AbortSignal),
      );
    });

    // Approval-gate warning badge, rendered steps, and SHA-256 visible
    const drawer = await screen.findByTestId('recipe-dry-run-drawer');
    expect(
      within(drawer).getByTestId('dry-run-approval-missing-alert'),
    ).toBeTruthy();
    expect(within(drawer).getByTestId('dry-run-sha256').textContent).toContain(
      'a1b2c3d4e5f6…eeff',
    );
    expect(
      within(drawer).getByTestId('rendered-step-kb_lookup'),
    ).toBeTruthy();
    expect(
      within(drawer).getByTestId('rendered-step-rollback_mitigation'),
    ).toBeTruthy();

    // Copy SHA-256 uses utils/clipboard
    fireEvent.click(within(drawer).getByTestId('copy-dry-run-sha256-btn'));
    await waitFor(() => {
      expect(mockedCopyText).toHaveBeenCalledWith(DRY_RUN_RES.payloadSha256);
    });

    // Modifying a typed param marks dry-run stale and blocks instantiate until re-run
    const svcInput = within(drawer).getByTestId('dry-run-param-serviceName');
    fireEvent.change(svcInput, { target: { value: 'payments-api' } });
    expect(within(drawer).getByTestId('dry-run-stale-alert')).toBeTruthy();
    const instantiateBtn = within(drawer).getByTestId(
      'instantiate-sop-draft-btn',
    ) as HTMLButtonElement;
    expect(instantiateBtn.disabled).toBe(true);

    // Re-run dry-run clears stale state and passes updated param
    fireEvent.click(within(drawer).getByTestId('rerun-dry-run-btn'));
    await waitFor(() => {
      expect(mockedRecipesApi.dryRun).toHaveBeenLastCalledWith(
        BUILTIN_SRE_RECIPE.slug,
        expect.objectContaining({
          params: expect.objectContaining({ serviceName: 'payments-api' }),
        }),
        expect.any(AbortSignal),
      );
    });
    await waitFor(() => {
      expect(instantiateBtn.disabled).toBe(false);
    });

    // 1-click Instantiate SOP Draft
    fireEvent.click(instantiateBtn);
    await waitFor(() => {
      expect(mockedRecipesApi.instantiateDraft).toHaveBeenCalledWith(
        BUILTIN_SRE_RECIPE.slug,
        expect.objectContaining({
          params: expect.objectContaining({ serviceName: 'payments-api' }),
          trackUsage: true,
        }),
      );
    });
    expect(
      within(drawer).getByTestId('instantiated-draft-panel'),
    ).toBeTruthy();

    // ADMIN can also save materialized draft directly to SOP library
    fireEvent.click(within(drawer).getByTestId('save-draft-to-sop-lib-btn'));
    await waitFor(() => {
      expect(mockedSopsApi.draft).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: INSTANTIATE_RES.sopDraft.slug,
          title: INSTANTIATE_RES.sopDraft.title,
        }),
      );
    });

    const antdDepWarnings = errorSpy.mock.calls
      .map((args) => args.join(' '))
      .filter((msg) => /deprecated|Sum of column/i.test(msg));
    expect(antdDepWarnings).toEqual([]);
    errorSpy.mockRestore();
  });

  it('Tab 1: allows USER to create custom recipes and run dry-run', async () => {
    setRole('user');
    renderPage('recipes');

    await waitFor(() => {
      const btn = screen.getByTestId(
        'create-custom-recipe-btn',
      ) as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });

    fireEvent.click(screen.getByTestId('create-custom-recipe-btn'));
    const modal = await screen.findByTestId('custom-recipe-modal');
    fireEvent.click(within(modal).getByTestId('load-recipe-starter-btn'));
    fireEvent.click(
      within(modal).getByRole('button', { name: 'Create Recipe' }),
    );

    await waitFor(() => {
      expect(mockedRecipesApi.create).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: 'canary-rollback-guard',
          category: 'release_ops',
        }),
      );
    });
  });

  it('Tab 2: enforces ADMIN gate for CRUD while keeping read, evaluations, and zero-write simulator open to USER', async () => {
    setRole('user');
    renderPage('rules');

    await waitFor(() => {
      expect(
        screen.getByTestId(`rule-card-${RULE_PROD_WAR_ROOM.id}`),
      ).toBeTruthy();
    });

    // Readonly alert & ADMIN-gated buttons disabled for USER
    expect(screen.getByTestId('rules-user-readonly-alert')).toBeTruthy();
    expect(
      (screen.getByTestId('create-automation-rule-btn') as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (
        screen.getByTestId(
          `edit-rule-btn-${RULE_PROD_WAR_ROOM.id}`,
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByTestId(
          `delete-rule-btn-${RULE_PROD_WAR_ROOM.id}`,
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByTestId(
          `toggle-rule-switch-${RULE_PROD_WAR_ROOM.id}`,
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    // Predicate pills & metrics rendered
    expect(
      screen.getByTestId(`rule-pattern-${RULE_PROD_WAR_ROOM.id}`).textContent,
    ).toContain('prod.checkout.*');
    expect(
      screen.getByTestId(`rule-predicate-pill-${RULE_PROD_WAR_ROOM.id}-0`)
        .textContent,
    ).toContain('severity eq critical');
    expect(
      screen.getByTestId(`rule-hourly-cap-${RULE_PROD_WAR_ROOM.id}`)
        .textContent,
    ).toContain('3 / 10');
    expect(
      screen.getByTestId(`rule-suppressed-${RULE_PROD_WAR_ROOM.id}`)
        .textContent,
    ).toContain('7');

    // USER can open Evaluations drawer
    fireEvent.click(
      screen.getByTestId(`rule-evals-btn-${RULE_PROD_WAR_ROOM.id}`),
    );
    await waitFor(() => {
      expect(mockedRulesApi.get).toHaveBeenCalledWith(
        RULE_PROD_WAR_ROOM.id,
        30,
        expect.any(AbortSignal),
      );
    });

    // USER can run Live Zero-Write Event Simulator with storm history
    fireEvent.click(screen.getByTestId('sim-inject-cooldown-btn'));
    fireEvent.click(screen.getByTestId('run-simulation-btn'));

    await waitFor(() => {
      expect(mockedRulesApi.simulate).toHaveBeenCalledWith(
        expect.objectContaining({
          eventSource: 'task_failed',
          eventKey: 'prod.checkout.error_spike',
          recentFireTimestamps: expect.any(Array),
        }),
        expect.any(AbortSignal),
      );
    });

    // Verify per-condition green/red traces AND suppression verdicts!
    await waitFor(() => {
      expect(
        screen.getByTestId(`sim-verdict-${RULE_PROD_WAR_ROOM.id}`).textContent,
      ).toContain('Suppressed (Cooldown)');
    });
    expect(
      screen.getByTestId('sim-verdict-33333333-3333-4333-8333-333333333333')
        .textContent,
    ).toContain('Matched & Fired');
    expect(
      screen.getByTestId(`sim-verdict-${RULE_QUOTA_DRAFT.id}`).textContent,
    ).toContain('Not Matched');

    const passTrace = screen.getByTestId(
      `sim-trace-row-${RULE_PROD_WAR_ROOM.id}-0`,
    );
    expect(passTrace.getAttribute('data-passed')).toBe('true');
    expect(passTrace.textContent).toContain('severity');
    expect(passTrace.textContent).toContain('critical');

    const failTrace = screen.getByTestId(
      `sim-trace-row-${RULE_QUOTA_DRAFT.id}-0`,
    );
    expect(failTrace.getAttribute('data-passed')).toBe('false');
    expect(failTrace.textContent).toContain('ratio');
    expect(failTrace.textContent).toContain('null');
  });

  it('Tab 2: ADMIN creates event rule with safe enabled:false default and toggles existing rule', async () => {
    setRole('admin');
    renderPage('rules');

    await waitFor(() => {
      expect(
        screen.getByTestId(`rule-card-${RULE_PROD_WAR_ROOM.id}`),
      ).toBeTruthy();
    });

    // Create Event Rule modal defaults to enabled: false
    fireEvent.click(screen.getByTestId('create-automation-rule-btn'));
    const modal = await screen.findByTestId('automation-rule-modal');
    expect(within(modal).getByTestId('rule-safe-default-alert')).toBeTruthy();
    expect(
      within(modal).getByTestId('rule-form-enabled').getAttribute('aria-checked'),
    ).toBe('false');

    fireEvent.change(within(modal).getByTestId('rule-form-name'), {
      target: { value: 'Prod Drift Escalation' },
    });
    fireEvent.change(within(modal).getByTestId('rule-form-event-pattern'), {
      target: { value: 'prod.drift.*' },
    });
    fireEvent.click(
      within(modal).getByRole('button', { name: 'Create Rule' }),
    );

    await waitFor(() => {
      expect(mockedRulesApi.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Prod Drift Escalation',
          enabled: false,
          eventPattern: 'prod.drift.*',
          cooldownSeconds: 300,
          maxFiresPerHour: 12,
        }),
      );
    });

    // Quick toggle switch calls PATCH /automation-rules/:id
    fireEvent.click(
      screen.getByTestId(`toggle-rule-switch-${RULE_PROD_WAR_ROOM.id}`),
    );
    await waitFor(() => {
      expect(mockedRulesApi.update).toHaveBeenCalledWith(
        RULE_PROD_WAR_ROOM.id,
        { enabled: false },
      );
    });
  });

  it('Tab 2: renders suppressed_rate_cap and suppressed_dedup verdicts and switches cleanly to zh', async () => {
    await i18n.changeLanguage('zh');
    mockedRulesApi.simulate.mockResolvedValueOnce({
      ...SIMULATE_RES,
      evaluatedCount: 2,
      matchedCount: 2,
      wouldFireCount: 0,
      firedCount: 0,
      suppressedCount: 2,
      notMatchedCount: 0,
      results: [
        {
          ...SIMULATE_RES.results[0],
          outcome: 'suppressed_rate_cap',
          reason: 'Hourly cap reached (10/10)',
          suppression: {
            ...SIMULATE_RES.results[0].suppression,
            cooldownActive: false,
            cooldownRemainingSeconds: 0,
            rateCapHit: true,
            firesInLastHour: 10,
            maxFiresPerHour: 10,
          },
        },
        {
          ...SIMULATE_RES.results[1],
          outcome: 'suppressed_dedup',
          wouldFire: false,
          reason: 'Duplicate dedup fingerprint seen',
          suppression: {
            ...SIMULATE_RES.results[1].suppression,
            dedupHit: true,
          },
        },
      ],
    });

    renderPage('rules');
    await waitFor(() => {
      expect(
        screen.getByTestId(`rule-card-${RULE_PROD_WAR_ROOM.id}`),
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('sim-inject-ratecap-btn'));
    fireEvent.click(screen.getByTestId('sim-inject-dedup-btn'));
    fireEvent.click(screen.getByTestId('run-simulation-btn'));

    await waitFor(() => {
      expect(
        screen.getByTestId(`sim-verdict-${RULE_PROD_WAR_ROOM.id}`).textContent,
      ).toContain('小时上限抑制');
    });
    expect(
      screen.getByTestId('sim-verdict-33333333-3333-4333-8333-333333333333')
        .textContent,
    ).toContain('去重指纹抑制');
  });
});
