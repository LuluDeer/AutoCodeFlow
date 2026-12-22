/** R32 · DAG 多 attempt 聚合：主状态取最大 attempt，不依赖 nodeRuns 数组顺序。 */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { aggregateNodeRuns } from '../dag';
import GraphDagView from '../components/GraphDagView';
import type { NodeRun } from '../api';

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

describe('aggregateNodeRuns', () => {
  it('同节点 attempt1 failed + attempt2 running → 主状态 running、attempts=2', () => {
    const out = aggregateNodeRuns([
      run({ nodeId: 'n1', state: 'failed', attempt: 1 }),
      run({ nodeId: 'n1', state: 'running', attempt: 2 }),
    ]);
    expect(out.get('n1')).toMatchObject({ state: 'running', attempt: 2, attempts: 2 });
  });

  it('attempt2 failed + attempt1 succeeded → failed；乱序输入结果一致', () => {
    const a = run({ nodeId: 'n1', state: 'succeeded', attempt: 1 });
    const b = run({ nodeId: 'n1', state: 'failed', attempt: 2 });
    const first = aggregateNodeRuns([a, b]);
    const second = aggregateNodeRuns([b, a]);
    expect(first.get('n1')).toMatchObject({ state: 'failed', attempt: 2, attempts: 2 });
    expect(second.get('n1')).toEqual(first.get('n1'));
  });

  it('单条 attempt 保持原状态与 attempts=1', () => {
    const out = aggregateNodeRuns([run({ nodeId: 'n1', state: 'created', attempt: 1 })]);
    expect(out.get('n1')).toMatchObject({ state: 'created', attempt: 1, attempts: 1 });
  });

  it('缺 attempt 时按 startedAt/finishedAt 兜底；平手按 id 字典序确定', () => {
    const older = run({ nodeId: 'n1', state: 'succeeded', id: 'a', attempt: undefined as never, startedAt: '2026-12-20T00:00:00Z' });
    const newer = run({ nodeId: 'n1', state: 'running', id: 'b', attempt: undefined as never, startedAt: '2026-12-21T00:00:00Z' });
    expect(aggregateNodeRuns([older, newer]).get('n1')?.state).toBe('running');
    expect(aggregateNodeRuns([newer, older]).get('n1')?.state).toBe('running');
    const t1 = run({ nodeId: 'n2', state: 'failed', id: 'a', attempt: undefined as never });
    const t2 = run({ nodeId: 'n2', state: 'running', id: 'b', attempt: undefined as never });
    expect(aggregateNodeRuns([t1, t2]).get('n2')?.state).toBe('running');
    expect(aggregateNodeRuns([t2, t1]).get('n2')?.state).toBe('running');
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

describe('GraphDagView 多 attempt 渲染', () => {
  const nodes = [{ id: 'n1', nodeKey: 'prepare', nodeType: 'script_sop' }] as never[];
  const edges: never[] = [];

  it('同节点两次 attempt：data-attempts=2、主状态取最新，并显示 ×2', () => {
    const { container } = render(
      <GraphDagView
        nodes={nodes}
        edges={edges}
        nodeRuns={[
          run({ nodeId: 'n1', state: 'failed', attempt: 1 }),
          run({ nodeId: 'n1', state: 'running', attempt: 2 }),
        ]}
        onSelectNode={() => {}}
      />,
    );
    const node = container.querySelector('[data-testid="orch-node"]');
    expect(node?.getAttribute('data-attempts')).toBe('2');
    expect(node?.getAttribute('data-latest-attempt')).toBe('2');
    expect(node?.textContent).toContain('×2');
    expect(screen.getByTestId('orch-node')).toBeTruthy();
  });

  it('单 attempt 不显示 ×N，属性为 1', () => {
    const { container } = render(
      <GraphDagView
        nodes={nodes}
        edges={edges}
        nodeRuns={[run({ nodeId: 'n1', state: 'succeeded', attempt: 1 })]}
        onSelectNode={() => {}}
      />,
    );
    const node = container.querySelector('[data-testid="orch-node"]');
    expect(node?.getAttribute('data-attempts')).toBe('1');
    expect(node?.textContent).not.toContain('×');
  });
});
