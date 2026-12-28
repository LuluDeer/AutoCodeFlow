// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1044 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { MemoryRouter } from 'react-router-dom';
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
import { client } from '../api/client';
import type {
  CrewBlueprintItem,
  CrewEmployeeOption,
  InstantiateCrewBlueprintResponse,
  RunReplayResponse,
  RunSwimlaneResponse,
} from '../api/orchestrationBlueprints';
import OrchestrationGraphsPage from '../pages/orchestration/OrchestrationGraphsPage';
import { CrewBlueprintWizardModal } from '../pages/orchestration/components/CrewBlueprintWizardModal';
import { RunSwimlaneTimeline } from '../pages/orchestration/components/RunSwimlaneTimeline';
import {
  computeMiniTopologyLayout,
  computeSwimlaneBarPlacement,
  formatSwimlaneDuration,
  resolveSwimlaneMetrics,
  sanitizeReplayFilename,
} from '../pages/orchestration/orchestrationBlueprintsTypes';
import { setLanguage } from '../i18n';
import { message } from '../utils/toast';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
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

const MOCK_EMPLOYEES: CrewEmployeeOption[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Alice Commander',
    title: 'Incident Commander',
    cognitiveSlot: 'planner',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Bob Fixer',
    title: 'Staff SRE',
    cognitiveSlot: 'reasoning_coding',
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Cara Verifier',
    title: 'Release QA Lead',
    cognitiveSlot: 'verifier',
  },
];

const MOCK_BLUEPRINTS: CrewBlueprintItem[] = [
  {
    slug: 'p1-incident-crew',
    name: 'P1 故障应急协同团队',
    nameEn: 'P1 Incident Response Crew',
    category: 'incident_ops',
    summary: '分诊定位、热修复编写与回归验证三段式应急编排。',
    summaryEn: 'Triage, hotfix engineering, and post-fix verification incident flow.',
    roleSlots: [
      {
        slotKey: 'triage_lead',
        label: '故障分诊官',
        labelEn: 'Triage Lead',
        nodeType: 'employee_node',
        recommendedCognitiveSlot: 'planner',
        required: true,
        defaultMaxAttempts: 2,
      },
      {
        slotKey: 'remediation_eng',
        label: '修复工程师',
        labelEn: 'Remediation Engineer',
        nodeType: 'agent_run',
        recommendedCognitiveSlot: 'reasoning_coding',
        required: true,
        defaultMaxAttempts: 3,
      },
      {
        slotKey: 'canary_verifier',
        label: '灰度校验官',
        labelEn: 'Canary Verifier',
        nodeType: 'employee_node',
        recommendedCognitiveSlot: 'verifier',
        required: true,
        defaultMaxAttempts: 2,
      },
    ],
    nodes: [
      { key: 'triage_lead', nodeType: 'employee_node', stage: 0 },
      { key: 'remediation_eng', nodeType: 'agent_run', stage: 1 },
      { key: 'approval_gate', nodeType: 'human_approval', stage: 2 },
      { key: 'canary_verifier', nodeType: 'employee_node', stage: 3 },
    ],
    edges: [
      { from: 'triage_lead', to: 'remediation_eng' },
      { from: 'remediation_eng', to: 'approval_gate' },
      { from: 'approval_gate', to: 'canary_verifier' },
    ],
    nodeCount: 4,
    edgeCount: 3,
  },
  {
    slug: 'release-qa-matrix',
    name: '发布质量门禁矩阵',
    nameEn: 'Release QA Gate Matrix',
    category: 'release_qa',
    summary: '自动化回归与多维度合规检查并行汇合。',
    summaryEn: 'Parallel regression checks converging into a release sign-off gate.',
    roleSlots: [
      {
        slotKey: 'qa_planner',
        label: '测试规划师',
        labelEn: 'QA Planner',
        nodeType: 'employee_node',
        recommendedCognitiveSlot: 'planner',
        required: true,
      },
      {
        slotKey: 'qa_verifier',
        label: '质量验收官',
        labelEn: 'QA Verifier',
        nodeType: 'employee_node',
        recommendedCognitiveSlot: 'verifier',
        required: true,
      },
    ],
    nodeCount: 3,
    edgeCount: 2,
  },
];

function makeSwimlaneResponse(
  overrides: Partial<RunSwimlaneResponse> = {},
): RunSwimlaneResponse {
  return {
    summary: {
      runId: 'run-42',
      graphId: 'graph-99',
      graphName: 'P1 Incident Response Crew',
      state: 'succeeded',
      startedAt: '2026-12-26T10:00:00.000Z',
      finishedAt: '2026-12-26T10:00:12.000Z',
      totalDurationMs: 12_000,
      criticalPathMs: 9_400,
      criticalPathNodeRunIds: ['nr-1', 'nr-2b', 'nr-4'],
      totalNodeRuns: 4,
      replanCount: 1,
      failedCount: 1,
    },
    lanes: [
      {
        laneId: 'lane-triage',
        label: 'Triage Lead',
        employeeName: 'Alice Commander',
        cognitiveSlot: 'planner',
        bars: [
          {
            nodeRunId: 'nr-1',
            nodeId: 'n-1',
            nodeKey: 'triage_lead',
            nodeLabel: 'Triage Incident',
            attempt: 1,
            state: 'succeeded',
            startedAt: '2026-12-26T10:00:00.000Z',
            finishedAt: '2026-12-26T10:00:02.500Z',
            offsetMs: 0,
            durationMs: 2_500,
            isCriticalPath: true,
            employeeName: 'Alice Commander',
          },
        ],
      },
      {
        laneId: 'lane-remediation',
        label: 'Remediation Engineer',
        employeeName: 'Bob Fixer',
        cognitiveSlot: 'reasoning_coding',
        bars: [
          {
            nodeRunId: 'nr-2a',
            nodeId: 'n-2',
            nodeKey: 'remediation_eng',
            nodeLabel: 'Apply Hotfix',
            attempt: 1,
            state: 'failed',
            startedAt: '2026-12-26T10:00:02.500Z',
            finishedAt: '2026-12-26T10:00:05.000Z',
            offsetMs: 2_500,
            durationMs: 2_500,
            isCriticalPath: false,
            replanTriggered: true,
            errorCode: 'PATCH_CONFLICT',
            errorPreview: 'Hunk #2 rejected in payment-pool.ts: connection cap mismatch',
            employeeName: 'Bob Fixer',
          },
          {
            nodeRunId: 'nr-2b',
            nodeId: 'n-2',
            nodeKey: 'remediation_eng',
            nodeLabel: 'Apply Hotfix (Replan)',
            attempt: 2,
            state: 'succeeded',
            startedAt: '2026-12-26T10:00:05.100Z',
            finishedAt: '2026-12-26T10:00:09.600Z',
            offsetMs: 5_100,
            durationMs: 4_500,
            isCriticalPath: true,
            employeeName: 'Bob Fixer',
          },
        ],
      },
      {
        laneId: 'lane-verifier',
        label: 'Canary Verifier',
        employeeName: 'Cara Verifier',
        cognitiveSlot: 'verifier',
        bars: [
          {
            nodeRunId: 'nr-4',
            nodeId: 'n-4',
            nodeKey: 'canary_verifier',
            nodeLabel: 'Verify Canary Metrics',
            attempt: 1,
            state: 'succeeded',
            startedAt: '2026-12-26T10:00:09.600Z',
            finishedAt: '2026-12-26T10:00:12.000Z',
            offsetMs: 9_600,
            durationMs: 2_400,
            isCriticalPath: true,
            employeeName: 'Cara Verifier',
          },
        ],
      },
    ],
    handoffArrows: [
      {
        id: 'ha-1',
        fromNodeRunId: 'nr-1',
        toNodeRunId: 'nr-2b',
        fromNodeKey: 'triage_lead',
        toNodeKey: 'remediation_eng',
        kind: 'replan',
        branchKey: 'hotfix_retry',
        atMs: 5_100,
        timestamp: '2026-12-26T10:00:05.100Z',
        summary: 'Rebased patch onto release branch after conflict',
        isCriticalPath: true,
      },
      {
        id: 'ha-2',
        fromNodeRunId: 'nr-2b',
        toNodeRunId: 'nr-4',
        fromNodeKey: 'remediation_eng',
        toNodeKey: 'canary_verifier',
        kind: 'handoff',
        atMs: 9_600,
        timestamp: '2026-12-26T10:00:09.600Z',
        summary: 'Canary build deployed; handed off for SLO verification',
        isCriticalPath: true,
      },
    ],
    milestones: [
      {
        id: 'ms-1',
        kind: 'replan',
        label: 'Replan triggered',
        atMs: 5_000,
        timestamp: '2026-12-26T10:00:05.000Z',
        severity: 'warning',
      },
    ],
    ...overrides,
  };
}

function stubMatchMedia(reducedMotion = false) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn((query: string) => ({
      matches: reducedMotion && query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  });
}

beforeAll(() => {
  stubMatchMedia(false);
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

beforeEach(async () => {
  vi.resetAllMocks();
  stubMatchMedia(false);
  await setLanguage('zh');
});

afterEach(() => {
  cleanup();
});

describe('orchestrationBlueprintsTypes pure helpers', () => {
  it('computes bounded 44px mini topology layout even for cyclic definitions', () => {
    const layout = computeMiniTopologyLayout({
      roleSlots: MOCK_BLUEPRINTS[0].roleSlots,
      nodes: [
        { key: 'a', nodeType: 'employee_node' },
        { key: 'b', nodeType: 'human_approval' },
        { key: 'c', nodeType: 'merge_decision' },
      ],
      edges: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'c' },
        { from: 'c', to: 'a' },
      ],
    });

    expect(layout.height).toBe(44);
    expect(layout.nodes).toHaveLength(3);
    expect(layout.edges).toHaveLength(3);
    for (const pt of layout.nodes) {
      expect(pt.x).toBeGreaterThanOrEqual(0);
      expect(pt.x).toBeLessThanOrEqual(180);
      expect(pt.y).toBeGreaterThanOrEqual(0);
      expect(pt.y).toBeLessThanOrEqual(44);
    }
  });

  it('sanitizes replay markdown filenames safely against traversal and guarantees .md suffix', () => {
    expect(sanitizeReplayFilename('../../secret/run-1', 'run-42')).toBe(
      'secret-run-1.md',
    );
    expect(sanitizeReplayFilename('run-42-replay.md', 'run-42')).toBe(
      'run-42-replay.md',
    );
    expect(sanitizeReplayFilename('   ', 'run/99')).toBe(
      'orchestration-run-run-99-replay.md',
    );
  });

  it('resolves swimlane KPIs, critical path set, and clamped bar placements', () => {
    const swimlane = makeSwimlaneResponse();
    const metrics = resolveSwimlaneMetrics(swimlane);
    expect(metrics.totalDurationMs).toBe(12_000);
    expect(metrics.criticalPathMs).toBe(9_400);
    expect(metrics.nodeRunCount).toBe(4);
    expect(metrics.replanCount).toBe(1);
    expect(metrics.failedCount).toBe(1);
    expect(metrics.criticalPathIds.has('nr-2b')).toBe(true);
    expect(metrics.criticalPathIds.has('nr-2a')).toBe(false);

    const placement = computeSwimlaneBarPlacement(
      swimlane.lanes[1].bars[1],
      metrics.timelineStartMs,
      metrics.totalDurationMs,
    );
    expect(placement.leftPct).toBeCloseTo(42.5, 1);
    expect(placement.widthPct).toBeCloseTo(37.5, 1);
    expect(formatSwimlaneDuration(12_000)).toBe('12.0s');
    expect(formatSwimlaneDuration(450)).toBe('450ms');
  });

  it('normalizes backend nodeKey/fromNodeKey/toNodeKey and skips empty keys in computeMiniTopologyLayout (Bug 2)', () => {
    const layout = computeMiniTopologyLayout({
      roleSlots: [
        {
          slotKey: 'planner',
          displayName: '排障指挥官',
          responsibility: '制定处置方案',
          defaultNodeType: 'employee_node',
          requiredCapabilities: ['triage'],
        },
      ],
      nodes: [
        { nodeKey: 'triage', nodeType: 'employee_node', roleSlotKey: 'planner' },
        { nodeKey: '   ', nodeType: 'employee_node' },
        { nodeKey: 'gate', nodeType: 'human_approval', roleSlotKey: null },
        { nodeKey: 'verify', nodeType: 'employee_node', roleSlotKey: 'verifier' },
      ],
      edges: [
        { fromNodeKey: 'triage', toNodeKey: 'gate', branchKey: null },
        { fromNodeKey: 'gate', toNodeKey: 'verify', branchKey: 'approved' },
        { fromNodeKey: '', toNodeKey: 'verify' },
      ],
    });

    expect(layout.nodes.map((n) => n.key)).toEqual(['triage', 'gate', 'verify']);
    expect(layout.edges).toHaveLength(2);
    expect(layout.edges[0]).toMatchObject({ fromKey: 'triage', toKey: 'gate' });
    expect(layout.edges[1]).toMatchObject({ fromKey: 'gate', toKey: 'verify' });
  });

  it('prefers backend startOffsetMs over offsetMs in resolveSwimlaneMetrics and computeSwimlaneBarPlacement (Bug 1)', () => {
    const backendSwimlane: RunSwimlaneResponse = {
      summary: {
        runId: 'run-backend-1',
        graphId: 'graph-backend-1',
        status: 'succeeded',
        totalDurationMs: 10_000,
        nodeRunCount: 2,
        failedCount: 0,
        replanCount: 0,
        criticalPathDurationMs: 8_000,
      },
      lanes: [
        {
          laneId: 'lane-a',
          label: 'Lane A',
          nodeType: 'employee_node',
          bars: [
            {
              nodeRunId: 'nr-a',
              nodeKey: 'step_a',
              attempt: 1,
              state: 'succeeded',
              startOffsetMs: 0,
              durationMs: 3_000,
              isCriticalPath: true,
              errorPreview: null,
            },
          ],
        },
        {
          laneId: 'lane-b',
          label: 'Lane B',
          nodeType: 'employee_node',
          bars: [
            {
              nodeRunId: 'nr-b',
              nodeKey: 'step_b',
              attempt: 1,
              state: 'succeeded',
              startOffsetMs: 4_000,
              durationMs: 5_000,
              isCriticalPath: true,
              errorPreview: null,
            },
          ],
        },
      ],
      handoffArrows: [
        {
          fromNodeKey: 'step_a',
          toNodeKey: 'step_b',
          triggerOn: 'succeeded',
          branchKey: null,
        },
      ],
      milestones: [
        {
          offsetMs: 4_000,
          kind: 'decision',
          label: 'Branch selected',
        },
      ],
    };

    const metrics = resolveSwimlaneMetrics(backendSwimlane);
    expect(metrics.totalDurationMs).toBe(10_000);
    expect(metrics.criticalPathMs).toBe(8_000);
    expect(metrics.nodeRunCount).toBe(2);

    const placement = computeSwimlaneBarPlacement(
      backendSwimlane.lanes[1].bars[0],
      metrics.timelineStartMs,
      metrics.totalDurationMs,
    );
    expect(placement.offsetMs).toBe(4_000);
    expect(placement.leftPct).toBeCloseTo(40, 1);
    expect(placement.widthPct).toBeCloseTo(50, 1);
  });
});

describe('CrewBlueprintWizardModal', () => {
  it('renders blueprint gallery with 44px SVG sparklines, filters by category, and instantiates with role bindings', async () => {
    const getMock = vi.mocked(client.get);
    const postMock = vi.mocked(client.post);

    getMock.mockImplementation(async (url, config) => {
      if (url === '/orchestration-blueprints') {
        const cat = (config?.params as { category?: string } | undefined)?.category;
        const filtered = cat
          ? MOCK_BLUEPRINTS.filter((bp) => bp.category === cat)
          : MOCK_BLUEPRINTS;
        return { items: filtered, total: filtered.length };
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    const createdResp: InstantiateCrewBlueprintResponse = {
      graphId: 'graph-created-777',
      name: '核心支付 P1 应急编排',
      nodeCount: 4,
      edgeCount: 3,
      blueprintSlug: 'p1-incident-crew',
    };
    postMock.mockResolvedValueOnce(createdResp);

    const onCreated = vi.fn();
    const onClose = vi.fn();

    render(
      <ConfigProvider>
        <CrewBlueprintWizardModal
          open
          onClose={onClose}
          onCreated={onCreated}
          employees={MOCK_EMPLOYEES}
        />
      </ConfigProvider>,
    );

    // Step 1: gallery renders both blueprints + 44px SVG sparkline + slot count badge.
    await waitFor(() => {
      expect(screen.getByTestId('blueprint-card-p1-incident-crew')).toBeTruthy();
    });
    expect(screen.getByTestId('blueprint-slot-count-p1-incident-crew').textContent).toContain(
      '3',
    );
    const sparklineSvg = screen
      .getByTestId('blueprint-sparkline-p1-incident-crew')
      .querySelector('svg');
    expect(sparklineSvg?.getAttribute('height')).toBe('44');

    // Filter by category `incident_ops` -> re-fetches with `?category=incident_ops`.
    fireEvent.click(
      within(screen.getByTestId('blueprint-category-filter')).getByText(
        '故障应急',
      ),
    );
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(
        '/orchestration-blueprints',
        expect.objectContaining({
          params: { category: 'incident_ops' },
        }),
      );
    });
    expect(screen.queryByTestId('blueprint-card-release-qa-matrix')).toBeNull();

    // Select blueprint & move to Step 2.
    fireEvent.click(screen.getByTestId('blueprint-card-p1-incident-crew'));
    fireEvent.click(screen.getByTestId('blueprint-wizard-next'));

    await waitFor(() => {
      expect(screen.getByTestId('blueprint-role-binding-step')).toBeTruthy();
    });

    // Cognitive slot recommendation tags rendered for each role slot.
    expect(
      screen.getByTestId('blueprint-slot-cognitive-triage_lead').textContent,
    ).toContain('planner');
    expect(
      screen.getByTestId('blueprint-slot-cognitive-remediation_eng').textContent,
    ).toContain('reasoning_coding');
    expect(
      screen.getByTestId('blueprint-slot-cognitive-canary_verifier').textContent,
    ).toContain('verifier');

    // Edit graph name + optional dedupe key and submit.
    fireEvent.change(screen.getByTestId('blueprint-graph-name-input'), {
      target: { value: '核心支付 P1 应急编排' },
    });
    fireEvent.change(screen.getByTestId('blueprint-dedupe-input'), {
      target: { value: 'p1-payments-2026' },
    });

    fireEvent.click(screen.getByTestId('blueprint-wizard-submit'));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/orchestration-blueprints/p1-incident-crew/instantiate',
        {
          name: '核心支付 P1 应急编排',
          dedupeKey: 'p1-payments-2026',
          ownerEmployeeId: MOCK_EMPLOYEES[0].id,
          description: MOCK_BLUEPRINTS[0].summary,
          roleBindings: {
            triage_lead: { employeeId: MOCK_EMPLOYEES[0].id, maxAttempts: 2 },
            remediation_eng: { employeeId: MOCK_EMPLOYEES[1].id, maxAttempts: 3 },
            canary_verifier: { employeeId: MOCK_EMPLOYEES[2].id, maxAttempts: 2 },
          },
        },
        undefined,
      );
    });

    expect(onCreated).toHaveBeenCalledWith('graph-created-777', createdResp);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(message.success).toHaveBeenCalledTimes(1);
  });

  it('supports manual UUID binding mode without employees prop and validates required slots in EN', async () => {
    await setLanguage('en');
    vi.mocked(client.get).mockResolvedValueOnce({
      items: [MOCK_BLUEPRINTS[1]],
      total: 1,
    });
    const postMock = vi.mocked(client.post).mockResolvedValueOnce({
      graphId: 'graph-uuid-999',
      name: 'Release QA Matrix',
      nodeCount: 3,
      edgeCount: 2,
      blueprintSlug: 'release-qa-matrix',
    });

    const onCreated = vi.fn();

    render(
      <ConfigProvider theme={{ algorithm: antdTheme.darkAlgorithm }}>
        <CrewBlueprintWizardModal open onClose={vi.fn()} onCreated={onCreated} />
      </ConfigProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('blueprint-card-release-qa-matrix')).toBeTruthy();
    });
    expect(screen.getByText('Release QA Gate Matrix')).toBeTruthy();

    fireEvent.click(screen.getByTestId('blueprint-card-release-qa-matrix'));
    fireEvent.click(screen.getByTestId('blueprint-wizard-next'));

    // Submit empty -> validation alert blocks API call.
    fireEvent.click(screen.getByTestId('blueprint-wizard-submit'));
    expect(screen.getByTestId('blueprint-form-error')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();

    // Fill owner UUID + use "Use Owner for All" helper -> instantiate succeeds.
    fireEvent.change(screen.getByTestId('blueprint-owner-input'), {
      target: { value: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    });
    fireEvent.click(screen.getByTestId('blueprint-bind-all-owner'));
    fireEvent.click(screen.getByTestId('blueprint-wizard-submit'));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/orchestration-blueprints/release-qa-matrix/instantiate',
        expect.objectContaining({
          ownerEmployeeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          roleBindings: {
            qa_planner: {
              employeeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              maxAttempts: 2,
            },
            qa_verifier: {
              employeeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              maxAttempts: 2,
            },
          },
        }),
        undefined,
      );
    });
    expect(onCreated).toHaveBeenCalledWith(
      'graph-uuid-999',
      expect.objectContaining({ graphId: 'graph-uuid-999' }),
    );
  });

  it('supports real backend blueprint DTO fields (displayName/responsibility/defaultNodeType/nodeKey), searches description & responsibility, and caps maxAttempts at 5 (Bugs 2 & 3)', async () => {
    const backendBlueprint: CrewBlueprintItem = {
      slug: 'backend-incident-squad',
      name: '后端生产排障编队',
      category: 'incident_ops',
      description: '数据库死锁定位与自动止血专班',
      roleSlots: [
        {
          slotKey: 'commander',
          displayName: '排障总指挥',
          responsibility: '负责聚合告警上下文与制定止血策略',
          defaultNodeType: 'employee_node',
          recommendedCognitiveSlot: 'planner',
          requiredCapabilities: ['db.diagnostics'],
        },
        {
          slotKey: 'auditor',
          displayName: '回滚复核员',
          responsibility: '校验主库恢复状态并签发结论',
          defaultNodeType: 'agent_run',
          recommendedCognitiveSlot: 'verifier',
          requiredCapabilities: ['slo.check'],
        },
      ],
      nodes: [
        { nodeKey: 'commander_node', nodeType: 'employee_node', roleSlotKey: 'commander' },
        { nodeKey: 'auditor_node', nodeType: 'agent_run', roleSlotKey: 'auditor' },
      ],
      edges: [
        { fromNodeKey: 'commander_node', toNodeKey: 'auditor_node', branchKey: 'on_fix' },
      ],
    };

    vi.mocked(client.get).mockResolvedValueOnce({
      items: [backendBlueprint],
      total: 1,
    });
    const postMock = vi.mocked(client.post).mockResolvedValueOnce({
      graphId: 'graph-backend-dto-1',
      name: '后端生产排障编队',
      nodeCount: 2,
      edgeCount: 1,
      blueprintSlug: 'backend-incident-squad',
    });

    render(
      <ConfigProvider>
        <CrewBlueprintWizardModal
          open
          onClose={vi.fn()}
          onCreated={vi.fn()}
          employees={MOCK_EMPLOYEES}
        />
      </ConfigProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('blueprint-card-backend-incident-squad')).toBeTruthy();
    });

    // Sparkline renders nodes & edges from nodeKey / fromNodeKey / toNodeKey
    const svg = screen
      .getByTestId('blueprint-sparkline-backend-incident-squad')
      .querySelector('svg');
    expect(svg?.querySelectorAll('circle').length).toBe(2);
    expect(svg?.querySelectorAll('path[marker-end]').length).toBe(1);

    // Search matches bp.description, slot.displayName, and slot.responsibility
    const searchInput = screen.getByTestId('blueprint-search-input');
    fireEvent.change(searchInput, { target: { value: '自动止血' } });
    expect(screen.getByTestId('blueprint-card-backend-incident-squad')).toBeTruthy();
    fireEvent.change(searchInput, { target: { value: '排障总指挥' } });
    expect(screen.getByTestId('blueprint-card-backend-incident-squad')).toBeTruthy();
    fireEvent.change(searchInput, { target: { value: '签发结论' } });
    expect(screen.getByTestId('blueprint-card-backend-incident-squad')).toBeTruthy();
    fireEvent.change(searchInput, { target: { value: '' } });

    // Advance to Step 2: displays displayName, responsibility, and defaultNodeType
    fireEvent.click(screen.getByTestId('blueprint-card-backend-incident-squad'));
    fireEvent.click(screen.getByTestId('blueprint-wizard-next'));

    await waitFor(() => {
      expect(screen.getByTestId('blueprint-role-binding-step')).toBeTruthy();
    });
    const commanderRow = screen.getByTestId('blueprint-slot-row-commander');
    expect(commanderRow.textContent).toContain('排障总指挥');
    expect(commanderRow.textContent).toContain('负责聚合告警上下文与制定止血策略');
    expect(commanderRow.textContent).toContain('数字员工节点');

    // Bug 3: maxAttempts input caps at 5 (aligns with backend @Max(5))
    const attemptsInput = screen.getByTestId(
      'blueprint-slot-attempts-commander',
    ) as HTMLInputElement;
    expect(attemptsInput.getAttribute('aria-valuemax')).toBe('5');
    fireEvent.change(attemptsInput, { target: { value: '9' } });
    fireEvent.blur(attemptsInput);

    fireEvent.click(screen.getByTestId('blueprint-wizard-submit'));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/orchestration-blueprints/backend-incident-squad/instantiate',
        expect.objectContaining({
          roleBindings: expect.objectContaining({
            commander: expect.objectContaining({ maxAttempts: 5 }),
          }),
        }),
        undefined,
      );
    });
  });
});

describe('OrchestrationGraphsPage lazy employees wiring for CrewBlueprintWizardModal (Bug 9)', () => {
  it('lazily loads active employees only when blueprint wizard opens and filters out archived employees', async () => {
    const getMock = vi.mocked(client.get);
    getMock.mockImplementation(async (url: string) => {
      if (url === '/orchestration-graphs') {
        return { data: [], total: 0, page: 1, pageSize: 50 };
      }
      if (url === '/orchestration-blueprints') {
        return { items: [MOCK_BLUEPRINTS[0]], total: 1 };
      }
      if (url === '/employees') {
        return {
          data: [
            {
              id: MOCK_EMPLOYEES[0].id,
              name: MOCK_EMPLOYEES[0].name,
              title: MOCK_EMPLOYEES[0].title,
              status: 'published',
            },
            {
              id: '99999999-9999-4999-8999-999999999999',
              name: 'Archived Employee',
              title: 'Retired',
              status: 'archived',
            },
          ],
          total: 2,
          page: 1,
          pageSize: 100,
        };
      }
      return { data: [], total: 0, page: 1, pageSize: 50 };
    });

    render(
      <MemoryRouter initialEntries={['/orchestration-graphs']}>
        <ConfigProvider>
          <OrchestrationGraphsPage />
        </ConfigProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('orch-blueprint-open')).toBeTruthy();
    });
    // Must NOT call /employees eagerly before opening blueprint modal
    expect(getMock).not.toHaveBeenCalledWith('/employees', expect.anything());

    fireEvent.click(screen.getByTestId('orch-blueprint-open'));

    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(
        '/employees',
        expect.objectContaining({
          params: { page: 1, pageSize: 100 },
        }),
      );
      expect(screen.getByTestId('blueprint-card-p1-incident-crew')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('blueprint-card-p1-incident-crew'));
    fireEvent.click(screen.getByTestId('blueprint-wizard-next'));

    // Because active employees loaded lazily, searchable Select is rendered instead of manual UUID input
    await waitFor(() => {
      expect(screen.getByTestId('blueprint-owner-select')).toBeTruthy();
    });
    expect(screen.queryByTestId('blueprint-owner-input')).toBeNull();
  });

  it('fails open to empty employees list (manual UUID mode) when /employees request errors', async () => {
    const getMock = vi.mocked(client.get);
    getMock.mockImplementation(async (url: string) => {
      if (url === '/orchestration-graphs') {
        return { data: [], total: 0, page: 1, pageSize: 50 };
      }
      if (url === '/orchestration-blueprints') {
        return { items: [MOCK_BLUEPRINTS[0]], total: 1 };
      }
      if (url === '/employees') {
        throw new Error('employees endpoint forbidden');
      }
      return { data: [], total: 0, page: 1, pageSize: 50 };
    });

    render(
      <MemoryRouter initialEntries={['/orchestration-graphs']}>
        <ConfigProvider>
          <OrchestrationGraphsPage />
        </ConfigProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('orch-blueprint-open')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('orch-blueprint-open'));
    await waitFor(() => {
      expect(screen.getByTestId('blueprint-card-p1-incident-crew')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('blueprint-card-p1-incident-crew'));
    fireEvent.click(screen.getByTestId('blueprint-wizard-next'));

    await waitFor(() => {
      expect(screen.getByTestId('blueprint-owner-input')).toBeTruthy();
    });
  });
});

describe('RunSwimlaneTimeline', () => {
  it('renders 4-KPI telemetry strip, critical path toggle, bar detail popover, handoffs, and safe .md replay export', async () => {
    const getMock = vi.mocked(client.get);
    const swimlane = makeSwimlaneResponse();
    const replayPayload: RunReplayResponse = {
      runId: 'run-42',
      filename: '../run-42-redacted.md',
      markdown: '# Run 42 Redacted Replay\n\n- Secret tokens: [REDACTED]\n',
      scrubbed: true,
      generatedAt: '2026-12-26T10:05:00.000Z',
    };

    getMock.mockImplementation(async (url) => {
      if (url === '/orchestrations/runs/run-42/swimlane') return swimlane;
      if (url === '/orchestrations/runs/run-42/replay') return replayPayload;
      throw new Error(`Unexpected GET ${url}`);
    });

    const createObjectURLSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-replay-url');
    const revokeObjectURLSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    const onSelectNodeRun = vi.fn();

    render(
      <ConfigProvider>
        <RunSwimlaneTimeline runId="run-42" onSelectNodeRun={onSelectNodeRun} />
      </ConfigProvider>,
    );

    // 4-KPI telemetry strip values rendered.
    await waitFor(() => {
      expect(screen.getByTestId('swimlane-kpi-strip')).toBeTruthy();
    });
    expect(screen.getByTestId('swimlane-kpi-total-duration').textContent).toContain(
      '12.0s',
    );
    expect(screen.getByTestId('swimlane-kpi-critical-path').textContent).toContain(
      '9.40s',
    );
    expect(screen.getByTestId('swimlane-kpi-node-runs').textContent).toContain('4');
    expect(screen.getByTestId('swimlane-kpi-replans-failed').textContent).toContain(
      '1 / 1',
    );

    // Time ruler + SVG handoff overlay + bars rendered.
    expect(screen.getByTestId('swimlane-time-ruler')).toBeTruthy();
    expect(screen.getByTestId('swimlane-handoff-svg')).toBeTruthy();

    const criticalBar = screen.getByTestId('swimlane-bar-nr-2b');
    const failedBar = screen.getByTestId('swimlane-bar-nr-2a');
    expect(criticalBar.getAttribute('data-critical-highlighted')).toBe('true');
    expect(failedBar.getAttribute('data-critical-highlighted')).toBe('false');

    // Toggle "高亮关键路径" off -> critical highlight clears.
    const toggle = screen.getByTestId('swimlane-critical-path-toggle');
    fireEvent.click(toggle);
    expect(criticalBar.getAttribute('data-critical-highlighted')).toBe('false');

    // Click failed bar -> triggers onSelectNodeRun and opens detail popover with attempt, state, durationMs, errorPreview.
    fireEvent.click(failedBar);
    expect(onSelectNodeRun).toHaveBeenCalledWith(
      'nr-2a',
      expect.objectContaining({ nodeRunId: 'nr-2a', attempt: 1, state: 'failed' }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('swimlane-popover-nr-2a')).toBeTruthy();
    });
    const popoverText = screen.getByTestId('swimlane-popover-nr-2a').textContent ?? '';
    expect(popoverText).toContain('#1');
    expect(popoverText).toContain('failed');
    expect(popoverText).toContain('2500ms');
    expect(
      screen.getByTestId('swimlane-error-preview-nr-2a').textContent,
    ).toContain('Hunk #2 rejected in payment-pool.ts');

    // Click handoff summary list item -> focuses destination nodeRun.
    fireEvent.click(screen.getByTestId('swimlane-handoff-item-ha-2'));
    expect(onSelectNodeRun).toHaveBeenCalledWith(
      'nr-4',
      expect.objectContaining({ nodeRunId: 'nr-4' }),
    );

    // Click "导出脱敏复盘 (.md)" -> calls /replay and triggers sanitized Blob download.
    fireEvent.click(screen.getByTestId('swimlane-export-replay-btn'));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(
        '/orchestrations/runs/run-42/replay',
        expect.objectContaining({ skipGlobalToast: true }),
      );
    });
    expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy).toHaveBeenCalledWith('blob:mock-replay-url');
    expect(screen.getByTestId('swimlane-export-meta').textContent).toContain(
      'run-42-redacted.md',
    );
    expect(message.success).toHaveBeenCalledTimes(1);

    createObjectURLSpy.mockRestore();
    revokeObjectURLSpy.mockRestore();
    clickSpy.mockRestore();
  });

  it('honors prefers-reduced-motion and renders English labels cleanly in dark mode', async () => {
    stubMatchMedia(true);
    await setLanguage('en');

    render(
      <ConfigProvider theme={{ algorithm: antdTheme.darkAlgorithm }}>
        <RunSwimlaneTimeline
          runId="run-42"
          initialData={makeSwimlaneResponse()}
        />
      </ConfigProvider>,
    );

    expect(screen.getByText('Highlight Critical Path')).toBeTruthy();
    expect(screen.getByText('Export Redacted Replay (.md)')).toBeTruthy();

    const bar = screen.getByTestId('swimlane-bar-nr-1');
    expect(bar.style.transition).toBe('none');
  });

  it('renders backend swimlane DTO shapes (startOffsetMs, nodeKey-only arrows with triggerOn, milestone offsetMs) accurately (Bug 1)', () => {
    const onSelectNodeRun = vi.fn();
    const backendData: RunSwimlaneResponse = {
      summary: {
        runId: 'run-dto-1',
        graphId: 'graph-dto-1',
        status: 'succeeded',
        totalDurationMs: 10_000,
        nodeRunCount: 2,
        failedCount: 1,
        replanCount: 1,
        criticalPathDurationMs: 8_000,
      },
      lanes: [
        {
          laneId: 'lane-triage',
          label: 'Triage',
          nodeType: 'employee_node',
          bars: [
            {
              nodeRunId: 'nr-triage',
              nodeKey: 'triage_node',
              attempt: 1,
              state: 'failed',
              startOffsetMs: 1_000,
              durationMs: 3_000,
              isCriticalPath: true,
              errorPreview: 'timeout',
            },
          ],
        },
        {
          laneId: 'lane-fix',
          label: 'Fixer',
          nodeType: 'employee_node',
          bars: [
            {
              nodeRunId: 'nr-fix',
              nodeKey: 'fix_node',
              attempt: 1,
              state: 'succeeded',
              startOffsetMs: 5_000,
              durationMs: 4_000,
              isCriticalPath: true,
              errorPreview: null,
            },
          ],
        },
      ],
      handoffArrows: [
        {
          fromNodeKey: 'triage_node',
          toNodeKey: 'fix_node',
          triggerOn: 'failed',
          branchKey: 'fallback_branch',
        },
      ],
      milestones: [
        {
          offsetMs: 5_000,
          kind: 'intervention',
          label: 'Replan branch triggered',
        },
      ],
    };

    render(
      <ConfigProvider>
        <RunSwimlaneTimeline
          runId="run-dto-1"
          initialData={backendData}
          onSelectNodeRun={onSelectNodeRun}
        />
      </ConfigProvider>,
    );

    // Bars positioned via startOffsetMs (10% and 50%) rather than stacked at 0%
    expect(screen.getByTestId('swimlane-bar-nr-triage').style.left).toBe('10%');
    expect(screen.getByTestId('swimlane-bar-nr-fix').style.left).toBe('50%');

    // SVG overlay renders handoff arrow path resolved via barByNodeKeyMap
    const svg = screen.getByTestId('swimlane-handoff-svg');
    expect(svg.querySelectorAll('path[marker-end]').length).toBe(1);

    // Handoff list maps triggerOn='failed' -> replan label and resolves nodeRunId on click
    const handoffItem = screen.getByTestId('swimlane-handoff-item-0');
    expect(handoffItem.textContent).toContain('重规划跳转');
    expect(handoffItem.textContent).toContain('fallback_branch');
    fireEvent.click(handoffItem);
    expect(onSelectNodeRun).toHaveBeenCalledWith(
      'nr-fix',
      expect.objectContaining({ nodeRunId: 'nr-fix', nodeKey: 'fix_node' }),
    );

    // Milestone marker positioned via offsetMs (50%) and strip formats +5.00s
    expect(screen.getByTestId('swimlane-milestone-0').style.left).toBe('50%');
    expect(screen.getByTestId('swimlane-milestones-strip').textContent).toContain(
      '+5.00s',
    );
  });
});
