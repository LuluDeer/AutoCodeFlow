import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../api/client';
import {
  getSessionTraceWaterfall,
  type SessionTraceWaterfallResponse,
} from '../api/sessionTraceWaterfall';
import { SessionTraceWaterfallChart } from '../components/workbench/SessionTraceWaterfallChart';
import { setLanguage } from '../i18n';

function makeWaterfallFixture(
  overrides: Partial<SessionTraceWaterfallResponse> = {},
): SessionTraceWaterfallResponse {
  return {
    sessionId: '11111111-1111-4111-8111-111111111111',
    sessionKind: 'ops_watch',
    sessionStatus: 'succeeded',
    startedAt: '2026-12-26T10:00:00.000Z',
    finishedAt: '2026-12-26T10:00:16.000Z',
    totalDurationMs: 16_000,
    breakdownMs: {
      llmTtftMs: 3000,
      llmGenerationMs: 1500,
      toolExecMs: 1300,
      approvalWaitMs: 5900,
      subagentMs: 3500,
      overheadMs: 800,
    },
    totalCostMicroUsd: 800,
    pricedCallCount: 2,
    unpricedCallCount: 0,
    bottleneckSpanId: 'approval:apr-1',
    spans: [
      {
        id: 'llm:call-1',
        parentSpanId: null,
        kind: 'llm',
        label: 'openai/gpt-4o-mini',
        status: 'ok',
        rawStatus: 'succeeded',
        depth: 0,
        stepSeq: 2,
        startedAt: '2026-12-26T10:00:00.000Z',
        finishedAt: '2026-12-26T10:00:02.000Z',
        offsetMs: 0,
        durationMs: 2000,
        durationShare: 0.125,
        isCriticalPath: true,
        isBottleneck: false,
        costMicroUsd: 620,
        segments: [
          { kind: 'llm_ttft', offsetMs: 0, durationMs: 500 },
          { kind: 'llm_generation', offsetMs: 500, durationMs: 1500 },
        ],
        llm: {
          ledgerId: 'call-1',
          purpose: 'agent',
          providerId: 'openai',
          model: 'gpt-4o-mini',
          tokensIn: 1600,
          tokensOut: 320,
          cachedTokens: 800,
          cacheHitRate: 0.5,
          ttftMs: 500,
          generationDurationMs: 1500,
          ttftSegmentMs: 500,
          generationSegmentMs: 1500,
          outputTps: 213.3,
          attemptCount: 1,
          retries: 0,
          fallbackHops: 0,
          keyFingerprint: 'k_11223344',
          errorKind: null,
          isSlowOrFailed: false,
        },
        tool: null,
        approval: null,
        subagent: null,
      },
      {
        id: 'approval:apr-1',
        parentSpanId: 'llm:call-1',
        kind: 'approval',
        label: 'call_mcp_tool',
        status: 'ok',
        rawStatus: 'consumed',
        depth: 1,
        stepSeq: 2,
        startedAt: '2026-12-26T10:00:02.100Z',
        finishedAt: '2026-12-26T10:00:08.000Z',
        offsetMs: 2100,
        durationMs: 5900,
        durationShare: 0.3688,
        isCriticalPath: true,
        isBottleneck: true,
        costMicroUsd: null,
        segments: [],
        llm: null,
        tool: null,
        approval: {
          approvalRowId: 'apr-1',
          approvalKey: 'apr-11111111-abcd1234',
          toolName: 'call_mcp_tool',
          reason: '写操作需人工确认',
          decidedBy: 'user:alice',
          decidedAt: '2026-12-26T10:00:07.500Z',
          consumedAt: '2026-12-26T10:00:08.000Z',
          decisionWaitMs: 5400,
          resumeWaitMs: 500,
          requiredApprovers: 1,
          cosignStatus: 'none',
        },
        subagent: null,
      },
      {
        id: 'tool:tc-mcp',
        parentSpanId: 'llm:call-1',
        kind: 'tool',
        label: 'MCP · restart_service',
        status: 'ok',
        rawStatus: 'ok',
        depth: 1,
        stepSeq: 2,
        startedAt: '2026-12-26T10:00:08.000Z',
        finishedAt: '2026-12-26T10:00:09.300Z',
        offsetMs: 8000,
        durationMs: 1300,
        durationShare: 0.0813,
        isCriticalPath: true,
        isBottleneck: false,
        costMicroUsd: null,
        segments: [],
        llm: null,
        tool: {
          toolCallRowId: 'tc-mcp',
          toolCallId: 'call_mcp',
          toolName: 'call_mcp_tool',
          tier: 'write',
          isMcp: true,
          mcpRemoteToolName: 'restart_service',
          approvalId: 'apr-11111111-abcd1234',
          resultTruncated: false,
          errorMessage: null,
        },
        approval: null,
        subagent: null,
      },
      {
        id: 'subagent:sub-1',
        parentSpanId: 'tool:tc-mcp',
        kind: 'subagent',
        label: '磁盘诊断子代理',
        status: 'ok',
        rawStatus: 'succeeded',
        depth: 2,
        stepSeq: 2,
        startedAt: '2026-12-26T10:00:09.300Z',
        finishedAt: '2026-12-26T10:00:12.800Z',
        offsetMs: 9300,
        durationMs: 3500,
        durationShare: 0.2188,
        isCriticalPath: true,
        isBottleneck: false,
        costMicroUsd: null,
        segments: [],
        llm: null,
        tool: null,
        approval: null,
        subagent: {
          childSessionId: '22222222-2222-4222-8222-222222222222',
          kind: 'ops_watch',
          title: '磁盘诊断子代理',
          summary: '/var/log 占用 82%',
          errorMessage: null,
          totalSteps: 4,
          totalToolCalls: 2,
          totalTokensIn: 3200,
          totalTokensOut: 510,
        },
      },
      {
        id: 'llm:call-2',
        parentSpanId: null,
        kind: 'llm',
        label: 'anthropic/claude-3-5-sonnet',
        status: 'error',
        rawStatus: 'failed',
        depth: 0,
        stepSeq: 4,
        startedAt: '2026-12-26T10:00:13.000Z',
        finishedAt: '2026-12-26T10:00:15.500Z',
        offsetMs: 13000,
        durationMs: 2500,
        durationShare: 0.1563,
        isCriticalPath: true,
        isBottleneck: false,
        costMicroUsd: 180,
        segments: [{ kind: 'llm_ttft', offsetMs: 13000, durationMs: 2500 }],
        llm: {
          ledgerId: 'call-2',
          purpose: 'agent',
          providerId: 'anthropic',
          model: 'claude-3-5-sonnet',
          tokensIn: 2400,
          tokensOut: 0,
          cachedTokens: 0,
          cacheHitRate: 0,
          ttftMs: null,
          generationDurationMs: null,
          ttftSegmentMs: 2500,
          generationSegmentMs: 0,
          outputTps: null,
          attemptCount: 3,
          retries: 2,
          fallbackHops: 1,
          keyFingerprint: 'k_99887766',
          errorKind: 'http_429',
          isSlowOrFailed: true,
        },
        tool: null,
        approval: null,
        subagent: null,
      },
    ],
    ...overrides,
  };
}

function stubMatchMedia(reducedMotion: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: reducedMotion && query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  );
}

beforeEach(async () => {
  await setLanguage('zh');
  stubMatchMedia(false);
  if (!window.ResizeObserver) {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SessionTraceWaterfallChart', () => {
  it('自动拉取瀑布图接口、渲染六维耗时堆叠条与瓶颈 Span 高亮', async () => {
    const fixture = makeWaterfallFixture();
    const getSpy = vi.spyOn(client, 'get').mockResolvedValueOnce(fixture);

    render(<SessionTraceWaterfallChart sessionId={fixture.sessionId} />);

    await waitFor(() => {
      expect(screen.getByTestId('waterfall-breakdown-bar')).toBeTruthy();
    });

    expect(getSpy).toHaveBeenCalledWith(
      `/agent/sessions/${fixture.sessionId}/trace-waterfall`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByTestId('waterfall-total-duration').textContent).toContain('16.00 s');
    expect(screen.getByTestId('waterfall-total-cost').textContent).toContain('$0.0008');

    // 六维堆叠条均渲染
    expect(screen.getByTestId('waterfall-breakdown-seg-llmTtftMs')).toBeTruthy();
    expect(screen.getByTestId('waterfall-breakdown-seg-llmGenerationMs')).toBeTruthy();
    expect(screen.getByTestId('waterfall-breakdown-seg-toolExecMs')).toBeTruthy();
    expect(screen.getByTestId('waterfall-breakdown-seg-approvalWaitMs')).toBeTruthy();
    expect(screen.getByTestId('waterfall-breakdown-seg-subagentMs')).toBeTruthy();
    expect(screen.getByTestId('waterfall-breakdown-seg-overheadMs')).toBeTruthy();

    // 瓶颈 Span 显式标记 data-bottleneck="true"
    const bottleneckRow = screen.getByTestId('waterfall-span-row-approval:apr-1');
    expect(bottleneckRow.getAttribute('data-bottleneck')).toBe('true');

    // LLM Span 渲染 TTFT 与流式生成双段 SVG rect
    const llmRow = screen.getByTestId('waterfall-span-row-llm:call-1');
    expect(llmRow.querySelector('[data-segment="llm_ttft"]')).toBeTruthy();
    expect(llmRow.querySelector('[data-segment="llm_generation"]')).toBeTruthy();
  });

  it('点击任意 Span 展示详情侧卡，点击慢/失败 LLM Span 触发 onReplayStep(stepSeq)', () => {
    const fixture = makeWaterfallFixture();
    const onReplayStep = vi.fn();

    render(
      <SessionTraceWaterfallChart
        sessionId={fixture.sessionId}
        data={fixture}
        onReplayStep={onReplayStep}
      />,
    );

    // 1. 点击审批瓶颈 Span -> 展示审批详情侧卡
    fireEvent.click(screen.getByTestId('waterfall-span-row-approval:apr-1'));
    const detailCard = screen.getByTestId('waterfall-span-detail');
    expect(detailCard.textContent).toContain('apr-11111111-abcd1234');
    expect(detailCard.textContent).toContain('user:alice');
    expect(detailCard.textContent).toContain('5.40 s');

    // 2. 点击 MCP 工具 Span -> 切换详情侧卡为 MCP 明细
    fireEvent.click(screen.getByTestId('waterfall-span-row-tool:tc-mcp'));
    expect(screen.getByTestId('waterfall-span-detail').textContent).toContain('restart_service');

    // 3. 点击失败 LLM Span 行内快捷回放按钮 -> 直接触发 onReplayStep(4, span)
    fireEvent.click(screen.getByTestId('waterfall-row-replay-llm:call-2'));
    expect(onReplayStep).toHaveBeenCalledTimes(1);
    expect(onReplayStep).toHaveBeenCalledWith(
      4,
      expect.objectContaining({ id: 'llm:call-2', stepSeq: 4 }),
    );

    // 4. 点击失败 LLM Span 展开详情侧卡，再点侧卡内 What-If 回放按钮
    fireEvent.click(screen.getByTestId('waterfall-span-row-llm:call-2'));
    expect(screen.getByTestId('waterfall-span-detail').textContent).toContain('http_429');
    fireEvent.click(screen.getByTestId('waterfall-detail-replay-btn'));
    expect(onReplayStep).toHaveBeenCalledTimes(2);
    expect(onReplayStep).toHaveBeenLastCalledWith(
      4,
      expect.objectContaining({ id: 'llm:call-2', stepSeq: 4 }),
    );

    // 5. 关闭详情侧卡
    fireEvent.click(screen.getByTestId('waterfall-detail-close'));
    expect(screen.queryByTestId('waterfall-span-detail')).toBeNull();
  });

  it('支持时间轴缩放、瓶颈跳转与图例筛选，且完整响应 prefers-reduced-motion 与英文切换', async () => {
    stubMatchMedia(true);
    await act(async () => {
      await setLanguage('en');
    });

    const fixture = makeWaterfallFixture();
    render(
      <SessionTraceWaterfallChart
        sessionId={fixture.sessionId}
        data={fixture}
        onReplayStep={vi.fn()}
      />,
    );

    const root = screen.getByTestId('session-trace-waterfall');
    expect(root.getAttribute('data-reduced-motion')).toBe('true');
    expect(root.textContent).toContain('Execution Waterfall & Bottleneck Profiler');
    expect(root.textContent).toContain('Phase Duration Breakdown');

    // 缩放 1x -> 2x -> 4x -> 重置 1x
    const ruler = screen.getByTestId('waterfall-ruler');
    expect(ruler.style.width).toBe('100%');
    fireEvent.click(screen.getByTestId('waterfall-zoom-in'));
    expect(screen.getByTestId('waterfall-zoom-label').textContent).toBe('2x');
    expect(ruler.style.width).toBe('200%');
    fireEvent.click(screen.getByTestId('waterfall-zoom-in'));
    expect(screen.getByTestId('waterfall-zoom-label').textContent).toBe('4x');
    expect(ruler.style.width).toBe('400%');
    fireEvent.click(screen.getByTestId('waterfall-zoom-label'));
    expect(screen.getByTestId('waterfall-zoom-label').textContent).toBe('1x');
    expect(ruler.style.width).toBe('100%');

    // 点击顶部图例筛选仅看子代理
    fireEvent.click(screen.getByTestId('waterfall-legend-subagentMs'));
    expect(screen.getByTestId('waterfall-span-row-subagent:sub-1')).toBeTruthy();
    expect(screen.queryByTestId('waterfall-span-row-llm:call-1')).toBeNull();

    // 点击顶部瓶颈跳转按钮：重置筛选并打开瓶颈详情侧卡
    fireEvent.click(screen.getByTestId('waterfall-bottleneck-jump'));
    expect(screen.getByTestId('waterfall-span-row-approval:apr-1')).toBeTruthy();
    expect(screen.getByTestId('waterfall-span-detail').textContent).toContain('apr-11111111-abcd1234');
  });

  it('无会话或空 Span 时渲染安全空态，API 客户端正确编码 sessionId', async () => {
    const { rerender } = render(<SessionTraceWaterfallChart sessionId={null} />);
    expect(screen.getByTestId('session-trace-waterfall-empty-session')).toBeTruthy();

    rerender(
      <SessionTraceWaterfallChart
        sessionId="sess-empty"
        data={makeWaterfallFixture({
          sessionId: 'sess-empty',
          spans: [],
          bottleneckSpanId: null,
          totalDurationMs: 0,
        })}
      />,
    );
    expect(screen.getByTestId('waterfall-empty-spans')).toBeTruthy();

    const getSpy = vi
      .spyOn(client, 'get')
      .mockResolvedValueOnce(makeWaterfallFixture({ sessionId: 'a/b' }));
    await getSessionTraceWaterfall('a/b');
    expect(getSpy).toHaveBeenCalledWith('/agent/sessions/a%2Fb/trace-waterfall', undefined);
  });
});
