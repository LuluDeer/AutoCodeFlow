/**
 * BIZCARD（单一流程）：自然语言提问仍并行触发规则草案预览（不渲染旧方案卡），
 * 草稿深链仍落回自己的工作台会话。HTTP 边界全 mock，不触网。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { setLanguage } from '../i18n';
import WorkbenchPage, { workbenchDraftPath } from '../pages/WorkbenchPage';
import { clearStagedWorkbenchAttachments } from '../components/workbench/WorkbenchComposer';
import { useAuthStore } from '../store/auth';
import {
  previewPlan,
  createWorkbenchChatSession,
  getWorkbenchSession,
  listWorkbenchSessions,
  type PreviewPlanResult,
} from '../api/workbench';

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

const SOP_ID = '44444444-4444-4444-8444-444444444444';

const okResult: PreviewPlanResult = {
  card: {
    title: 'weekly report',
    triggerText: 'every monday',
    capabilityHints: ['read projects'],
    acceptanceText: 'report contains blockers',
    budget: { maxTurns: 12 },
  },
  checks: [{ field: 'goal', status: 'ok', message: 'clear' }],
  eligible: true,
  cardHash: 'abcdef0123456789',
  policyGeneration: '0123456789abcdef',
};

function renderWorkbenchPage(initialEntries: string[] = ['/workbench']): void {
  render(
    <MemoryRouter initialEntries={initialEntries}>
      <Routes>
        <Route path="/workbench" element={<WorkbenchPage />} />
        <Route path="/sops" element={<div data-testid="bizcard-sops-landing" />} />
        <Route path="*" element={<div data-testid="bizcard-other-landing" />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/workbench');
  useAuthStore.setState({ user: { id: 42, username: 'alice', role: 'user' } });
  vi.mocked(previewPlan).mockReset().mockResolvedValue(okResult);
  vi.mocked(createWorkbenchChatSession).mockReset().mockResolvedValue({
    sessionId: '33333333-3333-4333-8333-333333333333',
    status: 'pending',
    kind: 'chat',
    initialStepPersisted: true,
  });
  vi.mocked(getWorkbenchSession).mockReset().mockResolvedValue({
    sessionId: '33333333-3333-4333-8333-333333333333',
    kind: 'chat', status: 'running', steps: [], toolCalls: [], approvalItems: [], artifacts: [],
  } as never);
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0 });
});

afterEach(async () => {
  cleanup();
  clearStagedWorkbenchAttachments();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/');
  await setLanguage('zh');
});

describe('BIZCARD：单一流程下的预览与深链', () => {
  it('默认 composer 提交后并行预览 + 启动会话，旧方案卡不再出现', async () => {
    renderWorkbenchPage();
    fireEvent.change(screen.getByTestId('workbench-composer-input'), {
      target: { value: '汇总昨日订单异常' },
    });
    fireEvent.click(screen.getByTestId('workbench-send'));

    await waitFor(() => expect(previewPlan).toHaveBeenCalledWith(
      expect.objectContaining({ goal: '汇总昨日订单异常', cadence: 'once' }),
    ));
    await waitFor(() => expect(createWorkbenchChatSession).toHaveBeenCalled());
    expect(screen.queryByTestId('bizcard-plan-card')).toBeNull();
    expect(screen.queryByTestId('workbench-legacy-toggle')).toBeNull();
    expect(screen.getByTestId('workbench-center-timeline')).toBeTruthy();
  });

  it('闸门未通过时不伪造成功，也不展示旧版确认区', async () => {
    vi.mocked(previewPlan).mockResolvedValue({ ...okResult, eligible: false });
    renderWorkbenchPage();
    fireEvent.change(screen.getByTestId('workbench-composer-input'), {
      target: { value: '尝试未白名单能力' },
    });
    fireEvent.click(screen.getByTestId('workbench-send'));

    await waitFor(() => expect(previewPlan).toHaveBeenCalledWith(
      expect.objectContaining({ goal: '尝试未白名单能力' }),
    ));
    expect(screen.queryByTestId('workbench-commit-success')).toBeNull();
    expect(screen.queryByText('去 SOP 页审阅')).toBeNull();
    await waitFor(() => expect(createWorkbenchChatSession).toHaveBeenCalled());
  });

  it('转换后的草稿深链指向自己的工作台会话，不落 /sops', async () => {
    const path = workbenchDraftPath('33333333-3333-4333-8333-333333333333', SOP_ID);
    expect(path).toContain('session=33333333-3333-4333-8333-333333333333');
    expect(path).toContain(`draft=${SOP_ID}`);
    expect(path).not.toContain('/sops');

    renderWorkbenchPage([path]);
    expect(await screen.findByTestId('workbench-page')).toBeTruthy();
    expect(screen.getByTestId('workbench-shell')).toBeTruthy();
    expect(screen.queryByTestId('bizcard-sops-landing')).toBeNull();
  });
});
