/**
 * 假成功回归：URL 带 ?draft= 只是寻址参数，不是「草稿已建成」的证据。
 * 组件级（内存替身）：无真实 convert/session/SOP 读面 ⇒ 状态暂不可确认 + 重试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { setLanguage } from '../i18n';
import WorkbenchPage from '../pages/WorkbenchPage';
import { useAuthStore } from '../store/auth';
import { sopsApi } from '../api/sops';

vi.mock('../api/workbench', () => ({
  previewPlan: vi.fn(),
  commitPlan: vi.fn(),
  createWorkbenchSession: vi.fn(),
  getWorkbenchSession: vi.fn(),
  listWorkbenchSessions: vi.fn(),
  convertSessionToSop: vi.fn(),
  createWorkbenchChatSession: vi.fn(),
  postWorkbenchMessage: vi.fn(),
  cancelWorkbenchSession: vi.fn(),
  decideWorkbenchApproval: vi.fn(),
}));
vi.mock('../api/sops', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sops')>();
  return { ...actual, sopsApi: { ...actual.sopsApi, get: vi.fn() } };
});

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const SOP_ID = 'sop-url-only';

function renderDraftDeepLink(): void {
  render(
    <MemoryRouter initialEntries={[`/workbench?session=s1&draft=${SOP_ID}`]}>
      <Routes>
        <Route path="/workbench" element={<WorkbenchPage />} />
        <Route path="*" element={<div data-testid="other-landing" />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
  window.sessionStorage.clear();
  useAuthStore.setState({ user: { id: 42, username: 'alice', role: 'user' } });
  const wb = await import('../api/workbench');
  vi.mocked(wb.listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0 });
  vi.mocked(wb.getWorkbenchSession).mockReset().mockResolvedValue({
    sessionId: 's1', kind: 'sop_authoring', status: 'running',
    stepCount: 0, steps: [], toolCallCount: 0, toolCalls: [],
    approvals: {}, approvalItems: [], artifacts: [],
  } as never);
  vi.mocked(sopsApi.get).mockReset();
});

afterEach(async () => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  await setLanguage('zh');
});

describe('草稿状态真实化：?draft= 不是成功证据', () => {
  it('URL 有 draft 但 SOP 状态读不到 ⇒ 不显示成功，给重试按钮', async () => {
    vi.mocked(sopsApi.get).mockRejectedValue(new Error('503'));
    renderDraftDeepLink();

    const state = await screen.findByTestId('bizcard-draft-state');
    expect(state.textContent).toContain('状态暂不可确认');
    expect(state.textContent).not.toContain('草稿已生成');
    expect(screen.queryByTestId('bizcard-draft-retry')).toBeTruthy();
    // 没有真实状态时不得出现「草稿已生成」的绿色时间线步骤
    expect(state.textContent).not.toContain('等待主管批准发布');
    await waitFor(() => expect(sopsApi.get).toHaveBeenCalledWith(SOP_ID));
  });

  it('重试按钮真的重新读取状态，读到真实 draft 才显示真实状态与时间戳', async () => {
    vi.mocked(sopsApi.get).mockRejectedValueOnce(new Error('503'))
      .mockResolvedValueOnce({ status: 'draft', updatedAt: '2026-01-02T03:04:05.000Z' } as never);
    renderDraftDeepLink();

    const retry = await screen.findByTestId('bizcard-draft-retry');
    expect(screen.getByTestId('bizcard-draft-state').textContent).toContain('状态暂不可确认');
    fireEvent.click(retry);
    await waitFor(() => expect(sopsApi.get).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('bizcard-draft-state').textContent)
      .toContain('草稿已生成'));
    expect(screen.getByTestId('bizcard-draft-timestamp').textContent).toContain('2026');
    expect(screen.queryByTestId('bizcard-draft-retry')).toBeNull();
  });
});
