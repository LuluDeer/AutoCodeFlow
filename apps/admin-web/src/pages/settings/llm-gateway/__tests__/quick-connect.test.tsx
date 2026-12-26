/**
 * Wave 42 GW-1：Quick Connect 抽屉 + 协议能力 chips 组件测试（内存替身，不触网）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../../i18n';
import gatewayZh from '../../../../locales/groups/llmGateway.zh';
import { client } from '../../../../api/client';
import { copyText } from '../../../../utils/clipboard';
import LlmGatewayPanel from '../LlmGatewayPanel';
import QuickConnectDrawer, {
  buildGatewayBaseUrl,
  buildQuickConnectSnippets,
} from '../QuickConnectDrawer';

vi.mock('../../../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));
vi.mock('../../../../utils/clipboard', () => ({
  copyText: vi.fn().mockResolvedValue(true),
}));
vi.mock('../../../../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn() },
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

function fixtureFor(url: string): unknown {
  if (url.includes('/aliases')) return ALIASES;
  if (url.includes('/capabilities')) {
    return { 'openai/gpt-4o-mini': { contextWindow: 32000, visionSupported: true } };
  }
  if (url.includes('/policies')) return [];
  if (url.includes('/logs')) return { rows: [], total: 0 };
  return [];
}

beforeEach(() => {
  cleanup();
  vi.mocked(client.get).mockReset().mockImplementation((url: string) => {
    return Promise.resolve(fixtureFor(url) as never);
  });
  vi.mocked(copyText).mockReset().mockResolvedValue(true);
  i18n.addResourceBundle('zh', 'translation', gatewayZh, true, true);
  i18n.changeLanguage('zh');
});

afterEach(() => {
  cleanup();
});

describe('buildGatewayBaseUrl / buildQuickConnectSnippets', () => {
  it('Base URL 归一为当前 origin + /api/v1（去尾斜杠）', () => {
    expect(buildGatewayBaseUrl('https://office.example.com/')).toBe(
      'https://office.example.com/api/v1',
    );
    expect(buildGatewayBaseUrl('http://localhost:5173')).toBe(
      'http://localhost:5173/api/v1',
    );
  });

  it('四类片段都指向网关地址、模型别名与占位 Key', () => {
    const baseUrl = 'https://office.example.com/api/v1';
    const snippets = buildQuickConnectSnippets({
      baseUrl,
      model: 'fast',
      aliases: ['fast', 'balanced', 'reasoning'],
    });
    expect(snippets.node).toContain(`baseURL: "${baseUrl}"`);
    expect(snippets.node).toContain('model: "fast"');
    expect(snippets.node).toContain('chat.completions.create');
    expect(snippets.python).toContain(`base_url="${baseUrl}"`);
    expect(snippets.python).toContain('model="fast"');
    expect(snippets.curl).toContain(`${baseUrl}/chat/completions`);
    expect(snippets.curl).toContain(`${baseUrl}/embeddings`);
    expect(snippets.curl).toContain('"model": "fast"');
    expect(snippets.cli).toContain(`export OPENAI_BASE_URL="${baseUrl}"`);
    expect(snippets.cli).toContain('export OPENAI_API_KEY=');
    expect(snippets.cli).toContain('export OPENAI_MODEL="fast"');
    for (const code of Object.values(snippets)) {
      expect(code).toContain('acf_your_gateway_key');
    }
  });
});

describe('QuickConnectDrawer', () => {
  it('打开时展示 Base URL、别名目标与可复制片段', async () => {
    render(<QuickConnectDrawer open onClose={() => {}} />);
    await waitFor(() =>
      expect(client.get).toHaveBeenCalledWith('/ai/llm-gateway/aliases'),
    );
    const baseUrl = `${window.location.origin}/api/v1`;
    expect(await screen.findByText(baseUrl)).toBeTruthy();
    expect(await screen.findByText('fast → openai/gpt-4o-mini')).toBeTruthy();
    expect(screen.getByText('OpenAI Node SDK')).toBeTruthy();
    expect(screen.getByText('编码 CLI / IDE 环境变量')).toBeTruthy();

    const copyButtons = screen.getAllByTestId('quick-connect-copy');
    expect(copyButtons.length).toBeGreaterThanOrEqual(4);
    fireEvent.click(copyButtons[0]);
    await waitFor(() => expect(copyText).toHaveBeenCalled());
    const copied = vi.mocked(copyText).mock.calls[0][0];
    expect(copied).toContain(`baseURL: "${baseUrl}"`);
  });

  it('面板头部「快速接入」按钮打开抽屉', async () => {
    render(<LlmGatewayPanel />);
    const trigger = await screen.findByTestId('llm-gateway-quick-connect');
    fireEvent.click(trigger);
    expect(await screen.findByText('OpenAI Python SDK')).toBeTruthy();
    await waitFor(() =>
      expect(
        vi
          .mocked(client.get)
          .mock.calls.filter(([url]) => url === '/ai/llm-gateway/aliases')
          .length,
      ).toBeGreaterThanOrEqual(2),
    );
  });
});

describe('CapabilitiesCard 协议能力 chips', () => {
  it('模型能力 Tab 展示 tools / embeddings / vision / streaming chips', async () => {
    render(<LlmGatewayPanel />);
    fireEvent.click(await screen.findByText('模型能力'));
    expect(await screen.findByText('工具调用')).toBeTruthy();
    expect(screen.getByText('向量 Embeddings')).toBeTruthy();
    expect(screen.getByText('视觉 Vision')).toBeTruthy();
    expect(screen.getByText('流式 Streaming')).toBeTruthy();
  });
});