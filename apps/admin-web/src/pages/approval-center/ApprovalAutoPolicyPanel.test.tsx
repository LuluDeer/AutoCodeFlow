import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import i18n from '../../i18n';
import ApprovalAutoPolicyPanel from './ApprovalAutoPolicyPanel';
import {
  buildCreatePayloadFromPreset,
  clampRiskForAction,
  computeAutoApproveSharePercent,
  estimateReviewerHoursSaved,
  parseToolPatternsInput,
  type ApprovalAutoPolicyRule,
  type AtomicPermissionPreset,
  type HistoricalReplayResult,
} from './approvalAutoPolicyTypes';
import {
  createAutoPolicyRule,
  deleteAutoPolicyRule,
  listAutoPolicyPresets,
  listAutoPolicyRules,
  resetAutoPolicyBreaker,
  simulateAutoPolicyRule,
  updateAutoPolicyRule,
} from '../../api/approvalAutoPolicy';

vi.mock('../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    open: vi.fn(),
    destroy: vi.fn(),
  },
}));

vi.mock('../../api/approvalAutoPolicy', () => ({
  listAutoPolicyPresets: vi.fn(),
  listAutoPolicyRules: vi.fn(),
  createAutoPolicyRule: vi.fn(),
  updateAutoPolicyRule: vi.fn(),
  deleteAutoPolicyRule: vi.fn(),
  simulateAutoPolicyRule: vi.fn(),
  resetAutoPolicyBreaker: vi.fn(),
}));

const api = vi.mocked({
  listAutoPolicyPresets,
  listAutoPolicyRules,
  createAutoPolicyRule,
  updateAutoPolicyRule,
  deleteAutoPolicyRule,
  simulateAutoPolicyRule,
  resetAutoPolicyBreaker,
});

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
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

const SAMPLE_PRESETS: AtomicPermissionPreset[] = [
  {
    id: 'read-only',
    label: 'Read-Only Observer',
    labelZh: '只读巡检模式',
    description: 'Confines execution to strict read-only tools up to low risk.',
    sandboxMode: 'strict_confined',
    sandboxNetworkMode: 'none',
    approvalIntensity: 'relaxed_readonly',
    signatureGrantEligible: false,
    defaultAction: 'auto_approve',
    maxAutoApproveRiskLevel: 'low',
    readOnlyOnly: true,
    requireCosignOnHighRisk: true,
    allowDestructiveOverride: false,
    recommendedToolPatterns: ['read_*', 'get_*', 'list_*', 'git_status'],
    recommendedGuardrails: {
      maxPerHour: 60,
      maxPerSession: 25,
      tripOnConsecutiveErrors: 3,
    },
  },
  {
    id: 'workspace-standard',
    label: 'Workspace Standard',
    labelZh: '工作区标准模式',
    description: 'Workspace-scoped auto-approval guarded up to medium risk.',
    sandboxMode: 'workspace_only',
    sandboxNetworkMode: 'allowlist',
    approvalIntensity: 'balanced_guarded',
    signatureGrantEligible: true,
    defaultAction: 'auto_approve',
    maxAutoApproveRiskLevel: 'medium',
    readOnlyOnly: false,
    requireCosignOnHighRisk: true,
    allowDestructiveOverride: false,
    recommendedToolPatterns: ['read_*', 'edit_*', 'run_tests'],
    recommendedGuardrails: {
      maxPerHour: 30,
      maxPerSession: 10,
      tripOnConsecutiveErrors: 3,
    },
  },
  {
    id: 'elevated-change',
    label: 'Elevated Change (Cosign Required)',
    labelZh: '受控高敏变更模式',
    description: 'Requires dual-approver cosign for elevated operational tools.',
    sandboxMode: 'standard',
    sandboxNetworkMode: 'allowlist',
    approvalIntensity: 'strict_cosign',
    signatureGrantEligible: false,
    defaultAction: 'require_cosign',
    maxAutoApproveRiskLevel: null,
    readOnlyOnly: false,
    requireCosignOnHighRisk: true,
    allowDestructiveOverride: false,
    recommendedToolPatterns: ['deploy_*', 'migrate_*'],
    recommendedGuardrails: {
      maxPerHour: 10,
      maxPerSession: 3,
      tripOnConsecutiveErrors: 2,
    },
  },
];

const SAMPLE_RULE_ACTIVE: ApprovalAutoPolicyRule = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Read-Only Inspection Guard',
  description: 'Auto-approve low-risk read-only repository inspections',
  enabled: true,
  priority: 50,
  scopeType: 'global',
  scopeId: null,
  matchConditions: {
    toolPatterns: ['read_*', 'git_status'],
    maxRiskLevel: 'low',
    readOnlyOnly: true,
  },
  action: 'auto_approve',
  guardrails: {
    maxPerHour: 60,
    maxPerSession: 20,
    tripOnConsecutiveErrors: 3,
  },
  breakerTripped: false,
  breakerTrippedReason: null,
  expiresAt: null,
  createdBy: 1,
  createdAt: '2026-12-20T08:00:00.000Z',
  updatedAt: '2026-12-26T09:00:00.000Z',
};

const SAMPLE_RULE_TRIPPED: ApprovalAutoPolicyRule = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Workspace Test Runner Policy',
  description: 'Guarded workspace test execution policy',
  enabled: true,
  priority: 100,
  scopeType: 'project',
  scopeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  matchConditions: {
    toolPatterns: ['run_tests', 'lint_*'],
    maxRiskLevel: 'medium',
    readOnlyOnly: false,
  },
  action: 'auto_approve',
  guardrails: {
    maxPerHour: 30,
    maxPerSession: 10,
    tripOnConsecutiveErrors: 3,
  },
  breakerTripped: true,
  breakerTrippedReason: '3 consecutive tool timeouts in staging runner',
  expiresAt: '2027-01-15T00:00:00.000Z',
  createdBy: 1,
  createdAt: '2026-12-22T08:00:00.000Z',
  updatedAt: '2026-12-26T10:30:00.000Z',
};

const SAMPLE_REPLAY: HistoricalReplayResult = {
  ruleId: SAMPLE_RULE_ACTIVE.id,
  windowDays: 14,
  totalHistorical: 100,
  matchedCount: 44,
  wouldAutoApproveCount: 40,
  highRiskBlockedCount: 6,
  sampleMatches: [
    {
      approvalId: 'apr-0001-1111-2222-3333',
      approvalKey: 'APR-2026-0142',
      toolName: 'read_file',
      inferredRiskLevel: 'low',
      readOnly: true,
      historicalStatus: 'approved',
      actionWouldTake: 'auto_approve',
      createdAt: '2026-12-25T11:20:00.000Z',
      reasonExcerpt: 'Inspect deployment manifest before diff',
    },
    {
      approvalId: 'apr-0002-1111-2222-3333',
      approvalKey: 'APR-2026-0145',
      toolName: 'git_status',
      inferredRiskLevel: 'low',
      readOnly: true,
      historicalStatus: 'approved',
      actionWouldTake: 'auto_approve',
      createdAt: '2026-12-26T07:15:00.000Z',
      reasonExcerpt: 'Verify clean working tree',
    },
  ],
};

describe('approvalAutoPolicyTypes pure helpers', () => {
  it('enforces auto_approve hard risk ceiling via clampRiskForAction', () => {
    expect(clampRiskForAction('auto_approve', 'low')).toBe('low');
    expect(clampRiskForAction('auto_approve', 'medium')).toBe('medium');
    expect(clampRiskForAction('auto_approve', 'high')).toBe('medium');
    expect(clampRiskForAction('auto_approve', 'critical')).toBe('medium');
    expect(clampRiskForAction('require_cosign', 'critical')).toBe('critical');
  });

  it('parses and deduplicates glob tool patterns cleanly', () => {
    expect(
      parseToolPatternsInput('read_*, get_* \n READ_*,  list_* , , git_status'),
    ).toEqual(['read_*', 'get_*', 'list_*', 'git_status']);
  });

  it('builds safe disabled payloads from canonical atomic presets', () => {
    const readOnlyPayload = buildCreatePayloadFromPreset(
      SAMPLE_PRESETS[0],
      'en',
    );
    expect(readOnlyPayload.enabled).toBe(false);
    expect(readOnlyPayload.action).toBe('auto_approve');
    expect(readOnlyPayload.matchConditions.maxRiskLevel).toBe('low');
    expect(readOnlyPayload.matchConditions.readOnlyOnly).toBe(true);

    const elevatedPayload = buildCreatePayloadFromPreset(
      SAMPLE_PRESETS[2],
      'zh',
    );
    expect(elevatedPayload.enabled).toBe(false);
    expect(elevatedPayload.name).toBe('受控高敏变更模式');
    expect(elevatedPayload.action).toBe('require_cosign');
    expect(elevatedPayload.matchConditions.maxRiskLevel).toBe('high');
  });

  it('computes auto-approve historical share and reviewer time saved', () => {
    expect(computeAutoApproveSharePercent(40, 100)).toBe(40);
    expect(computeAutoApproveSharePercent(1, 3)).toBe(33.3);
    expect(computeAutoApproveSharePercent(10, 0)).toBe(0);

    expect(estimateReviewerHoursSaved(40, 3)).toEqual({
      minutes: 120,
      hours: 2,
      formatted: '2.0h',
    });
    expect(estimateReviewerHoursSaved(12, 3)).toEqual({
      minutes: 36,
      hours: 0.6,
      formatted: '36m',
    });
  });
});

describe('ApprovalAutoPolicyPanel', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    api.listAutoPolicyPresets.mockResolvedValue({ items: SAMPLE_PRESETS });
    api.listAutoPolicyRules.mockResolvedValue({
      items: [SAMPLE_RULE_ACTIVE, SAMPLE_RULE_TRIPPED],
      total: 2,
    });
    api.simulateAutoPolicyRule.mockResolvedValue(SAMPLE_REPLAY);
  });

  afterEach(() => {
    cleanup();
  });

  it('renders KPI summary, 3 atomic presets, policy rules, and tripped breaker banner', async () => {
    render(<ApprovalAutoPolicyPanel canManage />);

    await waitFor(() => {
      expect(
        screen.getByTestId('auto-policy-preset-read-only'),
      ).toBeTruthy();
    });

    expect(
      screen.getByTestId('auto-policy-preset-workspace-standard'),
    ).toBeTruthy();
    expect(
      screen.getByTestId('auto-policy-preset-elevated-change'),
    ).toBeTruthy();

    expect(screen.getByTestId('auto-policy-kpi-total').textContent).toContain(
      '2',
    );
    expect(screen.getByTestId('auto-policy-kpi-enabled').textContent).toContain(
      '2',
    );
    expect(screen.getByTestId('auto-policy-kpi-tripped').textContent).toContain(
      '1',
    );

    const banner = screen.getByTestId('auto-policy-breaker-banner');
    expect(banner.getAttribute('data-state')).toBe('tripped');
    expect(banner.textContent).toContain(
      '3 consecutive tool timeouts in staging runner',
    );
    expect(screen.getAllByTestId('auto-policy-rule-card')).toHaveLength(2);
  });

  it('applies an atomic preset one-click as a disabled draft rule', async () => {
    const createdRule: ApprovalAutoPolicyRule = {
      ...SAMPLE_RULE_ACTIVE,
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Read-Only Observer',
      enabled: false,
    };
    api.createAutoPolicyRule.mockResolvedValue(createdRule);

    render(<ApprovalAutoPolicyPanel canManage />);

    const applyBtn = await screen.findByTestId('apply-preset-btn-read-only');
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(api.createAutoPolicyRule).toHaveBeenCalledTimes(1);
    });
    expect(api.createAutoPolicyRule).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Read-Only Observer',
        enabled: false,
        action: 'auto_approve',
        matchConditions: expect.objectContaining({
          maxRiskLevel: 'low',
          readOnlyOnly: true,
        }),
      }),
    );
  });

  it('runs 14-day historical replay simulator and renders KPI cards + matched records table', async () => {
    render(<ApprovalAutoPolicyPanel canManage />);

    await waitFor(() => {
      expect(screen.getAllByTestId('auto-policy-rule-card')).toHaveLength(2);
    });

    const simBtn = screen.getByTestId('auto-policy-simulate-btn');
    fireEvent.click(simBtn);

    await waitFor(() => {
      expect(api.simulateAutoPolicyRule).toHaveBeenCalledWith(
        SAMPLE_RULE_ACTIVE.id,
        { windowDays: 14 },
        expect.any(AbortSignal),
      );
    });

    const simResult = await screen.findByTestId('auto-policy-sim-result');
    expect(
      within(simResult).getByTestId('sim-kpi-would-auto-approve').textContent,
    ).toContain('40');
    expect(
      within(simResult).getByTestId('sim-kpi-historical-share').textContent,
    ).toContain('40%');
    expect(
      within(simResult).getByTestId('sim-kpi-high-risk-blocked').textContent,
    ).toContain('6');
    expect(
      within(simResult).getByTestId('sim-kpi-hours-saved').textContent,
    ).toContain('2.0h');

    const table = within(simResult).getByTestId('auto-policy-sim-table');
    expect(table.textContent).toContain('APR-2026-0142');
    expect(table.textContent).toContain('read_file');
    expect(table.textContent).toContain('APR-2026-0145');
    expect(table.textContent).toContain('git_status');
  });

  it('resets a tripped circuit breaker after confirmation and transitions banner to healthy', async () => {
    const healedRule: ApprovalAutoPolicyRule = {
      ...SAMPLE_RULE_TRIPPED,
      breakerTripped: false,
      breakerTrippedReason: null,
    };
    api.resetAutoPolicyBreaker.mockResolvedValue(healedRule);

    render(<ApprovalAutoPolicyPanel canManage />);

    const resetBtn = await screen.findByTestId(
      `banner-reset-breaker-${SAMPLE_RULE_TRIPPED.id}`,
    );
    fireEvent.click(resetBtn);

    const confirmBtns = await screen.findAllByRole('button', {
      name: 'Reset Circuit Breaker',
    });
    const okBtn = confirmBtns.find((btn) =>
      btn.className.includes('ant-btn-primary'),
    );
    expect(okBtn).toBeDefined();
    fireEvent.click(okBtn!);

    await waitFor(() => {
      expect(api.resetAutoPolicyBreaker).toHaveBeenCalledWith(
        SAMPLE_RULE_TRIPPED.id,
      );
    });

    await waitFor(() => {
      expect(
        screen
          .getByTestId('auto-policy-breaker-banner')
          .getAttribute('data-state'),
      ).toBe('healthy');
    });
  });

  it('toggles rule enabled status, deletes a rule after confirmation, and creates via drawer', async () => {
    api.updateAutoPolicyRule.mockResolvedValue({
      ...SAMPLE_RULE_ACTIVE,
      enabled: false,
    });
    api.deleteAutoPolicyRule.mockResolvedValue({
      deleted: true,
      id: SAMPLE_RULE_TRIPPED.id,
    });
    api.createAutoPolicyRule.mockResolvedValue({
      ...SAMPLE_RULE_ACTIVE,
      id: '44444444-4444-4444-8444-444444444444',
      name: 'Audit Log Reader',
      enabled: false,
    });

    render(<ApprovalAutoPolicyPanel canManage />);

    const toggle = await screen.findByTestId(
      `rule-toggle-${SAMPLE_RULE_ACTIVE.id}`,
    );
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(api.updateAutoPolicyRule).toHaveBeenCalledWith(
        SAMPLE_RULE_ACTIVE.id,
        { enabled: false },
      );
    });

    // Delete tripped rule via Popconfirm
    fireEvent.click(
      screen.getByTestId(`rule-delete-btn-${SAMPLE_RULE_TRIPPED.id}`),
    );
    const deleteConfirmBtns = await screen.findAllByRole('button', {
      name: 'Delete',
    });
    const deleteOkBtn = deleteConfirmBtns.find((btn) =>
      btn.className.includes('ant-btn-primary'),
    );
    expect(deleteOkBtn).toBeDefined();
    fireEvent.click(deleteOkBtn!);

    await waitFor(() => {
      expect(api.deleteAutoPolicyRule).toHaveBeenCalledWith(
        SAMPLE_RULE_TRIPPED.id,
      );
    });

    // Open New Policy Rule drawer & submit
    fireEvent.click(screen.getByTestId('auto-policy-new-rule-btn'));

    const nameInput = await screen.findByTestId('auto-policy-name-input');
    fireEvent.change(nameInput, { target: { value: 'Audit Log Reader' } });

    const patternsInput = screen.getByTestId('auto-policy-patterns-input');
    fireEvent.change(patternsInput, {
      target: { value: 'read_audit_*, list_events' },
    });

    expect(
      screen.getByTestId('auto-policy-risk-invariant-alert'),
    ).toBeTruthy();

    fireEvent.click(screen.getByTestId('auto-policy-drawer-save-btn'));

    await waitFor(() => {
      expect(api.createAutoPolicyRule).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Audit Log Reader',
          enabled: false,
          action: 'auto_approve',
          matchConditions: expect.objectContaining({
            toolPatterns: ['read_audit_*', 'list_events'],
            maxRiskLevel: 'low',
            readOnlyOnly: true,
          }),
        }),
      );
    });
  });

  it('previews a preset in the customize drawer and hides mutations when canManage is false', async () => {
    const { unmount } = render(<ApprovalAutoPolicyPanel canManage />);

    const previewBtn = await screen.findByTestId(
      'preview-preset-btn-elevated-change',
    );
    fireEvent.click(previewBtn);

    const nameInput = (await screen.findByTestId(
      'auto-policy-name-input',
    )) as HTMLInputElement;
    expect(nameInput.value).toBe('Elevated Change (Cosign Required)');
    const patternsInput = screen.getByTestId(
      'auto-policy-patterns-input',
    ) as HTMLTextAreaElement;
    expect(patternsInput.value).toContain('deploy_*');
    // High/critical cosign preset does not show the auto_approve risk clamp banner
    expect(
      screen.queryByTestId('auto-policy-risk-invariant-alert'),
    ).toBeNull();

    unmount();

    render(<ApprovalAutoPolicyPanel canManage={false} />);

    await waitFor(() => {
      expect(screen.getAllByTestId('auto-policy-rule-card')).toHaveLength(2);
    });

    expect(screen.queryByTestId('auto-policy-new-rule-btn')).toBeNull();
    expect(screen.queryByTestId('apply-preset-btn-read-only')).toBeNull();
    expect(
      screen.queryByTestId(`rule-delete-btn-${SAMPLE_RULE_ACTIVE.id}`),
    ).toBeNull();
    expect(
      screen.queryByTestId(`banner-reset-breaker-${SAMPLE_RULE_TRIPPED.id}`),
    ).toBeNull();
    expect(
      (
        screen.getByTestId(
          `rule-toggle-${SAMPLE_RULE_ACTIVE.id}`,
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId('auto-policy-simulate-btn') as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (
        screen.getByTestId(
          `rule-simulate-btn-${SAMPLE_RULE_ACTIVE.id}`,
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByTestId('auto-policy-simulate-btn'));
    fireEvent.click(
      screen.getByTestId(`rule-simulate-btn-${SAMPLE_RULE_ACTIVE.id}`),
    );
    expect(api.simulateAutoPolicyRule).not.toHaveBeenCalled();
  });

  it('aborts in-flight simulation and resets simResult when projectId changes or unmounts', async () => {
    let resolveFirst!: (value: HistoricalReplayResult) => void;
    let firstSignal: AbortSignal | undefined;

    api.simulateAutoPolicyRule.mockImplementation((_id, _body, signal) => {
      firstSignal = signal;
      return new Promise((resolve) => {
        resolveFirst = resolve;
      });
    });

    const { rerender, unmount } = render(
      <ApprovalAutoPolicyPanel
        canManage
        projectId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByTestId('auto-policy-rule-card')).toHaveLength(2);
    });

    fireEvent.click(screen.getByTestId('auto-policy-simulate-btn'));
    await waitFor(() => {
      expect(firstSignal).toBeDefined();
    });
    expect(firstSignal?.aborted).toBe(false);

    // Switch projectId -> aborts previous simulation and clears simResult
    rerender(
      <ApprovalAutoPolicyPanel
        canManage
        projectId="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      />,
    );

    expect(firstSignal?.aborted).toBe(true);
    expect(screen.queryByTestId('auto-policy-sim-result')).toBeNull();

    // Late resolution from previous project must NOT populate simResult
    await act(async () => {
      resolveFirst(SAMPLE_REPLAY);
      await Promise.resolve();
    });
    expect(screen.queryByTestId('auto-policy-sim-result')).toBeNull();

    // Start new simulation and unmount -> aborts cleanly
    fireEvent.click(screen.getByTestId('auto-policy-simulate-btn'));
    await waitFor(() => {
      expect(api.simulateAutoPolicyRule).toHaveBeenCalledTimes(2);
    });
    const secondSignal = firstSignal;
    expect(secondSignal?.aborted).toBe(false);
    unmount();
    expect(secondSignal?.aborted).toBe(true);
  });
});
