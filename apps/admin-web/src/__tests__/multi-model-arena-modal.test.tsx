// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigProvider, theme } from 'antd';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import {
  ARENA_COMPARE_TIMEOUT_MS,
  ARENA_MAX_TOKENS_LIMIT,
  compareModelsInArena,
  isArenaCandidateSucceeded,
  normalizeArenaModelRefs,
  type ArenaCompareResponse,
} from '../api/agentArena';
import { client } from '../api/client';
import { listAvailableModels, type AvailableModelsResponse } from '../api/sessionModelPref';
import MultiModelArenaModal from '../components/workbench/MultiModelArenaModal';
import { copyText } from '../utils/clipboard';
import { message } from '../utils/toast';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('../api/sessionModelPref', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sessionModelPref')>();
  return {
    ...actual,
    listAvailableModels: vi.fn(),
  };
});

vi.mock('../utils/clipboard', () => ({
  copyText: vi.fn(),
}));

vi.mock('../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

const MOCK_CATALOG: AvailableModelsResponse = {
  aliases: [
    {
      alias: 'fast',
      label: 'Fast',
      description: 'Low-latency economical model',
      tier: 'fast',
      configured: true,
      healthy: true,
      target: { provider: 'openai', providerLabel: 'OpenAI', model: 'gpt-4o-mini' },
      capabilities: { vision: true, tools: true, contextWindow: 128000, tier: 'fast' },
    },
    {
      alias: 'balanced',
      label: 'Balanced',
      description: 'Balanced daily driver',
      tier: 'balanced',
      configured: true,
      healthy: true,
      target: { provider: 'anthropic', providerLabel: 'Anthropic', model: 'claude-3-5-sonnet' },
      capabilities: { vision: true, tools: true, contextWindow: 200000, tier: 'balanced' },
    },
    {
      alias: 'reasoning',
      label: 'Reasoning',
      description: 'Deep reasoning model',
      tier: 'reasoning',
      configured: true,
      healthy: true,
      target: { provider: 'deepseek', providerLabel: 'DeepSeek', model: 'deepseek-reasoner' },
      capabilities: { vision: false, tools: true, contextWindow: 64000, tier: 'reasoning' },
    },
  ],
  models: [
    {
      provider: 'openai',
      providerLabel: 'OpenAI',
      model: 'gpt-4o-mini',
      label: 'GPT-4o mini',
      healthy: true,
      inCooldown: false,
      isDefault: true,
      capabilities: { vision: true, tools: true, contextWindow: 128000, tier: 'fast' },
    },
    {
      provider: 'anthropic',
      providerLabel: 'Anthropic',
      model: 'claude-3-5-sonnet',
      label: 'Claude 3.5 Sonnet',
      healthy: true,
      inCooldown: false,
      isDefault: false,
      capabilities: { vision: true, tools: true, contextWindow: 200000, tier: 'balanced' },
    },
    {
      provider: 'deepseek',
      providerLabel: 'DeepSeek',
      model: 'deepseek-reasoner',
      label: 'DeepSeek R1',
      healthy: true,
      inCooldown: false,
      isDefault: false,
      capabilities: { vision: false, tools: true, contextWindow: 64000, tier: 'reasoning' },
    },
    {
      provider: 'google',
      providerLabel: 'Google',
      model: 'gemini-2.5-pro',
      label: 'Gemini 2.5 Pro',
      healthy: true,
      inCooldown: false,
      isDefault: false,
      capabilities: { vision: true, tools: true, contextWindow: 1000000, tier: 'reasoning' },
    },
  ],
  defaultSelection: { alias: 'balanced', provider: 'openai', model: 'gpt-4o-mini' },
  restrictedByPolicy: false,
};

function makeMatchMedia(reducedMotion = false) {
  return (query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)' ? reducedMotion : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  });
}

function renderArena(
  props: Partial<React.ComponentProps<typeof MultiModelArenaModal>> = {},
  darkMode = false,
) {
  const onClose = vi.fn();
  const onAdoptAnswer = vi.fn();
  const view = render(
    <ConfigProvider
      theme={{
        algorithm: darkMode ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: { motion: false },
      }}
    >
      <MultiModelArenaModal
        open
        onClose={onClose}
        sessionId="11111111-2222-4333-8444-555555555555"
        employeeId="emp-01"
        onAdoptAnswer={onAdoptAnswer}
        {...props}
      />
    </ConfigProvider>,
  );
  return { ...view, onClose, onAdoptAnswer };
}

beforeAll(() => {
  if (typeof ResizeObserver === 'undefined') {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn(makeMatchMedia(false)),
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(client.post).mockReset();
  vi.mocked(listAvailableModels).mockReset().mockResolvedValue(MOCK_CATALOG);
  vi.mocked(copyText).mockReset().mockResolvedValue(true);
  await i18n.changeLanguage('zh');
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn(makeMatchMedia(false)),
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('agentArena API 客户端契约', () => {
  it('规范化参数并调用 POST /agent/arena/compare（120s 超时 + signal 透传）', async () => {
    const controller = new AbortController();
    const mockRes: ArenaCompareResponse = {
      results: [],
      summary: {
        fastestModelRef: null,
        cheapestModelRef: null,
        succeededCount: 0,
        failedCount: 0,
        totalWallMs: 0,
        sideEffects: { toolsDisabled: true, sessionMutated: false },
      },
    };
    vi.mocked(client.post).mockResolvedValueOnce(mockRes);

    await compareModelsInArena(
      {
        prompt: '  分析昨晚发布失败的根因  ',
        systemPrompt: '   ',
        modelRefs: [' fast ', 'reasoning', 'fast', 'openai/gpt-4o', 'a', 'b'],
        temperature: 0,
        maxTokens: 1024,
        sessionId: '  11111111-2222-4333-8444-555555555555  ',
      },
      controller.signal,
    );

    expect(client.post).toHaveBeenCalledExactlyOnceWith(
      '/agent/arena/compare',
      {
        prompt: '分析昨晚发布失败的根因',
        modelRefs: ['fast', 'reasoning', 'openai/gpt-4o', 'a'],
        temperature: 0,
        maxTokens: 1024,
        sessionId: '11111111-2222-4333-8444-555555555555',
      },
      {
        timeout: ARENA_COMPARE_TIMEOUT_MS,
        signal: controller.signal,
      },
    );
    expect(ARENA_COMPARE_TIMEOUT_MS).toBe(120_000);
    expect(ARENA_MAX_TOKENS_LIMIT).toBe(8_192);
    expect(normalizeArenaModelRefs([' fast ', '', 'fast', 'balanced'])).toEqual([
      'fast',
      'balanced',
    ]);
    expect(isArenaCandidateSucceeded({ modelRef: 'fast', status: 'ok' })).toBe(true);
    expect(isArenaCandidateSucceeded({ modelRef: 'fast', status: 'error' })).toBe(false);
  });
});

describe('MultiModelArenaModal 交互与渲染', () => {
  it('对齐后端 ArenaCompareResponseDto（status: ok/error、resolvedProvider/Model、promptTokens/completionTokens），支持快速组合预设与 3 列网格', async () => {
    const threeModelRes: ArenaCompareResponse = {
      sessionId: '11111111-2222-4333-8444-555555555555',
      contextMessageCount: 6,
      results: [
        {
          modelRef: 'fast',
          resolvedProvider: 'openai',
          resolvedModel: 'gpt-4o-mini',
          status: 'ok',
          content: '### 快速诊断\n\n**结论**：磁盘 IO 抖动导致超时。',
          latencyMs: 620,
          ttftMs: 180,
          promptTokens: 420,
          completionTokens: 95,
          estimatedCostMicroUsd: 210,
          finishReason: 'stop',
        },
        {
          modelRef: 'balanced',
          resolvedProvider: 'anthropic',
          resolvedModel: 'claude-3-5-sonnet',
          status: 'ok',
          content: '建议先检查最近一次发布配置变更，再核查数据库连接池上限。',
          latencyMs: 1350,
          ttftMs: 410,
          promptTokens: 420,
          completionTokens: 160,
          estimatedCostMicroUsd: 980,
          finishReason: 'length',
        },
        {
          modelRef: 'reasoning',
          resolvedProvider: 'deepseek',
          resolvedModel: 'deepseek-reasoner',
          status: 'error',
          content: '',
          latencyMs: 2100,
          errorMessage: '模型调用超时（超过 60000ms）',
        },
      ],
      summary: {
        fastestModelRef: 'fast',
        cheapestModelRef: 'fast',
        succeededCount: 2,
        failedCount: 1,
        totalWallMs: 2140,
        sideEffects: { toolsDisabled: true, sessionMutated: false },
      },
    };
    vi.mocked(client.post).mockResolvedValueOnce(threeModelRes);

    const { onAdoptAnswer } = renderArena();

    // 安全提示徽标准确展示
    expect(screen.getByTestId('arena-safety-badge').textContent).toContain(
      '零副作用隔离演练 · 工具已禁用 · 不改动原会话',
    );

    // 打开时自动拉取 listAvailableModels(employeeId, signal)
    await waitFor(() => {
      expect(listAvailableModels).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(listAvailableModels).mock.calls[0]?.[0]).toBe('emp-01');

    // 空提示词直接提交给出清晰内联校验提示
    fireEvent.click(screen.getByTestId('arena-run-btn'));
    expect(screen.getByTestId('arena-validation-error').textContent).toContain('请先输入对比提示词');
    expect(client.post).not.toHaveBeenCalled();

    // 点击「全档位三联」快速组合预设
    fireEvent.click(screen.getByTestId('arena-preset-all-tiers'));

    // 填写提示词并启动并行对比
    fireEvent.change(screen.getByTestId('arena-prompt-input'), {
      target: { value: '请对比排查数据库延迟飙升的方案' },
    });
    fireEvent.click(screen.getByTestId('arena-run-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('arena-summary-bar')).toBeTruthy();
    });

    // 断言发出的请求体包含 3 个档位及当前 sessionId
    expect(client.post).toHaveBeenCalledWith(
      '/agent/arena/compare',
      {
        prompt: '请对比排查数据库延迟飙升的方案',
        modelRefs: ['fast', 'balanced', 'reasoning'],
        sessionId: '11111111-2222-4333-8444-555555555555',
      },
      expect.objectContaining({ timeout: 120_000 }),
    );

    // 自适应 3 列网格 + 零副作用核验 + 会话上下文条数展示
    const grid = screen.getByTestId('arena-results-grid');
    expect(grid.getAttribute('data-columns')).toBe('3');
    expect(screen.getByTestId('arena-summary-context-count').textContent).toContain('6');
    expect(screen.getByTestId('arena-side-effects-proof').textContent).toContain('工具已禁用');
    expect(screen.getByTestId('arena-side-effects-proof').textContent).toContain('原会话未改动');

    // 第一张卡片同时获得最快（金）与最省（绿）徽章，展示实际解析模型、Markdown 与微美元费用
    const card0 = screen.getByTestId('arena-result-card-0');
    expect(card0.textContent).toContain('openai/gpt-4o-mini');
    expect(screen.getByTestId('arena-badge-fastest-0').textContent).toContain('最快');
    expect(screen.getByTestId('arena-badge-cheapest-0').textContent).toContain('最省');
    expect(screen.getByTestId('arena-metrics-0').textContent).toContain('620 ms');
    expect(screen.getByTestId('arena-metrics-0').textContent).toContain('180 ms');
    expect(screen.getByTestId('arena-metrics-0').textContent).toContain('420 / 95');
    expect(screen.getByTestId('arena-metrics-0').textContent).toContain('$0.00021');
    expect(screen.getByTestId('arena-card-body-0').textContent).toContain('磁盘 IO 抖动导致超时');

    // 第二张卡片 finishReason === 'length' 展示截断提示
    expect(screen.getByTestId('arena-result-card-1').textContent).toContain('已截断');

    // 第三张失败卡片独立展示 errorMessage，不阻塞其余卡片，且复制/采纳禁用
    const failedCard = screen.getByTestId('arena-result-card-2');
    expect(within(failedCard).getByText('模型调用超时（超过 60000ms）')).toBeTruthy();
    expect((screen.getByTestId('arena-copy-btn-2') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('arena-adopt-btn-2') as HTMLButtonElement).disabled).toBe(true);

    // 复制成功路径
    fireEvent.click(screen.getByTestId('arena-copy-btn-0'));
    await waitFor(() => {
      expect(copyText).toHaveBeenCalledWith('### 快速诊断\n\n**结论**：磁盘 IO 抖动导致超时。');
    });
    expect(message.success).toHaveBeenCalledWith('回答已复制到剪贴板');
    expect(screen.getByTestId('arena-copy-btn-0').textContent).toContain('已复制');

    // 采纳回答触发 onAdoptAnswer(content, modelRef)
    fireEvent.click(screen.getByTestId('arena-adopt-btn-1'));
    expect(onAdoptAnswer).toHaveBeenCalledExactlyOnceWith(
      '建议先检查最近一次发布配置变更，再核查数据库连接池上限。',
      'balanced',
    );
    expect(screen.getByTestId('arena-adopt-btn-1').textContent).toContain('已采纳');
  });

  it('剪贴板写入失败时如实报错，不误标为已复制；请求级失败支持一键重试', async () => {
    vi.mocked(copyText).mockResolvedValueOnce(false);
    vi.mocked(client.post)
      .mockRejectedValueOnce(new Error('Gateway timeout'))
      .mockResolvedValueOnce({
        results: [
          {
            modelRef: 'fast',
            status: 'ok',
            content: 'Candidate reply A',
            latencyMs: 400,
            ttftMs: 120,
            promptTokens: 50,
            completionTokens: 20,
            estimatedCostMicroUsd: 50,
          },
          {
            modelRef: 'reasoning',
            status: 'ok',
            content: 'Candidate reply B',
            latencyMs: 900,
            ttftMs: 310,
            promptTokens: 50,
            completionTokens: 40,
            estimatedCostMicroUsd: 180,
          },
        ],
        summary: {
          fastestModelRef: 'fast',
          cheapestModelRef: 'fast',
          succeededCount: 2,
          failedCount: 0,
          totalWallMs: 920,
          sideEffects: { toolsDisabled: true, sessionMutated: false },
        },
      } satisfies ArenaCompareResponse);

    renderArena({ initialPrompt: '测试剪贴板失败与重试' });
    await waitFor(() => expect(listAvailableModels).toHaveBeenCalled());

    // 首次请求失败 → 展示错误 Alert，点击重试成功
    fireEvent.click(screen.getByTestId('arena-run-btn'));
    await waitFor(() => expect(screen.getByTestId('arena-request-error')).toBeTruthy());
    expect(screen.getByTestId('arena-request-error').textContent).toContain('Gateway timeout');

    fireEvent.click(within(screen.getByTestId('arena-request-error')).getByRole('button', { name: /重\s*试/ }));
    await waitFor(() => expect(screen.getByTestId('arena-copy-btn-0')).toBeTruthy());

    fireEvent.click(screen.getByTestId('arena-copy-btn-0'));
    await waitFor(() => {
      expect(message.error).toHaveBeenCalledWith('复制到剪贴板失败');
    });
    expect(screen.getByTestId('arena-copy-btn-0').textContent).toContain('复制回答');
  });

  it('运行中显示每路骨架屏与实时计时器（tabular-nums），并支持取消请求', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let capturedSignal: AbortSignal | undefined;
    vi.mocked(client.post).mockImplementationOnce((_url, _body, config) => {
      capturedSignal = (config as { signal?: AbortSignal } | undefined)?.signal;
      return new Promise((_resolve, reject) => {
        capturedSignal?.addEventListener('abort', () => {
          const err = new Error('canceled');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });

    renderArena({ initialPrompt: '对比两个模型的架构建议' });
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.click(screen.getByTestId('arena-run-btn'));

    // 骨架屏与计时器立即可见
    expect(screen.getByTestId('arena-skeleton-card-0')).toBeTruthy();
    expect(screen.getByTestId('arena-skeleton-card-1')).toBeTruthy();
    const timer0 = screen.getByTestId('arena-live-timer-0');
    expect(timer0.style.fontVariantNumeric).toBe('tabular-nums');
    expect(timer0.textContent).toBe('0.0 s');

    // 推进 1.2s，验证计时器实时更新
    await act(async () => {
      vi.advanceTimersByTime(1250);
    });
    expect(screen.getByTestId('arena-live-timer-0').textContent).toBe('1.2 s');

    // 取消进行中请求，不应误弹请求错误 Alert
    fireEvent.click(screen.getByTestId('arena-cancel-btn'));
    expect(capturedSignal?.aborted).toBe(true);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('arena-request-error')).toBeNull();
    expect(screen.queryByTestId('arena-skeleton-card-0')).toBeNull();
  });

  it('展开高级参数配置温度、最大输出 Token、系统提示词与关闭会话上下文后精确透传，并支持 4 列自适应网格', async () => {
    vi.mocked(client.post).mockResolvedValueOnce({
      results: [
        {
          modelRef: 'openai/gpt-4o-mini',
          resolvedProvider: 'openai',
          resolvedModel: 'gpt-4o-mini',
          status: 'ok',
          content: 'Result 1',
          latencyMs: 500,
          ttftMs: 120,
          promptTokens: 100,
          completionTokens: 50,
          estimatedCostMicroUsd: 100,
        },
        {
          modelRef: 'anthropic/claude-3-5-sonnet',
          resolvedProvider: 'anthropic',
          resolvedModel: 'claude-3-5-sonnet',
          status: 'ok',
          content: 'Result 2',
          latencyMs: 800,
          ttftMs: 220,
          promptTokens: 100,
          completionTokens: 60,
          estimatedCostMicroUsd: 320,
        },
        {
          modelRef: 'deepseek/deepseek-reasoner',
          resolvedProvider: 'deepseek',
          resolvedModel: 'deepseek-reasoner',
          status: 'ok',
          content: 'Result 3',
          latencyMs: 1100,
          ttftMs: 360,
          promptTokens: 100,
          completionTokens: 70,
          estimatedCostMicroUsd: 90,
        },
        {
          modelRef: 'google/gemini-2.5-pro',
          resolvedProvider: 'google',
          resolvedModel: 'gemini-2.5-pro',
          status: 'ok',
          content: 'Result 4',
          latencyMs: 1400,
          ttftMs: 420,
          promptTokens: 100,
          completionTokens: 80,
          estimatedCostMicroUsd: 260,
        },
      ],
      summary: {
        fastestModelRef: 'openai/gpt-4o-mini',
        cheapestModelRef: 'deepseek/deepseek-reasoner',
        succeededCount: 4,
        failedCount: 0,
        totalWallMs: 1420,
        sideEffects: { toolsDisabled: true, sessionMutated: false },
      },
    } satisfies ArenaCompareResponse);

    renderArena({ initialPrompt: '请输出 YAML 检查清单' });

    // 等待目录加载完毕，使用「跨厂商优选」预设
    await waitFor(() => {
      expect(screen.getByTestId('arena-preset-cross-provider')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('arena-preset-cross-provider'));

    // 展开高级参数折叠面板
    fireEvent.click(screen.getByText('高级参数'));
    await waitFor(() => {
      expect(screen.getByTestId('arena-advanced-panel')).toBeTruthy();
    });

    // 设置温度、最大输出 Token、系统提示词，并关闭附带当前会话上下文
    fireEvent.change(screen.getByTestId('arena-temperature-input'), {
      target: { value: '0.3' },
    });
    fireEvent.change(screen.getByTestId('arena-max-tokens-input'), {
      target: { value: '2048' },
    });
    fireEvent.change(screen.getByTestId('arena-system-prompt-input'), {
      target: { value: '仅输出简洁要点' },
    });
    fireEvent.click(screen.getByTestId('arena-include-session-switch'));

    fireEvent.click(screen.getByTestId('arena-run-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('arena-summary-bar')).toBeTruthy();
    });

    expect(client.post).toHaveBeenCalledWith(
      '/agent/arena/compare',
      {
        prompt: '请输出 YAML 检查清单',
        modelRefs: [
          'openai/gpt-4o-mini',
          'anthropic/claude-3-5-sonnet',
          'deepseek/deepseek-reasoner',
        ],
        temperature: 0.3,
        maxTokens: 2048,
        systemPrompt: '仅输出简洁要点',
      },
      expect.objectContaining({ timeout: 120_000 }),
    );

    // 4 路结果自动切换为 4 列网格
    expect(screen.getByTestId('arena-results-grid').getAttribute('data-columns')).toBe('4');

    // 验证不同模型分别获得最快（金）与最省（绿）徽章
    expect(screen.getByTestId('arena-badge-fastest-0').textContent).toContain('最快');
    expect(screen.queryByTestId('arena-badge-cheapest-0')).toBeNull();
    expect(screen.getByTestId('arena-badge-cheapest-2').textContent).toContain('最省');
  });

  it('英文界面、暗色主题与 prefers-reduced-motion 下正常渲染且零 transition: all', async () => {
    await i18n.changeLanguage('en');
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn(makeMatchMedia(true)),
    });

    vi.mocked(client.post).mockResolvedValueOnce({
      results: [
        {
          modelRef: 'fast',
          status: 'ok',
          content: 'Fast English reply',
          latencyMs: 310,
          ttftMs: 90,
          promptTokens: 60,
          completionTokens: 30,
          estimatedCostMicroUsd: 40,
        },
        {
          modelRef: 'reasoning',
          status: 'ok',
          content: 'Reasoning English reply',
          latencyMs: 980,
          ttftMs: 280,
          promptTokens: 60,
          completionTokens: 85,
        },
      ],
      summary: {
        fastestModelRef: 'fast',
        cheapestModelRef: 'fast',
        succeededCount: 2,
        failedCount: 0,
        totalWallMs: 990,
        sideEffects: { toolsDisabled: true, sessionMutated: false },
      },
    } satisfies ArenaCompareResponse);

    renderArena({ initialPrompt: 'Summarize SLA risks', sessionId: null }, true);
    await waitFor(() => expect(listAvailableModels).toHaveBeenCalled());

    expect(screen.getByTestId('arena-safety-badge').textContent).toContain(
      'Zero-Side-Effect Isolation · Tools Disabled · Session Untouched',
    );
    expect(screen.getByTestId('arena-run-btn').textContent).toContain('Run Comparison');

    fireEvent.click(screen.getByTestId('arena-run-btn'));
    await waitFor(() => expect(screen.getByTestId('arena-result-card-0')).toBeTruthy());

    expect(screen.getByTestId('arena-badge-fastest-0').textContent).toContain('Fastest');
    expect(screen.getByTestId('arena-badge-cheapest-0').textContent).toContain('Cheapest');
    expect(screen.getByTestId('arena-adopt-btn-0').textContent).toContain('Adopt');
    expect(screen.getByTestId('arena-metrics-1').textContent).toContain('Unpriced');
    // reduced-motion 下卡片动效收敛为 none
    expect(screen.getByTestId('arena-result-card-0').style.transition).toBe('none');

    // 静态源码护栏：禁止 transition: all 与硬编码十六进制色值
    const modalSource = readFileSync(
      resolve(__dirname, '../components/workbench/MultiModelArenaModal.tsx'),
      'utf-8',
    );
    expect(modalSource).not.toMatch(/transition\s*:\s*['"`]?all\b/i);
    expect(modalSource).not.toMatch(/['"`]#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})['"`]/i);
  });
});
