// @vitest-environment jsdom
/**
 * R4 / task-22 新增审计：**排队态（waiting）执行详情页是一张永久冻结的页面**。
 *
 * ## 缺陷现场（三条新鲜度通道全部不覆盖 waiting）
 *
 * | 通道 | 位置 | 判据 | waiting 是否覆盖 |
 * |---|---|---|---|
 * | SSE 日志流 | `components/ExecutionLogSection.tsx:333` | `['running','pending'].includes(status)` | ❌ |
 * | 断流轮询兜底 | `components/ExecutionLogSection.tsx:482` | `if (!streamDisconnected \|\| !isLive) return` | ❌（流都没建） |
 * | 详情查询轮询 | `api/queries.ts` `useExecutionDetail` | **无 `refetchInterval`** | ❌ |
 * | 页面自管定时器 | `pages/ExecutionDetailPage.tsx` | **无 setInterval/setTimeout** | ❌ |
 *
 * 后端 `OPEN_EXECUTION_STATUSES`（`task/execution-terminal.ts:45`）明确把
 * `WAITING`（互斥排队态）算作**打开态**：它会被调度器推进成 running，也会被
 * 人工 kill 成终态。而前端这四条通道没有一条认它 ⇒ 用户打开一条排队中的执行：
 *
 *   · 状态徽标永远停在「排队中」，即使它早已跑完（甚至已被别人 kill）；
 *   · 日志区永远空（SSE 没建流），也没有任何「正在等待/已开始」的变化；
 *   · 页面唯一的自愈路径是用户手动点「刷新」——而页面并没有告诉他需要这么做。
 *
 * 同仓 `TaskDetailPage.tsx:386` 的同类判据**是**含 waiting 的
 * （`status === 'running' || 'waiting' || 'pending'`），说明这不是口径分歧，
 * 而是详情页漏了一处。
 *
 * ## 本文件钉住的契约
 *
 * a) `waiting` ⇒ 按周期轮询（修前恒 1 发，页面冻结）；
 * b) 轮询拍到 running 后**继续**轮询（交接给 SSE 之前不得断档）；
 * c) 终态 ⇒ **停止**轮询（不自旋；否则每条看完的执行都会永久打接口）。
 *
 * 反证：把 `useExecutionDetail` 的 `refetchInterval` 去掉，a/b 红、c 绿。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useExecutionDetail, jittered, queryKeys } from '../api/queries';
import { tasksApi } from '../api/tasks';

vi.mock('antd', () => ({ message: { error: vi.fn() } }));

vi.mock('../api/tasks', () => ({
  tasksApi: {
    execution: vi.fn(),
  },
}));

const execution = vi.mocked(tasksApi.execution);

/** 轮询周期上界：`jittered(15_000, key)` 落在 base ±20% ⇒ 18_000 覆盖最坏相位。 */
const TICK = 18_000;

function wrapperFor(qc: QueryClient) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

function freshClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function row(status: string) {
  return {
    id: 'e1',
    taskId: 't1',
    taskName: 'nightly',
    status,
    triggerType: 'manual',
    createdAt: new Date().toISOString(),
  } as never;
}

beforeEach(() => {
  vi.useFakeTimers();
  execution.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('R4 执行详情页：waiting（互斥排队）属于打开态，必须有新鲜度来源', () => {
  it('a) waiting ⇒ 轮询（修前页面永久冻结在「排队中」）', async () => {
    execution.mockResolvedValue(row('waiting'));
    const qc = freshClient();
    const { result } = renderHook(() => useExecutionDetail('t1', 'e1'), {
      wrapper: wrapperFor(qc),
    });

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.data?.status).toBe('waiting');
    expect(execution, '挂载首取：1 发').toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(TICK); });
    expect(
      execution,
      'waiting 是打开态（后端 OPEN_EXECUTION_STATUSES 含它）⇒ 必须轮询，'
      + '否则它变成 running/终态后页面永远不更新（修前恒为 1 发）',
    ).toHaveBeenCalledTimes(2);

    await act(async () => { await vi.advanceTimersByTimeAsync(TICK); });
    expect(execution).toHaveBeenCalledTimes(3);
  });

  it('b) waiting → running 的交接期间不断档（继续轮询直到终态）', async () => {
    execution
      .mockResolvedValueOnce(row('waiting'))
      .mockResolvedValue(row('running'));
    const qc = freshClient();
    const { result } = renderHook(() => useExecutionDetail('t1', 'e1'), {
      wrapper: wrapperFor(qc),
    });

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.data?.status).toBe('waiting');

    // 第 1 拍：拿到 running（页面此刻才第一次知道它开始跑了）
    await act(async () => { await vi.advanceTimersByTimeAsync(TICK); });
    expect(result.current.data?.status).toBe('running');
    expect(execution).toHaveBeenCalledTimes(2);

    // running 仍属打开态 ⇒ 继续轮询（SSE 建流是异步的，不能在这里断档）
    await act(async () => { await vi.advanceTimersByTimeAsync(TICK); });
    expect(execution, 'running 期间仍需轮询（SSE 未连上时不丢帧）').toHaveBeenCalledTimes(3);
  });

  it('c) 终态 ⇒ 停止轮询（不自旋）', async () => {
    execution
      .mockResolvedValueOnce(row('running'))
      .mockResolvedValue(row('success'));
    const qc = freshClient();
    const { result } = renderHook(() => useExecutionDetail('t1', 'e1'), {
      wrapper: wrapperFor(qc),
    });

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.data?.status).toBe('running');

    await act(async () => { await vi.advanceTimersByTimeAsync(TICK); });
    expect(result.current.data?.status).toBe('success');
    const afterTerminal = execution.mock.calls.length;

    // 终态后推进 5 个周期：一条都不许再发。
    await act(async () => { await vi.advanceTimersByTimeAsync(TICK * 5); });
    expect(
      execution,
      '终态必须停轮询（否则每条看完的执行都永久打接口）',
    ).toHaveBeenCalledTimes(afterTerminal);
  });

  it('d) 周期按本查询的 key 散相（jittered，不与其他详情页锁步）', () => {
    const v = jittered(15_000, queryKeys.executions.detail('t1', 'e1'));
    expect(v).toBeGreaterThanOrEqual(12_000);
    expect(v).toBeLessThanOrEqual(18_000);
    // 确定性：同一 key 恒同值（否则 TanStack 每次渲染都重排节奏）。
    expect(jittered(15_000, queryKeys.executions.detail('t1', 'e1'))).toBe(v);
  });
});
