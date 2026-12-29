/**
 * 应用分享 API 契约（与后端 `/applications/:id/shares` 逐字对齐）。
 * 直接打 client 边界，避免 UI 层 mock 掩盖 URL/body 漂移。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { client } from '../api/client';
import { applicationsApi } from '../api/applications';

afterEach(() => vi.restoreAllMocks());

describe('applicationsApi shares 契约', () => {
  it('listShares GET /applications/:id/shares', async () => {
    const get = vi.spyOn(client, 'get').mockResolvedValue({ items: [], total: 0 } as never);
    const result = await applicationsApi.listShares('app-1');
    expect(result).toEqual({ items: [], total: 0 });
    expect(get).toHaveBeenCalledWith('/applications/app-1/shares', undefined);
  });

  it('upsertShare POST /applications/:id/shares body={ userId, role }', async () => {
    const post = vi.spyOn(client, 'post').mockResolvedValue({ item: {} } as never);
    await applicationsApi.upsertShare('app-1', 11, 'viewer');
    expect(post).toHaveBeenCalledWith('/applications/app-1/shares', { userId: 11, role: 'viewer' });
  });

  it('revokeShare DELETE /applications/:id/shares/:userId', async () => {
    const del = vi.spyOn(client, 'delete').mockResolvedValue({ ok: true } as never);
    await applicationsApi.revokeShare('app-1', 11);
    expect(del).toHaveBeenCalledWith('/applications/app-1/shares/11');
  });
});
