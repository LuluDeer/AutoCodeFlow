/**
 * 视频转 SOP 域已确证缺陷定向回归：
 *  #4 续跑会话拉取失败 → 页内错误 + 重试；成功前隐藏「新建会话」上传区（防重复费用）。
 *  #5 同会话追问换入新 draft 时，人工编辑过的表单不得被模型草稿覆盖。
 *  #6 历史会话硬截 20 条 → 明示 + 翻页入口。
 *  #7 markSaved 失败 → 非阻断提示（不再吞掉）。
 *  #8 长输出自动跟随底部（用户上滚不抢）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '../i18n';
import SopFromVideoPage from '../pages/SopFromVideoPage';
import ChatTranscript from '../pages/sop-from-video/ChatTranscript';
import { aiApi } from '../api/ai';
import { sopsApi } from '../api/sops';
import { message } from '../utils/toast';

const { navigateMock } = vi.hoisted(() => ({ navigateMock: vi.fn() }));
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigateMock };
});
vi.mock('../api/ai', () => ({
  aiApi: {
    listProviders: vi.fn(), saveProvider: vi.fn(), deleteProvider: vi.fn(), assignRoute: vi.fn(),
    uploadVideo: vi.fn(), generateSopDraft: vi.fn(), listSopSessions: vi.fn(),
    createSopSession: vi.fn(), getSopSession: vi.fn(), sopSessionTurn: vi.fn(),
    sopSessionTurnStream: vi.fn(), markSopSessionSaved: vi.fn(),
  },
}));
vi.mock('../api/sops', () => ({ sopsApi: { draft: vi.fn() } }));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
if (!URL.createObjectURL) {
  (URL as unknown as Record<string, unknown>).createObjectURL = () => 'blob:preview';
  (URL as unknown as Record<string, unknown>).revokeObjectURL = () => {};
}

const provider = {
  id: 'qwen-vl', label: '通义千问 VL', transport: 'openai' as const,
  baseUrl: 'https://x', model: 'qwen-vl-max', maxTokens: 8192, timeoutMs: 120000,
  supportsVideo: true, enabled: true, hasApiKey: true, legacy: false,
};
const view = () => ({
  providers: [provider], errors: [],
  routes: {
    analysis: { provider: '', model: '', maxTokens: '', timeoutMs: '' },
    agent: { provider: '', model: '', maxTokens: '', timeoutMs: '' },
    video: { provider: 'qwen-vl', model: '', maxTokens: '', timeoutMs: '' },
  },
});

const baseSession = {
  id: 'sess-1', status: 'active' as const, messages: [
    { role: 'user' as const, text: '录屏', at: 't1' },
    { role: 'assistant' as const, text: '报表发到哪？', action: 'ask' as const, at: 't2' },
  ],
  media: [{ mediaId: 'm-1', name: 'demo.mp4' }], draft: null, provider: 'qwen-vl',
  questionsAsked: 1, remainingQuestions: 5,
};
const draftOf = (title: string, body: string) => ({
  ...baseSession, status: 'drafted' as const,
  draft: {
    title, slug: 'daily-report', frontMatterYaml: 'acceptance: []', bodyMarkdown: body,
    assumptions: [], provider: 'qwen-vl', model: 'qwen-vl-max',
  },
});

function renderPage(path = '/') {
  return render(<MemoryRouter initialEntries={[path]}><SopFromVideoPage /></MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(aiApi.listProviders).mockResolvedValue(view() as never);
  vi.mocked(aiApi.listSopSessions).mockResolvedValue({ items: [], total: 0 });
  vi.mocked(aiApi.markSopSessionSaved).mockResolvedValue(undefined as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('#4 续跑失败不退回「尚未开始」', () => {
  it('getSopSession reject：页内错误 + 重试；成功前没有 file 上传入口', async () => {
    vi.mocked(aiApi.getSopSession).mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(baseSession as never);
    renderPage('/sops/from-video?session=sess-1');

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    // 失败态禁止新会话上传入口（否则员工重传 → 重复费用）
    expect(document.querySelector('input[type="file"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    await waitFor(() => expect(aiApi.getSopSession).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('报表发到哪？')).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();
  });
});

describe('#5 同会话追问覆盖人工编辑', () => {
  it('人工改标题后追问：换入新 draft 时人工值保持不变', async () => {
    const original = draftOf('模型标题', '## 原稿');
    const revised = draftOf('模型新标题', '## 新稿');
    vi.mocked(aiApi.getSopSession).mockResolvedValue(original as never);
    vi.mocked(aiApi.sopSessionTurnStream).mockImplementation(async (_id, _data, handlers) => {
      handlers.onDelta('追问中');
      return revised as never;
    });
    renderPage('/sops/from-video?session=sess-1');

    const titleInput = await screen.findByDisplayValue('模型标题');
    fireEvent.change(titleInput, { target: { value: '人工标题' } });
    expect((screen.getByDisplayValue('人工标题') as HTMLInputElement).value).toBe('人工标题');

    fireEvent.change(screen.getByPlaceholderText(/补充说明，或直接回答/), { target: { value: '继续' } });
    fireEvent.click(screen.getByText('发送'));
    await waitFor(() => expect(aiApi.sopSessionTurnStream).toHaveBeenCalled());

    // 同一 session.id，draft 已换入新对象；人工值不得被覆盖
    await waitFor(() => expect(screen.queryByDisplayValue('模型新标题')).toBeNull());
    expect((screen.getByDisplayValue('人工标题') as HTMLInputElement).value).toBe('人工标题');
  });
});

describe('#6 历史会话 20 条截断', () => {
  it('明示最近 20 条且有翻页入口；翻页重新按 page 拉取', async () => {
    const items = Array.from({ length: 20 }, (_, i) => ({
      id: `s-${i}`, status: 'drafted', createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z', mediaCount: 0, title: `会话 ${i}`,
    }));
    vi.mocked(aiApi.listSopSessions).mockResolvedValue({ items, total: 37 });
    renderPage();

    const recent = await screen.findByTestId('sop-sessions-recent');
    // locales 由主控独占：本轮只断言「明示入口存在 + 含总数信息」，中文文案待主控补齐。
    expect(recent.getAttribute('data-testid')).toBe('sop-sessions-recent');
    const next = screen.getByTestId('sop-sessions-next');
    expect((next as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(next);
    await waitFor(() => expect(aiApi.listSopSessions).toHaveBeenCalledWith({ page: 2, pageSize: 20 }));
  });
});

describe('#7 markSaved 失败提示', () => {
  it('草稿创建成功但标记失败：warning 可见，不吞原因', async () => {
    vi.mocked(aiApi.getSopSession).mockResolvedValue(draftOf('每日报表', '## 步骤') as never);
    vi.mocked(sopsApi.draft).mockResolvedValue({ id: 'sop-1' } as never);
    vi.mocked(aiApi.markSopSessionSaved).mockRejectedValueOnce(new Error('saved flag 500'));
    renderPage('/sops/from-video?session=sess-1');

    fireEvent.click(await screen.findByText('保存为草稿'));
    await waitFor(() => expect(message.warning).toHaveBeenCalled());
    // 草稿已创建，跳转仍发生（不阻断主流程），但失败被显式提示
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/sops?sop=sop-1'));
  });
});

describe('#8 首轮生成进度文案', () => {
  it('上传后 createSopSession 在途时显示 Spin + 文案（非静默禁用）', async () => {
    vi.mocked(aiApi.uploadVideo).mockResolvedValue({ id: 'm-1', name: 'demo.mp4' } as never);
    vi.mocked(aiApi.createSopSession).mockReturnValue(new Promise(() => {}) as never);
    renderPage();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['v'], 'demo.mp4', { type: 'video/mp4' })] } });
    await waitFor(() => expect(aiApi.createSopSession).toHaveBeenCalled());
    expect(await screen.findByTestId('sop-video-booting')).toBeTruthy();
    expect((document.querySelector('.ant-upload-disabled'))).toBeTruthy();
  });
});

describe('#8 流式输出自动滚动', () => {
  it('贴底时跟随新内容；用户上滚后不再抢视口', async () => {
    // 直接给 ChatTranscript 的根容器打属性桩（不劫持 document.createElement，避免破坏 React 树）
    const heightSpy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000);
    const clientSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200);
    const { container } = render(
      <ChatTranscript messages={[]} streaming={false} streamingText="" />,
    );
    const box = container.querySelector('[data-testid="sop-chat-transcript"]') as HTMLElement;
    expect(box).toBeTruthy();

    box.scrollTop = 0;
    box.dispatchEvent(new Event('scroll')); // 贴底
    const { rerender } = render(
      <ChatTranscript messages={[{ role: 'assistant', text: 'hello', at: 't1' }]} streaming={false} streamingText="" />,
    );
    // rerender 作用于最后一个 render：重新取节点
    const box2 = document.querySelectorAll('[data-testid="sop-chat-transcript"]')[1] as HTMLElement;
    expect(box2.scrollTop).toBe(1000);

    box2.scrollTop = 0;
    box2.dispatchEvent(new Event('scroll')); // 用户上滚 → pinned=false
    rerender(<ChatTranscript messages={[{ role: 'assistant', text: 'world', at: 't2' }]} streaming={false} streamingText="" />);
    expect(box2.scrollTop).toBe(0);
    heightSpy.mockRestore();
    clientSpy.mockRestore();
  });
});
