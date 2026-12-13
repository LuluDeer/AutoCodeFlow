/**
 * 员工工位 v3 · 切片 B-2：草稿态「我与该员工的历史会话」接线（页面 / 内存替身级）。
 *
 * HTTP 边界全 mock；断言渲染副作用与恢复路径：
 *  · 选员工 → 历史行显示 title / status / 最近活跃时间；
 *  · 点一行 → 走既有 restore 路径恢复该会话并退出草稿态；
 *  · 三态齐全：加载 / 空 / 错误 + 重试；
 *  · 历史加载失败不阻塞「提交建会话」主路径。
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
  fetchEmployeeDesk,
  fetchEmployeeSessions,
  startEmployeeSession,
} from '../api/employee-desk';
import { useAuthStore } from '../store/auth';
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
}));

const EMPLOYEE_ID = '4b1b6250-e1ab-40b7-9cd5-cc00b26bf743';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const EMPLOYEE_SESSION_ID = 'emp-sess-1';
const HISTORY_SESSION_1 = 'hist-sess-1';
const HISTORY_SESSION_2 = 'hist-sess-2';

const EMPLOYEE = {
  employeeId: EMPLOYEE_ID,
  name: '财务小美',
  title: '财务',
  avatar: null,
  currentVersion: { id: 'ver-1', version: 3, publishedAt: '2026-12-01T00:00:00.000Z' },
  grant: { id: 'grant-1', expiresAt: null },
  capabilities: [{ key: 'report.daily', label: '日报生成' }],
  threadCount: 2,
  lastActiveAt: '2026-12-10T08:00:00.000Z',
} as const;

const HISTORY = [
  {
    sessionId: HISTORY_SESSION_1,
    threadId: 'th-1',
    title: '周报汇总',
    status: 'succeeded',
    createdAt: '2026-12-09T10:00:00.000Z',
    lastActiveAt: '2026-12-09T11:00:00.000Z',
  },
  {
    sessionId: HISTORY_SESSION_2,
    threadId: 'th-2',
    title: '失败复盘',
    status: 'running',
    createdAt: '2026-12-10T07:00:00.000Z',
    lastActiveAt: '2026-12-10T08:00:00.000Z',
  },
] as const;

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
    employee: { id: EMPLOYEE_ID, name: '财务小美', version: 3 },
  } as never);
  vi.mocked(fetchEmployeeSessions).mockReset().mockResolvedValue({
    data: [...HISTORY],
    total: 2,
    page: 1,
    pageSize: 20,
  } as never);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('草稿态员工历史会话', () => {
  it('选择员工后展示历史行：标题 / 状态 / 最近活跃时间', async () => {
    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));

    const rows = await screen.findAllByTestId('workbench-employee-history-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('周报汇总');
    expect(rows[0].textContent).toContain('已完成');
    expect(rows[1].textContent).toContain('失败复盘');
    expect(rows[1].textContent).toContain('运行中');
    // 最近活跃时间必须可读（相对时间文案落在行内）。
    expect(rows[0].querySelector('.cxwb-employee-history-time')).toBeTruthy();
  });

  it('点击历史行 → 走既有 restore 路径恢复该会话，并退出草稿态', async () => {
    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    await screen.findAllByTestId('workbench-employee-history-row');

    fireEvent.click(screen.getAllByTestId('workbench-employee-history-row')[0]);

    await waitFor(() => {
      expect(getWorkbenchSession).toHaveBeenCalledWith(HISTORY_SESSION_1);
    });
    // 草稿态与历史面板一并退出。
    expect(screen.queryByTestId('workbench-employee-chip')).toBeNull();
    expect(screen.queryByTestId('workbench-employee-history')).toBeNull();
  });

  it('共享存储已恢复同一会话时，点击员工历史仍展示正文', async () => {
    window.localStorage.setItem('workbench.sessionId', HISTORY_SESSION_1);
    vi.mocked(getWorkbenchSession).mockResolvedValue({
      ...detail(),
      sessionId: HISTORY_SESSION_1,
      kind: 'employee_chat',
      status: 'running',
      stepCount: 1,
      steps: [{ seq: 1, role: 'user', content: '汇总本周真实工作', contentPreview: null, createdAt: null }],
    } as never);
    await renderPage();
    await screen.findByText('汇总本周真实工作');
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    const [row] = await screen.findAllByTestId('workbench-employee-history-row');
    expect(screen.queryByText('汇总本周真实工作')).toBeNull();

    fireEvent.click(row);
    await screen.findByText('汇总本周真实工作');
    expect(getWorkbenchSession).toHaveBeenCalledTimes(1);
    expect(createSseClientMock).toHaveBeenCalledTimes(1);
    expect(new URLSearchParams(window.location.search).get('session')).toBe(HISTORY_SESSION_1);
  });

  it('无历史会话时空态可见', async () => {
    vi.mocked(fetchEmployeeSessions).mockReset().mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    } as never);

    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));

    await screen.findByTestId('workbench-employee-history-empty');
    expect(screen.queryByTestId('workbench-employee-history-row')).toBeNull();
  });

  it('历史加载失败显示错误态，重试后恢复列表', async () => {
    vi.mocked(fetchEmployeeSessions).mockReset().mockRejectedValue(new Error('injected 500') as never);

    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));

    await screen.findByTestId('workbench-employee-history-error');
    expect(screen.queryByTestId('workbench-employee-history-row')).toBeNull();

    vi.mocked(fetchEmployeeSessions).mockResolvedValue({
      data: [...HISTORY],
      total: 2,
      page: 1,
      pageSize: 20,
    } as never);
    fireEvent.click(screen.getByTestId('workbench-employee-history-retry'));

    const rows = await screen.findAllByTestId('workbench-employee-history-row');
    expect(rows).toHaveLength(2);
  });

  it('历史加载失败不阻塞「提交建会话」主路径', async () => {
    vi.mocked(fetchEmployeeSessions).mockReset().mockRejectedValue(new Error('injected 500') as never);

    await renderPage();
    fireEvent.click(await screen.findByTestId('workbench-rail-employee'));
    await screen.findByTestId('workbench-employee-history-error');

    await submitPrompt('帮我看一下本周失败的执行');

    await waitFor(() => {
      expect(startEmployeeSession).toHaveBeenCalledWith(EMPLOYEE_ID, {
        prompt: '帮我看一下本周失败的执行',
      });
    });
  });
});
