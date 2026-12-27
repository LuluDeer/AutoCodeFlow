import { ConfigProvider, theme as antdTheme } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../api/client';
import {
  type BlastRadiusSimulationResponse,
  type DependencyDagGraphResponse,
} from '../../api/dependencyDag';
import {
  buildBlastVisualIndex,
  buildDagRiskIndex,
  computeDagLayout,
  resolveBlastNodeRole,
} from './dependencyDagTypes';
import DependencyDagBlastModalDefault, {
  DependencyDagBlastModal,
} from './DependencyDagBlastModal';
import { setLanguage } from '../../i18n';

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

function makeGraphFixture(
  overrides: Partial<DependencyDagGraphResponse> = {},
): DependencyDagGraphResponse {
  return {
    nodes: [
      {
        id: 'trigger:trig-1',
        kind: 'trigger',
        label: 'Alertmanager Webhook',
        status: 'enabled',
        projectId: 'proj-alpha',
        meta: { entityId: 'trig-1' },
      },
      {
        id: 'trigger:trig-orphan',
        kind: 'trigger',
        label: 'Legacy GitLab Hook',
        status: 'disabled',
        projectId: 'proj-alpha',
        meta: { entityId: 'trig-orphan' },
      },
      {
        id: 'task:task-sync',
        kind: 'task',
        label: 'Billing Sync Task',
        status: 'active',
        projectId: 'proj-alpha',
        meta: { entityId: 'task-sync' },
      },
      {
        id: 'task:task-report',
        kind: 'task',
        label: 'Nightly Settlement Task',
        status: 'active',
        projectId: 'proj-alpha',
        meta: { entityId: 'task-report' },
      },
      {
        id: 'briefing:brief-1',
        kind: 'briefing',
        label: 'Finance Daily Briefing',
        status: 'active',
        projectId: 'proj-alpha',
        meta: { entityId: 'brief-1' },
      },
      {
        id: 'executor:exec-main',
        kind: 'executor',
        label: 'Prod Executor West-1',
        status: 'online',
        projectId: null,
        meta: { entityId: 'exec-main' },
      },
      {
        id: 'credential:cred-db',
        kind: 'credential',
        label: 'Ledger DB Credential',
        status: 'active',
        projectId: 'proj-alpha',
        meta: { entityId: 'cred-db' },
      },
    ],
    edges: [
      {
        fromId: 'trigger:trig-1',
        toId: 'task:task-sync',
        relation: 'triggers',
      },
      {
        fromId: 'task:task-sync',
        toId: 'task:task-report',
        relation: 'chains_to',
      },
      {
        fromId: 'task:task-report',
        toId: 'task:task-sync',
        relation: 'chains_to',
      },
      {
        fromId: 'task:task-report',
        toId: 'briefing:brief-1',
        relation: 'publishes_to',
      },
      {
        fromId: 'task:task-sync',
        toId: 'executor:exec-main',
        relation: 'executes_on',
      },
      {
        fromId: 'executor:exec-main',
        toId: 'credential:cred-db',
        relation: 'uses_credential',
      },
    ],
    cycles: [
      {
        cycleId: 'cycle-1',
        nodeIds: ['task:task-sync', 'task:task-report', 'task:task-sync'],
        nodeLabels: ['Billing Sync Task', 'Nightly Settlement Task', 'Billing Sync Task'],
        sccNodeIds: ['task:task-report', 'task:task-sync'],
        length: 2,
        isSelfLoop: false,
        relations: ['chains_to', 'chains_to'],
        severity: 'critical',
        summary: 'Mutual task chain cycle between Billing Sync Task and Nightly Settlement Task.',
      },
    ],
    orphans: [
      {
        nodeId: 'trigger:trig-orphan',
        kind: 'trigger',
        label: 'Legacy GitLab Hook',
        reason: 'disabled_trigger',
        severity: 'medium',
        targetId: 'task:missing-1',
        targetLabel: 'Deleted Pipeline Task',
        detail: 'Inbound trigger is disabled and references a missing target task.',
        recommendation: 'Archive or re-bind this trigger to an active task.',
      },
    ],
    spofs: [
      {
        nodeId: 'executor:exec-main',
        kind: 'executor',
        label: 'Prod Executor West-1',
        status: 'online',
        directFanOut: 4,
        transitiveDownstreamCount: 6,
        downstreamNodeIds: ['task:task-sync', 'task:task-report', 'briefing:brief-1'],
        severity: 'high',
        reason: 'Single online executor serving 4 critical scheduled jobs.',
        recommendation: 'Register a standby executor in West-2 and distribute affinity.',
      },
    ],
    stats: {
      totalNodes: 7,
      totalEdges: 6,
      nodeCountByKind: {
        trigger: 2,
        topic_sub: 0,
        task: 2,
        orchestration: 0,
        briefing: 1,
        executor: 1,
        credential: 1,
      },
      edgeCountByRelation: {
        triggers: 1,
        publishes_to: 1,
        executes_on: 1,
        uses_credential: 1,
        invokes_sop: 0,
        chains_to: 2,
      },
      cycleCount: 1,
      orphanCount: 1,
      spofCount: 1,
      healthScore: 62,
    },
    degradedSources: [],
    generatedAt: '2026-12-27T03:30:00.000Z',
    ...overrides,
  };
}

function makeBlastFixture(
  overrides: Partial<BlastRadiusSimulationResponse> = {},
): BlastRadiusSimulationResponse {
  return {
    targetNode: {
      id: 'trigger:trig-1',
      kind: 'trigger',
      label: 'Alertmanager Webhook',
      status: 'enabled',
      projectId: 'proj-alpha',
      meta: { entityId: 'trig-1' },
    },
    maxDepth: 6,
    reachedDepth: 3,
    truncatedByMaxDepth: false,
    severity: 'high',
    totalImpactedCount: 3,
    directImpactedCount: 1,
    transitiveImpactedCount: 2,
    impactedCountByKind: {
      trigger: 0,
      topic_sub: 0,
      task: 2,
      orchestration: 0,
      briefing: 1,
      executor: 0,
      credential: 0,
    },
    directImpacted: [
      {
        nodeId: 'task:task-sync',
        kind: 'task',
        label: 'Billing Sync Task',
        status: 'active',
        depth: 1,
        impactType: 'direct',
        viaRelation: 'triggers',
        path: ['trigger:trig-1', 'task:task-sync'],
        projectId: 'proj-alpha',
      },
    ],
    transitiveImpacted: [
      {
        nodeId: 'task:task-report',
        kind: 'task',
        label: 'Nightly Settlement Task',
        status: 'active',
        depth: 2,
        impactType: 'transitive',
        viaRelation: 'chains_to',
        path: ['trigger:trig-1', 'task:task-sync', 'task:task-report'],
        projectId: 'proj-alpha',
      },
      {
        nodeId: 'briefing:brief-1',
        kind: 'briefing',
        label: 'Finance Daily Briefing',
        status: 'active',
        depth: 3,
        impactType: 'transitive',
        viaRelation: 'publishes_to',
        path: ['trigger:trig-1', 'task:task-sync', 'task:task-report', 'briefing:brief-1'],
        projectId: 'proj-alpha',
      },
    ],
    impactedNodes: [
      {
        nodeId: 'task:task-sync',
        kind: 'task',
        label: 'Billing Sync Task',
        status: 'active',
        depth: 1,
        impactType: 'direct',
        viaRelation: 'triggers',
        path: ['trigger:trig-1', 'task:task-sync'],
        projectId: 'proj-alpha',
      },
      {
        nodeId: 'task:task-report',
        kind: 'task',
        label: 'Nightly Settlement Task',
        status: 'active',
        depth: 2,
        impactType: 'transitive',
        viaRelation: 'chains_to',
        path: ['trigger:trig-1', 'task:task-sync', 'task:task-report'],
        projectId: 'proj-alpha',
      },
      {
        nodeId: 'briefing:brief-1',
        kind: 'briefing',
        label: 'Finance Daily Briefing',
        status: 'active',
        depth: 3,
        impactType: 'transitive',
        viaRelation: 'publishes_to',
        path: ['trigger:trig-1', 'task:task-sync', 'task:task-report', 'briefing:brief-1'],
        projectId: 'proj-alpha',
      },
    ],
    impactTree: {
      nodeId: 'trigger:trig-1',
      kind: 'trigger',
      label: 'Alertmanager Webhook',
      status: 'enabled',
      depth: 0,
      viaRelation: null,
      children: [
        {
          nodeId: 'task:task-sync',
          kind: 'task',
          label: 'Billing Sync Task',
          status: 'active',
          depth: 1,
          viaRelation: 'triggers',
          children: [
            {
              nodeId: 'task:task-report',
              kind: 'task',
              label: 'Nightly Settlement Task',
              status: 'active',
              depth: 2,
              viaRelation: 'chains_to',
              children: [
                {
                  nodeId: 'briefing:brief-1',
                  kind: 'briefing',
                  label: 'Finance Daily Briefing',
                  status: 'active',
                  depth: 3,
                  viaRelation: 'publishes_to',
                  children: [],
                },
              ],
            },
          ],
        },
      ],
    },
    mitigationChecklist: [
      {
        order: 1,
        priority: 'p0',
        action: 'Pause downstream settlement chain before trigger maintenance',
        detail: 'Prevents partial billing snapshots from reaching Finance Daily Briefing.',
        affectedNodeIds: ['task:task-sync', 'task:task-report'],
      },
      {
        order: 2,
        priority: 'p1',
        action: 'Notify Finance Briefing subscribers of delayed report',
        detail: 'Schedule fallback manual summary if outage exceeds 15 minutes.',
        affectedNodeIds: ['briefing:brief-1'],
      },
    ],
    degradedSources: [],
    simulatedAt: '2026-12-27T03:35:00.000Z',
    ...overrides,
  };
}

function stubMatchMedia() {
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
}

function renderModal(
  props: Partial<React.ComponentProps<typeof DependencyDagBlastModal>> = {},
  options: { dark?: boolean } = {},
) {
  const onClose = props.onClose ?? vi.fn();
  return {
    onClose,
    ...render(
      <ConfigProvider
        theme={{
          algorithm: options.dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
          token: { motion: false },
        }}
      >
        <DependencyDagBlastModal
          open
          projectId="proj-alpha"
          onClose={onClose}
          {...props}
        />
      </ConfigProvider>,
    ),
  };
}

beforeAll(() => {
  stubMatchMedia();
  if (typeof ResizeObserver === 'undefined') {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
});

beforeEach(async () => {
  vi.clearAllMocks();
  stubMatchMedia();
  await setLanguage('zh');
});

afterEach(() => {
  cleanup();
});

describe('dependencyDagTypes deterministic layout & indexing', () => {
  it('computes deterministic left-to-right layered positions grouped by kind and handles cycles/self-loops', () => {
    const graph = makeGraphFixture({
      edges: [
        ...makeGraphFixture().edges,
        {
          fromId: 'task:task-sync',
          toId: 'task:task-sync',
          relation: 'chains_to',
        },
      ],
    });
    const riskIndex = buildDagRiskIndex(graph);
    const first = computeDagLayout(graph.nodes, graph.edges, riskIndex);
    const second = computeDagLayout(graph.nodes, graph.edges, riskIndex);

    expect(first.columns.map((c) => c.kind)).toEqual([
      'trigger',
      'task',
      'briefing',
      'executor',
      'credential',
    ]);
    // X positions strictly increase left-to-right across lanes
    for (let i = 1; i < first.columns.length; i += 1) {
      expect(first.columns[i].x).toBeGreaterThan(first.columns[i - 1].x);
    }
    // Identical deterministic placement across runs
    expect(first.nodes.map((n) => [n.node.id, n.x, n.y])).toEqual(
      second.nodes.map((n) => [n.node.id, n.x, n.y]),
    );
    // Self-loop edge geometry emitted cleanly
    expect(first.edges.some((e) => e.direction === 'self-loop')).toBe(true);
    // Risk flags attached to layout nodes
    expect(first.nodeById.get('task:task-sync')?.inCycle).toBe(true);
    expect(first.nodeById.get('trigger:trig-orphan')?.isOrphan).toBe(true);
    expect(first.nodeById.get('executor:exec-main')?.spof?.directFanOut).toBe(4);
  });

  it('classifies root, direct, transitive, and unaffected blast roles accurately', () => {
    const blast = makeBlastFixture();
    const index = buildBlastVisualIndex(blast);
    expect(resolveBlastNodeRole('trigger:trig-1', index)).toBe('root');
    expect(resolveBlastNodeRole('task:task-sync', index)).toBe('direct');
    expect(resolveBlastNodeRole('task:task-report', index)).toBe('transitive');
    expect(resolveBlastNodeRole('briefing:brief-1', index)).toBe('transitive');
    expect(resolveBlastNodeRole('trigger:trig-orphan', index)).toBe('unaffected');
    expect(index.directEdgeKeys.has('trigger:trig-1->task:task-sync')).toBe(true);
    expect(index.transitiveEdgeKeys.has('task:task-sync->task:task-report')).toBe(true);
  });
});

describe('DependencyDagBlastModal', () => {
  it('exports default component equal to named export for React.lazy compatibility', () => {
    expect(DependencyDagBlastModalDefault).toBe(DependencyDagBlastModal);
  });

  it('fetches GET /scheduler/dependency-dag/graph and renders layered SVG with Cycle/Orphan/SPOF badges and sidebar tabs', async () => {
    vi.mocked(client.get).mockResolvedValueOnce(makeGraphFixture());

    renderModal({ projectId: 'proj-alpha' });

    await waitFor(() => {
      expect(screen.getByTestId('dependency-dag-svg')).toBeTruthy();
    });

    expect(client.get).toHaveBeenCalledWith(
      '/scheduler/dependency-dag/graph',
      expect.objectContaining({
        params: { projectId: 'proj-alpha' },
        skipGlobalToast: true,
      }),
    );

    // KPI counts & health score
    expect(screen.getByTestId('dag-health-score').textContent).toContain('62/100');
    expect(screen.getByTestId('dag-kpi-cycles').textContent).toBe('1');
    expect(screen.getByTestId('dag-kpi-orphans').textContent).toBe('1');
    expect(screen.getByTestId('dag-kpi-spofs').textContent).toBe('1');

    // Risk badge attributes on SVG nodes
    const cycleNode = screen.getByTestId('dag-node-task:task-sync');
    expect(cycleNode.getAttribute('data-risk-cycle')).toBe('true');
    expect(cycleNode.querySelector('.acf-dag-node-cycle-ring')).toBeTruthy();

    const orphanNode = screen.getByTestId('dag-node-trigger:trig-orphan');
    expect(orphanNode.getAttribute('data-risk-orphan')).toBe('true');

    const spofNode = screen.getByTestId('dag-node-executor:exec-main');
    expect(spofNode.getAttribute('data-risk-spof')).toBe('true');

    // Hover highlights incident edges
    fireEvent.mouseEnter(screen.getByTestId('dag-node-trigger:trig-1'));
    expect(
      screen
        .getByTestId('dag-edge-trigger:trig-1-task:task-sync')
        .getAttribute('data-highlighted'),
    ).toBe('true');

    // Sidebar tabs render Cycles by default, then switch to Orphans and SPOFs
    expect(screen.getByTestId('dag-cycle-item-cycle-1')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /孤立 \(1\)/ }));
    await waitFor(() => {
      expect(screen.getByTestId('dag-orphan-item-trigger:trig-orphan')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('tab', { name: /单点 \(1\)/ }));
    await waitFor(() => {
      expect(screen.getByTestId('dag-spof-item-executor:exec-main')).toBeTruthy();
    });
  });

  it('click-to-simulate calls POST /scheduler/dependency-dag/blast-radius, dims unaffected SVG nodes, and renders severity + breakdown + ordered mitigations', async () => {
    vi.mocked(client.get).mockResolvedValueOnce(makeGraphFixture());
    vi.mocked(client.post).mockResolvedValueOnce(makeBlastFixture());

    renderModal({ projectId: 'proj-alpha' });

    await waitFor(() => {
      expect(screen.getByTestId('dag-node-trigger:trig-1')).toBeTruthy();
    });

    // Click SVG node directly
    fireEvent.click(screen.getByTestId('dag-node-trigger:trig-1'));

    await waitFor(() => {
      expect(screen.getByTestId('dag-blast-panel')).toBeTruthy();
    });

    expect(client.post).toHaveBeenCalledWith(
      '/scheduler/dependency-dag/blast-radius',
      {
        targetNodeId: 'trigger:trig-1',
        projectId: 'proj-alpha',
        maxDepth: 6,
      },
      expect.objectContaining({ skipGlobalToast: true }),
    );

    // Canvas activates blast overlay; unaffected nodes dim; direct vs transitive highlighted
    const canvas = screen.getByTestId('dependency-dag-canvas');
    expect(canvas.getAttribute('data-blast-active')).toBe('true');

    expect(
      screen.getByTestId('dag-node-trigger:trig-1').getAttribute('data-blast-role'),
    ).toBe('root');
    expect(
      screen.getByTestId('dag-node-task:task-sync').getAttribute('data-blast-role'),
    ).toBe('direct');
    expect(
      screen.getByTestId('dag-node-task:task-report').getAttribute('data-blast-role'),
    ).toBe('transitive');
    expect(
      screen.getByTestId('dag-node-briefing:brief-1').getAttribute('data-blast-role'),
    ).toBe('transitive');

    const unaffectedNode = screen.getByTestId('dag-node-trigger:trig-orphan');
    expect(unaffectedNode.getAttribute('data-blast-role')).toBe('unaffected');
    expect(unaffectedNode.getAttribute('class')).toContain('acf-dag-node--dimmed');

    // Blast edges highlighted vs dimmed
    expect(
      screen
        .getByTestId('dag-edge-trigger:trig-1-task:task-sync')
        .getAttribute('data-blast-edge'),
    ).toBe('direct');
    expect(
      screen
        .getByTestId('dag-edge-task:task-sync-task:task-report')
        .getAttribute('data-blast-edge'),
    ).toBe('transitive');
    expect(
      screen
        .getByTestId('dag-edge-executor:exec-main-credential:cred-db')
        .getAttribute('data-blast-edge'),
    ).toBe('dimmed');

    // Severity tier, counts breakdown, kind breakdown, and ordered mitigation checklist
    const blastPanel = screen.getByTestId('dag-blast-panel');
    expect(
      within(blastPanel)
        .getByTestId('dag-blast-severity-banner')
        .getAttribute('data-severity'),
    ).toBe('high');
    expect(within(blastPanel).getByTestId('dag-blast-total-count').textContent).toBe('3');
    expect(within(blastPanel).getByTestId('dag-blast-direct-count').textContent).toBe('1');
    expect(within(blastPanel).getByTestId('dag-blast-transitive-count').textContent).toBe('2');

    const mitigations = within(blastPanel).getByTestId('dag-blast-mitigations');
    const step1 = within(mitigations).getByTestId('dag-mitigation-step-1');
    const step2 = within(mitigations).getByTestId('dag-mitigation-step-2');
    expect(step1.textContent).toContain('P0');
    expect(step1.textContent).toContain(
      'Pause downstream settlement chain before trigger maintenance',
    );
    expect(step2.textContent).toContain('P1');

    // Clearing blast overlay restores clean graph state
    fireEvent.click(screen.getByTestId('dag-clear-blast-btn'));
    expect(screen.getByTestId('dependency-dag-canvas').getAttribute('data-blast-active')).toBe(
      'false',
    );
    expect(
      screen.getByTestId('dag-node-trigger:trig-orphan').getAttribute('data-blast-role'),
    ).toBe('none');
  });

  it('supports keyboard Enter and Space on SVG nodes to trigger blast-radius simulation', async () => {
    vi.mocked(client.get).mockResolvedValueOnce(makeGraphFixture());
    vi.mocked(client.post).mockResolvedValue(makeBlastFixture());

    renderModal();

    await waitFor(() => {
      expect(screen.getByTestId('dag-node-executor:exec-main')).toBeTruthy();
    });

    const node = screen.getByTestId('dag-node-executor:exec-main');
    fireEvent.keyDown(node, { key: 'Enter' });

    await waitFor(() => {
      expect(client.post).toHaveBeenCalledWith(
        '/scheduler/dependency-dag/blast-radius',
        expect.objectContaining({ targetNodeId: 'executor:exec-main' }),
        expect.any(Object),
      );
    });

    fireEvent.keyDown(screen.getByTestId('dag-node-task:task-sync'), { key: ' ' });
    await waitFor(() => {
      expect(client.post).toHaveBeenCalledWith(
        '/scheduler/dependency-dag/blast-radius',
        expect.objectContaining({ targetNodeId: 'task:task-sync' }),
        expect.any(Object),
      );
    });
  });

  it('renders English UI with zero fullwidth punctuation and handles dark theme + degraded sources + errors with retry', async () => {
    await setLanguage('en');
    vi.mocked(client.get)
      .mockRejectedValueOnce(new Error('Dependency backend unavailable'))
      .mockResolvedValueOnce(
        makeGraphFixture({ degradedSources: ['briefings'] }),
      );

    renderModal({ projectId: undefined }, { dark: true });

    await waitFor(() => {
      expect(screen.getByTestId('dag-graph-error')).toBeTruthy();
    });

    // Click retry inside inline error alert
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(screen.getByTestId('dependency-dag-svg')).toBeTruthy();
    });

    expect(screen.getByTestId('dag-degraded-alert').textContent).toContain('briefings');

    const modalEl = screen.getByTestId('dependency-dag-blast-modal');
    expect(modalEl.textContent).toContain('Cross-Task Dependency DAG & Blast-Radius Simulator');
    expect(modalEl.textContent).not.toMatch(/[：（）【】，。、；！？]/);
  });
});
