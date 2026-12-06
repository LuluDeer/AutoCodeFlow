/**
 * R21/task-86：TaskListPage 分页回收 hook 的单测（JSDOM 部分）。
 *
 * 真浏览器 spec 已覆盖「越界页 + 换页滚动」的完整布局行为；本文件只钉住不依赖
 * 布局引擎的两条纯状态语义，防止后续改成内联 effect 时丢掉：
 *   ① OFFSET 越界页按真实 total 收敛到末页；
 *   ② keyset 模式没有页码坐标系，不得误钳 page。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { useTaskListPageRecovery } from '../pages/task-list/useTaskListPageRecovery';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

function args(overrides: Partial<Parameters<typeof useTaskListPageRecovery>[0]> = {}) {
  return {
    page: 1,
    pageSize: 20,
    total: 0,
    loading: false,
    error: null,
    stablePaging: false,
    cursorIndex: 0,
    setPage: vi.fn(),
    ...overrides,
  };
}

describe('useTaskListPageRecovery', () => {
  it('OFFSET 越界页（?page=999 / total=5）收敛到末页 1', async () => {
    const params = args({ page: 999, total: 5 });
    renderHook(() => useTaskListPageRecovery(params));
    await waitFor(() => expect(params.setPage).toHaveBeenCalledWith(1));
  });

  it('多页 total（25 / pageSize 20）从 999 收敛到末页 2', async () => {
    const params = args({ page: 999, total: 25 });
    renderHook(() => useTaskListPageRecovery(params));
    await waitFor(() => expect(params.setPage).toHaveBeenCalledWith(2));
  });

  it('keyset 模式不按 OFFSET 页码钳制', async () => {
    const params = args({ page: 999, total: 5, stablePaging: true });
    renderHook(() => useTaskListPageRecovery(params));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(params.setPage).not.toHaveBeenCalled();
  });

  it('total 远超 200000 条时末页封顶 10000（钳位不发越界请求）', async () => {
    const params = args({ page: 200_000, pageSize: 20, total: 20 * 200_000 });
    renderHook(() => useTaskListPageRecovery(params));
    await waitFor(() => expect(params.setPage).toHaveBeenCalledWith(10000));
  });
});
