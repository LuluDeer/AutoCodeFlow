/**
 * Agent 会话控制（R30 / I10）：取消会话 + 续发（steer）。
 *
 * 契约（admin-api，ADMIN-only）：
 *   · POST /agent/sessions/:id/cancel → {aborted, sessionId, status}。终态会话不覆盖
 *     既有结论：aborted=false（200）必须如实提示「已是终态、未改变状态」，不能报成功。
 *   · POST /agent/sessions/:id/steer  → 仅 waiting_input 入队；其它状态 200 回
 *     {ok:false, reason}；空内容服务端 400，前端先 trim + 禁用空内容。
 *
 * 用例：确认门（取消不发请求）· 确认后调用并刷新详情/列表 · 终态禁用 · busy 防重 ·
 * 失败可见错误并保留状态 · aborted=false 语义 · steer 仅 waiting_input 可用 ·
 * 空内容禁用 · 成功刷新 · 失败可见错误。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Modal } from 'antd';
import AgentSessionsPage from '../pages/AgentSessionsPage';
import { agentApi } from '../api/agent';
import type { AgentSession } from '../api/agent';

vi.mock('../api/agent', () => ({
  agentApi: {
    listSessionGrants: vi.fn().mockResolvedValue([]),
    list: vi.fn(),
    detail: vi.fn(),
    resume: vi.fn(),
    cancelSession: vi.fn(),
    steerSession: vi.fn(),
    sendSessionMessage: vi.fn(),
    budget: vi.fn(),
    create: vi.fn(),
    listApprovals: vi.fn(),
    grantApproval: vi.fn(),
    denyApproval: vi.fn(),
    exportSession: vi.fn(),
    backloggedCount: vi.fn(),
    listPendingApprovals: vi.fn(),
  },
  AGENT_SESSION_STATUSES: [
    'pending',
    'running',
    'waiting_input',
    'succeeded',
    'failed',
    'aborted',
    'budget_exceeded',
  ],
}));

// jsdom 缺失 antd 依赖的浏览器 API，先行补齐（既有页面测试先例）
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

let status = 'running';

const sessionOf = (id: string, s: string): AgentSession => ({
  id,
  kind: 'incident',
  status: s,
  title: `session-${id}`,
  triggerSource: 'cron',
  createdBy: 'user:alice',
  parentSessionId: null,
  contextJson: {},
  scopeJson: {},
  budgetJson: null,
  resultJson: null,
  summary: null,
  errorMessage: null,
  totalSteps: 1,
  totalTokensIn: 1,
  totalTokensOut: 1,
  totalToolCalls: 0,
  waitingFor: null,
  startedAt: null,
  finishedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/agent-sessions?session=s-run']}>
      <AgentSessionsPage />
    </MemoryRouter>,
  );
}

function clearModals() {
  Modal.destroyAll();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  document.querySelectorAll('.ant-message-notice').forEach((n) => n.remove());
}

async function cancelButton(): Promise<HTMLButtonElement> {
  const btn = (await screen.findByTestId('agent-session-cancel')) as HTMLButtonElement;
  await waitFor(() => expect(btn.disabled).toBe(false));
  return btn;
}

async function confirmCancel() {
  fireEvent.click(await cancelButton());
  fireEvent.click(await screen.findByRole('button', { name: '确认取消会话' }));
}

beforeEach(() => {
  status = 'running';
  vi.mocked(agentApi.list).mockReset().mockImplementation(async () => ({
    items: [sessionOf('s-run', status)],
    total: 1,
  }));
  vi.mocked(agentApi.detail).mockReset().mockImplementation(async (id: string) => ({
    session: sessionOf(id, status),
    steps: [],
    toolCalls: [],
    children: [],
  }));
  vi.mocked(agentApi.resume).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(agentApi.cancelSession).mockReset().mockResolvedValue({
    aborted: true, sessionId: 's-run', status: 'aborted',
  });
  vi.mocked(agentApi.steerSession).mockReset().mockResolvedValue({
    ok: true, parked: true, wake: true, intentId: 'intent-1',
  });
  vi.mocked(agentApi.listApprovals).mockReset().mockResolvedValue([]);
  vi.mocked(agentApi.budget).mockReset().mockResolvedValue({
    maxSteps: 40, maxTokens: 1000, wallClockMs: 60000, maxToolCalls: 20,
  });
  vi.mocked(agentApi.listPendingApprovals).mockReset().mockResolvedValue({
    items: [], total: 0, sessionTotal: 0, returned: 0, truncated: false, degraded: false,
  } as never);
  vi.mocked(agentApi.backloggedCount).mockReset().mockResolvedValue({
    sessionIds: [], count: 0, probed: 0, truncated: false,
  });
});

afterEach(() => {
  cleanup();
  clearModals();
  vi.restoreAllMocks();
});

describe('取消会话', () => {
  it('二次确认：取消不发请求；确认后调用 cancelSession 并刷新详情与列表', async () => {
    renderPage();
    const btn = await cancelButton();
    fireEvent.click(btn);
    expect((await screen.findAllByText('取消该会话？')).length).toBeGreaterThan(0);
    expect(agentApi.cancelSession).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '暂不取消' }));
    clearModals();
    expect(agentApi.cancelSession).not.toHaveBeenCalled();

    fireEvent.click(btn);
    fireEvent.click(await screen.findByRole('button', { name: '确认取消会话' }));
    await waitFor(() => expect(agentApi.cancelSession).toHaveBeenCalledExactlyOnceWith('s-run'));
    expect(await screen.findByText('会话已取消（aborted）')).toBeTruthy();
    await waitFor(() => expect(agentApi.detail).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(2));
  });

  it('终态禁用「取消会话」，点击不出确认框也不发请求', async () => {
    status = 'succeeded';
    renderPage();
    const btn = (await screen.findByTestId('agent-session-cancel')) as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(true));
    expect(screen.getByText('会话已处于终态，不能取消')).toBeTruthy();
    fireEvent.click(btn);
    expect(screen.queryByText('取消该会话？')).toBeNull();
    expect(agentApi.cancelSession).not.toHaveBeenCalled();
  });

  it('在途 busy 防重：按钮 loading/disabled，重复点击只发一次', async () => {
    const d = deferred<Awaited<ReturnType<typeof agentApi.cancelSession>>>();
    vi.mocked(agentApi.cancelSession).mockReturnValueOnce(d.promise as never);
    renderPage();
    const btn = await cancelButton();
    fireEvent.click(btn);
    fireEvent.click(await screen.findByRole('button', { name: '确认取消会话' }));
    await waitFor(() => expect(agentApi.cancelSession).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(btn.disabled).toBe(true));
    // antd v6 Button 的 loading class 由 useLayoutEffect 延迟一拍挂上，需 waitFor。
    await waitFor(() => expect(btn.className).toContain('ant-btn-loading'));
    fireEvent.click(btn);
    const ok = screen.queryByRole('button', { name: '确认取消会话' });
    if (ok) fireEvent.click(ok);
    expect(agentApi.cancelSession).toHaveBeenCalledTimes(1);

    await act(async () => {
      d.resolve({ aborted: true, sessionId: 's-run', status: 'aborted' });
    });
    await waitFor(() => expect(agentApi.detail).toHaveBeenCalledTimes(2));
  });

  it('失败：可见错误、保留当前状态、不刷新，按钮恢复可重试', async () => {
    vi.mocked(agentApi.cancelSession).mockRejectedValueOnce(new Error('network down'));
    renderPage();
    await confirmCancel();
    const err = await screen.findByTestId('agent-session-control-error');
    expect(err.textContent).toContain('取消会话失败');
    expect(agentApi.detail).toHaveBeenCalledTimes(1);
    const btn = screen.getByTestId('agent-session-cancel') as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false));
    expect(screen.getByTestId('agent-session-control')).toBeTruthy();
  });

  it('aborted=false（已是终态）：如实提示未改变状态，不报取消成功，仍刷新', async () => {
    vi.mocked(agentApi.cancelSession).mockResolvedValueOnce({
      aborted: false, sessionId: 's-run', status: 'succeeded',
    });
    renderPage();
    await confirmCancel();
    expect(await screen.findByText('会话已是终态（已成功），本次未改变状态')).toBeTruthy();
    expect(screen.queryByText('会话已取消（aborted）')).toBeNull();
    await waitFor(() => expect(agentApi.detail).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(2));
  });
});

describe('续发 / steer', () => {
  it('仅 waiting_input 可用：running 时输入与发送均禁用并说明原因', async () => {
    renderPage();
    const input = (await screen.findByTestId('agent-session-steer-input')) as HTMLTextAreaElement;
    const submit = screen.getByTestId('agent-session-steer-submit') as HTMLButtonElement;
    expect(input.disabled).toBe(true);
    expect(submit.disabled).toBe(true);
    expect(screen.getByText('仅等待输入时可续发，当前为运行中。')).toBeTruthy();
    expect(input.closest('[hidden]')).toBeTruthy();
    fireEvent.change(input, { target: { value: '尝试发送' } });
    expect(submit.disabled).toBe(true);
    expect(agentApi.steerSession).not.toHaveBeenCalled();
  });

  it('waiting_input：空白内容禁发；提交调用 steerSession、成功后刷新并清空', async () => {
    status = 'waiting_input';
    renderPage();
    const input = (await screen.findByTestId('agent-session-steer-input')) as HTMLTextAreaElement;
    const submit = screen.getByTestId('agent-session-steer-submit') as HTMLButtonElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    expect(submit.disabled).toBe(true);
    fireEvent.change(input, { target: { value: '   ' } });
    expect(submit.disabled).toBe(true);
    fireEvent.change(input, { target: { value: ' 请补充排查 ' } });
    expect(submit.disabled).toBe(false);

    fireEvent.click(submit);
    await waitFor(() => expect(agentApi.steerSession).toHaveBeenCalledExactlyOnceWith('s-run', '请补充排查'));
    expect(await screen.findByText('已入队续发内容，将在下一步边界注入')).toBeTruthy();
    await waitFor(() => expect(agentApi.detail).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect((screen.getByTestId('agent-session-steer-input') as HTMLTextAreaElement).value).toBe('');
    });
  });

  it('steer 在途 busy 防重：重复点击只发一次', async () => {
    status = 'waiting_input';
    const d = deferred<Awaited<ReturnType<typeof agentApi.steerSession>>>();
    vi.mocked(agentApi.steerSession).mockReturnValueOnce(d.promise as never);
    renderPage();
    const input = (await screen.findByTestId('agent-session-steer-input')) as HTMLTextAreaElement;
    const submit = screen.getByTestId('agent-session-steer-submit') as HTMLButtonElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: '继续' } });
    fireEvent.click(submit);
    await waitFor(() => expect(agentApi.steerSession).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(submit.disabled).toBe(true));
    fireEvent.click(submit);
    expect(agentApi.steerSession).toHaveBeenCalledTimes(1);
    await act(async () => {
      d.resolve({ ok: true, parked: true, wake: true, intentId: 'i-2' });
    });
    await waitFor(() => expect(agentApi.detail).toHaveBeenCalledTimes(2));
  });

  it('steer 返回 ok=false：展示服务端 reason，不报成功，保留输入', async () => {
    status = 'waiting_input';
    vi.mocked(agentApi.steerSession).mockResolvedValueOnce({
      ok: false, parked: false, wake: false, reason: '会话不在 waiting_input（running），steer 未入队',
    } as never);
    renderPage();
    const input = (await screen.findByTestId('agent-session-steer-input')) as HTMLTextAreaElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: '继续排查' } });
    fireEvent.click(screen.getByTestId('agent-session-steer-submit'));
    const err = await screen.findByTestId('agent-session-control-error');
    expect(err.textContent).toContain('会话不在 waiting_input（running）');
    expect(screen.queryByText('已入队续发内容，将在下一步边界注入')).toBeNull();
    await waitFor(() => expect(agentApi.detail).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect((screen.getByTestId('agent-session-steer-input') as HTMLTextAreaElement).value).toBe('继续排查');
    });
  });

  it('steer 请求失败：可见错误、保留输入，不刷新', async () => {
    status = 'waiting_input';
    vi.mocked(agentApi.steerSession).mockRejectedValueOnce(new Error('boom'));
    renderPage();
    const input = (await screen.findByTestId('agent-session-steer-input')) as HTMLTextAreaElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: '继续排查' } });
    fireEvent.click(screen.getByTestId('agent-session-steer-submit'));
    const err = await screen.findByTestId('agent-session-control-error');
    expect(err.textContent).toContain('续发失败');
    expect(agentApi.detail).toHaveBeenCalledTimes(1);
    expect((screen.getByTestId('agent-session-steer-input') as HTMLTextAreaElement).value).toBe('继续排查');
    await waitFor(() => expect((screen.getByTestId('agent-session-steer-submit') as HTMLButtonElement).disabled).toBe(false));
  });
});
