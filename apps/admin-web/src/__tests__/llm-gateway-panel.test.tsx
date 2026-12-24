/**
 * W4-1：LLM 网关管理面板组件级测试（第 2 级：内存替身，不触网）。
 *
 * 隔离 api 层：mock 仓内统一 client（与 notification-settings.test.tsx 先例一致），
 * 保持真实 api 模块调用链；断言 client.get / put / delete 的路径与载荷。
 *
 * 覆盖：
 *  · 挂载读取别名 / 策略 / 台账并回显；
 *  · 保存别名载荷携带三个稳定别名的目标；
 *  · 策略行与台账状态标签渲染；读取失败不抛未捕获拒绝。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import LlmGatewayPanel from '../pages/settings/llm-gateway/LlmGatewayPanel';
import gatewayZh from '../locales/groups/llmGateway.zh';
import { client } from '../api/client';
import type {
  GatewayLogPage,
  GatewayPolicyView,
} from '../pages/settings/llm-gateway/types';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const ALIASES = {
  fast: { providerId: 'openai', model: 'gpt-4o-mini' },
};

const POLICIES: GatewayPolicyView[] = [
  {
    apiKeyId: 7,
    name: 'ci-key',
    keyPrefix: 'acf_abcd',
    scope: 'trigger',
    allowedModels: ['gpt-4o-mini'],
    requestsPerMinute: 30,
    maxConcurrentRequests: 5,
    enabled: true,
    expiresAt: null,
  },
];

const CAPABILITIES = {
  'openai/gpt-4o-mini': { contextWindow: 32_000, visionSupported: false },
};

const LOGS: GatewayLogPage = {
  rows: [
    {
      id: 'l1',
      apiKeyId: 7,
      modelRequested: 'fast',
      modelResolved: 'gpt-4o-mini',
      status: 'ok',
      promptTokens: 12,
      completionTokens: 8,
      latencyMs: 40,
      errorCode: null,
      createdAt: '2026-12-24T01:00:00.000Z',
    },
  ],
  total: 1,
};

const KEY_ROWS = [
  {
    id: 7,
    name: 'ci-key',
    keyPrefix: 'acf_abcd',
    scope: 'trigger',
    principalKind: 'user' as const,
    agentRef: null,
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    createdAt: '2026-12-24T01:00:00.000Z',
  },
];

function fixtureFor(url: string): unknown {
  if (url.includes('/aliases')) return ALIASES;
  if (url.includes('/capabilities')) return CAPABILITIES;
  if (url.includes('/policies')) return POLICIES;
  if (url.includes('/logs')) return LOGS;
  if (url.includes('/api-keys')) return KEY_ROWS;
  return [];
}

beforeEach(() => {
  cleanup();
  vi.mocked(client.get).mockReset().mockImplementation((url: string) => {
    return Promise.resolve(fixtureFor(url) as never);
  });
  vi.mocked(client.put).mockReset().mockResolvedValue({} as never);
  vi.mocked(client.delete).mockReset().mockResolvedValue({} as never);
  vi.mocked(client.post).mockReset();
  i18n.addResourceBundle('zh', 'translation', gatewayZh, true, true);
  i18n.changeLanguage('zh');
});

afterEach(() => {
  cleanup();
});

describe('LlmGatewayPanel', () => {
  it('挂载时拉取别名，别名目标回显', async () => {
    render(<LlmGatewayPanel />);
    await waitFor(() =>
      expect(client.get).toHaveBeenCalledWith('/ai/llm-gateway/aliases'),
    );
    const providerInput = document.querySelector('input');
    expect((providerInput as HTMLInputElement).value).toBe('openai');
  });

  it('保存别名：载荷携带别名目标', async () => {
    render(<LlmGatewayPanel />);
    await waitFor(() =>
      expect(client.get).toHaveBeenCalledWith('/ai/llm-gateway/aliases'),
    );

    await waitFor(() =>
      expect((document.querySelector('input') as HTMLInputElement).value).toBe(
        'openai',
      ),
    );
    const saveLabel = await screen.findByText('保存别名映射');
    const saveButton = saveLabel.closest('button') as HTMLElement;
    fireEvent.click(saveButton);

    await waitFor(() => expect(client.put).toHaveBeenCalledTimes(1));
    const [url, body] = vi.mocked(client.put).mock.calls[0];
    expect(url).toBe('/ai/llm-gateway/aliases');
    expect(body).toMatchObject({
      aliases: { fast: { providerId: 'openai', model: 'gpt-4o-mini' } },
    });
  });

  it('策略 Tab 渲染 Key 策略行', async () => {
    render(<LlmGatewayPanel />);
    fireEvent.click(await screen.findByText('Key 策略'));
    await waitFor(() =>
      expect(client.get).toHaveBeenCalledWith('/ai/llm-gateway/policies'),
    );
    expect(await screen.findByText('ci-key')).toBeTruthy();
  });

  it('能力 Tab 拉取能力表并回显', async () => {
    render(<LlmGatewayPanel />);
    fireEvent.click(await screen.findByText('模型能力'));
    await waitFor(() =>
      expect(client.get).toHaveBeenCalledWith('/ai/llm-gateway/capabilities'),
    );
    const providerInput = document.querySelector(
      "input[placeholder='提供方标识']",
    ) as HTMLInputElement;
    expect(providerInput.value).toBe('openai');
    const modelInput = document.querySelector(
      "input[placeholder='模型名']",
    ) as HTMLInputElement;
    expect(modelInput.value).toBe('gpt-4o-mini');
  });

  it('台账 Tab 渲染状态标签与 tokens', async () => {
    render(<LlmGatewayPanel />);
    fireEvent.click(await screen.findByText('调用台账'));
    await waitFor(() =>
      expect(
        vi
          .mocked(client.get)
          .mock.calls.some(([url]) => String(url).startsWith('/ai/llm-gateway/logs?')),
      ).toBe(true),
    );
    expect(await screen.findByText('成功')).toBeTruthy();
    expect(screen.getByText('12+8')).toBeTruthy();
  });

  it('读取失败不抛未捕获拒绝，面板仍可渲染', async () => {
    vi.mocked(client.get).mockRejectedValue(new Error('500'));
    render(<LlmGatewayPanel />);
    await waitFor(() => expect(client.get).toHaveBeenCalled());
    expect(screen.getByText('LLM 网关')).toBeTruthy();
  });
});
