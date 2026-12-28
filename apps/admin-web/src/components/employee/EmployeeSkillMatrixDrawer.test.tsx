// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CanceledError } from 'axios';
import { ConfigProvider, theme as antdTheme } from 'antd';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { client } from '../../api/client';
import { setLanguage } from '../../i18n';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import EmployeeSkillMatrixDrawerDefault, {
  EmployeeSkillMatrixDrawer,
} from './EmployeeSkillMatrixDrawer';
import {
  buildHandoverChecklistMarkdown,
  filterMatrixView,
  resolveCellTone,
  type HandoverPlanResponseDto,
  type SkillMatrixResponseDto,
} from './employeeSkillMatrixTypes';

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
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
  copyText: vi.fn(),
}));

const mockedGet = vi.mocked(client.get);
const mockedPost = vi.mocked(client.post);
const mockedCopyText = vi.mocked(copyText);

const EMP_SRE = '11111111-1111-4111-8111-111111111111';
const EMP_BACKUP = '22222222-2222-4222-8222-222222222222';
const EMP_CLONE = '33333333-3333-4333-8333-333333333333';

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
  if (typeof window.getComputedStyle === 'function') {
    const orig = window.getComputedStyle;
    window.getComputedStyle = (elt: Element, pseudoElt?: string | null) =>
      orig(elt, pseudoElt ? undefined : undefined);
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

function makeSkillMatrix(
  overrides: Partial<SkillMatrixResponseDto> = {},
): SkillMatrixResponseDto {
  return {
    employees: [
      {
        employeeId: EMP_SRE,
        name: 'SRE On-Call Alpha',
        title: 'Production Cluster Operator',
        grade: 'L2',
        status: 'published',
        projectId: 'proj-ops',
        currentVersionId: 'ver-1',
        currentVersion: 4,
        capabilities: ['k8s-prod-deploy', 'incident-triage'],
        boundEnvironments: ['prod', 'staging'],
        envBindingCount: 4,
        activeTriggerCount: 2,
        activeTopicSubscriptionCount: 1,
        activeOrchestrationSlotCount: 1,
        activeGrantCount: 3,
        spofCount: 2,
        isSpofOwner: true,
      },
      {
        employeeId: EMP_BACKUP,
        name: 'Release Guard Beta',
        title: 'Staging & Incident Responder',
        grade: 'L1',
        status: 'published',
        projectId: 'proj-ops',
        currentVersionId: 'ver-2',
        currentVersion: 2,
        capabilities: ['incident-triage', 'log-audit'],
        boundEnvironments: ['staging', 'dev'],
        envBindingCount: 2,
        activeTriggerCount: 1,
        activeTopicSubscriptionCount: 0,
        activeOrchestrationSlotCount: 0,
        activeGrantCount: 2,
        spofCount: 0,
        isSpofOwner: false,
      },
      {
        employeeId: EMP_CLONE,
        name: 'Release Guard Gamma',
        title: 'Log & Incident Responder',
        grade: 'L1',
        status: 'published',
        projectId: 'proj-ops',
        currentVersionId: 'ver-3',
        currentVersion: 1,
        capabilities: ['incident-triage', 'log-audit'],
        boundEnvironments: ['staging', 'dev'],
        envBindingCount: 2,
        activeTriggerCount: 0,
        activeTopicSubscriptionCount: 0,
        activeOrchestrationSlotCount: 0,
        activeGrantCount: 1,
        spofCount: 0,
        isSpofOwner: false,
      },
    ],
    capabilityColumns: [
      {
        key: 'k8s-prod-deploy',
        label: 'Kubernetes Prod Deploy',
        kind: 'mcp',
        visibility: 'project',
        enabled: true,
        declared: true,
        activeEmployeeCount: 1,
        environmentsCovered: ['prod', 'staging'],
        coverageStatus: 'single_point',
      },
      {
        key: 'incident-triage',
        label: 'Incident Triage',
        kind: 'skill',
        visibility: 'global',
        enabled: true,
        declared: true,
        activeEmployeeCount: 3,
        environmentsCovered: ['prod', 'staging', 'dev'],
        coverageStatus: 'redundant',
      },
      {
        key: 'log-audit',
        label: 'Log Audit',
        kind: 'skill',
        visibility: 'global',
        enabled: true,
        declared: true,
        activeEmployeeCount: 2,
        environmentsCovered: ['staging', 'dev'],
        coverageStatus: 'redundant',
      },
      {
        key: 'dr-failover',
        label: 'DR Failover',
        kind: 'template',
        visibility: 'global',
        enabled: true,
        declared: true,
        activeEmployeeCount: 0,
        environmentsCovered: [],
        coverageStatus: 'gap',
      },
    ],
    cells: [
      {
        employeeId: EMP_SRE,
        capabilityKey: 'k8s-prod-deploy',
        environments: ['prod', 'staging'],
        hasProd: true,
        isSoleCapabilityCarrier: true,
      },
      {
        employeeId: EMP_SRE,
        capabilityKey: 'incident-triage',
        environments: ['prod', 'staging'],
        hasProd: true,
        isSoleCapabilityCarrier: false,
      },
      {
        employeeId: EMP_BACKUP,
        capabilityKey: 'incident-triage',
        environments: ['staging', 'dev'],
        hasProd: false,
        isSoleCapabilityCarrier: false,
      },
      {
        employeeId: EMP_BACKUP,
        capabilityKey: 'log-audit',
        environments: ['staging', 'dev'],
        hasProd: false,
        isSoleCapabilityCarrier: false,
      },
      {
        employeeId: EMP_CLONE,
        capabilityKey: 'incident-triage',
        environments: ['staging', 'dev'],
        hasProd: false,
        isSoleCapabilityCarrier: false,
      },
      {
        employeeId: EMP_CLONE,
        capabilityKey: 'log-audit',
        environments: ['staging', 'dev'],
        hasProd: false,
        isSoleCapabilityCarrier: false,
      },
    ],
    spofs: [
      {
        id: 'spof-cron-1',
        kind: 'cron_trigger',
        resourceId: 'trig-prod-health',
        resourceName: 'Prod Canary Health Sweep',
        environment: 'prod',
        ownerEmployeeId: EMP_SRE,
        ownerEmployeeName: 'SRE On-Call Alpha',
        busFactor: 1,
        severity: 'critical',
        requiredCapabilities: ['k8s-prod-deploy'],
        qualifiedBackupCount: 0,
        recommendedBackupEmployeeIds: [],
        detail: 'Sole employee assigned to production canary rollback schedule.',
      },
      {
        id: 'spof-orch-1',
        kind: 'orchestration_slot',
        resourceId: 'orch-incident-desk',
        resourceName: 'P0 Incident Orchestrator Slot',
        environment: 'prod',
        ownerEmployeeId: EMP_SRE,
        ownerEmployeeName: 'SRE On-Call Alpha',
        busFactor: 1,
        severity: 'high',
        requiredCapabilities: ['incident-triage'],
        qualifiedBackupCount: 1,
        recommendedBackupEmployeeIds: [EMP_BACKUP],
        detail: 'Only one published employee currently bound to prod triage slot.',
      },
    ],
    overlapPairs: [
      {
        employeeAId: EMP_BACKUP,
        employeeAName: 'Release Guard Beta',
        employeeBId: EMP_CLONE,
        employeeBName: 'Release Guard Gamma',
        jaccardPct: 92,
        capabilityOverlapPct: 100,
        environmentOverlapPct: 100,
        sharedCapabilities: ['incident-triage', 'log-audit'],
        sharedEnvironments: ['staging', 'dev'],
        uniqueToA: [],
        uniqueToB: [],
        consolidationCandidate: true,
        recommendation:
          'Consider consolidating triggers onto Release Guard Beta and retiring the duplicate role.',
      },
    ],
    coverageGaps: [
      {
        capabilityKey: 'dr-failover',
        label: 'DR Failover',
        kind: 'template',
        visibility: 'global',
        severity: 'high',
        owner: 'sre-team',
        backer: null,
        draftEmployeeCount: 1,
        reason: 'Declared in catalog with 0 published employees carrying it.',
      },
    ],
    summary: {
      totalEmployees: 3,
      activeEmployees: 3,
      declaredCapabilities: 4,
      coveredCapabilities: 3,
      coverageRatePct: 75,
      spofCount: 2,
      criticalSpofCount: 1,
      overlapPairCount: 1,
      coverageGapCount: 1,
      prodEmployeesCount: 1,
      scopedToGrants: false,
    },
    degradedSources: [],
    generatedAt: '2026-12-27T04:00:00.000Z',
    ...overrides,
  };
}

function makeBlockedHandoverPlan(
  overrides: Partial<HandoverPlanResponseDto> = {},
): HandoverPlanResponseDto {
  return {
    dryRun: true,
    action: 'pause',
    reason: 'Planned maintenance window',
    targetEmployee: {
      employeeId: EMP_SRE,
      name: 'SRE On-Call Alpha',
      title: 'Production Cluster Operator',
      grade: 'L2',
      status: 'published',
      projectId: 'proj-ops',
      currentVersion: 4,
      capabilities: ['k8s-prod-deploy', 'incident-triage'],
      boundEnvironments: ['prod', 'staging'],
    },
    safeToPause: false,
    readiness: 'blocked',
    summary: {
      totalChecklistItems: 2,
      blockerCount: 1,
      warningCount: 1,
      activeTriggerCount: 2,
      activeTopicSubscriptionCount: 1,
      activeOrchestrationSlotCount: 1,
      activeEnvBindingCount: 4,
      activeGrantCount: 3,
      qualifiedCandidateCount: 1,
    },
    blockers: [
      {
        code: 'PROD_CRON_NO_BACKUP',
        itemId: 'chk-1',
        category: 'cron_trigger',
        resourceName: 'Prod Canary Health Sweep',
        environment: 'prod',
        severity: 'critical',
        message: 'No backup employee carries k8s-prod-deploy in prod environment.',
        missingCapabilities: ['k8s-prod-deploy'],
      },
    ],
    checklist: [
      {
        id: 'chk-1',
        category: 'cron_trigger',
        resourceId: 'trig-prod-health',
        resourceName: 'Prod Canary Health Sweep',
        environment: 'prod',
        priority: 'critical',
        hasQualifiedReplacement: false,
        isBlocker: true,
        requiredCapabilities: ['k8s-prod-deploy'],
        recommendedReplacementId: null,
        recommendedReplacementName: null,
        recommendedOverlapPct: null,
        actionRequired:
          'Grant k8s-prod-deploy and prod env bindings to a backup employee before pausing.',
        metadata: {},
      },
      {
        id: 'chk-2',
        category: 'orchestration_slot',
        resourceId: 'orch-incident-desk',
        resourceName: 'P0 Incident Orchestrator Slot',
        environment: 'prod',
        priority: 'high',
        hasQualifiedReplacement: true,
        isBlocker: false,
        requiredCapabilities: ['incident-triage'],
        recommendedReplacementId: EMP_BACKUP,
        recommendedReplacementName: 'Release Guard Beta',
        recommendedOverlapPct: 86,
        actionRequired: 'Reassign orchestration slot to Release Guard Beta.',
        metadata: {},
      },
    ],
    candidates: [
      {
        employeeId: EMP_BACKUP,
        name: 'Release Guard Beta',
        title: 'Staging & Incident Responder',
        grade: 'L1',
        status: 'published',
        capabilityOverlapPct: 86,
        environmentMatchPct: 50,
        compositeScore: 78,
        qualified: true,
        sharedCapabilities: ['incident-triage'],
        missingCapabilities: ['k8s-prod-deploy'],
        boundEnvironments: ['staging', 'dev'],
        missingEnvironments: ['prod'],
        currentLoadCount: 1,
      },
      {
        employeeId: EMP_CLONE,
        name: 'Release Guard Gamma',
        title: 'Log & Incident Responder',
        grade: 'L1',
        status: 'published',
        capabilityOverlapPct: 55,
        environmentMatchPct: 50,
        compositeScore: 53,
        qualified: false,
        sharedCapabilities: ['incident-triage'],
        missingCapabilities: ['k8s-prod-deploy'],
        boundEnvironments: ['staging', 'dev'],
        missingEnvironments: ['prod'],
        currentLoadCount: 0,
      },
    ],
    degradedSources: [],
    generatedAt: '2026-12-27T04:05:00.000Z',
    ...overrides,
  };
}

describe('EmployeeSkillMatrixDrawer', () => {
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

  it('exports both named and default drawer component for React.lazy', () => {
    expect(EmployeeSkillMatrixDrawerDefault).toBe(EmployeeSkillMatrixDrawer);
  });

  it('does not fetch matrix while closed and fetches on open with KPI strip and heatmap cells', async () => {
    mockedGet.mockResolvedValueOnce(makeSkillMatrix());
    const onClose = vi.fn();

    const { rerender } = renderWithTheme(
      <EmployeeSkillMatrixDrawer open={false} canManage onClose={onClose} />,
    );
    expect(mockedGet).not.toHaveBeenCalled();

    rerender(
      <ConfigProvider theme={{ algorithm: antdTheme.defaultAlgorithm }}>
        <EmployeeSkillMatrixDrawer open canManage onClose={onClose} />
      </ConfigProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('skill-matrix-heatmap-table')).toBeTruthy();
    });

    expect(mockedGet).toHaveBeenCalledWith(
      '/employees/skill-matrix',
      expect.objectContaining({
        params: expect.objectContaining({
          status: 'published',
          spofOnly: false,
          overlapThresholdPct: 80,
        }),
        skipGlobalToast: true,
      }),
    );

    // KPI strip values
    expect(
      within(screen.getByTestId('skill-matrix-kpi-employees')).getByText('3'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('skill-matrix-kpi-spofs')).getByText('2'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('skill-matrix-kpi-overlaps')).getByText('1'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('skill-matrix-kpi-gaps')).getByText('1'),
    ).toBeTruthy();

    // Heatmap cell env badges & SPOF marker
    const spofCell = screen.getByTestId(
      `matrix-cell-${EMP_SRE}-k8s-prod-deploy`,
    );
    expect(within(spofCell).getByText('prod')).toBeTruthy();
    expect(within(spofCell).getByText('staging')).toBeTruthy();
    expect(within(spofCell).getByText('SPOF')).toBeTruthy();
  });

  it('filters heatmap by capability search and re-queries on SPOF-only toggle', async () => {
    const fullMatrix = makeSkillMatrix();
    const spofOnlyMatrix = makeSkillMatrix({
      employees: [fullMatrix.employees[0]],
      cells: fullMatrix.cells.filter((c) => c.employeeId === EMP_SRE),
    });

    mockedGet
      .mockResolvedValueOnce(fullMatrix)
      .mockResolvedValueOnce(spofOnlyMatrix);

    renderWithTheme(
      <EmployeeSkillMatrixDrawer open canManage onClose={vi.fn()} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('skill-matrix-heatmap-table')).toBeTruthy();
    });

    // Filter by capability key
    const searchInput = screen.getByTestId('skill-matrix-search');
    fireEvent.change(searchInput, { target: { value: 'k8s-prod-deploy' } });

    expect(screen.getByTestId('matrix-col-k8s-prod-deploy')).toBeTruthy();
    expect(screen.queryByTestId('matrix-col-log-audit')).toBeNull();
    expect(screen.getByTestId(`matrix-row-${EMP_SRE}`)).toBeTruthy();
    expect(screen.queryByTestId(`matrix-row-${EMP_CLONE}`)).toBeNull();

    // Clear search then enable SPOF-only toggle -> calls backend with spofOnly: true
    fireEvent.change(searchInput, { target: { value: '' } });
    fireEvent.click(screen.getByTestId('skill-matrix-spof-toggle'));

    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalledWith(
        '/employees/skill-matrix',
        expect.objectContaining({
          params: expect.objectContaining({ spofOnly: true }),
        }),
      );
    });
  });

  it('renders SPOF & Overlap Insights tab and jumps to Handover Planner for SPOF owner', async () => {
    mockedGet.mockResolvedValueOnce(makeSkillMatrix());

    renderWithTheme(
      <EmployeeSkillMatrixDrawer open canManage onClose={vi.fn()} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('skill-matrix-tab-insights')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('skill-matrix-tab-insights'));

    await waitFor(() => {
      expect(screen.getByTestId('skill-matrix-insights-tab')).toBeTruthy();
    });

    // SPOF cards visible
    expect(screen.getByTestId('spof-card-spof-cron-1')).toBeTruthy();
    expect(screen.getByText('Prod Canary Health Sweep')).toBeTruthy();
    expect(screen.getByText('P0 Incident Orchestrator Slot')).toBeTruthy();

    // >= 80% overlap pair visible
    const pairCard = screen.getByTestId(
      `overlap-pair-${EMP_BACKUP}-${EMP_CLONE}`,
    );
    expect(within(pairCard).getByText('Jaccard 92%')).toBeTruthy();
    expect(within(pairCard).getByText('Consolidation Candidate')).toBeTruthy();

    // Coverage gap visible
    const gapsList = screen.getByTestId('coverage-gaps-list');
    expect(gapsList).toBeTruthy();
    expect(within(gapsList).getByText('DR Failover')).toBeTruthy();

    // Jump from SPOF card to Handover Planner
    const planBtn = within(screen.getByTestId('spof-card-spof-cron-1')).getByRole(
      'button',
      { name: /Plan Handover/i },
    );
    fireEvent.click(planBtn);

    await waitFor(() => {
      expect(screen.getByTestId('skill-matrix-handover-tab')).toBeTruthy();
    });
  });

  it('strictly disables Generate Safe Handover Plan button with tooltip when !canManage', async () => {
    mockedGet.mockResolvedValueOnce(makeSkillMatrix());

    renderWithTheme(
      <EmployeeSkillMatrixDrawer
        open
        canManage={false}
        initialEmployeeId={EMP_SRE}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('skill-matrix-tab-handover')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('skill-matrix-tab-handover'));

    await waitFor(() => {
      expect(screen.getByTestId('generate-handover-plan-btn')).toBeTruthy();
    });

    const generateBtn = screen.getByTestId(
      'generate-handover-plan-btn',
    ) as HTMLButtonElement;
    expect(generateBtn.disabled).toBe(true);
    expect(screen.getByTestId('generate-handover-tooltip-wrap')).toBeTruthy();
    expect(screen.getByTestId('handover-admin-only-notice')).toBeTruthy();

    // Attempting to click never invokes POST
    fireEvent.click(generateBtn);
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('generates safe handover plan for ADMIN, displays blockers, ranked candidate bars, and copies Markdown checklist', async () => {
    mockedGet.mockResolvedValueOnce(makeSkillMatrix());
    mockedPost.mockResolvedValueOnce(makeBlockedHandoverPlan());
    mockedCopyText.mockResolvedValueOnce(true);

    renderWithTheme(
      <EmployeeSkillMatrixDrawer
        open
        canManage
        initialEmployeeId={EMP_SRE}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('skill-matrix-tab-handover')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('skill-matrix-tab-handover'));

    await waitFor(() => {
      expect(screen.getByTestId('generate-handover-plan-btn')).toBeTruthy();
    });

    const reasonInput = screen.getByTestId('handover-reason-input');
    fireEvent.change(reasonInput, {
      target: { value: 'Planned maintenance window' },
    });

    const generateBtn = screen.getByTestId(
      'generate-handover-plan-btn',
    ) as HTMLButtonElement;
    expect(generateBtn.disabled).toBe(false);
    fireEvent.click(generateBtn);

    await waitFor(() => {
      expect(screen.getByTestId('handover-verdict-banner')).toBeTruthy();
    });

    expect(mockedPost).toHaveBeenCalledWith(
      `/employees/skill-matrix/${encodeURIComponent(EMP_SRE)}/handover-plan`,
      expect.objectContaining({
        action: 'pause',
        includeDraftCandidates: false,
        minOverlapPct: 50,
        reason: 'Planned maintenance window',
      }),
      expect.objectContaining({ skipGlobalToast: true }),
    );

    // Verdict banner
    const verdictBanner = screen.getByTestId('handover-verdict-banner');
    expect(verdictBanner.getAttribute('data-safe-to-pause')).toBe('false');
    expect(verdictBanner.getAttribute('data-readiness')).toBe('blocked');
    expect(within(verdictBanner).getByText('safeToPause: false')).toBeTruthy();

    // Hard blockers
    const blockerCard = screen.getByTestId('handover-blocker-chk-1');
    expect(within(blockerCard).getByText('PROD_CRON_NO_BACKUP')).toBeTruthy();
    expect(within(blockerCard).getByText('k8s-prod-deploy')).toBeTruthy();

    // Ranked replacement candidates with % capability match bars
    const cand1 = screen.getByTestId(`handover-candidate-${EMP_BACKUP}`);
    expect(within(cand1).getByText('#1')).toBeTruthy();
    expect(within(cand1).getByText('Release Guard Beta')).toBeTruthy();
    const capBar1 = screen.getByTestId(`candidate-cap-bar-${EMP_BACKUP}`);
    expect(within(capBar1).getByText('86%')).toBeTruthy();
    expect(
      within(capBar1).getByRole('progressbar').getAttribute('aria-valuenow'),
    ).toBe('86');

    const cand2 = screen.getByTestId(`handover-candidate-${EMP_CLONE}`);
    expect(within(cand2).getByText('#2')).toBeTruthy();
    expect(
      within(screen.getByTestId(`candidate-cap-bar-${EMP_CLONE}`)).getByText(
        '55%',
      ),
    ).toBeTruthy();

    // Copy handover checklist
    fireEvent.click(screen.getByTestId('copy-handover-checklist-btn'));
    await waitFor(() => {
      expect(mockedCopyText).toHaveBeenCalledTimes(1);
    });
    const copiedMarkdown = mockedCopyText.mock.calls[0][0];
    expect(copiedMarkdown).toContain('# Safe Handover Checklist: SRE On-Call Alpha');
    expect(copiedMarkdown).toContain('safeToPause=false');
    expect(copiedMarkdown).toContain('PROD_CRON_NO_BACKUP');
    expect(copiedMarkdown).toContain('Release Guard Beta');
    expect(copiedMarkdown).toContain('Capability Match: 86%');
    expect(copiedMarkdown).toContain('- [ ] [BLOCKER]');
    expect(message.success).toHaveBeenCalled();
  });

  it('renders safeToPause=true verdict and supports Chinese bilingual locale + error retry', async () => {
    await setLanguage('zh');
    mockedGet
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockResolvedValueOnce(makeSkillMatrix());
    mockedPost.mockResolvedValueOnce(
      makeBlockedHandoverPlan({
        safeToPause: true,
        readiness: 'safe',
        blockers: [],
        checklist: [],
        summary: {
          totalChecklistItems: 0,
          blockerCount: 0,
          warningCount: 0,
          activeTriggerCount: 0,
          activeTopicSubscriptionCount: 0,
          activeOrchestrationSlotCount: 0,
          activeEnvBindingCount: 0,
          activeGrantCount: 0,
          qualifiedCandidateCount: 1,
        },
      }),
    );

    renderWithTheme(
      <EmployeeSkillMatrixDrawer
        open
        canManage
        initialEmployeeId={EMP_SRE}
        onClose={vi.fn()}
      />,
      true,
    );

    // Initial load fails -> StateError shown
    await waitFor(() => {
      expect(screen.getByText('加载技能矩阵失败')).toBeTruthy();
    });

    // Click Retry -> succeeds in zh locale
    const retryBtn = screen.getByRole('button', { name: /重试|Retry/i });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByText('覆盖热力矩阵')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('skill-matrix-tab-handover'));
    await waitFor(() => {
      expect(screen.getByTestId('generate-handover-plan-btn')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('generate-handover-plan-btn'));

    await waitFor(() => {
      const verdict = screen.getByTestId('handover-verdict-banner');
      expect(verdict.getAttribute('data-safe-to-pause')).toBe('true');
      expect(verdict.getAttribute('data-readiness')).toBe('safe');
    });
  });

  it('pure helpers and static admin-web invariants stay clean', () => {
    // Pure helper unit checks
    expect(resolveCellTone(undefined)).toBe('empty');
    expect(
      resolveCellTone({
        employeeId: EMP_SRE,
        capabilityKey: 'k8s',
        environments: ['prod'],
        hasProd: true,
        isSoleCapabilityCarrier: true,
      }),
    ).toBe('spof-prod');
    expect(
      resolveCellTone({
        employeeId: EMP_BACKUP,
        capabilityKey: 'log',
        environments: ['dev'],
        hasProd: false,
        isSoleCapabilityCarrier: false,
      }),
    ).toBe('nonprod');

    const filtered = filterMatrixView(makeSkillMatrix(), 'beta', false);
    expect(filtered.employees.map((e) => e.employeeId)).toEqual([EMP_BACKUP]);

    const zhMd = buildHandoverChecklistMarkdown(makeBlockedHandoverPlan(), 'zh');
    expect(zhMd).toContain('# 数字员工安全交接清单：SRE On-Call Alpha');
    expect(zhMd).toContain('PROD_CRON_NO_BACKUP');

    // Static guard: CSS uses zero `transition: all` and honors prefers-reduced-motion
    const cssSource = readFileSync(
      join(__dirname, 'employee-skill-matrix.css'),
      'utf8',
    );
    expect(cssSource).not.toMatch(/transition\s*:\s*all\b/i);
    expect(cssSource).toContain('@media (prefers-reduced-motion: reduce)');
    expect(cssSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    // Static guard: src/api/employeeSkillMatrix.ts has zero standalone export interface/type declarations
    const apiSource = readFileSync(
      join(__dirname, '../../api/employeeSkillMatrix.ts'),
      'utf8',
    );
    expect(apiSource).not.toMatch(/^\s*export\s+interface\s+/m);
    expect(apiSource).not.toMatch(/^\s*export\s+type\s+\w+\s*=/m);
  });

  it('aborts stale handover requests on employee switch or close and ignores out-of-order responses', async () => {
    mockedGet.mockResolvedValue(makeSkillMatrix());

    let resolveFirst!: (val: HandoverPlanResponseDto) => void;
    let resolveSecond!: (val: HandoverPlanResponseDto) => void;
    let rejectThird!: (err: unknown) => void;
    const capturedSignals: Array<AbortSignal | undefined> = [];

    mockedPost
      .mockImplementationOnce((_url, _body, config) => {
        capturedSignals.push((config as { signal?: AbortSignal })?.signal);
        return new Promise<HandoverPlanResponseDto>((resolve) => {
          resolveFirst = resolve;
        });
      })
      .mockImplementationOnce((_url, _body, config) => {
        capturedSignals.push((config as { signal?: AbortSignal })?.signal);
        return new Promise<HandoverPlanResponseDto>((resolve) => {
          resolveSecond = resolve;
        });
      })
      .mockImplementationOnce((_url, _body, config) => {
        capturedSignals.push((config as { signal?: AbortSignal })?.signal);
        return new Promise<HandoverPlanResponseDto>((_resolve, reject) => {
          rejectThird = reject;
        });
      });

    const onClose = vi.fn();
    const { rerender } = renderWithTheme(
      <EmployeeSkillMatrixDrawer
        open
        canManage
        initialEmployeeId={EMP_SRE}
        onClose={onClose}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('skill-matrix-tab-handover')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('skill-matrix-tab-handover'));
    await waitFor(() => {
      expect(screen.getByTestId('generate-handover-plan-btn')).toBeTruthy();
    });

    // Launch request #1 for EMP_SRE
    fireEvent.click(screen.getByTestId('generate-handover-plan-btn'));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledTimes(1);
    });
    expect(capturedSignals[0]).toBeInstanceOf(AbortSignal);
    expect(capturedSignals[0]?.aborted).toBe(false);

    // Switch initialEmployeeId to EMP_BACKUP while request #1 is still pending
    rerender(
      <ConfigProvider theme={{ algorithm: antdTheme.defaultAlgorithm }}>
        <EmployeeSkillMatrixDrawer
          open
          canManage
          initialEmployeeId={EMP_BACKUP}
          onClose={onClose}
        />
      </ConfigProvider>,
    );

    await waitFor(() => {
      expect(capturedSignals[0]?.aborted).toBe(true);
    });

    // Launch request #2 for EMP_BACKUP
    fireEvent.click(screen.getByTestId('generate-handover-plan-btn'));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledTimes(2);
    });

    // Resolve request #2 first (safeToPause=true)
    resolveSecond(
      makeBlockedHandoverPlan({
        targetEmployee: {
          employeeId: EMP_BACKUP,
          name: 'Release Guard Beta',
          title: 'Staging & Incident Responder',
          grade: 'L1',
          status: 'published',
          projectId: 'proj-ops',
          currentVersion: 1,
          capabilities: ['incident-triage', 'log-audit'],
          boundEnvironments: ['staging', 'dev'],
        },
        safeToPause: true,
        readiness: 'safe',
        blockers: [],
        checklist: [],
      }),
    );

    await waitFor(() => {
      const verdict = screen.getByTestId('handover-verdict-banner');
      expect(verdict.getAttribute('data-safe-to-pause')).toBe('true');
      expect(verdict.getAttribute('data-readiness')).toBe('safe');
    });

    // Stale request #1 resolves late (safeToPause=false) -> MUST NOT overwrite EMP_BACKUP plan
    resolveFirst(makeBlockedHandoverPlan());
    await waitFor(() => {
      const verdict = screen.getByTestId('handover-verdict-banner');
      expect(verdict.getAttribute('data-safe-to-pause')).toBe('true');
      expect(verdict.getAttribute('data-readiness')).toBe('safe');
    });

    // Launch request #3, then close drawer before it settles -> aborts & suppresses cancel error toast
    fireEvent.click(screen.getByTestId('generate-handover-plan-btn'));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledTimes(3);
    });
    expect(capturedSignals[2]?.aborted).toBe(false);

    rerender(
      <ConfigProvider theme={{ algorithm: antdTheme.defaultAlgorithm }}>
        <EmployeeSkillMatrixDrawer
          open={false}
          canManage
          initialEmployeeId={EMP_BACKUP}
          onClose={onClose}
        />
      </ConfigProvider>,
    );

    await waitFor(() => {
      expect(capturedSignals[2]?.aborted).toBe(true);
    });

    rejectThird(new CanceledError('canceled'));
    await new Promise((r) => setTimeout(r, 0));
    expect(message.error).not.toHaveBeenCalled();
  });
});
