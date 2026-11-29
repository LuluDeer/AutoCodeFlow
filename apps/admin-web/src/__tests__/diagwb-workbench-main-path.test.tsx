/**
 * DIAGWB：工作台主路径四项用户可验收路径的组件级回归（单测 / 内存替身级）。
 * HTTP 边界全 mock；断言渲染副作用与真实 React Router 导航，不触网。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { setLanguage } from '../i18n';
import WorkbenchPage, { workbenchDraftPath } from '../pages/WorkbenchPage';
import WorkbenchComposer, {
  clearStagedWorkbenchAttachments,
  readStagedWorkbenchAttachments,
  WORKBENCH_ATTACHMENT_MAX_BYTES,
} from '../components/workbench/WorkbenchComposer';
import { useWorkbenchSession } from '../hooks/useWorkbenchSession';
import { isAdminOnlyRoute } from '../routes/route-registry';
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

function button(label: string): HTMLButtonElement {
  return screen.getByText(label).closest('button') as HTMLButtonElement;
}

function renderWorkbenchPage(): void {
  render(
    <MemoryRouter initialEntries={['/workbench']}>
      <Routes>
        <Route path="/workbench" element={<WorkbenchPage />} />
        <Route path="/sops" element={<div data-testid="diagwb-sops-landing" />} />
        <Route path="*" element={<div data-testid="diagwb-other-landing" />} />
      </Routes>
    </MemoryRouter>,
  );
}

async function reachConvertCta(): Promise<void> {
  renderWorkbenchPage();
  // LegacyFlow 默认不挂载；显式展开高级模式才能走到 commit 锚点。
  fireEvent.click(screen.getByTestId('workbench-legacy-toggle'));
  fireEvent.change(screen.getByPlaceholderText('例如：每周汇总项目状态并生成报告'), {
    target: { value: 'weekly report' },
  });
  fireEvent.click(button('预览方案'));
  await screen.findByText(okResult.card.title);
  fireEvent.click(button('确认方案'));
  await screen.findByTestId('workbench-commit-success');
  fireEvent.click(screen.getByTestId('workbench-run-draft'));
  await screen.findByTestId('workbench-convert-cta');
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

describe('DIAGWB：工作台主路径硬伤修复', () => {
  it('USER 转换成果深链指向自己的会话草稿，角色可打开且不落 /sops', async () => {
    await reachConvertCta();
    fireEvent.click(screen.getByTestId('workbench-convert-cta'));

    const link = await screen.findByTestId('workbench-convert-user-link');
    const href = link.getAttribute('href') ?? '';
    expect(href).toBe(workbenchDraftPath(SESSION_ID, SOP_ID));
    expect(href).toContain(`session=${SESSION_ID}`);
    expect(href).toContain(`draft=${SOP_ID}`);
    expect(href).not.toContain('/sops');
    // 路由口径断言：/workbench 对 USER 可见，/sops 仍是 ADMIN-only。
    expect(isAdminOnlyRoute('/workbench')).toBe(false);
    expect(isAdminOnlyRoute('/sops')).toBe(true);

    fireEvent.click(link);
    await waitFor(() => expect(screen.getByTestId('workbench-page')).toBeTruthy());
    expect(screen.queryByTestId('diagwb-sops-landing')).toBeNull();
  });

  it('附件选择后正文进入草稿并在本地暂存，提交时诚实提示后端暂不支持', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    const input = screen.getByTestId('workbench-composer-file') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['alpha-content'], 'alpha.txt', { type: 'text/plain' })] } });
    await screen.findByText('alpha.txt');

    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: '分析附件' } });
    fireEvent.click(screen.getByTestId('workbench-send'));

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const draft = onSend.mock.calls[0][0] as {
      attachmentNames: string[];
      attachments?: Array<{ name: string; content: string }>;
    };
    expect(draft.attachmentNames).toEqual(['alpha.txt']);
    expect(draft.attachments?.[0]?.content).toBe('alpha-content');
    // 不伪造后端字段：序列化后的请求草稿仍只有文件名。
    expect(JSON.stringify(draft)).not.toContain('alpha-content');
    expect(screen.getByTestId('workbench-composer-attach-unsupported')).toBeTruthy();
    expect(readStagedWorkbenchAttachments().some((item) => item.content === 'alpha-content')).toBe(true);
  });

  it('单文件超过 1 MB 时明确拒绝并提示', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    const big = new File([new Uint8Array(WORKBENCH_ATTACHMENT_MAX_BYTES + 1)], 'big.bin', {
      type: 'application/octet-stream',
    });
    fireEvent.change(screen.getByTestId('workbench-composer-file'), { target: { files: [big] } });
    await screen.findByTestId('workbench-composer-attach-error');
    expect(screen.queryByText('big.bin')).toBeNull();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('会话列表加载更多触发第二页请求并累加', async () => {
    const pageItems = (page: number) => Array.from({ length: 50 }, (_, i) => ({
      sessionId: `session-${page}-${i}`,
      status: 'succeeded',
      title: null,
      createdAt: '2026-08-01T00:00:00.000Z',
    }));
    vi.mocked(listWorkbenchSessions).mockImplementation(async (params) => ({
      items: pageItems(params?.page ?? 1),
      total: 120,
    }));

    function HookProbe() {
      const ctl = useWorkbenchSession(() => null);
      return (
        <div>
          <button
            type="button"
            data-testid="diagwb-more"
            disabled={!ctl.hasMoreSessions}
            onClick={ctl.loadMoreSessions}
          >
            more
          </button>
          <span data-testid="diagwb-count">{ctl.sessions.length}</span>
        </div>
      );
    }

    render(<HookProbe />);
    await waitFor(() => expect(screen.getByTestId('diagwb-count').textContent).toBe('50'));
    expect(listWorkbenchSessions).toHaveBeenCalledWith({ page: 1, pageSize: 50 });

    fireEvent.click(screen.getByTestId('diagwb-more'));
    await waitFor(() => expect(screen.getByTestId('diagwb-count').textContent).toBe('100'));
    expect(listWorkbenchSessions).toHaveBeenCalledWith({ page: 2, pageSize: 50 });
  });

  it('LegacyFlow 默认不挂载，展开高级模式后才进入旧表单', async () => {
    renderWorkbenchPage();
    expect(screen.getByTestId('workbench-legacy-explanation')).toBeTruthy();
    expect(screen.queryByPlaceholderText('例如：每周汇总项目状态并生成报告')).toBeNull();

    fireEvent.click(screen.getByTestId('workbench-legacy-toggle'));
    expect(await screen.findByPlaceholderText('例如：每周汇总项目状态并生成报告')).toBeTruthy();
  });
});
