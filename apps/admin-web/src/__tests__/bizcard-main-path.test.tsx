/**
 * BIZCARD：两个业务主路径断点的组件级回归（单测 / 内存替身级）。
 * ① 默认 composer 提问后同页直接出方案卡；② 转换后草稿发布进度可读、深链不死。
 * HTTP 边界全 mock；不触网、不跑全量构建。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { setLanguage } from '../i18n';
import WorkbenchPage from '../pages/WorkbenchPage';
import { clearStagedWorkbenchAttachments } from '../components/workbench/WorkbenchComposer';
import { useAuthStore } from '../store/auth';
import {
  previewPlan,
  commitPlan,
  createWorkbenchSession,
  getWorkbenchSession,
  listWorkbenchSessions,
  convertSessionToSop,
  createWorkbenchChatSession,
  postWorkbenchMessage,
  cancelWorkbenchSession,
  decideWorkbenchApproval,
  type CommitResult,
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
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const SESSION_ID = '33333333-3333-4333-8333-333333333333';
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

const commitOk: CommitResult = {
  sopId: '11111111-1111-4111-8111-111111111111',
  slug: 'workbench-abcdef01',
  status: 'draft',
  approvalStatus: 'submitted',
};

const detail = {
  sessionId: SESSION_ID,
  kind: 'sop_authoring',
  status: 'running',
  stepCount: 1,
  steps: [{ seq: 1, role: 'assistant', contentPreview: 'draft step' }],
  toolCallCount: 0,
  toolCalls: [],
  approvals: {},
  approvalItems: [],
  artifacts: [],
};

function buttonByText(label: string): HTMLButtonElement {
  return screen.getAllByText(label)[0].closest('button') as HTMLButtonElement;
}

function renderWorkbenchPage(): void {
  render(
    <MemoryRouter initialEntries={['/workbench']}>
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
  vi.mocked(commitPlan).mockReset().mockResolvedValue(commitOk);
  vi.mocked(createWorkbenchSession).mockReset().mockResolvedValue({
    sessionId: SESSION_ID,
    status: 'pending',
  });
  vi.mocked(getWorkbenchSession).mockReset().mockResolvedValue(detail as never);
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0 });
  vi.mocked(convertSessionToSop).mockReset().mockResolvedValue({
    slug: 'weekly-report-sop',
    sopId: SOP_ID,
    status: 'draft',
    published: false,
    deeplink: `/sops?sop=${SOP_ID}`,
  });
  vi.mocked(createWorkbenchChatSession).mockReset().mockResolvedValue({
    sessionId: SESSION_ID,
    status: 'pending',
    kind: 'chat',
    initialStepPersisted: true,
  });
  vi.mocked(postWorkbenchMessage).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(cancelWorkbenchSession).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(decideWorkbenchApproval).mockReset().mockResolvedValue({ ok: true });
});

afterEach(async () => {
  cleanup();
  clearStagedWorkbenchAttachments();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/');
  await setLanguage('zh');
});

describe('BIZCARD：提问即出卡 + 草稿发布进度', () => {
  it('默认 composer 提交后同页出方案卡：标题 / cardHash / eligible / 规则草案标注', async () => {
    renderWorkbenchPage();
    // 默认 composer（非折叠高级模式）输入一句话后发送。
    fireEvent.change(screen.getByTestId('workbench-composer-input'), {
      target: { value: '汇总昨日订单异常' },
    });
    fireEvent.click(screen.getByTestId('workbench-send'));

    const card = await screen.findByTestId('bizcard-plan-card');
    expect(card).toBeTruthy();
    expect(screen.getByTestId('bizcard-title').textContent).toContain('weekly report');
    expect(screen.getByTestId('bizcard-hash').textContent).toContain('abcdef0123456789');
    expect(screen.getByTestId('bizcard-eligible').textContent).toContain('闸门通过');
    const notice = screen.getByTestId('bizcard-rule-notice').textContent ?? '';
    expect(notice).toContain('规则草案');
    expect(notice).toContain('仅供参考');
    expect(notice).toContain('不自动落库');
    // 前端无 useAi 开关：绝不显示虚构的「AI 增强」。
    expect(screen.queryByText('AI 增强')).toBeNull();

    await waitFor(() => expect(previewPlan).toHaveBeenCalledWith(
      expect.objectContaining({ goal: '汇总昨日订单异常', cadence: 'once' }),
    ));
    await waitFor(() => expect(createWorkbenchChatSession).toHaveBeenCalled());
  });

  it('闸门未通过时如实标注，不伪造成功', async () => {
    vi.mocked(previewPlan).mockReset().mockResolvedValue({
      ...okResult,
      eligible: false,
      cardHash: 'deadbeef01234567',
      checks: [{ field: 'capabilityId', status: 'fail', message: 'not whitelisted' }],
    });
    renderWorkbenchPage();
    fireEvent.change(screen.getByTestId('workbench-composer-input'), {
      target: { value: '尝试未白名单能力' },
    });
    fireEvent.click(screen.getByTestId('workbench-send'));

    await screen.findByTestId('bizcard-plan-card');
    expect(screen.getByTestId('bizcard-eligible').textContent).toContain('存在未通过项');
    expect(screen.getByTestId('bizcard-failed-check').textContent).toContain('not whitelisted');
    expect(screen.getByTestId('bizcard-hash').textContent).toContain('deadbeef01234567');
  });

  it('转换后草稿状态可读、进度无字段时如实显示，深链不再死链', async () => {
    renderWorkbenchPage();
    fireEvent.click(screen.getByTestId('workbench-legacy-toggle'));
    fireEvent.change(screen.getByPlaceholderText('例如：每周汇总项目状态并生成报告'), {
      target: { value: 'weekly report' },
    });
    fireEvent.click(buttonByText('预览方案'));
    await screen.findByText('weekly report'); // 展开高级模式时由旧面板渲染该标题
    fireEvent.click(buttonByText('确认方案'));
    await screen.findByTestId('workbench-commit-success');
    fireEvent.click(screen.getByTestId('workbench-run-draft'));
    await screen.findByTestId('workbench-convert-cta');
    fireEvent.click(screen.getByTestId('workbench-convert-cta'));

    const draftCard = await screen.findByTestId('bizcard-draft-status');
    expect(draftCard).toBeTruthy();
    expect(screen.getByTestId('bizcard-draft-state').textContent)
      .toContain('草稿已生成，等待主管批准发布');
    // 本 fixture 无审批单 key / approvalItems：不伪造进度。
    expect(screen.getByTestId('bizcard-progress-unavailable').textContent)
      .toContain('进度暂不可见');
    const link = screen.getByTestId('bizcard-draft-link');
    expect(link.getAttribute('href')).toContain(`draft=${SOP_ID}`);

    // USER 深链回自己的工作台：草稿状态卡仍在主区，不再停在不可见页面。
    fireEvent.click(link);
    await waitFor(() => expect(screen.getByTestId('workbench-page')).toBeTruthy());
    expect(await screen.findByTestId('bizcard-draft-status')).toBeTruthy();
    expect(screen.queryByTestId('bizcard-sops-landing')).toBeNull();
  });
});
