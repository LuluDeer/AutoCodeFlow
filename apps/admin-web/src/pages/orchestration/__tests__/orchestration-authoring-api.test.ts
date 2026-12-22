/** R30 编排图作者流 API：三条写面的真实路径、方法、请求体与返回值透传。 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../api/client';
import { orchestrationApi } from '../api';

vi.mock('../../../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn() },
}));

beforeEach(() => {
  vi.mocked(client.post).mockReset();
});

describe('orchestrationApi 作者流写面', () => {
  it('addGraphNode POST /orchestration-graphs/:id/nodes 并透传 CreateOrchestrationNodeDto', async () => {
    const created = { id: 'node-1', nodeKey: 'step-1' };
    vi.mocked(client.post).mockResolvedValueOnce(created as never);
    const payload = {
      nodeKey: 'step-1',
      nodeType: 'script' as const,
      joinPolicy: 'all' as const,
      config: { cmd: 'echo ok' } as unknown as Record<string, never>,
      slaMs: 5000,
      maxAttempts: 2,
    };

    await expect(orchestrationApi.addGraphNode('graph-1', payload)).resolves.toBe(created);

    expect(client.post).toHaveBeenCalledTimes(1);
    expect(client.post).toHaveBeenCalledWith('/orchestration-graphs/graph-1/nodes', payload);
  });

  it('addGraphEdge POST /orchestration-graphs/:id/edges 并透传 CreateOrchestrationEdgeDto', async () => {
    const created = { id: 'edge-1' };
    vi.mocked(client.post).mockResolvedValueOnce(created as never);
    const payload = {
      fromNodeId: '11111111-1111-4111-8111-111111111111',
      toNodeId: '22222222-2222-4222-8222-222222222222',
      branchKey: 'approved',
      condition: { verdict: 'allow' } as unknown as Record<string, never>,
    };

    await expect(orchestrationApi.addGraphEdge('graph-1', payload)).resolves.toBe(created);

    expect(client.post).toHaveBeenCalledWith('/orchestration-graphs/graph-1/edges', payload);
  });

  it('startGraphRun POST /orchestration-graphs/:id/runs 并透传 StartOrchestrationRunDto（不含 graphId）', async () => {
    const created = { id: 'run-1', graphId: 'graph-1', state: 'created' };
    vi.mocked(client.post).mockResolvedValueOnce(created as never);
    const payload = {
      graphVersion: 3,
      idempotencyKey: 'idem-r30',
      rootWorkItemId: '33333333-3333-4333-8333-333333333333',
      traceId: 'trace-r30',
      contextSnapshot: { k: 'v' } as unknown as Record<string, never>,
    };

    await expect(orchestrationApi.startGraphRun('graph-1', payload)).resolves.toBe(created);

    expect(client.post).toHaveBeenCalledWith('/orchestration-graphs/graph-1/runs', payload);
    expect(payload).not.toHaveProperty('graphId');
  });

  it('graphId 做 URL 编码，且错误原样抛出（不吞失败）', async () => {
    const failure = Object.assign(new Error('conflict'), { __status: 409 });
    vi.mocked(client.post).mockRejectedValueOnce(failure);

    await expect(
      orchestrationApi.addGraphNode('a/b c', { nodeKey: 'k', nodeType: 'sop' }),
    ).rejects.toBe(failure);

    expect(client.post).toHaveBeenCalledWith('/orchestration-graphs/a%2Fb%20c/nodes', {
      nodeKey: 'k',
      nodeType: 'sop',
    });
  });
});
