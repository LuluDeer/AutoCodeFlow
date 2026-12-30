// @vitest-environment jsdom
/**
 * R90-D1：启动预取（R4 范式）—— prefetch 一次、take 一次消费即清、过期不返回、失败不缓存。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderHook, waitFor } from '@testing-library/react';
import type { TFunction } from 'i18next';
import {
  BOOTSTRAP_PREFETCH_TTL_MS,
  createBootstrapPrefetch,
  prefetchBootstrap,
  takePrefetchedBootstrap,
  __resetBootstrapPrefetchForTest,
} from '../lib/bootstrap-prefetch';
import { authApi } from '../api/auth';
import { useAuthStore } from '../store/auth';
import { useShellProfileSync } from '../layouts/MainLayoutHeaderSupport';

vi.mock('../api/auth', () => ({
  authApi: { me: vi.fn() },
}));

const t = ((key: string) => key) as unknown as TFunction;

beforeEach(() => {
  vi.mocked(authApi.me).mockReset();
  __resetBootstrapPrefetchForTest();
  useAuthStore.setState({ token: null, user: null, profileError: null });
});

describe('createBootstrapPrefetch: one-shot consume', () => {
  it('prefetch then take resolves to the fetched value', async () => {
    const fetch = vi.fn().mockResolvedValue({ id: 1 });
    const p = createBootstrapPrefetch({ fetch, now: () => 1000, ttlMs: 5000 });
    p.prefetch();
    const taken = p.take();
    expect(taken).not.toBeNull();
    await expect(taken!).resolves.toEqual({ id: 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('take is one-shot: the second take returns null', () => {
    const p = createBootstrapPrefetch({ fetch: vi.fn().mockResolvedValue(1), now: () => 0 });
    p.prefetch();
    expect(p.take()).not.toBeNull();
    expect(p.take()).toBeNull();
  });

  it('take returns null after the ttl window elapses and prefetch starts a fresh request', () => {
    let clock = 0;
    const fetch = vi.fn().mockResolvedValue(1);
    const p = createBootstrapPrefetch({ fetch, now: () => clock, ttlMs: 100 });
    p.prefetch();
    clock = 100;
    expect(p.take()).toBeNull();
    p.prefetch();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('prefetch reuses an in-flight request until it is taken', () => {
    const fetch = vi.fn().mockResolvedValue(1);
    const p = createBootstrapPrefetch({ fetch, now: () => 0 });
    p.prefetch();
    p.prefetch();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('a rejected fetch is not cached: take still hands out the rejection once, then prefetch retries', async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(42);
    const p = createBootstrapPrefetch({ fetch, now: () => 0 });
    p.prefetch();
    const first = p.take();
    expect(first).not.toBeNull();
    await expect(first!).rejects.toThrow('boom');
    expect(p.take()).toBeNull();
    p.prefetch();
    expect(fetch).toHaveBeenCalledTimes(2);
    await expect(p.take()!).resolves.toBe(42);
  });

  it('default ttl constant is a positive finite window', () => {
    expect(BOOTSTRAP_PREFETCH_TTL_MS).toBeGreaterThan(0);
    expect(Number.isFinite(BOOTSTRAP_PREFETCH_TTL_MS)).toBe(true);
  });
});

describe('first-screen wiring: prefetchBootstrap / takePrefetchedBootstrap / useShellProfileSync', () => {
  it('prefetchBootstrap fetches once and the first consumer takes the prefetched promise', async () => {
    vi.mocked(authApi.me).mockResolvedValue({ id: 7, username: 'u', role: 'admin' });
    useAuthStore.setState({ token: 't', user: null });
    prefetchBootstrap();
    expect(authApi.me).toHaveBeenCalledTimes(1);
    const first = takePrefetchedBootstrap();
    expect(first).not.toBeNull();
    await expect(first!).resolves.toMatchObject({ id: 7, role: 'admin' });
    expect(takePrefetchedBootstrap()).toBeNull();
  });

  it('prefetchBootstrap is a no-op without a token or when the role is already known', () => {
    prefetchBootstrap();
    expect(authApi.me).not.toHaveBeenCalled();
    useAuthStore.setState({ token: 't', user: { id: 1, username: 'u', role: 'admin' } });
    prefetchBootstrap();
    expect(authApi.me).not.toHaveBeenCalled();
  });

  it('useShellProfileSync uses the prefetched request when available (no second /auth/profile call)', async () => {
    vi.mocked(authApi.me).mockResolvedValue({ id: 8, username: 'u', role: 'admin' });
    useAuthStore.setState({ token: 't', user: null });
    prefetchBootstrap();
    expect(authApi.me).toHaveBeenCalledTimes(1);
    const setUser = vi.fn();
    const setErr = vi.fn();
    renderHook(() => useShellProfileSync(undefined, setUser, setErr, t));
    await waitFor(() => expect(setUser).toHaveBeenCalledTimes(1));
    expect(setUser).toHaveBeenCalledWith({ id: 8, username: 'u', role: 'admin' });
    expect(authApi.me).toHaveBeenCalledTimes(1);
  });

  it('useShellProfileSync falls back to a normal request when nothing was prefetched', async () => {
    vi.mocked(authApi.me).mockResolvedValue({ id: 9, username: 'u', role: 'user' });
    const setUser = vi.fn();
    const setErr = vi.fn();
    renderHook(() => useShellProfileSync(undefined, setUser, setErr, t));
    await waitFor(() => expect(setUser).toHaveBeenCalledTimes(1));
    expect(setUser).toHaveBeenCalledWith({ id: 9, username: 'u', role: 'user' });
    expect(authApi.me).toHaveBeenCalledTimes(1);
  });

  it('main.tsx wires prefetchBootstrap at startup and the shell sync consumes takePrefetchedBootstrap', () => {
    const mainSrc = readFileSync(path.resolve(process.cwd(), 'src/main.tsx'), 'utf8');
    expect(mainSrc).toContain("import { prefetchBootstrap } from './lib/bootstrap-prefetch'");
    expect(mainSrc).toMatch(/wireAppearanceSync\(\);\n[\s\S]*?prefetchBootstrap\(\);/);
    const shellSrc = readFileSync(
      path.resolve(process.cwd(), 'src/layouts/MainLayoutHeaderSupport.tsx'),
      'utf8',
    );
    expect(shellSrc).toContain('takePrefetchedBootstrap() ?? authApi.me()');
  });
});
