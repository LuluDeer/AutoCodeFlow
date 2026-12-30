/**
 * 批量操作「部分成功」恢复回归：执行器批量热更 / Token 轮换 / 批量移除。
 *
 * 反证口径（缺陷暴露点）：修复前三个 confirm 无论成败都 `onDone?.()`，
 * 父级 ExecutorListPage 据此 `setSelectedRowKeys([])` —— 批量 10 项 7 成功
 * 3 失败时，选中集被整体清空，用户无法直接重试失败台（rotate 还得重新
 * 挑选成功台，极易重复轮换、作废旧 token）。
 *
 * 本 spec 断言：部分失败 ⇒ onDone 收到**仅失败台 id**（明细 toast 同时保留）；
 * 全成功 ⇒ onDone 收到 []（旧行为）。每个用例在修复前都会失败。
 *
 * 只跑本文件：pnpm vitest run src/__tests__/executor-batch-partial-recovery.test.tsx
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { waitFor } from '@testing-library/react';
import type { TFunction } from 'i18next';

import {
  confirmBatchReloadConfig,
  confirmBatchRotateToken,
  confirmBatchRemoveExecutors,
} from '../components/executor/batchActions';
import { executorsApi } from '../api/executors';
import { Modal as confirmModal } from '../utils/modal';
import { message } from '../utils/toast';
import type { Executor } from '../api/executors';

vi.mock('../api/executors', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/executors')>();
  return {
    ...actual,
    executorsApi: {
      list: vi.fn(), get: vi.fn(), reloadConfig: vi.fn(),
      rotateToken: vi.fn(), remove: vi.fn(),
    },
  };
});
vi.mock('../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const fakeT = ((key: string, params?: Record<string, unknown>) =>
  params ? `${key}:${JSON.stringify(params)}` : key) as unknown as TFunction;

const mk = (id: string, over: Partial<Executor> = {}): Executor => ({
  id, appName: `app-${id}`, address: `10.0.0.${id}:3002`, status: 'online',
  cpuUsage: 1, memUsage: 2, runningTaskCount: 0,
  lastHeartbeat: new Date().toISOString(),
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(executorsApi.reloadConfig).mockResolvedValue({});
  vi.mocked(executorsApi.rotateToken).mockResolvedValue({ token: 'fresh', expiresAt: new Date().toISOString() });
  vi.mocked(executorsApi.remove).mockResolvedValue(undefined);
});

afterEach(() => {
  confirmModal.destroyAll();
  message.destroy();
  vi.restoreAllMocks();
});

describe('执行器批量操作：部分失败收敛选中集到失败台', () => {
  it('① 批量热更 3 台失败 1 台 ⇒ onDone 只收失败 id，且逐台错误 toast 保留', async () => {
    const onDone = vi.fn();
    const exs = [mk('a'), mk('b'), mk('c')];
    vi.mocked(executorsApi.reloadConfig).mockImplementation(async (id) => {
      if (id === 'b') throw new Error('offline-unreachable');
      return {};
    });
    const spy = vi.spyOn(confirmModal, 'confirm');
    const errSpy = vi.spyOn(message, 'error');
    confirmBatchReloadConfig({ executors: exs, t: fakeT, onDone });

    await waitFor(() => expect(spy).toHaveBeenCalled());
    await spy.mock.calls[0][0].onOk!();

    // 反证：旧实现 onDone() 无参；父级清空全部选中 ⇒ 失败台无法重试。
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(onDone.mock.calls[0][0]).toEqual(['b']);
    expect(onDone.mock.calls[0][0]).not.toEqual(['a', 'b', 'c']);
    // 明细展示不被破坏：失败台 appName + error 仍逐台 toast
    await waitFor(() =>
      expect(errSpy).toHaveBeenCalledWith(
        expect.stringContaining('app-b'),
      ),
    );
  });

  it('② 批量 Token 轮换失败 1 台 ⇒ onDone 只收失败 id，成功台仍回传 token', async () => {
    const onDone = vi.fn();
    const onTokenSummary = vi.fn();
    const exs = [mk('a'), mk('b')];
    vi.mocked(executorsApi.rotateToken).mockImplementation(async (id) => {
      if (id === 'a') throw new Error('rotate-rejected');
      return { token: 'new-b', expiresAt: new Date().toISOString() };
    });
    const spy = vi.spyOn(confirmModal, 'confirm');
    confirmBatchRotateToken({ executors: exs, t: fakeT, onDone, onTokenSummary });

    await waitFor(() => expect(spy).toHaveBeenCalled());
    await spy.mock.calls[0][0].onOk!();

    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls[0][0]).toEqual(['a']);
    // 成功台新 token 展示不受影响
    expect(onTokenSummary).toHaveBeenCalledTimes(1);
    expect(onTokenSummary.mock.calls[0][0].outcomes[1].token).toBe('new-b');
  });

  it('③ 批量移除离线台失败 1 台 ⇒ onDone 只收失败 id（失败行仍在列表可重试）', async () => {
    const onDone = vi.fn();
    const exs = [
      mk('a', { status: 'offline' }),
      mk('b', { status: 'offline' }),
      // 在线台被本流程剔除，不应出现在失败集合里
      mk('c', { status: 'online' }),
    ];
    vi.mocked(executorsApi.remove).mockImplementation(async (id) => {
      if (id === 'b') throw new Error('remove-blocked');
      return undefined;
    });
    const spy = vi.spyOn(confirmModal, 'confirm');
    confirmBatchRemoveExecutors({ executors: exs, t: fakeT, onDone });

    await waitFor(() => expect(spy).toHaveBeenCalled());
    await spy.mock.calls[0][0].onOk!();
    // confirmDanger 单次 settle 后由 await 续体执行批量移除，等待副作用落地。
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));

    expect(executorsApi.remove).toHaveBeenCalledTimes(2);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls[0][0]).toEqual(['b']);
  });

  it('④ 全成功 ⇒ onDone 收到空数组，父级照旧清空选择（无回归）', async () => {
    const onDone = vi.fn();
    const spy = vi.spyOn(confirmModal, 'confirm');
    confirmBatchReloadConfig({
      executors: [mk('a'), mk('b')], t: fakeT, onDone,
    });

    await waitFor(() => expect(spy).toHaveBeenCalled());
    await spy.mock.calls[0][0].onOk!();

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(onDone.mock.calls[0][0]).toEqual([]);
  });
});
