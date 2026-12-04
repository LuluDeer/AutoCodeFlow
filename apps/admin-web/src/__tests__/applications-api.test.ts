/**
 * Round5 DF：跨用户部署的前端 API 契约（URL + payload）。
 * 只打 client 边界，不触碰后端实现；避免 UI 层 mock 掩盖 URL 漂移。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { client } from '../api/client';
import { deploymentsApi } from '../api/applications';
import { executorsApi } from '../api/executors';

afterEach(() => vi.restoreAllMocks());

describe('deploymentsApi.apply / executorsApi.mine', () => {
  it('apply POST 到 deploy-request，原样透传 executorId/runMode/startCommand', async () => {
    const post = vi.spyOn(client, 'post').mockResolvedValue({} as never);
    const dto = { executorId: 'foreign-exec-9', runMode: 'daemon' as const, startCommand: 'node app.js' };

    await deploymentsApi.apply('app-1', dto);

    expect(post).toHaveBeenCalledWith('/app-deployments/applications/app-1/deploy-request', dto);
  });

  it('mine GET /executors/mine，不传 signal 时无额外 config', async () => {
    const get = vi.spyOn(client, 'get').mockResolvedValue([] as never);

    const rows = await executorsApi.mine();

    expect(rows).toEqual([]);
    expect(get).toHaveBeenCalledWith('/executors/mine');
  });

  it('mine 透传 AbortSignal（轮询/卸载场景）', async () => {
    const get = vi.spyOn(client, 'get').mockResolvedValue([] as never);
    const signal = new AbortController().signal;

    await executorsApi.mine(signal);

    expect(get).toHaveBeenCalledWith('/executors/mine', { signal });
  });
});
