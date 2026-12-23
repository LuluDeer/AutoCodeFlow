/**
 * api/agent.ts 会话控制端点契约（真实实现，仅 mock 最外层 api/client）：
 *   · cancelSession       → POST /agent/sessions/:id/cancel（无 body）
 *   · steerSession        → POST /agent/sessions/:id/steer  body {content}
 *   · sendSessionMessage  → POST /agent/sessions/:id/messages body {content[,mode]}
 *
 * 页面测试把整个 api/agent 模块 mock 掉，检验不到这里的路径/方法；本文件补齐。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { client } from '../api/client';
import { agentApi } from '../api/agent';

vi.mock('../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
const mockedClient = vi.mocked(client, true);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('agentApi 会话控制端点', () => {
  it('cancelSession → POST /agent/sessions/:id/cancel，无 body，原样返回响应', async () => {
    const body = { aborted: true, sessionId: 's-1', status: 'aborted' };
    mockedClient.post.mockResolvedValueOnce(body as never);
    const res = await agentApi.cancelSession('s-1');
    expect(mockedClient.post).toHaveBeenCalledTimes(1);
    expect(mockedClient.post.mock.calls[0]).toEqual(['/agent/sessions/s-1/cancel']);
    expect(res).toEqual(body);
  });

  it('cancelSession 保留 aborted=false 的终态响应（不吞字段）', async () => {
    const body = { aborted: false, sessionId: 's-1', status: 'succeeded' };
    mockedClient.post.mockResolvedValueOnce(body as never);
    await expect(agentApi.cancelSession('s-1')).resolves.toEqual(body);
  });

  it('steerSession → POST /agent/sessions/:id/steer，body 逐字为 {content}', async () => {
    const body = { ok: true, parked: true, wake: true, intentId: 'i-1' };
    mockedClient.post.mockResolvedValueOnce(body as never);
    const res = await agentApi.steerSession('s-1', '请补充排查');
    expect(mockedClient.post).toHaveBeenCalledTimes(1);
    expect(mockedClient.post.mock.calls[0]).toEqual([
      '/agent/sessions/s-1/steer',
      { content: '请补充排查' },
    ]);
    expect(res).toEqual(body);
  });

  it('sendSessionMessage → POST /agent/sessions/:id/messages，默认无 mode 键', async () => {
    const body = { sessionId: 's-1', status: 'pending', stepSeq: 3, action: 'enqueued' };
    mockedClient.post.mockResolvedValueOnce(body as never);
    const res = await agentApi.sendSessionMessage('s-1', '继续');
    expect(mockedClient.post.mock.calls[0]).toEqual([
      '/agent/sessions/s-1/messages',
      { content: '继续' },
    ]);
    expect(res).toEqual(body);
  });

  it('sendSessionMessage 传 mode=steer 时 body 为 {content, mode}', async () => {
    mockedClient.post.mockResolvedValueOnce({
      sessionId: 's-1', status: 'running', stepSeq: 4, action: 'steered',
    } as never);
    await agentApi.sendSessionMessage('s-1', '补充', 'steer');
    expect(mockedClient.post.mock.calls[0]).toEqual([
      '/agent/sessions/s-1/messages',
      { content: '补充', mode: 'steer' },
    ]);
  });
});
