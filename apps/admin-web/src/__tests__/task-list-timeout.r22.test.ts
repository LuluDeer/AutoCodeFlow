// @vitest-environment jsdom
/**
 * R22/task-89 B（P3）：`GET /tasks` 无响应时 ~61s 才出错误态。
 *
 * 实查（改前）：
 *  - `client.ts:32` axios 全局 timeout = 30_000；
 *  - Query 层 `queryClient.ts:86` 全局 retry:false（不叠加）；
 *  - 传输层只对**安全方法 + 瞬时故障**（无响应 / 502 / 503 / 504）重试 1 次，
 *    固定 1s 退避（client.ts:483-507）；4xx 与快速 500 都**不**重试。
 *  ⇒ 请求悬挂（无响应）最坏 30s + 1s + 30s = 61s 骨架屏。
 *
 * 修法：任务列表单次请求 10s（`TASK_LIST_TIMEOUT_MS`），保留 1 次重试
 * ⇒ 最坏 10s + 1s + 10s = 21s。本文件用假时钟 + 尊重 config.timeout 的
 * adapter 精确测量「从发起到 reject」的时长，并钉住 500 不重试的既有策略。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, AxiosHeaders, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { client, __resetToastDedupe } from '../api/client';
import { TASK_LIST_TIMEOUT_MS, tasksApi } from '../api/tasks';
import { useAuthStore } from '../store/auth';

vi.mock('antd', () => ({ message: { error: vi.fn() } }));

/** 模拟真实传输层：挂起 config.timeout 毫秒后以 ECONNABORTED（无 response）失败。 */
function hangingAdapter(): AxiosAdapter {
  return (config: InternalAxiosRequestConfig) =>
    new Promise((_resolve, reject) => {
      setTimeout(() => {
        reject(
          new AxiosError(
            `timeout of ${config.timeout}ms exceeded`,
            AxiosError.ECONNABORTED,
            config,
          ),
        );
      }, config.timeout ?? 0);
    });
}

function errorAdapter(status: number): AxiosAdapter {
  return async (config: InternalAxiosRequestConfig) => {
    throw new AxiosError('Request failed', undefined, config, undefined, {
      config,
      status,
      statusText: 'Error',
      headers: new AxiosHeaders(),
      data: { message: `HTTP ${status}` },
    });
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  __resetToastDedupe();
  useAuthStore.getState().setAuth('access', 'refresh', { id: 1, username: 'alice' });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  useAuthStore.getState().logout();
  client.defaults.adapter = undefined;
});

describe('R22-B 任务列表超时：61s → 21s（保留重试）', () => {
  it('请求悬挂：10s 超时 + 1s 退避 + 10s 超时 ⇒ 第 21s 出错误，adapter 2 发', async () => {
    const adapter = vi.fn<AxiosAdapter>(hangingAdapter());
    client.defaults.adapter = adapter;

    const started = Date.now();
    let settledAt = -1;
    const request = tasksApi.list({ page: 1, pageSize: 20 }).catch((err: unknown) => {
      settledAt = Date.now();
      return err;
    });

    // 扫描到 62s：改前（30s 超时）会在第 61s 才 settle，改后第 21s settle。
    await vi.advanceTimersByTimeAsync(62_000);
    const error = await request;

    expect(error).toBeInstanceOf(Error);
    expect(settledAt - started, `实际 ${settledAt - started}ms（改前 61000ms，目标 21000ms）`).toBe(
      21_000,
    );
    expect(TASK_LIST_TIMEOUT_MS).toBe(10_000);
    expect(adapter).toHaveBeenCalledTimes(2);
    expect(adapter.mock.calls[0][0].timeout).toBe(10_000);
    expect(adapter.mock.calls[1][0].timeout).toBe(10_000);
  });

  it('快速 500 不重试：1 发即 reject（4xx/500 是确定性失败，重试无收益）', async () => {
    const adapter = vi.fn<AxiosAdapter>(errorAdapter(500));
    client.defaults.adapter = adapter;

    await expect(tasksApi.list({ page: 1, pageSize: 20 })).rejects.toMatchObject({
      message: 'HTTP 500',
    });
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount(), '不得残留 1s 重试定时器').toBe(0);
  });
});
