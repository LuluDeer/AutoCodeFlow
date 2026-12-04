/**
 * 回归：persist rehydrate 失败时 hydration 门必须仍能打开。
 *
 * 现场：onRehydrateStorage 的失败回调收到 (undefined, error)，旧实现
 * `state?.setHasHydrated(true)` 是 no-op，_hasHydrated 永久 false，
 * PrivateRoute 的 private-route-hydration-fallback 永不退出（已登录用户白屏）。
 *
 * 这里用损坏的 localStorage 载荷真实触发 zustand 的失败分支（不是 mock 回调），
 * 断言门最终打开且内存态仍是未登录初始态（fail-safe：跳 /login 而非放行）。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

describe('useAuthStore — rehydrate failure', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it('opens the hydration gate when persisted auth payload is corrupt', async () => {
    localStorage.setItem('autoflow-auth', '{corrupted-json');

    const { useAuthStore } = await import('../store/auth');

    await vi.waitFor(
      () => expect(useAuthStore.getState()._hasHydrated).toBe(true),
      { timeout: 2000, interval: 10 },
    );
    // 失败时不能凭空造出会话：仍按未登录初始态处理，由 PrivateRoute 跳 /login。
    expect(useAuthStore.getState().token).toBeNull();
    expect(useAuthStore.getState().refreshToken).toBeNull();
  });

  it('opens the hydration gate on a clean empty rehydrate', async () => {
    const { useAuthStore } = await import('../store/auth');
    await vi.waitFor(
      () => expect(useAuthStore.getState()._hasHydrated).toBe(true),
      { timeout: 2000, interval: 10 },
    );
  });
});
