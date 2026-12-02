// @vitest-environment jsdom
/**
 * NETOPT-DEBT：SSE 条件轮询判定专项（api/queries.ts sseFallbackRefetchInterval）。
 *
 * 覆盖任务书三态：
 *   ① 流 live → refetchInterval 为 false（不轮询，推送即新鲜度来源）；
 *   ② 流断开/断线（登记移除或 reconnecting）→ 恢复 30_000 兜底；
 *   ③ key 未登记（流未挂载/旧调用方）→ 30_000（向后兼容：保持轮询）。
 * 并以 useMetricsSummary + FakeEventSource 做一次端到端验证（live 时 4 个
 * 轮询周期零请求；close 登记移除后按 30s 节奏恢复轮询）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, act } from '@testing-library/react';
import { client } from '../api/client';
import {
  useMetricsSummary,
  useExecutionsList,
  sseFallbackRefetchInterval,
  queryKeys,
} from '../api/queries';
import {
  createSseClient,
  getSSEStatus,
  SSE_STATUS_KEYS,
} from '../api/sse-client';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

const mockGet = vi.mocked(client.get);

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  closed = false;
  onopen?: () => void;
  onerror?: () => void;
  onmessage?: (e: unknown) => void;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  addEventListener() {}
  close() {
    this.closed = true;
  }
}

/** 冲刷已 resolve 的 promise 链（换票与查询 fetch 均为异步）。 */
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('sseFallbackRefetchInterval 三态判定', () => {
  /**
   * R7（web-runtime-round2）：兜底值不再是**恒等 30_000**，而是 `jittered(30_000, key)`
   * ——±20%（24–36s），同一 key 恒定、不同 key 错相。断言的形状因此从「精确等于
   * 30_000」改为「落在抖动区间且反复调用恒定」，语义（断流时保持轮询、live 时停）
   * 逐字不变。
   */
  const isJittered30s = (v: number | false) =>
    typeof v === 'number' && v >= 24_000 && v <= 36_000;

  it('key 未登记（无流/旧调用方）→ 30s 兜底（±20% 抖动区间内，且稳定）', () => {
    const factory = sseFallbackRefetchInterval('never/registered');
    const v = factory();
    expect(isJittered30s(v), `兜底值 ${String(v)} 必须落在 [24000, 36000]`).toBe(true);
    expect(factory()).toBe(v);
  });

  it('live → false 停轮询；connecting/reconnecting/登记移除 → 30s 兜底（抖动值）', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    try {
      const sse = createSseClient({
        baseUrl: 'http://api',
        path: '/metrics/stream',
        statusKey: 'probe/key',
        fetchTicket: async () => 't-1',
        reconnect: false,
      });
      await flush();
      const interval = sseFallbackRefetchInterval('probe/key');
      const fallback = interval();
      expect(isJittered30s(fallback)).toBe(true); // connecting：流尚未活 → 兜底

      FakeEventSource.instances[0].onopen?.();
      expect(interval()).toBe(false); // live：推送即新鲜度来源

      FakeEventSource.instances[0].onerror?.();
      expect(interval()).toBe(fallback); // reconnecting：断流兜底（同一抖动值，不漂移）

      sse.close();
      expect(interval()).toBe(fallback); // 登记移除：回到无流兜底
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('useMetricsSummary 条件轮询（注册表驱动，端到端）', () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    mockGet.mockResolvedValue({ data: { data: { totalTasks: 1 } } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('流 live 时零轮询；登记移除后恢复 30s 轮询', async () => {
    vi.useFakeTimers();
    // 用真实工厂把注册表推到 live（与 useMetricsStream 同一 statusKey）。
    const sse = createSseClient({
      baseUrl: 'http://api',
      path: '/metrics/stream',
      statusKey: SSE_STATUS_KEYS.metricsStream,
      fetchTicket: async () => 't-1',
      reconnect: false,
    });
    await act(async () => {}); // 冲刷换票微任务
    FakeEventSource.instances[0].onopen?.();
    expect(getSSEStatus(SSE_STATUS_KEYS.metricsStream)).toBe('live');

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { rerender } = renderHook(() => useMetricsSummary(), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mockGet).toHaveBeenCalledTimes(1); // 仅挂载首取

    // live：连续 4 个「轮询周期」零新增请求（推送承担新鲜度）
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(mockGet).toHaveBeenCalledTimes(1);

    // 流登记移除（组件卸载 close / 断线）→ 重渲染重估 → 30s 兜底恢复。
    // R7：兜底值现在是 ±20% 抖动（≤36s），推进量取抖动上界 36_000 ——
    // 取 31_000 会漏掉「抖动到 34s」的 key（假红）。下界 24_000 > 36_000/2，
    // 所以一次 36_000 推进最多只触发一拍，计数断言仍精确。
    sse.close();
    rerender(); // 页面因 SSE 状态点变化重渲染，refetchInterval 重估
    await act(async () => {
      await vi.advanceTimersByTimeAsync(36_000);
    });
    expect(mockGet).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(36_000);
    });
    expect(mockGet).toHaveBeenCalledTimes(3);

    // 兜底查询自身的 queryKey 仍是缓存事实源（缓存语义未被本次改动触碰）
    expect(queryClient.getQueryData(queryKeys.metrics.summary())).toBeDefined();
  });

  // ── R1（web-runtime-round2，P1）：live + scoped 组合 ──────────────────────
  // 上一条只测 `useMetricsSummary()`（裸键）——流 live 时零轮询是**期望**；
  // 但同一门控套到 scoped 键上就是缺陷：metrics/stream 快照只写裸键，scoped
  // 键收不到任何推送。修法 A 让 scoped 恒 30s 轮询，本用例即红→绿判据。
  it('R1 live + projectId：scoped summary 仍每 30s 轮询（不得被 SSE 门控停掉）', async () => {
    vi.useFakeTimers();
    FakeEventSource.instances = [];
    const sse = createSseClient({
      baseUrl: 'http://api',
      path: '/metrics/stream',
      statusKey: SSE_STATUS_KEYS.metricsStream,
      fetchTicket: async () => 't-1',
      reconnect: false,
    });
    // try/finally：断言失败也必须摘掉注册表登记，否则后一个「key 未登记」用例
    // 会被上一条的 live 状态污染（假红扩大化，掩盖真正的失败点）。
    try {
      await act(async () => {});
      FakeEventSource.instances[0].onopen?.();
      expect(getSSEStatus(SSE_STATUS_KEYS.metricsStream)).toBe('live');

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      );
      mockGet.mockClear();
      renderHook(() => useMetricsSummary('11111111-1111-1111-1111-111111111111'), { wrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(mockGet).toHaveBeenCalledTimes(1); // 挂载首取

      // R7：scoped 周期 = jittered(30_000, ['metrics','summary',pid]) ≤ 36_000，
      // 推进取上界 36_000，否则抖动偏大的 key 会假红。
      await act(async () => {
        await vi.advanceTimersByTimeAsync(36_000);
      });
      expect(
        mockGet,
        'live + scoped 必须仍有 30s 级轮询（修前 refetchInterval=false ⇒ 恒为 1 发）',
      ).toHaveBeenCalledTimes(2);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(36_000);
      });
      expect(mockGet).toHaveBeenCalledTimes(3);
    } finally {
      sse.close();
    }
  });

  // ── F-17（UIAUDIT P3-10）：ExecutionsPage 列表查询同机制接线 ──────────────
  // 旧实现是页面自管 15s setInterval + 手动 refetch（不受 staleTime 节流，
  // SSE live 期间照打全量列表请求）。现在 useExecutionsList 接受
  // options.refetchInterval，页面传 sseFallbackRefetchInterval(executionsStream)
  // ——live 停轮询、断线 30s 兜底，与 metrics 三钩子同源。
  it('F-17 useExecutionsList：流 live 零轮询，断线恢复 30s 兜底', async () => {
    vi.useFakeTimers();
    FakeEventSource.instances = [];
    const sse = createSseClient({
      baseUrl: 'http://api',
      path: '/executions/stream',
      statusKey: SSE_STATUS_KEYS.executionsStream,
      fetchTicket: async () => 't-1',
      reconnect: false,
    });
    await act(async () => {});
    FakeEventSource.instances[0].onopen?.();
    expect(getSSEStatus(SSE_STATUS_KEYS.executionsStream)).toBe('live');

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { rerender } = renderHook(
      () => useExecutionsList({ page: 1, pageSize: 20 }, { refetchInterval: sseFallbackRefetchInterval(SSE_STATUS_KEYS.executionsStream) }),
      { wrapper },
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(mockGet).toHaveBeenCalledTimes(1); // 仅挂载首取

    // live：两个轮询周期零新增请求
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(mockGet).toHaveBeenCalledTimes(1);

    // 断线（登记移除）→ 页面重渲染重估 → 30s 兜底恢复
    sse.close();
    rerender();
    // R7：兜底值抖动 ≤36s —— 推进 36_000（31_000 会漏掉偏大的 key）
    await act(async () => { await vi.advanceTimersByTimeAsync(36_000); });
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('流从未挂载（key 未登记）→ 30s 恒轮询（向后兼容）', async () => {
    vi.useFakeTimers();
    expect(getSSEStatus(SSE_STATUS_KEYS.metricsStream)).toBeUndefined();

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    renderHook(() => useMetricsSummary(), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mockGet).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(108_000);
    });
    // 30s 节奏（R7 后是 24–36s 抖动）：V、2V、3V 三拍都落在 108_000 内
    // （3×36_000 = 上界），而 4V ≥ 4×24_000 = 96_000… 注意 4V 可能 < 108_000，
    // 所以这里断言「3 拍」只在 V > 27_000 时成立；本 key（metrics.summary()）
    // 的确定性值为 29_981，三拍 29.981/59.962/89.943 ≤ 108，第四拍 119.9 > 108。
    expect(mockGet).toHaveBeenCalledTimes(4);
  });
});
