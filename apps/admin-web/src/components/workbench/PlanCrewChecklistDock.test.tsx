// @vitest-environment jsdom
import { ConfigProvider, theme as antdTheme } from 'antd';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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
import { extractCrewCollisionPayload } from '../../api/planCrewMindMap';
import { setLanguage } from '../../i18n';
import { message } from '../../utils/toast';
import { InvestigationGraphTab } from './InvestigationGraphTab';
import { PlanCrewChecklistDock } from './PlanCrewChecklistDock';
import {
  computeInvestigationGraphLayout,
  computeLiveTightenedToolsDiff,
  extractStepSeqFromNode,
  type GoalControllerStatusResponse,
  type MindMapFooterResponse,
  type PlanChecklistResponse,
} from './planCrewMindMapTypes';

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

const mockedGet = vi.mocked(client.get);
const mockedPost = vi.mocked(client.post);

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';
const CARD_A = '33333333-3333-4333-8333-333333333333';
const CARD_B = '44444444-4444-4444-8444-444444444444';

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

function makeChecklist(
  overrides: Partial<PlanChecklistResponse> = {},
): PlanChecklistResponse {
  return {
    cardId: CARD_A,
    sessionId: SESSION_A,
    cardStatus: 'proposed',
    totalSteps: 2,
    approvedCount: 2,
    skippedCount: 0,
    completedCount: 0,
    failedCount: 0,
    steps: [
      {
        id: 'step-1',
        title: 'Inspect API contract',
        detail: 'Check controller DTOs and run unit tests',
        status: 'proposed',
        requiredTools: ['read_file', 'run_tests'],
        riskTier: 'read',
        updatedAt: '2026-12-27T04:00:00.000Z',
      },
      {
        id: 'step-2',
        title: 'Deploy production patch',
        detail: 'Apply hotfix to production cluster',
        status: 'proposed',
        requiredTools: ['read_file', 'deploy_prod'],
        riskTier: 'high_risk',
        updatedAt: '2026-12-27T04:01:00.000Z',
      },
    ],
    approvedStepsDigest:
      'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
    tightenedAllowedTools: ['read_file', 'run_tests', 'deploy_prod'],
    ...overrides,
  };
}

function makeGoalStatus(
  overrides: Partial<GoalControllerStatusResponse> = {},
): GoalControllerStatusResponse {
  return {
    sessionId: SESSION_A,
    exists: false,
    goalId: null,
    objective: null,
    phase: null,
    blockedReason: null,
    autoContinue: false,
    isAutonomousRunning: false,
    roundsStarted: 0,
    maxGoalRounds: 5,
    remainingRounds: 5,
    wallClockDeadlineAt: null,
    remainingMinutes: null,
    remainingMs: null,
    wallClockExceeded: false,
    pendingNudge: null,
    linkedEmployeeGoalId: null,
    lastVerdict: null,
    revision: null,
    updatedAt: null,
    degraded: false,
    ...overrides,
  };
}

function makeMindMapFooter(
  overrides: Partial<MindMapFooterResponse> = {},
): MindMapFooterResponse {
  return {
    sessionId: SESSION_A,
    goal: 'Root-cause checkout latency spike',
    nodes: [
      {
        nodeKey: 'hyp-root-step-2',
        title: 'DB pool exhaustion',
        body: 'Observed queue depth > 80 during step-2 trace',
        kind: 'hypothesis',
        status: 'open',
        parentKey: null,
      },
      {
        nodeKey: 'hyp-child-a',
        title: 'Missing index on orders',
        body: 'Verified in step-4 EXPLAIN output',
        kind: 'evidence',
        status: 'verified',
        parentKey: 'hyp-root-step-2',
      },
      {
        nodeKey: 'hyp-child-b',
        title: 'Redis TLS handshake delay',
        body: 'Latency stayed flat at 1.2ms',
        kind: 'hypothesis',
        status: 'refuted',
        parentKey: 'hyp-root-step-2',
      },
    ],
    edges: [
      { fromKey: 'hyp-root-step-2', toKey: 'hyp-child-a', rel: 'explains' },
      { fromKey: 'hyp-root-step-2', toKey: 'hyp-child-b', rel: 'relates' },
    ],
    counts: {
      total: 3,
      open: 1,
      verified: 1,
      solved: 0,
      refuted: 1,
    },
    liveFooterText:
      '[Investigation Graph: 1 open, 1 verified, 0 solved, 1 refuted | Open: DB pool exhaustion]',
    estimatedTokens: 42,
    maxTokens: 300,
    degraded: false,
    ...overrides,
  };
}

describe('Wave 57 FE-4 — PlanCrewChecklistDock & InvestigationGraphTab', () => {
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

  // ── 1. Pure domain helpers ──────────────────────────────────────────────
  it('computes real-time tightenedAllowedTools diff and extracts step seq cleanly', () => {
    const checklist = makeChecklist();
    const diff = computeLiveTightenedToolsDiff(
      checklist.steps,
      { 'step-1': 'approve', 'step-2': 'skip' },
      ['read_file', 'run_tests', 'deploy_prod'],
    );
    expect(diff.tightenedTools).toEqual(['read_file', 'run_tests']);
    expect(diff.removedTools).toEqual(['deploy_prod']);
    expect(diff.approvedCount).toBe(1);
    expect(diff.skippedCount).toBe(1);

    expect(
      extractStepSeqFromNode({
        nodeKey: 'hyp-root-step-7',
        title: 'Trace',
        body: null,
      }),
    ).toBe(7);
    expect(
      extractStepSeqFromNode({
        nodeKey: 'hyp-abc',
        title: 'Check 第 12 步 logs',
        body: null,
      }),
    ).toBe(12);
    expect(
      extractStepSeqFromNode({
        nodeKey: 'hyp-abc',
        title: 'General note',
        body: 'No numeric step reference',
      }),
    ).toBeNull();

    // Cycle-safe SVG layout test
    const layout = computeInvestigationGraphLayout(
      [
        { nodeKey: 'a', title: 'A', body: null, kind: null, status: 'open', parentKey: null },
        { nodeKey: 'b', title: 'B', body: null, kind: null, status: 'verified', parentKey: 'a' },
      ],
      [
        { fromKey: 'a', toKey: 'b', rel: 'relates' },
        { fromKey: 'b', toKey: 'a', rel: 'relates' },
      ],
      'all',
    );
    expect(layout.nodes).toHaveLength(2);
    expect(layout.edges).toHaveLength(2);
  });

  // ── 2. StepDecisions interactive checkboxes + real-time diff + Apply ───
  it('previews tightenedAllowedTools live when toggling Skip and submits POST /step-decisions', async () => {
    const checklist = makeChecklist();
    const goal = makeGoalStatus();
    const onChecklistApplied = vi.fn();

    mockedGet.mockImplementation(async (url: string) => {
      if (url.includes('/checklist')) return checklist;
      if (url.includes('/goal-controller/')) return goal;
      throw new Error(`Unexpected GET ${url}`);
    });
    mockedPost.mockResolvedValueOnce({
      ...checklist,
      approvedCount: 1,
      skippedCount: 1,
      tightenedAllowedTools: ['read_file', 'run_tests'],
      steps: [
        { ...checklist.steps[0], status: 'approved' },
        { ...checklist.steps[1], status: 'skipped' },
      ],
      checklistDirective: '[PLAN_CHECKLIST_DIRECTIVE]',
    });

    renderWithTheme(
      <PlanCrewChecklistDock
        sessionId={SESSION_A}
        cardId={CARD_A}
        onChecklistApplied={onChecklistApplied}
      />,
    );

    await screen.findByTestId('plan-crew-step-step-1');

    // Initially all 3 tools kept
    expect(screen.getByTestId('tool-diff-kept-deploy_prod')).toBeTruthy();
    expect(screen.queryByTestId('tool-diff-removed-deploy_prod')).toBeNull();

    // Toggle step-2 to Skip -> deploy_prod becomes removed, read_file stays kept
    fireEvent.click(screen.getByTestId('plan-step-skip-step-2'));

    expect(screen.getByTestId('tool-diff-removed-deploy_prod')).toBeTruthy();
    expect(screen.getByTestId('tool-diff-kept-read_file')).toBeTruthy();
    expect(screen.getByTestId('tool-diff-kept-run_tests')).toBeTruthy();

    // Click Apply Checklist
    fireEvent.click(screen.getByTestId('plan-crew-apply-checklist-btn'));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        `/agent-plan/cards/${CARD_A}/step-decisions`,
        {
          stepDecisions: [
            { stepId: 'step-1', decision: 'approve' },
            { stepId: 'step-2', decision: 'skip' },
          ],
        },
        { skipGlobalToast: true },
      );
    });
    expect(onChecklistApplied).toHaveBeenCalledTimes(1);
    expect(message.success).toHaveBeenCalled();

    // Skipping all steps triggers warning and disables apply/dispatch
    fireEvent.click(screen.getByTestId('plan-step-skip-step-1'));
    expect(screen.getByTestId('plan-crew-zero-approved-warning')).toBeTruthy();
    expect(
      (screen.getByTestId('plan-crew-apply-checklist-btn') as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId('plan-crew-dispatch-btn') as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  // ── 3. Dispatch Crew + 409 Write-Scope Collision Alert ──────────────────
  it('sends crew assignments and displays write-scope collision alert on 409 conflict', async () => {
    const checklist = makeChecklist();
    const goal = makeGoalStatus();

    mockedGet.mockImplementation(async (url: string) => {
      if (url.includes('/checklist')) return checklist;
      if (url.includes('/goal-controller/')) return goal;
      throw new Error(`Unexpected GET ${url}`);
    });

    mockedPost.mockRejectedValueOnce({
      response: {
        status: 409,
        data: {
          errorCode: 'CREW_WRITE_SCOPE_COLLISION',
          message: 'Write scope overlap in wave 0',
          collisions: [
            {
              leftStepId: 'step-1',
              rightStepId: 'step-2',
              leftScope: 'apps/admin-web/src',
              rightScope: 'apps/admin-web/src/components',
              leftWaveIndex: 0,
              rightWaveIndex: 0,
              reason: 'Nested directory overlap',
            },
          ],
          waves: [],
        },
      },
    });

    renderWithTheme(
      <PlanCrewChecklistDock sessionId={SESSION_A} cardId={CARD_A} />,
    );

    await screen.findByTestId('plan-crew-step-step-1');

    // Expand crew routing fields for step-1 and step-2
    fireEvent.click(screen.getByTestId('plan-step-crew-toggle-step-1'));
    fireEvent.click(screen.getByTestId('plan-step-crew-toggle-step-2'));

    fireEvent.change(screen.getByTestId('plan-step-assignee-step-1'), {
      target: { value: 'emp-fe-1' },
    });
    fireEvent.change(screen.getByTestId('plan-step-verifier-step-1'), {
      target: { value: 'emp-qa-1' },
    });
    fireEvent.change(screen.getByTestId('plan-step-writescopes-step-1'), {
      target: { value: 'apps/admin-web/src' },
    });
    fireEvent.change(screen.getByTestId('plan-step-writescopes-step-2'), {
      target: { value: 'apps/admin-web/src/components' },
    });

    fireEvent.click(screen.getByTestId('plan-crew-dispatch-btn'));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        `/agent/plan-crew/cards/${CARD_A}/dispatch-crew`,
        {
          confirmed: true,
          dryRun: false,
          assignments: [
            {
              stepId: 'step-1',
              assigneeEmployeeId: 'emp-fe-1',
              verifierEmployeeId: 'emp-qa-1',
              writeScopes: ['apps/admin-web/src'],
            },
            {
              stepId: 'step-2',
              writeScopes: ['apps/admin-web/src/components'],
            },
          ],
        },
        { skipGlobalToast: true },
      );
    });

    const alert = await screen.findByTestId('plan-crew-collision-alert');
    expect(alert.textContent).toContain('apps/admin-web/src');
    expect(alert.textContent).toContain('step-1');
    expect(alert.textContent).toContain('step-2');
    expect(
      screen.getByTestId('plan-crew-step-step-1').className,
    ).toContain('acf-plan-crew-step--conflict');
    expect(
      screen.getByTestId('plan-crew-step-step-2').className,
    ).toContain('acf-plan-crew-step--conflict');
  });

  // ── 4. Autonomous Goal Controller Start / Nudge / Stop Bar ──────────────
  it('supports starting, nudging, and stopping the Autonomous Goal Controller bar', async () => {
    const checklist = makeChecklist();
    const initialGoal = makeGoalStatus({ exists: false });
    const runningGoal = makeGoalStatus({
      exists: true,
      goalId: 'goal-1',
      objective: 'Ship Wave 57 cleanly',
      phase: 'active',
      autoContinue: true,
      isAutonomousRunning: true,
      roundsStarted: 1,
      maxGoalRounds: 5,
      remainingRounds: 4,
      remainingMinutes: 28,
      lastVerdict: {
        verdict: 'continue',
        reason: 'progress_in_flight',
        summary: 'Running verification checks',
        evaluatedAt: '2026-12-27T04:55:00.000Z',
        roundsStarted: 1,
        maxGoalRounds: 5,
        remainingRounds: 4,
        remainingMinutes: 28,
        toolCallCount: 2,
        failedToolCount: 0,
        nudgeConsumed: false,
        shouldEnqueueNextTurn: true,
        evidenceSignals: [],
      },
    });
    const nudgedGoal: GoalControllerStatusResponse = {
      ...runningGoal,
      pendingNudge: 'Prioritize unit tests before lint',
    };
    const stoppedGoal: GoalControllerStatusResponse = {
      ...nudgedGoal,
      phase: 'paused',
      autoContinue: false,
      isAutonomousRunning: false,
    };

    mockedGet.mockImplementation(async (url: string) => {
      if (url.includes('/checklist')) return checklist;
      if (url.includes('/goal-controller/')) return initialGoal;
      throw new Error(`Unexpected GET ${url}`);
    });

    mockedPost.mockImplementation(async (url: string) => {
      if (url.endsWith('/start')) return runningGoal;
      if (url.endsWith('/nudge')) return nudgedGoal;
      if (url.endsWith('/stop')) return stoppedGoal;
      throw new Error(`Unexpected POST ${url}`);
    });

    renderWithTheme(
      <PlanCrewChecklistDock
        sessionId={SESSION_A}
        cardId={CARD_A}
        defaultGoalBarExpanded
      />,
      true, // verify dark theme rendering as well
    );

    await screen.findByTestId('goal-objective-input');

    // Start autonomous goal
    fireEvent.change(screen.getByTestId('goal-objective-input'), {
      target: { value: 'Ship Wave 57 cleanly' },
    });
    fireEvent.click(screen.getByTestId('goal-start-btn'));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        `/agent/goal-controller/${SESSION_A}/start`,
        {
          confirmed: true,
          objective: 'Ship Wave 57 cleanly',
          maxGoalRounds: 5,
          maxWallClockMinutes: 30,
          resetRounds: false,
        },
        { skipGlobalToast: true },
      );
    });

    await screen.findByTestId('goal-nudge-input');
    expect(screen.getByTestId('goal-rounds-pill').textContent).toContain('1/5');
    expect(screen.getByTestId('goal-minutes-pill').textContent).toContain('28m');

    // Send mid-flight nudge
    fireEvent.change(screen.getByTestId('goal-nudge-input'), {
      target: { value: 'Prioritize unit tests before lint' },
    });
    fireEvent.click(screen.getByTestId('goal-nudge-send-btn'));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        `/agent/goal-controller/${SESSION_A}/nudge`,
        { nudge: 'Prioritize unit tests before lint' },
        { skipGlobalToast: true },
      );
    });
    expect(
      (await screen.findByTestId('goal-pending-nudge')).textContent,
    ).toContain('Prioritize unit tests before lint');

    // Stop autonomous goal
    fireEvent.click(screen.getByTestId('goal-nudge-stop-btn'));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        `/agent/goal-controller/${SESSION_A}/stop`,
        { clearPendingNudge: false },
        { skipGlobalToast: true },
      );
    });
  });

  // ── 5. InvestigationGraphTab — SVG DAG, Filters, Token Badge, Jump & Ops ─
  it('renders SVG investigation DAG, filters by status, jumps to step on click, marks refuted, and adds branch', async () => {
    const initialGraph = makeMindMapFooter();
    const afterRefute: MindMapFooterResponse = {
      ...initialGraph,
      nodes: initialGraph.nodes.map((n) =>
        n.nodeKey === 'hyp-root-step-2' ? { ...n, status: 'refuted' } : n,
      ),
      counts: { total: 3, open: 0, verified: 1, solved: 0, refuted: 2 },
      estimatedTokens: 38,
    };
    const afterBranch: MindMapFooterResponse = {
      ...afterRefute,
      nodes: [
        ...afterRefute.nodes,
        {
          nodeKey: 'hyp-new12345',
          title: 'Check connection idle timeout',
          body: 'Inspect pgbouncer timeout config',
          kind: 'hypothesis',
          status: 'open',
          parentKey: 'hyp-root-step-2',
        },
      ],
      counts: { total: 4, open: 1, verified: 1, solved: 0, refuted: 2 },
      estimatedTokens: 54,
    };

    mockedGet.mockResolvedValueOnce(initialGraph);
    mockedPost
      .mockResolvedValueOnce(afterRefute)
      .mockResolvedValueOnce(afterBranch);

    const onJumpToStep = vi.fn();

    renderWithTheme(
      <InvestigationGraphTab
        sessionId={SESSION_A}
        onJumpToStep={onJumpToStep}
      />,
    );

    await screen.findByTestId('inv-graph-svg');

    // Token badge & collapsible live footer preview
    const tokenBadge = screen.getByTestId('inv-live-footer-tokens-badge');
    expect(tokenBadge.textContent).toContain('42/300');
    fireEvent.click(tokenBadge);
    expect(screen.getByTestId('inv-live-footer-preview').textContent).toContain(
      'Investigation Graph:',
    );

    // Filter to refuted -> only hyp-child-b visible
    fireEvent.click(screen.getByTestId('inv-filter-refuted'));
    expect(screen.queryByTestId('inv-node-hyp-root-step-2')).toBeNull();
    expect(screen.getByTestId('inv-node-hyp-child-b')).toBeTruthy();

    // Reset filter to All
    fireEvent.click(screen.getByTestId('inv-filter-all'));
    const rootNode = screen.getByTestId('inv-node-hyp-root-step-2');

    // Click node -> selects detail card AND invokes onJumpToStep(2)
    fireEvent.click(rootNode);
    expect(onJumpToStep).toHaveBeenCalledWith(2);
    expect(screen.getByTestId('inv-node-detail-card')).toBeTruthy();

    // 1-click Mark Refuted
    fireEvent.click(screen.getByTestId('inv-mark-refuted-btn'));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        `/agent/plan-crew/sessions/${SESSION_A}/mind-map/ops`,
        {
          ops: [
            {
              op: 'update_status',
              nodeKey: 'hyp-root-step-2',
              status: 'refuted',
            },
          ],
          maxTokens: 300,
        },
        { skipGlobalToast: true },
      );
    });

    // Add Branch under selected node
    fireEvent.click(screen.getByTestId('inv-detail-add-branch-btn'));
    fireEvent.change(screen.getByTestId('inv-branch-title-input'), {
      target: { value: 'Check connection idle timeout' },
    });
    fireEvent.change(screen.getByTestId('inv-branch-body-input'), {
      target: { value: 'Inspect pgbouncer timeout config' },
    });
    fireEvent.click(screen.getByTestId('inv-branch-submit-btn'));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        `/agent/plan-crew/sessions/${SESSION_A}/mind-map/ops`,
        {
          ops: [
            {
              op: 'add_node',
              title: 'Check connection idle timeout',
              body: 'Inspect pgbouncer timeout config',
              kind: 'hypothesis',
              parentKey: 'hyp-root-step-2',
              status: 'open',
            },
          ],
          maxTokens: 300,
        },
        { skipGlobalToast: true },
      );
    });

    await screen.findByTestId('inv-node-hyp-new12345');
  });

  // ── 6. Stale-Session & Stale-Card Isolation ─────────────────────────────
  it('clears state immediately and drops late responses when sessionId or cardId switches', async () => {
    let resolveOldGraph!: (value: MindMapFooterResponse) => void;
    const oldGraphPromise = new Promise<MindMapFooterResponse>((resolve) => {
      resolveOldGraph = resolve;
    });
    const newGraph = makeMindMapFooter({
      sessionId: SESSION_B,
      goal: 'Session B goal',
      nodes: [
        {
          nodeKey: 'hyp-b-1',
          title: 'Session B hypothesis',
          body: null,
          kind: 'hypothesis',
          status: 'open',
          parentKey: null,
        },
      ],
      edges: [],
      counts: { total: 1, open: 1, verified: 0, solved: 0, refuted: 0 },
    });

    mockedGet
      .mockImplementationOnce(() => oldGraphPromise)
      .mockResolvedValueOnce(newGraph);

    const { rerender } = renderWithTheme(
      <InvestigationGraphTab sessionId={SESSION_A} />,
    );

    // Switch sessionId while SESSION_A request is still in-flight
    rerender(
      <ConfigProvider theme={{ algorithm: antdTheme.defaultAlgorithm }}>
        <InvestigationGraphTab sessionId={SESSION_B} />
      </ConfigProvider>,
    );

    await screen.findByTestId('inv-node-hyp-b-1');

    // Late-resolving SESSION_A payload must NOT overwrite SESSION_B
    resolveOldGraph(makeMindMapFooter({ sessionId: SESSION_A }));
    await waitFor(() => {
      expect(screen.getByTestId('inv-node-hyp-b-1')).toBeTruthy();
      expect(screen.queryByTestId('inv-node-hyp-root-step-2')).toBeNull();
    });

    // Also verify PlanCrewChecklistDock clears previous card immediately on cardId switch
    let resolveOldChecklist!: (value: PlanChecklistResponse) => void;
    const oldChecklistPromise = new Promise<PlanChecklistResponse>((resolve) => {
      resolveOldChecklist = resolve;
    });
    mockedGet.mockImplementation(async (url: string) => {
      if (url.includes(CARD_A)) return oldChecklistPromise;
      if (url.includes(CARD_B)) {
        return makeChecklist({
          cardId: CARD_B,
          sessionId: SESSION_B,
          steps: [
            {
              id: 'step-b1',
              title: 'Card B step',
              detail: 'Isolated to card B',
              status: 'proposed',
              requiredTools: ['read_file'],
            },
          ],
          totalSteps: 1,
          approvedCount: 1,
          tightenedAllowedTools: ['read_file'],
        });
      }
      return makeGoalStatus({ sessionId: SESSION_B });
    });

    const dock = renderWithTheme(
      <PlanCrewChecklistDock sessionId={SESSION_A} cardId={CARD_A} />,
    );
    dock.rerender(
      <ConfigProvider theme={{ algorithm: antdTheme.defaultAlgorithm }}>
        <PlanCrewChecklistDock sessionId={SESSION_B} cardId={CARD_B} />
      </ConfigProvider>,
    );

    await screen.findByTestId('plan-crew-step-step-b1');
    resolveOldChecklist(makeChecklist({ cardId: CARD_A }));
    await waitFor(() => {
      expect(screen.getByTestId('plan-crew-step-step-b1')).toBeTruthy();
      expect(screen.queryByTestId('plan-crew-step-step-1')).toBeNull();
    });
  });

  // ── 7. EN Copy Punctuation Guard ────────────────────────────────────────
  it('contains zero fullwidth punctuation in EN mode across both components', async () => {
    await setLanguage('en');
    mockedGet.mockImplementation(async (url: string) => {
      if (url.includes('/checklist')) return makeChecklist();
      if (url.includes('/goal-controller/')) return makeGoalStatus();
      if (url.includes('/mind-map-footer')) return makeMindMapFooter();
      throw new Error(`Unexpected GET ${url}`);
    });

    const { container } = renderWithTheme(
      <div>
        <PlanCrewChecklistDock
          sessionId={SESSION_A}
          cardId={CARD_A}
          defaultGoalBarExpanded
        />
        <InvestigationGraphTab sessionId={SESSION_A} />
      </div>,
    );

    await screen.findByTestId('plan-crew-step-step-1');
    await screen.findByTestId('inv-graph-svg');

    const fullwidthPunctRe = /[，。：；（）【】「」！？、]/;
    expect(fullwidthPunctRe.test(container.textContent ?? '')).toBe(false);
  });

  // ── 8. P0-2: HttpExceptionFilter 409 params envelope extraction ─────────
  it('extracts collisions and waves from HttpExceptionFilter response.data.params and unwrapped params envelopes', async () => {
    const rawAxiosEnvelope = {
      response: {
        status: 409,
        data: {
          code: 409,
          errorCode: 'CREW_WRITE_SCOPE_COLLISION',
          message: 'Write scope overlap inside wave 0',
          params: {
            collisions: [
              {
                leftStepId: 'step-1',
                rightStepId: 'step-2',
                leftScope: 'apps/admin-web/src/api',
                rightScope: 'apps/admin-web/src/api/planCrewMindMap.ts',
                leftWaveIndex: 0,
                rightWaveIndex: 0,
                reason: 'Parent/child write scope collision',
              },
            ],
            waves: [
              {
                waveIndex: 0,
                stepIds: ['step-1', 'step-2'],
                writeScopes: [
                  'apps/admin-web/src/api',
                  'apps/admin-web/src/api/planCrewMindMap.ts',
                ],
              },
            ],
          },
        },
      },
    };

    const extractedAxios = extractCrewCollisionPayload(rawAxiosEnvelope);
    expect(extractedAxios).not.toBeNull();
    expect(extractedAxios?.errorCode).toBe('CREW_WRITE_SCOPE_COLLISION');
    expect(extractedAxios?.message).toBe('Write scope overlap inside wave 0');
    expect(extractedAxios?.collisions).toHaveLength(1);
    expect(extractedAxios?.collisions[0]?.leftScope).toBe('apps/admin-web/src/api');
    expect(extractedAxios?.waves).toHaveLength(1);
    expect(extractedAxios?.waves[0]?.stepIds).toEqual(['step-1', 'step-2']);

    // Also verify interceptor-unwrapped envelope (top.params)
    const unwrapped = extractCrewCollisionPayload(rawAxiosEnvelope.response.data);
    expect(unwrapped?.collisions).toHaveLength(1);
    expect(unwrapped?.waves).toHaveLength(1);
    expect(unwrapped?.message).toBe('Write scope overlap inside wave 0');

    // End-to-end UI rendering with HttpExceptionFilter-shaped 409 response
    const checklist = makeChecklist();
    const goal = makeGoalStatus();
    mockedGet.mockImplementation(async (url: string) => {
      if (url.includes('/checklist')) return checklist;
      if (url.includes('/goal-controller/')) return goal;
      throw new Error(`Unexpected GET ${url}`);
    });
    mockedPost.mockRejectedValueOnce(rawAxiosEnvelope);

    renderWithTheme(
      <PlanCrewChecklistDock sessionId={SESSION_A} cardId={CARD_A} />,
    );

    await screen.findByTestId('plan-crew-step-step-1');
    fireEvent.click(screen.getByTestId('plan-crew-dispatch-btn'));

    const alert = await screen.findByTestId('plan-crew-collision-alert');
    expect(alert.textContent).toContain('Write scope overlap inside wave 0');
    expect(alert.textContent).toContain('apps/admin-web/src/api/planCrewMindMap.ts');
    expect(screen.getByTestId('plan-crew-step-step-1').className).toContain(
      'acf-plan-crew-step--conflict',
    );
    expect(screen.getByTestId('plan-crew-step-step-2').className).toContain(
      'acf-plan-crew-step--conflict',
    );
  });

  // ── 9. P2-2: Clearing goal-objective-input must not auto-repopulate ─────
  it('keeps goal-objective-input empty after user clears it and resets dirty flag on sessionId change', async () => {
    const checklist = makeChecklist();
    const goalA = makeGoalStatus({ sessionId: SESSION_A, exists: false });
    const goalB = makeGoalStatus({ sessionId: SESSION_B, exists: false });

    mockedGet.mockImplementation(async (url: string) => {
      if (url.includes('/checklist')) return checklist;
      if (url.includes(SESSION_B)) return goalB;
      if (url.includes(SESSION_A)) return goalA;
      throw new Error(`Unexpected GET ${url}`);
    });

    const { rerender } = renderWithTheme(
      <PlanCrewChecklistDock
        sessionId={SESSION_A}
        cardId={CARD_A}
        defaultObjective="Default goal for session A"
        defaultGoalBarExpanded
      />,
    );

    const input = (await screen.findByTestId(
      'goal-objective-input',
    )) as HTMLInputElement;
    expect(input.value).toBe('Default goal for session A');

    // User clears input -> must stay empty and NOT auto-repopulate
    fireEvent.change(input, { target: { value: '' } });
    expect(input.value).toBe('');

    // Even if defaultObjective prop updates on the same session, keep user's cleared value
    rerender(
      <ConfigProvider theme={{ algorithm: antdTheme.defaultAlgorithm }}>
        <PlanCrewChecklistDock
          sessionId={SESSION_A}
          cardId={CARD_A}
          defaultObjective="Updated default for session A"
          defaultGoalBarExpanded
        />
      </ConfigProvider>,
    );
    expect(
      (screen.getByTestId('goal-objective-input') as HTMLInputElement).value,
    ).toBe('');

    // Switching sessionId resets dirty flag and populates the new session's defaultObjective
    rerender(
      <ConfigProvider theme={{ algorithm: antdTheme.defaultAlgorithm }}>
        <PlanCrewChecklistDock
          sessionId={SESSION_B}
          cardId={CARD_A}
          defaultObjective="Default goal for session B"
          defaultGoalBarExpanded
        />
      </ConfigProvider>,
    );
    await waitFor(() => {
      expect(
        (screen.getByTestId('goal-objective-input') as HTMLInputElement).value,
      ).toBe('Default goal for session B');
    });
  });
});
