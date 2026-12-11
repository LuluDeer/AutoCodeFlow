/**
 * R6 / IA-SETTINGS：settings 页 AI 区块契约。
 * GET/POST /ai/config、/ai/providers 收紧为 ADMIN-only 后，非管理员只保留账号 Tab
 * （安全 + 本人的 API Keys）——AI Tab 不存在，不发任何 ADMIN-only 请求；
 * 管理员仍可进入 AI 配置并渲染表单。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import SettingsPage, { AI_NUMBER_FIELDS, isValidAiNumber } from '../pages/settings/index';
import { aiApi } from '../api/ai';
import { configApi } from '../api/config';
import { MemoryRouter } from 'react-router-dom';
import { useAuthStore } from '../store/auth';

// 隔离 api 层：settings 页会 import configApi/aiApi（其底层 client 会拉起 axios 拦截器）
vi.mock('../api/ai', () => ({
  aiApi: {
    getConfig: vi.fn(),
    saveConfig: vi.fn(),
    testConfig: vi.fn(),
    analyzeApp: vi.fn(),
    suggestSchedule: vi.fn(),
    // 推理质量轮：AI Tab 里新增了「模型接入与分配」卡片（ADMIN-only）
    listProviders: vi.fn().mockResolvedValue({
      providers: [],
      errors: [],
      routes: {
        analysis: { provider: '', model: '', maxTokens: '', timeoutMs: '' },
        agent: { provider: '', model: '', maxTokens: '', timeoutMs: '' },
        video: { provider: '', model: '', maxTokens: '', timeoutMs: '' },
      },
    }),
    saveProvider: vi.fn(),
    deleteProvider: vi.fn(),
    assignRoute: vi.fn(),
  },
}));
vi.mock('../api/config', () => ({
  configApi: {
    findAll: vi.fn().mockResolvedValue([]),
    getExecutorToken: vi.fn().mockResolvedValue({ hasToken: false, token: null }),
    generateExecutorToken: vi.fn(),
    upsert: vi.fn(),
    remove: vi.fn(),
    rollback: vi.fn(),
    getHistory: vi.fn().mockResolvedValue({ data: [] }),
  },
}));

// jsdom 缺失 antd 依赖的浏览器 API，先行补齐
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

const fakeAiConfig = {
  provider: 'disabled' as const,
  openaiModel: '',
  openaiBaseUrl: '',
  ollamaHost: '',
  ollamaModel: '',
  hasApiKey: false,
};

beforeEach(() => {
  vi.mocked(aiApi.getConfig).mockReset().mockResolvedValue(fakeAiConfig as never);
  vi.mocked(aiApi.listProviders).mockClear();
  useAuthStore.setState({ user: null });
});

afterEach(() => {
  cleanup();
});

function renderSettings() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** R12：AI 配置在「平台配置」组，默认「集成与计费」组不渲染该二级 Tab。 */
async function openPlatformGroup() {
  fireEvent.click(await screen.findByRole('radio', { name: '平台配置' }));
}

describe('settings 页 AI 配置区块（R6 ADMIN-only 降级）', () => {
  it('非管理员：只有账号 Tab，无 AI Tab，不发 ADMIN-only 请求', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'dev', role: 'user' } });
    renderSettings();
    expect(await screen.findByRole('tab', { name: /安全.*API Keys/ })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /AI 配置/ })).toBeNull();
    expect(screen.queryByRole('tab', { name: /系统配置/ })).toBeNull();
    expect(screen.queryByText('仅管理员可查看和配置 AI 分析')).toBeNull();
    expect(screen.queryByText('保存配置')).toBeNull();
    expect(screen.queryByText('AI 提供商')).toBeNull();
    expect(aiApi.getConfig).not.toHaveBeenCalled();
    expect(aiApi.listProviders).not.toHaveBeenCalled();
    expect(configApi.findAll).not.toHaveBeenCalled();
    expect(configApi.getExecutorToken).not.toHaveBeenCalled();
    expect(configApi.getHistory).not.toHaveBeenCalled();
    expect(configApi.rollback).not.toHaveBeenCalled();
  });

  it('管理员：正常发起 GET /ai/config 并渲染配置表单', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
    renderSettings();
    // 管理员首个 Tab 是执行器 Token，需切到 AI 配置
    await openPlatformGroup();
    fireEvent.click(screen.getByRole('tab', { name: /AI 配置/ }));
    await waitFor(() => expect(aiApi.getConfig).toHaveBeenCalled());
    expect(await screen.findByText('保存配置')).toBeTruthy();
  });

  // ── UI-15：AI 配置保存失败反馈断言（onError 补齐）──
  it('保存 AI 配置失败 → 错误 toast（UI-15 onError 补齐）', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
    vi.mocked(aiApi.saveConfig).mockRejectedValue(
      Object.assign(new Error('bad'), { response: { data: { message: 'AI 配置校验未通过' } } }),
    );
    renderSettings();
    await openPlatformGroup();
    fireEvent.click(screen.getByRole('tab', { name: /AI 配置/ }));
    await screen.findByText('保存配置');

    fireEvent.click(screen.getByText('保存配置'));
    await waitFor(() => expect(aiApi.saveConfig).toHaveBeenCalledTimes(1));
    // mutation onError 与 handleSave catch 双路 toast（同文案），holder 内两条 →
    // getAllByText 容忍多命中（notification-silences 先例）
    expect((await screen.findAllByText('AI 配置校验未通过')).length).toBeGreaterThanOrEqual(1);
  });
});

/**
 * P3-1（2026-10-26 审计）：AI 配置数值字段校验——此前「最大输出令牌数」填
 * "abc" 能保存成功，运行时 parseInt 失败静默回退默认值，管理员被误导。
 * 前端 isValidAiNumber 与后端 saveConfig 的 AI_CONFIG_NUMBER_INVALID 白名单
 * 同口径（范围逐字一致，见 AI_NUMBER_FIELDS）。
 */
describe('AI 数值字段校验 isValidAiNumber（P3-1）', () => {
  it('范围与后端白名单同口径：qwenMaxTokens 1~65536、qwenTimeoutMs 1~3600000', () => {
    expect(AI_NUMBER_FIELDS.qwenMaxTokens).toEqual({ min: 1, max: 65536 });
    expect(AI_NUMBER_FIELDS.qwenTimeoutMs).toEqual({ min: 1, max: 3600000 });
  });

  it('非空值必须是范围内整数：拒绝 abc / 12abc / 1e3 / 0 / -5 / 越界值', () => {
    const { min, max } = AI_NUMBER_FIELDS.qwenMaxTokens;
    for (const bad of ['abc', '12abc', '1e3', '0', '-5', '70000', 0, -5]) {
      expect(isValidAiNumber(bad, min, max)).toBe(false);
    }
    for (const good of ['1', '4096', '65536', 8192]) {
      expect(isValidAiNumber(good, min, max)).toBe(true);
    }
  });

  it('空值放行（= 清空恢复默认，后端按未配置走 env/默认回退）', () => {
    const { min, max } = AI_NUMBER_FIELDS.qwenMaxTokens;
    for (const empty of [undefined, null, '', '   ']) {
      expect(isValidAiNumber(empty, min, max)).toBe(true);
    }
  });
});
