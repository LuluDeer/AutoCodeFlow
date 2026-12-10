/**
 * R282-D 回归（真机浏览器审计修复项）：
 *
 * ① 删除 AI provider 的二次确认必须走 **utils/modal**（App 上下文的主题化
 *    modal 实例）。此前 aiProviderColumns 直接 import antd 的静态 `Modal`：
 *    静态方法渲染在 React 树之外、不消费 ConfigProvider 的 theme——暗色主题
 *    下弹层是白底（R282 真机实测 rgb(255,255,255)，而主题化出口 rgb(26,30,47)）。
 *    本用例 spy 在 utils/modal 上：若有人改回静态 Modal，spy 不会被调用 ⇒ 红。
 *
 * ② 已保存密钥的编辑提示必须与后端语义一致：`***` = 保留，**空串 = 清除**
 *    （admin-api SaveAiProviderDto / ai.service.saveProvider 契约）。此前的
 *    文案「留空或填 *** 表示不修改已保存的密钥」会让用户以为清空输入框是
 *    无害的，实际保存后密钥被删除、该 provider 的三个用途一起回落「未配置」。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import AiProvidersSettings from '../pages/settings/AiProvidersSettings';
import { aiApi } from '../api/ai';
import { Modal as themedModal } from '../utils/modal';

vi.mock('../api/ai', () => ({
  aiApi: {
    listProviders: vi.fn(),
    saveProvider: vi.fn(),
    deleteProvider: vi.fn(),
    assignRoute: vi.fn(),
  },
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

// jsdom 缺 antd Table/Modal 依赖的浏览器 API（同 settings.ai-providers-branches 先例）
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

const provider = (id: string, label: string) => ({
  id,
  label,
  transport: 'openai' as const,
  baseUrl: 'https://api.example.test/v1',
  model: 'm-1',
  maxTokens: 4096,
  timeoutMs: 60000,
  supportsVideo: false,
  enabled: true,
  hasApiKey: true,
  legacy: false,
});

const viewOf = (providers: ReturnType<typeof provider>[]) => ({
  providers,
  errors: [],
  routes: {
    analysis: { provider: '', model: '', maxTokens: '', timeoutMs: '' },
    agent: { provider: '', model: '', maxTokens: '', timeoutMs: '' },
    video: { provider: '', model: '', maxTokens: '', timeoutMs: '' },
  },
});

const mockedAi = vi.mocked(aiApi, true);

beforeEach(() => {
  vi.clearAllMocks();
  mockedAi.listProviders.mockResolvedValue(viewOf([provider('p-1', '主端点')]) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function renderLoaded() {
  render(<AiProvidersSettings />);
  await waitFor(() => expect(screen.getAllByText('p-1').length).toBeGreaterThan(0));
}

describe('AI provider 删除确认的主题化出口', () => {
  it('点「删除」走 utils/modal.confirm（而不是 antd 静态 Modal）', async () => {
    const spy = vi.spyOn(themedModal, 'confirm');
    await renderLoaded();

    fireEvent.click(screen.getByRole('button', { name: /删\s*除/ }));

    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    const args = spy.mock.calls[0][0];
    expect(String(args.title)).toContain('p-1');
    expect(args.okButtonProps).toMatchObject({ danger: true });

    mockedAi.deleteProvider.mockResolvedValue(viewOf([]) as never);
    await act(async () => {
      await args.onOk?.();
    });
    expect(mockedAi.deleteProvider).toHaveBeenCalledWith('p-1');
  });
});

describe('已保存密钥的编辑提示与后端语义一致', () => {
  it('提示必须说明「清空 = 删除已保存密钥」，不得再宣称「留空 = 不修改」', async () => {
    await renderLoaded();

    fireEvent.click(screen.getByRole('button', { name: /编\s*辑/ }));
    await waitFor(() => expect(document.querySelector('.ant-form-item-extra')).toBeTruthy());

    const hint = document.querySelector('.ant-form-item-extra')?.textContent ?? '';
    expect(hint).toContain('清空');
    expect(hint).toContain('删除');
    expect(hint).not.toContain('留空');
  });
});
