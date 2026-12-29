/**
 * 任务表单提交失败「双 toast」回归（真实拦截器链路）。
 *
 * 缺陷：`tasksApi.create` / `tasksApi.update` 未带 `skipGlobalToast`，后端
 * `VALIDATION_FAILED`（400）时 client.ts 拦截器先弹一条，`useTaskFormSubmit`
 * 的 catch 又 `message.error(getErrMsg(...))` 弹一条 → 两条完全相同的 toast。
 *
 * 判据（全部走真实 `client` 拦截器 + 真实 `tasksApi` + 真实 hook，只把 axios
 * adapter 与 antd message 换成替身）：
 *  ① create 400 失败：请求带 skipGlobalToast，全局拦截器不弹，hook 兜底恰好 1 条；
 *  ② update 400 失败：同 ①；
 *  ③ update 409 TASK_UPDATE_STALE：仍保留 hook 的「请刷新」专门提示（恰好 1 条），
 *     不因 skipGlobalToast 打标而被提前 return 吞掉；
 *  ④ TaskListPage 克隆的 `showApiError` 兜底仍恰好 1 条（不被标记抑制）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, AxiosHeaders, type AxiosAdapter } from 'axios';
import { renderHook, act } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { message } from 'antd';
import { client, __resetToastDedupe } from '../api/client';
import { tasksApi } from '../api/tasks';
import { showApiError } from '../utils/error';
import {
  useTaskFormSubmit,
  type UseTaskFormSubmitOptions,
} from '../pages/task-form/useTaskFormSubmit';

vi.mock('antd', () => ({
  message: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    open: vi.fn(),
    destroy: vi.fn(),
  },
}));

const adapter = vi.fn<AxiosAdapter>();

const failure = (status: number, data: Record<string, unknown>): AxiosAdapter =>
  async (config) => {
    throw new AxiosError('Request failed', undefined, config, undefined, {
      config,
      status,
      statusText: 'Error',
      headers: new AxiosHeaders(),
      data,
    });
  };

const VALIDATION_BODY = {
  statusCode: 400,
  errorCode: 'VALIDATION_FAILED',
  message: '参数校验失败：entrypoint must match ...',
  params: { detail: 'entrypoint must match ...' },
};

function makeOptions(
  overrides: Partial<UseTaskFormSubmitOptions> = {},
): UseTaskFormSubmitOptions {
  return {
    buildSubmissionPayload: () => ({ name: 'demo' }) as never,
    isEdit: false,
    editId: undefined,
    loadedUpdatedAt: null,
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    nav: vi.fn() as never,
    discardDraft: vi.fn(),
    setDraftValues: vi.fn(),
    setDraftNoticeDismissed: vi.fn(),
    setSavedRuntime: vi.fn(),
    setCreatedTaskId: vi.fn(),
    clearFormDirty: vi.fn(),
    setSaving: vi.fn(),
    depNameSnapshotRef: { current: {} },
    glueAnchorId: 'glue',
    ...overrides,
  };
}

async function submitWith(
  overrides: Partial<UseTaskFormSubmitOptions>,
): Promise<void> {
  const { result } = renderHook(() => useTaskFormSubmit(makeOptions(overrides)));
  await act(async () => {
    await result.current.runSubmission({
      values: {} as never,
      cronNormalizeNote: null,
    });
  });
}

beforeEach(() => {
  vi.mocked(message.error).mockClear();
  __resetToastDedupe();
  adapter.mockReset();
  client.defaults.adapter = adapter;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('任务表单提交失败只弹 1 条错误 toast', () => {
  it('创建态：POST /tasks 400 VALIDATION_FAILED → 拦截器不弹、hook 兜底恰好 1 条，请求带 skipGlobalToast', async () => {
    adapter.mockImplementation(failure(400, VALIDATION_BODY));

    await submitWith({ isEdit: false });

    expect(message.error).toHaveBeenCalledTimes(1);
    expect(message.error).toHaveBeenCalledWith(
      expect.stringContaining('entrypoint must match'),
    );
    const cfg = adapter.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(cfg.skipGlobalToast).toBe(true);
  });

  it('编辑态：PATCH /tasks/:id 400 VALIDATION_FAILED → 拦截器不弹、hook 兜底恰好 1 条，请求带 skipGlobalToast', async () => {
    adapter.mockImplementation(failure(400, VALIDATION_BODY));

    await submitWith({
      isEdit: true,
      editId: 'task-1',
      loadedUpdatedAt: '2026-10-01T08:00:00.000Z',
    });

    expect(message.error).toHaveBeenCalledTimes(1);
    expect(message.error).toHaveBeenCalledWith(
      expect.stringContaining('entrypoint must match'),
    );
    const cfg = adapter.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(String(cfg.url)).toContain('/tasks/task-1');
    expect(cfg.skipGlobalToast).toBe(true);
  });

  it('编辑态 409 TASK_UPDATE_STALE → 保留 hook 的「请刷新」专门提示（恰好 1 条，6s）', async () => {
    adapter.mockImplementation(
      failure(409, {
        statusCode: 409,
        errorCode: 'TASK_UPDATE_STALE',
        message: 'stale version',
      }),
    );

    await submitWith({
      isEdit: true,
      editId: 'task-1',
      loadedUpdatedAt: '2026-10-01T08:00:00.000Z',
    });

    expect(message.error).toHaveBeenCalledTimes(1);
    expect(message.error).toHaveBeenCalledWith(
      expect.stringContaining('请刷新'),
      6,
    );
  });

  it('克隆路径（TaskListPage 的 showApiError 兜底）：create 400 失败仍恰好 1 条提示', async () => {
    adapter.mockImplementation(failure(400, VALIDATION_BODY));

    let rejected: unknown;
    try {
      await tasksApi.create({ name: 'clone' } as never);
    } catch (err) {
      rejected = err;
    }
    expect(rejected).toBeTruthy();
    showApiError(rejected, '克隆失败');

    expect(message.error).toHaveBeenCalledTimes(1);
    expect(message.error).toHaveBeenCalledWith(
      expect.stringContaining('entrypoint must match'),
    );
  });
});
