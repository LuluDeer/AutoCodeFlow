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

  /**
   * P2-5（D 组报告）：GET /agent/trigger-config 500 时，来源/计划不能永远停在
   * 「读取中…」，Switch 也不能呈现为可操作的 OFF（否则一点就 PUT 未知配置）。
   *
   * 反证：旧实现没有 isError 分支 —— 错误后正文含「读取中…」且 Switch disabled=false，
   * 本用例会在第 2 个断言起变红。
   */
  it('GET 失败时来源/计划显示读取失败，Switch 禁用且不可写', async () => {
    mockedClient.get.mockRejectedValueOnce(new Error('500'));
    renderSection();

    await waitFor(() => expect(
      screen.getByText('定时巡检配置加载失败'),
    ).toBeTruthy());
    await waitFor(() => expect((getSwitch() as HTMLButtonElement).disabled).toBe(true));

    // 「未知」不能伪装成确定的「已关闭」：aria-checked 仍为 false，但必须 disabled。
    expect(checkedOf(getSwitch())).toBe(false);
    expect(document.body.textContent).not.toContain('读取中…');
    expect(document.body.textContent).toContain('读取失败，无法确定');

    fireEvent.click(getSwitch());
    expect(mockedClient.put).not.toHaveBeenCalled();
  });
});
