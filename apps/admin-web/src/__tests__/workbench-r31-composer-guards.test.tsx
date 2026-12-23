/**
 * R31 Composer 守卫：原文超 4000 阻断并可见、preview goal >500 不自动 preview、
 * 附件截断/不支持提示在 onSend 之前设置且失败后保留（单测 / 内存替身级）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { setLanguage } from '../i18n';
import WorkbenchPage from '../pages/WorkbenchPage';
import WorkbenchComposer, {
  WORKBENCH_PROMPT_MAX_CHARS,
  clearStagedWorkbenchAttachments,
  type ComposerDraft,
} from '../components/workbench/WorkbenchComposer';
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

function attachFiles(files: File[]): void {
  fireEvent.change(screen.getByTestId('workbench-composer-file'), { target: { files } });
}

function renderWorkbenchPage(): void {
  render(
    <MemoryRouter initialEntries={['/workbench']}>
      <Routes>
        <Route path="/workbench" element={<WorkbenchPage />} />
        <Route path="*" element={<div data-testid="r31-guard-other-landing" />} />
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
  vi.mocked(commitPlan).mockReset().mockResolvedValue({
    sopId: '11111111-1111-4111-8111-111111111111',
    slug: 'workbench-abcdef01',
    status: 'draft',
    approvalStatus: 'submitted',
  });
  vi.mocked(createWorkbenchSession).mockReset().mockResolvedValue({ sessionId: '33333333-3333-4333-8333-333333333333', status: 'pending' });
  vi.mocked(getWorkbenchSession).mockReset().mockResolvedValue({
    sessionId: '33333333-3333-4333-8333-333333333333',
    kind: 'chat', status: 'running', steps: [], toolCalls: [], approvalItems: [], artifacts: [],
  } as never);
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0 });
  vi.mocked(convertSessionToSop).mockReset();
  vi.mocked(createWorkbenchChatSession).mockReset().mockResolvedValue({
    sessionId: '33333333-3333-4333-8333-333333333333',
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

describe('R31 Composer 原文长度守卫', () => {
  it('原文 trimmed 恰为 4000 可发送；4001 时禁用发送、显示 alert 且 Enter 也不调 onSend', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    const input = screen.getByTestId('workbench-composer-input');

    fireEvent.change(input, { target: { value: 'A'.repeat(WORKBENCH_PROMPT_MAX_CHARS) } });
    expect(screen.queryByTestId('workbench-composer-too-long')).toBeNull();
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect((onSend.mock.calls[0][0] as ComposerDraft).prompt.length).toBe(WORKBENCH_PROMPT_MAX_CHARS);
    onSend.mockClear();

    const tooLong = 'A'.repeat(WORKBENCH_PROMPT_MAX_CHARS + 1);
    fireEvent.change(input, { target: { value: tooLong } });
    const alert = screen.getByTestId('workbench-composer-too-long');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain('最多 4000 字符');
    expect((screen.getByTestId('workbench-send') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('workbench-send'));
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect((input as HTMLTextAreaElement).value).toBe(tooLong);

    // 精简回预算内后恢复可发送并清除提示。
    fireEvent.change(input, { target: { value: 'A'.repeat(WORKBENCH_PROMPT_MAX_CHARS) } });
    expect(screen.queryByTestId('workbench-composer-too-long')).toBeNull();
    expect((screen.getByTestId('workbench-send') as HTMLButtonElement).disabled).toBe(false);
  });

  it('trimmed 计长：首尾空白不占 4000 预算，仍可发送', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    const core = 'B'.repeat(WORKBENCH_PROMPT_MAX_CHARS);
    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: `  ${core}  ` } });
    expect(screen.queryByTestId('workbench-composer-too-long')).toBeNull();
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect((onSend.mock.calls[0][0] as ComposerDraft).prompt).toBe(core);
  });
});

describe('R31 Composer 附件提示时机与语义', () => {
  it('onSend 失败也保留「只提交文件名」提示与原文；下一次发送前仍可见', async () => {
    let resolveSend: (ok: boolean) => void = () => {};
    const onSend = vi.fn(() => new Promise<boolean>((resolve) => { resolveSend = resolve; }));
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    fireEvent.change(screen.getByTestId('workbench-composer-file'), {
      target: { files: [new File([new Uint8Array([1, 2, 3])], 'img.png', { type: 'image/png' })] },
    });
    await screen.findByText('img.png');
    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: '描述图片' } });

    fireEvent.click(screen.getByTestId('workbench-send'));
    expect(onSend).toHaveBeenCalledTimes(1);
    // 在 await 仍 pending 时提示就已设置（不是等结果成功才设）。
    expect(screen.getByTestId('workbench-composer-attach-unsupported').textContent).toContain('只提交文件名');
    resolveSend(false);
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((screen.getByTestId('workbench-send') as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByTestId('workbench-composer-attach-unsupported').textContent).toContain('只提交文件名');
    expect((screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement).value).toBe('描述图片');
  });

  it('预算不足未注入附件：仅显示「内容已截断」，不误报「后端不支持附件正文」', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    attachFiles([new File(['should-not-appear'], 'a.txt', { type: 'text/plain' })]);
    await screen.findByText('a.txt');
    fireEvent.change(screen.getByTestId('workbench-composer-input'), {
      target: { value: 'C'.repeat(WORKBENCH_PROMPT_MAX_CHARS) },
    });
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    const draft = onSend.mock.calls[0][0] as ComposerDraft;
    expect(draft.prompt).toBe('C'.repeat(WORKBENCH_PROMPT_MAX_CHARS));
    expect(draft.prompt).not.toContain('Attached file');
    const notice = screen.getByTestId('workbench-composer-attach-unsupported');
    expect(notice.textContent).toContain('内容已截断');
    expect(notice.textContent).not.toContain('只提交文件名');
  });

  it('附件已完整注入：发送前后都没有提示', async () => {
    const onSend = vi.fn();
    render(<WorkbenchComposer onSend={onSend} onCancel={vi.fn()} running={false} sending={false} />);
    fireEvent.change(screen.getByTestId('workbench-composer-file'), {
      target: { files: [new File(['alpha-content'], 'alpha.txt', { type: 'text/plain' })] },
    });
    await screen.findByText('alpha.txt');
    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: '分析附件' } });
    expect(screen.queryByTestId('workbench-composer-attach-unsupported')).toBeNull();
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('workbench-composer-attach-unsupported')).toBeNull();
  });
});

describe('R31 WorkbenchPage preview goal 上限守卫', () => {
  it('goal > 500 时跳过自动 previewFromDraft，但发送主路径照常提交原文', async () => {
    renderWorkbenchPage();
    const longGoal = 'G'.repeat(501);
    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: longGoal } });
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(createWorkbenchChatSession).toHaveBeenCalled());
    expect(previewPlan).not.toHaveBeenCalled();
    expect(vi.mocked(createWorkbenchChatSession).mock.calls[0][0]).toMatchObject({ prompt: longGoal });
  });

  it('goal 恰为 500 时仍自动 previewFromDraft（不截断 goal）', async () => {
    renderWorkbenchPage();
    const goal = 'H'.repeat(500);
    fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: goal } });
    fireEvent.click(screen.getByTestId('workbench-send'));
    await waitFor(() => expect(previewPlan).toHaveBeenCalledWith(expect.objectContaining({ goal })));
  });
});
