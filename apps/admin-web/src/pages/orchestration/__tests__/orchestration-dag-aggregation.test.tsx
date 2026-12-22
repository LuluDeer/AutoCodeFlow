/** R33 · DAG 多 attempt 聚合：状态折叠规则、顺序/重复、只叠加状态不改图结构。 */
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { aggregateNodeRunState, aggregateNodeRuns } from '../dag';
import GraphDagView from '../components/GraphDagView';
import type { GraphEdge, GraphNode, NodeRun } from '../api';
import { node, T } from './helpers';

function run(overrides: Partial<NodeRun> & { nodeId: string; state: string }): NodeRun {
  return {
    id: `id-${overrides.nodeId}-${overrides.attempt ?? 1}`,
    attempt: 1,
    checkpointSeq: 0,
    dedupeKey: `k-${overrides.nodeId}-${overrides.attempt ?? 1}`,
    inputSnapshot: {},
    runId: 'r1',
    ...overrides,
  } as NodeRun;
}

const graphNodes: GraphNode[] = [
  node('n1', 'prepare', 'script'),
  node('n2', 'finish', 'script'),
];

const graphEdges: GraphEdge[] = [
  {
    id: 'e1',
    graphId: T.g1,
    fromNodeId: 'n1',
    toNodeId: 'n2',
    branchKey: null,
    condition: {} as Record<string, never>,
    createdAt: '2026-12-14T01:00:00.000Z',
  },
];

describe('aggregateNodeRunState — 状态多重集折叠', () => {
  it('空集 → undefined（缺席不是状态）', () => {
    expect(aggregateNodeRunState([])).toBeUndefined();
  });

  it('任一 running/active 优先于失败', () => {
    expect(aggregateNodeRunState(['failed', 'running'])).toBe('running');
    expect(aggregateNodeRunState(['running', 'failed'])).toBe('running');
    expect(aggregateNodeRunState(['failed', 'blocked'])).toBe('blocked');
    expect(aggregateNodeRunState(['failed', 'escalated'])).toBe('escalated');
    expect(aggregateNodeRunState(['blocked', 'running'])).toBe('running');
  });

  it('全结算且任一 failed → failed；否则按 succeeded → cancelled → taken_over', () => {
    expect(aggregateNodeRunState(['succeeded', 'failed'])).toBe('failed');
    expect(aggregateNodeRunState(['failed', 'succeeded'])).toBe('failed');
    expect(aggregateNodeRunState(['succeeded', 'succeeded'])).toBe('succeeded');
    expect(aggregateNodeRunState(['succeeded', 'cancelled'])).toBe('succeeded');
    expect(aggregateNodeRunState(['cancelled', 'taken_over'])).toBe('cancelled');
    expect(aggregateNodeRunState(['taken_over'])).toBe('taken_over');
  });

  it('全排队/未开始 → pending；未结算 + 已结算 → running（开始了没结束）', () => {
    expect(aggregateNodeRunState(['created'])).toBe('pending');
    expect(aggregateNodeRunState(['queued', 'created'])).toBe('pending');
    expect(aggregateNodeRunState(['queued', 'succeeded'])).toBe('running');
    expect(aggregateNodeRunState(['created', 'failed'])).toBe('running');
  });

  it('折叠与输入顺序无关；未知状态不抛，只在只剩未知时按字典序取一个', () => {
    const permutations = [
      ['failed', 'running', 'queued'],
      ['queued', 'failed', 'running'],
      ['running', 'queued', 'failed'],
    ];
    for (const states of permutations) expect(aggregateNodeRunState(states)).toBe('running');
    expect(aggregateNodeRunState(['weird_state'])).toBe('weird_state');
    expect(aggregateNodeRunState(['weird_state', 'failed'])).toBe('failed');
    expect(aggregateNodeRunState(['weird_b', 'weird_a'])).toBe('weird_a');
  });
});

describe('aggregateNodeRuns — 按 nodeId 聚合', () => {
  it('空集 → 空 Map', () => {
    expect(aggregateNodeRuns([]).size).toBe(0);
  });

  it('attempt1 failed + attempt2 running → 聚合 running；倒序输入结果一致', () => {
    const failed = run({ nodeId: 'n1', state: 'failed', attempt: 1 });
    const running = run({ nodeId: 'n1', state: 'running', attempt: 2 });
    const out = aggregateNodeRuns([failed, running]);
    expect(out.get('n1')).toMatchObject({
      state: 'running',
      attempt: 2,
      attempts: 2,
      latestId: 'id-n1-2',
    });
    expect(aggregateNodeRuns([running, failed]).get('n1')).toEqual(out.get('n1'));
  });

  it('全结算且任一 failed → failed（即使还有 succeeded）；全排队 → pending', () => {
    const out = aggregateNodeRuns([
      run({ nodeId: 'n1', state: 'succeeded', attempt: 1 }),
      run({ nodeId: 'n1', state: 'failed', attempt: 2 }),
      run({ nodeId: 'n2', state: 'queued', attempt: 1 }),
      run({ nodeId: 'n2', state: 'created', attempt: 2 }),
    ]);
    expect(out.get('n1')?.state).toBe('failed');
    expect(out.get('n2')?.state).toBe('pending');
    expect(out.get('n2')?.attempts).toBe(2);
  });

  it('重复行按 id 去重（缺 id 时按 dedupeKey），不虚增 attempts，也不改变聚合状态', () => {
    const a = run({ nodeId: 'n1', state: 'failed', attempt: 1 });
    const b = run({ nodeId: 'n1', state: 'running', attempt: 2 });
    const out = aggregateNodeRuns([a, a, b, b, a]);
    expect(out.get('n1')).toMatchObject({ state: 'running', attempts: 2, attempt: 2 });

    const noIdA = run({ nodeId: 'n2', state: 'succeeded', attempt: 1, id: undefined as never, dedupeKey: 'same' });
    const noIdB = run({ nodeId: 'n2', state: 'succeeded', attempt: 1, id: undefined as never, dedupeKey: 'same' });
    expect(aggregateNodeRuns([noIdA, noIdB]).get('n2')?.attempts).toBe(1);
  });

  it('缺 attempt 时按 startedAt/finishedAt 兜底选 latestId；平手按 id 字典序', () => {
    const older = run({ nodeId: 'n1', state: 'succeeded', id: 'a', attempt: undefined as never, startedAt: '2026-12-20T00:00:00Z' });
    const newer = run({ nodeId: 'n1', state: 'running', id: 'b', attempt: undefined as never, startedAt: '2026-12-21T00:00:00Z' });
    const out = aggregateNodeRuns([older, newer]).get('n1');
    expect(out).toMatchObject({ state: 'running', attempt: 0, attempts: 2, latestId: 'b' });
    expect(aggregateNodeRuns([newer, older]).get('n1')).toEqual(out);

    const t1 = run({ nodeId: 'n2', state: 'failed', id: 'a', attempt: 1 });
    const t2 = run({ nodeId: 'n2', state: 'running', id: 'b', attempt: 1 });
    expect(aggregateNodeRuns([t1, t2]).get('n2')?.latestId).toBe('b');
    expect(aggregateNodeRuns([t2, t1]).get('n2')?.latestId).toBe('b');
  });

  it('忽略畸形项；未知 state 原样保留不抛', () => {
    const out = aggregateNodeRuns([
      null as never,
      { nodeId: '', state: 'x' } as never,
      run({ nodeId: 'n1', state: 'weird_state', attempt: 1 }),
    ]);
    expect([...out.keys()]).toEqual(['n1']);
    expect(out.get('n1')?.state).toBe('weird_state');
  });
});

describe('GraphDagView 多 attempt 聚合渲染', () => {
  const renderDag = (nodeRuns?: readonly NodeRun[]) =>
    render(
      <GraphDagView
        nodes={graphNodes}
        edges={graphEdges}
        nodeRuns={nodeRuns}
        onSelectNode={() => {}}
      />,
    );

  it('同节点 failed + running → 聚合 running（不依赖输入顺序），显示 ×2；未观察节点无状态', () => {
    const orders = [
      [run({ nodeId: 'n1', state: 'failed', attempt: 1 }), run({ nodeId: 'n1', state: 'running', attempt: 2 })],
      [run({ nodeId: 'n1', state: 'running', attempt: 2 }), run({ nodeId: 'n1', state: 'failed', attempt: 1 })],
    ];
    for (const nodeRuns of orders) {
      const { container, unmount } = renderDag(nodeRuns);
      const first = container.querySelector('[data-testid="orch-node"][data-node-key="prepare"]');
      expect(first?.getAttribute('data-state')).toBe('running');
      expect(first?.getAttribute('data-attempts')).toBe('2');
      expect(first?.getAttribute('data-latest-attempt')).toBe('2');
      expect(first?.textContent).toContain('运行中');
      expect(first?.textContent).toContain('×2');

      const second = container.querySelector('[data-testid="orch-node"][data-node-key="finish"]');
      expect(second?.hasAttribute('data-state')).toBe(false);
      expect(second?.textContent).not.toContain('×');
      unmount();
    }
  });

  it('全结算任一 failed → failed；重复行不虚增 attempts', () => {
    const failed = run({ nodeId: 'n1', state: 'failed', attempt: 1 });
    const succeeded = run({ nodeId: 'n1', state: 'succeeded', attempt: 2 });
    const { container } = renderDag([failed, succeeded, failed, succeeded]);
    const nodeEl = container.querySelector('[data-testid="orch-node"][data-node-key="prepare"]');
    expect(nodeEl?.getAttribute('data-state')).toBe('failed');
    expect(nodeEl?.getAttribute('data-attempts')).toBe('2');
    expect(nodeEl?.textContent).toContain('失败');
    expect(nodeEl?.textContent).toContain('×2');
  });

  it('全排队/未开始 → pending（待运行）', () => {
    const { container } = renderDag([
      run({ nodeId: 'n1', state: 'created', attempt: 1 }),
      run({ nodeId: 'n1', state: 'queued', attempt: 2 }),
    ]);
    const nodeEl = container.querySelector('[data-testid="orch-node"][data-node-key="prepare"]');
    expect(nodeEl?.getAttribute('data-state')).toBe('pending');
    expect(nodeEl?.textContent).toContain('待运行');
    expect(nodeEl?.textContent).toContain('×2');
  });

  it('单 attempt 保持原状态且不显示 ×N', () => {
    const { container } = renderDag([run({ nodeId: 'n1', state: 'succeeded', attempt: 1 })]);
    const nodeEl = container.querySelector('[data-testid="orch-node"][data-node-key="prepare"]');
    expect(nodeEl?.getAttribute('data-state')).toBe('succeeded');
    expect(nodeEl?.getAttribute('data-attempts')).toBe('1');
    expect(nodeEl?.textContent).toContain('成功');
    expect(nodeEl?.textContent).not.toContain('×');
  });

  it('聚合只叠加状态：节点/边集合与布局不变，未知 nodeId 的 run 不增删图元素', () => {
    const base = renderDag();
    const layoutOf = (container: HTMLElement) => ({
      nodes: [...container.querySelectorAll('[data-testid="orch-node"]')].map((el) => ({
        key: el.getAttribute('data-node-key'),
        x: el.querySelector('rect')?.getAttribute('x'),
        y: el.querySelector('rect')?.getAttribute('y'),
      })),
      edges: [...container.querySelectorAll('[data-testid="orch-edge"]')].map((el) =>
        el.getAttribute('d'),
      ),
    });
    const before = layoutOf(base.container);
    base.unmount();

    const withRuns = renderDag([
      run({ nodeId: 'n1', state: 'failed', attempt: 1 }),
      run({ nodeId: 'n1', state: 'running', attempt: 2 }),
      run({ nodeId: 'ghost', state: 'running', attempt: 1 }),
    ]);
    expect(layoutOf(withRuns.container)).toEqual(before);
    expect(withRuns.container.querySelectorAll('[data-testid="orch-node"]')).toHaveLength(
      graphNodes.length,
    );
    expect(withRuns.container.querySelectorAll('[data-testid="orch-edge"]')).toHaveLength(
      graphEdges.length,
    );
    expect(withRuns.container.querySelector('[data-node-key="ghost"]')).toBeNull();
  });
});
