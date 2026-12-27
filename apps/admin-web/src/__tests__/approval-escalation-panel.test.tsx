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
import i18n from '../i18n';
import ApprovalEscalationPanel from '../pages/approval-center/ApprovalEscalationPanel';
import {
  computeLiveSlaTiming,
  formatDurationSeconds,
  formatOffsetMinutes,
  type ApprovalEscalationRule,
  type PendingApprovalSlaItem,
  type SimulateApprovalEscalationResult,
} from '../pages/approval-center/approvalEscalationTypes';
import {
  createEscalationRule,
  deleteEscalationRule,
  listEscalationRules,
  listPendingApprovalSla,
  simulateEscalation,
  updateEscalationRule,
} from '../api/approvalEscalation';

vi.mock('../utils/toast', () => ({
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

vi.mock('../api/approvalEscalation', () => ({
  listEscalationRules: vi.fn(),
  createEscalationRule: vi.fn(),
  updateEscalationRule: vi.fn(),
  deleteEscalationRule: vi.fn(),
  simulateEscalation: vi.fn(),
  listPendingApprovalSla: vi.fn(),
}));

const api = vi.mocked({
  listEscalationRules,
  createEscalationRule,
  updateEscalationRule,
  deleteEscalationRule,
  simulateEscalation,
  listPendingApprovalSla,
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

const SAMPLE_RULE: ApprovalEscalationRule = {
  id: 'rule-prod-1',
  name: '高危生产部署三级升级',
  description: '生产发布与数据库变更的 L1-L3 值班催办链路',
  enabled: true,
  priority: 10,
  projectId: null,
  riskLevels: ['high', 'critical'],
  toolPattern: 'deploy_*',
  tiers: [
    {
      tier: 1,
      afterMinutes: 15,
      targetType: 'oncall',
      targetRef: 'sre-primary',
      action: 'notify',
    },
    {
      tier: 2,
      afterMinutes: 60,
      targetType: 'role',
      targetRef: 'sec-lead',
      action: 'reassign',
    },
    {
      tier: 3,
      afterMinutes: 240,
      targetType: 'channel',
      targetRef: '#incident-room',
      action: 'auto_expire',
    },
  ],
  quietHours: {
    enabled: true,
    timezone: 'Asia/Shanghai',
    startHour: 22,
    endHour: 8,
    deferNonCritical: true,
  },
  createdBy: 1,
  createdAt: '2026-12-26T08:00:00.000Z',
  updatedAt: '2026-12-26T09:30:00.000Z',
};

const SAMPLE_PENDING: PendingApprovalSlaItem[] = [
  {
    approvalId: 'apr-breached-01',
    toolName: 'deploy_production',
    riskLevel: 'critical',
    createdAt: '2026-12-26T08:00:00.000Z',
    elapsedMinutes: 72,
    nextTier: 2,
    minutesUntilEscalation: 0,
    slaState: 'breached',
  },
  {
    approvalId: 'apr-warning-02',
    toolName: 'db_migrate_prod',
    riskLevel: 'high',
    createdAt: '2026-12-26T09:00:00.000Z',
    elapsedMinutes: 12,
    nextTier: 1,
    minutesUntilEscalation: 3,
    slaState: 'warning',
  },
  {
    approvalId: 'apr-ok-03',
    toolName: 'read_audit_log',
    riskLevel: 'low',
    createdAt: '2026-12-26T09:10:00.000Z',
    elapsedMinutes: 2,
    nextTier: 1,
    minutesUntilEscalation: 28,
    slaState: 'ok',
  },
];

const SAMPLE_SIMULATION: SimulateApprovalEscalationResult = {
  matchedRuleId: 'rule-prod-1',
  matchedRuleName: '高危生产部署三级升级',
  timeline: [
    {
      tier: 1,
      afterMinutes: 15,
      targetType: 'oncall',
      targetRef: 'sre-primary',
      action: 'notify',
      quietHoursDeferred: true,
    },
    {
      tier: 2,
      afterMinutes: 60,
      targetType: 'role',
      targetRef: 'sec-lead',
      action: 'reassign',
      quietHoursDeferred: false,
    },
  ],
};

function clickModalOk() {
  const modal = document.querySelector('.ant-modal');
  if (!modal) throw new Error('modal not found');
  const ok = modal.querySelector('.ant-modal-footer .ant-btn-primary');
  if (!ok) throw new Error('modal ok button not found');
  fireEvent.click(ok);
}

beforeEach(() => {
  vi.clearAllMocks();
  act(() => {
    void i18n.changeLanguage('zh');
  });
  api.listEscalationRules.mockResolvedValue({
    items: [SAMPLE_RULE],
    total: 1,
  });
  api.listPendingApprovalSla.mockResolvedValue({
    items: SAMPLE_PENDING,
  });
  api.createEscalationRule.mockResolvedValue(SAMPLE_RULE);
  api.updateEscalationRule.mockResolvedValue({
    ...SAMPLE_RULE,
    enabled: false,
  });
  api.deleteEscalationRule.mockResolvedValue({
    deleted: true,
    id: SAMPLE_RULE.id,
  });
  api.simulateEscalation.mockResolvedValue(SAMPLE_SIMULATION);
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('ApprovalEscalationPanel pure timing helpers', () => {
  it('computes live countdown drift and flips to breached at zero', () => {
    const warningItem = SAMPLE_PENDING[1]; // elapsed 12m, 3m remaining
    const t0 = computeLiveSlaTiming(warningItem, 0);
    expect(t0.elapsedSeconds).toBe(720);
    expect(t0.remainingSeconds).toBe(180);
    expect(t0.effectiveState).toBe('warning');

    const t65 = computeLiveSlaTiming(warningItem, 65);
    expect(t65.elapsedSeconds).toBe(785);
    expect(t65.remainingSeconds).toBe(115);
    expect(formatDurationSeconds(t65.remainingSeconds!)).toBe('01m 55s');

    const t200 = computeLiveSlaTiming(warningItem, 200);
    expect(t200.remainingSeconds).toBe(0);
    expect(t200.effectiveState).toBe('breached');
    expect(t200.progressPercent).toBe(100);
  });

  it('formats offset minutes cleanly across minutes, hours, and days', () => {
    expect(formatOffsetMinutes(15)).toBe('+15m');
    expect(formatOffsetMinutes(60)).toBe('+1h');
    expect(formatOffsetMinutes(90)).toBe('+1h 30m');
    expect(formatOffsetMinutes(1440)).toBe('+1d');
    expect(formatOffsetMinutes(1500)).toBe('+1d 1h');
  });
});

describe('ApprovalEscalationPanel UI', () => {
  it('renders Pending SLA Watchlist with semantic badges, KPIs, and visual L1->L2->L3 ladder', async () => {
    render(<ApprovalEscalationPanel />);

    expect(await screen.findByText('apr-breached-01')).toBeTruthy();
    expect(screen.getByText('apr-warning-02')).toBeTruthy();
    expect(screen.getByText('apr-ok-03')).toBeTruthy();

    // KPI tiles reflect pending breakdown and active rule count
    expect(
      within(screen.getByTestId('kpi-pending-count')).getByText('3'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('kpi-breached-count')).getByText('1'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('kpi-warning-count')).getByText('1'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('kpi-active-rules-count')).getByText('1 / 1'),
    ).toBeTruthy();

    // Semantic SLA badges exist for breached / warning / ok
    const badges = screen.getAllByTestId('sla-state-badge');
    const states = badges.map((el) => el.getAttribute('data-sla-state'));
    expect(states).toEqual(['breached', 'warning', 'ok']);

    // Visual ladder renders rule name, quiet-hours badge, and 3 tier chips (L1, L2, L3)
    const rulesSection = screen.getByTestId('approval-escalation-rules');
    expect(within(rulesSection).getByText('高危生产部署三级升级')).toBeTruthy();
    const quietBadge = within(rulesSection).getByTestId(
      'rule-quiet-hours-badge',
    );
    expect(quietBadge.textContent).toContain('22:00');
    expect(quietBadge.textContent).toContain('08:00');
    expect(quietBadge.textContent).toContain('Asia/Shanghai');

    const tierChips = within(rulesSection).getAllByTestId(
      'escalation-tier-chip',
    );
    expect(tierChips).toHaveLength(3);
    expect(tierChips[0].textContent).toContain('L1');
    expect(tierChips[0].textContent).toContain('+15m');
    expect(tierChips[1].textContent).toContain('L2');
    expect(tierChips[1].textContent).toContain('+1h');
    expect(tierChips[2].textContent).toContain('L3');
    expect(tierChips[2].textContent).toContain('+4h');
  });

  it('filters Pending SLA Watchlist by breached / warning / ok state', async () => {
    render(<ApprovalEscalationPanel />);
    await screen.findByText('apr-breached-01');

    const watchlist = screen.getByTestId('approval-escalation-watchlist');
    fireEvent.click(within(watchlist).getByText('已超时 (1)'));

    expect(within(watchlist).getByText('apr-breached-01')).toBeTruthy();
    expect(within(watchlist).queryByText('apr-warning-02')).toBeNull();
    expect(within(watchlist).queryByText('apr-ok-03')).toBeNull();
  });

  it('creates a new rule via modal with interactive tier builder and quiet-hours toggle', async () => {
    render(<ApprovalEscalationPanel />);
    await screen.findByText('高危生产部署三级升级');

    fireEvent.click(screen.getByTestId('create-escalation-rule-btn'));
    const modalBody = await screen.findByTestId('escalation-rule-modal-body');

    fireEvent.change(within(modalBody).getByTestId('rule-form-name'), {
      target: { value: '生产数据库紧急升级' },
    });
    fireEvent.change(within(modalBody).getByTestId('rule-form-tool-pattern'), {
      target: { value: 'db_*' },
    });

    // Add L3 tier and fill its target reference
    fireEvent.click(within(modalBody).getByTestId('add-tier-btn'));
    const tier3Ref = await within(modalBody).findByTestId('tier-target-ref-2');
    fireEvent.change(tier3Ref, { target: { value: '#db-emergency' } });

    // Toggle quiet hours ON
    fireEvent.click(within(modalBody).getByTestId('modal-quiet-hours-switch'));
    expect(
      await within(modalBody).findByTestId('modal-quiet-hours-fields'),
    ).toBeTruthy();

    clickModalOk();

    await waitFor(() =>
      expect(api.createEscalationRule).toHaveBeenCalledTimes(1),
    );
    const submitted = api.createEscalationRule.mock.calls[0][0];
    expect(submitted.name).toBe('生产数据库紧急升级');
    expect(submitted.toolPattern).toBe('db_*');
    expect(submitted.projectId).toBeNull();
    expect(submitted.tiers).toHaveLength(3);
    expect(submitted.tiers.map((t) => t.tier)).toEqual([1, 2, 3]);
    expect(submitted.tiers[2].targetRef).toBe('#db-emergency');
    expect(submitted.quietHours).toMatchObject({
      enabled: true,
      timezone: 'Asia/Shanghai',
      startHour: 22,
      endHour: 8,
      deferNonCritical: true,
    });
  });

  it('edits an existing rule and submits PATCH update', async () => {
    render(<ApprovalEscalationPanel />);
    await screen.findByText('高危生产部署三级升级');

    const rulesSection = screen.getByTestId('approval-escalation-rules');
    fireEvent.click(within(rulesSection).getByRole('button', { name: /编辑/ }));

    const modalBody = await screen.findByTestId('escalation-rule-modal-body');
    const nameInput = within(modalBody).getByTestId(
      'rule-form-name',
    ) as HTMLInputElement;
    expect(nameInput.value).toBe('高危生产部署三级升级');

    fireEvent.change(nameInput, {
      target: { value: '高危生产部署三级升级-修订版' },
    });
    clickModalOk();

    await waitFor(() =>
      expect(api.updateEscalationRule).toHaveBeenCalledTimes(1),
    );
    expect(api.updateEscalationRule.mock.calls[0][0]).toBe('rule-prod-1');
    expect(api.updateEscalationRule.mock.calls[0][1].name).toBe(
      '高危生产部署三级升级-修订版',
    );
  });

  it('simulates escalation timeline and renders quiet-hours deferral notes', async () => {
    render(<ApprovalEscalationPanel />);
    await screen.findByText('apr-breached-01');

    fireEvent.change(screen.getByTestId('sim-tool-name'), {
      target: { value: 'deploy_production' },
    });
    fireEvent.change(screen.getByTestId('sim-at-input'), {
      target: { value: '2026-12-26T23:30:00+08:00' },
    });
    fireEvent.click(screen.getByTestId('simulate-escalation-submit'));

    await waitFor(() =>
      expect(api.simulateEscalation).toHaveBeenCalledTimes(1),
    );
    expect(api.simulateEscalation).toHaveBeenCalledWith({
      riskLevel: 'high',
      toolName: 'deploy_production',
      simulatedAt: '2026-12-26T23:30:00+08:00',
    });

    const resultBox = await screen.findByTestId('escalation-simulation-result');
    expect(within(resultBox).getByText('高危生产部署三级升级')).toBeTruthy();
    const steps = within(resultBox).getAllByTestId('simulation-timeline-step');
    expect(steps).toHaveLength(2);
    expect(
      within(resultBox).getByTestId('simulation-quiet-hours-deferred'),
    ).toBeTruthy();
  });

  it('renders unmatched alert when simulator matches no rule', async () => {
    api.simulateEscalation.mockResolvedValueOnce({
      matchedRuleId: null,
      matchedRuleName: null,
      timeline: [],
    });

    render(<ApprovalEscalationPanel />);
    await screen.findByText('apr-breached-01');

    fireEvent.click(screen.getByTestId('simulate-escalation-submit'));
    const resultBox = await screen.findByTestId('escalation-simulation-result');
    expect(
      within(resultBox).getByText('未命中任何已启用的升级规则'),
    ).toBeTruthy();
  });

  it('toggles rule enabled state via PATCH and hides mutators when canManage=false', async () => {
    const { rerender } = render(<ApprovalEscalationPanel canManage />);
    await screen.findByText('高危生产部署三级升级');

    const toggle = screen.getByRole('switch', {
      name: /高危生产部署三级升级 enabled/,
    });
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(api.updateEscalationRule).toHaveBeenCalledWith('rule-prod-1', {
        enabled: false,
      }),
    );

    rerender(<ApprovalEscalationPanel canManage={false} />);
    expect(screen.queryByTestId('create-escalation-rule-btn')).toBeNull();
  });

  it('renders English copy cleanly and displays StateError when watchlist fails', async () => {
    api.listPendingApprovalSla.mockRejectedValueOnce(
      new Error('SLA service unavailable'),
    );
    act(() => {
      void i18n.changeLanguage('en');
    });

    render(<ApprovalEscalationPanel />);
    expect(await screen.findByText('Pending SLA Watchlist')).toBeTruthy();
    expect(
      screen.getByText('Escalation Rules & Visual Ladder'),
    ).toBeTruthy();
    expect(await screen.findByText('SLA service unavailable')).toBeTruthy();
    expect(screen.getByTestId('state-error')).toBeTruthy();
  });

  it('clears stale simulator toolName and projectId when clicking Test in Simulator on a rule with null toolPattern/projectId (Bug 8)', async () => {
    const WILDCARD_RULE: ApprovalEscalationRule = {
      ...SAMPLE_RULE,
      id: 'rule-global-medium',
      name: '全局中危默认升级',
      projectId: null,
      toolPattern: null,
      riskLevels: ['medium'],
    };
    api.listEscalationRules.mockResolvedValueOnce({
      items: [SAMPLE_RULE, WILDCARD_RULE],
      total: 2,
    });

    render(<ApprovalEscalationPanel />);
    await screen.findByText('全局中危默认升级');

    // Pre-populate simulator with stale toolName and projectId
    const toolInput = screen.getByTestId('sim-tool-name') as HTMLInputElement;
    const projectInput = screen.getByTestId('sim-project-id') as HTMLInputElement;
    fireEvent.change(toolInput, { target: { value: 'stale_tool_name' } });
    fireEvent.change(projectInput, {
      target: { value: '22222222-2222-4222-8222-222222222222' },
    });

    // Click "带入模拟" on the second rule (toolPattern=null, projectId=null)
    const rulesSection = screen.getByTestId('approval-escalation-rules');
    const testBtns = within(rulesSection).getAllByRole('button', {
      name: /带入模拟/,
    });
    fireEvent.click(testBtns[1]);

    await waitFor(() =>
      expect(api.simulateEscalation).toHaveBeenCalledTimes(1),
    );
    expect(api.simulateEscalation).toHaveBeenCalledWith({
      riskLevel: 'medium',
    });
    expect(toolInput.value).toBe('');
    expect(projectInput.value).toBe('');
  });
});
