/**
 * 员工工位 v1 · 切片 B：工作台「我的员工」前端路径回归（单测 / 内存替身级）。
 *
 * HTTP 边界全 mock；断言渲染副作用与提交分支：
 *  · 非空列表才渲染员工区，空列表整块不出现；
 *  · 点击员工行只进草稿态，不发任何建会话请求；
 *  · 员工态提交走 POST /employee-desk/:id/sessions，不调通用 chat-sessions；
 *  · 成功后切到回执 sessionId；× 退出回通用态；非员工态行为不变。
 */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import WorkbenchPage from '../pages/WorkbenchPage';
import { renderWorkbench } from './workbench-legacy-helper';
import {
  createWorkbenchChatSession,
  getWorkbenchSession,
  listWorkbenchSessions,
  postWorkbenchMessage,
} from '../api/workbench';
import {
  favoriteEmployee,
  fetchEmployeeDesk,
  fetchEmployeeSessions,
  startEmployeeSession,
  unfavoriteEmployee,
} from '../api/employee-desk';
import { useAuthStore } from '../store/auth';
import { message } from '../utils/toast';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

const { createSseClientMock } = vi.hoisted(() => ({
  createSseClientMock: vi.fn(),
}));

vi.mock('../api/sse-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sse-client')>();
  return { ...actual, createSseClient: createSseClientMock };
});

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

vi.mock('../api/employee-desk', () => ({
  fetchEmployeeDesk: vi.fn(),
  startEmployeeSession: vi.fn(),
  fetchEmployeeSessions: vi.fn(),
  favoriteEmployee: vi.fn(),
  unfavoriteEmployee: vi.fn(),
}));

const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const EMPLOYEE_SESSION_ID = 'emp-sess-1';

const EMPLOYEE = {
  employeeId: 'emp-1',
  name: '财务小美',
  title: '财务',
  avatar: null,
  currentVersion: { id: 'ver-1', version: 3, publishedAt: '2026-12-01T00:00:00.000Z' },
  grant: { id: 'grant-1', expiresAt: null },
  capabilities: [{ key: 'report.daily', label: '日报生成' }],
  threadCount: 2,
  remainingDailyRuns: 5,
  favorite: false,
  lastActiveAt: '2026-12-10T08:00:00.000Z',
} as const;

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

function detail(): WorkbenchSessionDetail {
  return {
    sessionId: SESSION_ID,
    kind: 'chat',
    status: 'running',
    stepCount: 0,
    steps: [],
    toolCallCount: 0,
    toolCalls: [],
    approvals: {},
    approvalItems: [],
    artifacts: [],
  };
}

/**
 * 挂载并刷新一轮 effect 微任务：fetchEmployeeDesk / listWorkbenchSessions 的
 * promise 在 act 作用域内 resolve，避免卸载后 setEmployees / setSessions 落在
 * act 之外触发 React 警告。
 */
async function renderPage() {
  await act(async () => {
    renderWorkbench(<WorkbenchPage />);
  });
}

async function submitPrompt(prompt: string) {
  const input = screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: prompt } });
  await act(async () => {
    fireEvent.click(screen.getByTestId('workbench-send'));
  });
}

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
  window.history.replaceState({}, '', '/workbench');
  useAuthStore.setState({ user: { id: 42, username: 'alice', role: 'user' } });
  vi.stubGlobal('EventSource', class FakeEventSource {});
  createSseClientMock.mockReset().mockImplementation((options: { onStatus?: (s: string) => void }) => {
    options.onStatus?.('live');
    return { close: vi.fn() };
  });
  vi.mocked(getWorkbenchSession).mockReset().mockResolvedValue(detail() as never);
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0 });
  vi.mocked(postWorkbenchMessage).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(createWorkbenchChatSession).mockReset().mockResolvedValue({
    sessionId: SESSION_ID,
    status: 'pending',
    kind: 'chat',
    initialStepPersisted: true,
  });
  vi.mocked(fetchEmployeeDesk).mockReset().mockResolvedValue({
    data: [EMPLOYEE],
    total: 1,
    page: 1,
    pageSize: 50,
  } as never);
  vi.mocked(startEmployeeSession).mockReset().mockResolvedValue({
    sessionId: EMPLOYEE_SESSION_ID,
    threadId: 'thread-1',
    status: 'pending',
    kind: 'employee_chat',
    employee: { id: 'emp-1', name: '财务小美', version: 3 },
  } as never);
  vi.mocked(fetchEmployeeSessions).mockReset().mockResolvedValue({
    data: [],
    total: 0,
    page: 1,
    pageSize: 20,
  } as never);
  vi.mocked(favoriteEmployee).mockReset();
  vi.mocked(unfavoriteEmployee).mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('工作台「我的员工」入口', () => {
  it('非空列表渲染员工区，行内显示姓名 / 岗位 / 能力数徽标', async () => {
    await renderPage();

    const section = await screen.findByTestId('workbench-employees');
    expect(section).toBeTruthy();

    const row = screen.getByTestId('workbench-rail-employee');
    expect(row.textContent).toContain('财务小美');
    expect(row.textContent).toContain('财务');
    expect(screen.getByTestId('workbench-employee-capabilities').textContent).toBe('1 项能力');
  });

  it('员工行显示「今日剩余 N 次」，取自 remainingDailyRuns 而非 threadCount', async () => {
    await renderPage();

    const row = await screen.findByTestId('workbench-rail-employee');
    expect(screen.getByTestId('workbench-employee-remaining').textContent).toBe('今日剩余 5 次');
    // fixture 的 threadCount=2：若拿它冒充剩余次数，上面的断言必然失败。
    expect(row.textContent).toContain('今日剩余 5 次');
  });

  it('remainingDailyRuns 为 null / undefined 时不渲染剩余次数', async () => {
    vi.mocked(fetchEmployeeDesk).mockReset().mockResolvedValue({
      data: [
        { ...EMPLOYEE, employeeId: 'emp-null', remainingDailyRuns: null },
        { ...EMPLOYEE, employeeId: 'emp-undefined', remainingDailyRuns: undefined },
      ],
      total: 2,
      page: 1,
      pageSize: 50,
    } as never);

    await renderPage();

    expect(await screen.findAllByTestId('workbench-rail-employee')).toHaveLength(2);
    expect(screen.queryByTestId('workbench-employee-remaining')).toBeNull();
    expect(screen.queryByText(/今日剩余/)).toBeNull();
  });

  it('点击员工行进入草稿态：出现对话 chip，且不发任何建会话请求', async () => {
    await renderPage();

    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));

    const chip = await screen.findByTestId('workbench-employee-chip');
    expect(chip.textContent).toContain('财务小美');
    expect(chip.textContent).toContain('财务');

    expect(startEmployeeSession).not.toHaveBeenCalled();
    expect(createWorkbenchChatSession).not.toHaveBeenCalled();
  });

  it('员工态提交走 POST /employee-desk/:id/sessions，不调通用 chat-sessions', async () => {
    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    await screen.findByTestId('workbench-employee-chip');

    await submitPrompt('帮我看一下本周失败的执行');

    await waitFor(() => {
      expect(startEmployeeSession).toHaveBeenCalledWith('emp-1', {
        prompt: '帮我看一下本周失败的执行',
      });
    });
    expect(createWorkbenchChatSession).not.toHaveBeenCalled();
  });

  it('员工会话创建成功后，切到回执返回的 sessionId', async () => {
    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    await screen.findByTestId('workbench-employee-chip');

    await submitPrompt('复盘一下本周执行');

    await waitFor(() => {
      expect(getWorkbenchSession).toHaveBeenCalledWith(EMPLOYEE_SESSION_ID);
    });
    // 草稿态已退出，通用会话时间线接管。
    expect(screen.queryByTestId('workbench-employee-chip')).toBeNull();
  });

  it('开会话成功后重拉 desk 列表，剩余次数即时从 5 变 0', async () => {
    const deskPage = (remaining: number | null) => ({
      data: [{ ...EMPLOYEE, remainingDailyRuns: remaining }],
      total: 1,
      page: 1,
      pageSize: 50,
    });
    vi.mocked(fetchEmployeeDesk)
      .mockReset()
      .mockResolvedValueOnce(deskPage(5) as never)
      .mockResolvedValueOnce(deskPage(0) as never);

    await renderPage();
    expect((await screen.findByTestId('workbench-employee-remaining')).textContent).toBe('今日剩余 5 次');

    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    await screen.findByTestId('workbench-employee-chip');
    await submitPrompt('开一次会话');

    await waitFor(() => expect(fetchEmployeeDesk).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId('workbench-employee-remaining').textContent).toBe('今日剩余 0 次'),
    );
  });

  it('× 退出草稿态回到通用路径，通用提交仍走 chat-sessions', async () => {
    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    await screen.findByTestId('workbench-employee-chip');

    fireEvent.click(screen.getByTestId('workbench-employee-exit'));
    await waitFor(() => expect(screen.queryByTestId('workbench-employee-chip')).toBeNull());

    // 通用起步选择重新可见。
    expect(screen.getByTestId('workbench-center-empty')).toBeTruthy();

    await submitPrompt('通用提问');
    await waitFor(() => {
      expect(createWorkbenchChatSession).toHaveBeenCalled();
    });
    expect(startEmployeeSession).not.toHaveBeenCalled();
  });

  it('空列表仍渲染「发现员工」入口（授权申请 v1）', async () => {
    vi.mocked(fetchEmployeeDesk).mockReset().mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      pageSize: 50,
    } as never);

    await renderPage();

    await waitFor(() => expect(fetchEmployeeDesk).toHaveBeenCalled());
    expect(screen.getByTestId('workbench-employees')).toBeTruthy();
    expect(screen.getByTestId('workbench-employee-discover')).toBeTruthy();
  });

  it('desk 读取失败 ⇒ 员工区仍保留发现入口，通用路径不受影响', async () => {
    vi.mocked(fetchEmployeeDesk).mockReset().mockRejectedValue(new Error('injected 500') as never);

    await renderPage();

    await waitFor(() => expect(fetchEmployeeDesk).toHaveBeenCalled());
    expect(screen.getByTestId('workbench-employees')).toBeTruthy();
    expect(screen.getByTestId('workbench-employee-discover')).toBeTruthy();

    // 通用提交仍走 chat-sessions，不碰员工端点。
    await submitPrompt('普通提问');
    await waitFor(() => expect(createWorkbenchChatSession).toHaveBeenCalled());
    expect(startEmployeeSession).not.toHaveBeenCalled();
  });

  it('非员工态提交行为不变：走通用 chat-sessions，不碰员工端点', async () => {
    await renderPage();

    await submitPrompt('普通对话');

    await waitFor(() => {
      expect(createWorkbenchChatSession).toHaveBeenCalled();
    });
    expect(startEmployeeSession).not.toHaveBeenCalled();
  });
});

describe('员工错误码 → 业务文案', () => {
  const CASES = [
    { code: 'EMPLOYEE_NOT_PUBLISHED', snippet: '未发布' },
    { code: 'EMPLOYEE_GRANT_MISSING', snippet: '有效授权' },
    { code: 'EMPLOYEE_NO_EFFECTIVE_CAPABILITY', snippet: '有效能力' },
  ] as const;

  it.each(CASES)('$code 显示本地化业务文案，不渲染原始码', async ({ code, snippet }) => {
    vi.mocked(startEmployeeSession).mockReset().mockRejectedValue({
      errorCode: code,
      params: { employeeId: 'emp-1' },
      message: 'raw server message',
    } as never);

    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    await screen.findByTestId('workbench-employee-chip');

    await submitPrompt('触发闸门失败');

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toContain(snippet);
      // 原始错误码不得透出给用户。
      expect(alert.textContent ?? '').not.toContain(code);
    });
    expect(startEmployeeSession).toHaveBeenCalledWith('emp-1', { prompt: '触发闸门失败' });
  });

  it('EMPLOYEE_QUOTA_EXCEEDED 只显示业务文案：不含员工 UUID / 英文规则码 / 后端原文', async () => {
    const UUID = '22222222-2222-4222-8222-222222222222';
    vi.mocked(startEmployeeSession).mockReset().mockRejectedValue({
      errorCode: 'EMPLOYEE_QUOTA_EXCEEDED',
      params: {
        employeeId: UUID,
        layer: 'grant',
        rule: 'dailyRuns',
        used: 1,
        limit: 1,
        resetsAt: null,
      },
      // 后端兜底 message 里带 UUID 与原码：UI 绝不能透传它。
      message: `员工 ${UUID} 的配额已用尽（dailyRuns：1/1）`,
    } as never);

    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    await screen.findByTestId('workbench-employee-chip');
    await submitPrompt('触发配额闸门');

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toContain('今日次数已用完');
      const text = alert.textContent ?? '';
      expect(text).not.toContain(UUID);
      expect(text).not.toContain('EMPLOYEE_QUOTA_EXCEEDED');
      for (const raw of ['dailyRuns', 'monthlyRuns', 'maxActive']) expect(text).not.toContain(raw);
      // 后端原文（含 UUID）未被透传。
      expect(text).not.toContain('配额已用尽');
    });
    // 失败分支不重拉 desk：只有成功才刷新剩余次数。
    expect(fetchEmployeeDesk).toHaveBeenCalledTimes(1);
  });
});

describe('工作台员工收藏（R353）', () => {
  it('星标 → PUT 收藏并重拉 desk，收藏员工升到第一行；不进入草稿态', async () => {
    const OTHER = {
      ...EMPLOYEE,
      employeeId: 'emp-2',
      name: '销售小强',
      title: '销售',
    };
    vi.mocked(fetchEmployeeDesk)
      .mockReset()
      .mockResolvedValueOnce({
        data: [EMPLOYEE, OTHER],
        total: 2,
        page: 1,
        pageSize: 50,
      } as never)
      // 服务端「收藏优先」排序：刚收藏的 emp-2 变成第一行。
      .mockResolvedValueOnce({
        data: [{ ...OTHER, favorite: true }, EMPLOYEE],
        total: 2,
        page: 1,
        pageSize: 50,
      } as never);
    vi.mocked(favoriteEmployee).mockResolvedValue({
      employeeId: 'emp-2',
      favorite: true,
    } as never);

    await renderPage();

    const stars = await screen.findAllByTestId('workbench-employee-favorite');
    expect(stars.map((star) => star.getAttribute('data-favorite'))).toEqual(['false', 'false']);
    fireEvent.click(stars[1]);

    await waitFor(() => expect(favoriteEmployee).toHaveBeenCalledWith('emp-2'));
    await waitFor(() => expect(fetchEmployeeDesk).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      const rows = screen.getAllByTestId('workbench-rail-employee');
      expect(rows[0].textContent).toContain('销售小强');
    });

    // 收藏不改变选择 / 会话 / 历史：仍无草稿 chip，也从未发建会话请求。
    expect(screen.queryByTestId('workbench-employee-chip')).toBeNull();
    expect(startEmployeeSession).not.toHaveBeenCalled();
    expect(unfavoriteEmployee).not.toHaveBeenCalled();
  });

  it('星标失败：不误改星标、不重拉 desk、不进入草稿态', async () => {
    vi.mocked(favoriteEmployee).mockReset().mockRejectedValue(new Error('injected 500'));
    const errorSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);

    await renderPage();

    const star = await screen.findByTestId('workbench-employee-favorite');
    fireEvent.click(star);

    await waitFor(() => expect(errorSpy).toHaveBeenCalled());
    expect(screen.getByTestId('workbench-employee-favorite').getAttribute('data-favorite')).toBe(
      'false',
    );
    expect(fetchEmployeeDesk).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('workbench-employee-chip')).toBeNull();
  });
});
