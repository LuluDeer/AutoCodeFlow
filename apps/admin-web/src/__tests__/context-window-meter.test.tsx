import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../api/client';
import type { SessionLlmTraceResponse } from '../api/sessionDiagnostics';
import type { AvailableModelItem } from '../api/sessionModelPref';
import { ContextWindowMeter } from '../components/workbench/ContextWindowMeter';
import { setLanguage } from '../i18n';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';
import { message } from '../utils/toast';

function makeDetail(
  overrides: Partial<WorkbenchSessionDetail> = {},
): WorkbenchSessionDetail {
  return {
    sessionId: 'sess-meter-1',
    title: 'Long analysis session',
    kind: 'chat',
    status: 'idle',
    stepCount: 4,
    steps: [],
    toolCalls: [],
    approvalItems: [],
    artifacts: [],
    usage: null,
    ...overrides,
  };
}

function makeTrace(
  overrides: Partial<SessionLlmTraceResponse> = {},
): SessionLlmTraceResponse {
  return {
    sessionId: 'sess-meter-1',
    sessionKind: 'chat',
    sessionStatus: 'idle',
    summary: {
      totalCalls: 3,
      succeededCalls: 3,
      failedCalls: 0,
      quotaRejectedCalls: 0,
      totalTokensIn: 90_000,
      totalTokensOut: 6_300,
      totalCachedTokens: 61_200,
      totalLatencyMs: 4_200,
      avgLatencyMs: 1_400,
      avgTtftMs: 320,
      avgOutputTps: 45,
      overallCacheHitRate: 0.68,
      totalRetries: 0,
      totalFallbackHops: 0,
      totalCostMicroUsd: 42_100,
      pricedCallCount: 3,
      unpricedCallCount: 0,
    },
    calls: [
      {
        id: 'call-1',
        stepSeq: 2,
        purpose: 'agent_turn',
        providerId: 'openai',
        model: 'gpt-4o',
        status: 'succeeded',
        tokensIn: 18_000,
        tokensOut: 1_800,
        cachedTokens: 0,
        callCount: 1,
        latencyMs: 1_200,
        ttftMs: 300,
        generationDurationMs: 900,
        outputTps: 40,
        cacheHitRate: 0,
        attemptCount: 1,
        retries: 0,
        fallbackHops: 0,
        keyFingerprint: null,
        errorKind: null,
        estimatedCostMicroUsd: 10_000,
        createdAt: '2026-12-26T10:00:00Z',
        stepSummary: null,
      },
      {
        id: 'call-2',
        stepSeq: 4,
        purpose: 'agent_turn',
        providerId: 'openai',
        model: 'gpt-4o',
        status: 'succeeded',
        tokensIn: 40_000,
        tokensOut: 2_300,
        cachedTokens: 28_000,
        callCount: 1,
        latencyMs: 1_500,
        ttftMs: 310,
        generationDurationMs: 1_100,
        outputTps: 48,
        cacheHitRate: 0.7,
        attemptCount: 1,
        retries: 0,
        fallbackHops: 0,
        keyFingerprint: null,
        errorKind: null,
        estimatedCostMicroUsd: 18_100,
        createdAt: '2026-12-26T10:02:00Z',
        stepSummary: null,
      },
    ],
    steps: [],
    ...overrides,
  };
}

function makeAvailableModel(
  overrides: Partial<AvailableModelItem> = {},
): AvailableModelItem {
  return {
    provider: 'enterprise',
    providerLabel: 'Enterprise Gateway',
    model: 'corp-model-x',
    label: 'Corp Model X',
    healthy: true,
    inCooldown: false,
    isDefault: false,
    capabilities: {
      vision: true,
      tools: true,
      contextWindow: 256_000,
      tier: 'balanced',
    },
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
  vi.unstubAllGlobals();
});

describe('ContextWindowMeter', () => {
  it('无 sessionId 或无 token 数据时优雅隐藏，且不触发请求；showStandby 时展示极简待机态', () => {
    const getSpy = vi.spyOn(client, 'get');

    const { container, rerender } = render(<ContextWindowMeter sessionId={null} />);
    expect(container.firstChild).toBeNull();
    expect(getSpy).not.toHaveBeenCalled();

    rerender(
      <ContextWindowMeter
        sessionId="sess-empty"
        trace={null}
        detail={makeDetail({ sessionId: 'sess-empty', usage: null })}
        availableModels={[]}
      />,
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <ContextWindowMeter
        sessionId="sess-empty"
        trace={null}
        detail={makeDetail({ sessionId: 'sess-empty', usage: null })}
        availableModels={[]}
        showStandby
      />,
    );
    expect(screen.getByTestId('context-window-meter-standby').textContent).toContain(
      '上下文待机',
    );
  });

  it('请求失败时静默降级不弹 toast，并回退到 detail.usage', async () => {
    const toastErrorSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);
    const getSpy = vi.spyOn(client, 'get').mockRejectedValue(new Error('network down'));

    render(
      <ContextWindowMeter
        sessionId="sess-fail-open"
        detail={makeDetail({
          sessionId: 'sess-fail-open',
          usage: { total: 42_300, input: 40_000, output: 2_300, window: null },
        })}
      />,
    );

    await waitFor(() => {
      expect(getSpy).toHaveBeenCalled();
    });

    // 验证所有后台拉取均显式开启 skipGlobalToast 与 skipRetry
    for (const call of getSpy.mock.calls) {
      expect(call[1]).toEqual(
        expect.objectContaining({
          skipGlobalToast: true,
          skipRetry: true,
        }),
      );
    }

    expect(toastErrorSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('context-window-meter-reading').textContent).toBe('42.3k / 128k');
    expect(screen.getByTestId('context-window-meter').getAttribute('data-severity')).toBe('normal');
  });

  it('展示紧凑胶囊、Prompt Cache 绿徽标、估算费用与 SVG 显式过渡动画（尊重 prefers-reduced-motion）', () => {
    render(
      <ContextWindowMeter
        sessionId="sess-meter-1"
        trace={makeTrace()}
        availableModels={[]}
      />,
    );

    const meter = screen.getByTestId('context-window-meter');
    expect(meter.getAttribute('data-severity')).toBe('normal');
    expect(screen.getByTestId('context-window-meter-reading').textContent).toBe('42.3k / 128k');
    expect(screen.getByTestId('context-window-meter-percent').textContent).toBe('33%');
    expect(screen.getByTestId('context-window-meter-cache-badge').textContent).toContain('缓存 68%');
    expect(screen.getByTestId('context-window-meter-cost').textContent).toBe('$0.042');

    const ringProgress = screen.getByTestId('context-window-meter-ring-progress');
    expect(ringProgress.style.transition).toContain('stroke-dashoffset');
    expect(ringProgress.style.transition).not.toContain('all');
    expect(meter.style.transition).not.toContain('all');

    // 验证 prefers-reduced-motion: reduce 关闭动画过渡
    cleanup();
    stubMatchMedia(true);
    const { rerender } = render(
      <ContextWindowMeter
        sessionId="sess-meter-1"
        trace={makeTrace()}
        availableModels={[]}
      />,
    );
    expect(screen.getByTestId('context-window-meter-ring-progress').style.transition).toBe('none');
    expect(screen.getByTestId('context-window-meter').style.transition).toBe('none');

    // 校验 60%–85% 警告态与 >85% 临界态
    rerender(
      <ContextWindowMeter
        sessionId="sess-meter-1"
        detail={makeDetail({ usage: { total: 89_600, input: 85_000, output: 4_600 } })}
        trace={null}
        contextWindow={128_000}
        availableModels={[]}
      />,
    );
    expect(screen.getByTestId('context-window-meter').getAttribute('data-severity')).toBe('warning');

    rerender(
      <ContextWindowMeter
        sessionId="sess-meter-1"
        detail={makeDetail({ usage: { total: 115_200, input: 110_000, output: 5_200 } })}
        trace={null}
        contextWindow={128_000}
        availableModels={[]}
      />,
    );
    expect(screen.getByTestId('context-window-meter').getAttribute('data-severity')).toBe('critical');
  });

  it('按 availableModels → 常用模型表 → 保守默认 128k（标注估算）推导上下文窗口上限', async () => {
    // 1. availableModels 目录精确匹配 256k（无估算标记）
    const { rerender } = render(
      <ContextWindowMeter
        sessionId="sess-cat"
        trace={null}
        detail={makeDetail({
          sessionId: 'sess-cat',
          usage: { total: 64_000, input: 60_000, output: 4_000 },
        })}
        provider="enterprise"
        model="corp-model-x"
        availableModels={[makeAvailableModel()]}
      />,
    );
    expect(screen.getByTestId('context-window-meter-reading').textContent).toBe('64k / 256k');
    fireEvent.click(screen.getByTestId('context-window-meter'));
    await screen.findByTestId('context-window-meter-popover');
    expect(screen.queryByTestId('context-window-estimated-badge')).toBeNull();

    // 2. 常用模型表推导 claude-sonnet-4-5 → 200k
    rerender(
      <ContextWindowMeter
        sessionId="sess-cat"
        trace={null}
        detail={makeDetail({
          sessionId: 'sess-cat',
          usage: { total: 50_000, input: 45_000, output: 5_000 },
        })}
        model="claude-sonnet-4-5"
        availableModels={[]}
      />,
    );
    expect(screen.getByTestId('context-window-meter-reading').textContent).toBe('50k / 200k');
    expect(screen.queryByTestId('context-window-estimated-badge')).toBeNull();

    // 3. 未知自定义模型保守回落 128k 并展示「估算」徽标
    rerender(
      <ContextWindowMeter
        sessionId="sess-cat"
        trace={null}
        detail={makeDetail({
          sessionId: 'sess-cat',
          usage: { total: 32_000, input: 30_000, output: 2_000 },
        })}
        model="private-custom-llm-v9"
        availableModels={[]}
      />,
    );
    expect(screen.getByTestId('context-window-meter-reading').textContent).toBe('32k / 128k');
    expect(screen.getByTestId('context-window-estimated-badge').textContent).toContain('估算');
  });

  it('点击打开 Popover 展示分项进度条、费用与缓存约省，且占用 <75% 不出现高占用建议条', async () => {
    const onOpenTrace = vi.fn();
    render(
      <ContextWindowMeter
        sessionId="sess-meter-1"
        trace={makeTrace()}
        availableModels={[]}
        onOpenTrace={onOpenTrace}
      />,
    );

    fireEvent.click(screen.getByTestId('context-window-meter'));
    const popover = await screen.findByTestId('context-window-meter-popover');

    expect(screen.getByTestId('context-window-breakdown-bar').getAttribute('aria-valuenow')).toBe('33');
    expect(screen.getByTestId('context-window-seg-input')).toBeTruthy();
    expect(screen.getByTestId('context-window-seg-cache')).toBeTruthy();
    expect(screen.getByTestId('context-window-seg-output')).toBeTruthy();
    expect(popover.textContent).toContain('12,000'); // 新增输入 40,000 - 28,000
    expect(popover.textContent).toContain('28,000'); // 缓存命中
    expect(popover.textContent).toContain('2,300');  // 模型输出
    expect(popover.textContent).toContain('85,700'); // 预计剩余 128,000 - 42,300
    expect(screen.getByTestId('context-window-cost-value').textContent).toBe('$0.0421');
    expect(screen.getByTestId('context-window-cache-savings')).toBeTruthy();
    expect(screen.queryByTestId('context-window-advisory')).toBeNull();

    fireEvent.click(screen.getByTestId('context-window-open-trace-btn'));
    expect(onOpenTrace).toHaveBeenCalledTimes(1);
  });

  it('占用 ≥75% 展示高占用建议条，支持外部 onCompact 与 onForkSession 回调以及运行中保护', async () => {
    const onCompact = vi.fn().mockResolvedValue(undefined);
    const onForkSession = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <ContextWindowMeter
        sessionId="sess-high"
        trace={null}
        detail={makeDetail({
          sessionId: 'sess-high',
          usage: { total: 96_000, input: 96_000, output: 4_000 },
        })}
        contextWindow={128_000}
        availableModels={[]}
        onCompact={onCompact}
        onForkSession={onForkSession}
      />,
    );

    fireEvent.click(screen.getByTestId('context-window-meter'));
    const advisory = await screen.findByTestId('context-window-advisory');
    expect(advisory.textContent).toContain('78%');

    const compactBtn = screen.getByTestId('context-window-compact-btn');
    fireEvent.click(compactBtn);
    await waitFor(() => {
      expect(onCompact).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('context-window-compact-feedback').textContent).toContain(
      '已完成上下文压缩',
    );

    // 运行中应禁用压缩按钮防止竞态
    rerender(
      <ContextWindowMeter
        sessionId="sess-high"
        trace={null}
        detail={makeDetail({
          sessionId: 'sess-high',
          usage: { total: 96_000, input: 96_000, output: 4_000 },
        })}
        contextWindow={128_000}
        availableModels={[]}
        running
        onCompact={onCompact}
        onForkSession={onForkSession}
      />,
    );
    expect(
      (screen.getByTestId('context-window-compact-btn') as HTMLButtonElement).disabled,
    ).toBe(true);

    // 点击「开启新分支继续」触发 onForkSession
    fireEvent.click(screen.getByTestId('context-window-fork-btn'));
    await waitFor(() => {
      expect(onForkSession).toHaveBeenCalledTimes(1);
    });
  });

  it('未传 onCompact 时直接调用后端 POST /agent/sessions/:id/compactions/run 并反馈压缩结果', async () => {
    const onCompacted = vi.fn();
    const postSpy = vi.spyOn(client, 'post').mockResolvedValue({
      status: 'compacted',
      skipped: false,
      reason: null,
      dryRun: false,
      plan: {
        needed: true,
        startSeq: 2,
        endSeq: 12,
        shadowedSeqs: [2, 3, 4],
        tokenBefore: 112_000,
        tokenAfter: 28_000,
        thresholdTokens: 89_600,
        retainedSeqs: [13, 14],
        reason: null,
      },
      compaction: {
        id: 'cmp-1',
        sessionId: 'sess-backend-compact',
        startSeq: 2,
        endSeq: 12,
        shadowedSeqs: [2, 3, 4],
        summaryText: 'Summary',
        tokenBefore: 112_000,
        tokenAfter: 28_000,
        model: 'gpt-4o',
        status: 'ok',
        createdBy: 'user:alice',
        createdAt: '2026-12-26T10:10:00Z',
      },
    });

    render(
      <ContextWindowMeter
        sessionId="sess-backend-compact"
        trace={null}
        detail={makeDetail({
          sessionId: 'sess-backend-compact',
          usage: { total: 112_000, input: 108_000, output: 4_000 },
        })}
        model="gpt-4o"
        contextWindow={128_000}
        availableModels={[]}
        onCompacted={onCompacted}
      />,
    );

    fireEvent.click(screen.getByTestId('context-window-meter'));
    await screen.findByTestId('context-window-advisory');
    fireEvent.click(screen.getByTestId('context-window-compact-btn'));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/agent/sessions/sess-backend-compact/compactions/run',
        { thresholdRatio: 0.7, model: 'gpt-4o' },
        { skipGlobalToast: true, skipRetry: true },
      );
    });
    expect(onCompacted).toHaveBeenCalledTimes(1);
    const feedback = await screen.findByTestId('context-window-compact-feedback');
    expect(feedback.textContent).toContain('112k → 28k');
    expect(feedback.textContent).toContain('84,000');
  });

  it('自动从 /llm-trace 与 /models/available 拉取读数，并优雅处理后端压缩跳过态', async () => {
    const getSpy = vi.spyOn(client, 'get').mockImplementation(async (url: string) => {
      if (url.includes('/llm-trace')) {
        return makeTrace({
          sessionId: 'sess-auto',
          calls: [
            {
              ...makeTrace().calls[1],
              providerId: 'enterprise',
              model: 'corp-model-x',
              tokensIn: 192_000,
              tokensOut: 12_800,
              cachedTokens: 96_000,
              cacheHitRate: 0.5,
            },
          ],
        });
      }
      if (url === '/agent/models/available') {
        return {
          aliases: [],
          models: [makeAvailableModel()],
          defaultSelection: { alias: null, provider: null, model: null },
          restrictedByPolicy: false,
        };
      }
      return null;
    });

    vi.spyOn(client, 'post').mockResolvedValue({
      status: 'skipped',
      skipped: true,
      reason: 'below-threshold',
      dryRun: false,
      plan: {
        needed: false,
        startSeq: null,
        endSeq: null,
        shadowedSeqs: [],
        tokenBefore: 204_800,
        tokenAfter: 204_800,
        thresholdTokens: 220_000,
        retainedSeqs: [],
        reason: 'below-threshold',
      },
      compaction: null,
    });

    render(<ContextWindowMeter sessionId="sess-auto" employeeId="emp-1" />);

    await waitFor(() => {
      expect(screen.getByTestId('context-window-meter-reading').textContent).toBe('205k / 256k');
    });
    expect(getSpy).toHaveBeenCalledWith(
      '/agent/sessions/sess-auto/llm-trace',
      expect.objectContaining({ skipGlobalToast: true, skipRetry: true }),
    );
    expect(getSpy).toHaveBeenCalledWith(
      '/agent/models/available',
      expect.objectContaining({
        params: { employeeId: 'emp-1' },
        skipGlobalToast: true,
        skipRetry: true,
      }),
    );

    fireEvent.click(screen.getByTestId('context-window-meter'));
    await screen.findByTestId('context-window-advisory');
    fireEvent.click(screen.getByTestId('context-window-compact-btn'));

    const feedback = await screen.findByTestId('context-window-compact-feedback');
    expect(feedback.textContent).toContain('低于服务端压缩阈值');
  });

  it('中英文语言切换自适应，零未注册全局 i18n key', async () => {
    await act(async () => {
      await setLanguage('en');
    });

    render(
      <ContextWindowMeter
        sessionId="sess-en"
        trace={makeTrace({
          sessionId: 'sess-en',
          calls: [
            {
              ...makeTrace().calls[1],
              model: 'unknown-custom-model',
              tokensIn: 100_000,
              tokensOut: 4_000,
              cachedTokens: 68_000,
              cacheHitRate: 0.68,
            },
          ],
        })}
        availableModels={[]}
        onForkSession={vi.fn()}
      />,
    );

    expect(screen.getByTestId('context-window-meter-cache-badge').textContent).toContain(
      'Cache 68%',
    );

    fireEvent.click(screen.getByTestId('context-window-meter'));
    const popover = await screen.findByTestId('context-window-meter-popover');
    expect(popover.textContent).toContain('Context Window Usage');
    expect(screen.getByTestId('context-window-estimated-badge').textContent).toContain('est.');
    expect(screen.getByTestId('context-window-compact-btn').textContent).toContain(
      'Compact Context',
    );
    expect(screen.getByTestId('context-window-fork-btn').textContent).toContain(
      'Continue in New Branch',
    );
  });
});
