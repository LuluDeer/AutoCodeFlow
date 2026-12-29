/**
 * R170：**过期响应**不得覆盖当前内容（两处不可逆动作前的假事实）。
 *
 * ## 为什么守这两处
 *
 * 两条都是「读 A 显示 B」里**代价最高**的一类 —— 它们直接喂给**不可逆操作**：
 *
 * ① **版本对比**：`handleCompareVersions` 失败时此前**不清 `versionDiff`** ⇒ 先对比
 *    A↔B（成功）、再对比 C↔D（失败）时，面板**继续显示 A↔B 的差异**，而卡片标题
 *    只有「版本差异」四个字、**不带版本号** ⇒ 用户把 A↔B 的差异当成 C↔D 的来读，
 *    并据此点**回滚**（不可逆）。
 * ② **下发到设备弹窗**：`openDeployModal` 无序号守卫 ⇒ 快速先点版本 A 再点 B
 *    （或 A 响应慢于 B）时，**A 的旧响应晚到**把 `pkg` 与默认勾选的执行器覆盖成 A 的
 *    ⇒ 标题写着 B、**要发的包却来自 A**。
 *
 * ## 判据
 *
 * ① 对比失败 ⇒ `versionDiff` 必须被清空（**宁可什么都没有，也不给错的**），且失败原因可读到；
 * ② 对比成功 ⇒ 正常拿到 diff（**正例控制组**：证明①不是因为「永远拿不到 diff」才绿）；
 * ③ 下发弹窗：晚到的旧响应**不得**改写当前弹窗的 `deployData`（序号守卫）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const compareVersions = vi.fn();
const rollbackToVersion = vi.fn();
vi.mock('../api/tasks', () => ({
  tasksApi: {
    versions: vi.fn().mockResolvedValue([]),
    compareVersions: (...a: unknown[]) => compareVersions(...a),
    rollbackToVersion: (...a: unknown[]) => rollbackToVersion(...a),
  },
}));
vi.mock('../utils/toast', () => ({ message: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('../utils/error', () => ({
  showApiError: vi.fn(),
  getErrMsg: (_e: unknown, fb: string) => fb,
}));

import { useTaskVersionRollback } from '../pages/task-detail/useTaskVersionRollback';
import type { VersionDiff } from '../api/tasks';
import { showApiError } from '../utils/error';
import { message } from '../utils/toast';

beforeEach(() => {
  compareVersions.mockReset();
  rollbackToVersion.mockReset();
  vi.clearAllMocks();
});

function deferredCompare() {
  let resolve!: (diff: VersionDiff) => void;
  let reject!: (error: Error) => void;
  const response = new Promise<VersionDiff>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  compareVersions.mockReturnValueOnce(response);
  return { resolve, reject };
}

describe('R170：版本对比失败必须清掉上一次的差异（防回滚错版本）', () => {
  it('① 失败 ⇒ versionDiff 被清空且 versionDiffError 可读到（不再显示旧差异）', async () => {
    const { result } = renderHook(() => useTaskVersionRollback('t-1', () => {}));

    // 第一次对比：成功
    compareVersions.mockResolvedValueOnce({ changes: [{ key: 'a' }] });
    act(() => result.current.setPickedVersionIds(['v1', 'v2']));
    await act(async () => {
      await result.current.handleCompareVersions();
    });
    expect(result.current.versionDiff).not.toBeNull();

    // 第二次对比：失败 —— 必须清空，**不能**留着上一对
    compareVersions.mockRejectedValueOnce(new Error('boom'));
    act(() => result.current.setPickedVersionIds(['v3', 'v4']));
    await act(async () => {
      await result.current.handleCompareVersions();
    });
    await waitFor(() => {
      expect(result.current.versionDiff).toBeNull();
    });
    expect(result.current.versionDiffError).not.toBeNull();
  });

  it('② 正例控制组：成功时正常拿到 diff 且没有 error', async () => {
    const { result } = renderHook(() => useTaskVersionRollback('t-1', () => {}));
    const compare = deferredCompare();
    await act(async () => { result.current.setVersionDrawerOpen(true); });
    act(() => result.current.setPickedVersionIds(['v1', 'v2']));
    let pending!: Promise<void>;
    act(() => { pending = result.current.handleCompareVersions(); });
    expect(result.current.diffLoading).toBe(true);
    const diff = { timeout: { old: 10, new: 20 } };
    await act(async () => {
      compare.resolve(diff);
      await pending;
    });
    expect(result.current.diffLoading).toBe(false);
    expect(result.current.versionDiff).toEqual(diff);
    expect(result.current.versionDiffError).toBeNull();
  });

  it('③ 失败后重试成功 ⇒ error 被清掉、diff 回来（重试路径可用）', async () => {
    const { result } = renderHook(() => useTaskVersionRollback('t-1', () => {}));
    act(() => result.current.setPickedVersionIds(['v1', 'v2']));
    compareVersions.mockRejectedValueOnce(new Error('boom'));
    await act(async () => {
      await result.current.handleCompareVersions();
    });
    expect(result.current.versionDiffError).not.toBeNull();
    compareVersions.mockResolvedValueOnce({ changes: [] });
    await act(async () => {
      await result.current.handleCompareVersions();
    });
    expect(result.current.versionDiffError).toBeNull();
    expect(result.current.versionDiff).toEqual({ changes: [] });
  });
});

describe('版本对比的加载和错误只属于当前抽屉会话', () => {
  it.each([
    ['重开抽屉', 'resolve'],
    ['重开抽屉', 'reject'],
    ['切换任务', 'resolve'],
    ['切换任务', 'reject'],
  ] as const)('%s：旧请求 %s 不得锁住新会话或提前解锁新请求', async (transition, outcome) => {
    const old = deferredCompare();
    const current = deferredCompare();
    const { result, rerender } = renderHook(({ id }) => useTaskVersionRollback(id, () => {}), {
      initialProps: { id: 't-1' },
    });

    await act(async () => { result.current.setVersionDrawerOpen(true); });
    act(() => result.current.setPickedVersionIds(['v1', 'v2']));
    let oldRequest!: Promise<void>;
    act(() => { oldRequest = result.current.handleCompareVersions(); });
    expect(result.current.diffLoading).toBe(true);
    expect(compareVersions).toHaveBeenNthCalledWith(1, 't-1', 'v1', 'v2');

    const nextId = transition === '重开抽屉' ? 't-1' : 't-2';
    if (transition === '重开抽屉') {
      act(() => result.current.setVersionDrawerOpen(false));
      await act(async () => { result.current.setVersionDrawerOpen(true); });
    } else {
      await act(async () => { rerender({ id: nextId }); });
    }
    expect(result.current.versionDrawerOpen).toBe(true);
    expect(result.current.pickedVersionIds).toEqual([]);
    // 页面的勾选由 diffLoading 禁用；新会话必须在旧请求还在途时就能操作。
    expect(result.current.diffLoading).toBe(false);

    act(() => result.current.setPickedVersionIds(['v3', 'v4']));
    let currentRequest!: Promise<void>;
    act(() => { currentRequest = result.current.handleCompareVersions(); });
    expect(compareVersions).toHaveBeenNthCalledWith(2, nextId, 'v3', 'v4');
    expect(result.current.diffLoading).toBe(true);

    await act(async () => {
      if (outcome === 'resolve') old.resolve({ timeout: { old: 1, new: 2 } });
      else old.reject(new Error('旧请求失败'));
      await oldRequest;
    });
    expect(result.current.diffLoading).toBe(true);
    expect(result.current.versionDiff).toBeNull();
    expect(result.current.versionDiffPair).toBeNull();
    expect(result.current.versionDiffError).toBeNull();
    expect(showApiError).not.toHaveBeenCalled();

    const diff = { timeout: { old: 2, new: 3 } };
    await act(async () => {
      current.resolve(diff);
      await currentRequest;
    });
    expect(result.current.diffLoading).toBe(false);
    expect(result.current.versionDiff).toEqual(diff);
    expect(result.current.versionDiffPair).toEqual({ from: 'v3', to: 'v4' });
    expect(result.current.versionDiffError).toBeNull();
  });

  it('关闭抽屉后即忽略在途请求的错误，不在抽屉关闭时弹出旧提示', async () => {
    const compare = deferredCompare();
    const { result } = renderHook(() => useTaskVersionRollback('t-1', () => {}));
    await act(async () => { result.current.setVersionDrawerOpen(true); });
    act(() => result.current.setPickedVersionIds(['v1', 'v2']));
    let pending!: Promise<void>;
    act(() => { pending = result.current.handleCompareVersions(); });
    act(() => result.current.setVersionDrawerOpen(false));

    await act(async () => {
      compare.reject(new Error('关闭后才返回的错误'));
      await pending;
    });
    expect(result.current.versionDiffError).toBeNull();
    expect(showApiError).not.toHaveBeenCalled();
  });

  it('重开抽屉不显示上一会话已经出现的行内错误', async () => {
    const { result } = renderHook(() => useTaskVersionRollback('t-1', () => {}));
    await act(async () => { result.current.setVersionDrawerOpen(true); });
    act(() => result.current.setPickedVersionIds(['v1', 'v2']));
    const error = new Error('本次对比失败');
    compareVersions.mockRejectedValueOnce(error);
    await act(async () => { await result.current.handleCompareVersions(); });
    expect(result.current.versionDiffError).toBe(error);

    act(() => result.current.setVersionDrawerOpen(false));
    await act(async () => { result.current.setVersionDrawerOpen(true); });
    expect(result.current.versionDiffError).toBeNull();
  });
});

describe('P1/P2：慢响应、并发回滚、第三勾选', () => {
  it('A↔B 慢响应晚于 C↔D 回来 ⇒ 旧 diff 被丢弃', async () => {
    let resolveOld: (v: unknown) => void = () => undefined;
    compareVersions
      .mockImplementationOnce(() => new Promise((r) => { resolveOld = r; }))
      .mockResolvedValueOnce({ latest: true });
    const { result } = renderHook(() => useTaskVersionRollback('t-1', () => {}));
    act(() => result.current.setPickedVersionIds(['v1', 'v2']));
    let oldPromise: Promise<void> = Promise.resolve();
    act(() => { oldPromise = result.current.handleCompareVersions(); });
    act(() => result.current.setPickedVersionIds(['v3', 'v4']));
    await act(async () => { await result.current.handleCompareVersions(); });
    expect(result.current.versionDiff).toEqual({ latest: true });
    await act(async () => { resolveOld({ stale: true }); await oldPromise; });
    expect(result.current.versionDiff).toEqual({ latest: true });
  });

  it('回滚在途重复确认 ⇒ 只发一次请求', async () => {
    let resolveRollback: (v: unknown) => void = () => undefined;
    rollbackToVersion.mockImplementationOnce(() => new Promise((r) => { resolveRollback = r; }));
    const { result } = renderHook(() => useTaskVersionRollback('t-1', () => {}));
    act(() => result.current.setRollbackTarget({ id: 'ver-1', version: 'v1' } as never));
    let first: Promise<void> = Promise.resolve();
    act(() => { first = result.current.handleRollbackConfirm(); });
    await act(async () => { await result.current.handleRollbackConfirm(); });
    expect(rollbackToVersion).toHaveBeenCalledTimes(1);
    await act(async () => { resolveRollback({}); await first; });
    expect(result.current.rollingBack).toBe(false);
  });

  it('勾选第 3 个版本 ⇒ 提示并保留最近两个', () => {
    const { result } = renderHook(() => useTaskVersionRollback('t-1', () => {}));
    act(() => result.current.setPickedVersionIds(['v1', 'v2', 'v3']));
    // 测试环境未加载 locales 时 t() 返回 key；生产/加载词条后返回中文。两者都证明走了同一条提示分支。
    expect(message.warning).toHaveBeenCalledWith(expect.stringMatching(/taskDetail\.version\.pickLimit|最多同时勾选 2 个版本/));
    expect(result.current.pickedVersionIds).toEqual(['v2', 'v3']);
  });
});
