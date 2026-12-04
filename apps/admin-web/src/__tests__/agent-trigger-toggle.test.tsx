/**
 * 「定时环境巡检」开关的交互回归：
 * ① 首屏开关状态与 GET /agent/trigger-config 一致；
 * ② 点击后发出 PUT /agent/trigger-config，载荷只带 cronEnabled；
 * ③ PUT 失败时开关回滚到点击前状态，并弹出错误提示。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AgentTriggerSection } from '../pages/settings';
import { client } from '../api/client';
import { message } from '../utils/toast';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
  getApiBaseUrl: vi.fn(() => '/api'),
  setApiEnvironment: vi.fn(),
  getApiEnvironment: vi.fn(() => false),
  getAvailableEnvironments: vi.fn(() => ({ internal: '/api', external: null })),
  markToastedByClient: vi.fn((value: unknown) => value),
}));

vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const ENABLED_CONFIG = {
  cronEnabled: true,
  source: 'database' as const,
  cron: '0 5 * * * *',
};

const DISABLED_CONFIG = {
  ...ENABLED_CONFIG,
  cronEnabled: false,
};

const mockedClient = vi.mocked(client, true);
const mockedMessage = vi.mocked(message, true);

function renderSection() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AgentTriggerSection />
    </QueryClientProvider>,
  );
}

function getSwitch(): HTMLElement {
  return screen.getByTestId('agent-trigger-cron-switch');
}

function checkedOf(el: HTMLElement): boolean {
  return el.getAttribute('aria-checked') === 'true';
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedClient.get.mockResolvedValue(ENABLED_CONFIG as never);
  mockedClient.put.mockResolvedValue({ ok: true, cronEnabled: false } as never);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Agent 触发器 / 定时环境巡检开关', () => {
  it('首屏读取后 Switch 状态与接口返回一致', async () => {
    renderSection();

    await waitFor(() => expect(
      mockedClient.get.mock.calls.some(([url]) => url === '/agent/trigger-config'),
    ).toBe(true));
    await waitFor(() => expect(checkedOf(getSwitch())).toBe(true));
  });

  it('点击 Switch 调用 PUT，且只发送 cronEnabled 载荷', async () => {
    mockedClient.get.mockResolvedValueOnce(ENABLED_CONFIG as never).mockResolvedValue(DISABLED_CONFIG as never);
    renderSection();
    await waitFor(() => expect(checkedOf(getSwitch())).toBe(true));

    fireEvent.click(getSwitch());

    await waitFor(() => {
      expect(mockedClient.put).toHaveBeenCalledWith('/agent/trigger-config', { cronEnabled: false });
    });
    await waitFor(() => expect(checkedOf(getSwitch())).toBe(false));
  });

  it('PUT 失败时 Switch 回滚并提示错误', async () => {
    mockedClient.put.mockRejectedValueOnce(new Error('写库失败'));
    renderSection();
    await waitFor(() => expect(checkedOf(getSwitch())).toBe(true));

    fireEvent.click(getSwitch());

    await waitFor(() => expect(mockedMessage.error).toHaveBeenCalled());
    expect(checkedOf(getSwitch())).toBe(true);
  });
});
