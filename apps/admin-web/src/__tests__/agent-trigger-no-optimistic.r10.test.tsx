/**
 * task-42 / Round10-B：AgentTrigger 开关「不做乐观更新，等成功再改」。
 *
 * 缺陷（原实现）：onMutate 只把 `cronEnabled` 翻成新值，`source`/`cron` 文案仍读
 * 查询缓存里的旧值 ⇒ 在途窗口是「开关已动、来源仍是旧口径」的半新半旧态；失败时
 * onError 也只回滚 `cronEnabled` 一个字段（回滚集合与乐观集合不闭合）。
 *
 * 选择：不做乐观更新。`source`（中台配置 / 环境变量默认值）是服务端事实，写前无法
 * 诚实预判；去掉乐观层后失败无需任何回滚（整块保持服务端旧值），成功由 PUT 结果 +
 * invalidate 一次性更新整块，只剩一份真源。
 *
 * 反证：把 onMutate 的乐观 setCronEnabled(next) 加回来 ⇒ 第一条用例在「PUT 未返回前
 * 开关必须仍是旧值」处变红。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

const ENABLED_ENV = {
  cronEnabled: true,
  source: 'environment' as const,
  cron: '0 5 * * * *',
};
const DISABLED_DB = {
  cronEnabled: false,
  source: 'database' as const,
  cron: '0 5 * * * *',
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

const getSwitch = () => screen.getByTestId('agent-trigger-cron-switch');
const checkedOf = (el: HTMLElement) => el.getAttribute('aria-checked') === 'true';
const bodyText = () => document.body.textContent ?? '';

beforeEach(() => {
  vi.clearAllMocks();
  mockedClient.get.mockResolvedValue(ENABLED_ENV as never);
  mockedClient.put.mockResolvedValue({ ok: true, cronEnabled: false } as never);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('task-42-B AgentTrigger：失败不留半新半旧态', () => {
  it('PUT 未返回时整块仍是旧值（开关不先翻、来源/cron 文案不变）；失败后整块仍为旧值', async () => {
    let rejectPut: (err: unknown) => void = () => {};
    mockedClient.put.mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectPut = reject; }) as never,
    );

    renderSection();
    await waitFor(() => expect(checkedOf(getSwitch())).toBe(true));
    expect(bodyText()).toContain('环境变量默认值');

    fireEvent.click(getSwitch());
    await waitFor(() => expect(mockedClient.put).toHaveBeenCalledTimes(1));

    // 在途：不做乐观更新 ⇒ 整块仍与点击前一致（旧实现此处开关已翻成 false）
    expect(checkedOf(getSwitch())).toBe(true);
    expect(bodyText()).toContain('环境变量默认值');
    expect(bodyText()).toContain('0 5 * * * *');

    await act(async () => {
      rejectPut(new Error('写库失败'));
    });
    await waitFor(() => expect(mockedMessage.error).toHaveBeenCalled());

    // 失败后：所有相关字段都回到旧值（不只 cronEnabled）
    expect(checkedOf(getSwitch())).toBe(true);
    expect(bodyText()).toContain('环境变量默认值');
    expect(bodyText()).toContain('0 5 * * * *');
  });

  it('控制组：PUT 成功后新值生效（开关切换、来源刷新为中台配置、cron 保持服务端值）', async () => {
    mockedClient.get.mockReset().mockResolvedValueOnce(ENABLED_ENV as never).mockResolvedValue(DISABLED_DB as never);

    renderSection();
    await waitFor(() => expect(checkedOf(getSwitch())).toBe(true));

    fireEvent.click(getSwitch());

    await waitFor(() => expect(checkedOf(getSwitch())).toBe(false));
    await waitFor(() => expect(bodyText()).toContain('中台配置'));
    expect(bodyText()).toContain('0 5 * * * *');
  });
});
